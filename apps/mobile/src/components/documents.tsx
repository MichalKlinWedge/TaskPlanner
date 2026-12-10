/**
 * Wspólne akcje dokumentów na telefonie (M23, D4 — jak `useDocumentActions` na webie): nowe dokumenty z plików
 * i zdjęć w folderze, maile `.eml` (import z wątkiem i załącznikami), nowe wersje dokumentu (pytanie o „Gotowy”
 * i o ten sam plik), przeniesienie do folderu. Wszystko zapisuje lokalna baza, pliki czekają w kolejce — działa
 * bez sieci. Wiersz dokumentu (`DocRow`) i ikonę rodzaju dzielą ekran folderów, zadania i udostępniania.
 */
import {
  accountPerson,
  collaboratorBadgeColors,
  columnDate,
  createDocumentOps,
  DOCUMENT_DATE_KIND,
  DOCUMENT_STATUS,
  documentIcon,
  documentListDate,
  documentPatchOps,
  driveVersionProblem,
  duplicateVersion,
  fileProblem,
  linkName,
  linkVersionOp,
  localDateTimeAt,
  moveDocumentsOps,
  plural,
  reopenDocumentOps,
  shortDate,
  titleFromFileName,
  versionLocked,
  type AccountPerson,
  type DocItem,
  type DocumentStatus,
  type DriveLink,
  type FolderNode,
  type NewFile,
  type TaskOp,
} from '@taskplanner/core';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { sessionUser } from '@/lib/config';
import { canEditDocs, importEmails, isEmailFile, type DocsData } from '@/lib/documents';
import { addDocumentFile, fileSha256 } from '@/lib/files';
import { useLocalQuery } from '@/lib/local-query';
import { useWorkspaceMembers } from '@/lib/sharing';
import type { AppData } from '@/lib/app-data';

import { confirm, useTaskActions } from './actions';
import { usePalette } from './ui';

export type PickedFile = { uri: string } & Partial<NewFile>;

const pad = (n: number) => String(n).padStart(2, '0');
/** Aparat nie podaje nazwy — „Zdjęcie 2026-12-01 14-05-09.jpg”. */
export function photoName(mime?: string | null) {
  const d = new Date();
  const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
  return `Zdjęcie ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}.${ext}`;
}

/** Zdjęcie z aparatu (`null` — anulowano albo brak zgody; wtedy `onDenied`). */
export async function takePhoto(onDenied: (text: string) => void): Promise<PickedFile[]> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) {
    onDenied('Bez dostępu do aparatu — włącz go w ustawieniach systemu.');
    return [];
  }
  const result = await ImagePicker.launchCameraAsync({ mediaTypes: 'images', quality: 0.7 });
  return result.canceled ? [] : result.assets.map((a) => ({ uri: a.uri, name: photoName(a.mimeType), mime: a.mimeType, size: a.fileSize }));
}

/** Pliki z systemowego wyboru (także `.eml`). */
export async function pickFiles(multiple = true): Promise<PickedFile[]> {
  const result = await DocumentPicker.getDocumentAsync({ multiple, copyToCacheDirectory: true });
  return result.canceled ? [] : result.assets.map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType, size: a.size }));
}

const DOCS = ['dokument', 'dokumenty', 'dokumentów'] as const;
const nameOf = (f: PickedFile) => f.name || 'plik';
const problemOf = (f: PickedFile) => fileProblem({ name: nameOf(f), mime: f.mime ?? '', size: f.size ?? 0 });

export const openDocument = (id: string) => router.push({ pathname: '/document/[id]', params: { id } });

export function useDocumentActions(data: AppData, docs: DocsData, workspaceId: string | null) {
  const { run, notify } = useTaskActions();
  const canEdit = (listId: string | null) => canEditDocs(data, workspaceId, listId);
  const workspace = data.workspaces.find((w) => w.id === workspaceId);
  const queued = (n: number) =>
    notify(sessionUser().online ? `Wysyłanie: ${plural(n, ['plik', 'pliki', 'plików'])}` : `${plural(n, ['plik czeka', 'pliki czekają', 'plików czeka'])} na połączenie`);

  /** Maile `.eml` → dokumenty maili i ich załączników; zwraca id nowych dokumentów. */
  const addEmails = async (target: FolderNode, files: readonly PickedFile[]): Promise<string[]> => {
    if (!workspaceId) return [];
    try {
      const result = await importEmails(
        files.map((f) => ({ uri: f.uri, name: nameOf(f) })),
        target,
        workspaceId,
      );
      const skipped = result.skipped ? ` (${plural(result.skipped, ['mail już był', 'maile już były', 'maili już było'])})` : '';
      if (result.problems.length) notify(result.problems.join(' '));
      if (result.added.length) notify(`Zaimportowano ${plural(result.added.length, ['mail', 'maile', 'maili'])} do „${target.name}”${skipped}`, () => run(result.undo));
      else if (result.skipped) notify(`Nic nowego${skipped}.`);
      return result.added;
    } catch (error) {
      notify(`Nie udało się zaimportować maili: ${error instanceof Error ? error.message : String(error)}`);
      return [];
    }
  };

  /** Pliki jako nowe dokumenty w folderze (`.eml` = import maili). Zwraca id nowych dokumentów. */
  const addFiles = async (target: FolderNode, files: readonly PickedFile[], status?: DocumentStatus): Promise<string[]> => {
    if (!canEdit(target.listId)) {
      notify('Ten folder jest tylko do podglądu.');
      return [];
    }
    const problems = files.map(problemOf).filter(Boolean);
    if (problems.length) notify(problems.join(' '));
    const ok = files.filter((f) => !problemOf(f));
    const mails = await addEmails(
      target,
      ok.filter((f) => isEmailFile({ name: f.name, mime: f.mime })),
    );
    const plain = ok.filter((f) => !isEmailFile({ name: f.name, mime: f.mime }));
    if (!plain.length) return mails;
    const created = plain.map((file) => ({ file, doc: createDocumentOps({ folder: target, kind: 'file', title: titleFromFileName(nameOf(file)), status }) }));
    const ops = [...new Map(created.flatMap((c) => c.doc.ops).map((o) => [`${o.table}:${o.id}`, o])).values()];
    try {
      await run(ops, { text: `Dodano ${plural(plain.length, DOCS)} do „${target.name}”`, undo: created.flatMap((c) => c.doc.undo) });
      for (const c of created) await addDocumentFile(c.doc.id, c.file);
    } catch (error) {
      notify(`Nie udało się dodać: ${error instanceof Error ? error.message : String(error)}`);
      return mails;
    }
    return [...mails, ...created.map((c) => c.doc.id)];
  };

  /** Pliki jako nowe wersje dokumentu: „Gotowy” najpierw wraca do „W przygotowaniu”, ten sam plik — pytanie. */
  const addVersions = async (doc: DocItem, files: readonly PickedFile[], opts: { status?: DocumentStatus } = {}): Promise<boolean> => {
    if (!canEdit(doc.listId)) {
      notify('Ten dokument jest tylko do podglądu.');
      return false;
    }
    if (doc.kind !== 'file') {
      notify('Pliki dodasz do dokumentu typu „Plik”.');
      return false;
    }
    const problems = files.map(problemOf).filter(Boolean);
    if (problems.length) notify(problems.join(' '));
    const ok = files.filter((f) => !problemOf(f));
    if (!ok.length) return false;
    const ops: TaskOp[] = [];
    const undo: TaskOp[] = [];
    if (versionLocked(doc) && !opts.status) {
      if (!(await confirm(`„${doc.title}” jest „Gotowy”`, 'Otworzyć ponownie (status „W przygotowaniu”) i dodać nową wersję?', 'Otwórz ponownie', 'Anuluj'))) return false;
      const reopened = reopenDocumentOps(doc);
      ops.push(...reopened.ops);
      undo.push(...reopened.undo);
    }
    const chosen: PickedFile[] = [];
    for (const f of ok) {
      const dup = duplicateVersion(docs.versions, doc.id, await fileSha256(f.uri));
      if (dup && !(await confirm('Ten sam plik', `„${nameOf(f)}” to ten sam plik co wersja ${dup.number}. Dodać mimo to?`, 'Dodaj', 'Pomiń'))) continue;
      chosen.push(f);
    }
    if (!chosen.length) return false;
    // Nowa wersja staje się bieżącą; ze zdjęciem podpisanego protokołu można od razu ustawić status.
    const fields: Parameters<typeof documentPatchOps>[1] = {};
    if (doc.currentVersionId) fields.current_version_id = null;
    if (opts.status) fields.status = opts.status;
    const patched = documentPatchOps(doc, fields);
    ops.push(...patched.ops);
    undo.push(...patched.undo);
    try {
      if (ops.length) await run(ops, { text: opts.status ? `„${doc.title}” — nowa wersja, ${DOCUMENT_STATUS[opts.status]}` : `„${doc.title}” — nowa wersja`, undo });
      for (const f of chosen) await addDocumentFile(doc.id, f);
    } catch (error) {
      notify(`Nie udało się dodać wersji: ${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
    if (!ops.length) queued(chosen.length);
    return true;
  };

  const moveDocs = async (moving: readonly DocItem[], target: FolderNode) => {
    if (!canEdit(target.listId)) return notify('Do tego folderu nie możesz dodawać.');
    const allowed = moving.filter((d) => canEdit(d.listId));
    const moved = moveDocumentsOps(allowed, target);
    if (!moved.ops.length) return;
    if (
      allowed.some((d) => d.listId !== target.listId) &&
      (workspace?.members ?? 1) > 1 &&
      !(await confirm(`Przenieść do „${target.name}”?`, 'Przestrzeń jest udostępniona — krąg osób widzących dokument może się zmienić (dostęp gości do projektów).', 'Przenieś', 'Anuluj'))
    )
      return;
    await run(moved.ops, { text: `Przeniesiono do „${target.name}”`, undo: moved.undo });
  };

  /** Nowy dokument-link w folderze (udostępniony link, np. z aplikacji Dysku Google); tytuł pusty = z adresu. */
  const addLink = async (target: FolderNode, url: string, title: string | null): Promise<string | null> => {
    if (!canEdit(target.listId)) {
      notify('Do tego folderu nie możesz dodawać.');
      return null;
    }
    const name = (title?.trim() || linkName(url)).slice(0, 255);
    const made = createDocumentOps({ folder: target, kind: 'link', title: name, status: 'draft' });
    await run([...made.ops, linkVersionOp(made.id, url)], { text: `Dodano „${name}” do „${target.name}”`, undo: made.undo });
    return made.id;
  };

  /** Link jako nowa (bieżąca) wersja dokumentu-linku; ten sam plik Dysku co bieżąca wersja — odmowa. */
  const addLinkVersion = async (doc: DocItem, url: string): Promise<boolean> => {
    const same = driveVersionProblem(doc, docs.versions, url);
    if (same) {
      notify(same);
      return false;
    }
    const op = linkVersionOp(doc.id, url);
    const reset = doc.currentVersionId ? documentPatchOps(doc, { current_version_id: null }) : { ops: [], undo: [] };
    await run([op, ...reset.ops], { text: `„${doc.title}” — nowa wersja`, undo: [{ table: 'document_versions', id: op.id, patch: { deleted_at: new Date().toISOString() } }, ...reset.undo] });
    return true;
  };

  return { canEdit, addFiles, addVersions, addLink, addLinkVersion, moveDocs };
}

export const DOC_ICON: Record<DocItem['kind'], string> = { file: '📄', link: '🔗', email: '✉️', note: '📝' };

const STATUS_TONE: Record<DocumentStatus, 'bad' | 'muted' | 'accent' | 'ok'> = { required: 'bad', draft: 'muted', review: 'accent', ready: 'ok', obsolete: 'muted' };

export function StatusText({ status }: { status: DocumentStatus }) {
  const p = usePalette();
  const tone = STATUS_TONE[status];
  return (
    <Text style={{ color: tone === 'muted' ? p.muted : p[tone], fontSize: 12, textDecorationLine: status === 'obsolete' ? 'line-through' : 'none' }}>
      {status === 'required' ? '❗ ' : ''}
      {DOCUMENT_STATUS[status]}
    </Text>
  );
}

/**
 * Autor dokumentu (`created_by` = konto) jako osoba ze znaczkiem — core `accountPerson`, jak na webie:
 * współpracownicy, powiązania kont w przestrzeni, a w udostępnionej przestrzeni też jej członkowie (online).
 */
export function useDocAuthors(data: AppData, workspaceId: string | null): (accountId: string | null) => AccountPerson {
  const info = useLocalQuery(
    ['profiles', 'scope_collaborators'],
    async (engine) => {
      const [profile, linked] = await Promise.all([
        engine.db.all<{ display_name: string | null }>('select display_name from profiles where id = ?', [engine.userId]),
        engine.db.all<{ collaborator_id: string; user_id: string | null }>('select collaborator_id, user_id from scope_collaborators where scope_id = ? and user_id is not null', [workspaceId ?? '']),
      ]);
      return { displayName: profile[0]?.display_name ?? null, linked: linked.map((r) => ({ collaboratorId: r.collaborator_id, userId: r.user_id })) };
    },
    [workspaceId],
  );
  const shared = (data.workspaces.find((w) => w.id === workspaceId)?.members ?? 1) > 1;
  const members = useWorkspaceMembers(workspaceId, shared);
  const ctx = {
    self: { userId: data.userId, email: sessionUser().email, displayName: info?.displayName ?? null },
    collaborators: data.collaborators,
    linked: info?.linked ?? [],
    members,
  };
  return (accountId) => accountPerson(accountId, ctx);
}

/** Data na liście (`documentListDate`: mail — odebrania / wysłania, inne — dodania): „1 gru” / „1 gru 2025” w strefie użytkownika; przed wysłaniem — „teraz”. */
export function docDateLabel(doc: DocItem, today: string, timeZone?: string): { text: string; spoken: string } {
  const { at, kind } = documentListDate(doc);
  const text = at ? columnDate(localDateTimeAt(at, timeZone).slice(0, 10), today) : 'teraz';
  return { text, spoken: `${DOCUMENT_DATE_KIND[kind].toLowerCase()} ${text}` };
}

/** Wiersz dokumentu: ikona rodzaju, tytuł ze znaczkiem autora, sygnatura, status, ważność, data dodania. */
export function DocRow({
  doc,
  drive,
  today,
  hint,
  author,
  timeZone,
  onPress,
  onLongPress,
  checked,
  right,
}: {
  doc: DocItem;
  /** Link Dysku Google bieżącej wersji (dokument-link) — ikona rodzaju pliku Google. */
  drive?: DriveLink | null;
  today: string;
  hint?: string;
  author?: AccountPerson;
  timeZone?: string;
  onPress?: () => void;
  /** Przytrzymanie — zaznaczanie do zmian grupowych. */
  onLongPress?: () => void;
  /** Zaznaczony (tryb zaznaczania: `true` / `false`; poza nim `undefined`). */
  checked?: boolean;
  right?: React.ReactNode;
}) {
  const p = usePalette();
  const badge = author ? collaboratorBadgeColors(author, p.bg, p.fg) : null;
  const added = docDateLabel(doc, today, timeZone);
  const expired = doc.validUntil !== null && doc.validUntil < today;
  const info = [doc.number, hint, doc.validUntil ? `ważny do ${shortDate(doc.validUntil)}` : null].filter(Boolean).join(' · ');
  return (
    <Pressable
      accessibilityRole={checked === undefined ? 'button' : 'checkbox'}
      accessibilityState={checked === undefined ? undefined : { checked }}
      accessibilityLabel={`${doc.title}, ${DOCUMENT_STATUS[doc.status]}${author ? `, autor: ${author.name}` : ''}, ${added.spoken}`}
      onPress={onPress ?? (() => openDocument(doc.id))}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.row, { borderColor: p.border, backgroundColor: pressed ? p.border : checked ? p.selected : 'transparent' }]}
    >
      {checked !== undefined ? <Text style={{ color: checked ? p.accent : p.muted, fontSize: 20 }}>{checked ? '☑' : '☐'}</Text> : null}
      <Text style={{ fontSize: 18 }}>{documentIcon(doc.kind, drive, DOC_ICON)}</Text>
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text style={{ color: p.fg, fontSize: 15, flexShrink: 1 }} numberOfLines={2}>
            {doc.title}
          </Text>
          {author ? (
            <View style={[styles.badge, { backgroundColor: badge?.fill ?? p.border }]}>
              <Text style={{ color: badge?.ink ?? p.fg, fontSize: 10, fontWeight: '700' }}>{author.badge}</Text>
            </View>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          <StatusText status={doc.status} />
          {info ? <Text style={{ color: expired ? p.bad : p.muted, fontSize: 12 }}>{info}</Text> : null}
        </View>
      </View>
      <Text style={{ color: p.muted, fontSize: 12 }}>{added.text}</Text>
      {right ?? <Text style={{ color: p.muted, fontSize: 18 }}>›</Text>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  badge: { minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
});
