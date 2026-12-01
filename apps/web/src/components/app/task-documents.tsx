"use client";

/**
 * Sekcja „Dokumenty” panelu zadania (M23, etap D2): powiązania zadania z dokumentami przestrzeni — „wymaga”
 * (z wymaganym statusem; brak = pytanie przy „Ukończ”), „tworzy”, „dotyczy”. „+ Powiąż” szuka w dokumentach
 * przestrzeni, „+ Nowy” zakłada wymagany dokument w folderze projektu. Reguły w core `task-documents.ts`.
 */
import {
  createDocumentOps,
  documentGate,
  linkDocumentOps,
  linkRoleProblem,
  projectFolderId,
  projectRootNode,
  REQUIRED_DOCUMENT_STATUS,
  requiredStatusOps,
  searchDocs,
  sortTaskLinks,
  TASK_DOCUMENT_ROLE,
  taskDocumentFromRow,
  unlinkDocumentOps,
  type DocItem,
  type RequiredDocumentStatus,
  type TaskDocLink,
  type TaskDocumentRole,
  type ViewTask,
} from "@taskplanner/core";
import { useMemo, useState } from "react";

import { useDocuments } from "@/lib/documents";
import { useLocalQuery } from "@/lib/local-store";
import { routeHash } from "@/lib/route";

import { useAppEnv } from "./app-env";
import { StatusChip } from "./documents";
import { PanelSection, useSectionCollapsed } from "./panel-section";
import { useTaskActions } from "./task-item";
import { Button, Input, Select } from "./ui";

type Row = Record<string, string | number | null>;
const ROLES = Object.keys(TASK_DOCUMENT_ROLE) as TaskDocumentRole[];
const REQUIRED = Object.keys(REQUIRED_DOCUMENT_STATUS) as RequiredDocumentStatus[];

export function TaskDocumentsField({ task, readOnly = false }: { task: ViewTask; readOnly?: boolean }) {
  const { store, data } = useAppEnv();
  const { run, notify } = useTaskActions();
  const rows = useLocalQuery<Row>(store, "select * from task_documents where task_id = ? and deleted_at is null", [task.id], ["task_documents"]).rows;
  const docs = useDocuments(store, task.workspaceId);
  const [mode, setMode] = useState<"link" | "new" | null>(null);
  const [role, setRole] = useState<TaskDocumentRole>(() => (linkRoleProblem(task, "requires") ? "reference" : "requires"));
  const [query, setQuery] = useState("");
  const [collapsed, toggleSection] = useSectionCollapsed("documents");

  const links = useMemo(() => rows.map(taskDocumentFromRow), [rows]);
  const byId = useMemo(() => new Map(docs.documents.map((d) => [d.id, d])), [docs.documents]);
  const missing = useMemo(() => new Set(documentGate(task.id, links, byId).map((i) => i.link.id)), [task.id, links, byId]);
  const items = sortTaskLinks(links.map((link) => ({ link, doc: byId.get(link.documentId) ?? null, title: byId.get(link.documentId)?.title ?? "" })));
  const project = data.lists.find((l) => l.id === task.listId && l.kind !== "inbox");
  const found = searchDocs(docs.documents, query).slice(0, 8);

  const open = (next: "link" | "new") => {
    if (collapsed) toggleSection();
    setMode((m) => (m === next && !collapsed ? null : next));
    setQuery("");
  };
  const link = (doc: DocItem) => {
    try {
      const made = linkDocumentOps({ task, documentId: doc.id, role, existing: links });
      if (!made.ops.length) return notify(`„${doc.title}” jest już powiązany w tej roli.`);
      void run(made.ops, { text: `Powiązano „${doc.title}” (${TASK_DOCUMENT_ROLE[role].label.toLowerCase()})`, undo: made.undo });
      setQuery("");
      setMode(null);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };
  const create = () => {
    const title = query.trim();
    if (!title || !project) return;
    try {
      const root = docs.folders.find((f) => f.id === projectFolderId(project.id)) ?? null;
      // „Wymaga” = brakujący dokument („Wymagany”); „tworzy” / „dotyczy” = szkic.
      const doc = createDocumentOps({ folder: projectRootNode(project, root), kind: "file", title, status: role === "requires" ? "required" : "draft" });
      const made = linkDocumentOps({ task, documentId: doc.id, role, existing: links });
      void run([...doc.ops, ...made.ops], { text: `Nowy dokument „${title}” w „${project.name}”`, undo: [...made.undo, ...doc.undo] });
      setQuery("");
      setMode(null);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };
  const unlink = (l: TaskDocLink, title: string) => {
    const ops = unlinkDocumentOps(l);
    void run(ops.ops, { text: `Usunięto powiązanie z „${title || "dokumentem"}”`, undo: ops.undo });
  };
  const setRequired = (l: TaskDocLink, status: RequiredDocumentStatus) => {
    const ops = requiredStatusOps(l, status);
    if (ops.ops.length) void run(ops.ops);
  };
  const unwaive = (l: TaskDocLink) => void run([{ table: "task_documents", id: l.id, patch: { waived_at: null } }], { text: "Brak dokumentu znowu wstrzymuje ukończenie", undo: [{ table: "task_documents", id: l.id, patch: { waived_at: l.waivedAt } }] });

  return (
    <PanelSection
      id="documents"
      title="Dokumenty"
      count={links.length ? (missing.size ? `${links.length} · brak ${missing.size}` : links.length) : undefined}
      data-testid="task-documents"
      actions={
        <>
          <Button className="px-2 py-0.5 text-xs" disabled={readOnly} onClick={() => open("link")} data-testid="task-doc-link">
            + Powiąż
          </Button>
          {project ? (
            <Button className="px-2 py-0.5 text-xs" disabled={readOnly} onClick={() => open("new")} title={`Nowy dokument w folderze projektu „${project.name}”`} data-testid="task-doc-new">
              + Nowy
            </Button>
          ) : null}
        </>
      }
    >
      {items.length ? (
        <ul className="divide-y divide-[var(--line)]">
          {items.map(({ link: l, doc }) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm" data-testid="task-doc-row">
              <span className="w-16 shrink-0 text-xs text-[var(--muted)]" title={TASK_DOCUMENT_ROLE[l.role].hint}>
                {TASK_DOCUMENT_ROLE[l.role].label}
              </span>
              {doc ? (
                <a href={routeHash({ view: "docs", id: doc.folderId })} className="min-w-[8rem] flex-1 truncate hover:underline" title="Otwórz folder dokumentu">
                  {missing.has(l.id) ? <span title="Brak — wstrzymuje ukończenie">⚠ </span> : null}
                  {doc.title}
                </a>
              ) : (
                <span className="min-w-[8rem] flex-1 truncate text-[var(--muted)]">Dokument niedostępny</span>
              )}
              {doc ? <StatusChip status={doc.status} /> : null}
              {l.role === "requires" ? (
                <Select aria-label="Wymagany status" value={l.requiredStatus ?? "ready"} disabled={readOnly} onChange={(e) => setRequired(l, e.target.value as RequiredDocumentStatus)} className="py-0.5 text-xs">
                  {REQUIRED.map((s) => (
                    <option key={s} value={s}>
                      {REQUIRED_DOCUMENT_STATUS[s]}
                    </option>
                  ))}
                </Select>
              ) : null}
              {l.waivedAt ? (
                <button type="button" disabled={readOnly} onClick={() => unwaive(l)} className="text-xs text-[var(--muted)] hover:underline" title="Ukończono mimo braku — kliknij, żeby brak znowu wstrzymywał ukończenie">
                  pominięto
                </button>
              ) : null}
              {readOnly ? null : (
                <button type="button" onClick={() => unlink(l, doc?.title ?? "")} aria-label="Usuń powiązanie" title="Usuń powiązanie (dokument zostaje)" className="text-[var(--muted)] hover:text-[var(--danger)]">
                  ✕
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : mode ? null : (
        <p className="text-xs text-[var(--muted)]">Bez dokumentów. „Wymaga” wstrzymuje ukończenie, dopóki dokument nie ma wymaganego statusu.</p>
      )}

      {mode && !readOnly ? (
        <div className="mt-2 flex flex-col gap-2" data-testid="task-doc-form">
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Rola dokumentu" value={role} onChange={(e) => setRole(e.target.value as TaskDocumentRole)} className="py-1 text-xs">
              {ROLES.map((r) => (
                <option key={r} value={r} disabled={!!linkRoleProblem(task, r)} title={TASK_DOCUMENT_ROLE[r].hint}>
                  {TASK_DOCUMENT_ROLE[r].label}
                </option>
              ))}
            </Select>
            <Input
              autoFocus
              value={query}
              placeholder={mode === "new" ? "Nazwa nowego dokumentu" : "Szukaj dokumentu w przestrzeni…"}
              aria-label={mode === "new" ? "Nazwa nowego dokumentu" : "Szukaj dokumentu"}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setMode(null);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (mode === "new") create();
                  else if (found[0]) link(found[0]);
                }
              }}
              className="min-w-0 flex-1"
            />
            {mode === "new" ? (
              <Button kind="primary" className="px-2 py-1 text-xs" disabled={!query.trim()} onClick={create}>
                Dodaj
              </Button>
            ) : null}
          </div>
          {mode === "link" && query.trim() ? (
            found.length ? (
              <ul className="rounded-md border border-[var(--line)]">
                {found.map((d) => (
                  <li key={d.id}>
                    <button type="button" onClick={() => link(d)} className="flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-[var(--hover)]">
                      <span className="min-w-0 flex-1 truncate">
                        {d.title}
                        {d.number ? <span className="text-[var(--muted)]"> · {d.number}</span> : null}
                      </span>
                      <StatusChip status={d.status} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-[var(--muted)]">Nic nie pasuje{project ? " — „+ Nowy” założy dokument w folderze projektu." : "."}</p>
            )
          ) : null}
        </div>
      ) : null}
    </PanelSection>
  );
}
