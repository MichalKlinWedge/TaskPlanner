/**
 * Maile jako dokumenty (SPECYFIKACJA M23, D23, etap D3): każda wiadomość to dokument `kind = email` z jedną
 * wersją (plik `.eml`), nagłówkami `email` i wyciągiem treści `excerpt`. Id = UUIDv5(przestrzeń, Message-ID),
 * więc ten sam mail zaimportowany dwa razy (albo z dwóch urządzeń) to jeden dokument. Załączniki to osobne
 * dokumenty z relacją `attachment_of` (id z maila i numeru części). Wątek układa `emailThread` z nagłówków
 * `In-Reply-To` / `References` — kolejność importu nie ma znaczenia, a odpowiedź zaimportowana przed
 * oryginałem łączy się z nim, gdy oryginał dojdzie (relacja `reply_to` wskazuje id wyliczone z Message-ID).
 *
 * Parsowanie MIME robi aplikacja (`postal-mime`, ta sama wersja co Edge Function `inbound-email`); tu przychodzi
 * już rozebrany mail (`ParsedMail` = podzbiór wyniku `postal-mime`).
 */
import { ensureRootOps, titleFromFileName, type DocItem, type FolderNode } from './documents.ts';
import { htmlToMarkdown } from './html-to-markdown.ts';
import { uuidv5 } from './ids.ts';
import { cleanBody, htmlToText } from './mail-text.ts';
import type { DocumentRelations, EmailMeta } from './schemas/model.ts';
import type { TaskOp } from './tasks.ts';

export interface MailAddress {
  name?: string;
  address?: string;
  group?: readonly MailAddress[];
}

export interface MailAttachment {
  filename: string | null;
  mimeType: string;
  disposition?: string | null;
  /** Część wskazywana z HTML (obrazek w treści) — nie jest osobnym dokumentem. */
  related?: boolean;
  contentId?: string | null;
  content: ArrayBuffer | Uint8Array | string;
}

/** Wynik `PostalMime.parse` (tylko używane pola). */
export interface ParsedMail {
  from?: MailAddress;
  to?: readonly MailAddress[];
  cc?: readonly MailAddress[];
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  date?: string;
  /** Wszystkie nagłówki w kolejności z pliku (`key` małymi literami); stąd `Received`. */
  headers?: readonly { key: string; value: string }[];
  text?: string;
  html?: string;
  attachments?: readonly MailAttachment[];
}

export const EMAIL_EXCERPT_MAX = 2000;
const NO_SUBJECT = '(bez tematu)';

/** Identyfikatory wiadomości z nagłówka (`<a@b> <c@d>`), bez nawiasów; bez nawiasów — słowa. */
export function messageIds(value: string | null | undefined): string[] {
  if (!value) return [];
  const bracketed = [...value.matchAll(/<([^<>\s]+)>/g)].map((m) => m[1]!);
  const ids = bracketed.length ? bracketed : value.split(/[\s,]+/).filter((v) => v.includes('@'));
  return [...new Set(ids.map((id) => id.trim().slice(0, 1000)).filter(Boolean))];
}

export const emailDocumentId = (workspaceId: string, messageKey: string): string => uuidv5(`email:${workspaceId}:${messageKey}`);
/** Dokument załącznika: n-ty załącznik maila (licząc tylko te, które są dokumentami). */
export const emailPartId = (mailId: string, index: number): string => uuidv5(`email-part:${mailId}:${index}`);

function mailboxes(list: readonly MailAddress[] | undefined): MailAddress[] {
  return (list ?? []).flatMap((a) => (a.group ? mailboxes(a.group) : [a]));
}
const addressText = (a: MailAddress): string | null => {
  const address = a.address?.trim();
  const name = a.name?.trim();
  if (address && name && name !== address) return `${name} <${address}>`.slice(0, 500);
  return (address || name || '').slice(0, 500) || null;
};
const addressList = (list: readonly MailAddress[] | undefined): string[] =>
  mailboxes(list)
    .map(addressText)
    .filter((a): a is string => a !== null)
    .slice(0, 200);

/** Adres e-mail z pola `from` / `to` („Anna <a@x.pl>” → „a@x.pl”, małe litery). */
export function emailAddress(text: string | null | undefined): string | null {
  if (!text) return null;
  const m = /<([^<>\s]+@[^<>\s]+)>/.exec(text) ?? /([^\s<>]+@[^\s<>]+)/.exec(text);
  return m ? m[1]!.toLowerCase() : null;
}

/** Nadawca do wyświetlenia: sama nazwa, bez niej — adres. */
export function emailSenderName(text: string | null | undefined): string {
  if (!text) return 'nieznany nadawca';
  const name = text.replace(/<[^>]*>/, '').trim().replace(/^"|"$/g, '');
  return name || emailAddress(text) || text;
}

/** Data w ISO z przesunięciem; zły nagłówek → `null`. */
function isoDate(value: string | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** Przestarzałe strefy z RFC 5322 §4.3 (w godzinach); inne litery = -0000. */
const ZONES: Record<string, number> = { UT: 0, UTC: 0, GMT: 0, Z: 0, EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 };

/**
 * Data w formacie RFC 5322 („Tue, 1 Dec 2026 10:05:00 +0100 (CET)”) → ISO; zła → `null`. Własny parser,
 * bo `Date.parse` na Hermesie zna tylko ISO.
 */
export function rfc5322Date(value: string | null | undefined): string | null {
  if (!value) return null;
  const m = /(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([+-]\d{4}|[a-z]{1,5})?/i.exec(value.replace(/\([^)]*\)/g, ' '));
  if (!m) return null;
  const month = MONTHS.indexOf(m[2]!.toLowerCase());
  let year = Number(m[3]);
  if (m[3]!.length === 2) year += year < 50 ? 2000 : 1900;
  else if (m[3]!.length === 3) year += 1900;
  const [day, hour, minute, second] = [Number(m[1]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0)];
  if (month < 0 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 60) return null;
  const zone = m[7] ?? '+0000';
  const offset = /^[+-]\d{4}$/.test(zone) ? (zone[0] === '-' ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3))) : (ZONES[zone.toUpperCase()] ?? 0) * 60;
  const ms = Date.UTC(year, month, day, hour, minute, Math.min(second, 59)) - offset * 60_000;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Odebranie maila: data po ostatnim „;” najnowszego (pierwszego w pliku) nagłówka `Received`, który ją ma. */
export function receivedDate(headers: ParsedMail['headers']): string | null {
  for (const h of headers ?? []) {
    if (h.key.toLowerCase() !== 'received') continue;
    const at = h.value.lastIndexOf(';');
    const date = at < 0 ? null : rfc5322Date(h.value.slice(at + 1));
    if (date) return date;
  }
  return null;
}

export function emailMeta(mail: ParsedMail): EmailMeta {
  const from = mail.from ? (mailboxes([mail.from]).map(addressText).find(Boolean) ?? null) : null;
  return {
    from,
    to: addressList(mail.to),
    cc: addressList(mail.cc),
    date: isoDate(mail.date),
    received: receivedDate(mail.headers),
    subject: (mail.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 1000),
    messageId: messageIds(mail.messageId)[0] ?? null,
    inReplyTo: messageIds(mail.inReplyTo)[0] ?? null,
    references: messageIds(mail.references).slice(-200),
  };
}

/** Znaki sterujące (np. bajt spoza strony kodowej nadawcy) — poza tabulatorem i końcami linii. */
const withoutControls = (text: string) => text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '');

/** Wyciąg treści: tekst (albo HTML bez znaczników) bez cytatów i stopki, ≤ 2 000 znaków. */
export function emailExcerpt(mail: Pick<ParsedMail, 'text' | 'html'>): string | null {
  const text = mail.text?.trim() ? mail.text : mail.html ? htmlToText(mail.html) : '';
  return cleanBody(withoutControls(text), EMAIL_EXCERPT_MAX - 1) || null;
}

/** Klucz wiadomości: Message-ID, a bez niego skrót pliku (ten sam plik = ten sam dokument). */
export const emailMessageKey = (meta: Pick<EmailMeta, 'messageId'>, sha256: string): string => meta.messageId ?? `sha256:${sha256}`;

/** Rodzic w wątku: `In-Reply-To`, a bez niego ostatni z `References`. */
const parentMessageId = (meta: Pick<EmailMeta, 'inReplyTo' | 'references' | 'messageId'>): string | null => {
  const parent = meta.inReplyTo ?? meta.references.at(-1) ?? null;
  return parent && parent !== meta.messageId ? parent : null;
};

/** Załączniki, które stają się dokumentami (bez obrazków osadzonych w HTML). */
export const mailParts = (mail: ParsedMail): { part: MailAttachment; index: number }[] =>
  (mail.attachments ?? []).flatMap((part, i) => (embedded(part, mail.html) ? [] : [{ part, index: i }]));

/** Część wyświetlana w treści HTML (`multipart/related` albo `cid:` użyty w HTML). */
function embedded(part: MailAttachment, html: string | undefined): boolean {
  if (part.related) return true;
  const cid = part.contentId?.replace(/^<|>$/g, '');
  return !!(cid && html?.includes(`cid:${cid}`));
}

export interface EmailImport {
  /** Id dokumentu maila. */
  id: string;
  ops: TaskOp[];
  undo: TaskOp[];
  /** Pliki do kolejki: `part` `null` = sam `.eml`, liczba = indeks w `mail.attachments`. */
  files: { documentId: string; name: string; mime: string; part: number | null }[];
}

/**
 * Mail → dokumenty w folderze: mail (status „Gotowy”, relacja `reply_to` do rodzica) i jego załączniki
 * („załącznik do”). Pliki (`.eml`, załączniki) idą potem kolejką plików jako wersje tych dokumentów.
 */
export function emailDocumentOps(mail: ParsedMail, input: { folder: Pick<FolderNode, 'id' | 'folder' | 'root' | 'listId'>; workspaceId: string; file: { name: string; sha256: string }; now?: Date }): EmailImport {
  const meta = emailMeta(mail);
  const id = emailDocumentId(input.workspaceId, emailMessageKey(meta, input.file.sha256));
  const parent = parentMessageId(meta);
  const relations: DocumentRelations = parent ? [{ kind: 'reply_to', id: emailDocumentId(input.workspaceId, parent) }] : [];
  const removed = (input.now ?? new Date()).toISOString();
  const ops: TaskOp[] = [
    ...ensureRootOps(input.folder),
    {
      table: 'documents',
      id,
      patch: {
        folder_id: input.folder.id,
        kind: 'email',
        title: (meta.subject || NO_SUBJECT).slice(0, 255),
        status: 'ready',
        number: null,
        due_date: null,
        description_md: null,
        relations,
        email: meta,
        excerpt: emailExcerpt(mail),
        sort_key: 'n',
        deleted_at: null,
      },
    },
  ];
  const undo: TaskOp[] = [{ table: 'documents', id, patch: { deleted_at: removed } }];
  const name = input.file.name.trim() || 'wiadomosc.eml';
  const files: EmailImport['files'] = [{ documentId: id, name: /\.eml$/i.test(name) ? name : `${name}.eml`, mime: 'message/rfc822', part: null }];
  mailParts(mail).forEach(({ part, index }, n) => {
    const partId = emailPartId(id, n);
    const fileName = (part.filename?.trim() || `załącznik-${n + 1}`).slice(0, 255);
    ops.push({
      table: 'documents',
      id: partId,
      patch: {
        folder_id: input.folder.id,
        kind: 'file',
        title: titleFromFileName(fileName),
        status: 'ready',
        number: null,
        due_date: null,
        description_md: null,
        relations: [{ kind: 'attachment_of', id }],
        sort_key: 'n',
        deleted_at: null,
      },
    });
    undo.push({ table: 'documents', id: partId, patch: { deleted_at: removed } });
    files.push({ documentId: partId, name: fileName, mime: part.mimeType || 'application/octet-stream', part: index });
  });
  return { id, ops, undo, files };
}

/**
 * Cała treść maila do podglądu jako Markdown: HTML przez `htmlToMarkdown` (nigdy nie wykonuje HTML),
 * obrazki zamienione na tekst — podgląd nie pobiera zdalnych obrazków (śledzenie otwarcia).
 */
export function emailBodyMarkdown(mail: Pick<ParsedMail, 'text' | 'html'>): string {
  const fromHtml = mail.html ? htmlToMarkdown(mail.html)?.markdown : undefined;
  const markdown = withoutControls(fromHtml?.trim() ? fromHtml : (mail.text ?? ''));
  return markdown.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt: string) => `[obrazek${alt.trim() ? `: ${alt.trim()}` : ''}]`).trim();
}

// ── Wątek ────────────────────────────────────────────────────────────────────────────────────

export interface ThreadItem {
  doc: DocItem;
  /** Poziom w drzewie odpowiedzi (0 = początek). */
  depth: number;
  /** Brakuje wiadomości, na którą ten mail odpowiada (nie zaimportowano jej). */
  orphan: boolean;
}

/**
 * Data dokumentu na liście: mail — odebrania (bez niej wysłania), pozostałe i mail bez dat — dodania
 * (`null` = jeszcze niewysłany na serwer).
 */
export function documentListDate(doc: Pick<DocItem, 'email' | 'createdAt'>): { at: string | null; kind: 'received' | 'sent' | 'added' } {
  if (doc.email?.received) return { at: doc.email.received, kind: 'received' };
  if (doc.email?.date) return { at: doc.email.date, kind: 'sent' };
  return { at: doc.createdAt, kind: 'added' };
}

const mailTime = (d: DocItem) => d.email?.date ?? d.createdAt ?? '';
const threadIds = (meta: EmailMeta) => [meta.messageId, meta.inReplyTo, ...meta.references].filter((m): m is string => !!m);

/**
 * Wątek maila `docId`: maile tej samej przestrzeni połączone nagłówkami `Message-ID` / `In-Reply-To` /
 * `References` (spójna składowa — kolejność importu nie ma znaczenia), ułożone jako drzewo odpowiedzi:
 * rodzic = najbliższy zaimportowany przodek, rodzeństwo po dacie. Pusta tablica — to nie mail.
 */
export function emailThread(docId: string, docs: readonly DocItem[]): ThreadItem[] {
  const self = docs.find((d) => d.id === docId);
  if (!self?.email || self.deletedAt) return [];
  const mails = docs.filter((d) => d.kind === 'email' && d.email && !d.deletedAt && d.workspaceId === self.workspaceId);
  // Union-find po identyfikatorach wiadomości.
  const up = new Map<string, string>();
  const find = (x: string): string => {
    let r = x;
    while (up.has(r) && up.get(r) !== r) r = up.get(r)!;
    up.set(x, r);
    return r;
  };
  for (const d of mails) {
    const ids = threadIds(d.email!);
    const own = `doc:${d.id}`;
    for (const id of ids) up.set(find(`msg:${id}`), find(own));
  }
  const root = find(`doc:${self.id}`);
  const members = mails.filter((d) => find(`doc:${d.id}`) === root);
  const byMessage = new Map<string, DocItem>();
  for (const d of members) if (d.email!.messageId && !byMessage.has(d.email!.messageId)) byMessage.set(d.email!.messageId, d);
  const parentOf = new Map<string, string | null>();
  const orphan = new Set<string>();
  for (const d of members) {
    const meta = d.email!;
    const chain = [meta.inReplyTo, ...[...meta.references].reverse()].filter((m): m is string => !!m && m !== meta.messageId);
    const parent = chain.map((m) => byMessage.get(m)).find((p) => p && p.id !== d.id) ?? null;
    parentOf.set(d.id, parent?.id ?? null);
    if (chain.length && parent?.email!.messageId !== chain[0]) orphan.add(d.id);
  }
  const byTime = (a: DocItem, b: DocItem) => (mailTime(a) < mailTime(b) ? -1 : mailTime(a) > mailTime(b) ? 1 : a.id < b.id ? -1 : 1);
  const out: ThreadItem[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const d of members.filter((m) => parentOf.get(m.id) === parent).sort(byTime)) {
      if (seen.has(d.id)) continue;
      seen.add(d.id);
      out.push({ doc: d, depth, orphan: orphan.has(d.id) });
      walk(d.id, depth + 1);
    }
  };
  walk(null, 0);
  // Pętla w nagłówkach (nie powinna się zdarzyć) — reszta na końcu.
  for (const d of [...members].sort(byTime)) if (!seen.has(d.id)) out.push({ doc: d, depth: 0, orphan: true });
  return out;
}

/** Dokumenty załączników maila (relacja „załącznik do”). */
export const emailAttachments = (mailId: string, docs: readonly DocItem[]): DocItem[] =>
  docs.filter((d) => !d.deletedAt && d.relations.some((r) => r.kind === 'attachment_of' && r.id === mailId)).sort((a, b) => (a.title < b.title ? -1 : 1));
