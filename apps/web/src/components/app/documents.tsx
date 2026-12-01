"use client";

/**
 * Dokumenty projektu (SPECYFIKACJA M23, etapy D1–D3): `#/docs` i `#/docs/<folder>`. Drzewo folderów
 * przestrzeni (folder główny każdego projektu ma jego nazwę) z folderami inteligentnymi, lista
 * dokumentów folderu, panel dokumentu z polami, statusem i wersjami. Pliki wersji idą zwykłą kolejką
 * plików (`AttachmentsProvider` → `document_versions` po wysyłce), więc działa offline. Przeciąganie:
 * pliki z systemu na folder (nowe dokumenty) albo na dokument (nowa wersja), dokumenty i foldery na
 * folder w drzewie (przeniesienie). Dostęp: folder projektu jak lista (`listEditable`), folder
 * przestrzeni jak rola w przestrzeni. Pliki `.eml` (przeciągnięte albo „✉️ Maile”) to import maili
 * (`lib/email-import.ts`); panel maila, relacje i historia — `document-extras.tsx`.
 */
import {
  DOCUMENT_KIND,
  DOCUMENT_STATUS,
  DOCUMENT_STATUS_HINT,
  canEditScope,
  createDocumentOps,
  createFolderOps,
  currentVersion,
  deleteDocumentsOps,
  deleteFolderOps,
  documentPatchOps,
  documentTitleProblem,
  documentVersions,
  duplicateVersion,
  fileProblem,
  findNode,
  flattenFolders,
  folderDocs,
  folderNameProblem,
  folderPath,
  folderTree,
  formatBytes,
  linkVersionOp,
  moveDocumentsOps,
  moveFolderOps,
  moveFolderProblem,
  parseHttpUrl,
  plural,
  projectFolderId,
  renameFolderOps,
  reopenDocumentOps,
  searchDocs,
  sha256Hex,
  smartFolderDocs,
  titleFromFileName,
  versionLocked,
  type DocItem,
  type DocVersion,
  type DocumentKind,
  type DocumentStatus,
  type FolderNode,
  type SmartFolder,
  type TaskOp,
} from "@taskplanner/core";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { useDocuments, type DocumentsData } from "@/lib/documents";
import { isEmailFile, prepareEmailImport } from "@/lib/email-import";
import { useLocalQuery } from "@/lib/local-store";
import { routeHash } from "@/lib/route";

import { useAppEnv } from "./app-env";
import { PreviewDialog, useAttachments } from "./attachments";
import { DocumentHistory, EmailSection, RelationsSection } from "./document-extras";
import { useTaskActions } from "./task-item";
import { Button, CommitInput, Input, Select } from "./ui";

const SMART: { id: SmartFolder; icon: string; label: string; hint: string }[] = [
  {
    id: "missing",
    icon: "❗",
    label: "Brakujące",
    hint: "Dokumenty w statusie „Wymagany” — potrzebne, a jeszcze ich nie ma.",
  },
  {
    id: "review",
    icon: "👀",
    label: "Do akceptacji",
    hint: "Dokumenty czekające na sprawdzenie.",
  },
  {
    id: "expiring",
    icon: "⏳",
    label: "Wygasające",
    hint: "Ważność kończy się w ciągu 30 dni albo już minęła.",
  },
  {
    id: "workspace",
    icon: "🗄",
    label: "Poza projektami",
    hint: "Dokumenty w folderach przestrzeni (wspólne dla kilku projektów).",
  },
];
const isSmart = (id: string | undefined): id is SmartFolder => SMART.some((s) => s.id === id);

const KIND_ICON: Record<DocumentKind, string> = {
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

/** Przeciągane w obrębie widoku (dane w `dataTransfer`). */
const DOCS_MIME = "application/x-tp-docs";
const FOLDER_MIME = "application/x-tp-folder";

const go = (id?: string) => {
  window.location.hash = routeHash({ view: "docs", id });
};
const when = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pl-PL", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";
const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");

type Shown = {
  id: string;
  storagePath: string | null;
  name: string;
  mime: string | null;
};

/** Czy wolno zmieniać zawartość folderu / dokument: projekt jak lista, folder przestrzeni jak rola. */
function useCanEdit(data: AppData, workspaceId: string | null) {
  const role = data.workspaces.find((w) => w.id === workspaceId)?.role;
  return (listId: string | null) => (listId ? listEditable(data, listId) : canEditScope(role));
}

export function DocumentsView({ id }: { id?: string }) {
  const { store, data, workspaceId: shellWorkspace } = useAppEnv();
  // Przestrzeń: z otwartego folderu, z przełącznika powłoki albo wybrana tutaj („Wszystkie”).
  const [picked, setPicked] = useState<string | null>(null);
  const fromRoot = id ? data.lists.find((l) => projectFolderId(l.id) === id)?.workspaceId : undefined;
  const folderScope = useLocalQuery<{ scope_id: string }>(store, "select scope_id from doc_folders where id = ?", [id ?? ""], ["doc_folders"]).rows[0]?.scope_id;
  const workspaceId = fromRoot ?? folderScope ?? shellWorkspace ?? picked ?? data.workspaces[0]?.id ?? null;
  const docs = useDocuments(store, workspaceId);

  if (!data.workspaces.length) return <p className="py-6 text-sm text-[var(--muted)]">Brak przestrzeni.</p>;
  return (
    <DocumentsScreen
      key={workspaceId ?? ""}
      id={id}
      workspaceId={workspaceId!}
      docs={docs}
      picker={
        shellWorkspace ? null : (
          <Select
            aria-label="Przestrzeń"
            className="w-full text-sm"
            value={workspaceId ?? ""}
            onChange={(e) => {
              setPicked(e.target.value);
              go();
            }}
          >
            {data.workspaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </Select>
        )
      }
    />
  );
}

function DocumentsScreen({ id, workspaceId, docs, picker }: { id?: string; workspaceId: string; docs: DocumentsData; picker: ReactNode }) {
  const { data, today, store } = useAppEnv();
  const { run, notify } = useTaskActions();
  const api = useAttachments();
  const canEdit = useCanEdit(data, workspaceId);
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
  const tree = useMemo(() => folderTree(workspaceId, docs.folders, lists, docs.documents), [workspaceId, docs.folders, lists, docs.documents]);
  const smart = isSmart(id) ? id : null;
  const node = id && !smart ? findNode(tree, id) : null;
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [adding, setAdding] = useState<null | "folder" | "link" | "note" | "required">(null);
  const picker2 = useRef<HTMLInputElement>(null);
  const mailPicker = useRef<HTMLInputElement>(null);

  const workspace = data.workspaces.find((w) => w.id === workspaceId);
  const folderEditable = node ? canEdit(node.listId) : !smart && canEdit(null);
  const shown: DocItem[] = query.trim() ? searchDocs(docs.documents, query) : smart ? smartFolderDocs(smart, docs.documents, today) : node ? folderDocs(docs.documents, node.id) : [];
  const subfolders = query.trim() || smart ? [] : node ? node.children : tree;
  const doc = docs.documents.find((d) => d.id === selected) ?? null;

  // ── Akcje ──────────────────────────────────────────────────────────────────────────────────

  /** Nowe dokumenty z plików w folderze (najpierw wiersze dokumentów, potem pliki do kolejki). */
  const addFiles = async (target: FolderNode, files: readonly File[]) => {
    if (!canEdit(target.listId)) return notify("Ten folder jest tylko do podglądu.");
    const problems = files.map((f) => fileProblem({ name: f.name, mime: f.type, size: f.size })).filter(Boolean);
    if (problems.length) notify(problems.join(" "));
    const all = files.filter((f) => !fileProblem({ name: f.name, mime: f.type, size: f.size }));
    const mails = all.filter(isEmailFile);
    if (mails.length) await importEmails(target, mails);
    const ok = all.filter((f) => !isEmailFile(f));
    if (!ok.length) return;
    const created = ok.map((f) => ({
      file: f,
      doc: createDocumentOps({
        folder: target,
        kind: "file",
        title: titleFromFileName(f.name),
      }),
    }));
    const ops = [...new Map(created.flatMap((c) => c.doc.ops).map((o) => [`${o.table}:${o.id}`, o])).values()];
    const saved = await run(ops, {
      text: `Dodano ${plural(ok.length, ["dokument", "dokumenty", "dokumentów"])} do „${target.name}”`,
      undo: created.flatMap((c) => c.doc.undo),
    });
    if (!saved) return;
    for (const c of created)
      await api.addDocumentFiles(c.doc.id, [
        {
          file: c.file,
          name: c.file.name,
          sha256: await sha256Hex(await c.file.arrayBuffer()),
        },
      ]);
    if (created.length === 1) setSelected(created[0]!.doc.id);
  };

  /** Maile `.eml`: dokument maila + dokumenty załączników, potem pliki do kolejki; maile już obecne pomija. */
  const importEmails = async (target: FolderNode, files: readonly File[]) => {
    const batch = await prepareEmailImport(store, files, target, workspaceId);
    if (batch.problems.length) notify(batch.problems.join(" "));
    const skipped = batch.skipped ? ` (${plural(batch.skipped, ["mail już był", "maile już były", "maili już było"])})` : "";
    if (!batch.added.length) {
      if (batch.skipped) notify(`Nic nowego${skipped}.`);
      return;
    }
    const saved = await run(batch.ops, {
      text: `Zaimportowano ${plural(batch.added.length, ["mail", "maile", "maili"])} do „${target.name}”${skipped}`,
      undo: batch.undo,
    });
    if (!saved) return;
    for (const [documentId, files] of batch.files) await api.addDocumentFiles(documentId, files);
    if (batch.added.length === 1) setSelected(batch.added[0]!);
  };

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

  const moveFolder = (folderId: string, target: FolderNode | null) => {
    const moving = findNode(tree, folderId);
    if (!moving?.folder) return;
    const problem = moveFolderProblem(tree, folderId, target);
    if (problem) return notify(problem);
    if (!canEdit(moving.listId) || !canEdit(target?.listId ?? null)) return notify("Brak uprawnień do przeniesienia tego folderu.");
    const moved = moveFolderOps(moving.folder, target);
    void run(moved.ops, {
      text: `Przeniesiono folder „${moving.name}”`,
      undo: moved.undo,
    });
  };

  const dropOnFolder = (target: FolderNode | null) => (e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const docIds = e.dataTransfer.getData(DOCS_MIME);
    const folderId = e.dataTransfer.getData(FOLDER_MIME);
    if (docIds && target) moveDocs(JSON.parse(docIds) as string[], target);
    else if (folderId) moveFolder(folderId, target);
    else if (target && e.dataTransfer.files.length) void addFiles(target, [...e.dataTransfer.files]);
  };

  const submitAdding = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") ?? "");
    if (adding === "folder") {
      const problem = folderNameProblem(name);
      if (problem) return notify(problem);
      try {
        const made = createFolderOps({ workspaceId, parent: node, name });
        void run(made.ops, {
          text: `Dodano folder „${name.trim()}”`,
          undo: made.undo,
        });
      } catch (error) {
        return notify(error instanceof Error ? error.message : String(error));
      }
    } else if (node) {
      const problem = documentTitleProblem(name);
      if (problem) return notify(problem);
      const url = adding === "link" ? parseHttpUrl(String(form.get("url") ?? "")) : null;
      if (adding === "link" && !url) return notify("Podaj adres zaczynający się od http:// albo https://");
      const made = createDocumentOps({
        folder: node,
        kind: adding === "link" ? "link" : adding === "note" ? "note" : "file",
        title: name,
        status: adding === "required" ? "required" : "draft",
      });
      const ops: TaskOp[] = url ? [...made.ops, linkVersionOp(made.id, url.href)] : made.ops;
      void run(ops, { text: `Dodano „${name.trim()}”`, undo: made.undo });
      setSelected(made.id);
    }
    setAdding(null);
  };

  const removeFolder = (target: FolderNode) => {
    if (!target.folder) return;
    if (target.total && !window.confirm(`Przenieść do kosza folder „${target.name}” z ${plural(target.total, ["dokumentem", "dokumentami", "dokumentami"])}?`)) return;
    const removed = deleteFolderOps(docs.folders, docs.documents, target.id);
    void run(removed.ops, {
      text: `Folder „${target.name}” w koszu`,
      undo: removed.undo,
    });
    if (id === target.id) go(target.parentId ?? undefined);
  };

  // ── Widok ──────────────────────────────────────────────────────────────────────────────────

  const crumbs = node ? folderPath(tree, node.id) : [];
  const title = smart ? SMART.find((s) => s.id === smart)!.label : node ? node.name : "Dokumenty";
  return (
    <div className="flex min-h-full flex-col gap-3 md:flex-row" data-testid="documents">
      <nav aria-label="Foldery dokumentów" className="flex w-full shrink-0 flex-col gap-2 md:w-60">
        {picker}
        <Input type="search" placeholder="Szukaj dokumentu…" aria-label="Szukaj dokumentu" value={query} onChange={(e) => setQuery(e.target.value)} className="text-sm" />
        <ul className="flex flex-col text-sm">
          {SMART.map((s) => (
            <li key={s.id}>
              <a
                href={routeHash({ view: "docs", id: s.id })}
                title={s.hint}
                className={`flex items-center gap-2 rounded px-2 py-1 hover:bg-[var(--hover)] ${smart === s.id ? "bg-[var(--hover)] font-medium" : ""}`}
              >
                <span aria-hidden>{s.icon}</span>
                <span className="flex-1">{s.label}</span>
                <span className="text-xs text-[var(--muted)]">{smartFolderDocs(s.id, docs.documents, today).length || ""}</span>
              </a>
            </li>
          ))}
        </ul>
        <a
          href={routeHash({ view: "docs" })}
          className={`rounded px-2 py-1 text-sm hover:bg-[var(--hover)] ${!id ? "bg-[var(--hover)] font-medium" : ""}`}
          onDragOver={(e) => e.dataTransfer.types.includes(FOLDER_MIME) && e.preventDefault()}
          onDrop={dropOnFolder(null)}
        >
          🗂 {workspace?.name ?? "Przestrzeń"}
        </a>
        <ul className="flex flex-col text-sm" aria-label="Drzewo folderów">
          {tree.map((n) => (
            <TreeItem key={n.id} node={n} current={id} onDrop={dropOnFolder} canEdit={canEdit} />
          ))}
        </ul>
      </nav>

      {/* Lista i panel obok siebie dopiero, gdy kontener ma ≥ 48rem — inaczej lista ściska się do kilku znaków. */}
      <div className="@container min-w-0 flex-1">
        <div className="flex flex-col gap-3 @3xl:flex-row">
          <section className="flex min-w-0 flex-1 flex-col gap-2">
            <header className="flex flex-wrap items-center gap-2">
              <div className="min-w-[14rem] flex-1">
                {crumbs.length > 1 ? (
                  <p className="truncate text-xs text-[var(--muted)]">
                    {crumbs.slice(0, -1).map((c) => (
                      <a key={c.id} href={routeHash({ view: "docs", id: c.id })} className="hover:underline">
                        {c.name} /{" "}
                      </a>
                    ))}
                  </p>
                ) : null}
                {node?.folder && !node.root && folderEditable && !query.trim() ? (
                  <FolderTitle key={node.id} node={node} />
                ) : (
                  <h1 className="truncate text-xl font-semibold">{query.trim() ? `Wyniki: „${query.trim()}”` : title}</h1>
                )}
                {node?.root ? <p className="text-xs text-[var(--muted)]">Folder projektu — nazwa jak projekt</p> : null}
              </div>
              {folderEditable && !query.trim() ? (
                <div className="flex flex-wrap gap-1">
                  <Button className="px-2 py-1 text-xs" onClick={() => setAdding("folder")} disabled={!!node && node.depth >= 8}>
                    📁 Folder
                  </Button>
                  {node ? (
                    <>
                      <Button className="px-2 py-1 text-xs" onClick={() => picker2.current?.click()}>
                        📎 Pliki
                      </Button>
                      <Button className="px-2 py-1 text-xs" onClick={() => mailPicker.current?.click()} title="Import wiadomości .eml (np. przeciągniętych z programu pocztowego) — każdy mail to dokument, załączniki osobno">
                        ✉️ Maile
                      </Button>
                      <input
                        ref={mailPicker}
                        type="file"
                        multiple
                        hidden
                        accept=".eml,message/rfc822"
                        aria-label="Wybierz maile .eml"
                        onChange={(e) => {
                          void addFiles(node, [...(e.target.files ?? [])]);
                          e.target.value = "";
                        }}
                      />
                      <Button className="px-2 py-1 text-xs" onClick={() => setAdding("link")}>
                        🔗 Link
                      </Button>
                      <Button className="px-2 py-1 text-xs" onClick={() => setAdding("note")}>
                        📝 Notatka
                      </Button>
                      <Button className="px-2 py-1 text-xs" onClick={() => setAdding("required")} title={DOCUMENT_STATUS_HINT.required}>
                        ❗ Wymagany
                      </Button>
                      <input
                        ref={picker2}
                        type="file"
                        multiple
                        hidden
                        aria-label="Wybierz pliki dokumentów"
                        onChange={(e) => {
                          void addFiles(node, [...(e.target.files ?? [])]);
                          e.target.value = "";
                        }}
                      />
                    </>
                  ) : null}
                  {node?.folder && !node.root ? (
                    <Button className="px-2 py-1 text-xs hover:text-[var(--danger)]" onClick={() => removeFolder(node)} title="Usuń folder">
                      🗑 Usuń
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </header>

            {adding ? (
              <form className="flex flex-wrap items-center gap-2" onSubmit={submitAdding} data-testid="doc-add-form">
                <Input
                  name="name"
                  autoFocus
                  required
                  placeholder={adding === "folder" ? "Nazwa folderu" : "Nazwa dokumentu"}
                  aria-label={adding === "folder" ? "Nazwa folderu" : "Nazwa dokumentu"}
                  className="min-w-48 flex-1 text-sm"
                  onKeyDown={(e) => e.key === "Escape" && setAdding(null)}
                />
                {adding === "link" ? <Input name="url" type="url" required placeholder="https://…" aria-label="Adres linku" className="min-w-48 flex-1 text-sm" /> : null}
                <Button type="submit" kind="primary">
                  Dodaj
                </Button>
                <Button type="button" onClick={() => setAdding(null)}>
                  Anuluj
                </Button>
              </form>
            ) : null}

            <div
              className="flex min-h-40 flex-1 flex-col gap-1 rounded-md"
              onDragOver={(e) => node && folderEditable && hasFiles(e) && e.preventDefault()}
              onDrop={node ? dropOnFolder(node) : undefined}
            >
              {subfolders.length ? (
                <ul className="flex flex-col gap-0.5" aria-label="Foldery">
                  {subfolders.map((f) => (
                    <li key={f.id}>
                      <a
                        href={routeHash({ view: "docs", id: f.id })}
                        className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-[var(--hover)]"
                        onDragOver={(e) => canEdit(f.listId) && e.preventDefault()}
                        onDrop={dropOnFolder(f)}
                      >
                        <span aria-hidden>{f.root ? "📂" : "📁"}</span>
                        <span className="flex-1 truncate">{f.name}</span>
                        <span className="text-xs text-[var(--muted)]">{f.total ? plural(f.total, ["dokument", "dokumenty", "dokumentów"]) : ""}</span>
                      </a>
                    </li>
                  ))}
                </ul>
              ) : null}
              {shown.length ? (
                <ul className="flex flex-col divide-y divide-[var(--line)] rounded-md border border-[var(--line)]" aria-label="Dokumenty">
                  {shown.map((d) => (
                    <DocRow
                      key={d.id}
                      doc={d}
                      versions={docs.versions}
                      selected={d.id === selected}
                      folder={smart || query.trim() ? (findNode(tree, d.folderId)?.name ?? "") : null}
                      draggable={canEdit(d.listId)}
                      onOpen={() => setSelected(d.id)}
                      onDropFiles={(files) => void addVersions(d, files)}
                    />
                  ))}
                </ul>
              ) : !subfolders.length ? (
                <p className="px-2 py-6 text-sm text-[var(--muted)]">
                  {query.trim()
                    ? "Nic nie znaleziono."
                    : smart
                      ? "Brak dokumentów."
                      : node
                        ? folderEditable
                          ? "Folder jest pusty — przeciągnij tu pliki albo dodaj dokument."
                          : "Folder jest pusty."
                        : "Brak folderów."}
                </p>
              ) : null}
            </div>
          </section>

          {doc ? (
            <DocPanel
              key={doc.id}
              doc={doc}
              docs={docs}
              tree={tree}
              editable={canEdit(doc.listId)}
              canEdit={canEdit}
              onClose={() => setSelected(null)}
              onMove={(target) => moveDocs([doc.id], target)}
              onOpen={setSelected}
              onAddVersions={(files) => void addVersions(doc, files)}
            />
          ) : null}
        </div>
      </div>
    </div>
  );

  /** Pliki jako nowe wersje dokumentu (z pytaniem o „Gotowy” i o duplikat). */
  async function addVersions(target: DocItem, files: readonly File[]) {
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
  }
}

function TreeItem({ node, current, onDrop, canEdit }: { node: FolderNode; current?: string; onDrop: (target: FolderNode) => (e: DragEvent) => void; canEdit: (listId: string | null) => boolean }) {
  const inPath = current ? current === node.id || flattenFolders(node.children).some((c) => c.id === current) : false;
  const [open, setOpen] = useState<boolean | null>(null);
  const expanded = open ?? inPath;
  const [over, setOver] = useState(false);
  const editable = canEdit(node.listId);
  return (
    <li>
      <div
        className={`flex items-center rounded ${current === node.id ? "bg-[var(--hover)] font-medium" : ""} ${over ? "outline-2 outline-dashed outline-[var(--accent)]" : ""}`}
        style={{ paddingLeft: `${(node.depth - 1) * 12}px` }}
        onDragOver={(e) => {
          if (!editable) return;
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          onDrop(node)(e);
        }}
      >
        <button
          type="button"
          aria-label={expanded ? "Zwiń" : "Rozwiń"}
          className={`w-5 shrink-0 text-xs text-[var(--muted)] ${node.children.length ? "" : "invisible"}`}
          onClick={() => setOpen(!expanded)}
        >
          {expanded ? "▾" : "▸"}
        </button>
        <a
          href={routeHash({ view: "docs", id: node.id })}
          className="flex min-w-0 flex-1 items-center gap-1.5 py-1 pr-2 hover:underline"
          draggable={!!node.folder && !node.root && editable}
          onDragStart={(e) => {
            e.dataTransfer.setData(FOLDER_MIME, node.id);
            e.dataTransfer.effectAllowed = "move";
          }}
          data-folder-id={node.id}
        >
          <span aria-hidden>{node.root ? "📂" : "📁"}</span>
          <span className="truncate">{node.name}</span>
          {node.total ? <span className="ml-auto text-xs text-[var(--muted)]">{node.total}</span> : null}
        </a>
      </div>
      {expanded && node.children.length ? (
        <ul>
          {node.children.map((c) => (
            <TreeItem key={c.id} node={c} current={current} onDrop={onDrop} canEdit={canEdit} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Nazwa folderu jako tytuł; ołówek obok przełącza na pole zmiany nazwy. */
function FolderTitle({ node }: { node: FolderNode }) {
  const { run, notify } = useTaskActions();
  const [name, setName] = useState<string | null>(null);
  if (name !== null) {
    return (
      <form
        className="flex max-w-md gap-1"
        onSubmit={(e) => {
          e.preventDefault();
          const problem = folderNameProblem(name);
          if (problem) return notify(problem);
          const renamed = renameFolderOps(node.folder!, name);
          void run(renamed.ops, {
            text: `Folder „${name.trim()}”`,
            undo: renamed.undo,
          });
          setName(null);
        }}
      >
        <Input value={name} autoFocus aria-label="Nowa nazwa folderu" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setName(null)} className="min-w-0 flex-1 text-sm" />
        <Button type="submit" kind="primary">
          Zapisz
        </Button>
        <Button type="button" onClick={() => setName(null)}>
          Anuluj
        </Button>
      </form>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h1 className="truncate text-xl font-semibold">{node.name}</h1>
      <button
        type="button"
        className="shrink-0 rounded px-1 text-sm text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--foreground)]"
        onClick={() => setName(node.name)}
        title="Zmień nazwę folderu"
        aria-label="Zmień nazwę folderu"
      >
        ✎
      </button>
    </div>
  );
}

function DocRow({
  doc,
  versions,
  selected,
  folder,
  draggable,
  onOpen,
  onDropFiles,
}: {
  doc: DocItem;
  versions: readonly DocVersion[];
  selected: boolean;
  folder: string | null;
  draggable: boolean;
  onOpen: () => void;
  onDropFiles: (files: File[]) => void;
}) {
  const [over, setOver] = useState(false);
  const count = documentVersions(versions, doc.id).length;
  const { pending } = useAttachments();
  const waiting = pending.filter((p) => p.documentId === doc.id && !versions.some((v) => v.id === p.id)).length;
  return (
    <li
      data-document-id={doc.id}
      className={`flex cursor-pointer items-center gap-2 px-2 py-1.5 text-sm hover:bg-[var(--hover)] ${selected ? "bg-[var(--hover)]" : ""} ${over ? "outline-2 outline-dashed outline-[var(--accent)]" : ""}`}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(DOCS_MIME, JSON.stringify([doc.id]));
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        if (!draggable || !hasFiles(e) || doc.kind !== "file") return;
        e.preventDefault();
        e.stopPropagation();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        onDropFiles([...e.dataTransfer.files]);
      }}
      onClick={onOpen}
    >
      <span aria-hidden>{KIND_ICON[doc.kind]}</span>
      <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={onOpen}>
        {doc.title}
        {doc.number ? <span className="ml-2 text-xs text-[var(--muted)]">{doc.number}</span> : null}
        {folder ? <span className="ml-2 text-xs text-[var(--muted)]">· {folder}</span> : null}
      </button>
      {waiting ? <span className="text-xs text-[var(--muted)]">⏳ {waiting}</span> : null}
      {count ? <span className="text-xs text-[var(--muted)]">v{count}</span> : null}
      <StatusChip status={doc.status} />
    </li>
  );
}

export function StatusChip({ status }: { status: DocumentStatus }) {
  return (
    <span className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${STATUS_CLASS[status]}`} title={DOCUMENT_STATUS_HINT[status]}>
      {DOCUMENT_STATUS[status]}
    </span>
  );
}

function DocPanel({
  doc,
  docs,
  tree,
  editable,
  canEdit,
  onClose,
  onMove,
  onAddVersions,
  onOpen,
}: {
  doc: DocItem;
  docs: DocumentsData;
  tree: FolderNode[];
  editable: boolean;
  canEdit: (listId: string | null) => boolean;
  onClose: () => void;
  onMove: (target: FolderNode) => void;
  onAddVersions: (files: File[]) => void;
  onOpen: (id: string) => void;
}) {
  const { run, notify } = useTaskActions();
  const api = useAttachments();
  const [shown, setShown] = useState<Shown | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [url, setUrl] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const versions = documentVersions(docs.versions, doc.id);
  const current = currentVersion(doc, docs.versions);
  const waiting = api.pending.filter((p) => p.documentId === doc.id && !versions.some((v) => v.id === p.id));
  const patch = (fields: Parameters<typeof documentPatchOps>[1], text: string) => {
    const changed = documentPatchOps(doc, fields);
    if (changed.ops.length) void run(changed.ops, { text, undo: changed.undo });
  };
  const targets = flattenFolders(tree).filter((n) => n.id !== doc.folderId && canEdit(n.listId));
  const panel = useRef<HTMLElement>(null);
  // Pod listą (wąski kontener) panel mógłby się otworzyć poza ekranem — przewiń do niego.
  useEffect(() => {
    const el = panel.current;
    if (el?.parentElement && getComputedStyle(el.parentElement).flexDirection === "column") el.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  return (
    <aside
      ref={panel}
      className="flex w-full max-w-2xl shrink-0 flex-col gap-3 border-t border-[var(--line)] pt-3 @3xl:w-96 @3xl:border-t-0 @3xl:border-l @3xl:pt-0 @3xl:pl-3"
      aria-label={`Dokument ${doc.title}`}
      data-testid="doc-panel"
    >
      <header className="flex items-start gap-2">
        <span aria-hidden className="pt-1">
          {KIND_ICON[doc.kind]}
        </span>
        <CommitInput
          value={doc.title}
          disabled={!editable}
          aria-label="Nazwa dokumentu"
          className="flex-1 font-medium"
          onCommit={(v) => {
            const problem = documentTitleProblem(v);
            if (problem) return notify(problem);
            patch({ title: v.trim() }, "Zmieniono nazwę");
          }}
        />
        <button type="button" aria-label="Zamknij" onClick={onClose} className="px-1 pt-1 opacity-70 hover:opacity-100">
          ✕
        </button>
      </header>
      <p className="text-xs text-[var(--muted)]">
        {DOCUMENT_KIND[doc.kind]} ·{" "}
        {folderPath(tree, doc.folderId)
          .map((n) => n.name)
          .join(" / ")}
        {doc.updatedAt ? ` · zmieniono ${when(doc.updatedAt)}` : ""}
      </p>
      {doc.kind === "email" ? <EmailSection doc={doc} docs={docs} onOpen={onOpen} /> : null}

      <div className="grid grid-cols-2 gap-2 text-sm">
        <label className="col-span-2 flex flex-col gap-1">
          <span className="text-xs font-medium">Status</span>
          <Select
            value={doc.status}
            disabled={!editable}
            onChange={(e) => patch({ status: e.target.value }, `Status: ${DOCUMENT_STATUS[e.target.value as DocumentStatus]}`)}
            title={DOCUMENT_STATUS_HINT[doc.status]}
          >
            {(Object.keys(DOCUMENT_STATUS) as DocumentStatus[]).map((s) => (
              <option key={s} value={s}>
                {DOCUMENT_STATUS[s]}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium">Sygnatura</span>
          <CommitInput value={doc.number ?? ""} disabled={!editable} placeholder="np. UM/2026/14" onCommit={(v) => patch({ number: v.trim() || null }, "Zmieniono sygnaturę")} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium">Termin</span>
          <CommitInput type="date" value={doc.dueDate ?? ""} disabled={!editable} onCommit={(v) => patch({ due_date: v || null }, "Zmieniono termin")} />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium">Ważny do</span>
          <CommitInput type="date" value={doc.validUntil ?? ""} disabled={!editable} onCommit={(v) => patch({ valid_until: v || null }, "Zmieniono ważność")} />
        </label>
        {editable && targets.length ? (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium">Przenieś do</span>
            <Select
              value=""
              onChange={(e) => {
                const target = targets.find((n) => n.id === e.target.value);
                if (target) onMove(target);
              }}
            >
              <option value="">— folder —</option>
              {targets.map((n) => (
                <option key={n.id} value={n.id}>
                  {"  ".repeat(n.depth - 1)}
                  {n.name}
                </option>
              ))}
            </Select>
          </label>
        ) : null}
      </div>

      <label className="flex flex-col gap-1 text-sm">
        <span className="text-xs font-medium">{doc.kind === "note" ? "Treść" : doc.kind === "email" ? "Notatka" : "Opis"}</span>
        <textarea
          className="min-h-24 rounded-md border border-[var(--line)] bg-transparent px-2 py-1.5 text-sm"
          value={description ?? doc.descriptionMd ?? ""}
          disabled={!editable}
          maxLength={20000}
          onChange={(e) => setDescription(e.target.value)}
          onBlur={() => {
            if (description !== null) patch({ description_md: description.trim() ? description : null }, "Zapisano opis");
            setDescription(null);
          }}
        />
      </label>

      {doc.kind === "file" || doc.kind === "link" ? (
        <section className="flex flex-col gap-1" aria-label="Wersje">
          <div className="flex items-center gap-2">
            <h2 className="flex-1 text-sm font-medium">Wersje {versions.length ? `(${versions.length})` : ""}</h2>
            {editable && doc.kind === "file" ? (
              <>
                <Button className="px-2 py-0.5 text-xs" onClick={() => picker.current?.click()}>
                  ＋ Nowa wersja
                </Button>
                <input
                  ref={picker}
                  type="file"
                  multiple
                  hidden
                  aria-label="Wybierz plik nowej wersji"
                  onChange={(e) => {
                    onAddVersions([...(e.target.files ?? [])]);
                    e.target.value = "";
                  }}
                />
              </>
            ) : null}
          </div>
          {editable && doc.kind === "link" ? (
            <form
              className="flex gap-1"
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = parseHttpUrl(url);
                if (!parsed) return notify("Podaj adres zaczynający się od http:// albo https://");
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
            <p className="text-xs text-[var(--muted)]">{doc.kind === "file" && editable ? "Brak pliku — przeciągnij go na dokument albo „＋ Nowa wersja”." : "Brak wersji."}</p>
          ) : null}
        </section>
      ) : null}

      <RelationsSection doc={doc} docs={docs} editable={editable} canEdit={canEdit} onOpen={onOpen} />
      <DocumentHistory doc={doc} docs={docs} tree={tree} />

      {editable ? (
        <div className="flex gap-2">
          {doc.status === "ready" ? (
            <Button className="text-xs" onClick={() => patch({ status: "draft" }, "Otwarto ponownie")}>
              Otwórz ponownie
            </Button>
          ) : null}
          <Button
            className="text-xs hover:text-[var(--danger)]"
            onClick={() => {
              const removed = deleteDocumentsOps([doc]);
              void run(removed.ops, {
                text: `„${doc.title}” w koszu`,
                undo: removed.undo,
              });
              onClose();
            }}
          >
            🗑 Do kosza
          </Button>
        </div>
      ) : (
        <p className="text-xs text-[var(--muted)]">Tylko do podglądu.</p>
      )}
      {shown ? <PreviewDialog item={shown} onClose={() => setShown(null)} /> : null}
    </aside>
  );
}
