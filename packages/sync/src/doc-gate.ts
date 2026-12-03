/**
 * Miękka blokada ukończenia (M23, D2/D4): braki dokumentów zadań prosto z lokalnej bazy — wspólne dla webu
 * (`TabStore.query`) i telefonu (`engine.db.all`, także bez ekranu: widżet, powiadomienie, alarm). Reguły
 * w core `documentGate` / `docGateCounts`.
 */
import { docGateCounts, documentFromRow, documentGate, taskDocumentFromRow, type DocGateItem, type DocItem, type TaskDocInfo, type TaskDocLink } from '@taskplanner/core';

import type { BackupQuery } from './backup.ts';
import type { SqlRow } from './local-db.ts';

/** Powiązania „wymaga” bez pominięcia + ich dokumenty (kolumny dokumentu z przedrostkiem `doc_`). */
export const DOC_GATE_SQL = `select td.id, td.task_id, td.document_id, td.role, td.required_status, td.waived_at, td.deleted_at,
    d.id as doc_id, d.title as doc_title, d.status as doc_status, d.folder_id as doc_folder_id, d.deleted_at as doc_deleted_at, d.scope_id as doc_scope_id
  from task_documents td join documents d on d.id = td.document_id
  where td.deleted_at is null and td.role = 'requires' and td.waived_at is null`;

export function docGateData(rows: readonly SqlRow[]): { links: TaskDocLink[]; docs: Map<string, DocItem> } {
  const links = rows.map(taskDocumentFromRow);
  const docs = new Map(
    rows.map((r) => {
      const doc = documentFromRow({ id: r.doc_id, title: r.doc_title, status: r.doc_status, folder_id: r.doc_folder_id, deleted_at: r.doc_deleted_at, scope_id: r.doc_scope_id });
      return [doc.id, doc] as const;
    }),
  );
  return { links, docs };
}

/** Liczba brakujących dokumentów na zadanie (znacznik 📄 w wierszach). */
export const docGateCountsFrom = (rows: readonly SqlRow[]): Map<string, number> => {
  const { links, docs } = docGateData(rows);
  return docGateCounts(links, docs);
};

/** Braki podanych zadań (w chwili ukończenia). */
export async function readDocGate(query: BackupQuery, taskIds: readonly string[]): Promise<Map<string, DocGateItem[]>> {
  const out = new Map<string, DocGateItem[]>();
  if (!taskIds.length) return out;
  const rows = await query(`${DOC_GATE_SQL} and td.task_id in (${taskIds.map(() => '?').join(', ')})`, [...taskIds]);
  const { links, docs } = docGateData(rows);
  for (const id of taskIds) {
    const items = documentGate(id, links, docs);
    if (items.length) out.set(id, items);
  }
  return out;
}

/** Powiązania zadań z dokumentami spoza kosza (każda rola) — filtr „Dokumenty” (`any` / `none`). */
export const DOC_LINKS_SQL = `select td.task_id, count(*) as n from task_documents td join documents d on d.id = td.document_id and d.deleted_at is null
  where td.deleted_at is null group by td.task_id`;

/** `ViewTask.docs` z wierszy `DOC_GATE_SQL` (braki) i `DOC_LINKS_SQL` (powiązania). */
export function docInfoFrom(gateRows: readonly SqlRow[], linkRows: readonly SqlRow[]): Map<string, TaskDocInfo> {
  const missing = docGateCountsFrom(gateRows);
  const out = new Map<string, TaskDocInfo>();
  for (const r of linkRows) out.set(String(r.task_id), { linked: Number(r.n), missing: missing.get(String(r.task_id)) ?? 0 });
  return out;
}
