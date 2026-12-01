import { describe, expect, it } from 'vitest';

import { duplicateTaskOps, duplicateToast, type TaskCopySource } from '../task-duplicate.ts';

const row = (id: string, patch: Partial<TaskCopySource['tasks'][number]> = {}): TaskCopySource['tasks'][number] => ({
  id, list_id: 'L', parent_id: null, kind: 'task', title: id, description_md: null, status: 'todo', priority: 4, duration_min: null, sort_key: 'a', ...patch,
});
const source = (tasks: TaskCopySource['tasks'], patch: Partial<TaskCopySource> = {}): TaskCopySource => ({ tasks, nextSortKey: null, tags: [], participants: [], reminders: [], links: [], ...patch });

describe('duplicateTaskOps', () => {
  it('nawyku i nieznanego zadania nie powiela', () => {
    expect(duplicateTaskOps(source([row('h', { kind: 'habit' })]), 'h')).toBeNull();
    expect(duplicateTaskOps(source([]), 'x')).toBeNull();
  });

  it('kopia między oryginałem a następnym rodzeństwem, bez terminów, z czasem', () => {
    let n = 0;
    const copy = duplicateTaskOps(source([row('a', { sort_key: 'b', duration_min: 45, status: 'in_progress' })], { nextSortKey: 'c' }), 'a', { newId: () => `n${++n}` })!;
    expect(copy.taskId).toBe('n1');
    const patch = copy.ops[0]!.patch;
    expect(patch).toMatchObject({ status: 'todo', due_date: null, due_time: null, start_date: null, duration_min: 45, recurrence: null });
    expect(String(patch.sort_key) > 'b' && String(patch.sort_key) < 'c').toBe(true);
  });

  it('podzadania w kolejności drzewa; anulowane i nawyki pominięte', () => {
    let n = 0;
    const copy = duplicateTaskOps(
      source([row('r'), row('c2', { parent_id: 'r', sort_key: 'b' }), row('c1', { parent_id: 'r', sort_key: 'a' }), row('x', { parent_id: 'r', status: 'cancelled' }), row('g', { parent_id: 'c1' })]),
      'r',
      { newId: () => `n${++n}` },
    )!;
    expect(copy.ops.map((op) => [op.id, op.patch.title, op.patch.parent_id])).toEqual([
      ['n1', 'r', null],
      ['n2', 'c1', 'n1'],
      ['n3', 'g', 'n2'],
      ['n4', 'c2', 'n1'],
    ]);
    expect(copy.subtasks).toBe(3);
    expect(copy.undo.map((op) => op.id)).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('przypomnienia tylko względne', () => {
    const copy = duplicateTaskOps(source([row('a')], { reminders: [{ task_id: 'a', kind: 'relative', offset_min: 15 }, { task_id: 'a', kind: 'absolute', offset_min: null }] }), 'a')!;
    expect(copy.ops.filter((op) => op.table === 'reminders').map((op) => op.patch.offset_min)).toEqual([15]);
  });

  it('tekst dymka', () => {
    expect(duplicateToast('Raport', 0)).toBe('Powielono „Raport”');
    expect(duplicateToast('Raport', 2)).toBe('Powielono „Raport” z podzadaniami (2)');
  });
});
