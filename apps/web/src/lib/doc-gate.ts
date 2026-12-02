"use client";

/**
 * Miękka blokada ukończenia (M23, D2): zadania „wymagające” dokumentu, który nie ma jeszcze wymaganego
 * statusu. Braki liczy core `documentGate` z lokalnej bazy; „Ukończ mimo to” dokłada `waiveOps` do
 * operacji ukończenia (jedno „Cofnij”), „Otwórz zadanie” otwiera panel z sekcją „Dokumenty”.
 */
import { docGateQuestion, waiveOps, type DocGateItem, type DocOps } from "@taskplanner/core";
import { DOC_GATE_SQL, docGateCountsFrom, readDocGate as readGate, type TabStore } from "@taskplanner/sync";
import { createContext, createElement, useContext, useMemo, type ReactNode } from "react";

import { chooseOption } from "@/components/app/choice-dialog";

import { useLocalQuery } from "./local-store";
import { requestOpenTask } from "./notifications";

type Row = Record<string, string | number | null>;

/** Liczba brakujących dokumentów na zadanie (znacznik 📄 w wierszach) — odświeżana po zmianie powiązań i dokumentów. */
export function useDocGateCounts(store: TabStore | null): Map<string, number> {
  const { rows } = useLocalQuery<Row>(store, DOC_GATE_SQL, [], ["task_documents", "documents"]);
  return useMemo(() => docGateCountsFrom(rows), [rows]);
}

const DocGatesContext = createContext<ReadonlyMap<string, number>>(new Map());

/** Jedno zapytanie na całą aplikację; wiersze zadań czytają liczbę braków przez `useDocGates`. */
export function DocGatesProvider({ store, children }: { store: TabStore; children: ReactNode }) {
  return createElement(DocGatesContext.Provider, { value: useDocGateCounts(store) }, children);
}

export const useDocGates = (): ReadonlyMap<string, number> => useContext(DocGatesContext);

/** Braki podanych zadań prosto z lokalnej bazy (w chwili ukończenia; zapytanie wspólne z telefonem — `@taskplanner/sync`). */
export const readDocGate = (store: TabStore, taskIds: readonly string[]): Promise<Map<string, DocGateItem[]>> => readGate((sql, params) => store.query(sql, params), taskIds);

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
