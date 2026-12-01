"use client";

/**
 * Miękka blokada ukończenia (M23, D2): zadania „wymagające” dokumentu, który nie ma jeszcze wymaganego
 * statusu. Braki liczy core `documentGate` z lokalnej bazy; „Ukończ mimo to” dokłada `waiveOps` do
 * operacji ukończenia (jedno „Cofnij”), „Otwórz zadanie” otwiera panel z sekcją „Dokumenty”.
 */
import { docGateCounts, docGateQuestion, documentGate, documentFromRow, taskDocumentFromRow, waiveOps, type DocGateItem, type DocOps } from "@taskplanner/core";
import type { TabStore } from "@taskplanner/sync";
import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";

import { chooseOption } from "@/components/app/choice-dialog";

import { useLocalQuery } from "./local-store";
import { requestOpenTask } from "./notifications";

type Row = Record<string, string | number | null>;

/** Powiązania „wymaga” bez pominięcia + ich dokumenty (kolumny dokumentu z przedrostkiem `doc_`). */
const GATE_SQL = `select td.id, td.task_id, td.document_id, td.role, td.required_status, td.waived_at, td.deleted_at,
    d.id as doc_id, d.title as doc_title, d.status as doc_status, d.folder_id as doc_folder_id, d.deleted_at as doc_deleted_at, d.scope_id as doc_scope_id
  from task_documents td join documents d on d.id = td.document_id
  where td.deleted_at is null and td.role = 'requires' and td.waived_at is null`;

function gateData(rows: readonly Row[]) {
  const links = rows.map(taskDocumentFromRow);
  const docs = new Map(
    rows.map((r) => {
      const doc = documentFromRow({ id: r.doc_id, title: r.doc_title, status: r.doc_status, folder_id: r.doc_folder_id, deleted_at: r.doc_deleted_at, scope_id: r.doc_scope_id });
      return [doc.id, doc] as const;
    }),
  );
  return { links, docs };
}

/** Liczba brakujących dokumentów na zadanie (znacznik 📄 w wierszach) — odświeżana po zmianie powiązań i dokumentów. */
export function useDocGateCounts(store: TabStore | null): Map<string, number> {
  const { rows } = useLocalQuery<Row>(store, GATE_SQL, [], ["task_documents", "documents"]);
  return useMemo(() => {
    const { links, docs } = gateData(rows);
    return docGateCounts(links, docs);
  }, [rows]);
}

const DocGatesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Jedno zapytanie na całą aplikację; wiersze zadań czytają liczbę braków przez `useDocGates`. */
export function DocGatesProvider({ store, children }: { store: TabStore; children: ReactNode }) {
  return createElement(DocGatesContext.Provider, { value: useDocGateCounts(store) }, children);
}

export const useDocGates = (): ReadonlyMap<string, number> => useContext(DocGatesContext);

/** Braki podanych zadań prosto z lokalnej bazy (w chwili ukończenia). */
export async function readDocGate(store: TabStore, taskIds: readonly string[]): Promise<Map<string, DocGateItem[]>> {
  const out = new Map<string, DocGateItem[]>();
  if (!taskIds.length) return out;
  const rows = await store.query<Row>(`${GATE_SQL} and td.task_id in (${taskIds.map(() => "?").join(", ")})`, [...taskIds]);
  const { links, docs } = gateData(rows);
  for (const id of taskIds) {
    const items = documentGate(id, links, docs);
    if (items.length) out.set(id, items);
  }
  return out;
}

export interface DocGateDecision {
  /** „Ukończ mimo to” — dołożyć do operacji ukończenia (i do „Cofnij”). */
  waive: DocOps;
  /** Zadania z brakami, których nie kończyć („Ukończ tylko bez braków”). */
  skip: Set<string>;
}

const NOTHING: DocGateDecision = { waive: { ops: [], undo: [] }, skip: new Set() };

/**
 * Pytanie przed ukończeniem zadań z brakami. `null` = nic nie kończyć (anulowane albo „Otwórz zadanie”).
 * Bez braków — od razu „nic do pominięcia”.
 */
export async function confirmDocGate(store: TabStore, tasks: readonly { id: string; title: string }[], now = new Date()): Promise<DocGateDecision | null> {
  const gates = await readDocGate(store, tasks.map((t) => t.id));
  if (!gates.size) return NOTHING;
  const missing = tasks.filter((t) => gates.has(t.id)).map((task) => ({ task, items: gates.get(task.id)! }));
  const { title, message } = docGateQuestion(missing);
  const several = tasks.length > 1;
  const choice = await chooseOption({
    title,
    message,
    options: several
      ? [
          { label: "Ukończ tylko bez braków", value: "skip", tone: "primary" },
          { label: "Ukończ wszystkie mimo to", value: "waive" },
        ]
      : [
          { label: "Otwórz zadanie", value: "open", tone: "primary" },
          { label: "Ukończ mimo to", value: "waive" },
        ],
  });
  if (!choice) return null;
  if (choice === "open") {
    requestOpenTask(missing[0]!.task.id);
    return null;
  }
  if (choice === "skip") return { waive: { ops: [], undo: [] }, skip: new Set(missing.map((m) => m.task.id)) };
  return { waive: waiveOps(missing.flatMap((m) => m.items), now), skip: new Set() };
}
