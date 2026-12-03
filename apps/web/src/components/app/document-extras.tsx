"use client";

/**
 * Panel dokumentu, etap D3 (SPECYFIKACJA M23): mail (nagłówki, nadawca jako współpracownik, wyciąg, cała
 * wiadomość jako Markdown bez wykonywania HTML i bez zdalnych obrazków, pobranie `.eml`), wątek i załączniki,
 * relacje „zastępuje” / „wynika z” (z wyszukiwarką) oraz historia dokumentu z `activity_log` (online).
 */
import {
  DOCUMENT_RELATION,
  EDITABLE_RELATIONS,
  addRelationOps,
  currentVersion,
  documentActivityEntries,
  documentRelations,
  documentVersions,
  emailAddress,
  emailAttachments,
  emailBodyMarkdown,
  emailSenderName,
  emailThread,
  flattenFolders,
  relationCandidates,
  removeRelationOps,
  searchDocs,
  type ActivityRow,
  type DocItem,
  type DocumentRelationKind,
  type FolderNode,
} from "@taskplanner/core";
import { useEffect, useMemo, useState } from "react";

import type { DocumentsData } from "@/lib/documents";
import { parseEmailBlob } from "@/lib/email-import";
import { supabaseBrowser } from "@/lib/supabase-browser";

import { useAppEnv } from "./app-env";
import { useAttachments } from "./attachments";
import { MailAi } from "./document-ai";
import { MarkdownPreview } from "./markdown-preview";
import { PanelSection } from "./panel-section";
import { useTaskActions } from "./task-item";
import { Button, Input, Select } from "./ui";

const dateTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString("pl-PL", { dateStyle: "medium", timeStyle: "short" }) : "");

// ── Mail ─────────────────────────────────────────────────────────────────────────────────────

export function EmailSection({ doc, docs, onOpen, editable = false }: { doc: DocItem; docs: DocumentsData; onOpen: (id: string) => void; editable?: boolean }) {
  const { data } = useAppEnv();
  const api = useAttachments();
  const meta = doc.email;
  const [body, setBody] = useState<{ markdown: string } | { error: string } | "loading" | null>(null);
  const [download, setDownload] = useState<string | null>(null);
  const version = currentVersion(doc, docs.versions) ?? documentVersions(docs.versions, doc.id)[0] ?? null;
  const pending = api.pending.find((p) => p.documentId === doc.id);
  const thread = useMemo(() => emailThread(doc.id, docs.documents), [doc.id, docs.documents]);
  const parts = useMemo(() => emailAttachments(doc.id, docs.documents), [doc.id, docs.documents]);
  if (!meta) return null;

  const sender = emailAddress(meta.from);
  const person = sender ? data.collaborators.find((c) => c.email?.toLowerCase() === sender) : undefined;
  const file = version ? { id: version.id, storagePath: version.storagePath, mime: version.mime } : pending ? { id: pending.id, storagePath: null, mime: pending.mime } : null;

  const showAll = async () => {
    if (!file) return;
    setBody("loading");
    try {
      const url = await api.objectUrl(file);
      const mail = await parseEmailBlob(await (await fetch(url)).blob());
      setBody({ markdown: emailBodyMarkdown(mail) });
    } catch (error) {
      setBody({ error: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <PanelSection id="doc-mail" title="Wiadomość" data-testid="email-section">
      <div className="flex flex-col gap-2 text-sm">
      <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-xs">
        <dt className="text-[var(--muted)]">Od</dt>
        <dd className="min-w-0 break-words">
          {person ? (
            <span className="font-medium" title={meta.from ?? undefined}>
              👤 {person.name}
            </span>
          ) : (
            (meta.from ?? "—")
          )}
        </dd>
        {meta.to.length ? (
          <>
            <dt className="text-[var(--muted)]">Do</dt>
            <dd className="min-w-0 break-words">{meta.to.join(", ")}</dd>
          </>
        ) : null}
        {meta.cc.length ? (
          <>
            <dt className="text-[var(--muted)]">DW</dt>
            <dd className="min-w-0 break-words">{meta.cc.join(", ")}</dd>
          </>
        ) : null}
        <dt className="text-[var(--muted)]">Wysłano</dt>
        <dd data-testid="email-sent">{meta.date ? dateTime(meta.date) : "—"}</dd>
        {meta.received ? (
          <>
            <dt className="text-[var(--muted)]">Odebrano</dt>
            <dd data-testid="email-received">{dateTime(meta.received)}</dd>
          </>
        ) : null}
        {meta.subject && meta.subject !== doc.title ? (
          <>
            <dt className="text-[var(--muted)]">Temat</dt>
            <dd className="min-w-0 break-words">{meta.subject}</dd>
          </>
        ) : null}
      </dl>

      {body && typeof body === "object" && "markdown" in body ? (
        <div className="max-h-[28rem] overflow-auto rounded-md border border-[var(--line)] px-2 py-1">
          <MarkdownPreview markdown={body.markdown} label="Treść wiadomości" testId="email-body" empty="Wiadomość bez treści." />
        </div>
      ) : doc.excerpt ? (
        <p className="max-h-60 overflow-auto rounded-md border border-[var(--line)] px-2 py-1 text-sm whitespace-pre-wrap" data-testid="email-excerpt">
          {doc.excerpt}
        </p>
      ) : (
        <p className="text-xs text-[var(--muted)]">Brak treści tekstowej.</p>
      )}
      {body && typeof body === "object" && "error" in body ? <p className="text-xs text-[var(--danger)]">{body.error}</p> : null}

      <div className="flex flex-wrap gap-1">
        {file && !(body && typeof body === "object" && "markdown" in body) ? (
          <Button className="px-2 py-0.5 text-xs" onClick={() => void showAll()} disabled={body === "loading"}>
            {body === "loading" ? "Wczytywanie…" : "Pokaż całą wiadomość"}
          </Button>
        ) : null}
        {file ? (
          download ? (
            <a href={download} download={version?.name ?? pending?.name ?? "wiadomosc.eml"} className="rounded-md border border-[var(--line)] px-2 py-0.5 text-xs text-[var(--accent)] hover:underline">
              ⬇ Zapisz plik .eml
            </a>
          ) : (
            <Button className="px-2 py-0.5 text-xs" onClick={() => void api.objectUrl(file).then(setDownload, () => setBody({ error: "Plik nie był pobrany na tym urządzeniu — otworzy się po połączeniu." }))}>
              Pobierz .eml
            </Button>
          )
        ) : (
          <span className="text-xs text-[var(--muted)]">Brak pliku wiadomości.</span>
        )}
      </div>

      {parts.length ? (
        <div className="flex flex-col gap-0.5" aria-label="Załączniki maila">
          <h3 className="text-xs font-medium">Załączniki ({parts.length})</h3>
          <ul className="flex flex-col text-sm">
            {parts.map((p) => (
              <li key={p.id}>
                <button type="button" className="truncate text-left hover:underline" onClick={() => onOpen(p.id)}>
                  📎 {p.title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {thread.length > 1 ? (
        <div className="flex flex-col gap-0.5" aria-label="Wątek">
          <h3 className="text-xs font-medium">Wątek ({thread.length})</h3>
          <ol className="flex flex-col text-sm" data-testid="email-thread">
            {thread.map((t) => (
              <li key={t.doc.id} style={{ paddingLeft: `${Math.min(t.depth, 6) * 12}px` }}>
                <button
                  type="button"
                  className={`flex w-full min-w-0 items-baseline gap-2 rounded px-1 text-left hover:bg-[var(--hover)] ${t.doc.id === doc.id ? "bg-[var(--hover)] font-medium" : ""}`}
                  onClick={() => onOpen(t.doc.id)}
                  aria-current={t.doc.id === doc.id ? "true" : undefined}
                  title={t.orphan ? "Brakuje wcześniejszej wiadomości tego wątku (nie zaimportowano jej)." : undefined}
                >
                  <span className="min-w-0 flex-1 truncate">
                    {t.orphan ? "⋯ " : ""}
                    {emailSenderName(t.doc.email?.from)}
                  </span>
                  <span className="shrink-0 text-xs text-[var(--muted)]">{dateTime(t.doc.email?.date ?? null)}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <MailAi doc={doc} docs={docs} editable={editable} />
      </div>
    </PanelSection>
  );
}

// ── Relacje ──────────────────────────────────────────────────────────────────────────────────

export function RelationsSection({
  doc,
  docs,
  editable,
  canEdit,
  onOpen,
}: {
  doc: DocItem;
  docs: DocumentsData;
  editable: boolean;
  canEdit: (listId: string | null) => boolean;
  onOpen: (id: string) => void;
}) {
  const { run, notify } = useTaskActions();
  const [adding, setAdding] = useState<DocumentRelationKind | null>(null);
  const [query, setQuery] = useState("");
  // Wątek i załączniki maila są pokazane wyżej.
  const rows = documentRelations(doc, docs.documents).filter((r) => !(doc.kind === "email" && (r.kind === "reply_to" || (r.kind === "attachment_of" && r.direction === "in"))));
  const candidates = adding ? searchDocs(relationCandidates(doc, adding, docs.documents), query).slice(0, 8) : [];

  const add = (target: DocItem) => {
    if (!adding) return;
    try {
      const made = addRelationOps(doc, adding, target, docs.documents);
      void run(made.ops, {
        text: `${DOCUMENT_RELATION[adding].out} „${target.title}”${adding === "supersedes" && target.status !== "obsolete" ? " — oznaczony jako nieaktualny" : ""}`,
        undo: made.undo,
      });
      setAdding(null);
      setQuery("");
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  if (!rows.length && !editable) return null;
  return (
    <PanelSection
      id="doc-relations"
      title="Relacje"
      count={rows.length || undefined}
      data-testid="doc-relations"
      actions={
        editable && !adding ? (
          <Button className="px-2 py-0.5 text-xs" onClick={() => setAdding("supersedes")}>
            + Relacja
          </Button>
        ) : null
      }
    >
      <div className="flex flex-col gap-1 text-sm">
      {rows.length ? (
        <ul className="flex flex-col gap-0.5">
          {rows.map((r) => {
            const owner = r.direction === "out" ? doc : r.doc;
            const removable = EDITABLE_RELATIONS.includes(r.kind) && owner && canEdit(owner.listId);
            return (
              <li key={`${r.direction}:${r.kind}:${r.id}`} className="flex items-center gap-2">
                <span className="w-32 shrink-0 text-xs text-[var(--muted)]" title={DOCUMENT_RELATION[r.kind].hint}>
                  {DOCUMENT_RELATION[r.kind][r.direction]}
                </span>
                {r.doc ? (
                  <button type="button" className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => onOpen(r.doc!.id)}>
                    {r.doc.title}
                  </button>
                ) : (
                  <span className="min-w-0 flex-1 truncate text-xs text-[var(--muted)]">{r.kind === "reply_to" ? "wiadomość jeszcze niezaimportowana" : "dokument niedostępny"}</span>
                )}
                {removable ? (
                  <button
                    type="button"
                    className="shrink-0 px-1 text-xs text-[var(--muted)] hover:text-[var(--danger)]"
                    aria-label={`Usuń relację ${DOCUMENT_RELATION[r.kind][r.direction].toLowerCase()} ${r.doc?.title ?? ""}`}
                    onClick={() => {
                      const removed = removeRelationOps(owner, r.kind, r.direction === "out" ? r.id : doc.id);
                      void run(removed.ops, { text: "Usunięto relację", undo: removed.undo });
                    }}
                  >
                    ✕
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-[var(--muted)]">Brak relacji.</p>
      )}
      {adding ? (
        <div className="flex flex-col gap-1 rounded-md border border-[var(--line)] p-2">
          <div className="flex gap-1">
            <Select aria-label="Rodzaj relacji" value={adding} onChange={(e) => setAdding(e.target.value as DocumentRelationKind)} className="text-sm" title={DOCUMENT_RELATION[adding].hint}>
              {EDITABLE_RELATIONS.map((k) => (
                <option key={k} value={k}>
                  {DOCUMENT_RELATION[k].out}
                </option>
              ))}
            </Select>
            <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Szukaj dokumentu…" aria-label="Szukaj dokumentu do relacji" className="min-w-0 flex-1 text-sm" onKeyDown={(e) => e.key === "Escape" && setAdding(null)} />
            <Button type="button" onClick={() => setAdding(null)}>
              Anuluj
            </Button>
          </div>
          <p className="text-xs text-[var(--muted)]">{DOCUMENT_RELATION[adding].hint}</p>
          <ul className="flex flex-col">
            {candidates.map((c) => (
              <li key={c.id}>
                <button type="button" className="w-full truncate rounded px-1 text-left hover:bg-[var(--hover)]" onClick={() => add(c)}>
                  {c.title}
                  {c.email ? <span className="ml-2 text-xs text-[var(--muted)]">{`${emailSenderName(c.email.from)} · ${dateTime(c.email.date)}`}</span> : null}
                </button>
              </li>
            ))}
            {!candidates.length ? <li className="text-xs text-[var(--muted)]">{query.trim() ? "Nic nie znaleziono." : "Wpisz nazwę dokumentu."}</li> : null}
          </ul>
        </div>
      ) : null}
      </div>
    </PanelSection>
  );
}

// ── Historia ─────────────────────────────────────────────────────────────────────────────────

export function DocumentHistory(props: { doc: DocItem; docs: DocumentsData; tree: FolderNode[] }) {
  return (
    <PanelSection id="history" title="Historia zmian" defaultCollapsed data-testid="doc-history">
      <DocumentHistoryRows {...props} />
    </PanelSection>
  );
}

/** Wpisy `activity_log` dokumentu — pobierane dopiero po rozwinięciu sekcji (zwinięta nie renderuje treści). */
function DocumentHistoryRows({ doc, docs, tree }: { doc: DocItem; docs: DocumentsData; tree: FolderNode[] }) {
  const { data } = useAppEnv();
  const [state, setState] = useState<{ rows: ActivityRow[]; error: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void supabaseBrowser()
      .from("activity_log")
      .select("id, at, changes, source")
      .eq("row_id", doc.id)
      .order("at", { ascending: false })
      .order("id", { ascending: false })
      .limit(100)
      .then(({ data: rows, error }) => alive && setState({ rows: (rows as ActivityRow[] | null) ?? [], error: error ? "Historia jest dostępna online." : null }));
    return () => {
      alive = false;
    };
  }, [doc.id, doc.updatedAt]);
  const entries = useMemo(
    () =>
      documentActivityEntries(state?.rows ?? [], {
        people: new Map(data.collaborators.map((c) => [c.id, c.name])),
        folders: new Map(flattenFolders(tree).map((n) => [n.id, n.name])),
        documents: new Map(docs.documents.map((d) => [d.id, d.title])),
      }),
    [state, data.collaborators, tree, docs.documents],
  );
  return (
    <div className="text-sm">
      {state === null ? (
        <p className="text-xs text-[var(--muted)]">Wczytywanie…</p>
      ) : state.error ? (
        <p className="text-xs text-[var(--muted)]">{state.error}</p>
      ) : (
        <ol className="mt-1 flex flex-col gap-2 text-xs">
          {entries.map((entry) => (
            <li key={entry.id}>
              <span className="text-[var(--muted)]">{new Date(entry.at).toLocaleString("pl-PL", { dateStyle: "short", timeStyle: "short" })}</span>
              {entry.created ? <span> · utworzono</span> : null}
              {entry.by ? <span> · {entry.by}</span> : null}
              <ul className="pl-3">
                {entry.lines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </li>
          ))}
          {!entries.length ? <li className="text-[var(--muted)]">Brak zapisanych zmian.</li> : null}
        </ol>
      )}
    </div>
  );
}
