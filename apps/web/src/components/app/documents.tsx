"use client";

/**
 * Dokumenty projektu (SPECYFIKACJA M23, etapy D1–D3): `#/docs` i `#/docs/<folder>`. Drzewo folderów
 * przestrzeni (folder główny każdego projektu ma jego nazwę) z folderami inteligentnymi, lista
 * dokumentów folderu; dokument otwiera się w panelu powłoki (`openDocument` → `document-panel.tsx`). Pliki wersji idą zwykłą kolejką
 * plików (`AttachmentsProvider` → `document_versions` po wysyłce), więc działa offline. Przeciąganie:
 * pliki z systemu na folder (nowe dokumenty) albo na dokument (nowa wersja), dokumenty i foldery na
 * folder w drzewie (przeniesienie). Dostęp: folder projektu jak lista (`listEditable`), folder
 * przestrzeni jak rola w przestrzeni. Pliki `.eml` (przeciągnięte albo „✉️ Maile”) to import maili
 * (`lib/email-import.ts`); w panelu mail, relacje i historia — `document-extras.tsx`. Zaznaczenie (pole wyboru,
 * Ctrl+klik, Shift+klik = zakres, Esc czyści) otwiera pasek zmian grupowych `document-bulk.tsx`; przeciągnięcie
 * zaznaczonego wiersza przenosi wszystkie zaznaczone.
 */
import {
  DOCUMENT_DATE_KIND,
  DOCUMENT_STATUS_HINT,
  accountPerson,
  columnDate,
  createDocumentOps,
  createFolderOps,
  deleteFolderOps,
  documentListDate,
  documentTitleProblem,
  DOCUMENT_KIND,
  documentVersions,
  fileProblem,
  findNode,
  flattenFolders,
  folderDocs,
  folderNameProblem,
  folderPath,
  isOpen,
  documentDriveLink,
  documentIcon,
  documentKindLabel,
  linkName,
  linkVersionOp,
  localDateTimeAt,
  moveFolderOps,
  moveFolderProblem,
  parseHttpUrl,
  plural,
  projectFolderId,
  renameFolderOps,
  searchDocs,
  sha256Hex,
  smartFolderDocs,
  titleFromFileName,
  type AccountPerson,
  type DocItem,
  type DocVersion,
  type FolderNode,
  type SmartFolder,
  type TaskOp,
} from "@taskplanner/core";
import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type MouseEvent, type ReactNode } from "react";

import { useDocuments, type DocumentsData } from "@/lib/documents";
import { isEmailFile, prepareEmailImport } from "@/lib/email-import";
import { useLocalQuery } from "@/lib/local-store";
import { routeHash } from "@/lib/route";
import { useWorkspaceMembers } from "@/lib/sharing";

import { useAppEnv } from "./app-env";
import { useAttachments } from "./attachments";
import { DocumentBulkBar } from "./document-bulk";
import { DocumentExportButtons } from "./document-export";
import { KIND_ICON, StatusChip, useDocTree, useDocumentActions } from "./document-panel";
import { personBadgeStyle } from "./people-badges";
import { useTaskActions } from "./task-item";
import { Button, Input, Select } from "./ui";

const SMART: { id: SmartFolder; icon: string; label: string; hint: string }[] = [
  {
    id: "missing",
    icon: "❗",
    label: "Brakujące",
    hint: "Dokumenty w statusie „Wymagany” — potrzebne, a jeszcze ich nie ma.",
  },
  {
    id: "draft",
    icon: "✏️",
    label: "W przygotowaniu",
    hint: "Dokumenty w statusie „W przygotowaniu” — jeszcze w pracy.",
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

/** Przeciągane w obrębie widoku (dane w `dataTransfer`). */
const DOCS_MIME = "application/x-tp-docs";
const FOLDER_MIME = "application/x-tp-folder";

const go = (id?: string) => {
  window.location.hash = routeHash({ view: "docs", id });
};
type Row = Record<string, string | number | null>;

const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes("Files");

/** Ostatnio wybrana przestrzeń Dokumentów (per konto w tej przeglądarce). */
const pickedKey = (userId: string) => `tp-docs-workspace:${userId}`;

function readPicked(userId: string): string | null {
  try {
    return localStorage.getItem(pickedKey(userId));
  } catch {
    return null;
  }
}

export function DocumentsView({ id }: { id?: string }) {
  const { store, data, userId, workspaceId: shellWorkspace } = useAppEnv();
  // Przestrzeń: z otwartego folderu, z przełącznika powłoki albo wybrana tutaj („Wszystkie”).
  const [stored, setStored] = useState<string | null>(() => readPicked(userId));
  // Usunięta / niedostępna przestrzeń → pierwsza z listy.
  const picked = stored && data.workspaces.some((w) => w.id === stored) ? stored : null;
  const setPicked = (next: string) => {
    setStored(next);
    try {
      localStorage.setItem(pickedKey(userId), next);
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };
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
  const { data, today, store, openDocument, openDocumentId } = useAppEnv();
  const { run, notify } = useTaskActions();
  const api = useAttachments();
  const { canEdit, moveDocs, addVersions } = useDocumentActions(docs, workspaceId);
  const tree = useDocTree(workspaceId, docs);
  const authorOf = useAuthors(workspaceId);
  const taskCounts = useDocTaskCounts();
  const smart = isSmart(id) ? id : null;
  const node = id && !smart ? findNode(tree, id) : null;
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState<null | "folder" | "link" | "note" | "required">(null);
  const picker2 = useRef<HTMLInputElement>(null);
  const mailPicker = useRef<HTMLInputElement>(null);

  const workspace = data.workspaces.find((w) => w.id === workspaceId);
  const folderEditable = node ? canEdit(node.listId) : !smart && canEdit(null);
  const shown: DocItem[] = query.trim() ? searchDocs(docs.documents, query) : smart ? smartFolderDocs(smart, docs.documents, today) : node ? folderDocs(docs.documents, node.id) : [];
  const subfolders = query.trim() || smart ? [] : node ? node.children : tree;

  // Zaznaczenie: tylko w bieżącym folderze / widoku (zmiana folderu czyści) i tylko widoczne dokumenty.
  const [selection, setSelection] = useState<{ at: string; ids: ReadonlySet<string> }>({ at: id ?? "", ids: new Set() });
  const anchor = useRef<string | null>(null);
  const picked = selection.at === (id ?? "") ? selection.ids : new Set<string>();
  const selected = shown.filter((d) => picked.has(d.id));
  const setPicked = (ids: ReadonlySet<string>) => setSelection({ at: id ?? "", ids });
  const clearSelection = () => setPicked(new Set());
  const select = (docId: string, e: { shiftKey: boolean }) => {
    const next = new Set(selected.map((d) => d.id));
    const from = anchor.current ? shown.findIndex((d) => d.id === anchor.current) : -1;
    const to = shown.findIndex((d) => d.id === docId);
    if (e.shiftKey && from >= 0 && to >= 0) {
      for (const d of shown.slice(Math.min(from, to), Math.max(from, to) + 1)) next.add(d.id);
    } else {
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      anchor.current = docId;
    }
    setPicked(next);
  };
  const hasSelection = selected.length > 0;
  useEffect(() => {
    if (!hasSelection) return;
    const onKey = (event: KeyboardEvent) => {
      const el = event.target as HTMLElement | null;
      if (event.key === "Escape" && !(el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)))) setSelection((s) => ({ ...s, ids: new Set() }));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasSelection]);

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
    if (created.length === 1) openDocument(created[0]!.doc.id);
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
    if (batch.added.length === 1) openDocument(batch.added[0]!);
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
      const url = adding === "link" ? parseHttpUrl(String(form.get("url") ?? "")) : null;
      if (adding === "link" && !url) return notify("Podaj adres zaczynający się od http:// albo https://");
      // Link bez nazwy: „Arkusz Google” / host strony (`linkName`).
      const title = name.trim() || (url ? linkName(url.href) : "");
      const problem = documentTitleProblem(title);
      if (problem) return notify(problem);
      const made = createDocumentOps({
        folder: node,
        kind: adding === "link" ? "link" : adding === "note" ? "note" : "file",
        title,
        status: adding === "required" ? "required" : "draft",
      });
      const ops: TaskOp[] = url ? [...made.ops, linkVersionOp(made.id, url.href)] : made.ops;
      void run(ops, { text: `Dodano „${title}”`, undo: made.undo });
      openDocument(made.id);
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

      <div className="min-w-0 flex-1">
        <div className="flex flex-col gap-3">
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
              <DocumentExportButtons docs={docs} tree={tree} node={query.trim() ? null : node} shown={query.trim() || smart ? shown : null} title={query.trim() ? "wyniki" : title} workspaceId={workspaceId} />
            </header>

            {adding ? (
              <form className="flex flex-wrap items-center gap-2" onSubmit={submitAdding} data-testid="doc-add-form">
                <Input
                  name="name"
                  autoFocus
                  required={adding !== "link"}
                  placeholder={adding === "folder" ? "Nazwa folderu" : adding === "link" ? "Nazwa (puste = z adresu, np. „Arkusz Google”)" : "Nazwa dokumentu"}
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
              {hasSelection ? <DocumentBulkBar selected={selected} workspaceId={workspaceId} tree={tree} canEdit={canEdit} moveDocs={moveDocs} onClear={clearSelection} /> : null}
              {shown.length ? (
                <ul className="flex flex-col divide-y divide-[var(--line)] rounded-md border border-[var(--line)]" aria-label="Dokumenty">
                  <li className="flex items-center gap-2 px-2 py-1 text-xs text-[var(--muted)]">
                    <input
                      type="checkbox"
                      className={COL_CHECK}
                      checked={selected.length === shown.length}
                      ref={(el) => {
                        if (el) el.indeterminate = hasSelection && selected.length < shown.length;
                      }}
                      onChange={(e) => setPicked(e.target.checked ? new Set(shown.map((d) => d.id)) : new Set())}
                      aria-label="Zaznacz wszystkie dokumenty"
                      title="Zaznacz wszystkie (zmiany grupowe)"
                      data-testid="doc-select-all"
                    />
                    <span className="flex-1" aria-hidden>
                      Nazwa
                    </span>
                    <span className={COL_TASKS}>Zadania</span>
                    <span className={COL_ADDED} title="Maile: data odebrania (bez niej — wysłania); pozostałe dokumenty: data dodania">Data</span>
                    <span className={COL_VERSIONS} />
                    <span className={COL_STATUS}>Status</span>
                  </li>
                  {shown.map((d) => (
                    <DocRow
                      key={d.id}
                      doc={d}
                      versions={docs.versions}
                      selected={d.id === openDocumentId}
                      checked={picked.has(d.id)}
                      dragIds={picked.has(d.id) ? selected.filter((s) => canEdit(s.listId)).map((s) => s.id) : [d.id]}
                      onCheck={(e) => select(d.id, e)}
                      author={authorOf(d.createdBy)}
                      tasks={taskCounts.get(d.id)}
                      folder={smart || query.trim() ? (findNode(tree, d.folderId)?.name ?? "") : null}
                      draggable={canEdit(d.listId)}
                      onOpen={(e) => {
                        if (e.ctrlKey || e.metaKey || e.shiftKey) {
                          e.preventDefault();
                          select(d.id, e);
                        } else openDocument(d.id);
                      }}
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
        </div>
      </div>
    </div>
  );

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

/**
 * Autor dokumentu (`created_by` = konto) jako osoba ze znaczkiem — core `accountPerson`: współpracownicy,
 * powiązania kont w przestrzeni, a w udostępnionej przestrzeni też jej członkowie (online).
 */
function useAuthors(workspaceId: string): (accountId: string | null) => AccountPerson {
  const { store, data, userId, email } = useAppEnv();
  const profile = useLocalQuery<Row>(store, "select display_name from profiles where id = ?", [userId], ["profiles"]);
  const linked = useLocalQuery<Row>(store, "select collaborator_id, user_id from scope_collaborators where scope_id = ? and user_id is not null", [workspaceId], ["scope_collaborators"]);
  const shared = (data.workspaces.find((w) => w.id === workspaceId)?.members ?? 1) > 1;
  const members = useWorkspaceMembers(workspaceId, shared);
  const displayName = (profile.rows[0]?.display_name as string | null | undefined) ?? null;
  return useMemo(() => {
    const ctx = {
      self: { userId, email, displayName },
      collaborators: data.collaborators,
      linked: linked.rows.map((r) => ({ collaboratorId: String(r.collaborator_id), userId: r.user_id as string | null })),
      members,
    };
    return (accountId: string | null) => accountPerson(accountId, ctx);
  }, [userId, email, displayName, data.collaborators, linked.rows, members]);
}

/** Kolumny listy dokumentów — stałe szerokości, żeby wartości stały jedna pod drugą. */
const COL_CHECK = "h-4 w-4 shrink-0 cursor-pointer accent-[var(--accent)]";
const COL_TASKS = "w-16 shrink-0 text-right tabular-nums";
const COL_ADDED = "w-20 shrink-0 text-right tabular-nums";
const COL_VERSIONS = "w-8 shrink-0 text-right tabular-nums";
const COL_STATUS = "flex w-32 shrink-0";

/**
 * Liczba zadań powiązanych z każdym dokumentem (dowolna rola, każde zadanie raz) — tylko zadania widoczne tutaj
 * (bez kosza i ukrytych list); `open` = otwarte.
 */
function useDocTaskCounts(): ReadonlyMap<string, { total: number; open: number }> {
  const { store, data } = useAppEnv();
  const { rows } = useLocalQuery<Row>(store, "select distinct document_id, task_id from task_documents where deleted_at is null", [], ["task_documents"]);
  return useMemo(() => {
    const tasks = new Map(data.tasks.map((t) => [t.id, t]));
    const counts = new Map<string, { total: number; open: number }>();
    for (const r of rows) {
      const task = tasks.get(String(r.task_id));
      if (!task) continue;
      const c = counts.get(String(r.document_id)) ?? { total: 0, open: 0 };
      c.total += 1;
      if (isOpen(task)) c.open += 1;
      counts.set(String(r.document_id), c);
    }
    return counts;
  }, [rows, data.tasks]);
}

/** Kolumna „Data” (`documentListDate`): „1 gru” / „1 gru 2025” w strefie użytkownika; podpowiedź z godziną i rodzajem. */
function dateLabel(doc: DocItem, today: string, timeZone?: string): { text: string; title: string } {
  const { at, kind } = documentListDate(doc);
  if (!at) return { text: "teraz", title: "Dodano przed chwilą — jeszcze nie wysłane" };
  const local = localDateTimeAt(at, timeZone);
  const day = columnDate(local.slice(0, 10), today);
  return { text: day, title: `${DOCUMENT_DATE_KIND[kind]} ${day}, ${local.slice(11, 16).replace(/^0/, "")}` };
}

function DocRow({
  doc,
  versions,
  selected,
  checked,
  dragIds,
  author,
  tasks,
  folder,
  draggable,
  onCheck,
  onOpen,
  onDropFiles,
}: {
  doc: DocItem;
  versions: readonly DocVersion[];
  selected: boolean;
  /** Zaznaczony do zmian grupowych. */
  checked: boolean;
  /** Przeciągane razem z tym wierszem (zaznaczone, które wolno przenieść). */
  dragIds: readonly string[];
  author: AccountPerson;
  tasks: { total: number; open: number } | undefined;
  folder: string | null;
  draggable: boolean;
  onCheck: (e: { shiftKey: boolean }) => void;
  onOpen: (e: MouseEvent) => void;
  onDropFiles: (files: File[]) => void;
}) {
  const { today, timeZone } = useAppEnv();
  const added = dateLabel(doc, today, timeZone);
  const [over, setOver] = useState(false);
  const count = documentVersions(versions, doc.id).length;
  const drive = documentDriveLink(doc, versions);
  const { pending } = useAttachments();
  const waiting = pending.filter((p) => p.documentId === doc.id && !versions.some((v) => v.id === p.id)).length;
  return (
    <li
      data-document-id={doc.id}
      className={`flex cursor-pointer items-center gap-2 px-2 py-1.5 text-sm hover:bg-[var(--hover)] ${selected || checked ? "bg-[var(--hover)]" : ""} ${over ? "outline-2 outline-dashed outline-[var(--accent)]" : ""}`}
      draggable={draggable}
      onDragStart={(e) => {
        e.dataTransfer.setData(DOCS_MIME, JSON.stringify(dragIds.length ? dragIds : [doc.id]));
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
      <input
        type="checkbox"
        className={COL_CHECK}
        checked={checked}
        onClick={(e) => {
          e.stopPropagation();
          onCheck(e);
        }}
        onChange={() => undefined}
        aria-label={`Zaznacz „${doc.title}”`}
        data-testid="document-check"
      />
      <span aria-hidden title={documentKindLabel(doc.kind, drive, DOCUMENT_KIND)}>
        {documentIcon(doc.kind, drive, KIND_ICON)}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        <button
          type="button"
          className="min-w-0 truncate text-left"
          onClick={(e) => {
            e.stopPropagation();
            onOpen(e);
          }}
        >
          {doc.title}
          {doc.number ? <span className="ml-2 text-xs text-[var(--muted)]">{doc.number}</span> : null}
          {folder ? <span className="ml-2 text-xs text-[var(--muted)]">· {folder}</span> : null}
        </button>
        <span
          title={`Autor: ${author.name}${author.me ? " (Ty)" : ""}`}
          style={personBadgeStyle(author, true)}
          className="inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-sky-100 px-1 text-[10px] font-semibold text-sky-900 dark:bg-sky-900/60 dark:text-sky-100"
          data-testid="document-author"
        >
          {author.badge}
          <span className="sr-only">Autor: {author.name}</span>
        </span>
        {waiting ? <span className="shrink-0 text-xs text-[var(--muted)]">⏳ {waiting}</span> : null}
      </span>
      <span
        className={`${COL_TASKS} text-xs text-[var(--muted)]`}
        title={tasks ? `Powiązane zadania: ${tasks.total}, otwarte: ${tasks.open}` : "Brak powiązanych zadań"}
        data-testid="document-tasks"
      >
        {tasks ? (
          <>
            <span className="sr-only">Powiązane zadania: </span>
            <span aria-hidden>☑ </span>
            {tasks.total}
          </>
        ) : (
          "—"
        )}
      </span>
      <span className={`${COL_ADDED} text-xs text-[var(--muted)]`} title={added.title} data-testid="document-added">
        {added.text}
      </span>
      <span className={`${COL_VERSIONS} text-xs text-[var(--muted)]`} title={count ? `Wersje: ${count}` : undefined}>
        {count ? `v${count}` : ""}
      </span>
      <span className={COL_STATUS}>
        <StatusChip status={doc.status} />
      </span>
    </li>
  );
}
