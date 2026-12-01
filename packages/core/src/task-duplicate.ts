/**
 * „Powiel” (v1.x): kopia zadania razem z podzadaniami tuż pod oryginałem — ta sama lista i rodzic,
 * tytuł, opis, priorytet, czas (`duration_min`), kolumna tablicy, odpowiedzialny, uczestnicy, tagi
 * (w tej samej kolejności), linki, własne przypomnienia względne i „wynika z”. Bez terminów
 * (start, termin, godzina, strefa, powtarzanie — kotwica serii to data), komentarzy, plików
 * (ścieżka w Storage należy do oryginału, usunięcie na stałe skasowałoby plik obu zadaniom),
 * zależności, historii ukończeń i czasu. Kopia jest otwarta (`todo`), poza karteczkami („Do ułożenia”).
 * Anulowane podzadania i nawyki zostają pominięte. Wiersze czyta `readTaskCopySource` w `packages/sync`.
 */
import { participantId, taskTagId, uuidv7 } from './ids.ts';
import { keyBetween } from './sort-key.ts';
import type { TaskOp } from './tasks.ts';

/** Wiersze zadania i jego poddrzewa z lokalnej bazy (kolumny jsonb już zdekodowane). */
export interface TaskCopySource {
  tasks: readonly {
    id: string;
    list_id: string;
    parent_id: string | null;
    kind: string;
    title: string;
    description_md: string | null;
    status: string;
    priority: number;
    duration_min: number | null;
    sort_key: string;
    assignee_id?: string | null;
    board_column_id?: string | null;
    derived_from?: unknown;
  }[];
  /** Klucz kolejności następnego rodzeństwa oryginału (`null` = oryginał jest ostatni). */
  nextSortKey: string | null;
  /** Tagi zadań w kolejności zadania. */
  tags: readonly { task_id: string; tag_id: string; sort_key: string | null }[];
  participants: readonly { task_id: string; collaborator_id: string }[];
  /** Przypomnienia użytkownika (cudzych się nie kopiuje — przypomnienie jest osobiste). */
  reminders: readonly { task_id: string; kind: string; offset_min: number | null }[];
  /** Załączniki-linki. */
  links: readonly { task_id: string; url: string; name: string | null; preview: unknown }[];
}

export interface TaskCopy {
  taskId: string;
  ops: TaskOp[];
  /** Kopia (z podzadaniami) do kosza. */
  undo: TaskOp[];
  /** Ile podzadań skopiowano. */
  subtasks: number;
}

const byKey = <T extends { sort_key: string; id: string }>(a: T, b: T) => (a.sort_key < b.sort_key ? -1 : a.sort_key > b.sort_key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Nawyk się nie powiela (ma własny formularz i historię). */
export const canDuplicateTask = (task: { kind: string }): boolean => task.kind === 'task';

/** Operacje kopii zadania `rootId` (jeden `mutateMany`); `null` = nie ma zadania albo to nawyk. */
export function duplicateTaskOps(source: TaskCopySource, rootId: string, options: { newId?: () => string; now?: Date | string } = {}): TaskCopy | null {
  const newId = options.newId ?? (() => uuidv7());
  const root = source.tasks.find((t) => t.id === rootId);
  if (!root || !canDuplicateTask(root)) return null;

  const children = new Map<string, TaskCopySource['tasks'][number][]>();
  for (const task of source.tasks) {
    if (task.id === rootId || !task.parent_id || task.status === 'cancelled' || !canDuplicateTask(task)) continue;
    children.set(task.parent_id, [...(children.get(task.parent_id) ?? []), task]);
  }
  const ids = new Map<string, string>();
  const order: TaskCopySource['tasks'][number][] = [];
  const walk = (task: TaskCopySource['tasks'][number]) => {
    if (ids.has(task.id)) return;
    ids.set(task.id, newId());
    order.push(task);
    for (const child of (children.get(task.id) ?? []).sort(byKey)) walk(child);
  };
  walk(root);

  const ops: TaskOp[] = [];
  for (const task of order) {
    const id = ids.get(task.id)!;
    const isRoot = task.id === rootId;
    const derived = Array.isArray(task.derived_from) && task.derived_from.length ? [...task.derived_from] : null;
    ops.push({
      table: 'tasks',
      id,
      patch: {
        list_id: root.list_id,
        parent_id: isRoot ? root.parent_id : ids.get(task.parent_id!)!,
        kind: 'task',
        title: task.title,
        description_md: task.description_md,
        status: 'todo',
        completed_at: null,
        priority: task.priority,
        start_date: null,
        due_date: null,
        due_time: null,
        duration_min: task.duration_min,
        time_zone: null,
        recurrence: null,
        habit: null,
        // Kopia tuż pod oryginałem; podzadania kopii zachowują swoje klucze (osobne rodzeństwo).
        sort_key: isRoot ? keyBetween(task.sort_key, source.nextSortKey ?? undefined) : task.sort_key,
        board_sort_key: null,
        source: { kind: 'manual' },
        postpone_count: 0,
        assignee_id: task.assignee_id ?? null,
        board_column_id: task.board_column_id ?? null,
        canvas_pos: null,
        derived_from: derived,
      },
    });
  }

  const copyOf = (taskId: string) => ids.get(taskId);
  for (const t of source.tags) {
    const id = copyOf(t.task_id);
    if (id) ops.push({ table: 'task_tags', id: taskTagId(id, t.tag_id), patch: { task_id: id, tag_id: t.tag_id, sort_key: t.sort_key, deleted_at: null } });
  }
  for (const p of source.participants) {
    const id = copyOf(p.task_id);
    if (id) ops.push({ table: 'task_participants', id: participantId(id, p.collaborator_id), patch: { task_id: id, collaborator_id: p.collaborator_id, deleted_at: null } });
  }
  for (const r of source.reminders) {
    const id = copyOf(r.task_id);
    // Przypomnienie z datą to termin — kopia go nie ma; względne zadziała, gdy kopia dostanie termin.
    if (id && r.kind === 'relative' && r.offset_min !== null) {
      ops.push({ table: 'reminders', id: newId(), patch: { task_id: id, kind: 'relative', offset_min: r.offset_min, at_date: null, at_time: null } });
    }
  }
  for (const l of source.links) {
    const id = copyOf(l.task_id);
    if (id) ops.push({ table: 'attachments', id: newId(), patch: { task_id: id, kind: 'link', storage_path: null, name: l.name, mime: null, size_bytes: null, url: l.url, preview: l.preview ?? null, deleted_at: null } });
  }

  const at = new Date(options.now ?? Date.now()).toISOString();
  return {
    taskId: ids.get(rootId)!,
    ops,
    undo: order.map((t) => ({ table: 'tasks', id: ids.get(t.id)!, patch: { deleted_at: at } })),
    subtasks: order.length - 1,
  };
}

/** Tekst dymka po powieleniu. */
export function duplicateToast(title: string, subtasks: number): string {
  return subtasks ? `Powielono „${title}” z podzadaniami (${subtasks})` : `Powielono „${title}”`;
}
