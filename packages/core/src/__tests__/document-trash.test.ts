/** Kosz dokumentów (M23): okno 30 dni, przywrócenie z folderami w koszu, teksty usunięcia na stałe. */
import { describe, expect, it } from 'vitest';

import { documentPurgeErrorText, documentPurgeQuestion, restoreDocumentsOps, restoredFolderNames, trashedDocuments } from '../document-trash.ts';
import type { DocFolder, DocItem } from '../documents.ts';

const folder = (id: string, parentId: string | null, deletedAt: string | null): DocFolder => ({ id, workspaceId: 'w', parentId, rootListId: null, listId: null, name: id, sortKey: 'n', deletedAt });
const doc = (id: string, deletedAt: string | null, folderId = 'sub'): DocItem => ({
  id, workspaceId: 'w', folderId, listId: null, kind: 'file', title: id, number: null, status: 'draft', dueDate: null, validUntil: null, descriptionMd: null,
  relations: [], email: null, excerpt: null, currentVersionId: null, sortKey: 'n', createdAt: null, updatedAt: null, createdBy: null, deletedAt,
});
const NOW = Date.parse('2026-12-03T12:00:00Z');

describe('kosz dokumentów', () => {
  it('ostatnie 30 dni, od najnowszych', () => {
    const docs = [doc('stary', '2026-10-01T10:00:00Z'), doc('a', '2026-12-01T10:00:00Z'), doc('b', '2026-12-02T10:00:00Z'), doc('żywy', null)];
    expect(trashedDocuments(docs, NOW).map((d) => d.id)).toEqual(['b', 'a']);
  });

  it('przywrócenie z folderami w koszu (od góry), raz na folder; cofnięcie wkłada je z powrotem', () => {
    const at = '2026-12-02T10:00:00Z';
    const folders = [folder('top', null, at), folder('sub', 'top', at), folder('inny', null, null)];
    const made = restoreDocumentsOps([doc('a', at), doc('b', at)], folders);
    expect(made.ops.map((o) => `${o.table}:${o.id}`)).toEqual(['doc_folders:top', 'doc_folders:sub', 'documents:a', 'documents:b']);
    expect(made.undo.find((o) => o.id === 'sub')!.patch).toEqual({ deleted_at: at });
    expect(restoredFolderNames(doc('a', at), folders)).toEqual(['top', 'sub']);
    expect(restoreDocumentsOps([doc('c', null)], folders).ops).toEqual([]);
  });

  it('teksty', () => {
    expect(documentPurgeQuestion(['Umowa'], true).text).toContain('także u innych osób');
    expect(documentPurgeQuestion(['a', 'b']).title).toBe('Usunąć na stałe 2 dokumenty?');
    expect(documentPurgeErrorText({ code: 'TP007' })).toContain('nie ma w koszu');
  });
});
