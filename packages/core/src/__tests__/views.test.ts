/**
 * Widoki (M9, M4, §7.1) na małym zestawie zadań; dziś = środa 2026-11-18.
 */
import { describe, expect, it } from 'vitest';

import { localDateAt, localDateTimeAt, weekStart } from '../dates.ts';
import {
  applyFilter,
  ASSIGNEE_CREATOR,
  buildTree,
  DUE_PRESETS,
  duePreset,
  FilterQuery,
  filterChips,
  flattenTree,
  groupTasks,
  isEmptyFilter,
  minutesLate,
  progress,
  selectFiltered,
  selectInbox,
  selectOverdue,
  selectSeries,
  selectToday,
  selectUndated,
  selectUpcoming,
  sortTasks,
  undatedListChoices,
  undatedListsLabel,
  undatedSections,
  headerSortPatch,
  sortSection,
  withCompleted,
  withDocInfo,
  type ViewContext,
  type ViewTask,
} from '../views.ts';

const W1 = '0190a000-0000-7000-8000-000000000001';
const W2 = '0190a000-0000-7000-8000-000000000002';
const INBOX = '0190a000-0000-7000-8000-0000000000a1';
const LIST = '0190a000-0000-7000-8000-0000000000a2';
const TAG_A = '0190a000-0000-7000-8000-0000000000b1';
const TAG_B = '0190a000-0000-7000-8000-0000000000b2';

const ctx: ViewContext = { today: '2026-11-18', timeZone: 'Europe/Warsaw' };

let n = 0;
function task(over: Partial<ViewTask> = {}): ViewTask {
  n++;
  return {
    id: over.id ?? `t${String(n).padStart(3, '0')}`,
    workspaceId: W1,
    listId: LIST,
    parentId: null,
    kind: 'task',
    title: over.title ?? `Zadanie ${n}`,
    status: 'todo',
    priority: 4,
    startDate: null,
    dueDate: null,
    dueTime: null,
    durationMin: null,
    recurrence: null,
    habit: null,
    completedAt: null,
    createdAt: '2026-11-01T10:00:00Z',
    sortKey: '0010',
    tagIds: [],
    postponeCount: 0,
    ...over,
  };
}

const ids = (tasks: readonly ViewTask[]) => tasks.map((t) => t.id);

describe('daty lokalne', () => {
  it('dzień ukończenia według strefy, nie UTC', () => {
    expect(localDateAt('2026-11-18T23:30:00Z', 'Europe/Warsaw')).toBe('2026-11-19');
    expect(localDateAt('2026-11-18T22:59:00Z', 'Europe/Warsaw')).toBe('2026-11-18');
    expect(localDateTimeAt('2026-11-18T23:05:00Z', 'Europe/Warsaw')).toBe('2026-11-19T00:05');
    expect(localDateTimeAt('2026-07-01T11:30:00Z', 'Europe/Warsaw')).toBe('2026-07-01T13:30');
  });
  it('początek tygodnia od poniedziałku albo niedzieli', () => {
    expect(weekStart('2026-11-18')).toBe('2026-11-16');
    expect(weekStart('2026-11-16')).toBe('2026-11-16');
    expect(weekStart('2026-11-22')).toBe('2026-11-16');
    expect(weekStart('2026-11-18', 7)).toBe('2026-11-15');
    expect(weekStart('2026-11-15', 7)).toBe('2026-11-15');
  });
});

describe('minutesLate', () => {
  const at = (over: Partial<ViewTask>, time = '12:30') => minutesLate(task({ dueDate: '2026-11-18', dueTime: '12:00', ...over }), `2026-11-18T${time}`);

  it('liczy minuty od godziny dzisiejszego zadania', () => {
    expect(at({})).toBe(30);
    expect(at({}, '12:00')).toBe(0);
    expect(at({}, '11:59')).toBe(0);
    expect(at({ dueTime: '07:25' }, '09:00')).toBe(95);
  });

  it('z czasem trwania — od końca bloku', () => {
    expect(at({ durationMin: 60 })).toBe(0);
    expect(at({ durationMin: 25 })).toBe(5);
    expect(at({ dueTime: '23:30', durationMin: 60 }, '23:59')).toBe(0);
  });

  it('zamknięte, bez godziny, z innego dnia i nawyk — nie', () => {
    expect(at({ status: 'done' })).toBe(0);
    expect(at({ status: 'cancelled' })).toBe(0);
    expect(at({ dueTime: null })).toBe(0);
    expect(at({ dueDate: null })).toBe(0);
    expect(at({ dueDate: '2026-11-17' })).toBe(0);
    expect(at({ dueDate: '2026-11-19' })).toBe(0);
    expect(at({ kind: 'habit' })).toBe(0);
  });
});

describe('Zaległe', () => {
  const tasks = [
    task({ id: 'old-p4', dueDate: '2026-11-10', priority: 4 }),
    task({ id: 'old-p1', dueDate: '2026-11-10', priority: 1 }),
    task({ id: 'yesterday-evening', dueDate: '2026-11-17', dueTime: '23:00', durationMin: 120 }),
    task({ id: 'late-11', dueDate: '2026-11-18', dueTime: '11:00' }),
    task({ id: 'late-08', dueDate: '2026-11-18', dueTime: '08:00', durationMin: 60 }),
    task({ id: 'running', dueDate: '2026-11-18', dueTime: '11:30', durationMin: 60 }),
    task({ id: 'later', dueDate: '2026-11-18', dueTime: '13:00' }),
    task({ id: 'no-time', dueDate: '2026-11-18' }),
    task({ id: 'tomorrow', dueDate: '2026-11-19', dueTime: '08:00' }),
    task({ id: 'undated' }),
    task({ id: 'done', dueDate: '2026-11-10', status: 'done' }),
    task({ id: 'cancelled', dueDate: '2026-11-18', dueTime: '08:00', status: 'cancelled' }),
    task({ id: 'waiting', dueDate: '2026-11-16', status: 'waiting' }),
    task({ id: 'habit', kind: 'habit', dueDate: '2026-11-10' }),
    task({ id: 'other-ws', workspaceId: 'ws-2', dueDate: '2026-11-18', dueTime: '09:00' }),
  ];

  it('dzisiejsze po godzinie i z wcześniejszych dni', () => {
    const view = selectOverdue(tasks, ctx, '2026-11-18T12:00');
    expect(ids(view.today)).toEqual(['late-08', 'other-ws', 'late-11']);
    expect(ids(view.earlier)).toEqual(['old-p1', 'old-p4', 'waiting', 'yesterday-evening']);
  });

  it('tryb jednej przestrzeni; godzina mija w ciągu dnia', () => {
    const one = { ...ctx, workspaceId: 'ws-2' };
    expect(ids(selectOverdue(tasks, one, '2026-11-18T09:00').today)).toEqual([]);
    expect(ids(selectOverdue(tasks, one, '2026-11-18T09:01').today)).toEqual(['other-ws']);
    expect(selectOverdue(tasks, one, '2026-11-18T09:01').earlier).toEqual([]);
  });
});

describe('Bez terminu', () => {
  const INBOX_2 = '0190a000-0000-7000-8000-0000000000a3';
  const PROJECT = '0190a000-0000-7000-8000-0000000000a4';
  const tasks = [
    task({ id: 'plain', sortKey: '0020' }),
    task({ id: 'first', sortKey: '0010' }),
    task({ id: 'urgent', priority: 1, sortKey: '0090' }),
    task({ id: 'waiting', status: 'waiting' }),
    task({ id: 'dated', dueDate: '2026-11-20' }),
    task({ id: 'start-only', startDate: '2026-11-20' }),
    task({ id: 'done', status: 'done' }),
    task({ id: 'cancelled', status: 'cancelled' }),
    task({ id: 'habit', kind: 'habit' }),
    task({ id: 'series', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } as ViewTask['recurrence'] }),
    task({ id: 'inbox', listId: INBOX }),
    task({ id: 'other-ws', workspaceId: W2, listId: INBOX_2 }),
    task({ id: 'archived-list', listId: 'gone' }),
    // Pod otwartym bez terminu — reprezentuje je rodzic; pod zadaniem z terminem — planowane z nim.
    task({ id: 'parent', listId: PROJECT }),
    task({ id: 'parent-sub', parentId: 'parent', listId: PROJECT }),
    task({ id: 'parent-sub-sub', parentId: 'parent-sub', listId: PROJECT }),
    task({ id: 'dated-sub', parentId: 'dated' }),
    // Pod zamkniętym rodzicem — zostaje; nad nim zadanie z terminem — odpada.
    task({ id: 'closed', status: 'done', listId: PROJECT }),
    task({ id: 'closed-sub', parentId: 'closed', listId: PROJECT }),
    task({ id: 'closed-dated', status: 'done', dueDate: '2026-11-01', listId: PROJECT }),
    task({ id: 'closed-dated-sub', parentId: 'closed-dated', listId: PROJECT }),
  ];

  it('otwarte bez terminu, priorytet i kolejność ręczna; bez nawyków, serii i podzadań planowanych z przodkiem', () => {
    // Ten sam priorytet i `sortKey` — po id.
    expect(ids(selectUndated(tasks, ctx))).toEqual([
      'urgent',
      'archived-list',
      'closed-sub',
      'first',
      'inbox',
      'other-ws',
      'parent',
      'start-only',
      'waiting',
      'plain',
    ]);
    expect(ids(selectUndated(tasks, { ...ctx, workspaceId: W2 }))).toEqual(['other-ws']);
  });

  it('sekcje: przestrzenie po kolei, Inbox pierwszy, nieznana lista na końcu; nazwa przestrzeni przy kilku', () => {
    const lookup = {
      workspaces: [
        { id: W2, name: 'Dom', sortKey: '0020' },
        { id: W1, name: 'Praca', sortKey: '0010' },
      ],
      lists: [
        { id: PROJECT, workspaceId: W1, kind: 'project' as const, name: 'Projekt', sortKey: '0010' },
        { id: LIST, workspaceId: W1, kind: 'list' as const, name: 'Lista', sortKey: '0020' },
        { id: INBOX, workspaceId: W1, kind: 'inbox' as const, name: 'Inbox', sortKey: '0030' },
        { id: INBOX_2, workspaceId: W2, kind: 'inbox' as const, name: 'Inbox', sortKey: '0010' },
      ],
    };
    const sections = undatedSections(selectUndated(tasks, ctx), lookup);
    expect(sections.map((s) => [s.title, ids(s.tasks)])).toEqual([
      ['Inbox · Praca', ['inbox']],
      ['Projekt · Praca', ['closed-sub', 'parent']],
      ['Lista · Praca', ['urgent', 'first', 'start-only', 'waiting', 'plain']],
      ['Inbox · Dom', ['other-ws']],
      ['Bez listy', ['archived-list']],
    ]);
    expect(undatedSections(selectUndated(tasks, { ...ctx, workspaceId: W1 }), lookup).map((s) => s.title)).toEqual(['Inbox', 'Projekt', 'Lista', 'Bez listy']);
  });

  it('filtr „Listy”: ukryte listy odpadają, wybór pokazuje też ukryte bez zadań, tylko z przestrzeni widoku', () => {
    const lookup = {
      workspaces: [
        { id: W1, name: 'Praca', sortKey: '0010' },
        { id: W2, name: 'Dom', sortKey: '0020' },
      ],
      lists: [
        { id: PROJECT, workspaceId: W1, kind: 'project' as const, name: 'Projekt', sortKey: '0010' },
        { id: LIST, workspaceId: W1, kind: 'list' as const, name: 'Lista', sortKey: '0020' },
        { id: INBOX, workspaceId: W1, kind: 'inbox' as const, name: 'Inbox', sortKey: '0030' },
        { id: INBOX_2, workspaceId: W2, kind: 'inbox' as const, name: 'Inbox', sortKey: '0010' },
      ],
    };
    expect(ids(selectUndated(tasks, ctx, [LIST, INBOX_2]))).toEqual(['archived-list', 'closed-sub', 'inbox', 'parent']);
    // Podzadanie pod zamkniętym rodzicem odpada razem ze swoją listą.
    expect(ids(selectUndated(tasks, ctx, [PROJECT]))).not.toContain('closed-sub');

    const all = selectUndated(tasks, ctx);
    const choices = undatedListChoices(all, lookup, ctx, [LIST, INBOX_2, 'usunieta']);
    expect(choices.map((c) => [c.title, c.count, c.hidden])).toEqual([
      ['Inbox · Praca', 1, false],
      ['Projekt · Praca', 2, false],
      ['Lista · Praca', 5, true],
      ['Inbox · Dom', 1, true],
    ]);
    expect(undatedListsLabel(choices)).toBe('2 z 4');
    expect(undatedListsLabel(undatedListChoices(all, lookup, ctx))).toBe('wszystkie');
    expect(undatedListsLabel(undatedListChoices(all, lookup, ctx, [INBOX, PROJECT, LIST]))).toBe('Inbox · Dom');
    expect(undatedListsLabel(undatedListChoices(all, lookup, ctx, [INBOX, PROJECT, LIST, INBOX_2]))).toBe('żadna');

    // Przestrzeń W1: ukryta lista z W2 nie jest do wyboru, ukryta pusta lista z W1 — jest.
    const own = undatedListChoices(selectUndated(tasks, { ...ctx, workspaceId: W1 }), lookup, { workspaceId: W1 }, [INBOX_2, INBOX]);
    expect(own.map((c) => [c.title, c.hidden])).toEqual([
      ['Inbox', true],
      ['Projekt', false],
      ['Lista', false],
    ]);
  });
});

describe('Dziś', () => {
  const tasks = [
    task({ id: 'late-old', dueDate: '2026-11-10' }),
    task({ id: 'late-new', dueDate: '2026-11-17', priority: 1 }),
    task({ id: 'late-new-low', dueDate: '2026-11-17', priority: 3 }),
    task({ id: 'today-b', dueDate: '2026-11-18', sortKey: '0020' }),
    task({ id: 'today-a', dueDate: '2026-11-18', sortKey: '0010' }),
    task({ id: 'today-14', dueDate: '2026-11-18', dueTime: '14:00' }),
    task({ id: 'today-08', dueDate: '2026-11-18', dueTime: '08:30' }),
    task({ id: 'range', startDate: '2026-11-16', dueDate: '2026-11-20' }),
    task({ id: 'range-later', startDate: '2026-11-19', dueDate: '2026-11-25' }),
    task({ id: 'tomorrow', dueDate: '2026-11-19' }),
    task({ id: 'undated' }),
    task({ id: 'done-today', dueDate: '2026-11-18', status: 'done', completedAt: '2026-11-18T09:00:00Z' }),
    task({ id: 'done-night', dueDate: '2026-11-17', status: 'done', completedAt: '2026-11-17T23:30:00Z' }),
    task({ id: 'done-yesterday', dueDate: '2026-11-17', status: 'done', completedAt: '2026-11-17T12:00:00Z' }),
    task({ id: 'cancelled', dueDate: '2026-11-15', status: 'cancelled' }),
    task({ id: 'waiting', dueDate: '2026-11-18', status: 'waiting', sortKey: '0030' }),
    task({ id: 'other-ws', dueDate: '2026-11-18', workspaceId: W2, sortKey: '0025' }),
    task({ id: 'habit-daily', kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-10-01' } }),
    task({ id: 'habit-weekend', kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=SA,SU', anchor: '2026-10-01' } }),
    task({ id: 'habit-goal', kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-10-01' }, habit: { goal: { period: 'week', times: 3 } } }),
    task({ id: 'habit-ended', kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY;UNTIL=20261110', anchor: '2026-10-01' } }),
    task({ id: 'habit-future', kind: 'habit', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-12-01' } }),
  ];

  it('sekcje i kolejność', () => {
    const view = selectToday(tasks, ctx);
    expect(ids(view.overdue)).toEqual(['late-old', 'late-new', 'late-new-low']);
    expect(ids(view.today)).toEqual(['today-08', 'today-14', 'today-a', 'today-b', 'other-ws', 'waiting']);
    expect(ids(view.ongoing)).toEqual(['range']);
    expect(ids(view.habits).sort()).toEqual(['habit-daily', 'habit-goal']);
    // 23:30 UTC 17.11 = 00:30 w Warszawie 18.11.
    expect(ids(view.done)).toEqual(['done-today', 'done-night']);
  });

  it('tryb jednej przestrzeni i ukryte ukończone', () => {
    const view = selectToday(tasks, { ...ctx, workspaceId: W1 }, { completed: 'hidden' });
    expect(ids(view.today)).not.toContain('other-ws');
    expect(view.done).toEqual([]);
  });

  it('seria zaległa to jedno zadanie, nie lawina wystąpień', () => {
    const series = task({ id: 'series', dueDate: '2026-11-11', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } });
    const view = selectToday([series], ctx);
    expect(ids(view.overdue)).toEqual(['series']);
    expect(view.today).toEqual([]);
  });

  it('pokazywanie ukończonych w widoku listy', () => {
    expect(ids(withCompleted(tasks, 'hidden', ctx))).not.toContain('done-today');
    const today = ids(withCompleted(tasks, 'today', ctx));
    expect(today).toContain('done-today');
    expect(today).not.toContain('done-yesterday');
    expect(withCompleted(tasks, 'all', ctx)).toHaveLength(tasks.length);
  });
});

describe('Inbox', () => {
  it('otwarte zadania list inbox w kolejności ręcznej', () => {
    const tasks = [
      task({ id: 'i2', listId: INBOX, sortKey: '0020' }),
      task({ id: 'i1', listId: INBOX, sortKey: '0010' }),
      task({ id: 'i-done', listId: INBOX, status: 'done' }),
      task({ id: 'other', listId: LIST }),
      task({ id: 'i-other-ws', listId: INBOX, workspaceId: W2, sortKey: '0030' }),
    ];
    expect(ids(selectInbox(tasks, new Set([INBOX]), ctx))).toEqual(['i1', 'i2', 'i-other-ws']);
    expect(ids(selectInbox(tasks, new Set([INBOX]), { ...ctx, workspaceId: W1 }))).toEqual(['i1', 'i2']);
  });
});

describe('Zadania z powtarzaniem', () => {
  it('otwarte serie bez nawyków, według najbliższego wystąpienia', () => {
    const rule = { mode: 'schedule', rrule: 'FREQ=MONTHLY;BYMONTHDAY=-1', anchor: '2026-10-31' } as const;
    const tasks = [
      task({ id: 's-late', recurrence: rule, dueDate: '2026-11-30' }),
      task({ id: 's-soon', recurrence: rule, dueDate: '2026-11-20', dueTime: '10:00' }),
      task({ id: 's-nodate', recurrence: rule }),
      task({ id: 's-done', recurrence: rule, dueDate: '2026-11-19', status: 'done' }),
      task({ id: 'habit', kind: 'habit', recurrence: rule }),
      task({ id: 'plain', dueDate: '2026-11-19' }),
      task({ id: 's-other-ws', recurrence: rule, dueDate: '2026-11-25', workspaceId: W2 }),
    ];
    expect(ids(selectSeries(tasks, ctx))).toEqual(['s-soon', 's-other-ws', 's-late', 's-nodate']);
    expect(ids(selectSeries(tasks, { ...ctx, workspaceId: W1 }))).toEqual(['s-soon', 's-late', 's-nodate']);
  });
});

describe('Nadchodzące', () => {
  const day = (view: ReturnType<typeof selectUpcoming>, date: string) => view.days.find((d) => d.date === date)!.items.map((i) => `${i.task.id}${i.virtual ? '*' : ''}`);

  it('14 dni od dziś, także puste; zaległe i bez terminu poza widokiem', () => {
    const view = selectUpcoming([task({ id: 'late', dueDate: '2026-11-10' }), task({ id: 'undated' }), task({ id: 'fri', dueDate: '2026-11-20' })], ctx);
    expect(view.days).toHaveLength(14);
    expect(view.days[0]!.date).toBe('2026-11-18');
    expect(view.days[13]!.date).toBe('2026-12-01');
    expect(view.days.flatMap((d) => d.items).map((i) => i.task.id)).toEqual(['fri']);
  });

  it('wirtualne wystąpienia serii po bieżącym terminie', () => {
    const weekly = task({ id: 'tue', dueDate: '2026-11-24', recurrence: { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=TU', anchor: '2026-11-03' } });
    const view = selectUpcoming([weekly], ctx);
    expect(day(view, '2026-11-24')).toEqual(['tue']);
    expect(day(view, '2026-12-01')).toEqual(['tue*']);
    expect(day(view, '2026-11-18')).toEqual([]);
  });

  it('zaległa seria: wystąpienia dopiero od jutra (jak nextDue po ukończeniu dziś)', () => {
    const daily = task({ id: 'daily', dueDate: '2026-11-15', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } });
    const view = selectUpcoming([daily], ctx);
    expect(day(view, '2026-11-18')).toEqual([]);
    expect(day(view, '2026-11-19')).toEqual(['daily*']);
    expect(view.days.flatMap((d) => d.items)).toHaveLength(13);
  });

  it('koniec serii (COUNT), tryb „po ukończeniu” bez wirtualnych, nawyki poza widokiem', () => {
    const counted = task({ id: 'count', dueDate: '2026-11-18', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY;COUNT=20', anchor: '2026-11-01' } });
    const after = task({ id: 'after', dueDate: '2026-11-19', recurrence: { mode: 'after_completion', every: { unit: 'day', n: 2 } } });
    const habit = task({ id: 'habit', kind: 'habit', dueDate: '2026-11-19', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-10-01' } });
    const view = selectUpcoming([counted, after, habit], ctx);
    // COUNT=20 od 1.11 → ostatnie wystąpienie 20.11.
    expect(view.days.flatMap((d) => d.items).map((i) => `${i.task.id}@${i.date}`)).toEqual(['count@2026-11-18', 'after@2026-11-19', 'count@2026-11-19', 'count@2026-11-20']);
  });

  it('„Później” tygodniami, z pierwszym dniem tygodnia z ustawień', () => {
    const tasks = [task({ id: 'd2', dueDate: '2026-12-02' }), task({ id: 'd6', dueDate: '2026-12-06' }), task({ id: 'd7', dueDate: '2026-12-07' }), task({ id: 'jan', dueDate: '2027-01-05' })];
    const later = (first?: number) => selectUpcoming(tasks, { ...ctx, firstDayOfWeek: first }).later.map((w) => `${w.weekStart}:${w.items.map((i) => i.task.id).join(',')}`);
    expect(later()).toEqual(['2026-11-30:d2,d6', '2026-12-07:d7', '2027-01-04:jan']);
    expect(later(7)).toEqual(['2026-11-29:d2', '2026-12-06:d6,d7', '2027-01-03:jan']);
  });

  it('kolejność w dniu: z godziną najpierw, wirtualne za prawdziwymi', () => {
    const tasks = [
      task({ id: 'untimed', dueDate: '2026-11-20' }),
      task({ id: 'timed', dueDate: '2026-11-20', dueTime: '10:00' }),
      task({ id: 'series', dueDate: '2026-11-19', sortKey: '0000', recurrence: { mode: 'schedule', rrule: 'FREQ=DAILY', anchor: '2026-11-01' } }),
    ];
    expect(day(selectUpcoming(tasks, ctx), '2026-11-20')).toEqual(['timed', 'series*', 'untimed']);
  });
});

describe('filtry', () => {
  const tasks = [
    task({ id: 'a', tagIds: [TAG_A], dueDate: '2026-11-18', priority: 1 }),
    task({ id: 'ab', tagIds: [TAG_A, TAG_B], dueDate: '2026-11-10', dueTime: '09:00' }),
    task({ id: 'b', tagIds: [TAG_B], dueDate: '2026-11-25', status: 'waiting' }),
    task({ id: 'none', listId: INBOX }),
  ];
  const run = (q: FilterQuery) => ids(applyFilter(tasks, FilterQuery.parse(q), ctx.today));

  it('tagi: wszystkie / dowolny', () => {
    expect(run({ tags: { ids: [TAG_A, TAG_B], match: 'all' } })).toEqual(['ab']);
    expect(run({ tags: { ids: [TAG_A, TAG_B], match: 'any' } })).toEqual(['a', 'ab', 'b']);
  });

  it('„Telefony na dziś”: tag ∧ termin ≤ dziś (względnie, z zaległymi)', () => {
    expect(run({ tags: { ids: [TAG_A], match: 'any' }, due: { kind: 'range', to: { offsetDays: 0 } } })).toEqual(['a', 'ab']);
    expect(run({ due: { kind: 'range', from: { offsetDays: 1 }, to: '2026-12-31' } })).toEqual(['b']);
  });

  it('bez terminu, z godziną, priorytet, lista, status', () => {
    expect(run({ due: { kind: 'none' } })).toEqual(['none']);
    expect(run({ due: { kind: 'any' }, hasTime: false })).toEqual(['a', 'b']);
    expect(run({ hasTime: true })).toEqual(['ab']);
    expect(run({ priorities: [1, 2] })).toEqual(['a']);
    expect(run({ lists: [INBOX] })).toEqual(['none']);
    expect(run({ statuses: ['waiting'] })).toEqual(['b']);
    expect(run({})).toHaveLength(4);
  });

  it('widok filtra: tylko zadania otwarte z bieżącej przestrzeni, ukończone tylko z warunkiem statusu', () => {
    const all = [
      ...tasks,
      task({ id: 'done', status: 'done', completedAt: '2026-11-17T10:00:00Z' }),
      task({ id: 'habit', kind: 'habit' }),
      task({ id: 'w2', workspaceId: W2 }),
    ];
    const view = (q: FilterQuery, workspaceId?: string) => ids(selectFiltered(all, FilterQuery.parse(q), { ...ctx, workspaceId }));
    expect(view({}, W1)).toEqual(['a', 'ab', 'b', 'none']);
    expect(view({})).toEqual(['a', 'ab', 'b', 'none', 'w2']);
    expect(view({ statuses: ['done'] }, W1)).toEqual(['done']);
  });

  it('schemat odrzuca puste listy i obce wartości', () => {
    expect(FilterQuery.safeParse({ priorities: [] }).success).toBe(false);
    expect(FilterQuery.safeParse({ tags: { ids: ['x'], match: 'any' } }).success).toBe(false);
    expect(FilterQuery.safeParse({ due: { kind: 'range', to: '2026-02-30' } }).success).toBe(false);
  });
});

describe('sortowanie i grupowanie', () => {
  const tasks = [
    task({ id: 's1', priority: 3, dueDate: '2026-11-20', sortKey: '0030', createdAt: '2026-11-03T00:00:00Z', tagIds: [TAG_B] }),
    task({ id: 's2', priority: 1, dueDate: null, sortKey: '0010', createdAt: '2026-11-05T00:00:00Z', listId: INBOX }),
    task({ id: 's3', priority: 3, dueDate: '2026-11-19', dueTime: '12:00', sortKey: '0020', createdAt: '2026-11-04T00:00:00Z', tagIds: [TAG_A, TAG_B], status: 'in_progress' }),
    task({ id: 's4', priority: 4, dueDate: '2026-11-19', sortKey: '0040', createdAt: '2026-11-01T00:00:00Z' }),
  ];

  it('ręcznie, priorytet, termin, data dodania', () => {
    expect(ids(sortTasks(tasks, 'manual'))).toEqual(['s2', 's3', 's1', 's4']);
    expect(ids(sortTasks(tasks, 'priority'))).toEqual(['s2', 's3', 's1', 's4']);
    expect(ids(sortTasks(tasks, 'due'))).toEqual(['s3', 's4', 's1', 's2']);
    expect(ids(sortTasks(tasks, 'created'))).toEqual(['s2', 's3', 's1', 's4']);
    expect(ids(tasks)).toEqual(['s1', 's2', 's3', 's4']);
  });

  it('początek, nazwa A–Z i odwrócony kierunek (puste daty zawsze na końcu)', () => {
    const named = [
      task({ id: 'n1', title: 'żaba', startDate: '2026-11-10', dueDate: '2026-11-20', sortKey: '0010' }),
      task({ id: 'n2', title: 'Ala', startDate: null, dueDate: '2026-11-19', sortKey: '0020' }),
      task({ id: 'n3', title: 'ćma', startDate: '2026-11-05', dueDate: null, sortKey: '0030' }),
      task({ id: 'n4', title: 'bąk', startDate: '2026-11-05', dueDate: '2026-11-18', sortKey: '0040' }),
    ];
    expect(ids(sortTasks(named, 'title'))).toEqual(['n2', 'n4', 'n3', 'n1']);
    expect(ids(sortTasks(named, 'title', 'desc'))).toEqual(['n1', 'n3', 'n4', 'n2']);
    // Ten sam początek: wcześniejszy termin pierwszy, bez terminu dalej.
    expect(ids(sortTasks(named, 'start'))).toEqual(['n4', 'n3', 'n1', 'n2']);
    expect(ids(sortTasks(named, 'start', 'desc'))).toEqual(['n1', 'n4', 'n3', 'n2']);
    expect(ids(sortTasks(tasks, 'due', 'desc'))).toEqual(['s1', 's3', 's4', 's2']);
    expect(ids(sortTasks(tasks, 'created', 'desc'))).toEqual(['s4', 's1', 's3', 's2']);
    expect(ids(sortTasks(tasks, 'manual', 'desc'))).toEqual(ids(sortTasks(tasks, 'manual')));
  });

  it('sekcja widoku zbiorczego: domyślnie bez zmian, inne kryterium sortuje elementy', () => {
    const items = tasks.map((task) => ({ task, date: '2026-11-19' }));
    expect(sortSection(items, 'manual', 'asc', (i) => i.task)).toBe(items);
    expect(sortSection(items, 'due', 'desc', (i) => i.task).map((i) => i.task.id)).toEqual(['s1', 's3', 's4', 's2']);
  });

  it('klik w nagłówek kolumny: rosnąco → malejąco → ręcznie', () => {
    expect(headerSortPatch({}, 'due')).toEqual({ sortBy: 'due', sortDir: undefined });
    expect(headerSortPatch({ sortBy: 'due' }, 'due')).toEqual({ sortBy: 'due', sortDir: 'desc' });
    expect(headerSortPatch({ sortBy: 'due', sortDir: 'desc' }, 'due')).toEqual({ sortBy: undefined, sortDir: undefined });
    expect(headerSortPatch({ sortBy: 'due', sortDir: 'desc' }, 'title')).toEqual({ sortBy: 'title', sortDir: undefined });
  });

  const groups = (g: ReturnType<typeof groupTasks>) => g.map((x) => `${x.label}:${ids(x.tasks).join(',')}`);

  it('priorytet, status, data', () => {
    expect(groups(groupTasks(tasks, 'priority'))).toEqual(['Krytyczny:s2', 'Średni:s1,s3', 'Niski:s4']);
    expect(groups(groupTasks(tasks, 'status'))).toEqual(['Do zrobienia:s1,s2,s4', 'W trakcie:s3']);
    expect(groups(groupTasks(tasks, 'date'))).toEqual(['czwartek, 19 listopada:s3,s4', 'piątek, 20 listopada:s1', 'Bez terminu:s2']);
    expect(groupTasks(tasks, 'none')).toHaveLength(1);
  });

  it('tagi (zadanie w każdej swojej grupie) i listy z nazwami', () => {
    const tags = [
      { id: TAG_B, name: 'dom', sortKey: '0010' },
      { id: TAG_A, name: 'telefon', sortKey: '0020' },
    ];
    expect(groups(groupTasks(tasks, 'tag', { tags }))).toEqual(['dom:s1,s3', 'telefon:s3', 'Bez tagu:s2,s4']);
    const lists = [
      { id: INBOX, name: 'Inbox', sortKey: '0000' },
      { id: LIST, name: 'Dom', sortKey: '0010' },
    ];
    expect(groups(groupTasks(tasks, 'list', { lists }))).toEqual(['Inbox:s2', 'Dom:s1,s3,s4']);
  });
});

describe('drzewo podzadań', () => {
  const tasks = [
    task({ id: 'root', sortKey: '0010' }),
    task({ id: 'c2', parentId: 'root', sortKey: '0020', status: 'done' }),
    task({ id: 'c1', parentId: 'root', sortKey: '0010' }),
    task({ id: 'c3', parentId: 'root', sortKey: '0030', status: 'cancelled' }),
    task({ id: 'g1', parentId: 'c1', sortKey: '0010' }),
    task({ id: 'orphan', parentId: 'missing', sortKey: '0005' }),
  ];

  it('kolejność ręczna, głębokość, sieroty jako korzenie', () => {
    const tree = buildTree(tasks);
    expect(flattenTree(tree).map((n) => `${'  '.repeat(n.depth)}${n.task.id}`)).toEqual(['orphan', 'root', '  c1', '    g1', '  c2', '  c3']);
    expect(flattenTree(tree, new Set(['c1'])).map((n) => n.task.id)).toEqual(['orphan', 'root', 'c1', 'c2', 'c3']);
  });

  it('postęp bez anulowanych', () => {
    const root = buildTree(tasks).find((n) => n.task.id === 'root')!;
    expect(progress(root)).toEqual({ done: 1, total: 2 });
  });
});

describe('wydajność', () => {
  it('Dziś i Nadchodzące na 2 000 zadań (200 serii) < 50 ms', () => {
    const many = Array.from({ length: 2000 }, (_, i) =>
      task({
        id: `p${i}`,
        dueDate: i % 3 ? `2026-${String(10 + (i % 3)).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}` : null,
        recurrence: i % 10 === 0 ? { mode: 'schedule', rrule: 'FREQ=WEEKLY;BYDAY=MO,TH', anchor: '2025-01-06' } : null,
        sortKey: String(i).padStart(4, '0'),
      }),
    );
    const start = performance.now();
    selectToday(many, ctx);
    selectUpcoming(many, ctx);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe('filtr po odpowiedzialnym', () => {
  const ANNA = '0190a000-0000-7000-8000-0000000000c1';
  const PIOTR = '0190a000-0000-7000-8000-0000000000c2';
  const tasks = [task({ id: 'a', assigneeId: ANNA }), task({ id: 'p', assigneeId: PIOTR }), task({ id: 't', assigneeId: null }), task({ id: 'u' })];
  const run = (q: FilterQuery) => applyFilter(tasks, FilterQuery.parse(q), '2026-11-18').map((t) => t.id);

  it('osoba, twórca (brak odpowiedzialnego) albo kilka naraz', () => {
    expect(run({ assignees: [ANNA] })).toEqual(['a']);
    expect(run({ assignees: [ASSIGNEE_CREATOR] })).toEqual(['t', 'u']);
    expect(run({ assignees: [PIOTR, ASSIGNEE_CREATOR] })).toEqual(['p', 't', 'u']);
    expect(FilterQuery.safeParse({ assignees: ['ktoś'] }).success).toBe(false);
  });

  it('chip z nazwami', () => {
    expect(filterChips({ assignees: [ASSIGNEE_CREATOR, ANNA] }, { assignees: new Map([[ANNA, 'Anna Nowak']]) })[0]).toEqual({ field: 'assignees', label: 'Odpowiedzialny: twórca zadania, Anna Nowak' });
  });
});

describe('chipy filtrów', () => {
  it('opis warunków i gotowe zakresy terminu', () => {
    const query = {
      tags: { ids: ['0190a000-0000-7000-8000-000000000001', '0190a000-0000-7000-8000-000000000002'], match: 'all' as const },
      priorities: [1, 2] as (1 | 2)[],
      statuses: ['waiting' as const],
      due: DUE_PRESETS.today.due,
      hasTime: true,
    };
    const tags = new Map([
      ['0190a000-0000-7000-8000-000000000001', 'telefon'],
      ['0190a000-0000-7000-8000-000000000002', 'praca'],
    ]);
    expect(filterChips(query, { tags }).map((c) => c.label)).toEqual([
      'Wszystkie tagi: telefon, praca',
      'Priorytet: krytyczny, wysoki',
      'Status: oczekuje',
      'Termin: Do dziś',
      'Z godziną',
    ]);
    expect(filterChips({ due: { kind: 'range', from: { offsetDays: 2 }, to: '2026-12-24' } })[0]!.label).toBe('Termin: od dziś + 2 do 24 gru');
    expect(duePreset(DUE_PRESETS.week.due)).toBe('week');
    expect(isEmptyFilter({})).toBe(true);
    expect(isEmptyFilter({ hasTime: false })).toBe(false);
    expect(FilterQuery.safeParse(DUE_PRESETS.overdue).success).toBe(true);
  });
});

describe('filtr „Dokumenty” (M23)', () => {
  const a = task({ id: 'a' });
  const b = task({ id: 'b' });
  const c = task({ id: 'c' });
  const cache = new WeakMap<ViewTask, ViewTask>();
  const info = new Map([
    ['a', { linked: 2, missing: 1 }],
    ['b', { linked: 1, missing: 0 }],
  ]);

  it('missing / any / none po `docs`, chip i pusty filtr', () => {
    const tasks = withDocInfo([a, b, c], info, cache);
    expect(ids(applyFilter(tasks, { documents: 'missing' }, ctx.today))).toEqual(['a']);
    expect(ids(applyFilter(tasks, { documents: 'any' }, ctx.today))).toEqual(['a', 'b']);
    expect(ids(applyFilter(tasks, { documents: 'none' }, ctx.today))).toEqual(['c']);
    expect(filterChips({ documents: 'missing' })).toEqual([{ field: 'documents', label: 'Dokumenty: brakuje dokumentu' }]);
    expect(isEmptyFilter({ documents: 'any' })).toBe(false);
    expect(FilterQuery.parse({ documents: 'none' })).toEqual({ documents: 'none' });
  });

  it('withDocInfo: zadania bez dokumentów zostają tymi samymi obiektami, kopie z tymi samymi liczbami też', () => {
    const first = withDocInfo([a, b, c], info, cache);
    const again = withDocInfo([a, b, c], new Map(info), cache);
    expect(first[2]).toBe(c);
    expect(again[0]).toBe(first[0]);
    expect(first[0]!.docs).toEqual({ linked: 2, missing: 1 });
    const changed = withDocInfo([a, b, c], new Map([['a', { linked: 2, missing: 0 }]]), cache);
    expect(changed[0]).not.toBe(first[0]);
    expect(changed[1]).toBe(b);
    const empty = [a, b, c];
    expect(withDocInfo(empty, new Map(), cache)).toBe(empty);
  });
});
