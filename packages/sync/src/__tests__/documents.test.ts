/**
 * Dokumenty projektu (M23, D1) nad lokalną bazą: zakres i `list_id` liczone lokalnie jak w triggerach
 * bazy, dokumenty idą za projektem przeniesionym do innej przestrzeni, znikają z ukrytym projektem,
 * a gość nie zapisuje dokumentu w projekcie tylko do podglądu.
 */
import { createDocumentOps, createFolderOps, documentPatchOps, documentFromRow, findNode, folderTree, linkDocumentOps, linkVersionOp, moveListOps, projectFolderId, uuidv7, waiveOps } from '@taskplanner/core';
import { afterEach, describe, expect, it } from 'vitest';

import { openNodeDb } from '../adapters/node.ts';
import { readDocGate } from '../doc-gate.ts';
import { ReadOnlyScopeError, SyncEngine } from '../engine.ts';
import type { PullResult, Remote } from '../remote.ts';

const USER = '0190a000-0000-7000-8000-0000000000ac';
const open: { close(): void }[] = [];
afterEach(() => open.splice(0).forEach((db) => db.close()));

async function setup(pull: () => PullResult) {
  const remote: Remote = {
    push: async (ops) => ({ applied: ops.length, rejected: [], clamped: [], rows: [], serverHlc: '000000000000001:00000:srv' }),
    pull: async () => pull(),
  };
  const db = openNodeDb();
  open.push(db);
  const engine = await SyncEngine.open({ db, remote, userId: USER, autoSync: false });
  const query = engine.db.all.bind(engine.db);
  const [w1, w2, list] = [uuidv7(), uuidv7(), uuidv7()];
  await engine.mutateMany([
    { table: 'workspaces', id: w1, patch: { name: 'Dom', sort_key: 'a' } },
    { table: 'workspaces', id: w2, patch: { name: 'Praca', sort_key: 'b' } },
    { table: 'lists', id: list, patch: { scope_id: w1, kind: 'project', name: 'Remont', sort_key: 'b' } },
  ]);
  const tree = folderTree(w1, [], [{ id: list, workspaceId: w1, name: 'Remont', kind: 'project', sortKey: 'b' }]);
  const sub = createFolderOps({ workspaceId: w1, parent: findNode(tree, projectFolderId(list)), name: 'Umowy' });
  const plain = createFolderOps({ workspaceId: w1, parent: null, name: 'Wzory' });
  await engine.mutateMany([...sub.ops, ...plain.ops]);
  const node = { ...findNode(tree, projectFolderId(list))!, id: sub.id, root: false, folder: null };
  const doc = createDocumentOps({ folder: node, kind: 'link', title: 'Umowa' });
  const version = linkVersionOp(doc.id, 'https://example.com/umowa');
  await engine.mutateMany([...doc.ops, version]);
  return { engine, query, w1, w2, list, sub: sub.id, plain: plain.id, doc: doc.id, version: version.id };
}

const row = async (query: SyncEngine['db']['all'], table: string, id: string) =>
  (await query<{ scope_id: string; list_id: string | null }>(`select scope_id, list_id from ${table} where id = ?`, [id]))[0];

describe('dokumenty nad lokalną bazą', () => {
  it('zakres i list_id z folderu głównego, podfolderu, dokumentu i wersji; folder przestrzeni bez listy', async () => {
    const { query, w1, list, sub, plain, doc, version } = await setup(() => ({ scopes: {}, tables: {}, serverHlc: '000000000000001:00000:srv' }));
    expect(await row(query, 'doc_folders', projectFolderId(list))).toEqual({ scope_id: w1, list_id: list });
    expect(await row(query, 'doc_folders', sub)).toEqual({ scope_id: w1, list_id: list });
    expect(await row(query, 'doc_folders', plain)).toEqual({ scope_id: w1, list_id: null });
    expect(await row(query, 'documents', doc)).toEqual({ scope_id: w1, list_id: list });
    expect(await row(query, 'document_versions', version)).toEqual({ scope_id: w1, list_id: list });
    // `list_id` nie trafia do outboxu (wylicza serwer).
    const data = (await query<{ data: string }>("select data from _outbox where tbl = 'documents'")).map((r) => JSON.parse(r.data) as Record<string, unknown>);
    expect(data.some((d) => 'list_id' in d)).toBe(false);
  });

  it('projekt przeniesiony do innej przestrzeni zabiera foldery, dokumenty i wersje', async () => {
    const { engine, query, w1, w2, list, sub, plain, doc, version } = await setup(() => ({ scopes: {}, tables: {}, serverHlc: '000000000000001:00000:srv' }));
    const { ops } = moveListOps({ id: list, name: 'Remont', kind: 'project', workspaceId: w1, sortKey: 'b', guestAccess: null }, w2, []);
    await engine.mutateMany(ops);
    for (const [table, id] of [['doc_folders', projectFolderId(list)], ['doc_folders', sub], ['documents', doc], ['document_versions', version]] as const) {
      expect((await row(query, table, id))!.scope_id).toBe(w2);
    }
    expect((await row(query, 'doc_folders', plain))!.scope_id).toBe(w1);
  });

  it('ukryty projekt: jego dokumenty znikają z urządzenia, folder przestrzeni zostaje', async () => {
    let hidden: string[] = [];
    let ws = '';
    const { engine, query, w1, list, plain, doc, version } = await setup(() => ({
      scopes: ws ? { [ws]: { kind: 'workspace', version: 10, role: 'editor', hidden } } : {},
      tables: {},
      serverHlc: '000000000000001:00000:srv',
    }));
    ws = w1;
    hidden = [list];
    await engine.sync();
    expect(await row(query, 'documents', doc)).toBeUndefined();
    expect(await row(query, 'document_versions', version)).toBeUndefined();
    expect(await row(query, 'doc_folders', projectFolderId(list))).toBeUndefined();
    expect(await row(query, 'doc_folders', plain)).toBeDefined();
  });

  it('gość: dokument w projekcie tylko do podglądu odrzucony lokalnie, w folderze przestrzeni — przyjęty', async () => {
    let ws = '';
    const { engine, w1, list, plain } = await setup(() => ({
      scopes: ws ? { [ws]: { kind: 'workspace', version: 10, role: 'editor', hidden: [] } } : {},
      tables: {},
      serverHlc: '000000000000001:00000:srv',
    }));
    await engine.mutate('lists', list, { guest_access: 'view' });
    ws = w1;
    await engine.sync();
    const tree = folderTree(w1, [], [{ id: list, workspaceId: w1, name: 'Remont', kind: 'project', sortKey: 'b' }]);
    const inProject = createDocumentOps({ folder: { ...findNode(tree, projectFolderId(list))!, folder: null, root: false }, kind: 'note', title: 'Notatka' });
    await expect(engine.mutateMany(inProject.ops)).rejects.toBeInstanceOf(ReadOnlyScopeError);
    const inWorkspace = createDocumentOps({ folder: { id: plain, folder: null, name: 'Wzory', listId: null, root: false, archived: false, depth: 1, parentId: null, children: [], count: 0, total: 0 }, kind: 'note', title: 'Notatka' });
    await expect(engine.mutateMany(inWorkspace.ops)).resolves.toHaveLength(1);
  });

  it('blokada ukończenia (D4): brak dokumentu, wymagany status i pominięcie prosto z bazy', async () => {
    const { engine, query, list, doc } = await setup(() => ({ scopes: {}, tables: {}, serverHlc: '000000000000001:00000:srv' }));
    const [task, other] = [uuidv7(), uuidv7()];
    await engine.mutateMany([
      { table: 'tasks', id: task, patch: { list_id: list, title: 'Odbiór', kind: 'task', status: 'todo', priority: 4, sort_key: 'a' } },
      { table: 'tasks', id: other, patch: { list_id: list, title: 'Inne', kind: 'task', status: 'todo', priority: 4, sort_key: 'b' } },
    ]);
    const link = linkDocumentOps({ task: { id: task, kind: 'task', recurrence: null }, documentId: doc, role: 'requires' });
    const reference = linkDocumentOps({ task: { id: other, kind: 'task', recurrence: null }, documentId: doc, role: 'reference' });
    await engine.mutateMany([...link.ops, ...reference.ops]);
    const gate = (ids: string[]) => readDocGate(query, ids);
    const missing = await gate([task, other]);
    expect([...missing.keys()]).toEqual([task]);
    expect(missing.get(task)!.map((i) => i.doc.title)).toEqual(['Umowa']);

    const current = async () => documentFromRow((await query('select * from documents where id = ?', [doc]))[0]!);
    await engine.mutateMany(documentPatchOps(await current(), { status: 'review' }).ops);
    expect((await gate([task])).size).toBe(1);
    await engine.mutateMany(documentPatchOps(await current(), { status: 'ready' }).ops);
    expect((await gate([task])).size).toBe(0);

    await engine.mutateMany(documentPatchOps(await current(), { status: 'draft' }).ops);
    await engine.mutateMany(waiveOps(missing.get(task)!).ops);
    expect((await gate([task])).size).toBe(0);
  });
});
