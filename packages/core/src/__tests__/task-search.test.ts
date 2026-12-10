/**
 * Szybkie szukanie zadań: pola (nazwa, opis, osoby, tagi, lista, daty), domyślnie aktywne, podświetlenia.
 */
import { describe, expect, it } from 'vitest';

import { DEFAULT_SEARCH_FILTER, isActiveStatuses, markdownPlainText, searchDate, searchSnippet, searchTasks, type TaskSearchSource } from '../task-search.ts';
import { filterChips, type ViewContext, type ViewTask } from '../views.ts';

const ctx: ViewContext = { today: '2026-12-10' };

let n = 0;
function task(over: Partial<ViewTask> = {}): ViewTask {
  n++;
  return {
    id: over.id ?? `t${n}`,
    workspaceId: 'w1',
    listId: 'l1',
    parentId: null,
    kind: 'task',
    title: `Zadanie ${n}`,
    status: 'todo',
    priority: 4,
    startDate: null,
    dueDate: null,
    dueTime: null,
    durationMin: null,
    recurrence: null,
    habit: null,
    completedAt: null,
    createdAt: '2026-12-01T10:00:00Z',
    sortKey: 'a',
    tagIds: [],
    postponeCount: 0,
    ...over,
  };
}

const sources: TaskSearchSource[] = [
  { task: task({ id: 'faktura', title: 'Faktura za żółwia', dueDate: '2026-12-15' }), listName: 'Dom' },
  { task: task({ id: 'hydraulik', title: 'Zadzwonić do hydraulika' }), description: 'Cieknie **kran** w łazience', tagNames: ['telefon'] },
  { task: task({ id: 'anna', title: 'Przegląd umowy' }), people: [{ name: 'Anna Nowak', role: 'participant' }] },
  { task: task({ id: 'done', title: 'Faktura stara', status: 'done', completedAt: '2026-12-01T10:00:00Z' }) },
  { task: task({ id: 'cancel', title: 'Faktura anulowana', status: 'cancelled' }) },
  { task: task({ id: 'span', title: 'Remont', startDate: '2026-12-12', dueDate: '2026-12-20' }) },
  { task: task({ id: 'habit', title: 'Faktura nawyk', kind: 'habit' }) },
  { task: task({ id: 'other', title: 'Faktura gdzie indziej', workspaceId: 'w2' }) },
];

const ids = (text: string, filter = DEFAULT_SEARCH_FILTER, c: ViewContext = ctx) => searchTasks(sources, text, c, { filter }).map((h) => h.task.id);

describe('searchTasks', () => {
  it('domyślnie tylko aktywne, bez nawyków; status do zmiany filtrem', () => {
    expect(ids('faktura')).toEqual(['faktura', 'other']);
    expect(ids('faktura', {})).toEqual(['faktura', 'other', 'cancel', 'done']);
    expect(ids('faktura', { statuses: ['done'] })).toEqual(['done']);
  });

  it('przestrzeń z kontekstu', () => {
    expect(ids('faktura', DEFAULT_SEARCH_FILTER, { ...ctx, workspaceId: 'w1' })).toEqual(['faktura']);
  });

  it('opis (Markdown jako tekst) z fragmentem i podświetleniem', () => {
    const [hit] = searchTasks(sources, 'łazienka kran', ctx, { filter: DEFAULT_SEARCH_FILTER });
    expect(hit).toBeUndefined();
    const [kran] = searchTasks(sources, 'kran lazien', ctx, { filter: DEFAULT_SEARCH_FILTER });
    expect(kran!.task.id).toBe('hydraulik');
    expect(kran!.snippet!.text).toBe('Cieknie kran w łazience');
    expect(kran!.snippet!.ranges).toEqual([
      [8, 12],
      [15, 21],
    ]);
  });

  it('uczestnik i tag', () => {
    const [anna] = searchTasks(sources, 'nowak', ctx, { filter: DEFAULT_SEARCH_FILTER });
    expect(anna!.task.id).toBe('anna');
    expect(anna!.people).toEqual([{ name: 'Anna Nowak', role: 'participant', ranges: [[5, 10]] }]);
    expect(ids('telef')).toEqual(['hydraulik']);
  });

  it('bez ogonków, tytuł z podświetleniem', () => {
    const [hit] = searchTasks(sources, 'zolw', ctx, { filter: DEFAULT_SEARCH_FILTER });
    expect(hit!.title).toEqual([[11, 15]]);
  });

  it('daty: termin, początek, dzień w trakcie; słowo łączy się z tekstem', () => {
    expect(ids('15.12')).toEqual(['faktura', 'span']);
    expect(searchTasks(sources, '15.12', ctx, { filter: DEFAULT_SEARCH_FILTER })[0]!.dates).toEqual(['due']);
    expect(ids('2026-12-12')).toEqual(['span']);
    expect(ids('faktura 15.12')).toEqual(['faktura']);
    expect(ids('dom 16.12')).toEqual([]);
  });

  it('każde słowo musi pasować', () => {
    expect(ids('faktura hydraulik')).toEqual([]);
  });

  it('bez słów — wszystkie pasujące do filtra', () => {
    expect(ids('', { statuses: ['cancelled'] })).toEqual(['cancel']);
  });
});

describe('searchDate', () => {
  it('formaty i słowa', () => {
    expect(searchDate('dziś', '2026-12-10')).toBe('2026-12-10');
    expect(searchDate('Jutro', '2026-12-10')).toBe('2026-12-11');
    expect(searchDate('15.12', '2026-12-10')).toBe('2026-12-15');
    expect(searchDate('3.1', '2026-12-10')).toBe('2027-01-03');
    expect(searchDate('1.11', '2026-12-10')).toBe('2026-11-01');
    expect(searchDate('15.12.25', '2026-12-10')).toBe('2025-12-15');
    expect(searchDate('2026-02-30', '2026-12-10')).toBeNull();
    expect(searchDate('faktura', '2026-12-10')).toBeNull();
  });
});

describe('pomocnicze', () => {
  it('Markdown → tekst', () => {
    expect(markdownPlainText('# Tytuł\n\n- [ ] **raz**\n- [dwa](https://x.pl)')).toBe('Tytuł · raz · dwa');
  });

  it('fragment wokół trafienia', () => {
    const text = `${'a '.repeat(100)}cel ${'b '.repeat(100)}`;
    const at = text.indexOf('cel');
    const s = searchSnippet(text, [[at, at + 3]], 60);
    expect(s.text.startsWith('…')).toBe(true);
    expect(s.text.endsWith('…')).toBe(true);
    const [from, to] = s.ranges[0]!;
    expect(s.text.slice(from, to)).toBe('cel');
  });

  it('chip „Status: aktywne”', () => {
    expect(isActiveStatuses(DEFAULT_SEARCH_FILTER.statuses)).toBe(true);
    expect(filterChips(DEFAULT_SEARCH_FILTER)[0]!.label).toBe('Status: aktywne');
  });
});
