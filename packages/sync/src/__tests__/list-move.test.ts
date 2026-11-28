/**
 * Przeniesienie listy do innej przestrzeni nad lokalną bazą (offline): zadania i ich wiersze dostają
 * nowy zakres od razu, w outboxie jest tylko zmiana listy; `readListMoveImpact` liczy skutki.
 */
import { moveListOps, uuidv7 } from '@taskplanner/core';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeDb } from '../adapters/node.ts';
import { SyncEngine } from '../engine.ts';
import { readListMoveImpact } from '../list-move.ts';
import type { Remote } from '../remote.ts';

const USER = '0190a000-0000-7000-8000-0000000000ab';
const offline: Remote = { push: () => Promise.reject(new Error('offline')), pull: () => Promise.reject(new Error('offline')) };
const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((db) => db.close()));

describe('przeniesienie listy nad lokalną bazą', () => {
  it('zadania, ich wiersze i zależności idą za listą; outbox ma tylko listę', async () => {
    const db = openNodeDb();
    open.push(db);
    const engine = await SyncEngine.open({ db, remote: offline, userId: USER, autoSync: false });
    const query = engine.db.all.bind(engine.db);

    const [w1, w2, list, other] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const [a, a1, d, tag] = [uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    const task = (id: string, listId: string, patch: Record<string, unknown>) => ({
      table: 'tasks' as const,
      id,
      patch: { list_id: listId, kind: 'task', status: 'todo', priority: 4, postpone_count: 0, sort_key: 'a', ...patch },
    });
    await engine.mutateMany([
      { table: 'workspaces', id: w1, patch: { name: 'Dom', sort_key: 'a' } },
      { table: 'workspaces', id: w2, patch: { name: 'Praca', sort_key: 'b' } },
      { table: 'lists', id: list, patch: { scope_id: w1, kind: 'project', name: 'Remont', sort_key: 'b' } },
      { table: 'lists', id: other, patch: { scope_id: w1, kind: 'list', name: 'Zakupy', sort_key: 'c' } },
      task(a, list, { title: 'A' }),
      task(a1, list, { parent_id: a, title: 'A1' }),
      task(d, other, { title: 'D' }),
      { table: 'tags', id: tag, patch: { scope_id: USER, name: 'pilne', sort_key: 'a' } },
      { table: 'task_tags', id: uuidv7(), patch: { task_id: a1, tag_id: tag } },
      { table: 'task_comments', id: uuidv7(), patch: { task_id: a, body: 'uwaga', posted_at: '2026-11-28T10:00:00Z' } },
      { table: 'task_dependencies', id: uuidv7(), patch: { predecessor_id: a, successor_id: a1, kind: 'finish_to_start', lag_days: 0 } },
      { table: 'task_dependencies', id: uuidv7(), patch: { predecessor_id: a, successor_id: d, kind: 'finish_to_start', lag_days: 0 } },
    ]);

    expect(await readListMoveImpact(query, list)).toEqual({ tasks: 2, dependencies: 1, shared: false });

    const outboxBefore = (await query<{ n: number }>('select count(*) as n from _outbox'))[0]!.n;
    const { ops } = moveListOps({ id: list, name: 'Remont', kind: 'project', workspaceId: w1, sortKey: 'b', guestAccess: null }, w2, []);
    await engine.mutateMany(ops);

    const scopes = async (sql: string) => (await query<{ scope_id: string }>(sql)).map((r) => r.scope_id);
    expect(await scopes(`select scope_id from tasks where id in ('${a}', '${a1}')`)).toEqual([w2, w2]);
    expect(await scopes(`select scope_id from tasks where id = '${d}'`)).toEqual([w1]);
    expect(await scopes('select scope_id from task_tags')).toEqual([w2]);
    expect(await scopes('select scope_id from task_comments')).toEqual([w2]);
    expect(await scopes(`select scope_id from task_dependencies where predecessor_id = '${a}' order by successor_id = '${d}'`)).toEqual([w2, w2]);
    expect(await scopes('select scope_id from tags')).toEqual([USER]);
    const outbox = await query<{ tbl: string; data: string }>('select tbl, data from _outbox order by seq');
    expect(outbox.length).toBe(Number(outboxBefore) + 1);
    expect(outbox.at(-1)).toMatchObject({ tbl: 'lists' });
    expect(JSON.parse(outbox.at(-1)!.data)).toMatchObject({ scope_id: w2 });
  });
});
