import { describe, expect, it } from 'vitest';

import { bulkDateOps, bulkDocumentsNote, bulkLinkDocumentsOps, bulkLinkHead, bulkStatusHead, bulkStatusOps } from '../document-bulk.ts';
import { documentFromRow, type DocItem } from '../documents.ts';
import { taskDocumentId, type TaskDocLink } from '../task-documents.ts';

const W = 'ws-1';
const doc = (id: string, over: Record<string, unknown> = {}): DocItem =>
  documentFromRow({ id, scope_id: W, folder_id: 'f', kind: 'file', title: `Dok ${id}`, status: 'draft', ...over });
const task = { id: 't1', kind: 'task', recurrence: null, workspaceId: W };

describe('grupowe zmiany dokumentów', () => {
  it('status: tylko zmienione dokumenty, cofnięcie przywraca każdy poprzedni status', () => {
    const made = bulkStatusOps([doc('a'), doc('b', { status: 'ready' }), doc('c', { status: 'required' })], 'ready');
    expect(made).toMatchObject({ changed: 2, unchanged: 1 });
    expect(made.ops).toEqual([
      { table: 'documents', id: 'a', patch: { status: 'ready' } },
      { table: 'documents', id: 'c', patch: { status: 'ready' } },
    ]);
    expect(made.undo).toEqual([
      { table: 'documents', id: 'a', patch: { status: 'draft' } },
      { table: 'documents', id: 'c', patch: { status: 'required' } },
    ]);
  });

  it('termin i ważność: ustawienie i usunięcie daty', () => {
    const docs = [doc('a', { valid_until: '2026-12-31' }), doc('b')];
    expect(bulkDateOps(docs, 'valid_until', '2026-12-31').ops).toEqual([{ table: 'documents', id: 'b', patch: { valid_until: '2026-12-31' } }]);
    const cleared = bulkDateOps(docs, 'valid_until', null);
    expect(cleared).toMatchObject({ changed: 1, unchanged: 1 });
    expect(cleared.undo).toEqual([{ table: 'documents', id: 'a', patch: { valid_until: '2026-12-31' } }]);
    expect(bulkDateOps(docs, 'due_date', '2026-12-10').changed).toBe(2);
  });

  it('powiązanie z zadaniem: pomija już powiązane i dokumenty z innej przestrzeni', () => {
    const existing: TaskDocLink[] = [
      { id: taskDocumentId('t1', 'b', 'requires'), taskId: 't1', documentId: 'b', role: 'requires', requiredStatus: 'ready', waivedAt: null, deletedAt: null },
      // Usunięte powiązanie wraca (to samo id).
      { id: taskDocumentId('t1', 'a', 'requires'), taskId: 't1', documentId: 'a', role: 'requires', requiredStatus: 'ready', waivedAt: null, deletedAt: '2026-12-01T00:00:00Z' },
    ];
    const made = bulkLinkDocumentsOps({ task, docs: [doc('a'), doc('b'), doc('c', { scope_id: 'ws-2' }), doc('a')], role: 'requires', requiredStatus: 'review', existing });
    expect(made).toMatchObject({ linked: 1, already: 1, otherWorkspace: 1 });
    expect(made.ops).toEqual([
      {
        table: 'task_documents',
        id: taskDocumentId('t1', 'a', 'requires'),
        patch: { task_id: 't1', document_id: 'a', role: 'requires', required_status: 'review', waived_at: null, deleted_at: null },
      },
    ]);
    expect(made.undo).toHaveLength(1);
  });

  it('zadanie z powtarzaniem tylko „dotyczy”', () => {
    const series = { ...task, recurrence: { rrule: 'FREQ=DAILY' } };
    expect(() => bulkLinkDocumentsOps({ task: series, docs: [doc('a')], role: 'produces' })).toThrow(/dotyczyć/);
    expect(bulkLinkDocumentsOps({ task: series, docs: [doc('a')], role: 'reference' }).ops[0]!.patch).toMatchObject({ role: 'reference', required_status: null });
  });

  it('komunikaty', () => {
    expect(bulkDocumentsNote(bulkStatusHead('ready'), { changed: 3, unchanged: 1, readOnly: 2 })).toBe('Status „Gotowy”: 3 dokumenty (1 już miał tę wartość, 2 tylko do podglądu — pominięte)');
    expect(bulkDocumentsNote(bulkLinkHead('Odbiór', 'requires'), { changed: 1, already: 2, otherWorkspace: 1 })).toBe(
      'Powiązano z „Odbiór” (wymaga, wymagany status: gotowy): 1 dokument (2 już były powiązane, 1 dokument z innej przestrzeni)',
    );
    expect(bulkDocumentsNote(bulkLinkHead('X', 'reference'), { changed: 5 })).toBe('Powiązano z „X” (dotyczy): 5 dokumentów');
  });
});
