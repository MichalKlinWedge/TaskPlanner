"use client";

/**
 * Pasek zmian grupowych na liście dokumentów (`documents.tsx`): pokazuje się, gdy zaznaczono dokumenty (pole wyboru
 * w wierszu, Ctrl+klik, Shift+klik = zakres). Status, powiązanie z zadaniem (rola, przy „wymaga” — wymagany status),
 * termin, ważność, przeniesienie do folderu i kosz — każda zmiana to jeden zapis z jednym „Cofnij” (core
 * `document-bulk.ts`). Dokumenty tylko do podglądu są pomijane (licznik w komunikacie).
 */
import {
  DOCUMENT_STATUS,
  REQUIRED_DOCUMENT_STATUS,
  TASK_DOCUMENT_ROLE,
  bulkDateOps,
  bulkDocumentsNote,
  bulkLinkDocumentsOps,
  bulkLinkHead,
  bulkStatusHead,
  bulkStatusOps,
  compareText,
  deleteDocumentsOps,
  flattenFolders,
  isOpen,
  linkRoleProblem,
  normalizeText,
  plural,
  shortDate,
  taskDocumentFromRow,
  type DocItem,
  type DocumentStatus,
  type FolderNode,
  type LocalDate,
  type RequiredDocumentStatus,
  type TaskDocumentRole,
  type ViewTask,
} from "@taskplanner/core";
import { useMemo, useState } from "react";

import { listEditable } from "@/lib/app-data";
import { useLocalQuery } from "@/lib/local-store";

import { useAppEnv } from "./app-env";
import { useTaskActions } from "./task-item";
import { Button, Input, Select } from "./ui";

const ROLES = Object.keys(TASK_DOCUMENT_ROLE) as TaskDocumentRole[];
const REQUIRED = Object.keys(REQUIRED_DOCUMENT_STATUS) as RequiredDocumentStatus[];
const STATUSES = Object.keys(DOCUMENT_STATUS) as DocumentStatus[];
const DOCS = ["dokument", "dokumenty", "dokumentów"] as const;

type Mode = null | "link" | "due" | "valid";
type Row = Record<string, string | number | null>;

export function DocumentBulkBar({
  selected,
  workspaceId,
  tree,
  canEdit,
  moveDocs,
  onClear,
}: {
  selected: readonly DocItem[];
  workspaceId: string;
  tree: readonly FolderNode[];
  canEdit: (listId: string | null) => boolean;
  moveDocs: (ids: readonly string[], target: FolderNode) => void;
  onClear: () => void;
}) {
  const { run, notify } = useTaskActions();
  const [mode, setMode] = useState<Mode>(null);
  const editable = selected.filter((d) => canEdit(d.listId));
  const readOnly = selected.length - editable.length;
  const folders = useMemo(() => flattenFolders(tree as FolderNode[]), [tree]);

  const toggle = (next: Mode) => setMode((m) => (m === next ? null : next));

  const setStatus = (status: DocumentStatus) => {
    const made = bulkStatusOps(editable, status);
    const text = bulkDocumentsNote(bulkStatusHead(status), { changed: made.changed, unchanged: made.unchanged, readOnly });
    if (!made.ops.length) return notify(text);
    void run(made.ops, { text, undo: made.undo });
  };

  const setDate = (field: "due_date" | "valid_until", date: LocalDate | null) => {
    const made = bulkDateOps(editable, field, date);
    const label = field === "due_date" ? "Termin" : "Ważny do";
    const text = bulkDocumentsNote(date ? `${label} ${shortDate(date)}` : `${label} — usunięto`, { changed: made.changed, unchanged: made.unchanged, readOnly });
    setMode(null);
    if (!made.ops.length) return notify(text);
    void run(made.ops, { text, undo: made.undo });
  };

  const remove = () => {
    if (!editable.length) return notify("Zaznaczone dokumenty są tylko do podglądu.");
    if (!window.confirm(`Przenieść do kosza ${plural(editable.length, DOCS)}?${readOnly ? ` (${readOnly} tylko do podglądu zostanie)` : ""}`)) return;
    const made = deleteDocumentsOps(editable);
    void run(made.ops, { text: `${plural(editable.length, DOCS)} w koszu`, undo: made.undo });
    onClear();
  };

  return (
    <div className="flex flex-col gap-2 rounded-md border border-[var(--accent)] bg-[var(--hover)] p-2 text-sm" role="toolbar" aria-label="Zmiany grupowe dokumentów" data-testid="doc-bulk">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium" data-testid="doc-bulk-count">
          Zaznaczono {plural(selected.length, DOCS)}
        </span>
        {readOnly ? <span className="text-xs text-[var(--muted)]">({readOnly} tylko do podglądu)</span> : null}
        {editable.length ? (
          <>
            <Select
              aria-label="Zmień status zaznaczonych"
              className="py-1 text-xs"
              value=""
              onChange={(e) => {
                if (e.target.value) setStatus(e.target.value as DocumentStatus);
              }}
              data-testid="doc-bulk-status"
            >
              <option value="">Status…</option>
              {STATUSES.map((s) => (
                <option key={s} value={s}>
                  {DOCUMENT_STATUS[s]}
                </option>
              ))}
            </Select>
            <Button className={`px-2 py-1 text-xs ${mode === "link" ? "border-[var(--accent)]" : ""}`} onClick={() => toggle("link")} data-testid="doc-bulk-link">
              ☑ Powiąż z zadaniem
            </Button>
            <Button className="px-2 py-1 text-xs" onClick={() => toggle("due")} data-testid="doc-bulk-due">
              📅 Termin
            </Button>
            <Button className="px-2 py-1 text-xs" onClick={() => toggle("valid")} data-testid="doc-bulk-valid">
              ⏳ Ważny do
            </Button>
            <Select
              aria-label="Przenieś zaznaczone do folderu"
              className="max-w-48 py-1 text-xs"
              value=""
              onChange={(e) => {
                const target = folders.find((n) => n.id === e.target.value);
                if (target) moveDocs(editable.map((d) => d.id), target);
              }}
              data-testid="doc-bulk-move"
            >
              <option value="">Przenieś do…</option>
              {folders.map((n) => (
                <option key={n.id} value={n.id} disabled={!canEdit(n.listId)}>
                  {"  ".repeat(n.depth - 1)}
                  {n.root ? "📂" : "📁"} {n.name}
                </option>
              ))}
            </Select>
            <Button className="px-2 py-1 text-xs hover:text-[var(--danger)]" onClick={remove} data-testid="doc-bulk-delete">
              🗑 Do kosza
            </Button>
          </>
        ) : null}
        <Button kind="ghost" className="ml-auto px-2 py-1 text-xs" onClick={onClear} title="Wyczyść zaznaczenie (Esc)" data-testid="doc-bulk-clear">
          ✕ Wyczyść
        </Button>
      </div>
      {mode === "due" || mode === "valid" ? (
        <DateForm key={mode} label={mode === "due" ? "Termin dokumentów" : "Ważne do"} onSet={(date) => setDate(mode === "due" ? "due_date" : "valid_until", date)} onCancel={() => setMode(null)} />
      ) : null}
      {mode === "link" ? <LinkForm docs={editable} readOnly={readOnly} workspaceId={workspaceId} onDone={() => setMode(null)} /> : null}
    </div>
  );
}

function DateForm({ label, onSet, onCancel }: { label: string; onSet: (date: LocalDate | null) => void; onCancel: () => void }) {
  const [value, setValue] = useState("");
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value) onSet(value as LocalDate);
      }}
    >
      <span className="text-xs text-[var(--muted)]">{label}</span>
      <Input type="date" autoFocus value={value} aria-label={label} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onCancel()} className="py-1 text-xs" />
      <Button type="submit" kind="primary" className="px-2 py-1 text-xs" disabled={!value}>
        Ustaw
      </Button>
      <Button type="button" className="px-2 py-1 text-xs" onClick={() => onSet(null)}>
        Usuń datę
      </Button>
      <Button type="button" kind="ghost" className="px-2 py-1 text-xs" onClick={onCancel}>
        Anuluj
      </Button>
    </form>
  );
}

/** Wybór zadania przestrzeni (najpierw z projektu zaznaczonych dokumentów) i roli; Enter = pierwsze z listy. */
function LinkForm({ docs, readOnly, workspaceId, onDone }: { docs: readonly DocItem[]; readOnly: number; workspaceId: string; onDone: () => void }) {
  const { store, data } = useAppEnv();
  const { run, notify } = useTaskActions();
  const [role, setRole] = useState<TaskDocumentRole>("requires");
  const [required, setRequired] = useState<RequiredDocumentStatus>("ready");
  const [query, setQuery] = useState("");
  const rows = useLocalQuery<Row>(store, "select * from task_documents where deleted_at is null", [], ["task_documents"]).rows;
  const existing = useMemo(() => rows.map(taskDocumentFromRow), [rows]);

  const lists = new Set(docs.map((d) => d.listId).filter(Boolean));
  const needle = normalizeText(query.trim());
  const candidates = data.tasks
    .filter((t) => t.workspaceId === workspaceId && t.status !== "cancelled" && listEditable(data, t.listId) && !linkRoleProblem(t, role) && (!needle || normalizeText(t.title).includes(needle)))
    .sort((a, b) => Number(lists.has(b.listId)) - Number(lists.has(a.listId)) || Number(!isOpen(a)) - Number(!isOpen(b)) || compareText(a.title, b.title))
    .slice(0, 8);

  const link = (task: ViewTask) => {
    try {
      const made = bulkLinkDocumentsOps({ task, docs, role, requiredStatus: required, existing: existing.filter((l) => l.taskId === task.id) });
      const text = bulkDocumentsNote(bulkLinkHead(task.title, role, required), { changed: made.linked, already: made.already, otherWorkspace: made.otherWorkspace, readOnly });
      if (!made.ops.length) return notify(text);
      void run(made.ops, { text, undo: made.undo });
      onDone();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex flex-col gap-2" data-testid="doc-bulk-link-form">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Rola zadania wobec dokumentów" value={role} onChange={(e) => setRole(e.target.value as TaskDocumentRole)} className="py-1 text-xs">
          {ROLES.map((r) => (
            <option key={r} value={r} title={TASK_DOCUMENT_ROLE[r].hint}>
              {TASK_DOCUMENT_ROLE[r].label}
            </option>
          ))}
        </Select>
        {role === "requires" ? (
          <Select aria-label="Wymagany status dokumentów" value={required} onChange={(e) => setRequired(e.target.value as RequiredDocumentStatus)} className="py-1 text-xs">
            {REQUIRED.map((s) => (
              <option key={s} value={s}>
                wymagany: {REQUIRED_DOCUMENT_STATUS[s]}
              </option>
            ))}
          </Select>
        ) : null}
        <Input
          autoFocus
          value={query}
          placeholder="Szukaj zadania w przestrzeni…"
          aria-label="Szukaj zadania do powiązania z zaznaczonymi dokumentami"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onDone();
            } else if (e.key === "Enter") {
              e.preventDefault();
              if (candidates[0]) link(candidates[0]);
            }
          }}
          className="min-w-48 flex-1 py-1 text-xs"
        />
        <Button kind="ghost" className="px-2 py-1 text-xs" onClick={onDone}>
          Anuluj
        </Button>
      </div>
      <p className="text-xs text-[var(--muted)]">{TASK_DOCUMENT_ROLE[role].hint}</p>
      {candidates.length ? (
        <ul className="rounded-md border border-[var(--line)] bg-[var(--background)] text-sm" aria-label="Zadania do powiązania">
          {candidates.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => link(t)} className="flex w-full items-baseline gap-2 px-2 py-1 text-left hover:bg-[var(--hover)]">
                <span className={`min-w-0 flex-1 truncate ${isOpen(t) ? "" : "text-[var(--muted)] line-through"}`}>{t.title}</span>
                <span className="shrink-0 truncate text-xs text-[var(--muted)]">
                  {data.lists.find((l) => l.id === t.listId)?.name ?? ""}
                  {t.dueDate ? ` ${shortDate(t.dueDate)}` : ""}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-[var(--muted)]">{needle ? "Brak pasujących zadań w tej przestrzeni." : "Brak zadań, które można powiązać w tej roli."}</p>
      )}
    </div>
  );
}
