/**
 * Wiersz lokalnej bazy → `ViewTask`; ukończenie zwykłego zadania, serii i nawyku z cofnięciem.
 */
import { describe, expect, it } from 'vitest';

import { completionId, tagId, taskTagId } from '../ids.ts';
import { parseQuickAdd } from '../quick-add.ts';
import {
  bulkTaskOps,
  tagCoverage,
  attachSubtaskOps,
  canAddSubtask,
  subtaskCandidates,
  completeTaskOps,
  datesPatch,
  deleteTaskOps,
  descendants,
  dropTaskOps,
  dropTasksOps,
  draggedRoots,
  nudgeTasksOps,
  treeMoveUndo,
  endSeriesOps,
  moveTaskOps,
  nudgeTaskOps,
  openDescendants,
  overdueLaterLabel,
  overdueLaterOps,
  overdueToTodayOps,
  parentCandidates,
  quickAddTaskOps,
  reopenTaskPatch,
  reparentTaskOps,
  restoreTaskOps,
  skipOccurrenceOps,
  tagsForWorkspace,
  tagVisibleIn,
  tagWorkspaceIds,
  tagWorkspacesPatch,
  taskDepth,
  taskTagOps,
  withSharedTags,
  type SharedTagFields,
  scopeTag,
  toViewTask,
  type LocalTaskRow,
  type QuickAddScope,
} from '../tasks.ts';
import type { ViewTask } from '../views.ts';

const ID = '0190a000-0000-7000-8000-000000000001';

const row: LocalTaskRow = {
  id: ID,
  scope_id: 'w1',
  list_id: 'l1',
  parent_id: null,
  kind: 'task',
  title: 'Podlać kwiaty',
  status: 'todo',
  priority: 3,
  start_date: null,
  due_date: '2026-11-18',
  due_time: null,
  duration_min: null,
  recurrence: null,
  habit: null,
  completed_at: null,
  created_at: '2026-11-01T10:00:00Z',
  sort_key: 'a0',
  postpone_count: 2,
  field_clock: JSON.stringify({ status: '001763460000000:00000:dev1' }),
};

const NOW = '2026-11-19T11:00:00Z';

describe('toViewTask', () => {
  it('kolumny i JSON z tekstu', () => {
    const task = toViewTask({ ...row, recurrence: '{"mode":"after_completion","every":{"unit":"day","n":3}}' }, ['t1']);
    expect(task).toMatchObject({ id: ID, workspaceId: 'w1', listId: 'l1', dueDate: '2026-11-18', priority: 3, tagIds: ['t1'], postponeCount: 2 });
    expect(task.recurrence).toEqual({ mode: 'after_completion', every: { unit: 'day', n: 3 } });
    expect(task.statusChangedAt).toBe(new Date(1763460000000).toISOString());
  });

  it('zła reguła i brak created_at nie psują widoku', () => {
    const task = toViewTask({ ...row, recurrence: '{"mode":"co-tydzień"}', habit: 'nie-json', created_at: null, field_clock: null });
    expect(task.recurrence).toBeNull();
    expect(task.habit).toBeNull();
    expect(task.createdAt).toBe('1970-01-01T00:00:00.000Z');
    expect(task.statusChangedAt).toBeNull();
  });
});

describe('completeTaskOps', () => {
  it('zwykłe zadanie: done i cofnięcie', () => {
    const { ops, undo, nextDue } = completeTaskOps(toViewTask(row), { now: NOW });
    expect(ops).toEqual([{ table: 'tasks', id: ID, patch: { status: 'done', completed_at: '2026-11-19T11:00:00.000Z' } }]);
    expect(undo).toEqual([{ table: 'tasks', id: ID, patch: { status: 'todo', completed_at: null } }]);
    expect(nextDue).toBeNull();
  });

  it('seria według harmonogramu po terminie: wpis wykonania, termin po dziś, zakres przesunięty', () => {
    const task = toViewTask({ ...row, start_date: '2026-11-16', recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=WE', anchor: '2026-11-04' } });
    const { ops, undo, nextDue } = completeTaskOps(task, { now: NOW, timeZone: 'Europe/Warsaw' });
    expect(nextDue).toBe('2026-11-25');
    expect(ops).toEqual([
      {
        table: 'task_completions',
        id: completionId(ID, '2026-11-18'),
        patch: { task_id: ID, occurrence_date: '2026-11-18', kind: 'done', value: null, completed_at: '2026-11-19T11:00:00.000Z', deleted_at: null },
      },
      { table: 'tasks', id: ID, patch: { due_date: '2026-11-25', start_date: '2026-11-23', postpone_count: 0 } },
    ]);
    expect(undo).toEqual([
      { table: 'task_completions', id: completionId(ID, '2026-11-18'), patch: { deleted_at: '2026-11-19T11:00:00.000Z' } },
      { table: 'tasks', id: ID, patch: { due_date: '2026-11-18', start_date: '2026-11-16', postpone_count: 2 } },
    ]);
  });

  it('po ukończeniu: od dnia ukończenia; ostatnie wystąpienie zamyka serię', () => {
    const after = toViewTask({ ...row, recurrence: { mode: 'after_completion', every: { unit: 'day', n: 3 } } });
    expect(completeTaskOps(after, { now: NOW }).nextDue).toBe('2026-11-22');
    const last = toViewTask({ ...row, recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY;COUNT=3', anchor: '2026-11-16' } });
    const { ops, nextDue } = completeTaskOps(last, { now: NOW });
    expect(nextDue).toBeNull();
    expect(ops.map((o) => o.table)).toEqual(['task_completions', 'tasks']);
    expect(ops[1]!.patch).toEqual({ status: 'done', completed_at: '2026-11-19T11:00:00.000Z' });
  });

  it('dzień ukończenia w strefie użytkownika; nawyk = wpis na dziś', () => {
    const habit = toViewTask({ ...row, kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } });
    // 23:30 UTC 19.11 = 00:30 20.11 w Warszawie.
    const { ops } = completeTaskOps(habit, { now: '2026-11-19T23:30:00Z', timeZone: 'Europe/Warsaw' });
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ table: 'task_completions', id: completionId(ID, '2026-11-20'), patch: { occurrence_date: '2026-11-20' } });
  });

  it('ponowne otwarcie', () => {
    expect(reopenTaskPatch()).toEqual({ status: 'todo', completed_at: null });
  });
});

describe('wystąpienia serii (M7)', () => {
  const weekly = toViewTask({ ...row, recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=WE', anchor: '2026-11-04' } });
  const subtasks = [
    { id: 's1', status: 'done' as const, completedAt: '2026-11-18T10:00:00.000Z' },
    { id: 's2', status: 'todo' as const, completedAt: null },
    { id: 's3', status: 'in_progress' as const, completedAt: null },
  ];

  it('ukończenie serii resetuje podzadania i cofa reset', () => {
    const { ops, undo } = completeTaskOps(weekly, { now: NOW, subtasks });
    expect(ops.slice(2)).toEqual([
      { table: 'tasks', id: 's1', patch: { status: 'todo', completed_at: null } },
      { table: 'tasks', id: 's3', patch: { status: 'todo', completed_at: null } },
    ]);
    expect(undo.slice(2)).toEqual([
      { table: 'tasks', id: 's1', patch: { status: 'done', completed_at: '2026-11-18T10:00:00.000Z' } },
      { table: 'tasks', id: 's3', patch: { status: 'in_progress', completed_at: null } },
    ]);
  });

  it('koniec serii nie rusza podzadań', () => {
    const last = toViewTask({ ...row, recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY;COUNT=3', anchor: '2026-11-16' } });
    expect(completeTaskOps(last, { now: NOW, subtasks }).ops.map((o) => o.id)).toEqual([completionId(ID, '2026-11-18'), ID]);
  });

  it('pominięcie: wpis skipped i następny termin', () => {
    const { ops, nextDue } = skipOccurrenceOps(weekly, { now: NOW });
    expect(nextDue).toBe('2026-11-25');
    expect(ops[0]).toMatchObject({ table: 'task_completions', id: completionId(ID, '2026-11-18'), patch: { kind: 'skipped' } });
    expect(ops[1]).toMatchObject({ patch: { due_date: '2026-11-25' } });
  });

  it('pominięcie ostatniego wystąpienia anuluje serię; zwykłe zadanie nie ma czego pomijać', () => {
    const last = toViewTask({ ...row, recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY;COUNT=3', anchor: '2026-11-16' } });
    expect(skipOccurrenceOps(last, { now: NOW }).ops[1]!.patch).toEqual({ status: 'cancelled', completed_at: '2026-11-19T11:00:00.000Z' });
    expect(skipOccurrenceOps(toViewTask(row), { now: NOW }).ops).toEqual([]);
  });

  it('zakończenie serii: anulowana, reguła zostaje, cofnięcie', () => {
    const { ops, undo } = endSeriesOps(weekly, NOW);
    expect(ops).toEqual([{ table: 'tasks', id: ID, patch: { status: 'cancelled', completed_at: '2026-11-19T11:00:00.000Z' } }]);
    expect(undo).toEqual([{ table: 'tasks', id: ID, patch: { status: 'todo', completed_at: null } }]);
    expect(endSeriesOps(toViewTask(row), NOW).ops).toEqual([]);
  });
});

describe('quickAddTaskOps', () => {
  const scope: QuickAddScope = {
    userId: 'u1',
    workspaces: [
      { id: 'w-dom', name: 'Dom' },
      { id: 'w-praca', name: 'Praca' },
    ],
    lists: [
      { id: 'in-dom', workspaceId: 'w-dom', kind: 'inbox', name: 'Inbox' },
      { id: 'in-praca', workspaceId: 'w-praca', kind: 'inbox', name: 'Inbox' },
      { id: 'l-remont', workspaceId: 'w-dom', kind: 'project', name: 'Remont kuchni' },
    ],
    tags: [{ id: 'g-tel', name: 'telefon', sortKey: 'b' }],
    defaultListId: 'in-dom',
    lastSortKey: (listId) => (listId === 'l-remont' ? 'm' : undefined),
    newId: (() => {
      let n = 0;
      return () => `id-${++n}`;
    })(),
  };
  const parse = (text: string) =>
    parseQuickAdd(text, {
      now: '2026-11-18T12:00',
      currentWorkspace: 'Dom',
      workspaces: scope.workspaces.map((w) => w.name),
      lists: [{ workspace: 'Dom', name: 'Remont kuchni', kind: 'project' }],
      tags: scope.tags.map((t) => t.name),
    });

  it('pola, przestrzeń → jej Inbox, źródło', () => {
    const text = 'Zapłacić rachunek za prąd jutro o 10:00 #praca !wysoki ~30m';
    const { taskId, listId, ops } = quickAddTaskOps(parse(text), text, scope);
    expect(listId).toBe('in-praca');
    expect(ops).toEqual([
      {
        table: 'tasks',
        id: taskId,
        patch: expect.objectContaining({
          list_id: 'in-praca',
          title: 'Zapłacić rachunek za prąd',
          priority: 2,
          due_date: '2026-11-19',
          due_time: '10:00',
          duration_min: 30,
          source: { kind: 'quick_add', text },
        }),
      },
    ]);
  });

  it('lista z nazwy, koniec kolejności, tag istniejący i nowy, przypomnienie', () => {
    const text = 'Kupić płytki #remont-kuchni @telefon @Hurtownia jutro o 9 ^15m';
    const { taskId, listId, ops } = quickAddTaskOps(parse(text), text, scope);
    expect(listId).toBe('l-remont');
    expect((ops[0]!.patch.sort_key as string) > 'm').toBe(true);
    const newTag = tagId('u1', 'Hurtownia');
    expect(ops.slice(1)).toEqual([
      { table: 'task_tags', id: taskTagId(taskId, 'g-tel'), patch: { task_id: taskId, tag_id: 'g-tel', deleted_at: null } },
      // Nowy tag — tylko w przestrzeni zadania (lista „Remont kuchni” jest w „Dom”).
      { table: 'tags', id: newTag, patch: { name: 'Hurtownia', color: null, sort_key: expect.any(String), workspace_ids: ['w-dom'] } },
      { table: 'task_tags', id: taskTagId(taskId, newTag), patch: { task_id: taskId, tag_id: newTag, deleted_at: null } },
      { table: 'reminders', id: expect.any(String), patch: { task_id: taskId, kind: 'relative', offset_min: 15, at_date: null, at_time: null } },
    ]);
  });

  it('termin domyślny widoku, cykl, pusty tytuł', () => {
    const { ops } = quickAddTaskOps(parse('Podlać kwiaty co tydzień'), 'Podlać kwiaty co tydzień', { ...scope, defaultDueDate: '2026-11-25' });
    expect(ops[0]!.patch).toMatchObject({ list_id: 'in-dom', due_date: '2026-11-18', recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=WE' } });
    expect(quickAddTaskOps(parse('Coś'), 'Coś', { ...scope, defaultDueDate: '2026-11-25' }).ops[0]!.patch.due_date).toBe('2026-11-25');
    expect(() => quickAddTaskOps(parse('jutro'), 'jutro', scope)).toThrow('tytuł');
  });
});

describe('podzadania, przenoszenie, kosz', () => {
  // a → b → c → d (4 poziomy), a → e; f osobno.
  const tree = [
    { id: 'a', parentId: null, listId: 'L1', status: 'todo' },
    { id: 'b', parentId: 'a', listId: 'L1', status: 'done' },
    { id: 'c', parentId: 'b', listId: 'L1', status: 'todo' },
    { id: 'd', parentId: 'c', listId: 'L1', status: 'cancelled' },
    { id: 'e', parentId: 'a', listId: 'L1', status: 'in_progress' },
    { id: 'f', parentId: null, listId: 'L1', status: 'todo' },
  ] as const;

  it('potomkowie, poziom, limit 4 poziomów, otwarte podzadania', () => {
    expect(descendants(tree, 'a').map((t) => t.id)).toEqual(['b', 'e', 'c', 'd']);
    expect(taskDepth(tree, 'a')).toBe(1);
    expect(taskDepth(tree, 'd')).toBe(4);
    expect(canAddSubtask(tree, 'c')).toBe(true);
    expect(canAddSubtask(tree, 'd')).toBe(false);
    expect(openDescendants(tree, 'a').map((t) => t.id)).toEqual(['e', 'c']);
  });

  it('podpięcie istniejącego zadania: ta sama lista, otwarte, bez cyklu i ponad 4 poziomy, na koniec podzadań', () => {
    const rows = [
      ...tree.map((t, i) => ({ ...t, kind: 'task' as const, sortKey: `k${i}` })),
      { id: 'g', parentId: null, listId: 'L1', status: 'todo', kind: 'task', sortKey: 'k6' },
      { id: 'h', parentId: 'g', listId: 'L1', status: 'todo', kind: 'task', sortKey: 'k7' },
      { id: 'x', parentId: null, listId: 'L2', status: 'todo', kind: 'task', sortKey: 'k8' },
      { id: 'n', parentId: null, listId: 'L1', status: 'todo', kind: 'habit', sortKey: 'k9' },
      { id: 'z', parentId: null, listId: 'L1', status: 'done', kind: 'task', sortKey: 'ka' },
    ] as const;
    // Pod „e” (poziom 2): „c” (z „d”) — 2 poziomy, mieści się; „a” to przodek; „b” — 3 poziomy, za głęboko.
    expect(subtaskCandidates(rows, 'e').map((t) => t.id)).toEqual(['c', 'f', 'g', 'h']);
    // Pod „a”: bez obecnych podzadań b, e.
    expect(subtaskCandidates(rows, 'a').map((t) => t.id)).toEqual(['c', 'f', 'g', 'h']);
    expect(subtaskCandidates(rows, 'c').map((t) => t.id)).toEqual(['e', 'f', 'h']);
    expect(subtaskCandidates(rows, 'd')).toEqual([]);

    const attached = attachSubtaskOps(rows, 'a', 'f')!;
    expect(attached.ops).toHaveLength(1);
    expect(attached.ops[0]!.patch.parent_id).toBe('a');
    expect((attached.ops[0]!.patch.sort_key as string) > 'k4').toBe(true);
    expect(attached.undo).toEqual([{ table: 'tasks', id: 'f', patch: { parent_id: null, sort_key: 'k5' } }]);
    expect(attachSubtaskOps(rows, 'c', 'a')).toBeNull();
    expect(attachSubtaskOps(rows, 'a', 'x')).toBeNull();

    // Przepięcie „e” (1 poziom): bez obecnego rodzica „a”, zrobionego „b”, anulowanego „d”, innej listy i nawyku.
    expect(parentCandidates(rows, 'e').map((t) => t.id)).toEqual(['c', 'f', 'g', 'h']);
    // „c” z „d” (2 poziomy): rodzic najwyżej na 2. poziomie, bez obecnego „b” i własnego „d”.
    expect(parentCandidates(rows, 'c').map((t) => t.id)).toEqual(['a', 'e', 'f', 'g', 'h']);
    expect(parentCandidates(rows, 'a')).toEqual([]);

    const moved = reparentTaskOps(rows, 'e', 'g')!;
    expect(moved.ops[0]!.patch.parent_id).toBe('g');
    expect((moved.ops[0]!.patch.sort_key as string) > 'k7').toBe(true);
    expect(moved.undo).toEqual([{ table: 'tasks', id: 'e', patch: { parent_id: 'a', sort_key: 'k4' } }]);
    // Odpięcie: na koniec zadań głównych tej listy (bez „x” z innej listy).
    const detached = reparentTaskOps(rows, 'c', null)!;
    expect(detached.ops[0]!.patch.parent_id).toBeNull();
    expect((detached.ops[0]!.patch.sort_key as string) > 'ka').toBe(true);
    expect(reparentTaskOps(rows, 'e', 'a')).toBeNull();
    expect(reparentTaskOps(rows, 'c', 'd')).toBeNull();
    expect(reparentTaskOps(rows, 'f', null)).toBeNull();
    expect(reparentTaskOps(rows, 'e', 'x')).toBeNull();
  });

  it('daty: bez terminu nie ma godziny ani początku, początek nie po terminie', () => {
    const cur = { startDate: '2026-11-16', dueDate: '2026-11-18', dueTime: '10:00' } as const;
    expect(datesPatch(cur, { due_date: null })).toEqual({ start_date: null, due_date: null, due_time: null });
    expect(datesPatch(cur, { due_date: '2026-11-15' })).toEqual({ start_date: '2026-11-15', due_date: '2026-11-15' });
    expect(datesPatch(cur, { due_time: '11:30' })).toEqual({ due_time: '11:30' });
    expect(datesPatch(cur, { due_date: '2026-11-18' })).toEqual({});
  });

  it('przeniesienie: z podzadaniami; podzadanie na inną listę → zadanie główne', () => {
    expect(moveTaskOps(tree, 'a', 'L2')).toEqual([
      { table: 'tasks', id: 'a', patch: { list_id: 'L2', canvas_pos: null } },
      ...['b', 'e', 'c', 'd'].map((id) => ({ table: 'tasks', id, patch: { list_id: 'L2' } })),
    ]);
    expect(moveTaskOps(tree, 'c', 'L2')[0]).toEqual({ table: 'tasks', id: 'c', patch: { list_id: 'L2', parent_id: null, canvas_pos: null } });
    expect(moveTaskOps(tree, 'a', 'L1')).toEqual([]);
  });

  it('kosz: usunięcie z podzadaniami, przywrócenie tych usuniętych razem', () => {
    const at = '2026-11-19T10:00:00.000Z';
    expect(deleteTaskOps(tree, 'b', at)).toEqual(['b', 'c', 'd'].map((id) => ({ table: 'tasks', id, patch: { deleted_at: at } })));
    const trashed = tree.map((t) => ({ ...t, deletedAt: ['b', 'c'].includes(t.id) ? at : t.id === 'd' ? '2026-11-01T00:00:00.000Z' : null }));
    expect(restoreTaskOps(trashed, 'b', { parentAlive: true })).toEqual([
      { table: 'tasks', id: 'b', patch: { deleted_at: null } },
      { table: 'tasks', id: 'c', patch: { deleted_at: null } },
    ]);
    expect(restoreTaskOps(trashed, 'c', { parentAlive: false })).toEqual([{ table: 'tasks', id: 'c', patch: { deleted_at: null, parent_id: null } }]);
  });

  it('szybkie dodawanie podzadania: lista rodzica, kolejność wśród rodzeństwa', () => {
    const parse = (text: string) => parseQuickAdd(text, { now: '2026-11-18T12:00', workspaces: ['Dom'], lists: [{ workspace: 'Dom', name: 'Zakupy' }], tags: [] });
    const { listId, ops } = quickAddTaskOps(parse('Kupić mleko #zakupy'), 'Kupić mleko #zakupy', {
      userId: 'u1',
      workspaces: [{ id: 'w', name: 'Dom' }],
      lists: [{ id: 'zak', workspaceId: 'w', kind: 'list', name: 'Zakupy' }],
      tags: [],
      defaultListId: 'in',
      parent: { id: 'a', listId: 'L1' },
      lastSortKey: (id) => (id === 'a' ? 'k' : undefined),
    });
    expect(listId).toBe('L1');
    expect(ops[0]!.patch).toMatchObject({ list_id: 'L1', parent_id: 'a' });
    expect((ops[0]!.patch.sort_key as string) > 'k').toBe(true);
  });
});

describe('overdueToTodayOps', () => {
  const at = { today: '2026-11-19' as const, now: '2026-11-19T13:00' };
  const base = { status: 'todo' as const, kind: 'task' as const, recurrence: null, startDate: null, dueTime: null, durationMin: null, postponeCount: 0 };
  const move = (over: Partial<ViewTask>) => overdueToTodayOps({ ...base, id: 'x', title: 'Raport', dueDate: '2026-11-17', ...over } as ViewTask, at);

  it('zaległe z wcześniejszego dnia: termin na dziś, zakres w całości, „Cofnij”', () => {
    expect(move({ startDate: '2026-11-16', postponeCount: 1 })).toEqual({
      ops: [{ table: 'tasks', id: 'x', patch: { due_date: '2026-11-19', start_date: '2026-11-18', postpone_count: 2 } }],
      undo: [{ table: 'tasks', id: 'x', patch: { due_date: '2026-11-17', start_date: '2026-11-16', postpone_count: 1 } }],
      text: '„Raport” → dziś',
    });
  });

  it('godzina, która dziś minęła, znika; przyszła i trwająca zostaje', () => {
    const past = move({ dueTime: '09:00' });
    expect(past).toMatchObject({ ops: [{ patch: { due_date: '2026-11-19', due_time: null } }], undo: [{ patch: { due_time: '09:00' } }] });
    expect(past!.text).toBe('„Raport” → dziś, bez godziny (09:00 minęła)');
    expect(move({ dueTime: '15:00' })!.ops[0]!.patch).not.toHaveProperty('due_time');
    expect(move({ dueTime: '12:30', durationMin: 60 })!.ops[0]!.patch).not.toHaveProperty('due_time');
  });

  it('dzisiejsze po godzinie: znika tylko godzina', () => {
    expect(move({ dueDate: '2026-11-19', dueTime: '09:00' })).toMatchObject({
      ops: [{ table: 'tasks', id: 'x', patch: { due_time: null } }],
      undo: [{ table: 'tasks', id: 'x', patch: { due_time: '09:00' } }],
    });
    expect(Object.keys(move({ dueDate: '2026-11-19', dueTime: '09:00' })!.ops[0]!.patch)).toEqual(['due_time']);
  });

  it('seria zachowuje godzinę; dzisiejszej nie ma czego zmienić', () => {
    const recurrence = { mode: 'schedule' as const, rrule: 'FREQ=DAILY', anchor: '2026-11-01' };
    expect(move({ dueTime: '09:00', recurrence })!.ops[0]!.patch).toEqual({ due_date: '2026-11-19', postpone_count: 1 });
    expect(move({ dueDate: '2026-11-19', dueTime: '09:00', recurrence })).toBeNull();
  });
});

describe('bulkTaskOps', () => {
  const base = toViewTask(row);
  const a = { ...base, id: 'a', dueDate: '2026-11-18' as const, dueTime: '09:00' as const, priority: 3 as const };
  const b = { ...base, id: 'b', parentId: 'a', dueDate: null, priority: 4 as const, postponeCount: 0 };
  const c = { ...base, id: 'c', status: 'done' as const, completedAt: '2026-11-18T10:00:00Z' };
  const all = [a, b, c];
  const ctx = { today: '2026-11-19' as const, now: NOW };

  it('priorytet z cofnięciem; bez zmiany — bez operacji', () => {
    const { ops, undo } = bulkTaskOps([a, b], all, { kind: 'priority', priority: 4 }, ctx);
    expect(ops).toEqual([{ table: 'tasks', id: 'a', patch: { priority: 4 } }]);
    expect(undo).toEqual([{ table: 'tasks', id: 'a', patch: { priority: 3 } }]);
  });

  it('jutro: godzina zostaje, licznik przesunięć rośnie; cofnięcie przywraca termin i licznik', () => {
    const { ops, undo } = bulkTaskOps([a, b], all, { kind: 'tomorrow' }, ctx);
    expect(ops).toEqual([
      { table: 'tasks', id: 'a', patch: { due_date: '2026-11-20', postpone_count: 3 } },
      { table: 'tasks', id: 'b', patch: { due_date: '2026-11-20' } },
    ]);
    expect(undo[0]).toEqual({ table: 'tasks', id: 'a', patch: { due_date: '2026-11-18', postpone_count: 2 } });
  });

  it('przeniesienie i kosz: podzadanie zaznaczone z rodzicem idzie z nim raz', () => {
    expect(bulkTaskOps([a, b], all, { kind: 'move', listId: 'L9' }, ctx).ops).toEqual([
      { table: 'tasks', id: 'a', patch: { list_id: 'L9', canvas_pos: null } },
      { table: 'tasks', id: 'b', patch: { list_id: 'L9' } },
    ]);
    const del = bulkTaskOps([b, a], all, { kind: 'delete' }, ctx);
    expect(del.ops.map((o) => o.id)).toEqual(['a', 'b']);
    expect(del.undo.every((u) => u.patch.deleted_at === null)).toBe(true);
  });

  it('ukończenie pomija zamknięte', () => {
    const { ops, undo } = bulkTaskOps([a, c], all, { kind: 'complete' }, ctx);
    expect(ops.map((o) => o.id)).toEqual(['a']);
    expect(undo).toEqual([{ table: 'tasks', id: 'a', patch: { status: 'todo', completed_at: null } }]);
  });

  it('tag: dostają go tylko zadania bez niego, nowy tag powstaje raz; cofnięcie zdejmuje dodane', () => {
    const scope = { userId: 'u', tags: [{ id: 'T1', name: 'pilne', sortKey: 'a0' }] };
    const tagged = { ...a, tagIds: ['T1'] };
    const add = bulkTaskOps([tagged, b], all, { kind: 'addTag', name: 'Pilne' }, { ...ctx, tagScope: scope });
    expect(add.ops).toEqual([{ table: 'task_tags', id: taskTagId('b', 'T1'), patch: { task_id: 'b', tag_id: 'T1', deleted_at: null } }]);
    expect(add.undo).toEqual([{ table: 'task_tags', id: taskTagId('b', 'T1'), patch: { deleted_at: NOW } }]);
    const created = bulkTaskOps([a, b], all, { kind: 'addTag', name: 'nowy' }, { ...ctx, tagScope: scope });
    expect(created.ops.filter((o) => o.table === 'tags')).toHaveLength(1);
    expect(created.ops.filter((o) => o.table === 'task_tags').map((o) => o.patch.task_id)).toEqual(['a', 'b']);
    expect(bulkTaskOps([a], all, { kind: 'addTag', name: 'x' }, ctx).ops).toEqual([]);
  });

  it('zdjęcie tagu tylko tam, gdzie jest; cofnięcie przywraca', () => {
    const tagged = { ...a, tagIds: ['T1'] };
    const { ops, undo } = bulkTaskOps([tagged, b], all, { kind: 'removeTag', tagId: 'T1' }, ctx);
    expect(ops).toEqual([{ table: 'task_tags', id: taskTagId('a', 'T1'), patch: { deleted_at: NOW } }]);
    expect(undo).toEqual([{ table: 'task_tags', id: taskTagId('a', 'T1'), patch: { deleted_at: null } }]);
    expect([tagCoverage([tagged, b], 'T1'), tagCoverage([tagged], 'T1'), tagCoverage([b], 'T1')]).toEqual(['some', 'all', 'none']);
  });

  it('odpowiedzialny: zmiana tylko innych, cofnięcie poprzedniego; „prepare” przed zmianą bez cofania', () => {
    const mine = { ...a, assigneeId: 'C1' };
    const prepare = [{ table: 'collaborators' as const, id: 'C2', patch: { name: 'Ja' } }];
    const { ops, undo } = bulkTaskOps([mine, b], [mine, b, c], { kind: 'assignee', collaboratorId: 'C2', prepare }, ctx);
    expect(ops).toEqual([prepare[0], { table: 'tasks', id: 'a', patch: { assignee_id: 'C2' } }, { table: 'tasks', id: 'b', patch: { assignee_id: 'C2' } }]);
    expect(undo).toEqual([{ table: 'tasks', id: 'a', patch: { assignee_id: 'C1' } }, { table: 'tasks', id: 'b', patch: { assignee_id: null } }]);
    expect(bulkTaskOps([b], all, { kind: 'assignee', collaboratorId: null }, ctx).ops).toEqual([]);
  });
});

describe('dropTaskOps', () => {
  // a(k1) → [a1(k1), a2(k2)], b(k2), c(k3) → c1 → c2 → c3 (4 poziomy)
  const t = (id: string, parentId: string | null, sortKey: string) => ({ id, parentId, listId: 'L', sortKey });
  const tasks = [t('a', null, 'k1'), t('a1', 'a', 'k1'), t('a2', 'a', 'k2'), t('b', null, 'k2'), t('c', null, 'k3'), t('c1', 'c', 'k1'), t('c2', 'c1', 'k1'), t('c3', 'c2', 'k1')];

  it('kolejność wśród rodzeństwa', () => {
    const ops = dropTaskOps(tasks, 'c', 'a', 'before')!;
    expect(ops).toHaveLength(1);
    expect((ops[0]!.patch.sort_key as string) < 'k1').toBe(true);
    const mid = dropTaskOps(tasks, 'a', 'b', 'after')!;
    expect(mid[0]!.patch.sort_key as string).toSatisfy((k: string) => k > 'k2' && k < 'k3');
  });

  it('bez zmiany miejsca — nic', () => {
    expect(dropTaskOps(tasks, 'b', 'a', 'after')).toEqual([]);
    expect(dropTaskOps(tasks, 'b', 'c', 'before')).toEqual([]);
  });

  it('zmiana rodzica: zadanie główne obok podzadania', () => {
    const ops = dropTaskOps(tasks, 'b', 'a2', 'after')!;
    expect(ops[0]!.patch).toMatchObject({ parent_id: 'a' });
    expect((ops[0]!.patch.sort_key as string) > 'k2').toBe(true);
  });

  it('cykl i za głęboko — odrzucone', () => {
    expect(dropTaskOps(tasks, 'c', 'c2', 'after')).toBeNull();
    // a (2 poziomy) obok c3 (poziom 4) → 3 + 2 > 4
    expect(dropTaskOps(tasks, 'a', 'c3', 'after')).toBeNull();
    // b (1 poziom) obok c3 → dokładnie 4 poziomy — dozwolone.
    expect(dropTaskOps(tasks, 'b', 'c3', 'after')![0]!.patch).toMatchObject({ parent_id: 'c2' });
  });

  it('do środka: ostatnie podzadanie celu, także bez podzadań', () => {
    expect(dropTaskOps(tasks, 'c', 'b', 'inside')).toBeNull(); // c ma 4 poziomy, pod b byłoby 5
    const into = dropTaskOps(tasks, 'b', 'a', 'inside')!;
    expect(into[0]!.patch).toMatchObject({ parent_id: 'a' });
    expect((into[0]!.patch.sort_key as string) > 'k2').toBe(true);
    expect(dropTaskOps(tasks, 'a', 'b', 'inside')![0]!.patch).toMatchObject({ parent_id: 'b' });
    expect(dropTaskOps(tasks, 'a2', 'a', 'inside')).toEqual([]); // już ostatnie
    expect(dropTaskOps(tasks, 'a', 'a1', 'inside')).toBeNull(); // cykl
    expect(dropTaskOps(tasks, 'b', 'b', 'inside')).toBeNull();
    expect(dropTaskOps(tasks, 'b', 'c3', 'inside')).toBeNull(); // 5 poziomów
    const other = [...tasks, { id: 'x', parentId: null, listId: 'M', sortKey: 'k1' }];
    expect(dropTaskOps(other, 'x', 'b', 'inside')![0]!.patch).toMatchObject({ parent_id: 'b', list_id: 'L' });
  });
});

describe('dropTasksOps (zaznaczenie)', () => {
  // a(k1) → [a1(k1), a2(k2)], b(k2), c(k3), d(k4) → c1 → c2 → c3 (pod c)
  const t = (id: string, parentId: string | null, sortKey: string) => ({ id, parentId, listId: 'L', sortKey });
  const tasks = [t('a', null, 'k1'), t('a1', 'a', 'k1'), t('a2', 'a', 'k2'), t('b', null, 'k2'), t('c', null, 'k3'), t('d', null, 'k4'), t('c1', 'c', 'k1'), t('c2', 'c1', 'k1'), t('c3', 'c2', 'k1')];
  const keyOf = (ops: { id: string; patch: Record<string, unknown> }[], id: string) => ops.find((op) => op.id === id)!.patch.sort_key as string;

  it('do środka: wszystkie jako kolejne ostatnie podzadania, w kolejności zaznaczenia', () => {
    const ops = dropTasksOps(tasks, ['b', 'd'], 'a', 'inside')!;
    expect(ops.map((op) => op.id)).toEqual(['b', 'd']);
    expect(ops.every((op) => op.patch.parent_id === 'a')).toBe(true);
    expect('k2' < keyOf(ops, 'b') && keyOf(ops, 'b') < keyOf(ops, 'd')).toBe(true);
  });

  it('przed celem: blok między sąsiadami; podzadanie zaznaczone z rodzicem jedzie z nim', () => {
    const ops = dropTasksOps(tasks, ['c', 'c1', 'd'], 'a', 'before')!;
    expect(ops.map((op) => op.id)).toEqual(['c', 'd']);
    expect(keyOf(ops, 'c') < keyOf(ops, 'd') && keyOf(ops, 'd') < 'k1').toBe(true);
    expect(draggedRoots(tasks, ['c2', 'c', 'zz', 'c3'])).toEqual(['c']);
  });

  it('zmiana rodzica: podzadanie i zadanie główne obok podzadania innego zadania', () => {
    const ops = dropTasksOps(tasks, ['a1', 'd'], 'c1', 'after')!;
    expect(ops.find((op) => op.id === 'd')!.patch).toMatchObject({ parent_id: 'c' });
    expect(ops.find((op) => op.id === 'a1')!.patch).toMatchObject({ parent_id: 'c' });
  });

  it('bez zmiany, cykl, za głęboko, na jedno z przeciąganych', () => {
    expect(dropTasksOps(tasks, ['b', 'c'], 'a', 'after')).toEqual([]);
    expect(dropTasksOps(tasks, ['b', 'c'], 'c2', 'after')).toBeNull();
    expect(dropTasksOps(tasks, ['b', 'a'], 'c3', 'after')).toBeNull(); // a ma 2 poziomy
    expect(dropTasksOps(tasks, ['b', 'd'], 'd', 'after')).toEqual([]);
    expect(dropTasksOps(tasks, ['b', 'd'], 'd', 'inside')).toBeNull();
  });

  it('inna lista: poddrzewo przechodzi z rodzicem', () => {
    const other = [...tasks, { id: 'x', parentId: null, listId: 'M', sortKey: 'k1' }, { id: 'x1', parentId: 'x', listId: 'M', sortKey: 'k1' }];
    const ops = dropTasksOps(other, ['x', 'b'], 'a', 'inside')!;
    expect(ops.find((op) => op.id === 'x')!.patch).toMatchObject({ parent_id: 'a', list_id: 'L' });
    expect(ops.find((op) => op.id === 'x1')!.patch).toEqual({ list_id: 'L' });
  });

  it('krok w głąb / poziom wyżej dla zaznaczenia', () => {
    const all = ['a', 'a1', 'a2', 'b', 'c', 'c1', 'c2', 'c3', 'd'];
    const into = nudgeTasksOps(tasks, all, ['b', 'd'], 'in')!;
    expect(into.filter((op) => op.patch.parent_id === 'a').map((op) => op.id)).toEqual(['b', 'd']);
    expect(nudgeTasksOps(tasks, all, ['a', 'b'], 'in')).toBeNull();
    const out = nudgeTasksOps(tasks, all, ['a1', 'a2'], 'out')!;
    expect(out.map((op) => op.patch.parent_id)).toEqual([null, null]);
    expect(nudgeTasksOps(tasks, all, ['a1', 'c1'], 'out')).toBeNull();
  });

  it('wyżej / niżej blokiem; na skraju null; cofnięcie = poprzednie pola', () => {
    const all = ['a', 'a1', 'a2', 'b', 'c', 'c1', 'c2', 'c3', 'd'];
    const up = nudgeTasksOps(tasks, all, ['d', 'b'], 'up')!;
    expect(up.map((op) => op.id)).toEqual(['b', 'd']);
    expect(keyOf(up, 'b') < keyOf(up, 'd') && keyOf(up, 'd') < 'k1').toBe(true);
    const down = nudgeTasksOps(tasks, all, ['a', 'b'], 'down')!;
    expect(keyOf(down, 'a') > 'k3' && keyOf(down, 'b') < 'k4').toBe(true);
    expect(nudgeTasksOps(tasks, all, ['a', 'b'], 'up')).toBeNull();
    expect(nudgeTasksOps(tasks, all, ['c', 'd'], 'down')).toBeNull();
    expect(treeMoveUndo(tasks, nudgeTasksOps(tasks, all, ['b', 'd'], 'in')!)).toEqual([
      { table: 'tasks', id: 'b', patch: { parent_id: null, sort_key: 'k2' } },
      { table: 'tasks', id: 'd', patch: { parent_id: null, sort_key: 'k4' } },
    ]);
  });
});

describe('nudgeTaskOps', () => {
  const t = (id: string, parentId: string | null, sortKey: string) => ({ id, parentId, listId: 'L', sortKey, kind: 'task' as const, status: 'todo' as const });
  const tasks = [t('a', null, 'k1'), t('a1', 'a', 'k1'), t('a2', 'a', 'k2'), t('b', null, 'k2'), t('c', null, 'k3'), t('c1', 'c', 'k1'), t('c2', 'c1', 'k1'), t('c3', 'c2', 'k1')];
  const all = ['a', 'a1', 'a2', 'b', 'c', 'c1', 'c2', 'c3'];

  it('wyżej / niżej wśród widocznego rodzeństwa; na skraju null', () => {
    expect((nudgeTaskOps(tasks, all, 'b', 'up')![0]!.patch.sort_key as string) < 'k1').toBe(true);
    expect((nudgeTaskOps(tasks, all, 'b', 'down')![0]!.patch.sort_key as string) > 'k3').toBe(true);
    expect(nudgeTaskOps(tasks, all, 'a', 'up')).toBeNull();
    expect(nudgeTaskOps(tasks, all, 'c', 'down')).toBeNull();
    // „b” ukryte (ukończone) — sąsiadem „c” jest „a”.
    expect((nudgeTaskOps(tasks, all.filter((id) => id !== 'b'), 'c', 'up')![0]!.patch.sort_key as string) < 'k1').toBe(true);
    expect(nudgeTaskOps(tasks, all, 'brak', 'up')).toBeNull();
  });

  it('w głąb: na koniec podzadań poprzedniego; poziom wyżej: za rodzica', () => {
    const into = nudgeTaskOps(tasks, all, 'b', 'in')!;
    expect(into[0]!.patch).toMatchObject({ parent_id: 'a' });
    expect((into[0]!.patch.sort_key as string) > 'k2').toBe(true);
    expect(nudgeTaskOps(tasks, all, 'a', 'in')).toBeNull();
    const out = nudgeTaskOps(tasks, all, 'a1', 'out')!;
    expect(out[0]!.patch).toMatchObject({ parent_id: null });
    expect(out[0]!.patch.sort_key as string).toSatisfy((k: string) => k > 'k1' && k < 'k2');
    expect(nudgeTaskOps(tasks, all, 'b', 'out')).toBeNull();
  });

  it('w głąb zadania bez podzadań; ponad 4 poziomy — null', () => {
    expect(nudgeTaskOps([t('x', null, 'k1'), t('y', null, 'k2')], ['x', 'y'], 'y', 'in')![0]!.patch).toMatchObject({ parent_id: 'x' });
    const deep = [t('x', null, 'k1'), t('y', null, 'k2'), t('y1', 'y', 'k1'), t('y2', 'y1', 'k1'), t('y3', 'y2', 'k1')];
    expect(nudgeTaskOps(deep, deep.map((d) => d.id), 'y', 'in')).toBeNull();
  });
});

describe('widoczność tagów w przestrzeniach', () => {
  const tags = [
    { id: 't-all', workspaceIds: null },
    { id: 't-empty', workspaceIds: [] },
    { id: 't-work', workspaceIds: ['w-work'] },
    { id: 't-both', workspaceIds: ['w-work', 'w-home'] },
  ];

  it('bez przypisania — wszędzie; „Wszystkie przestrzenie” — każdy tag', () => {
    expect(tagsForWorkspace(tags, null).map((t) => t.id)).toEqual(['t-all', 't-empty', 't-work', 't-both']);
    expect(tagsForWorkspace(tags, 'w-home').map((t) => t.id)).toEqual(['t-all', 't-empty', 't-both']);
    expect(tagsForWorkspace(tags, 'w-other').map((t) => t.id)).toEqual(['t-all', 't-empty']);
    expect(tagVisibleIn(tags[2]!, 'w-work')).toBe(true);
  });

  it('ukryty, ale przypięty / zaznaczony zostaje', () => {
    expect(tagsForWorkspace(tags, 'w-other', ['t-work']).map((t) => t.id)).toEqual(['t-all', 't-empty', 't-work']);
  });

  it('wiersz lokalny i patch', () => {
    expect(tagWorkspaceIds('["a","b"]')).toEqual(['a', 'b']);
    expect(tagWorkspaceIds(['a'])).toEqual(['a']);
    expect(tagWorkspaceIds(null)).toBeNull();
    expect(tagWorkspaceIds('[]')).toBeNull();
    expect(tagWorkspaceIds('zły json')).toBeNull();
    expect(tagWorkspacesPatch([])).toEqual({ workspace_ids: null });
    expect(tagWorkspacesPatch(['a', 'a', 'b'])).toEqual({ workspace_ids: ['a', 'b'] });
  });
});

describe('tagi innych członków przestrzeni (scope_tags)', () => {
  const own: SharedTagFields[] = [
    { id: 'own-pilne', name: 'pilne', color: null, sortKey: 'a1', workspaceIds: null },
    { id: 'own-dom', name: 'dom', color: '#16A34A', sortKey: 'a0', workspaceIds: ['w-home'] },
  ];
  const copies = [
    scopeTag({ scope_id: 'w-team', tag_id: 'own-pilne', name: 'pilne', color: null }),
    scopeTag({ scope_id: 'w-team', tag_id: 'anna-klient', name: 'Klient', color: '#DC2626' }),
    scopeTag({ scope_id: 'w-other', tag_id: 'anna-klient', name: 'Klient', color: '#DC2626' }),
    scopeTag({ scope_id: 'w-team', tag_id: 'anna-biuro', name: 'biuro', color: null }),
  ];
  const all = withSharedTags(own, copies);

  it('własne bez zmian, cudze raz na tag z przestrzeniami, na końcu alfabetycznie', () => {
    expect(all.map((t) => t.id)).toEqual(['own-pilne', 'own-dom', 'anna-biuro', 'anna-klient']);
    expect(all.find((t) => t.id === 'anna-klient')).toMatchObject({ shared: true, color: '#DC2626', workspaceIds: ['w-team', 'w-other'] });
    expect(all.find((t) => t.id === 'own-pilne')?.shared).toBeUndefined();
    expect(tagsForWorkspace(all, 'w-home').map((t) => t.id)).toEqual(['own-pilne', 'own-dom']);
  });

  it('przypięcie po nazwie: własny, potem cudzy z tej przestrzeni, inaczej nowy własny', () => {
    const scope = { userId: 'u1', tags: all };
    expect(taskTagOps(scope, 't1', ['Pilne'], 'w-team')).toEqual([{ table: 'task_tags', id: taskTagId('t1', 'own-pilne'), patch: { task_id: 't1', tag_id: 'own-pilne', deleted_at: null } }]);
    expect(taskTagOps(scope, 't1', ['klient'], 'w-team')).toEqual([{ table: 'task_tags', id: taskTagId('t1', 'anna-klient'), patch: { task_id: 't1', tag_id: 'anna-klient', deleted_at: null } }]);
    const elsewhere = taskTagOps(scope, 't1', ['biuro'], 'w-home');
    expect(elsewhere[0]).toMatchObject({ table: 'tags', id: tagId('u1', 'biuro'), patch: { name: 'biuro', workspace_ids: ['w-home'] } });
    // Klucz kolejności nowego tagu tylko z własnych (cudze mają `~nazwa`).
    expect(String((elsewhere[0]!.patch as { sort_key: string }).sort_key) > 'a1').toBe(true);
    expect(String((elsewhere[0]!.patch as { sort_key: string }).sort_key).startsWith('~')).toBe(false);
  });
});

describe('overdueLaterOps', () => {
  const at = { today: '2026-11-19' as const, now: '2026-11-19T13:07' };
  const base = { status: 'todo' as const, kind: 'task' as const, recurrence: null, startDate: null, dueTime: null, durationMin: null, postponeCount: 0 };
  const later = (minutes: number, over: Partial<ViewTask>, when = at) => overdueLaterOps({ ...base, id: 'x', title: 'Raport', dueDate: '2026-11-19', dueTime: '12:00', ...over } as ViewTask, minutes, when);

  it('dzisiejsze po godzinie: godzina = teraz + N, w górę do 5 min, „Cofnij”', () => {
    expect(later(15, {})).toEqual({
      ops: [{ table: 'tasks', id: 'x', patch: { due_time: '13:25' } }],
      undo: [{ table: 'tasks', id: 'x', patch: { due_time: '12:00' } }],
      text: '„Raport” → dziś, 13:25',
    });
    expect(later(30, {})!.ops[0]!.patch).toEqual({ due_time: '13:40' });
    expect(later(60, {}, { ...at, now: '2026-11-19T13:05' })!.ops[0]!.patch).toEqual({ due_time: '14:05' });
  });

  it('z wcześniejszego dnia: termin na dziś z godziną, zakres w całości, licznik odłożeń', () => {
    expect(later(30, { dueDate: '2026-11-17', dueTime: null, startDate: '2026-11-16', postponeCount: 1 })!.ops[0]!.patch).toEqual({
      due_date: '2026-11-19',
      start_date: '2026-11-18',
      postpone_count: 2,
      due_time: '13:40',
    });
  });

  it('po północy — jutro', () => {
    const move = later(60, {}, { today: '2026-11-19', now: '2026-11-19T23:30' })!;
    expect(move.ops[0]!.patch).toMatchObject({ due_date: '2026-11-20', due_time: '00:30' });
    expect(move.text).toBe('„Raport” → jutro, 00:30');
  });

  it('seria — bez przesunięcia', () => {
    expect(later(15, { recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } })).toBeNull();
  });

  it('etykiety', () => {
    expect([15, 30, 60].map(overdueLaterLabel)).toEqual(['+15 min', '+30 min', '+1 h']);
  });
});
