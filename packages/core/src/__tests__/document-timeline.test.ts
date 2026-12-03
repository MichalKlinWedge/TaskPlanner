/** Dokumenty na osi czasu (M23, D5): kamienie milowe i naruszenia „wymaga”. */
import { describe, expect, it } from 'vitest';

import { documentTimeline } from '../document-timeline.ts';
import type { DocItem } from '../documents.ts';
import type { TaskDocLink } from '../task-documents.ts';

const doc = (id: string, extra: Partial<DocItem>): DocItem => ({
  id, workspaceId: 'w', folderId: 'f', listId: 'p', kind: 'file', title: id, number: null, status: 'draft', dueDate: null, validUntil: null, descriptionMd: null,
  relations: [], email: null, excerpt: null, currentVersionId: null, sortKey: 'n', createdAt: null, updatedAt: null, createdBy: null, deletedAt: null, ...extra,
});
const link = (taskId: string, documentId: string, extra: Partial<TaskDocLink> = {}): TaskDocLink =>
  ({ id: `${taskId}:${documentId}`, taskId, documentId, role: 'requires', requiredStatus: 'ready', waivedAt: null, deletedAt: null, ...extra }) as TaskDocLink;
const task = (id: string, startDate: string | null, dueDate: string | null, status = 'todo') => ({ id, listId: 'p', status, startDate, dueDate });

describe('dokumenty na osi czasu', () => {
  it('kamienie milowe z terminem, w projektach osi, po dacie', () => {
    const { milestones } = documentTimeline({
      documents: [doc('b', { dueDate: '2026-12-20', status: 'ready' }), doc('a', { dueDate: '2026-12-10' }), doc('bez', {}), doc('inny', { dueDate: '2026-12-01', listId: 'x' })],
      links: [],
      tasks: [],
      projectIds: new Set(['p']),
    });
    expect(milestones.map((m) => [m.documentId, m.date, m.done])).toEqual([['a', '2026-12-10', false], ['b', '2026-12-20', true]]);
  });

  it('naruszenie: termin dokumentu po początku zadania; gotowy, pominięty i ukończone zadanie — bez', () => {
    const { violations } = documentTimeline({
      documents: [doc('d', { dueDate: '2026-12-15' }), doc('ok', { dueDate: '2026-12-15', status: 'ready' })],
      links: [link('t1', 'd'), link('t2', 'd'), link('t3', 'd', { waivedAt: '2026-12-01T00:00:00Z' }), link('t1', 'ok'), link('t4', 'd')],
      tasks: [task('t1', '2026-12-10', '2026-12-20'), task('t2', null, '2026-12-20'), task('t3', '2026-12-01', null), task('t4', '2026-12-01', null, 'done')],
      projectIds: new Set(['p']),
    });
    expect(violations).toEqual([{ taskId: 't1', documentId: 'd', start: '2026-12-10', due: '2026-12-15', days: 5 }]);
  });
});
