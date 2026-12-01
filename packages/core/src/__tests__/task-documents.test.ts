import { describe, expect, it } from 'vitest';

import { activityEntries } from '../activity.ts';
import {
  docGateCounts,
  docGateQuestion,
  documentGate,
  linkDocumentOps,
  requiredStatusOps,
  statusSatisfies,
  taskDocumentFromRow,
  taskDocumentId,
  unlinkDocumentOps,
  waiveOps,
  type TaskDocLink,
} from '../task-documents.ts';
import type { DocumentStatus } from '../schemas/primitives.ts';

const T = 'task-1';
const doc = (id: string, status: DocumentStatus, deletedAt: string | null = null) => ({ id, title: `Dok ${id}`, status, folderId: 'f', deletedAt });
const link = (documentId: string, over: Partial<TaskDocLink> = {}): TaskDocLink => ({
  id: taskDocumentId(T, documentId, over.role ?? 'requires'),
  taskId: T,
  documentId,
  role: 'requires',
  requiredStatus: 'ready',
  waivedAt: null,
  deletedAt: null,
  ...over,
});

describe('powiązania zadań z dokumentami', () => {
  it('id powiązania jest deterministyczne i zależy od roli', () => {
    expect(taskDocumentId(T, 'd', 'requires')).toBe(taskDocumentId(T, 'd', 'requires'));
    expect(taskDocumentId(T, 'd', 'requires')).not.toBe(taskDocumentId(T, 'd', 'reference'));
  });

  it('kolejność statusów; „Nieaktualny” nie wystarcza', () => {
    expect(statusSatisfies('ready', 'ready')).toBe(true);
    expect(statusSatisfies('review', 'ready')).toBe(false);
    expect(statusSatisfies('review', 'review')).toBe(true);
    expect(statusSatisfies('draft', 'draft')).toBe(true);
    expect(statusSatisfies('required', 'draft')).toBe(false);
    expect(statusSatisfies('obsolete', 'draft')).toBe(false);
  });

  it('blokada: brakujące, bez pominiętych, usuniętych, nieznanych i spełnionych', () => {
    const docs = new Map([
      ['a', doc('a', 'required')],
      ['b', doc('b', 'ready')],
      ['c', doc('c', 'review')],
      ['d', doc('d', 'draft', '2026-12-01T00:00:00Z')],
      ['e', doc('e', 'required')],
      ['f', doc('f', 'review')],
    ]);
    const links = [
      link('a'),
      link('b'),
      link('c', { requiredStatus: 'review' }),
      link('d'),
      link('e', { waivedAt: '2026-12-01T10:00:00Z' }),
      link('f', { role: 'reference', requiredStatus: null }),
      link('x'),
      link('a', { id: 'old', role: 'produces', requiredStatus: null }),
    ];
    expect(documentGate(T, links, docs).map((i) => i.doc.id)).toEqual(['a']);
    expect(documentGate('other', links, docs)).toEqual([]);
    expect(docGateCounts(links, docs)).toEqual(new Map([[T, 1]]));
  });

  it('„Ukończ mimo to” i pytanie', () => {
    const docs = new Map([['a', doc('a', 'required')]]);
    const items = documentGate(T, [link('a')], docs);
    const now = new Date('2026-12-01T12:00:00Z');
    const waived = waiveOps(items, now);
    expect(waived.ops).toEqual([{ table: 'task_documents', id: link('a').id, patch: { waived_at: now.toISOString() } }]);
    expect(waived.undo).toEqual([{ table: 'task_documents', id: link('a').id, patch: { waived_at: null } }]);
    expect(docGateQuestion([{ task: { title: 'Budowa' }, items }])).toEqual({ title: 'Ukończyć „Budowa”?', message: 'Brakuje dokumentu: „Dok a”.' });
  });

  it('nowe powiązanie, ponowne dodanie i ograniczenia ról', () => {
    const task = { id: T, kind: 'task', recurrence: null };
    const made = linkDocumentOps({ task, documentId: 'a', role: 'requires' });
    expect(made.id).toBe(taskDocumentId(T, 'a', 'requires'));
    expect(made.ops[0]!.patch).toMatchObject({ task_id: T, document_id: 'a', role: 'requires', required_status: 'ready', deleted_at: null });
    expect(linkDocumentOps({ task, documentId: 'a', role: 'reference', requiredStatus: 'review' }).ops[0]!.patch).toMatchObject({ required_status: null });
    expect(linkDocumentOps({ task, documentId: 'a', role: 'requires', existing: [link('a')] }).ops).toEqual([]);
    expect(linkDocumentOps({ task, documentId: 'a', role: 'requires', existing: [link('a', { deletedAt: 'x' })] }).ops).toHaveLength(1);
    expect(() => linkDocumentOps({ task: { ...task, kind: 'habit' }, documentId: 'a', role: 'requires' })).toThrow();
    expect(() => linkDocumentOps({ task: { ...task, recurrence: { freq: 'DAILY' } }, documentId: 'a', role: 'produces' })).toThrow();
    expect(linkDocumentOps({ task: { ...task, kind: 'habit' }, documentId: 'a', role: 'reference' }).ops).toHaveLength(1);
    expect(unlinkDocumentOps(link('a'), new Date('2026-12-01T00:00:00Z')).undo[0]!.patch).toEqual({ deleted_at: null });
    expect(requiredStatusOps(link('a'), 'review').ops[0]!.patch).toEqual({ required_status: 'review' });
    expect(requiredStatusOps(link('a', { role: 'reference', requiredStatus: null }), 'review').ops).toEqual([]);
  });

  it('wiersz z bazy', () => {
    expect(taskDocumentFromRow({ id: 'l', task_id: T, document_id: 'a', role: 'requires', required_status: null, waived_at: '', deleted_at: null })).toMatchObject({
      requiredStatus: 'ready',
      waivedAt: null,
    });
    expect(taskDocumentFromRow({ id: 'l', task_id: T, document_id: 'a', role: 'reference', required_status: 'review' }).requiredStatus).toBeNull();
  });

  it('historia zadania: powiązanie i „Ukończ mimo to” w jednym wpisie z ukończeniem', () => {
    const at = '2026-12-01T12:00:00Z';
    const names = { lists: new Map(), people: new Map(), rules: new Map() };
    const entries = activityEntries(
      [
        { id: 2, at, changes: { status: 'done' }, source: null },
        { id: 1, at, changes: { doc_waived: { id: 'a', title: 'Pozwolenie', role: 'requires' } }, source: null },
        { id: 0, at: '2026-12-01T11:00:00Z', changes: { doc_linked: { id: 'a', title: 'Pozwolenie', role: 'requires' } }, source: null },
      ],
      names,
    );
    expect(entries.map((e) => e.lines)).toEqual([['Ukończono mimo braku dokumentu „Pozwolenie”', 'Status: Gotowe'], ['Powiązano dokument „Pozwolenie” (wymaga)']]);
  });
});
