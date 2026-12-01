/**
 * Powiązania zadań z dokumentami (SPECYFIKACJA M23, etap D2): zadanie **wymaga** dokumentu (w statusie co
 * najmniej `required_status`), **tworzy** go albo go **dotyczy**. Blokada ukończenia jest miękka (D23):
 * `documentGate` zwraca brakujące dokumenty, „Ukończ mimo to” zapisuje `waived_at` (`waiveOps`), serwer
 * niczego nie blokuje. Wspólne dla webu i telefonu.
 */
import type { DocItem, DocOps } from './documents.ts';
import { compareText } from './format.ts';
import { uuidv5 } from './ids.ts';
import type { DocumentStatus, RequiredDocumentStatus, TaskDocumentRole } from './schemas/primitives.ts';
import type { TaskOp } from './tasks.ts';

/** Id powiązania: to samo na każdym urządzeniu (dwa offline zakładają jeden wiersz). */
export const taskDocumentId = (taskId: string, documentId: string, role: TaskDocumentRole): string => uuidv5(`task-doc:${taskId}:${documentId}:${role}`);

export interface TaskDocLink {
  id: string;
  taskId: string;
  documentId: string;
  role: TaskDocumentRole;
  /** Tylko „wymaga”: najniższy wystarczający status. */
  requiredStatus: RequiredDocumentStatus | null;
  /** „Ukończ mimo to”. */
  waivedAt: string | null;
  deletedAt: string | null;
}

type Row = Record<string, unknown>;
const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export const taskDocumentFromRow = (r: Row): TaskDocLink => ({
  id: String(r.id),
  taskId: String(r.task_id),
  documentId: String(r.document_id),
  role: (str(r.role) ?? 'reference') as TaskDocumentRole,
  requiredStatus: r.role === 'requires' ? ((str(r.required_status) ?? 'ready') as RequiredDocumentStatus) : null,
  waivedAt: str(r.waived_at),
  deletedAt: str(r.deleted_at),
});

/** Kolejność statusów: „Nieaktualny” nigdy nie wystarcza. */
const RANK: Record<DocumentStatus, number> = { required: 0, draft: 1, review: 2, ready: 3, obsolete: -1 };

/** Czy dokument w statusie `status` spełnia wymaganie `required`. */
export const statusSatisfies = (status: DocumentStatus, required: RequiredDocumentStatus): boolean => RANK[status] >= RANK[required];

export interface DocGateItem {
  link: TaskDocLink;
  doc: Pick<DocItem, 'id' | 'title' | 'status' | 'folderId'>;
}

/**
 * Brakujące dokumenty zadania: „wymaga”, bez „Ukończ mimo to”, dokument nie w koszu i w statusie poniżej
 * wymaganego. Dokument nieznany na urządzeniu (ukryty projekt gościa, jeszcze niepobrany) nie blokuje.
 */
export function documentGate(taskId: string, links: readonly TaskDocLink[], docs: ReadonlyMap<string, Pick<DocItem, 'id' | 'title' | 'status' | 'folderId' | 'deletedAt'>>): DocGateItem[] {
  const out: DocGateItem[] = [];
  for (const link of links) {
    if (link.taskId !== taskId || link.role !== 'requires' || link.deletedAt || link.waivedAt) continue;
    const doc = docs.get(link.documentId);
    if (!doc || doc.deletedAt) continue;
    if (!statusSatisfies(doc.status, link.requiredStatus ?? 'ready')) out.push({ link, doc });
  }
  return out;
}

/** Liczba braków na zadanie (znacznik 📄 w wierszu); zadania bez braków pominięte. */
export function docGateCounts(links: readonly TaskDocLink[], docs: ReadonlyMap<string, Pick<DocItem, 'id' | 'title' | 'status' | 'folderId' | 'deletedAt'>>): Map<string, number> {
  const out = new Map<string, number>();
  for (const taskId of new Set(links.map((l) => l.taskId))) {
    const missing = documentGate(taskId, links, docs).length;
    if (missing) out.set(taskId, missing);
  }
  return out;
}

/** „Ukończ mimo to”: pominięcie braków (cofnięcie — w tym samym „Cofnij” co ukończenie). */
export function waiveOps(items: readonly DocGateItem[], now = new Date()): DocOps {
  const at = now.toISOString();
  return {
    ops: items.map((i): TaskOp => ({ table: 'task_documents', id: i.link.id, patch: { waived_at: at } })),
    undo: items.map((i): TaskOp => ({ table: 'task_documents', id: i.link.id, patch: { waived_at: null } })),
  };
}

/** Pytanie przy „Ukończ” zadań z brakami (jedno okno na całe zaznaczenie). */
export function docGateQuestion(missing: readonly { task: { title: string }; items: readonly DocGateItem[] }[]): { title: string; message: string } {
  const docs = [...new Set(missing.flatMap((m) => m.items.map((i) => `„${i.doc.title}”`)))];
  const title = missing.length === 1 ? `Ukończyć „${missing[0]!.task.title}”?` : `Ukończyć ${missing.length} zadania z brakami?`;
  return { title, message: `Brakuje ${docs.length === 1 ? 'dokumentu' : 'dokumentów'}: ${docs.join(', ')}.` };
}

/** Dlaczego tej roli nie da się nadać (serie i nawyki — w pierwszej wersji tylko „dotyczy”). */
export function linkRoleProblem(task: { kind: string; recurrence: unknown }, role: TaskDocumentRole): string | null {
  if (role === 'reference') return null;
  if (task.kind === 'habit') return 'Nawyk może tylko „dotyczyć” dokumentu.';
  if (task.recurrence) return 'Zadanie z powtarzaniem może tylko „dotyczyć” dokumentu.';
  return null;
}

/** Nowe powiązanie (albo przywrócone usunięte — to samo id). */
export function linkDocumentOps(input: {
  task: { id: string; kind: string; recurrence: unknown };
  documentId: string;
  role: TaskDocumentRole;
  requiredStatus?: RequiredDocumentStatus;
  existing?: readonly TaskDocLink[];
}): DocOps & { id: string } {
  const problem = linkRoleProblem(input.task, input.role);
  if (problem) throw new Error(problem);
  const id = taskDocumentId(input.task.id, input.documentId, input.role);
  const live = input.existing?.find((l) => l.id === id && !l.deletedAt);
  if (live) return { id, ops: [], undo: [] };
  const patch = {
    task_id: input.task.id,
    document_id: input.documentId,
    role: input.role,
    required_status: input.role === 'requires' ? (input.requiredStatus ?? 'ready') : null,
    waived_at: null,
    deleted_at: null,
  };
  return { id, ops: [{ table: 'task_documents', id, patch }], undo: [{ table: 'task_documents', id, patch: { deleted_at: new Date().toISOString() } }] };
}

export function unlinkDocumentOps(link: TaskDocLink, now = new Date()): DocOps {
  return {
    ops: [{ table: 'task_documents', id: link.id, patch: { deleted_at: now.toISOString() } }],
    undo: [{ table: 'task_documents', id: link.id, patch: { deleted_at: null } }],
  };
}

export function requiredStatusOps(link: TaskDocLink, status: RequiredDocumentStatus): DocOps {
  if (link.role !== 'requires' || link.requiredStatus === status) return { ops: [], undo: [] };
  return {
    ops: [{ table: 'task_documents', id: link.id, patch: { required_status: status } }],
    undo: [{ table: 'task_documents', id: link.id, patch: { required_status: link.requiredStatus } }],
  };
}

/** Kolejność w sekcji „Dokumenty” zadania: wymaga, tworzy, dotyczy; w roli — po nazwie dokumentu. */
export function sortTaskLinks<T extends { link: TaskDocLink; title: string }>(items: readonly T[]): T[] {
  const order: Record<TaskDocumentRole, number> = { requires: 0, produces: 1, reference: 2 };
  return [...items].sort((a, b) => order[a.link.role] - order[b.link.role] || compareText(a.title, b.title));
}
