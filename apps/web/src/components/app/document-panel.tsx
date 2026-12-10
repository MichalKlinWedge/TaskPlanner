"use client";

/**
 * Panel dokumentu (SPECYFIKACJA M23): ta sama ramka i te same zwijane sekcje co panel zadania (`PanelFrame`,
 * `PanelSection`) — po prawej, z regulowaną szerokością, pełnym widokiem, Esc i zamykaniem kliknięciem obok.
 * Otwiera go `openDocument` z powłoki (widok „Dokumenty”, sekcja „Dokumenty” panelu zadania, relacje i wątek maila),
 * więc działa w każdym widoku. Sekcja „Powiązane zadania” prowadzi do zadań, które dokumentu wymagają, tworzą go
 * albo go dotyczą (`task_documents`, etap D2).
 */
import {
  DOCUMENT_KIND,
  DOCUMENT_STATUS,
  DOCUMENT_STATUS_HINT,
  REQUIRED_DOCUMENT_STATUS,
  TASK_DOCUMENT_ROLE,
  canEditScope,
  compareText,
  currentVersion,
  deleteDocumentsOps,
  documentPatchOps,
  documentTitleProblem,
  documentVersions,
  duplicateVersion,
  fileProblem,
  flattenFolders,
  folderPath,
  folderTree,
  formatBytes,
  isOpen,
  linkDocumentOps,
  linkRoleProblem,
  documentDriveLink,
  documentIcon,
  documentKindLabel,
  DRIVE_LINK_ICON,
  driveLink,
  driveVersionProblem,
  linkVersionOp,
  moveDocumentsOps,
  normalizeText,
  parseHttpUrl,
  plural,
  reopenDocumentOps,
  requiredStatusOps,
  sha256Hex,
  shortDate,
  statusSatisfies,
  taskDocumentFromRow,
  unlinkDocumentOps,
  versionLocked,
  type DocItem,
  type DocumentKind,
  type DocumentStatus,
  type FolderNode,
  type LocalDate,
  type RequiredDocumentStatus,
  type TaskDocLink,
  type TaskDocumentRole,
  type TaskOp,
  type ViewTask,
} from "@taskplanner/core";
import { useEffect, useMemo, useRef, useState } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { useDocuments, type DocumentsData } from "@/lib/documents";
import { useLocalQuery } from "@/lib/local-store";
import { routeHash } from "@/lib/route";

import { useAppEnv } from "./app-env";
import { PreviewDialog, useAttachments } from "./attachments";
import { DocumentHistory, EmailSection, RelationsSection } from "./document-extras";
import { LockedSections, PanelSection, useSectionCollapsed } from "./panel-section";
import { QuickAdd } from "./quick-add";
import { TaskItem, useTaskActions } from "./task-item";
import { Field, PanelFrame, TitleField } from "./task-panel";
import { Button, CommitInput, Input, inputClass, Select } from "./ui";

type Row = Record<string, string | number | null>;

/** Ikona rodzaju pliku Google przed nazwą wersji-linku Dysku. */
const driveIconPrefix = (url: string) => {
  const drive = driveLink(url);
  return drive ? `${DRIVE_LINK_ICON[drive.type]} ` : null;
};

export const KIND_ICON: Record<DocumentKind, string> = {
  file: "📄",
  link: "🔗",
  email: "✉️",
  note: "📝",
};
const STATUS_CLASS: Record<DocumentStatus, string> = {
  required: "border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200",
  draft: "border-[var(--line)] text-[var(--muted)]",
  review: "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200",
  ready: "border-green-300 bg-green-50 text-green-800 dark:border-green-900 dark:bg-green-950 dark:text-green-200",
  obsolete: "border-[var(--line)] text-[var(--muted)] line-through",
};
const ROLES = Object.keys(TASK_DOCUMENT_ROLE) as TaskDocumentRole[];

export const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pl-PL", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

type Shown = {
  id: string;
  storagePath: string | null;
  name: string;
  mime: string | null;
};

export function StatusChip({ status }: { status: DocumentStatus }) {
  return (
    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASS[status]}`} title={DOCUMENT_STATUS_HINT[status]}>
      {DOCUMENT_STATUS[status]}
    </span>
  );
}

/** Czy wolno zmieniać zawartość folderu / dokument: projekt jak lista, folder przestrzeni jak rola. */
export function useCanEdit(data: AppData, workspaceId: string | null) {
  const role = data.workspaces.find((w) => w.id === workspaceId)?.role;
  return (listId: string | null) => (listId ? listEditable(data, listId) : canEditScope(role));
}

/** Drzewo folderów przestrzeni (foldery główne projektów mają nazwy list). */
export function useDocTree(workspaceId: string | null, docs: DocumentsData): FolderNode[] {
  const { data } = useAppEnv();
  const lists = useMemo(
    () =>
      data.lists.map((l) => ({
        id: l.id,
        workspaceId: l.workspaceId,
        name: l.name,
        kind: l.kind,
        sortKey: l.sortKey,
      })),
    [data.lists],
  );
  return useMemo(() => (workspaceId ? folderTree(workspaceId, docs.folders, lists, docs.documents) : []), [workspaceId, docs.folders, lists, docs.documents]);
}

/** Przeniesienie dokumentów do folderu i nowe wersje z plików — wspólne dla listy dokumentów i panelu. */
export function useDocumentActions(docs: DocumentsData, workspaceId: string | null) {
  const { data } = useAppEnv();
  const { run, notify } = useTaskActions();
  const api = useAttachments();
  const canEdit = useCanEdit(data, workspaceId);
  const workspace = data.workspaces.find((w) => w.id === workspaceId);

  const moveDocs = (ids: readonly string[], target: FolderNode) => {
    if (!canEdit(target.listId)) return notify("Do tego folderu nie możesz dodawać.");
    const moving = docs.documents.filter((d) => ids.includes(d.id) && canEdit(d.listId));
    const moved = moveDocumentsOps(moving, target);
    if (!moved.ops.length) return;
    if (
      moving.some((d) => d.listId !== target.listId) &&
      (workspace?.members ?? 1) > 1 &&
      !window.confirm(`Przenieść do „${target.name}”? Przestrzeń jest udostępniona — krąg osób widzących dokument może się zmienić (dostęp gości do projektów).`)
    )
      return;
    void run(moved.ops, {
      text: `Przeniesiono do „${target.name}”`,
      undo: moved.undo,
    });
  };

  /** Pliki jako nowe wersje dokumentu (z pytaniem o „Gotowy” i o duplikat). */
  const addVersions = async (target: DocItem, files: readonly File[]) => {
    if (!canEdit(target.listId)) return notify("Ten dokument jest tylko do podglądu.");
    const problems = files.map((f) => fileProblem({ name: f.name, mime: f.type, size: f.size })).filter(Boolean);
    if (problems.length) notify(problems.join(" "));
    const ok = files.filter((f) => !fileProblem({ name: f.name, mime: f.type, size: f.size }));
    if (!ok.length) return;
    if (target.kind !== "file") return notify("Pliki dodasz do dokumentu typu „Plik”.");
    const ops: TaskOp[] = [];
    const undo: TaskOp[] = [];
    if (versionLocked(target)) {
      if (!window.confirm(`„${target.title}” jest „Gotowy”. Otworzyć ponownie (status „W przygotowaniu”) i dodać nową wersję?`)) return;
      const reopened = reopenDocumentOps(target);
      ops.push(...reopened.ops);
      undo.push(...reopened.undo);
    }
    const hashed: { file: Blob; name: string; sha256: string }[] = [];
    for (const f of ok) {
      const sha256 = await sha256Hex(await f.arrayBuffer());
      const dup = duplicateVersion(docs.versions, target.id, sha256);
      if (dup && !window.confirm(`„${f.name}” to ten sam plik co wersja ${dup.number}. Dodać mimo to?`)) continue;
      hashed.push({ file: f, name: f.name, sha256 });
    }
    if (!hashed.length) return;
    // Nowa wersja staje się bieżącą.
    if (target.currentVersionId) {
      const current = documentPatchOps(target, { current_version_id: null });
      ops.push(...current.ops);
      undo.push(...current.undo);
    }
    if (ops.length && !(await run(ops, { text: `„${target.title}” — nowa wersja`, undo }))) return;
    await api.addDocumentFiles(target.id, hashed);
    if (!ops.length)
      notify(navigator.onLine ? `Wysyłanie: ${plural(hashed.length, ["wersja", "wersje", "wersji"])}` : `${plural(hashed.length, ["wersja czeka", "wersje czekają", "wersji czeka"])} na połączenie`);
  };

  return { canEdit, moveDocs, addVersions };
}

/** Panel dokumentu otwartego w powłoce (`openDocumentId`). */
export function DocumentPanel({ documentId }: { documentId: string }) {
  const { store, openDocument } = useAppEnv();

  // Escape zamyka panel (poza polami tekstowymi) — jak panel zadania.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (event.key === "Escape" && !(el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)))) {
        event.preventDefault();
        openDocument(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openDocument]);

  const scope = useLocalQuery<{ scope_id: string }>(store, "select scope_id from documents where id = ? and deleted_at is null", [documentId], ["documents"]);
  const workspaceId = scope.rows[0]?.scope_id ?? null;
  const docs = useDocuments(store, workspaceId);
  const doc = docs.documents.find((d) => d.id === documentId);

  if (!doc || !workspaceId) {
    return (
      <PanelFrame label="Dokument" onClose={() => openDocument(null)}>
        <p className="text-sm text-[var(--muted)]">{scope.ms === null || workspaceId ? "Wczytywanie…" : "Tego dokumentu już nie ma (w koszu albo niedostępny na tym urządzeniu)."}</p>
      </PanelFrame>
    );
  }
  return <DocumentDetails doc={doc} docs={docs} workspaceId={workspaceId} />;
}

function DocumentDetails({ doc, docs, workspaceId }: { doc: DocItem; docs: DocumentsData; workspaceId: string }) {
  const { openDocument } = useAppEnv();
  const { run, notify } = useTaskActions();
  const api = useAttachments();
  const tree = useDocTree(workspaceId, docs);
  const { canEdit, moveDocs, addVersions } = useDocumentActions(docs, workspaceId);
  const editable = canEdit(doc.listId);
  const [shown, setShown] = useState<Shown | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const versions = documentVersions(docs.versions, doc.id);
  const current = currentVersion(doc, docs.versions);
  const drive = documentDriveLink(doc, docs.versions);
  const waiting = api.pending.filter((p) => p.documentId === doc.id && !versions.some((v) => v.id === p.id));
  const folders = flattenFolders(tree);
  const path = folderPath(tree, doc.folderId);
  const patch = (fields: Parameters<typeof documentPatchOps>[1], text: string) => {
    const changed = documentPatchOps(doc, fields);
    if (changed.ops.length) void run(changed.ops, { text, undo: changed.undo });
  };
  const remove = () => {
    const removed = deleteDocumentsOps([doc]);
    void run(removed.ops, {
      text: `„${doc.title}” w koszu`,
      undo: removed.undo,
    });
    openDocument(null);
  };
  const addLinkVersion = () => {
    const parsed = parseHttpUrl(url);
    if (!parsed) return notify("Podaj adres zaczynający się od http:// albo https://");
    const same = driveVersionProblem(doc, docs.versions, parsed.href);
    if (same) return notify(same);
    const op = linkVersionOp(doc.id, parsed.href);
    const reset = doc.currentVersionId ? documentPatchOps(doc, { current_version_id: null }) : { ops: [], undo: [] };
    void run([op, ...reset.ops], {
      text: "Dodano wersję linku",
      undo: [
        {
          table: "document_versions",
          id: op.id,
          patch: { deleted_at: new Date().toISOString() },
        },
        ...reset.undo,
      ],
    });
    setUrl("");
  };

  return (
    <PanelFrame label="Dokument" onClose={() => openDocument(null)}>
      <>
        {path.length ? (
          <p className="mb-2 truncate text-xs text-[var(--muted)]">
            {path.map((n, i) => (
              <a key={n.id} href={routeHash({ view: "docs", id: n.id })} className="hover:text-[var(--accent)]" title="Pokaż folder">
                {i ? " / " : "📂 "}
                {n.name}
              </a>
            ))}
          </p>
        ) : null}
        {editable ? null : (
          <p className="mb-2 rounded-md bg-[var(--hover)] px-2 py-1 text-xs text-[var(--muted)]" data-testid="doc-read-only">
            Dokument jest udostępniony Ci tylko do podglądu — nie da się go zmienić.
          </p>
        )}
        <div data-testid="doc-panel" data-panel-document={doc.id}>
          <fieldset disabled={!editable} className="m-0 flex min-w-0 items-start gap-2 border-0 p-0 disabled:opacity-60">
            <span aria-hidden className="mt-1 shrink-0 text-lg leading-tight" title={documentKindLabel(doc.kind, drive, DOCUMENT_KIND)}>
              {documentIcon(doc.kind, drive, KIND_ICON)}
            </span>
            <TitleField
              key={`${doc.id}:${doc.title}`}
              value={doc.title}
              max={255}
              label="Nazwa dokumentu"
              onSave={(title) => {
                const problem = documentTitleProblem(title);
                if (problem) return notify(problem);
                patch({ title }, "Zmieniono nazwę");
              }}
            />
            <span className="mt-1.5 shrink-0">
              <StatusChip status={doc.status} />
            </span>
          </fieldset>
        </div>

        {doc.kind === "email" ? <EmailSection doc={doc} docs={docs} onOpen={openDocument} editable={editable} /> : null}

        <LockedSections value={!editable}>
          <PanelSection id="details" title="Szczegóły">
            <div className="grid grid-cols-2 gap-3 @xl:grid-cols-3">
              <Field label="Status">
                <Select value={doc.status} title={DOCUMENT_STATUS_HINT[doc.status]} onChange={(e) => patch({ status: e.target.value }, `Status: ${DOCUMENT_STATUS[e.target.value as DocumentStatus]}`)}>
                  {(Object.keys(DOCUMENT_STATUS) as DocumentStatus[]).map((s) => (
                    <option key={s} value={s}>
                      {DOCUMENT_STATUS[s]}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Sygnatura">
                <CommitInput value={doc.number ?? ""} placeholder="np. UM/2026/14" onCommit={(v) => patch({ number: v.trim() || null }, "Zmieniono sygnaturę")} />
              </Field>
              <Field label="Folder">
                <Select
                  aria-label="Folder"
                  value={doc.folderId}
                  onChange={(e) => {
                    const target = folders.find((n) => n.id === e.target.value);
                    if (target) moveDocs([doc.id], target);
                  }}
                >
                  {folders.map((n) => (
                    <option key={n.id} value={n.id} disabled={n.id !== doc.folderId && !canEdit(n.listId)}>
                      {" ".repeat((n.depth - 1) * 2)}
                      {n.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Termin">
                <CommitInput type="date" value={doc.dueDate ?? ""} onCommit={(v) => patch({ due_date: v || null }, "Zmieniono termin")} />
              </Field>
              <Field label="Ważny do">
                <CommitInput type="date" value={doc.validUntil ?? ""} onCommit={(v) => patch({ valid_until: v || null }, "Zmieniono ważność")} />
              </Field>
            </div>
          </PanelSection>

          <PanelSection id="Opis" title={doc.kind === "note" ? "Treść" : doc.kind === "email" ? "Notatka" : "Opis"}>
            <textarea
              aria-label={doc.kind === "note" ? "Treść" : doc.kind === "email" ? "Notatka" : "Opis"}
              className={`${inputClass} field-sizing-content min-h-24 w-full`}
              value={description ?? doc.descriptionMd ?? ""}
              maxLength={20000}
              placeholder={doc.kind === "note" ? "Treść notatki…" : "Dodaj opis…"}
              onChange={(e) => setDescription(e.target.value)}
              onBlur={() => {
                if (description !== null) patch({ description_md: description.trim() ? description : null }, "Zapisano opis");
                setDescription(null);
              }}
            />
          </PanelSection>
        </LockedSections>

        {doc.kind === "file" || doc.kind === "link" ? (
          <PanelSection
            id="doc-versions"
            title="Wersje"
            count={versions.length + waiting.length || undefined}
            actions={
              editable && doc.kind === "file" ? (
                <>
                  <Button className="px-2 py-0.5 text-xs" onClick={() => picker.current?.click()}>
                    + Nowa wersja
                  </Button>
                  <input
                    ref={picker}
                    type="file"
                    multiple
                    hidden
                    aria-label="Wybierz plik nowej wersji"
                    onChange={(e) => {
                      void addVersions(doc, [...(e.target.files ?? [])]);
                      e.target.value = "";
                    }}
                  />
                </>
              ) : null
            }
          >
            {editable && doc.kind === "link" ? (
              <form
                className="mb-2 flex gap-1"
                onSubmit={(e) => {
                  e.preventDefault();
                  addLinkVersion();
                }}
              >
                <Input type="url" value={url} placeholder="https://… (nowa wersja)" aria-label="Adres nowej wersji" onChange={(e) => setUrl(e.target.value)} className="flex-1 text-sm" />
                <Button type="submit">Dodaj</Button>
              </form>
            ) : null}
            <ol className="flex flex-col-reverse gap-1 text-sm">
              {versions.map((v, i) => (
                <li key={v.id} className={`flex items-center gap-2 rounded-md border px-2 py-1 ${v.id === current?.id ? "border-[var(--accent)]" : "border-[var(--line)]"}`} data-version-id={v.id}>
                  <span className="w-7 shrink-0 text-xs text-[var(--muted)]">v{i + 1}</span>
                  {v.url ? (
                    <a href={v.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate hover:underline">
                      {driveIconPrefix(v.url)}
                      {v.name}
                    </a>
                  ) : (
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left hover:underline"
                      onClick={() =>
                        setShown({
                          id: v.id,
                          storagePath: v.storagePath,
                          name: v.name,
                          mime: v.mime,
                        })
                      }
                    >
                      {v.name}
                    </button>
                  )}
                  <span className="shrink-0 text-xs text-[var(--muted)]" title={when(v.uploadedAt)}>
                    {v.sizeBytes !== null ? formatBytes(v.sizeBytes) : ""} {new Date(v.uploadedAt).toLocaleDateString("pl-PL")}
                  </span>
                  {v.id === current?.id ? (
                    <span className="shrink-0 text-xs text-[var(--accent)]">bieżąca</span>
                  ) : editable ? (
                    <button type="button" className="shrink-0 text-xs text-[var(--muted)] hover:underline" onClick={() => patch({ current_version_id: v.id }, `Bieżąca: v${i + 1}`)}>
                      ustaw bieżącą
                    </button>
                  ) : null}
                </li>
              ))}
              {waiting.map((p) => (
                <li key={p.id} className="flex items-center gap-2 rounded-md border border-dashed border-[var(--line)] px-2 py-1" data-pending-id={p.id}>
                  <span className="w-7 shrink-0 text-xs text-[var(--muted)]">⏳</span>
                  <button
                    type="button"
                    className="min-w-0 flex-1 truncate text-left"
                    onClick={() =>
                      setShown({
                        id: p.id,
                        storagePath: null,
                        name: p.name,
                        mime: p.mime,
                      })
                    }
                  >
                    {p.name}
                  </button>
                  {p.failed ? (
                    <span className="text-xs text-[var(--danger)]" title={p.error ?? undefined}>
                      Nie wysłano ·{" "}
                      <button type="button" className="underline" onClick={() => api.retry(p.id)}>
                        ponów
                      </button>
                    </span>
                  ) : (
                    <span className="text-xs text-[var(--muted)]">{navigator.onLine ? "wysyłanie…" : "czeka na sieć"}</span>
                  )}
                </li>
              ))}
            </ol>
            {!versions.length && !waiting.length ? (
              <p className="text-xs text-[var(--muted)]">{doc.kind === "file" && editable ? "Brak pliku — przeciągnij go na dokument na liście albo „+ Nowa wersja”." : "Brak wersji."}</p>
            ) : null}
          </PanelSection>
        ) : null}

        <DocumentTasks doc={doc} />

        <RelationsSection doc={doc} docs={docs} editable={editable} canEdit={canEdit} onOpen={openDocument} />

        <DocumentHistory doc={doc} docs={docs} tree={tree} />

        <div className="mt-4 flex items-center justify-between gap-2 border-t border-[var(--line)] pt-3 text-xs text-[var(--muted)]">
          <span>
            {doc.createdAt ? `Dodano ${shortDate(doc.createdAt.slice(0, 10))}` : "Dodano teraz (jeszcze nie wysłane)"}
            {doc.updatedAt && doc.updatedAt !== doc.createdAt ? ` · zmieniono ${when(doc.updatedAt)}` : ""}
          </span>
          {editable ? (
            <span className="flex items-center gap-2">
              {doc.status === "ready" ? <Button onClick={() => patch({ status: "draft" }, "Otwarto ponownie")}>Otwórz ponownie</Button> : null}
              <Button kind="danger" onClick={remove}>
                Przenieś do kosza
              </Button>
            </span>
          ) : null}
        </div>
      </>
      {shown ? <PreviewDialog item={shown} onClose={() => setShown(null)} /> : null}
    </PanelFrame>
  );
}

/**
 * „Powiązane zadania”: zadania, które dokumentu wymagają, tworzą go albo go dotyczą — pogrupowane wg roli, otwarte
 * przed zamkniętymi. Klik w zadanie otwiera je w panelu (w miejscu dokumentu). „+ Powiąż” szuka zadań przestrzeni
 * dokumentu (najpierw z jego projektu), które wolno Ci zmieniać; „+ Nowe” dodaje zadanie (składnia szybkiego dodawania)
 * do projektu dokumentu — dokument przestrzeni: do jej Inboxu — od razu powiązane; pod zadaniem — wymagany status
 * i odłączenie.
 */
function DocumentTasks({ doc }: { doc: DocItem }) {
  const { store, data, today } = useAppEnv();
  const { run, notify } = useTaskActions();
  const rows = useLocalQuery<Row>(store, "select * from task_documents where document_id = ? and deleted_at is null", [doc.id], ["task_documents"]).rows;
  const links = useMemo(() => rows.map(taskDocumentFromRow), [rows]);
  const tasks = useMemo(() => new Map(data.tasks.map((t) => [t.id, t])), [data.tasks]);
  const [adding, setAdding] = useState<null | "link" | "new">(null);
  const [role, setRole] = useState<TaskDocumentRole>("requires");
  const [query, setQuery] = useState("");
  const [collapsed, toggleSection] = useSectionCollapsed("doc-tasks");

  const groups = ROLES.map((r) => {
    const items = links
      .filter((l) => l.role === r)
      .flatMap((link) => {
        const task = tasks.get(link.taskId);
        return task ? [{ link, task }] : [];
      });
    items.sort((a, b) => Number(!isOpen(a.task)) - Number(!isOpen(b.task)) || compareText(a.task.title, b.task.title));
    return { role: r, items };
  }).filter((g) => g.items.length);
  const hidden = links.filter((l) => !tasks.has(l.taskId)).length;
  const open = groups.reduce((n, g) => n + g.items.filter((i) => isOpen(i.task)).length, 0);
  const shown = links.length - hidden;

  // Kandydaci: ta sama przestrzeń (TP004), lista z prawem edycji (powiązanie to wiersz zadania), bez anulowanych.
  const linkable = useMemo(() => data.tasks.filter((t) => t.workspaceId === doc.workspaceId && t.status !== "cancelled" && listEditable(data, t.listId)), [data, doc.workspaceId]);
  const taken = new Set(links.filter((l) => l.role === role).map((l) => l.taskId));
  const needle = normalizeText(query.trim());
  const candidates = linkable
    .filter((t) => !taken.has(t.id) && !linkRoleProblem(t, role) && (!needle || normalizeText(t.title).includes(needle)))
    .sort((a, b) => Number(b.listId === doc.listId) - Number(a.listId === doc.listId) || Number(!isOpen(a)) - Number(!isOpen(b)) || compareText(a.title, b.title))
    .slice(0, 8);

  // Nowe zadanie: projekt dokumentu, a dokument z folderu przestrzeni — Inbox tej przestrzeni.
  const newListId = doc.listId ?? data.lists.find((l) => l.kind === "inbox" && l.workspaceId === doc.workspaceId)?.id;
  const canCreate = !!newListId && listEditable(data, newListId);
  const skipped = useRef<string | null>(null);

  const start = (mode: "link" | "new") => {
    if (collapsed) toggleSection();
    setAdding((a) => (a === mode && !collapsed ? null : mode));
    setQuery("");
  };
  /** Powiązanie dodawanego zadania — w tym samym zapisie co zadanie (jedno „Cofnij”). */
  const linkNew = ({ taskId, listId, task }: { taskId: string; listId: string; task: Record<string, unknown> }) => {
    if (data.lists.find((l) => l.id === listId)?.workspaceId !== doc.workspaceId) {
      skipped.current = "Zadanie trafiło do innej przestrzeni — nie powiązano go z dokumentem.";
      return { ops: [], undo: [] };
    }
    const target = { id: taskId, kind: typeof task.kind === "string" ? task.kind : "task", recurrence: task.recurrence ?? null };
    // Zadanie z powtarzaniem może tylko „dotyczyć” dokumentu.
    const fits = !linkRoleProblem(target, role);
    if (!fits) skipped.current = `Zadanie z powtarzaniem powiązano jako „${TASK_DOCUMENT_ROLE.reference.label}”.`;
    return linkDocumentOps({ task: target, documentId: doc.id, role: fits ? role : "reference" });
  };
  const link = (task: ViewTask) => {
    try {
      const made = linkDocumentOps({ task, documentId: doc.id, role, existing: links });
      if (!made.ops.length) return notify(`„${task.title}” jest już powiązane w tej roli.`);
      void run(made.ops, { text: `Powiązano „${task.title}” (${TASK_DOCUMENT_ROLE[role].label.toLowerCase()})`, undo: made.undo });
      setQuery("");
      setAdding(null);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <PanelSection
      id="doc-tasks"
      title="Powiązane zadania"
      count={shown ? (open && open !== shown ? `${open} otwarte z ${shown}` : shown) : undefined}
      data-testid="doc-tasks"
      actions={
        <>
          {linkable.length ? (
            <Button className="px-2 py-0.5 text-xs" onClick={() => start("link")} data-testid="doc-task-link">
              + Powiąż
            </Button>
          ) : null}
          {canCreate ? (
            <Button
              className="px-2 py-0.5 text-xs"
              onClick={() => start("new")}
              title={`Nowe zadanie w „${data.lists.find((l) => l.id === newListId)?.name ?? ""}”, od razu powiązane z dokumentem`}
              data-testid="doc-task-new"
            >
              + Nowe
            </Button>
          ) : null}
        </>
      }
    >
      {adding && !collapsed ? (
        <div className="mb-2 flex flex-col gap-2" data-testid="doc-task-form">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Rola zadania wobec dokumentu" value={role} onChange={(e) => setRole(e.target.value as TaskDocumentRole)} className="py-1 text-xs">
              {ROLES.map((r) => (
                <option key={r} value={r} title={TASK_DOCUMENT_ROLE[r].hint}>
                  {TASK_DOCUMENT_ROLE[r].label}
                </option>
              ))}
            </Select>
            {adding === "link" ? (
              <Input
                autoFocus
                value={query}
                placeholder="Szukaj zadania w przestrzeni…"
                aria-label="Szukaj zadania do powiązania"
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setAdding(null);
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    if (candidates[0]) link(candidates[0]);
                  }
                }}
                className="min-w-0 flex-1"
              />
            ) : (
              <span className="flex-1 text-xs text-[var(--muted)]">{TASK_DOCUMENT_ROLE[role].hint}</span>
            )}
            <Button kind="ghost" className="px-2 py-1 text-xs" onClick={() => setAdding(null)}>
              Anuluj
            </Button>
          </div>
          {adding === "new" ? (
            <div className="-my-2" data-testid="doc-task-new-form">
              <QuickAdd
                listId={newListId}
                placeholder="Nowe zadanie powiązane z dokumentem"
                autoFocus
                extraOps={linkNew}
                onAdded={(more) => {
                  if (skipped.current) notify(skipped.current);
                  skipped.current = null;
                  if (!more) setAdding(null);
                }}
                onCancel={() => setAdding(null)}
              />
            </div>
          ) : (
            <>
              <p className="text-xs text-[var(--muted)]">{TASK_DOCUMENT_ROLE[role].hint}</p>
              {candidates.length ? (
                <ul className="rounded-md border border-[var(--line)] text-sm" aria-label="Zadania do powiązania">
                  {candidates.map((t) => (
                    <li key={t.id}>
                      <button type="button" onClick={() => link(t)} className="flex w-full items-baseline gap-2 px-2 py-1 text-left hover:bg-[var(--hover)]">
                        <span className={`min-w-0 flex-1 truncate ${isOpen(t) ? "" : "text-[var(--muted)] line-through"}`}>{t.title}</span>
                        <span className="shrink-0 truncate text-xs text-[var(--muted)]">
                          {t.listId === doc.listId ? "" : (data.lists.find((l) => l.id === t.listId)?.name ?? "")}
                          {t.dueDate ? ` ${shortDate(t.dueDate)}` : ""}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-[var(--muted)]">{needle ? "Brak pasujących zadań w tej przestrzeni." : "Brak zadań, które można powiązać w tej roli."}</p>
              )}
            </>
          )}
        </div>
      ) : null}
      {groups.length ? (
        <div className="flex flex-col gap-2">
          {groups.map((g) => (
            <div key={g.role}>
              <h3 className="text-xs font-medium text-[var(--muted)]" title={TASK_DOCUMENT_ROLE[g.role].hint}>
                {TASK_DOCUMENT_ROLE[g.role].label}
              </h3>
              <ul>
                {g.items.map(({ link: l, task }) => (
                  <RelatedTask key={l.id} link={l} task={task} doc={doc} today={today} editable={listEditable(data, task.listId)} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : adding || hidden ? null : (
        <p className="text-xs text-[var(--muted)]">
          Żadne zadanie nie wymaga, nie tworzy ani nie dotyczy tego dokumentu.{linkable.length || canCreate ? " Dodasz je przyciskiem „+ Powiąż” albo „+ Nowe”." : ""}
        </p>
      )}
      {hidden ? (
        <p className="mt-1 text-xs text-[var(--muted)]">
          {plural(hidden, ["zadanie jest", "zadania są", "zadań jest"])} niedostępne na tym urządzeniu (w koszu, w zarchiwizowanej albo ukrytej liście).
        </p>
      ) : null}
    </PanelSection>
  );
}

/**
 * Wiersz zadania jak w listach (`TaskItem`: odhaczanie, klik otwiera panel), pod nim przy „wymaga” — czy dokument
 * wystarcza i wymagany status, oraz odłączenie (tylko z prawem edycji listy zadania).
 */
function RelatedTask({ link, task, doc, today, editable }: { link: TaskDocLink; task: ViewTask; doc: DocItem; today: LocalDate; editable: boolean }) {
  const { run } = useTaskActions();
  const note = link.role === "requires" ? requirement(doc.status, link.requiredStatus ?? "ready", link.waivedAt) : null;
  if (!note && !editable) return <TaskItem task={task} today={today} selectable={false} />;
  const unlink = () => {
    const made = unlinkDocumentOps(link);
    void run(made.ops, { text: `Odłączono „${task.title}” od dokumentu`, undo: made.undo });
  };
  return (
    <>
      <TaskItem task={task} today={today} selectable={false} />
      <li className="flex flex-wrap items-center gap-2 pb-1 pl-9 text-xs" data-testid="doc-task-link-row">
        {note ? <span className={note.ok ? "text-[var(--muted)]" : "text-[var(--danger)]"}>{note.text}</span> : null}
        {note && editable ? (
          <Select
            aria-label={`Wymagany status dla „${task.title}”`}
            value={link.requiredStatus ?? "ready"}
            onChange={(e) => {
              const made = requiredStatusOps(link, e.target.value as RequiredDocumentStatus);
              if (made.ops.length) void run(made.ops, { text: `Wymagany status: ${REQUIRED_DOCUMENT_STATUS[e.target.value as RequiredDocumentStatus]}`, undo: made.undo });
            }}
            className="w-auto py-0 text-xs"
          >
            {(Object.keys(REQUIRED_DOCUMENT_STATUS) as RequiredDocumentStatus[]).map((s) => (
              <option key={s} value={s}>
                {REQUIRED_DOCUMENT_STATUS[s]}
              </option>
            ))}
          </Select>
        ) : null}
        {editable ? (
          <button type="button" onClick={unlink} className="ml-auto text-[var(--muted)] hover:text-[var(--danger)]" title="Odłącz zadanie od dokumentu (zadanie zostaje)" aria-label={`Odłącz „${task.title}”`}>
            ✕ odłącz
          </button>
        ) : null}
      </li>
    </>
  );
}

function requirement(status: DocumentStatus, required: RequiredDocumentStatus, waivedAt: string | null): { text: string; ok: boolean } {
  const need = `wymagany status: ${REQUIRED_DOCUMENT_STATUS[required]}`;
  if (statusSatisfies(status, required)) return { text: `✓ ${need}`, ok: true };
  if (waivedAt) return { text: `${need} · ukończono mimo braku`, ok: true };
  return { text: `⚠ ${need} — wstrzymuje ukończenie`, ok: false };
}
