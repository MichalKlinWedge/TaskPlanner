/**
 * Kosz dokumentów projektu (M23): dokumenty usunięte w ostatnich `TRASH_DAYS` dniach (jak zadania),
 * przywrócenie razem z folderami nad nimi, które też są w koszu (inaczej dokument byłby niewidoczny),
 * i teksty definitywnego usunięcia (`purge_documents`, tylko z siecią — jak `purge_tasks`).
 */
import type { DocFolder, DocItem, DocOps } from './documents.ts';
import { isTransientError } from './errors.ts';
import { plural } from './format.ts';
import { TRASH_DAYS, type TaskOp } from './tasks.ts';

/** Dokumenty w koszu z ostatnich `TRASH_DAYS` dni, od ostatnio usuniętych. */
export function trashedDocuments(docs: readonly DocItem[], now: Date | number = Date.now()): DocItem[] {
  const since = Number(now) - TRASH_DAYS * 86_400_000;
  return docs
    .filter((d) => d.deletedAt && Date.parse(d.deletedAt) > since)
    .sort((a, b) => Date.parse(b.deletedAt!) - Date.parse(a.deletedAt!) || (a.id < b.id ? -1 : 1));
}

/** Foldery w koszu nad folderem `folderId` (od niego w górę). */
function trashedAncestors(folderId: string, folders: readonly DocFolder[]): DocFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: DocFolder[] = [];
  const seen = new Set<string>();
  for (let f = byId.get(folderId); f && !seen.has(f.id); f = f.parentId ? byId.get(f.parentId) : undefined) {
    seen.add(f.id);
    if (f.deletedAt) out.push(f);
  }
  return out;
}

/** Przywrócenie dokumentów z kosza (z folderami, które też są w koszu); cofnięcie wkłada wszystko z powrotem. */
export function restoreDocumentsOps(docs: readonly DocItem[], folders: readonly DocFolder[]): DocOps {
  const ops: TaskOp[] = [];
  const undo: TaskOp[] = [];
  const done = new Set<string>();
  for (const doc of docs) {
    if (!doc.deletedAt) continue;
    for (const f of trashedAncestors(doc.folderId, folders).reverse()) {
      if (done.has(f.id)) continue;
      done.add(f.id);
      ops.push({ table: 'doc_folders', id: f.id, patch: { deleted_at: null } });
      undo.push({ table: 'doc_folders', id: f.id, patch: { deleted_at: f.deletedAt } });
    }
    ops.push({ table: 'documents', id: doc.id, patch: { deleted_at: null } });
    undo.push({ table: 'documents', id: doc.id, patch: { deleted_at: doc.deletedAt } });
  }
  return { ops, undo };
}

/** Foldery w koszu, które przywrócenie wyciągnie razem z dokumentem (informacja przy przycisku). */
export const restoredFolderNames = (doc: DocItem, folders: readonly DocFolder[]): string[] =>
  trashedAncestors(doc.folderId, folders)
    .reverse()
    .map((f) => f.name ?? 'folder projektu');

export function documentPurgeQuestion(titles: readonly string[], shared = false): { title: string; text: string } {
  return {
    title: titles.length === 1 ? `Usunąć na stałe „${titles[0]}”?` : `Usunąć na stałe ${plural(titles.length, ['dokument', 'dokumenty', 'dokumentów'])}?`,
    text:
      `${titles.length === 1 ? 'Dokument' : 'Dokumenty'} z wersjami, plikami, powiązaniami z zadaniami i historią znikną z serwera i wszystkich urządzeń` +
      `${shared ? ', także u innych osób w tej przestrzeni' : ''}. Tego nie da się cofnąć.`,
  };
}

/** Dlaczego definitywne usunięcie się nie udało (błąd `purgeDocuments` z `packages/sync`). */
export function documentPurgeErrorText(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code: unknown }).code) : '';
  if (code === 'TP007') return 'Na serwerze tego dokumentu nie ma w koszu — przywrócono go na innym urządzeniu albo usunięcie czeka jeszcze na wysłanie.';
  if (code === 'TP003') return 'Dokument jest udostępniony Ci tylko do podglądu — nie da się go usunąć.';
  if (isTransientError(error)) return 'Brak połączenia z serwerem. Definitywne usunięcie wymaga sieci.';
  return `Nie udało się usunąć dokumentu na stałe: ${error instanceof Error ? error.message : String(error)}`;
}
