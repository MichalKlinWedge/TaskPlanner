/**
 * „Powiel” nad lokalną bazą (offline): zadanie z podzadaniami → `readTaskCopySource` →
 * `duplicateTaskOps` → kopia pod oryginałem, bez terminów i komentarzy.
 */
import { duplicateTaskOps, taskTagId, uuidv7 } from '@taskplanner/core';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeDb } from '../adapters/node.ts';
import { SyncEngine } from '../engine.ts';
import type { Remote } from '../remote.ts';
import { readTaskCopySource } from '../task-copy.ts';

const USER = '0190a000-0000-7000-8000-0000000000aa';
const offline: Remote = { push: () => Promise.reject(new Error('offline')), pull: () => Promise.reject(new Error('offline')) };
const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((db) => db.close()));

describe('powielenie zadania nad lokalną bazą', () => {
  it('kopiuje zadanie z podzadaniami, czyści terminy, godzinę i komentarze', async () => {
    const db = openNodeDb();
    open.push(db);
    const engine = await SyncEngine.open({ db, remote: offline, userId: USER, autoSync: false });
    const query = engine.db.all.bind(engine.db);

    const [ws, list, a, b, b1, b2, b3, c, tag, person] = Array.from({ length: 10 }, () => uuidv7());
    const task = (id: string, patch: Record<string, unknown>) => ({ table: 'tasks' as const, id, patch: { list_id: list, kind: 'task', status: 'todo', priority: 4, postpone_count: 0, parent_id: null, ...patch } });
    await engine.mutateMany([
      { table: 'workspaces', id: ws!, patch: { name: 'Praca', sort_key: 'a' } },
      { table: 'lists', id: list!, patch: { scope_id: ws, kind: 'project', name: 'Wdrożenie', sort_key: 'b', view_prefs: {} } },
      task(a!, { title: 'Analiza', sort_key: 'a' }),
      task(b!, {
        title: 'Budowa', description_md: 'Opis **ważny**', priority: 1, sort_key: 'b', status: 'done', completed_at: '2026-11-30T10:00:00.000Z',
        start_date: '2026-12-01', due_date: '2026-12-03', due_time: '14:30', time_zone: 'Europe/Warsaw', duration_min: 90,
        recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY', anchor: '2026-12-03' }, postpone_count: 3, canvas_pos: { col: 1, row: 2 },
        assignee_id: person, derived_from: [a],
      }),
      task(b1!, { parent_id: b, title: 'Moduł', due_date: '2026-12-02', duration_min: 30, sort_key: 'a', status: 'done' }),
      task(b2!, { parent_id: b, title: 'Anulowane', sort_key: 'b', status: 'cancelled' }),
      task(b3!, { parent_id: b, title: 'W koszu', sort_key: 'c', deleted_at: '2026-11-30T10:00:00.000Z' }),
      task(c!, { title: 'Odbiór', sort_key: 'c' }),
      { table: 'tags', id: tag!, patch: { scope_id: USER, name: 'klient', sort_key: 'a' } },
      { table: 'task_tags', id: taskTagId(b!, tag!), patch: { task_id: b, tag_id: tag, sort_key: 'k' } },
      { table: 'collaborators', id: person!, patch: { scope_id: USER, name: 'Jan Kowalski', acronym: 'JK' } },
      { table: 'task_participants', id: uuidv7(), patch: { task_id: b1, collaborator_id: person } },
      { table: 'task_comments', id: uuidv7(), patch: { task_id: b, body: 'Komentarz', posted_at: '2026-11-30T10:00:00.000Z' } },
      { table: 'reminders', id: uuidv7(), patch: { task_id: b, kind: 'relative', offset_min: 60 } },
      { table: 'reminders', id: uuidv7(), patch: { task_id: b, kind: 'absolute', at_date: '2026-12-02', at_time: '09:00' } },
      { table: 'attachments', id: uuidv7(), patch: { task_id: b, kind: 'link', url: 'https://example.com/a', name: 'example.com' } },
      { table: 'attachments', id: uuidv7(), patch: { task_id: b, kind: 'file', storage_path: `${USER}/${b}/plik.pdf`, name: 'plik.pdf', mime: 'application/pdf', size_bytes: 10 } },
    ]);

    const source = await readTaskCopySource(query, b!, USER);
    expect(source.nextSortKey).toBe('c');
    const copy = duplicateTaskOps(source, b!, { now: '2026-12-01T12:00:00.000Z' })!;
    expect(copy.subtasks).toBe(1);
    await engine.mutateMany(copy.ops);

    const [root] = await query('select * from tasks where id = ?', [copy.taskId]);
    expect(root).toMatchObject({
      list_id: list, parent_id: null, title: 'Budowa', description_md: 'Opis **ważny**', priority: 1, status: 'todo', completed_at: null,
      start_date: null, due_date: null, due_time: null, time_zone: null, duration_min: 90, recurrence: null, postpone_count: 0, canvas_pos: null, assignee_id: person,
    });
    expect(JSON.parse(String(root!.derived_from))).toEqual([a]);
    expect(String(root!.sort_key) > 'b' && String(root!.sort_key) < 'c').toBe(true);

    const kids = await query<{ id: string; title: string; status: string; due_date: string | null; duration_min: number }>('select id, title, status, due_date, duration_min from tasks where parent_id = ?', [copy.taskId]);
    expect(kids).toEqual([{ id: expect.any(String), title: 'Moduł', status: 'todo', due_date: null, duration_min: 30 }]);

    expect(await query('select tag_id, sort_key from task_tags where task_id = ?', [copy.taskId])).toEqual([{ tag_id: tag, sort_key: 'k' }]);
    expect(await query('select collaborator_id from task_participants where task_id = ?', [kids[0]!.id])).toEqual([{ collaborator_id: person }]);
    expect(await query('select count(*) as n from task_comments where task_id = ?', [copy.taskId])).toEqual([{ n: 0 }]);
    expect(await query('select kind, offset_min from reminders where task_id = ?', [copy.taskId])).toEqual([{ kind: 'relative', offset_min: 60 }]);
    expect(await query('select kind, url from attachments where task_id = ?', [copy.taskId])).toEqual([{ kind: 'link', url: 'https://example.com/a' }]);

    // Cofnięcie = kopia z podzadaniami w koszu.
    await engine.mutateMany(copy.undo);
    expect(await query('select count(*) as n from tasks where deleted_at is null and (id = ? or parent_id = ?)', [copy.taskId, copy.taskId])).toEqual([{ n: 0 }]);
  });

  it('podzadanie: kopia u tego samego rodzica, na końcu rodzeństwa', async () => {
    const db = openNodeDb();
    open.push(db);
    const engine = await SyncEngine.open({ db, remote: offline, userId: USER, autoSync: false });
    const query = engine.db.all.bind(engine.db);
    const [ws, list, p, s] = Array.from({ length: 4 }, () => uuidv7());
    await engine.mutateMany([
      { table: 'workspaces', id: ws!, patch: { name: 'Praca', sort_key: 'a' } },
      { table: 'lists', id: list!, patch: { scope_id: ws, kind: 'list', name: 'Zakupy', sort_key: 'b', view_prefs: {} } },
      { table: 'tasks', id: p!, patch: { list_id: list, parent_id: null, kind: 'task', title: 'Rodzic', status: 'todo', priority: 4, sort_key: 'a', postpone_count: 0 } },
      { table: 'tasks', id: s!, patch: { list_id: list, parent_id: p, kind: 'task', title: 'Mleko', status: 'todo', priority: 4, sort_key: 'a', postpone_count: 0 } },
    ]);
    const source = await readTaskCopySource(query, s!, USER);
    expect(source.nextSortKey).toBeNull();
    const copy = duplicateTaskOps(source, s!)!;
    expect(copy.ops[0]!.patch).toMatchObject({ parent_id: p, title: 'Mleko' });
    expect(String(copy.ops[0]!.patch.sort_key) > 'a').toBe(true);
  });
});
