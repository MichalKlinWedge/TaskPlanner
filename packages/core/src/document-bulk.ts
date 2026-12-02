/**
 * Grupowe zmiany dokumentów (zaznaczenie na liście dokumentów, web i telefon): status, termin, ważność i
 * powiązanie z zadaniem — jeden zapis z jednym „Cofnij”. Przeniesienie i kosz mają już operacje na wielu
 * dokumentach (`moveDocumentsOps`, `deleteDocumentsOps`). Dokumenty tylko do podglądu odfiltrowuje aplikacja
 * (`editable`), zanim tu trafią; liczniki pominiętych składa `bulkDocumentsNote`.
 */
import { documentPatchOps, type DocItem, type DocOps } from './documents.ts';
import { DOCUMENT_STATUS, REQUIRED_DOCUMENT_STATUS, TASK_DOCUMENT_ROLE } from './labels.ts';
import { plural } from './format.ts';
import type { DocumentStatus, LocalDate, RequiredDocumentStatus, TaskDocumentRole } from './schemas/primitives.ts';
import { linkDocumentOps, linkRoleProblem, taskDocumentId, type TaskDocLink } from './task-documents.ts';

const DOCS = ['dokument', 'dokumenty', 'dokumentów'] as const;

export interface BulkDocOps extends DocOps {
  /** Dokumenty, które coś zmieniły. */
  changed: number;
  /** Dokumenty, które już miały tę wartość. */
  unchanged: number;
}

type BulkField = 'status' | 'due_date' | 'valid_until';

function bulkPatchOps(docs: readonly DocItem[], patch: Partial<Record<BulkField, unknown>>): BulkDocOps {
  const ops: DocOps['ops'] = [];
  const undo: DocOps['undo'] = [];
  let changed = 0;
  for (const doc of docs) {
    const made = documentPatchOps(doc, patch);
    if (!made.ops.length) continue;
    changed += 1;
    ops.push(...made.ops);
    undo.push(...made.undo);
  }
  return { ops, undo, changed, unchanged: docs.length - changed };
}

/** Ten sam status dla wszystkich (także „Gotowy” i „Nieaktualny” — jak w panelu dokumentu). */
export const bulkStatusOps = (docs: readonly DocItem[], status: DocumentStatus): BulkDocOps => bulkPatchOps(docs, { status });

/** Termin (`due_date`) albo ważność (`valid_until`); `null` = usuń datę. */
export const bulkDateOps = (docs: readonly DocItem[], field: 'due_date' | 'valid_until', date: LocalDate | null): BulkDocOps => bulkPatchOps(docs, { [field]: date });

export interface BulkLinkOps extends DocOps {
  linked: number;
  /** Już powiązane z tym zadaniem w tej roli. */
  already: number;
  /** Z innej przestrzeni niż zadanie (serwer odrzuca — TP004). */
  otherWorkspace: number;
}

/**
 * Wszystkie dokumenty z jednym zadaniem w jednej roli („wymaga” — z wymaganym statusem). Zadanie z powtarzaniem
 * i nawyk mogą tylko „dotyczyć” (wyjątek z `linkRoleProblem`). `existing` = żywe powiązania (wystarczą tego zadania).
 */
export function bulkLinkDocumentsOps(input: {
  task: { id: string; kind: string; recurrence: unknown; workspaceId: string };
  docs: readonly DocItem[];
  role: TaskDocumentRole;
  requiredStatus?: RequiredDocumentStatus;
  existing?: readonly TaskDocLink[];
}): BulkLinkOps {
  const problem = linkRoleProblem(input.task, input.role);
  if (problem) throw new Error(problem);
  const live = new Set((input.existing ?? []).filter((l) => !l.deletedAt).map((l) => l.id));
  const out: BulkLinkOps = { ops: [], undo: [], linked: 0, already: 0, otherWorkspace: 0 };
  const seen = new Set<string>();
  for (const doc of input.docs) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    if (doc.workspaceId !== input.task.workspaceId) {
      out.otherWorkspace += 1;
      continue;
    }
    if (live.has(taskDocumentId(input.task.id, doc.id, input.role))) {
      out.already += 1;
      continue;
    }
    const made = linkDocumentOps({ task: input.task, documentId: doc.id, role: input.role, requiredStatus: input.requiredStatus });
    out.ops.push(...made.ops);
    out.undo.push(...made.undo);
    out.linked += 1;
  }
  return out;
}

/** Komunikat po zmianie grupowej, np. „Status „Gotowy”: 3 dokumenty (1 już miał tę wartość, 2 tylko do podglądu — pominięte)”. */
export function bulkDocumentsNote(head: string, counts: { changed: number; unchanged?: number; readOnly?: number; already?: number; otherWorkspace?: number }): string {
  const notes = [
    counts.unchanged ? `${plural(counts.unchanged, ['już miał', 'już miały', 'już miało'])} tę wartość` : null,
    counts.already ? `${plural(counts.already, ['już był powiązany', 'już były powiązane', 'już było powiązanych'])}` : null,
    counts.otherWorkspace ? `${plural(counts.otherWorkspace, DOCS)} z innej przestrzeni` : null,
    counts.readOnly ? `${counts.readOnly} tylko do podglądu — ${counts.readOnly === 1 ? 'pominięty' : 'pominięte'}` : null,
  ].filter(Boolean);
  return `${head}: ${plural(counts.changed, DOCS)}${notes.length ? ` (${notes.join(', ')})` : ''}`;
}

/** Nagłówki komunikatów zmian grupowych. */
export const bulkStatusHead = (status: DocumentStatus): string => `Status „${DOCUMENT_STATUS[status]}”`;
export const bulkLinkHead = (taskTitle: string, role: TaskDocumentRole, required?: RequiredDocumentStatus): string =>
  `Powiązano z „${taskTitle}” (${TASK_DOCUMENT_ROLE[role].label.toLowerCase()}${role === 'requires' ? `, wymagany status: ${REQUIRED_DOCUMENT_STATUS[required ?? 'ready']}` : ''})`;
