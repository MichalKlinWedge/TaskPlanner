/** Rejestr dokumentów (XLSX) i pliki ZIP folderu (M23, D5). */
import { describe, expect, it } from 'vitest';

import { documentRegisterSheet, folderZipEntries } from '../document-export.ts';
import { folderTree, type DocFolder, type DocItem, type DocVersion } from '../documents.ts';

const W = 'w';
const folder = (id: string, parentId: string | null, name: string): DocFolder => ({ id, workspaceId: W, parentId, rootListId: null, listId: null, name, sortKey: 'n', deletedAt: null });
const doc = (id: string, folderId: string, title: string, extra: Partial<DocItem> = {}): DocItem => ({
  id, workspaceId: W, folderId, listId: null, kind: 'file', title, number: null, status: 'draft', dueDate: null, validUntil: null, descriptionMd: null,
  relations: [], email: null, excerpt: null, currentVersionId: null, sortKey: 'n', createdAt: null, updatedAt: null, createdBy: null, deletedAt: null, ...extra,
});
const version = (id: string, documentId: string, name: string, at: string, extra: Partial<DocVersion> = {}): DocVersion => ({
  id, documentId, storagePath: `u/docs/${documentId}/${id}-${name}`, url: null, preview: null, name, mime: null, sizeBytes: 1, sha256: null, note: null, uploadedAt: at, createdBy: null, deletedAt: null, ...extra,
});

const folders = [folder('a', null, 'Umowy'), folder('b', 'a', 'Aneksy')];
const docs = [
  doc('d1', 'a', 'Umowa', { number: 'UM/1', status: 'ready', validUntil: '2027-01-31' }),
  doc('d2', 'a', 'Umowa kopia'),
  doc('d3', 'b', 'Aneks 1'),
  doc('d4', 'a', 'Link', { kind: 'link' }),
  doc('d5', 'a', 'Usunięty', { deletedAt: '2026-12-01T00:00:00Z' }),
];
const versions = [
  version('v1', 'd1', 'umowa.pdf', '2026-11-01T00:00:00Z'),
  version('v2', 'd1', 'umowa.pdf', '2026-11-02T00:00:00Z'),
  version('v3', 'd2', 'umowa.pdf', '2026-11-03T00:00:00Z'),
  version('v4', 'd3', 'aneks.pdf', '2026-11-03T00:00:00Z'),
  version('v5', 'd4', 'x', '2026-11-03T00:00:00Z', { storagePath: null, url: 'https://example.com' }),
];
const tree = folderTree(W, folders, [], docs);

describe('rejestr dokumentów', () => {
  it('wiersz na dokument (bez kosza), folder i wersja bieżąca', () => {
    const sheet = documentRegisterSheet({
      documents: docs,
      versions,
      tree,
      links: [{ id: 'l', taskId: 't', documentId: 'd1', role: 'requires', requiredStatus: 'ready', waivedAt: null, deletedAt: null } as never],
      taskTitles: new Map([['t', 'Odbiór']]),
    });
    expect(sheet.rows.map((r) => r[1])).toEqual(['Link', 'Umowa', 'Umowa kopia', 'Aneks 1']);
    const umowa = sheet.rows[1]!;
    expect(umowa.slice(0, 7)).toEqual(['Umowy', 'Umowa', 'UM/1', 'Plik', 'Gotowy', 'v2 z 2', 'umowa.pdf']);
    expect(umowa[8]).toEqual({ date: '2027-01-31' });
    expect(umowa[11]).toBe('wymaga: Odbiór');
    expect(sheet.rows[3]![0]).toBe('Umowy / Aneksy');
  });
});

describe('ZIP folderu', () => {
  it('bieżące wersje plików w podfolderach, powtórzone nazwy z numerem, bez linków', () => {
    expect(folderZipEntries(tree, 'a', docs, versions).map((e) => [e.path, e.version.id])).toEqual([
      ['umowa.pdf', 'v2'],
      ['umowa (2).pdf', 'v3'],
      ['Aneksy/aneks.pdf', 'v4'],
    ]);
  });
});
