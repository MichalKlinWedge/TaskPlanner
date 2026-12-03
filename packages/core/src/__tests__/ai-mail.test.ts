/** AI przy mailach (M23, D5): zapytanie bez adresów, czyszczenie odpowiedzi, zadania z „dotyczy”. */
import { describe, expect, it } from 'vitest';

import { mailRequest, mailTaskDrafts, mailTasksOps, threadSummaryText } from '../ai-mail.ts';
import type { DocItem } from '../documents.ts';

const mail = (id: string, date: string, extra: Partial<DocItem> = {}): DocItem => ({
  id, workspaceId: 'w', folderId: 'f', listId: 'l', kind: 'email', title: `Temat ${id}`, number: null, status: 'ready', dueDate: null, validUntil: null, descriptionMd: null,
  relations: [], email: { from: 'Anna Nowak <anna@firma.pl>', to: [], cc: [], date, subject: `Temat ${id}`, messageId: `<${id}@x>`, inReplyTo: null, references: [] },
  excerpt: `Treść ${id}, napisz na jan@firma.pl`, currentVersionId: null, sortKey: 'n', createdAt: null, updatedAt: null, createdBy: null, deletedAt: null, ...extra,
});

describe('AI przy mailach', () => {
  it('zapytanie: od najstarszego, nadawca bez adresu, adresy w treści zasłonięte', () => {
    const request = mailRequest([mail('b', '2026-12-02T10:00:00Z'), mail('a', '2026-12-01T10:00:00Z')], 'acc', '2026-12-03')!;
    expect(request.mails.map((m) => m.subject)).toEqual(['Temat a', 'Temat b']);
    expect(request.mails[0]!.from).toBe('Anna Nowak');
    expect(JSON.stringify(request)).not.toContain('@firma.pl');
    expect(request.today).toBe('2026-12-03');
  });

  it('odpowiedź: bez linków i adresów, tytuły bez znaków szybkiego dodawania, bez powtórek', () => {
    expect(threadSummaryText({ summary: 'Zob. https://x.pl i [tu](https://y.pl)', points: ['pisz na a@b.pl'] })).toBe('Zob. (link) i tu\n\n- pisz na [e-mail]');
    expect(mailTaskDrafts({ tasks: [{ title: 'Wysłać #pilne protokół', dueInDays: 2 }, { title: 'wysłać pilne protokół', dueInDays: null }, { title: 'Zadzwonić', dueInDays: null }] }, '2026-12-03')).toEqual([
      { title: 'Wysłać pilne protokół', dueDate: '2026-12-05' },
      { title: 'Zadzwonić', dueDate: null },
    ]);
  });

  it('zadania na koniec listy, każde „dotyczy” maila; cofnięcie do kosza', () => {
    const made = mailTasksOps([{ title: 'A', dueDate: null }, { title: 'B', dueDate: '2026-12-05' }], { listId: 'l', documentId: 'doc', lastSortKey: 'a0' });
    const tasks = made.ops.filter((o) => o.table === 'tasks');
    expect(tasks.map((o) => o.patch.title)).toEqual(['A', 'B']);
    expect(String(tasks[0]!.patch.sort_key) > 'a0' && String(tasks[1]!.patch.sort_key) > String(tasks[0]!.patch.sort_key)).toBe(true);
    expect(made.ops.filter((o) => o.table === 'task_documents').map((o) => [o.patch.task_id, o.patch.document_id, o.patch.role])).toEqual(made.ids.map((id) => [id, 'doc', 'reference']));
    expect(made.undo.every((o) => o.table === 'tasks' && o.patch.deleted_at)).toBe(true);
  });
});
