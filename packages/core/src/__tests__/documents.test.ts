import { describe, expect, it } from 'vitest';

import {
  attachmentToDocumentOps,
  createDocumentOps,
  createFolderOps,
  currentVersion,
  deleteFolderOps,
  documentFilePath,
  documentVersions,
  duplicateVersion,
  ensureRootOps,
  findNode,
  flattenFolders,
  folderPath,
  folderTree,
  moveDocumentsOps,
  moveFolderOps,
  moveFolderProblem,
  projectFolderId,
  renameFolderOps,
  searchDocs,
  sha256Hex,
  smartFolderDocs,
  titleFromFileName,
  versionLocked,
  type DocFolder,
  type DocItem,
  type DocList,
  type DocVersion,
} from '../documents.ts';

const W = 'w0000000-0000-4000-8000-000000000001';
const lists: DocList[] = [
  { id: 'inbox', workspaceId: W, name: 'Inbox', kind: 'inbox', sortKey: 'a' },
  { id: 'p2', workspaceId: W, name: 'Remont', kind: 'project', sortKey: 'c' },
  { id: 'p1', workspaceId: W, name: 'Budowa', kind: 'project', sortKey: 'b' },
  { id: 'old', workspaceId: W, name: 'Stary', kind: 'project', sortKey: 'd', archivedAt: '2026-11-01T00:00:00Z' },
  { id: 'other', workspaceId: 'w2', name: 'Obcy', kind: 'project', sortKey: 'a' },
];
const folder = (id: string, patch: Partial<DocFolder>): DocFolder => ({
  id,
  workspaceId: W,
  parentId: null,
  rootListId: null,
  listId: null,
  name: id,
  sortKey: 'n',
  deletedAt: null,
  ...patch,
});
const doc = (id: string, folderId: string, patch: Partial<DocItem> = {}): DocItem => ({
  id,
  workspaceId: W,
  folderId,
  listId: null,
  kind: 'file',
  title: id,
  number: null,
  status: 'draft',
  dueDate: null,
  validUntil: null,
  descriptionMd: null,
  relations: [],
  email: null,
  excerpt: null,
  currentVersionId: null,
  sortKey: 'n',
  createdAt: null,
  updatedAt: null,
  createdBy: null,
  deletedAt: null,
  ...patch,
});
const version = (id: string, documentId: string, uploadedAt: string, patch: Partial<DocVersion> = {}): DocVersion => ({
  id,
  documentId,
  storagePath: `u/docs/${documentId}/${id}-plik.pdf`,
  url: null,
  preview: null,
  name: 'plik.pdf',
  mime: 'application/pdf',
  sizeBytes: 10,
  sha256: null,
  note: null,
  uploadedAt,
  createdBy: null,
  deletedAt: null,
  ...patch,
});

const root1 = folder(projectFolderId('p1'), { rootListId: 'p1', listId: 'p1', name: null });
const umowy = folder('umowy', { parentId: root1.id, listId: 'p1', name: 'Umowy' });
const aneksy = folder('aneksy', { parentId: 'umowy', listId: 'p1', name: 'Aneksy' });
const wzory = folder('wzory', { name: 'Wzory' });
const archiwum = folder('archiwum', { name: 'Archiwum' });
const folders = [aneksy, wzory, umowy, root1, archiwum, folder('gone', { name: 'Usunięty', deletedAt: '2026-11-30T00:00:00Z' })];
const docs = [doc('umowa', 'umowy', { listId: 'p1' }), doc('aneks', 'aneksy', { listId: 'p1' }), doc('wzor', 'wzory'), doc('kosz', 'wzory', { deletedAt: '2026-11-30T00:00:00Z' })];

describe('folderTree', () => {
  const tree = folderTree(W, folders, lists, docs);

  it('foldery projektów w kolejności list (bez Inbox), potem foldery przestrzeni po nazwie, zarchiwizowane na końcu', () => {
    expect(tree.map((n) => [n.name, n.root, !!n.folder])).toEqual([
      ['Budowa', true, true],
      ['Remont', true, false],
      ['Archiwum', false, true],
      ['Wzory', false, true],
      ['Stary', true, false],
    ]);
    expect(tree.at(-1)!.archived).toBe(true);
  });

  it('projekt bez folderu ma węzeł o stałym id, a liczniki obejmują podfoldery', () => {
    expect(tree[1]!.id).toBe(projectFolderId('p2'));
    expect(tree[0]!.total).toBe(2);
    expect(findNode(tree, 'umowy')!.count).toBe(1);
    expect(findNode(tree, 'wzory')!.count).toBe(1);
    expect(flattenFolders(tree).map((n) => `${n.depth}:${n.name}`)).toEqual(['1:Budowa', '2:Umowy', '3:Aneksy', '1:Remont', '1:Archiwum', '1:Wzory', '1:Stary']);
  });

  it('ścieżka folderu i projekt podfolderu', () => {
    expect(folderPath(tree, 'aneksy').map((n) => n.name)).toEqual(['Budowa', 'Umowy', 'Aneksy']);
    expect(findNode(tree, 'aneksy')!.listId).toBe('p1');
  });

  it('folder z cyklem w danych nie zapętla drzewa', () => {
    const a = folder('a', { parentId: 'b' });
    const b = folder('b', { parentId: 'a' });
    expect(folderTree(W, [a, b], [], [])).toEqual([]);
  });
});

describe('operacje folderów', () => {
  const tree = folderTree(W, folders, lists, docs);

  it('podfolder w projekcie bez folderu najpierw zakłada folder główny', () => {
    const remont = tree[1]!;
    const { ops } = createFolderOps({ workspaceId: W, parent: remont, name: '  Faktury ', id: 'f1' });
    expect(ops).toEqual([
      { table: 'doc_folders', id: projectFolderId('p2'), patch: { root_list_id: 'p2', sort_key: 'n' } },
      { table: 'doc_folders', id: 'f1', patch: { parent_id: projectFolderId('p2'), name: 'Faktury', sort_key: 'n' } },
    ]);
    expect(ensureRootOps(tree[0]!)).toEqual([]);
  });

  it('folder przestrzeni dostaje zakres przestrzeni', () => {
    expect(createFolderOps({ workspaceId: W, parent: null, name: 'Wzory', id: 'f2' }).ops).toEqual([
      { table: 'doc_folders', id: 'f2', patch: { scope_id: W, parent_id: null, name: 'Wzory', sort_key: 'n' } },
    ]);
  });

  it('folder projektu nie zmienia nazwy ani miejsca', () => {
    expect(() => renameFolderOps(root1, 'X')).toThrow(/nazwę projektu/);
    expect(moveFolderProblem(tree, root1.id, findNode(tree, 'wzory'))).toMatch(/projektu/);
  });

  it('przeniesienie: nie do siebie ani do potomka, a do przestrzeni z zakresem', () => {
    expect(moveFolderProblem(tree, 'umowy', findNode(tree, 'aneksy'))).toMatch(/samego siebie/);
    expect(moveFolderProblem(tree, 'umowy', findNode(tree, root1.id))).toMatch(/już tu jest/);
    expect(moveFolderProblem(tree, 'umowy', null)).toBeNull();
    expect(moveFolderOps(umowy, null)).toEqual({
      ops: [{ table: 'doc_folders', id: 'umowy', patch: { parent_id: null, scope_id: W } }],
      undo: [{ table: 'doc_folders', id: 'umowy', patch: { parent_id: root1.id } }],
    });
  });

  it('za głęboko: 8 poziomów razem z przenoszonym poddrzewem', () => {
    const chain: DocFolder[] = [];
    for (let i = 1; i <= 7; i++) chain.push(folder(`c${i}`, { parentId: i === 1 ? null : `c${i - 1}`, name: `C${i}` }));
    const deep = folderTree(W, [...chain, umowy, aneksy, root1], lists, []);
    expect(moveFolderProblem(deep, 'umowy', findNode(deep, 'c6'))).toBeNull();
    expect(moveFolderProblem(deep, 'umowy', findNode(deep, 'c7'))).toMatch(/8 poziomów/);
    expect(() => createFolderOps({ workspaceId: W, parent: findNode(folderTree(W, [...chain, folder('c8', { parentId: 'c7' })], [], []), 'c8'), name: 'X' })).toThrow(/8 poziomów/);
  });

  it('folder do kosza z podfolderami i dokumentami, z cofnięciem', () => {
    const now = new Date('2026-12-01T10:00:00Z');
    const { ops, undo } = deleteFolderOps(folders, docs, 'umowy', now);
    expect(ops.map((o) => `${o.table}:${o.id}`)).toEqual(['documents:umowa', 'documents:aneks', 'doc_folders:umowy', 'doc_folders:aneksy']);
    expect(new Set(ops.map((o) => o.patch.deleted_at))).toEqual(new Set(['2026-12-01T10:00:00.000Z']));
    expect(undo.every((o) => o.patch.deleted_at === null)).toBe(true);
    expect(() => deleteFolderOps(folders, docs, root1.id)).toThrow(/razem z projektem/);
  });
});

describe('dokumenty i wersje', () => {
  const tree = folderTree(W, folders, lists, docs);

  it('nowy dokument w projekcie bez folderu', () => {
    const { ops, id } = createDocumentOps({ folder: tree[1]!, kind: 'file', title: ' Umowa ', id: 'd1' });
    expect(id).toBe('d1');
    expect(ops[0]!.table).toBe('doc_folders');
    expect(ops[1]).toMatchObject({ table: 'documents', id: 'd1', patch: { folder_id: projectFolderId('p2'), title: 'Umowa', status: 'draft', kind: 'file' } });
  });

  it('przeniesienie pomija dokumenty już w folderze', () => {
    const { ops, undo } = moveDocumentsOps([docs[0]!, docs[2]!], findNode(tree, 'wzory')!);
    expect(ops).toEqual([{ table: 'documents', id: 'umowa', patch: { folder_id: 'wzory' } }]);
    expect(undo).toEqual([{ table: 'documents', id: 'umowa', patch: { folder_id: 'umowy' } }]);
  });

  it('wersje po kolejności wysłania, bieżąca = wskazana albo najnowsza, duplikat po sha256', () => {
    const versions = [
      version('v2', 'umowa', '2026-11-02T10:00:00Z', { sha256: 'b'.repeat(64) }),
      version('v1', 'umowa', '2026-11-01T10:00:00Z', { sha256: 'a'.repeat(64) }),
      version('vx', 'umowa', '2026-11-03T10:00:00Z', { deletedAt: '2026-11-04T00:00:00Z' }),
      version('o1', 'aneks', '2026-11-05T10:00:00Z'),
    ];
    expect(documentVersions(versions, 'umowa').map((v) => v.id)).toEqual(['v1', 'v2']);
    expect(currentVersion(docs[0]!, versions)!.id).toBe('v2');
    expect(currentVersion({ ...docs[0]!, currentVersionId: 'v1' }, versions)!.id).toBe('v1');
    expect(duplicateVersion(versions, 'umowa', 'a'.repeat(64))).toMatchObject({ number: 1 });
    expect(duplicateVersion(versions, 'umowa', 'c'.repeat(64))).toBeNull();
    expect(versionLocked({ status: 'ready' })).toBe(true);
  });

  it('ścieżka pliku i tytuł z nazwy pliku', () => {
    expect(documentFilePath('u1', 'd1', 'v1', 'Umowa końcowa.PDF')).toBe('u1/docs/d1/v1-Umowa-koncowa.pdf');
    expect(titleFromFileName('protokol_odbioru.pdf')).toBe('protokol odbioru');
    expect(titleFromFileName('.env')).toBe('.env');
  });

  it('sha256Hex', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('foldery inteligentne i wyszukiwanie', () => {
  const list = [
    doc('a', 'x', { title: 'Polisa OC', validUntil: '2026-12-20', status: 'ready' }),
    doc('b', 'x', { title: 'Zgoda', status: 'required', listId: 'p1' }),
    doc('c', 'x', { title: 'Projekt', status: 'review', listId: 'p1', number: 'UM/2026/03' }),
    doc('d', 'x', { title: 'Pozwolenie', validUntil: '2027-06-01' }),
    doc('e', 'x', { title: 'Stara polisa', validUntil: '2026-01-01', status: 'obsolete' }),
  ];

  it('brakujące, w przygotowaniu, do akceptacji, wygasające w 30 dni, poza projektami', () => {
    const today = '2026-12-01';
    expect(smartFolderDocs('missing', list, today).map((d) => d.id)).toEqual(['b']);
    expect(smartFolderDocs('draft', list, today).map((d) => d.id)).toEqual(['d']);
    expect(smartFolderDocs('review', list, today).map((d) => d.id)).toEqual(['c']);
    expect(smartFolderDocs('expiring', list, today).map((d) => d.id)).toEqual(['a']);
    expect(smartFolderDocs('workspace', list, today).map((d) => d.id)).toEqual(['a', 'd', 'e']);
  });

  it('szuka po nazwie i sygnaturze bez polskich znaków', () => {
    expect(searchDocs(list, 'pozwolen').map((d) => d.id)).toEqual(['d']);
    expect(searchDocs(list, 'um/2026').map((d) => d.id)).toEqual(['c']);
    expect(searchDocs(list, 'polisa').map((d) => d.id)).toEqual(['a', 'e']);
    expect(searchDocs(list, ' ')).toEqual([]);
  });

  it('załącznik → dokument w folderze projektu z wersją na tym samym pliku, załącznik do kosza', () => {
    const list = { id: '0190a000-0000-7000-8000-0000000000b1', name: 'Budowa', kind: 'project' as const };
    const att = { id: 'a1', storagePath: 'u/t/a1-skan.pdf', name: 'skan_umowy.pdf', mime: 'application/pdf', size: 10, createdAt: '2026-12-01T10:00:00.000Z' };
    const now = new Date('2026-12-01T12:00:00Z');
    const r = attachmentToDocumentOps(att, list, now);
    expect(r.ops.map((o) => o.table)).toEqual(['doc_folders', 'documents', 'document_versions', 'attachments']);
    expect(r.ops[0]).toMatchObject({ id: projectFolderId(list.id), patch: { root_list_id: list.id } });
    expect(r.ops[1]!.patch).toMatchObject({ folder_id: projectFolderId(list.id), kind: 'file', title: 'skan umowy' });
    expect(r.ops[2]).toMatchObject({ id: r.versionId, patch: { document_id: r.id, storage_path: att.storagePath, uploaded_at: att.createdAt, size_bytes: 10 } });
    expect(r.ops[3]!.patch).toEqual({ deleted_at: now.toISOString() });
    expect(r.undo).toEqual([
      { table: 'attachments', id: 'a1', patch: { deleted_at: null } },
      { table: 'documents', id: r.id, patch: { deleted_at: now.toISOString() } },
    ]);
    expect(() => attachmentToDocumentOps({ ...att, storagePath: null }, list)).toThrow();
    expect(() => attachmentToDocumentOps(att, { ...list, kind: 'inbox' })).toThrow();
  });
});
