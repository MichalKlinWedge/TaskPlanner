/**
 * Dokumenty na osi czasu (M23, D5): termin dokumentu (`due_date`) jako kamień milowy w wierszu projektu
 * i naruszenie, gdy zadanie „wymaga” dokumentu, którego termin wypada po początku zadania (jak zależność
 * zaczynająca się za wcześnie). Dokument, który już spełnia wymagany status, nie jest naruszeniem.
 */
import { daysBetween } from './dates.ts';
import type { DocItem } from './documents.ts';
import type { LocalDate } from './schemas/primitives.ts';
import { statusSatisfies, type TaskDocLink } from './task-documents.ts';

export interface DocMilestone {
  documentId: string;
  /** Projekt (lista) dokumentu. */
  projectId: string;
  date: LocalDate;
  title: string;
  /** „Gotowy” albo „Nieaktualny” — kamień zaliczony. */
  done: boolean;
}

export interface DocViolation {
  taskId: string;
  documentId: string;
  /** Początek zadania (start albo termin) i termin dokumentu. */
  start: LocalDate;
  due: LocalDate;
  /** O ile dni dokument jest za późno. */
  days: number;
}

export function documentTimeline(input: {
  documents: readonly DocItem[];
  links: readonly TaskDocLink[];
  tasks: readonly { id: string; listId: string; status: string; startDate: LocalDate | null; dueDate: LocalDate | null }[];
  projectIds: ReadonlySet<string>;
}): { milestones: DocMilestone[]; violations: DocViolation[] } {
  const milestones = input.documents
    .filter((d) => !d.deletedAt && d.dueDate && d.listId && input.projectIds.has(d.listId))
    .map((d): DocMilestone => ({ documentId: d.id, projectId: d.listId!, date: d.dueDate!, title: d.title, done: d.status === 'ready' || d.status === 'obsolete' }))
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.title < b.title ? -1 : 1));
  const docs = new Map(input.documents.filter((d) => !d.deletedAt).map((d) => [d.id, d]));
  const tasks = new Map(input.tasks.map((t) => [t.id, t]));
  const violations: DocViolation[] = [];
  for (const l of input.links) {
    if (l.role !== 'requires' || l.deletedAt || l.waivedAt) continue;
    const doc = docs.get(l.documentId);
    const task = tasks.get(l.taskId);
    if (!doc?.dueDate || !task || task.status === 'done' || task.status === 'cancelled' || !input.projectIds.has(task.listId)) continue;
    if (doc.status !== 'obsolete' && statusSatisfies(doc.status, l.requiredStatus ?? 'ready')) continue;
    const start = task.startDate ?? task.dueDate;
    if (!start || doc.dueDate <= start) continue;
    violations.push({ taskId: task.id, documentId: doc.id, start, due: doc.dueDate, days: daysBetween(start, doc.dueDate) });
  }
  return { milestones, violations };
}
