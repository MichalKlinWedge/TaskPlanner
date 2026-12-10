/**
 * Widoki list (SPECYFIKACJA M9, M4, §7.1): funkcje czyste na tablicy zadań-kandydatów. Lokalna baza
 * dostarcza wiersze (bez usuniętych), tu zapadają reguły: sekcje „Dziś”, dni „Nadchodzące”
 * z wirtualnymi wystąpieniami serii, filtry, sortowanie, grupowanie i drzewo podzadań. Te same
 * funkcje liczą liczniki paska bocznego, widżety i kolejkę przeglądu — web i telefon nie mają
 * własnych wersji tych reguł.
 */
import { z } from 'zod';

import { addDays, localDateAt, parseLocalDateTime, weekStart } from './dates.ts';
import type { HabitSettings } from './habits.ts';
import { PRIORITY, TASK_STATUS, VIEW_SECTION } from './labels.ts';
import { compareText, dayLabel, shortDate } from './format.ts';
import { occurrences, type Recurrence } from './recurrence.ts';
import { LocalDate, Priority, TaskStatus, type ListKind, type LocalTime } from './schemas/primitives.ts';

/** Zadanie w postaci, na której liczą widoki (kolumny `tasks` + identyfikatory tagów). */
export interface ViewTask {
  id: string;
  /** Przestrzeń (`scope_id` zadania). */
  workspaceId: string;
  listId: string;
  parentId: string | null;
  kind: 'task' | 'habit';
  title: string;
  status: TaskStatus;
  priority: Priority;
  startDate: LocalDate | null;
  dueDate: LocalDate | null;
  dueTime: LocalTime | null;
  durationMin: number | null;
  /** Czy zadanie ma niepusty opis (kolumna „Opis”); brak = nie wiadomo / nie. */
  hasDescription?: boolean;
  recurrence: Recurrence | null;
  habit: HabitSettings | null;
  /** `timestamptz` (ISO). */
  completedAt: string | null;
  /** `timestamptz` (ISO). */
  createdAt: string;
  sortKey: string;
  /** Kolejność na tablicy kanbanu z kilku list (D15); brak = kolejność automatyczna. */
  boardSortKey?: string | null;
  tagIds: readonly string[];
  /** Ile razy termin przesunięto na później (przegląd oznacza ≥ 3 do decyzji). */
  postponeCount: number;
  /** Ostatnia zmiana statusu (czas z `field_clock.status`) — do „Oczekuje > 7 dni”. */
  statusChangedAt?: string | null;
  /** Odpowiedzialny (`collaborators.id`); brak / `null` = twórca zadania. */
  assigneeId?: string | null;
  /** Własna kolumna tablicy listy; brak / `null` / nieznane id = „Do przypisania”. */
  boardColumnId?: string | null;
  /** Komórka w widoku „Karteczki”; brak / `null` = pasek „Do ułożenia”. */
  canvasPos?: { col: number; row: number } | null;
  /** „Wynika z” w widoku „Karteczki”: id zadań-źródeł (`tasks.derived_from`); brak / `null` = brak. */
  derivedFrom?: readonly string[] | null;
  /**
   * Dokumenty projektu (M23): powiązania i brakujące „wymaga” — dokłada aplikacja z osobnego zapytania
   * (`withDocInfo`), bo dokumenty zmieniają się niezależnie od zadań; brak = bez powiązań.
   */
  docs?: TaskDocInfo;
}

/** Dokumenty zadania: liczba powiązań (każda rola) i brakujących dokumentów (core `documentGate`). */
export interface TaskDocInfo {
  linked: number;
  missing: number;
}

/**
 * Zadania z dołożonym `docs` (filtr „Dokumenty”, znacznik 📄). Zadanie bez zmiany zostaje tym samym obiektem
 * (`cache` trzyma kopie z dokumentami), więc widoki nie liczą wszystkiego od nowa; bez żadnych powiązań — ta sama tablica.
 */
export function withDocInfo(tasks: ViewTask[], info: ReadonlyMap<string, TaskDocInfo>, cache: WeakMap<ViewTask, ViewTask>): ViewTask[] {
  if (!info.size) return tasks;
  let changed = false;
  const out = tasks.map((t) => {
    const docs = info.get(t.id);
    if (!docs) return t;
    const prev = cache.get(t);
    changed = true;
    if (prev?.docs && prev.docs.linked === docs.linked && prev.docs.missing === docs.missing) return prev;
    const next = { ...t, docs };
    cache.set(t, next);
    return next;
  });
  return changed ? out : tasks;
}

export interface ViewContext {
  today: LocalDate;
  /** Strefa do dnia ukończenia; brak = strefa urządzenia. */
  timeZone?: string;
  /** Tryb jednej przestrzeni (M2); brak / `null` = „Wszystkie”. */
  workspaceId?: string | null;
  /** Pierwszy dzień tygodnia z ustawień (1 = poniedziałek … 7 = niedziela). */
  firstDayOfWeek?: number;
}

/** Pokazywanie ukończonych (M9): ukryte / ukończone dziś / wszystkie. */
export const CompletedMode = z.enum(['hidden', 'today', 'all']);
export type CompletedMode = z.infer<typeof CompletedMode>;

export const isOpen = (task: Pick<ViewTask, 'status'>): boolean => task.status !== 'done' && task.status !== 'cancelled';

const inWorkspace = (ctx: ViewContext) => (task: ViewTask) => !ctx.workspaceId || task.workspaceId === ctx.workspaceId;

/**
 * Czy zadanie zamknięto dziś (w strefie `ctx`). Data z zapisu chwili różni się od lokalnej najwyżej
 * o dobę w każdą stronę (strefy od −12 do +14 h), więc odległe daty odpadają bez `Intl` — przy
 * 10 000 zadań `formatToParts` dla każdego zamkniętego kosztowało ~40 ms na przeliczenie „Dziś”.
 */
function completedToday(ctx: ViewContext): (task: ViewTask) => boolean {
  const from = addDays(ctx.today, -2);
  const to = addDays(ctx.today, 2);
  return (task) => {
    if (!task.completedAt) return false;
    const day = task.completedAt.slice(0, 10);
    return day >= from && day <= to && localDateAt(task.completedAt, ctx.timeZone) === ctx.today;
  };
}

/** Widoczność zamkniętych zadań; otwarte przechodzą zawsze. */
export function withCompleted(tasks: readonly ViewTask[], mode: CompletedMode, ctx: ViewContext): ViewTask[] {
  if (mode === 'all') return [...tasks];
  const doneToday = completedToday(ctx);
  return tasks.filter((t) => isOpen(t) || (mode === 'today' && doneToday(t)));
}

// ── Kolejność ────────────────────────────────────────────────────────────────────────────────

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byManual = (a: ViewTask, b: ViewTask) => byText(a.sortKey, b.sortKey) || byText(a.id, b.id);
/** Brak wartości na końcu. */
const nullsLast = <T extends string>(a: T | null, b: T | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : byText(a, b));

/** Kolejność w obrębie dnia (M9): najpierw z godziną według godziny, potem bez godziny według kolejności ręcznej. */
export const byDayOrder = (a: ViewTask, b: ViewTask): number => nullsLast(a.dueTime, b.dueTime) || byManual(a, b);

/** Zaległe z wcześniejszych dni: od najstarszego, w obrębie dnia według priorytetu. */
const byOverdue = (a: ViewTask, b: ViewTask): number => byText(a.dueDate!, b.dueDate!) || a.priority - b.priority || byDayOrder(a, b);

export const SortBy = z.enum(['manual', 'priority', 'due', 'start', 'title', 'created']);
export type SortBy = z.infer<typeof SortBy>;

/** Kierunek sortowania: `asc` = domyślny dla kryterium, `desc` = odwrócony (bez wpływu na „Ręcznie”). */
export const SortDir = z.enum(['asc', 'desc']);
export type SortDir = z.infer<typeof SortDir>;

/** Jak `nullsLast`, ale z kierunkiem: puste zawsze na końcu, także po odwróceniu. */
const nullsLastDir = <T extends string>(a: T | null, b: T | null, d: number) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : d * byText(a, b));

/** `d` = 1 (domyślnie) albo −1 (odwrócone); odwraca się tylko główne kryterium, remisy zostają stałe. */
const COMPARE: Record<SortBy, (a: ViewTask, b: ViewTask, d: number) => number> = {
  manual: byManual,
  priority: (a, b, d) => d * (a.priority - b.priority) || nullsLast(a.dueDate, b.dueDate) || byDayOrder(a, b),
  due: (a, b, d) => nullsLastDir(a.dueDate, b.dueDate, d) || nullsLastDir(a.dueTime, b.dueTime, d) || a.priority - b.priority || byManual(a, b),
  start: (a, b, d) => nullsLastDir(a.startDate, b.startDate, d) || nullsLast(a.dueDate, b.dueDate) || byDayOrder(a, b),
  title: (a, b, d) => d * compareText(a.title, b.title) || byManual(a, b),
  // Najnowsze na górze.
  created: (a, b, d) => d * byText(b.createdAt, a.createdAt) || byManual(a, b),
};

/**
 * Sortowanie widoku listy (M9): ręczne / priorytet / termin / początek / nazwa (A–Z, polski porządek) /
 * data dodania; `desc` odwraca kierunek (zadania bez daty zostają na końcu). Nie zmienia wejścia.
 */
export const sortTasks = (tasks: readonly ViewTask[], by: SortBy, dir: SortDir = 'asc'): ViewTask[] => {
  const d = dir === 'desc' ? -1 : 1;
  return [...tasks].sort((a, b) => COMPARE[by](a, b, d));
};

/**
 * Sortowanie sekcji widoku zbiorczego (Inbox, dzień „Dziś” / „Nadchodzących”): `manual` = kolejność
 * widoku bez zmian (z `selectToday` / `selectUpcoming`), inne jak `sortTasks`. `task` wyciąga zadanie z elementu.
 */
export function sortSection<T>(items: readonly T[], by: SortBy, dir: SortDir, task: (item: T) => ViewTask): readonly T[] {
  if (by === 'manual') return items;
  const d = dir === 'desc' ? -1 : 1;
  return [...items].sort((a, b) => COMPARE[by](task(a), task(b), d));
}

/** Kolumny nagłówka listy, po których da się sortować kliknięciem (`title` = „Zadanie”). */
export const HEADER_SORT: Readonly<Record<string, SortBy>> = { title: 'title', start: 'start', due: 'due' };

/**
 * Klik w nagłówek kolumny: inne kryterium → to kryterium rosnąco, rosnąco → malejąco, malejąco → „Ręcznie”.
 * Wynik = łatka `view_prefs` (`undefined` usuwa pole).
 */
export function headerSortPatch(current: { sortBy?: SortBy; sortDir?: SortDir }, by: SortBy): { sortBy: SortBy | undefined; sortDir: SortDir | undefined } {
  if ((current.sortBy ?? 'manual') !== by) return { sortBy: by, sortDir: undefined };
  return current.sortDir === 'desc' ? { sortBy: undefined, sortDir: undefined } : { sortBy: by, sortDir: 'desc' };
}

// ── Godzina minęła ───────────────────────────────────────────────────────────────────────────

const toMinutes = (time: LocalTime): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * Ile minut temu minęła godzina dzisiejszego otwartego zadania (0 = nie minęła). `now` — zegar ścienny
 * `RRRR-MM-DDTGG:MM` (`localDateTimeAt`). Zadanie z czasem trwania jest po czasie od końca bloku:
 * 12:00 na godzinę o 12:30 jeszcze trwa. Wcześniejsze dni wyróżnia sama data („Zaległe”).
 */
export function minutesLate(task: Pick<ViewTask, 'kind' | 'status' | 'dueDate' | 'dueTime' | 'durationMin'>, now: string): number {
  if (task.kind !== 'task' || !task.dueTime || !isOpen(task)) return 0;
  const { date, time } = parseLocalDateTime(now);
  if (task.dueDate !== date) return 0;
  return Math.max(0, toMinutes(time) - toMinutes(task.dueTime) - (task.durationMin ?? 0));
}

// ── Inbox i Dziś ─────────────────────────────────────────────────────────────────────────────

/** Otwarte zadania list `inbox` (bieżącej przestrzeni albo wszystkich), w kolejności ręcznej. */
export function selectInbox(tasks: readonly ViewTask[], inboxListIds: ReadonlySet<string>, ctx: ViewContext): ViewTask[] {
  return tasks.filter((t) => t.kind === 'task' && isOpen(t) && inboxListIds.has(t.listId) && inWorkspace(ctx)(t)).sort(byManual);
}

/**
 * Otwarte zadania z powtarzaniem (seria, nie nawyk) dla sekcji „Zadania z powtarzaniem” w „Cykliczne”:
 * według najbliższego wystąpienia (`due_date` serii), bez terminu na końcu.
 */
export function selectSeries(tasks: readonly ViewTask[], ctx: ViewContext): ViewTask[] {
  return tasks.filter((t) => t.kind === 'task' && t.recurrence !== null && isOpen(t) && inWorkspace(ctx)(t)).sort((a, b) => COMPARE.due(a, b, 1));
}

/** Czy nawyk ma dziś okres do odhaczenia: wystąpienie reguły albo trwająca seria z celem „N razy”. */
export function habitDueOn(task: Pick<ViewTask, 'recurrence' | 'habit'>, date: LocalDate): boolean {
  const rec = task.recurrence;
  if (rec?.mode !== 'schedule' || rec.anchor > date) return false;
  if (task.habit?.goal) return occurrences(rec, { from: date, limit: 1 }).length > 0;
  return occurrences(rec, { from: date, to: date, limit: 1 }).length > 0;
}

export interface TodayView {
  /** `due_date` < dziś, od najstarszego. */
  overdue: ViewTask[];
  /** `due_date` = dziś: z godziną według godziny, potem bez godziny według kolejności ręcznej. */
  today: ViewTask[];
  /** Zakres `start_date`–`due_date` obejmuje dziś, a termin jest później. */
  ongoing: ViewTask[];
  /** Nawyki z okresem na dziś (stan odhaczenia liczy `habits.ts`). */
  habits: ViewTask[];
  /** Zamknięte dziś (gdy `completed` ≠ `hidden`). */
  done: ViewTask[];
}

/** „Dziś” (M9). Seria cykliczna ma jeden wiersz — zaległa seria jest jednym zaległym zadaniem. */
export function selectToday(tasks: readonly ViewTask[], ctx: ViewContext, { completed = 'today' }: { completed?: CompletedMode } = {}): TodayView {
  const view: TodayView = { overdue: [], today: [], ongoing: [], habits: [], done: [] };
  const { today } = ctx;
  const doneToday = completedToday(ctx);
  for (const t of tasks) {
    if (!inWorkspace(ctx)(t)) continue;
    if (t.kind === 'habit') {
      if (isOpen(t) && habitDueOn(t, today)) view.habits.push(t);
      continue;
    }
    if (!isOpen(t)) {
      if (completed !== 'hidden' && doneToday(t)) view.done.push(t);
      continue;
    }
    if (!t.dueDate) continue;
    if (t.dueDate < today) view.overdue.push(t);
    else if (t.dueDate === today) view.today.push(t);
    else if (t.startDate && t.startDate <= today) view.ongoing.push(t);
  }
  view.overdue.sort(byOverdue);
  view.today.sort(byDayOrder);
  view.ongoing.sort((a, b) => byText(a.dueDate!, b.dueDate!) || byManual(a, b));
  view.habits.sort(byDayOrder);
  view.done.sort((a, b) => byText(b.completedAt ?? '', a.completedAt ?? ''));
  return view;
}

export interface TomorrowView {
  /** `due_date` = jutro: z godziną według godziny, potem bez godziny według kolejności ręcznej. */
  tomorrow: ViewTask[];
  /** Zakres `start_date`–`due_date` obejmuje jutro, a termin jest później. */
  ongoing: ViewTask[];
  /** Nawyki z okresem na jutro. */
  habits: ViewTask[];
}

/** „Jutro”: to, co „Dziś” pokaże jutro, bez zaległych i ukończonych. */
export function selectTomorrow(tasks: readonly ViewTask[], ctx: ViewContext): TomorrowView {
  const { today, ongoing, habits } = selectToday(tasks, { ...ctx, today: addDays(ctx.today, 1) }, { completed: 'hidden' });
  return { tomorrow: today, ongoing, habits };
}

// ── Zaległe ──────────────────────────────────────────────────────────────────────────────────

export interface OverdueView {
  /** Termin dziś, a godzina minęła (`minutesLate`) — według godziny. */
  today: ViewTask[];
  /** `due_date` < dziś, od najstarszego. */
  earlier: ViewTask[];
}

/**
 * „Zaległe”: otwarte zadania po terminie — z wcześniejszych dni i dzisiejsze, których godzina minęła.
 * `now` — zegar ścienny jak w `minutesLate`. Dzisiejsze bez godziny czekają do końca dnia; nawyki odpadają.
 */
export function selectOverdue(tasks: readonly ViewTask[], ctx: ViewContext, now: string): OverdueView {
  const view: OverdueView = { today: [], earlier: [] };
  for (const t of tasks) {
    if (!t.dueDate || t.dueDate > ctx.today || t.kind !== 'task' || !isOpen(t) || !inWorkspace(ctx)(t)) continue;
    if (t.dueDate < ctx.today) view.earlier.push(t);
    else if (minutesLate(t, now) > 0) view.today.push(t);
  }
  view.today.sort(byDayOrder);
  view.earlier.sort(byOverdue);
  return view;
}

// ── Bez terminu ──────────────────────────────────────────────────────────────────────────────

/**
 * „Bez terminu”: otwarte zadania bez `due_date` do przejrzenia i zaplanowania — od najwyższego priorytetu,
 * potem kolejność ręczna. Podzadanie odpada, gdy przodek ma termin (jest planowane razem z nim) albo sam
 * jest otwarty bez terminu (wiersz przodka reprezentuje całe poddrzewo); zostaje pod zamkniętym przodkiem.
 * Bez nawyków i serii (seria bez terminu się nie powtarza). `hiddenLists` — listy odznaczone w filtrze
 * „Listy” widoku (`settings.views.undated.hiddenLists`); nowa lista jest więc widoczna od razu.
 */
export function selectUndated(tasks: readonly ViewTask[], ctx: ViewContext, hiddenLists?: readonly string[]): ViewTask[] {
  const hidden = new Set(hiddenLists);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const covered = (t: ViewTask): boolean => {
    const seen = new Set<string>();
    for (let p = t.parentId ? byId.get(t.parentId) : undefined; p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : undefined) {
      if (p.dueDate || isOpen(p)) return true;
      seen.add(p.id);
    }
    return false;
  };
  return tasks
    .filter((t) => !t.dueDate && t.kind === 'task' && !t.recurrence && isOpen(t) && inWorkspace(ctx)(t) && !hidden.has(t.listId) && !covered(t))
    .sort((a, b) => a.priority - b.priority || byManual(a, b));
}

export interface UndatedSection {
  /** Id listy; `none` = lista spoza `lists` (np. zarchiwizowana). */
  key: string;
  title: string;
  tasks: ViewTask[];
}

type UndatedLookup = {
  lists: readonly { id: string; workspaceId: string; kind: ListKind; name: string; sortKey: string }[];
  workspaces: readonly { id: string; name: string; sortKey: string }[];
};

/**
 * Klucze sekcji (id list, `none` = lista spoza `lists`) w kolejności widoku z tytułami: przestrzenie po kolei,
 * w każdej najpierw Inbox, potem listy po `sortKey`; przy kilku przestrzeniach tytuł ma też nazwę przestrzeni.
 */
function listSections(keys: Iterable<string>, lookup: UndatedLookup): { key: string; title: string }[] {
  const lists = new Map(lookup.lists.map((l) => [l.id, l]));
  const workspaces = new Map(lookup.workspaces.map((w) => [w.id, w]));
  const all = [...new Set(keys)];
  const shownSpaces = new Set(all.map((k) => lists.get(k)?.workspaceId).filter(Boolean));
  const rank = (key: string) => {
    const l = lists.get(key);
    return l ? `${workspaces.get(l.workspaceId)?.sortKey ?? '￾'}\u0000${l.kind === 'inbox' ? '0' : '1'}${l.sortKey}` : '￿';
  };
  return all
    .sort((a, b) => byText(rank(a), rank(b)) || byText(a, b))
    .map((key) => {
      const l = lists.get(key);
      const name = !l ? VIEW_SECTION.noList : l.kind === 'inbox' ? 'Inbox' : l.name;
      const space = l && shownSpaces.size > 1 ? workspaces.get(l.workspaceId)?.name : undefined;
      return { key, title: space ? `${name} · ${space}` : name };
    });
}

/**
 * Zadania „Bez terminu” w sekcjach list: przestrzenie po kolei, w każdej najpierw Inbox, potem listy po
 * `sortKey`; kolejność zadań = kolejność wejścia. Przy kilku przestrzeniach w widoku tytuł ma też nazwę przestrzeni.
 */
export function undatedSections(tasks: readonly ViewTask[], lookup: UndatedLookup): UndatedSection[] {
  const lists = new Set(lookup.lists.map((l) => l.id));
  const groups = new Map<string, ViewTask[]>();
  for (const t of tasks) {
    const key = lists.has(t.listId) ? t.listId : 'none';
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return listSections(groups.keys(), lookup).map(({ key, title }) => ({ key, title, tasks: groups.get(key)! }));
}

export interface UndatedListChoice {
  /** Id listy. */
  id: string;
  title: string;
  /** Zadania bez terminu na liście (bez filtra list). */
  count: number;
  hidden: boolean;
}

/**
 * Wybór filtra „Listy” w „Bez terminu”: listy z zadaniami bez terminu (`undated` = `selectUndated` bez
 * `hiddenLists`) oraz ukryte listy przestrzeni widoku (żeby dało się je przywrócić), w kolejności sekcji.
 * Sekcji „Bez listy” (zarchiwizowane / nieznane listy) się nie ukrywa.
 */
export function undatedListChoices(undated: readonly ViewTask[], lookup: UndatedLookup, ctx: Pick<ViewContext, 'workspaceId'>, hiddenLists: readonly string[] = []): UndatedListChoice[] {
  const lists = new Map(lookup.lists.map((l) => [l.id, l]));
  const counts = new Map<string, number>();
  for (const t of undated) if (lists.has(t.listId)) counts.set(t.listId, (counts.get(t.listId) ?? 0) + 1);
  const hidden = new Set(hiddenLists.filter((id) => lists.has(id) && (!ctx.workspaceId || lists.get(id)!.workspaceId === ctx.workspaceId)));
  return listSections([...counts.keys(), ...hidden], lookup).map(({ key, title }) => ({ id: key, title, count: counts.get(key) ?? 0, hidden: hidden.has(key) }));
}

/** Opis filtra „Listy” na przycisku: „wszystkie”, nazwa jedynej widocznej albo „N z M”. */
export function undatedListsLabel(choices: readonly UndatedListChoice[]): string {
  const shown = choices.filter((c) => !c.hidden);
  if (shown.length === choices.length) return 'wszystkie';
  if (!shown.length) return 'żadna';
  if (shown.length === 1) return shown[0]!.title;
  return `${shown.length} z ${choices.length}`;
}

// ── Nadchodzące ──────────────────────────────────────────────────────────────────────────────

export interface UpcomingItem {
  task: ViewTask;
  date: LocalDate;
  /** Przyszłe wystąpienie serii: tylko do odczytu, klik otwiera serię (M7). */
  virtual: boolean;
}

export interface UpcomingView {
  days: { date: LocalDate; items: UpcomingItem[] }[];
  /** Po oknie dni — tygodniami (od pierwszego dnia tygodnia z ustawień), bez wirtualnych wystąpień. */
  later: { weekStart: LocalDate; items: UpcomingItem[] }[];
}

const byItem = (a: UpcomingItem, b: UpcomingItem) => byText(a.date, b.date) || byDayOrder(a.task, b.task) || Number(a.virtual) - Number(b.virtual);

/**
 * „Nadchodzące” (M9): `days` dni od dziś, każdy dzień osobno (także pusty), potem „Później”.
 * Zaległe są w „Dziś”, nie tutaj. Wirtualne wystąpienia serii według harmonogramu zaczynają się
 * po późniejszej z dat: bieżący termin, dziś — tak jak `nextDue` przesuwa serię po ukończeniu.
 */
export function selectUpcoming(tasks: readonly ViewTask[], ctx: ViewContext, { days = 14 }: { days?: number } = {}): UpcomingView {
  const { today } = ctx;
  const last = addDays(today, days - 1);
  const byDay = new Map<LocalDate, UpcomingItem[]>();
  for (let d = today; d <= last; d = addDays(d, 1)) byDay.set(d, []);
  const later = new Map<LocalDate, UpcomingItem[]>();

  for (const task of tasks) {
    if (task.kind !== 'task' || !isOpen(task) || !task.dueDate || !inWorkspace(ctx)(task)) continue;
    if (task.dueDate >= today) {
      const item = { task, date: task.dueDate, virtual: false };
      if (task.dueDate <= last) byDay.get(task.dueDate)!.push(item);
      else {
        const week = weekStart(task.dueDate, ctx.firstDayOfWeek);
        later.set(week, [...(later.get(week) ?? []), item]);
      }
    }
    if (task.recurrence?.mode === 'schedule') {
      const from = addDays(task.dueDate > today ? task.dueDate : today, 1);
      for (const date of occurrences(task.recurrence, { from, to: last, limit: days })) byDay.get(date)!.push({ task, date, virtual: true });
    }
  }
  return {
    days: [...byDay].map(([date, items]) => ({ date, items: items.sort(byItem) })),
    later: [...later].sort(([a], [b]) => byText(a, b)).map(([weekStart, items]) => ({ weekStart, items: items.sort(byItem) })),
  };
}

// ── Filtry ───────────────────────────────────────────────────────────────────────────────────

/** Data w filtrze zapisanym: konkretna albo względem dnia oglądania (0 = dziś, 1 = jutro). */
export const RelativeDate = z.union([LocalDate, z.object({ offsetDays: z.number().int().min(-3660).max(3660) })]);
export type RelativeDate = z.infer<typeof RelativeDate>;

const ids = z.array(z.uuid()).min(1);

/** Odpowiedzialny w filtrze: id współpracownika albo `creator` — zadania bez wskazanej osoby (twórca). */
export const ASSIGNEE_CREATOR = 'creator';
export const ASSIGNEE_CREATOR_LABEL = 'Twórca zadania';

/** Definicja filtra (M4, `saved_filters.query`): warunki łączone przez „i”; brak pola = bez warunku. */
export const FilterQuery = z.object({
  tags: z.object({ ids, match: z.enum(['all', 'any']) }).optional(),
  priorities: z.array(Priority).min(1).optional(),
  lists: ids.optional(),
  workspaces: ids.optional(),
  statuses: z.array(TaskStatus).min(1).optional(),
  /** Odpowiedzialny (v1.x): id współpracowników i/lub `creator`. */
  assignees: z.array(z.union([z.literal(ASSIGNEE_CREATOR), z.uuid()])).min(1).optional(),
  due: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('none') }),
      z.object({ kind: z.literal('any') }),
      z.object({ kind: z.literal('range'), from: RelativeDate.optional(), to: RelativeDate.optional() }),
    ])
    .optional(),
  /** `true` = tylko z godziną, `false` = tylko całodniowe. */
  hasTime: z.boolean().optional(),
  /** Dokumenty projektu (M23): `missing` = brakuje wymaganego, `any` = powiązane z dowolnym, `none` = bez dokumentów. */
  documents: z.enum(['missing', 'any', 'none']).optional(),
});
export type FilterQuery = z.infer<typeof FilterQuery>;

export const resolveDate = (date: RelativeDate, today: LocalDate): LocalDate => (typeof date === 'string' ? date : addDays(today, date.offsetDays));

/** Predykat filtra — do `tasks.filter(...)` i liczników zapisanych filtrów. */
export function matchesFilter(query: FilterQuery, today: LocalDate): (task: ViewTask) => boolean {
  const tagIds = query.tags && new Set(query.tags.ids);
  const due = query.due;
  const from = due?.kind === 'range' && due.from ? resolveDate(due.from, today) : null;
  const to = due?.kind === 'range' && due.to ? resolveDate(due.to, today) : null;
  return (t) => {
    if (tagIds && query.tags) {
      const hits = t.tagIds.filter((id) => tagIds.has(id)).length;
      if (query.tags.match === 'all' ? hits < tagIds.size : hits === 0) return false;
    }
    if (query.priorities && !query.priorities.includes(t.priority)) return false;
    if (query.lists && !query.lists.includes(t.listId)) return false;
    if (query.workspaces && !query.workspaces.includes(t.workspaceId)) return false;
    if (query.statuses && !query.statuses.includes(t.status)) return false;
    if (query.assignees && !query.assignees.includes(t.assigneeId ?? ASSIGNEE_CREATOR)) return false;
    if (due?.kind === 'none' && t.dueDate) return false;
    if (due?.kind === 'any' && !t.dueDate) return false;
    if (due?.kind === 'range' && (!t.dueDate || (from && t.dueDate < from) || (to && t.dueDate > to))) return false;
    if (query.hasTime !== undefined && (t.dueTime !== null) !== query.hasTime) return false;
    if (query.documents === 'missing' && !t.docs?.missing) return false;
    if (query.documents === 'any' && !t.docs?.linked) return false;
    if (query.documents === 'none' && t.docs?.linked) return false;
    return true;
  };
}

export const applyFilter = (tasks: readonly ViewTask[], query: FilterQuery, today: LocalDate): ViewTask[] => tasks.filter(matchesFilter(query, today));

/**
 * Widok tagu / zapisanego filtra (M4): zadania (bez nawyków) bieżącej przestrzeni pasujące do filtra;
 * bez warunku statusu — tylko otwarte. Te same wyniki liczą liczniki paska bocznego.
 */
export function selectFiltered(tasks: readonly ViewTask[], query: FilterQuery, ctx: ViewContext): ViewTask[] {
  const scoped = tasks.filter((t) => t.kind === 'task' && inWorkspace(ctx)(t));
  return applyFilter(query.statuses ? scoped : scoped.filter(isOpen), query, ctx.today);
}

/** Gotowe zakresy terminu w chipie „Termin” (daty względne — filtr zapisany działa każdego dnia). */
export const DUE_PRESETS = {
  overdue: { label: 'Zaległe', due: { kind: 'range', to: { offsetDays: -1 } } },
  today: { label: 'Do dziś', due: { kind: 'range', to: { offsetDays: 0 } } },
  tomorrow: { label: 'Jutro', due: { kind: 'range', from: { offsetDays: 1 }, to: { offsetDays: 1 } } },
  week: { label: 'Najbliższe 7 dni', due: { kind: 'range', from: { offsetDays: 0 }, to: { offsetDays: 6 } } },
  any: { label: 'Z terminem', due: { kind: 'any' } },
  none: { label: 'Bez terminu', due: { kind: 'none' } },
} as const satisfies Record<string, { label: string; due: NonNullable<FilterQuery['due']> }>;
export type DuePreset = keyof typeof DUE_PRESETS;

/** Który gotowy zakres to jest (do zaznaczenia w chipie); `null` — zakres własny. */
export function duePreset(due: FilterQuery['due']): DuePreset | null {
  if (!due) return null;
  const key = JSON.stringify(due);
  return (Object.keys(DUE_PRESETS) as DuePreset[]).find((k) => JSON.stringify(DUE_PRESETS[k].due) === key) ?? null;
}

const dateText = (d: RelativeDate) =>
  typeof d === 'string' ? shortDate(d) : d.offsetDays === 0 ? 'dziś' : d.offsetDays === 1 ? 'jutro' : d.offsetDays === -1 ? 'wczoraj' : d.offsetDays > 0 ? `dziś + ${d.offsetDays}` : `dziś − ${-d.offsetDays}`;

export interface FilterChip {
  /** Pole filtra (klik × usuwa ten warunek). */
  field: keyof FilterQuery;
  label: string;
}

/** Warunki filtra po polsku — chipy nad widokiem i opis zapisanego filtra. */
export function filterChips(query: FilterQuery, names: { lists?: ReadonlyMap<string, string>; workspaces?: ReadonlyMap<string, string>; tags?: ReadonlyMap<string, string>; assignees?: ReadonlyMap<string, string> } = {}): FilterChip[] {
  const name = (map: ReadonlyMap<string, string> | undefined, ids: readonly string[]) => ids.map((id) => map?.get(id) ?? '?').join(', ');
  const chips: FilterChip[] = [];
  if (query.tags) chips.push({ field: 'tags', label: `${query.tags.ids.length > 1 ? (query.tags.match === 'all' ? 'Wszystkie tagi' : 'Dowolny tag') : 'Tag'}: ${name(names.tags, query.tags.ids)}` });
  if (query.priorities) chips.push({ field: 'priorities', label: `Priorytet: ${query.priorities.map((p) => PRIORITY[p].label.toLowerCase()).join(', ')}` });
  if (query.lists) chips.push({ field: 'lists', label: `Lista: ${name(names.lists, query.lists)}` });
  if (query.workspaces) chips.push({ field: 'workspaces', label: `Przestrzeń: ${name(names.workspaces, query.workspaces)}` });
  if (query.statuses) {
    // Dokładnie otwarte statusy = „aktywne” (domyślny warunek szybkiego szukania).
    const active = query.statuses.length === 3 && !query.statuses.includes('done') && !query.statuses.includes('cancelled');
    chips.push({ field: 'statuses', label: `Status: ${active ? 'aktywne' : query.statuses.map((s) => TASK_STATUS[s].toLowerCase()).join(', ')}` });
  }
  if (query.assignees) {
    const people = query.assignees.map((id) => (id === ASSIGNEE_CREATOR ? ASSIGNEE_CREATOR_LABEL.toLowerCase() : (names.assignees?.get(id) ?? '?')));
    chips.push({ field: 'assignees', label: `Odpowiedzialny: ${people.join(', ')}` });
  }
  if (query.due) {
    const preset = duePreset(query.due);
    const label = preset
      ? DUE_PRESETS[preset].label
      : query.due.kind === 'range'
        ? [query.due.from && `od ${dateText(query.due.from)}`, query.due.to && `do ${dateText(query.due.to)}`].filter(Boolean).join(' ')
        : query.due.kind === 'none'
          ? 'Bez terminu'
          : 'Z terminem';
    chips.push({ field: 'due', label: `Termin: ${label}` });
  }
  if (query.hasTime !== undefined) chips.push({ field: 'hasTime', label: query.hasTime ? 'Z godziną' : 'Bez godziny' });
  if (query.documents) chips.push({ field: 'documents', label: `Dokumenty: ${FILTER_DOCUMENTS[query.documents].toLowerCase()}` });
  return chips;
}

/** Warunek „Dokumenty” filtra (M23). */
export const FILTER_DOCUMENTS: Record<NonNullable<FilterQuery['documents']>, string> = {
  missing: 'Brakuje dokumentu',
  any: 'Z dokumentami',
  none: 'Bez dokumentów',
};

/** Filtr bez warunków (pusty obiekt) — widok bez filtrowania. */
export const isEmptyFilter = (query: FilterQuery): boolean => Object.values(query).every((v) => v === undefined);

// ── Grupowanie ───────────────────────────────────────────────────────────────────────────────

export const GroupBy = z.enum(['none', 'priority', 'list', 'date', 'tag', 'status']);
export type GroupBy = z.infer<typeof GroupBy>;

export interface TaskGroup {
  /** Wartość grupy (priorytet, id listy/tagu, data, status) albo `none` dla braku wartości. */
  key: string;
  label: string;
  tasks: ViewTask[];
}

/** Nazwy i kolejność list / tagów do grup; bez nich grupy idą w kolejności pierwszego wystąpienia. */
export interface GroupLookup {
  lists?: readonly { id: string; name: string; sortKey: string }[];
  tags?: readonly { id: string; name: string; sortKey: string }[];
}

const STATUS_ORDER = TaskStatus.options;

/**
 * Grupowanie (M9). Kolejność zadań w grupie = kolejność wejścia (najpierw `sortTasks`). Zadanie
 * z kilkoma tagami jest w każdej ich grupie; grupa „bez wartości” zawsze na końcu.
 */
export function groupTasks(tasks: readonly ViewTask[], by: GroupBy, lookup: GroupLookup = {}): TaskGroup[] {
  if (by === 'none') return [{ key: 'all', label: '', tasks: [...tasks] }];
  const groups = new Map<string, ViewTask[]>();
  const add = (key: string, task: ViewTask) => groups.set(key, [...(groups.get(key) ?? []), task]);
  for (const t of tasks) {
    if (by === 'priority') add(String(t.priority), t);
    else if (by === 'status') add(t.status, t);
    else if (by === 'list') add(t.listId, t);
    else if (by === 'date') add(t.dueDate ?? 'none', t);
    else if (t.tagIds.length) for (const id of t.tagIds) add(id, t);
    else add('none', t);
  }

  const named = by === 'list' ? lookup.lists : by === 'tag' ? lookup.tags : undefined;
  const meta = new Map(named?.map((n) => [n.id, n]));
  const label = (key: string): string => {
    if (by === 'priority') return PRIORITY[Number(key) as Priority].label;
    if (by === 'status') return TASK_STATUS[key as TaskStatus];
    if (key === 'none') return by === 'date' ? VIEW_SECTION.noDate : by === 'tag' ? VIEW_SECTION.noTag : VIEW_SECTION.noList;
    if (by === 'date') return dayLabel(key);
    return meta.get(key)?.name ?? key;
  };
  const rank = (key: string): string => {
    if (key === 'none') return '￿';
    if (by === 'status') return String(STATUS_ORDER.indexOf(key as TaskStatus));
    if (by === 'priority' || by === 'date') return key;
    return meta.get(key)?.sortKey ?? '￾';
  };
  const keys = [...groups.keys()];
  // Stabilne: listy/tagi bez metadanych zostają w kolejności pierwszego wystąpienia (za znanymi).
  keys.sort((a, b) => byText(rank(a), rank(b)));
  return keys.map((key) => ({ key, label: label(key), tasks: groups.get(key)! }));
}

// ── Drzewo podzadań ──────────────────────────────────────────────────────────────────────────

export interface TaskNode {
  task: ViewTask;
  depth: number;
  children: TaskNode[];
}

/**
 * Drzewo podzadań (M3) w kolejności ręcznej. Zadanie, którego rodzica nie ma na wejściu
 * (odfiltrowany, w innej liście), staje się korzeniem — nic nie znika z widoku.
 */
export function buildTree(tasks: readonly ViewTask[]): TaskNode[] {
  const present = new Set(tasks.map((t) => t.id));
  const children = new Map<string | null, ViewTask[]>();
  for (const t of tasks) {
    const parent = t.parentId && present.has(t.parentId) ? t.parentId : null;
    children.set(parent, [...(children.get(parent) ?? []), t]);
  }
  const build = (parent: string | null, depth: number): TaskNode[] =>
    (children.get(parent) ?? []).sort(byManual).map((task) => ({ task, depth, children: build(task.id, depth + 1) }));
  return build(null, 0);
}

/** Postęp rodzica (M3): ukończone / wszystkie bezpośrednie podzadania; anulowane się nie liczą. */
export function progress(node: TaskNode): { done: number; total: number } {
  const counted = node.children.filter((c) => c.task.status !== 'cancelled');
  return { done: counted.filter((c) => c.task.status === 'done').length, total: counted.length };
}

/** Drzewo → wiersze do wyświetlenia; podzadania zwiniętych węzłów są pomijane. */
export function flattenTree(nodes: readonly TaskNode[], collapsed: ReadonlySet<string> = new Set()): TaskNode[] {
  const out: TaskNode[] = [];
  const walk = (list: readonly TaskNode[]) => {
    for (const node of list) {
      out.push(node);
      if (!collapsed.has(node.task.id)) walk(node.children);
    }
  };
  walk(nodes);
  return out;
}
