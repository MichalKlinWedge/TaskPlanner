"use client";

/**
 * Kalendarz (M11) na webie: FullCalendar dzień / tydzień / miesiąc nad `core/time-blocking.ts`
 * (`calendarEntries` — bloki zadań z godziną, wiersz „cały dzień”, przyszłe wystąpienia serii,
 * konflikty; `freeSlotTimes` — wolne okna w godzinach pracy w widoku dnia). Time-blocking: panel
 * zadań bez godziny → przeciągnięcie na godzinę (`scheduleBlockPatch`), rozciąganie bloku
 * (`resizeBlockPatch`), blok z powrotem na panel zdejmuje godzinę (`unscheduleBlockPatch`).
 * Klik w puste miejsce otwiera szybkie dodawanie na ten dzień i godzinę (`onAdd`). Wysokość wiersza
 * (15 min / 30 min / 1 h) przełącza się nad siatką dnia i tygodnia; przeciąganie zawsze co 15 min.
 * „Pokaż” (`calendar-sources.tsx`) wybiera listy i kalendarze zewnętrzne w widoku. Prawy przycisk (albo
 * klawisz menu / Shift+F10) na bloku zadania otwiera jego menu, klik w wydarzenie zewnętrzne — szczegóły
 * (`calendar-menus.tsx`). „⛶ Pełny ekran” (jak w osi czasu i „Karteczkach”) przykrywa aplikację kalendarzem;
 * Esc i przycisk z niego wychodzą, otwarte zadanie staje w panelu po prawej nad warstwą.
 *
 * Czas zadań jest pływający, więc kalendarz pracuje w „UTC” jako zegarze ściennym (bez stref) —
 * „teraz” to zegar ścienny strefy z ustawień.
 */
import plLocale from "@fullcalendar/core/locales/pl";
import type { CalendarOptions, DatesSetArg, DurationInput, EventClickArg, EventContentArg, EventDropArg, EventInput } from "@fullcalendar/core";
import dayGridPlugin from "@fullcalendar/daygrid";
import interactionPlugin, { Draggable, type DateClickArg, type DropArg, type EventDragStopArg, type EventResizeDoneArg } from "@fullcalendar/interaction";
import FullCalendar from "@fullcalendar/react";
import timeGridPlugin from "@fullcalendar/timegrid";
import {
  CALENDAR_SLOTS,
  calendarEntries,
  calendarPanelTasks,
  clickedTime,
  formatMinutes,
  habitSlots,
  isEmptyFilter,
  matchesFilter,
  datesPatch,
  freeSlotTimes,
  localDateTimeAt,
  parseCalendarSlot,
  PRIORITY,
  relativeDay,
  resizeBlockPatch,
  scheduleBlockPatch,
  unscheduleBlockPatch,
  type CalendarSlot,
  type FilterQuery,
  type LocalDate,
  type ProfileSettings,
  type QuickAddSlot,
  type TaskOp,
  type ViewContext,
  type ViewTask,
  type CalendarPanelSource,
} from "@taskplanner/core";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { useCalendarEvents } from "@/lib/calendar-events";
import { useRoute } from "@/lib/route";

import { useAppEnv } from "./app-env";
import { CalendarEventDetails, CalendarTaskMenu, pointAnchor, rectAnchor, type PopupAnchor } from "./calendar-menus";
import { blockTextColor, CalendarSources, listColor, readCalendarHidden, storeCalendarHidden, useExternalCalendars, type CalendarHidden } from "./calendar-sources";
import { FilterBar, type Field as FilterField } from "./filter-bar";
import { keyForTaskPanel } from "./full-view";
import { useTaskActions } from "./task-item";
import { EyeIcon, Select } from "./ui";

type CalendarView = "timeGridDay" | "timeGridWeek" | "dayGridMonth";

const VIEWS: readonly CalendarView[] = ["timeGridDay", "timeGridWeek", "dayGridMonth"];
const VIEW_KEY = "tp-calendar-view";
/** Wysokość wiersza siatki w minutach (per przeglądarka). */
const SLOT_KEY = "tp-calendar-slot";
const SLOT_DURATION: Record<CalendarSlot, string> = { 15: "00:15:00", 30: "00:30:00", 60: "01:00:00" };
/** Etykiety godzin: „09”; przy 15 min także połówki, więc pełny zapis „09:00” / „09:30”. */
const SLOT_LABEL: CalendarOptions["slotLabelFormat"] = { hour: "2-digit", minute: "2-digit", omitZeroMinute: true };
const SLOT_LABEL_FULL: CalendarOptions["slotLabelFormat"] = { hour: "2-digit", minute: "2-digit" };
/** Panel zadań zwinięty ręcznie (per przeglądarka); bez tego przy wejściu zwija się sam, gdy wszystkie źródła są puste. */
const PANEL_KEY = "tp-calendar-panel-closed";

/** Ostatnio wybrane źródło panelu zadań (per przeglądarka). */
const SOURCE_KEY = "tp-calendar-source";

function readSource(): string {
  try {
    return localStorage.getItem(SOURCE_KEY) || "today";
  } catch {
    return "today";
  }
}

function readPanelClosed(): boolean {
  try {
    return localStorage.getItem(PANEL_KEY) === "1";
  } catch {
    return false;
  }
}
/** Termin i godzina to sama treść kalendarza. */
const HIDDEN_FILTERS: readonly FilterField[] = ["due", "hasTime"];
/** Ile zadań panel rysuje (reszta — zawęź źródło albo filtr). */
const PANEL_LIMIT = 100;

/** Data / godzina z daty FullCalendar w trybie „UTC = zegar ścienny”. */
const wallDate = (d: Date) => d.toISOString().slice(0, 10) as LocalDate;
const wallMinutes = (d: Date) => d.getUTCHours() * 60 + d.getUTCMinutes();

/** Wąski ekran (telefon): domyślnie dzień, przełącznik widoków pod kalendarzem — 7 kolumn po ~45 px jest nieczytelne. */
const narrowScreen = () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;

function readView(): CalendarView {
  const fallback: CalendarView = narrowScreen() ? "timeGridDay" : "timeGridWeek";
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return VIEWS.includes(v as CalendarView) ? (v as CalendarView) : fallback;
  } catch {
    return fallback;
  }
}

function readSlot(): CalendarSlot {
  try {
    return parseCalendarSlot(localStorage.getItem(SLOT_KEY));
  } catch {
    return parseCalendarSlot(null);
  }
}

/** Pola terminu do „Cofnij”. */
const datesBefore = (t: ViewTask): Record<string, unknown> => ({ start_date: t.startDate, due_date: t.dueDate, due_time: t.dueTime, duration_min: t.durationMin });
const pick = (all: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.map((k) => [k, all[k] ?? null]));

/** Otwarte okienko kalendarza: menu bloku zadania albo szczegóły wydarzenia zewnętrznego. */
type Popup = { kind: "task"; taskId: string; allDay: boolean; editable: boolean; anchor: PopupAnchor; el: HTMLElement } | { kind: "event"; eventId: string; anchor: PopupAnchor; el: HTMLElement };

/**
 * Treść bloku zadania: to samo co domyślna FullCalendar (godzina + tytuł; w miesiącu kropka przy zadaniu
 * z godziną) i po prawej oko podglądu jak na listach. Klik w oko obsługuje `eventClick` (`data-tp-preview`) —
 * FullCalendar słucha na swoim elemencie, więc `stopPropagation` z Reacta przyszedłby za późno.
 */
function TaskBlockContent({ arg, pressed }: { arg: EventContentArg; pressed: boolean }) {
  const dot = arg.view.type === "dayGridMonth" && !arg.event.allDay;
  const title = arg.event.title || " ";
  // Wąski blok (np. tydzień przy otwartym panelu zadania) — bez oka, żeby zostało miejsce na tytuł.
  const eye = (narrow: boolean) => (
    <span
      role="button"
      aria-label={`Podgląd zadania „${arg.event.title}”`}
      title="Podgląd zadania"
      aria-pressed={pressed}
      data-tp-preview=""
      data-testid="calendar-preview"
      className={`tp-calendar-eye h-4 shrink-0 cursor-pointer items-center self-start rounded px-0.5 ${narrow ? "hidden @[5rem]:flex" : "flex"}`}
    >
      <EyeIcon className="h-3.5 w-3.5" />
    </span>
  );
  if (dot)
    return (
      <>
        <div className="fc-daygrid-event-dot" style={{ borderColor: arg.borderColor || arg.backgroundColor }} />
        {arg.timeText ? <div className="fc-event-time">{arg.timeText}</div> : null}
        <div className="fc-event-title">{title}</div>
        {eye(false)}
      </>
    );
  return (
    <div className="@container h-full min-w-0">
      <div className="flex h-full min-w-0 items-start">
        <div className="fc-event-main-frame min-w-0 flex-1">
          {arg.timeText ? <div className="fc-event-time">{arg.timeText}</div> : null}
          <div className="fc-event-title-container">
            <div className="fc-event-title fc-sticky">{title}</div>
          </div>
        </div>
        {eye(true)}
      </div>
    </div>
  );
}

const PANEL_SOURCES = (data: AppData) => ["today", "inbox", "none", ...data.savedFilters.map((f) => `filter:${f.id}`)];

/** Źródło panelu: „Dziś i zaległe”, Inbox, „Bez terminu” albo zapisany filtr (`filter:<id>`) — core `calendarPanelTasks`. */
const panelTasks = (source: string, data: AppData, ctx: ViewContext): ViewTask[] =>
  calendarPanelTasks(source as CalendarPanelSource, { tasks: data.tasks, inboxListIds: new Set(data.lists.filter((l) => l.kind === "inbox").map((l) => l.id)), savedFilters: data.savedFilters }, ctx);

/**
 * FullCalendar zamrożony na czas przeciągania / rozciągania bloku. Nowe opcje (każdy render ekranu, np. po
 * synchronizacji) wymieniają jego kontekst, a upuszczenie z innym kontekstem niż przy ostatnim ruchu myszy
 * traktuje jak przeniesienie do innego kalendarza: blok się przesuwa, ale `eventDrop` nie przychodzi i zapis ginie.
 */
const HeldCalendar = memo(
  function HeldCalendar({ calendarRef, options }: { calendarRef: RefObject<FullCalendar | null>; held: RefObject<boolean>; options: CalendarOptions }) {
    return <FullCalendar ref={calendarRef} {...options} />;
  },
  (_, next) => next.held.current,
);

export function CalendarScreen({ data, ctx, settings, onAdd }: { data: AppData; ctx: ViewContext; settings: ProfileSettings; onAdd: (slot: QuickAddSlot) => void }) {
  const { openTask, openTaskId, openTaskMode, select, store } = useAppEnv();
  const [, navigate] = useRoute();
  const { run } = useTaskActions();
  const [view, setView] = useState<CalendarView>(readView);
  const [slot, setSlot] = useState<CalendarSlot>(readSlot);
  const [range, setRange] = useState<{ from: LocalDate; to: LocalDate } | null>(null);
  const [storedSource, setStoredSource] = useState(readSource);
  // Usunięty zapisany filtr → „Dziś i zaległe”.
  const source = PANEL_SOURCES(data).includes(storedSource) ? storedSource : "today";
  const setSource = (next: string) => {
    setStoredSource(next);
    try {
      localStorage.setItem(SOURCE_KEY, next);
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };
  // Listy i kalendarze zewnętrzne ukryte przez „Pokaż” — poza widokiem i poza wyliczeniami (konflikty, wolne okna, panel).
  const [hidden, setHiddenState] = useState<CalendarHidden>(readCalendarHidden);
  const setHidden = (next: CalendarHidden) => {
    setHiddenState(next);
    storeCalendarHidden(next);
  };
  const externalCalendars = useExternalCalendars();
  // Filtr ukrywa bloki zadań i pozycje panelu; kolizje i wolne okna liczą się z całości.
  const [filter, setFilter] = useState<FilterQuery>({});
  const shown = useMemo(() => (isEmptyFilter(filter) ? null : matchesFilter(filter, ctx.today)), [filter, ctx.today]);
  // Przy wejściu: zwinięty, gdy zwinięto go ręcznie albo wszystkie źródła są puste (potem nie znika sam,
  // np. po przeciągnięciu ostatniego zadania — wtedy nadal przyjmuje blok do zdjęcia godziny).
  const [panelOpen, setPanelOpen] = useState(() => !readPanelClosed() && PANEL_SOURCES(data).some((s) => panelTasks(s, data, ctx).length));
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const calendar = useRef<FullCalendar>(null);
  const held = useRef(false);
  const [, setReleases] = useState(0);
  const hold = () => {
    held.current = true;
  };
  // Po obsłużeniu upuszczenia (`eventDrop` / `eventResize` przychodzi zaraz po „stop”): render ze zmianami z czasu przeciągania.
  const release = () => {
    setTimeout(() => {
      held.current = false;
      setReleases((n) => n + 1);
    }, 0);
  };
  const timeZone = ctx.timeZone;
  const duration = settings.defaultDurationMin;

  const inView = useMemo(() => {
    const lists = hidden.lists;
    return (t: ViewTask) => (!ctx.workspaceId || t.workspaceId === ctx.workspaceId) && !(t.listId && lists.has(t.listId));
  }, [ctx.workspaceId, hidden.lists]);
  const tasks = useMemo(() => data.tasks.filter((t) => t.kind === "task" && inView(t)), [data.tasks, inView]);
  const byId = useMemo(() => new Map(data.tasks.map((t) => [t.id, t])), [data.tasks]);
  // Obsługa upuszczenia pochodzi sprzed zamrożenia kalendarza, a zadanie mogło się w międzyczasie zmienić.
  const latest = useRef(byId);
  useEffect(() => {
    latest.current = byId;
  }, [byId]);
  // Nawyki z porą — bloki do odczytu (odhacza się je w „Dziś” / „Cykliczne”); klik otwiera nawyk.
  const habits = useMemo(
    () => (range ? habitSlots(data.tasks.filter(inView), data.habitCompletions, range.from, range.to, ctx.today) : []),
    [data.tasks, data.habitCompletions, range, inView, ctx.today],
  );

  // Wydarzenia z kalendarzy zewnętrznych (widoczne kalendarze) nachodzące na zakres widoku.
  const allEvents = useCalendarEvents(store, range, timeZone);
  const calendarEvents = useMemo(
    () => (hidden.calendars.size ? { ...allEvents, list: allEvents.list.filter((e) => !hidden.calendars.has(allEvents.info.get(e.id)?.calendar_id ?? "")) } : allEvents),
    [allEvents, hidden.calendars],
  );
  // Dostęp do list (rola w przestrzeni + dostęp gości) — bloki list tylko do podglądu są nieprzesuwalne.
  const access = useMemo(() => ({ lists: data.lists, workspaces: data.workspaces }), [data.lists, data.workspaces]);
  // Tło bloku zadania = kolor listy (jak kropka w „Pokaż”); priorytet zostaje w ramce.
  const listColors = useMemo(() => {
    const workspaces = new Map(data.workspaces.map((w) => [w.id, w]));
    return new Map(data.lists.map((l) => [l.id, listColor(l, workspaces.get(l.workspaceId))]));
  }, [data.lists, data.workspaces]);

  const events = useMemo<EventInput[]>(() => {
    if (!range) return [];
    const entries = calendarEntries(tasks, calendarEvents.list, range.from, range.to, { timeZone, defaultDurationMin: duration, habits });
    const visible = shown ? entries.filter((e) => e.kind !== "task" || (byId.has(e.id) && shown(byId.get(e.id)!))) : entries;
    const out: EventInput[] = visible.map((e) => {
      const task = e.kind === "task" ? byId.get(e.id) : undefined;
      const source = e.kind === "event" ? calendarEvents.info.get(e.id) : undefined;
      const color = task ? (PRIORITY[task.priority]?.color ?? PRIORITY[4].color) : (source?.color ?? undefined);
      // Lista tylko do podglądu (współdzielona przestrzeń) — bez przeciągania i zmian z menu.
      const changeable = e.kind === "task" && !e.virtual && !e.passive && !!task && listEditable(access, task.listId);
      const fill = task?.listId ? listColors.get(task.listId) : null;
      return {
        ...(source && { backgroundColor: "var(--surface)", textColor: "var(--foreground)" }),
        ...(fill && { backgroundColor: fill, textColor: blockTextColor(fill) }),
        id: e.key,
        title: `${e.conflict ? "⚠ " : ""}${e.kind === "habit" ? (e.habitState === "done" ? "✓ " : "◎ ") : e.virtual ? "↻ " : ""}${e.title}`,
        start: e.start,
        end: e.end,
        allDay: e.allDay,
        editable: changeable,
        durationEditable: changeable && !e.allDay,
        borderColor: e.conflict ? "var(--danger)" : color,
        classNames: [`tp-${e.kind}`, e.passive ? "tp-passive" : "", e.virtual ? "tp-virtual" : "", e.conflict ? "tp-conflict" : ""].filter(Boolean),
        extendedProps: { taskId: e.kind === "task" ? e.id : null, habitId: e.kind === "habit" ? e.id : null, eventId: e.kind === "event" ? e.id : null, changeable, conflict: e.conflict, hint: source ? [source.calendar, source.location].filter(Boolean).join(" · ") : e.kind === "habit" ? "Nawyk" : null },
      };
    });
    // Wolne okna w godzinach pracy — tylko w widoku dnia (M11).
    if (view === "timeGridDay") {
      for (const slot of freeSlotTimes(tasks, calendarEvents.list, range.from, settings.workHours, { timeZone, defaultDurationMin: duration, habits })) {
        out.push({ id: `free:${slot.start}`, start: slot.start, end: slot.end, display: "background", classNames: ["tp-free"], title: "Wolne" });
      }
    }
    return out;
  }, [range, tasks, byId, shown, habits, calendarEvents, timeZone, duration, view, settings.workHours, access, listColors]);

  const conflictCount = useMemo(() => events.filter((e) => e.extendedProps?.conflict).length, [events]);
  const candidates = useMemo(() => {
    const all = panelTasks(source, data, ctx).filter(inView);
    return shown ? all.filter(shown) : all;
  }, [source, data, ctx, shown, inView]);
  const togglePanel = () => {
    setPanelOpen(!panelOpen);
    try {
      localStorage.setItem(PANEL_KEY, panelOpen ? "1" : "0");
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };

  // Pełny ekran: kalendarz z panelem przykrywa aplikację (warstwa `fixed`), a przeglądarka — o ile pozwoli —
  // przechodzi w tryb pełnoekranowy. Panel zadania staje po prawej nad warstwą (globals.css), więc otwarcie
  // zadania zostawia pełny ekran; szybkie dodawanie i menu bloków leżą nad warstwą.
  const [full, setFull] = useState(false);
  const enterFull = () => {
    setFull(true);
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const exitFull = useCallback(() => {
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, []);
  // Esc w trybie pełnoekranowym przeglądarki zamyka go sam — wtedy wraca też zwykły układ.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement) setFull(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);
  // Esc bez przeglądarkowego pełnego ekranu — poza polami i okienkami (menu bloku zatrzymuje swój Esc); przy
  // otwartym panelu zadania zamyka panel.
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || keyForTaskPanel()) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select, [role=dialog], [role=menu]"))) return;
      e.preventDefault();
      exitFull();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, exitFull]);
  const openFromCalendar = (id: string) => {
    select(id);
    openTask(id);
  };

  // Inna szerokość panelu, panel zadania obok warstwy albo pełny ekran → FullCalendar przelicza kolumny.
  useEffect(() => {
    calendar.current?.getApi().updateSize();
  }, [panelOpen, full, openTaskId]);

  // Inna wysokość wiersza → u góry siatki zostaje ta sama godzina (gdy mieściła się cała doba — początek pracy).
  const scrollAfter = useRef<DurationInput | null>(null);
  const changeSlot = (next: CalendarSlot) => {
    if (next === slot) return;
    const scroller = grid.current?.querySelector(".fc-timegrid-body")?.closest(".fc-scroller");
    if (scroller) {
      const scrollable = scroller.scrollHeight > scroller.clientHeight + 1;
      scrollAfter.current = scrollable ? { minutes: Math.round((scroller.scrollTop / scroller.scrollHeight) * 1440) } : `${settings.workHours.start}:00`;
    }
    setSlot(next);
    try {
      localStorage.setItem(SLOT_KEY, String(next));
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };
  useEffect(() => {
    if (scrollAfter.current === null) return;
    calendar.current?.getApi().scrollToTime(scrollAfter.current);
    scrollAfter.current = null;
  }, [slot]);

  // Zadania z panelu → przeciąganie do kalendarza (bez tworzenia zdarzenia — pojawi się z lokalnej bazy).
  useEffect(() => {
    if (!panelOpen || !list.current) return;
    const draggable = new Draggable(list.current, {
      itemSelector: "[data-task]",
      eventData: (el) => ({ title: el.getAttribute("data-title") ?? "", duration: { minutes: Number(el.getAttribute("data-duration")) || duration }, create: false }),
    });
    return () => draggable.destroy();
  }, [duration, panelOpen]);

  /** Zapis łatki terminu z „Cofnij” (menu bloku); bez zmiany — nic. */
  const save = (task: ViewTask, patch: Record<string, unknown>, text: string) => {
    const before = datesBefore(task);
    if (!Object.keys(patch).length || Object.entries(patch).every(([k, v]) => before[k] === v)) return;
    void run([{ table: "tasks", id: task.id, patch }], { text: `„${task.title}” ${text}`, undo: [{ table: "tasks", id: task.id, patch: pick(before, Object.keys(patch)) }] });
  };

  const [popup, setPopup] = useState<Popup | null>(null);
  const closePopup = () => setPopup(null);
  // Po zamknięciu fokus wraca na blok, chyba że przeszedł gdzie indziej (po zmianie dnia FullCalendar rysuje
  // blok od nowa — wtedy na nowy element zadania).
  const lastPopup = useRef<Popup | null>(null);
  useEffect(() => {
    const last = lastPopup.current;
    lastPopup.current = popup;
    if (popup || !last) return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const back = last.el.isConnected ? last.el : last.kind === "task" ? grid.current?.querySelector<HTMLElement>(`[data-tp-task="${last.taskId}"]`) : null;
    back?.focus({ preventScroll: true });
  }, [popup]);
  // Prawy przycisk / klawisz menu / Shift+F10 na bloku: menu zadania albo szczegóły wydarzenia.
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const el = (e.target as Element).closest<HTMLElement>("[data-tp-key]");
    const event = el ? calendar.current?.getApi().getEventById(el.dataset.tpKey ?? "") : null;
    if (!el || !event) return;
    const props = event.extendedProps as { taskId: string | null; eventId: string | null; changeable: boolean };
    if (!props.taskId && !props.eventId) return;
    e.preventDefault();
    const box = el.getBoundingClientRect();
    // Z klawiatury przeglądarka podaje punkt poza blokiem (albo 0, 0) — wtedy okienko pod blokiem.
    const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
    const anchor = inside ? pointAnchor(e.clientX, e.clientY) : rectAnchor(el);
    setPopup(props.taskId ? { kind: "task", taskId: props.taskId, allDay: event.allDay, editable: props.changeable, anchor, el } : { kind: "event", eventId: props.eventId!, anchor, el });
  };

  /** Zapis terminu z kalendarza; `false` — nic się nie zmienia. */
  const schedule = (task: ViewTask, start: Date, allDay: boolean, durationMin?: number): boolean => {
    const date = wallDate(start);
    const patch = allDay ? datesPatch(task, { due_date: date, due_time: null }) : scheduleBlockPatch(task, date, wallMinutes(start), { durationMin, defaultDurationMin: duration });
    if (!Object.keys(patch).length || Object.entries(patch).every(([k, v]) => datesBefore(task)[k] === v)) return false;
    const ops: TaskOp[] = [{ table: "tasks", id: task.id, patch }];
    const when = `${relativeDay(date, ctx.today)}${allDay ? "" : ` ${String(patch.due_time)}`}`;
    void run(ops, { text: `„${task.title}” → ${when}`, undo: [{ table: "tasks", id: task.id, patch: pick(datesBefore(task), Object.keys(patch)) }] });
    return true;
  };

  const onDrop = (info: DropArg) => {
    const task = latest.current.get(info.draggedEl.getAttribute("data-task") ?? "");
    if (task) schedule(task, info.date, info.allDay);
  };

  const onEventDrop = (info: EventDropArg) => {
    const task = latest.current.get(String(info.event.extendedProps.taskId));
    if (!task || !info.event.start) return info.revert();
    // Z wiersza „cały dzień” na godzinę — szacunek / domyślny czas; między godzinami — długość bloku zostaje.
    const length = info.event.end && !info.oldEvent.allDay ? Math.round((info.event.end.getTime() - info.event.start.getTime()) / 60_000) : undefined;
    // Blok zostaje w nowym miejscu, a lokalna baza zaraz to potwierdzi (bez mignięcia w starym).
    if (!schedule(task, info.event.start, info.event.allDay, length)) info.revert();
  };

  const onResize = (info: EventResizeDoneArg) => {
    const task = latest.current.get(String(info.event.extendedProps.taskId));
    const { start, end } = info.event;
    if (!task || !start || !end) return info.revert();
    const patch = resizeBlockPatch(0, Math.round((end.getTime() - start.getTime()) / 60_000));
    void run([{ table: "tasks", id: task.id, patch }], { text: `„${task.title}” — ${String(patch.duration_min)} min`, undo: [{ table: "tasks", id: task.id, patch: { duration_min: task.durationMin } }] });
  };

  // Blok upuszczony na panel → bez godziny (dzień i szacunek zostają).
  const onDragStop = (info: EventDragStopArg) => {
    release();
    const box = panel.current?.getBoundingClientRect();
    const { clientX: x, clientY: y } = info.jsEvent;
    if (!box || x < box.left || x > box.right || y < box.top || y > box.bottom) return;
    const task = latest.current.get(String(info.event.extendedProps.taskId));
    if (!task?.dueTime) return;
    void run([{ table: "tasks", id: task.id, patch: unscheduleBlockPatch() }], { text: `„${task.title}” — bez godziny`, undo: [{ table: "tasks", id: task.id, patch: { due_time: task.dueTime } }] });
  };

  const onClick = (info: EventClickArg) => {
    const habitId = info.event.extendedProps.habitId as string | null;
    if (habitId) return navigate({ view: "habit", id: habitId });
    const eventId = info.event.extendedProps.eventId as string | null;
    if (eventId) return setPopup({ kind: "event", eventId, anchor: rectAnchor(info.el), el: info.el });
    const id = info.event.extendedProps.taskId as string | null;
    if (!id) return;
    if (info.jsEvent.target instanceof Element && info.jsEvent.target.closest("[data-tp-preview]")) {
      select(id);
      return openTask(id, "preview");
    }
    openFromCalendar(id);
  };

  // Puste miejsce: wiersz siatki pod kursorem; wiersz „cały dzień” i miesiąc — sam dzień.
  const onDateClick = (info: DateClickArg) => {
    // Dotyk: bez emulowanego `mousedown`, który trafiłby w tło świeżo otwartego okna i je zamknął.
    if (info.jsEvent.type === "touchend" && info.jsEvent.cancelable) info.jsEvent.preventDefault();
    onAdd({ date: wallDate(info.date), ...(!info.allDay && { time: clickedTime(wallMinutes(info.date), slot) }) });
  };

  const onDates = (arg: DatesSetArg) => {
    const next = { from: wallDate(arg.start), to: wallDate(arg.end) };
    setRange((r) => (r && r.from === next.from && r.to === next.to ? r : next));
    const type = arg.view.type as CalendarView;
    setView(type);
    try {
      localStorage.setItem(VIEW_KEY, type);
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };

  return (
    <div className={`flex min-h-0 flex-col gap-3 lg:flex-row ${full ? "fixed inset-0 z-[25] bg-[var(--background)] p-3" : ""}`} data-testid="calendar-view" data-full={full || undefined}>
      {/* Zwinięty: wąski pasek — nadal przyjmuje blok upuszczony do zdjęcia godziny. */}
      {!panelOpen ? (
        <aside ref={panel} className="flex shrink-0 rounded-lg bg-black/5 text-sm lg:w-9 dark:bg-white/5" aria-label="Zadania bez godziny" data-testid="calendar-panel">
          <button
            type="button"
            onClick={togglePanel}
            aria-expanded={false}
            title="Pokaż zadania bez godziny"
            className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-[var(--muted)] hover:bg-black/5 hover:text-[var(--foreground)] lg:flex-col lg:py-2 dark:hover:bg-white/5"
          >
            <span aria-hidden>»</span>
            <span className="lg:[writing-mode:vertical-rl]">Zadania bez godziny</span>
            {candidates.length ? <span className="rounded-full border border-[var(--line)] bg-[var(--surface)] px-1.5 text-[10px] leading-4">{candidates.length}</span> : null}
          </button>
        </aside>
      ) : (
      <aside ref={panel} className="flex shrink-0 flex-col gap-2 rounded-lg bg-black/5 p-2 text-sm lg:w-64 dark:bg-white/5" aria-label="Zadania bez godziny" data-testid="calendar-panel">
        <div className="flex gap-1">
          <Select aria-label="Źródło zadań" value={source} onChange={(e) => setSource(e.target.value)} className="min-w-0 flex-1 py-1 text-xs">
            <option value="today">Dziś i zaległe</option>
            <option value="inbox">Inbox</option>
            <option value="none">Bez terminu</option>
            {data.savedFilters.map((f) => (
              <option key={f.id} value={`filter:${f.id}`}>
                {f.name}
              </option>
            ))}
          </Select>
          <button
            type="button"
            onClick={togglePanel}
            aria-expanded
            aria-label="Zwiń panel zadań bez godziny"
            title="Zwiń panel zadań bez godziny"
            className="shrink-0 rounded-md px-2 text-[var(--muted)] hover:bg-black/5 hover:text-[var(--foreground)] dark:hover:bg-white/5"
          >
            «
          </button>
        </div>
        <p className="px-1 text-xs text-[var(--muted)]">Przeciągnij na godzinę. Blok upuszczony tutaj traci godzinę. Klik w puste miejsce kalendarza dodaje zadanie.</p>
        <ul ref={list} className="flex max-h-[40vh] flex-col gap-1 overflow-y-auto lg:max-h-[calc(100dvh-14rem)]">
          {candidates.slice(0, PANEL_LIMIT).map((t) => (
            <li
              key={t.id}
              data-task={t.id}
              data-title={t.title}
              data-duration={t.durationMin ?? ""}
              onClick={() => openFromCalendar(t.id)}
              // Z klawiatury: Tab na pozycję, Enter otwiera zadanie (godzinę ustawisz w panelu).
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key !== "Enter" && e.key !== " ") return;
                e.preventDefault();
                openFromCalendar(t.id);
              }}
              style={{ borderLeftColor: PRIORITY[t.priority]?.color }}
              className="cursor-grab rounded border border-l-4 border-[var(--line)] bg-[var(--surface)] px-2 py-1 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:outline-none"
            >
              <div className="break-words">{t.title}</div>
              <div className="text-xs text-[var(--muted)]">
                {t.dueDate ? relativeDay(t.dueDate, ctx.today) : "bez terminu"}
                {t.durationMin ? ` · ${t.durationMin} min` : ""}
              </div>
            </li>
          ))}
          {!candidates.length ? <li className="px-1 py-2 text-xs text-[var(--muted)]">Brak zadań bez godziny.</li> : null}
          {candidates.length > PANEL_LIMIT ? <li className="px-1 text-xs text-[var(--muted)]">…i {candidates.length - PANEL_LIMIT} więcej — zawęź źródło.</li> : null}
        </ul>
      </aside>
      )}
      <div ref={grid} className={`tp-calendar min-w-0 flex-1 ${full ? "flex min-h-0 flex-col" : ""}`} data-testid="calendar" onContextMenu={onContextMenu}>
        <FilterBar query={filter} onChange={setFilter} hide={HIDDEN_FILTERS}>
          <CalendarSources data={data} workspaceId={ctx.workspaceId ?? null} calendars={externalCalendars} hidden={hidden} onChange={setHidden} />
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {view !== "dayGridMonth" ? (
              <div className="flex overflow-hidden rounded-md border border-[var(--line)] text-xs" role="group" aria-label="Wysokość wiersza" title="Ile czasu obejmuje jeden wiersz siatki">
                {CALENDAR_SLOTS.map((s) => (
                  <button key={s} type="button" aria-pressed={slot === s} className={`px-2.5 py-1 ${slot === s ? "bg-[var(--accent)] text-white" : "hover:bg-black/5 dark:hover:bg-white/10"}`} onClick={() => changeSlot(s)}>
                    {formatMinutes(s)}
                  </button>
                ))}
              </div>
            ) : null}
            <button
              type="button"
              className="rounded-md border border-[var(--line)] px-2.5 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10"
              onClick={full ? exitFull : enterFull}
              title={full ? "Zamknij pełny ekran (Esc)" : "Kalendarz na cały ekran"}
              data-testid="calendar-full"
            >
              {full ? "✕ Zamknij pełny ekran" : "⛶ Pełny ekran"}
            </button>
          </div>
        </FilterBar>
        {conflictCount ? (
          <p className="mb-2 text-xs text-[var(--danger)]" role="status">
            ⚠ Nakładające się bloki w widocznym zakresie: {conflictCount}
          </p>
        ) : null}
        <div className={full ? "min-h-0 flex-1" : undefined}>
        <HeldCalendar
          calendarRef={calendar}
          held={held}
          options={{
            plugins: [timeGridPlugin, dayGridPlugin, interactionPlugin],
            initialView: view,
            initialDate: ctx.today,
            timeZone: "UTC",
            now: () => localDateTimeAt(new Date(), timeZone),
            ...(narrowScreen()
              ? { headerToolbar: { left: "prev,next", center: "title", right: "today" }, footerToolbar: { center: "timeGridDay,timeGridWeek,dayGridMonth" } }
              : { headerToolbar: { left: "prev,next today", center: "title", right: "timeGridDay,timeGridWeek,dayGridMonth" } }),
            locale: plLocale,
            firstDay: ctx.firstDayOfWeek ?? 1,
            // Pełny ekran: cała wysokość pod paskiem filtrów (opakowanie `flex-1`).
            height: full ? "100%" : "calc(100dvh - 11rem)",
            scrollTime: `${settings.workHours.start}:00`,
            businessHours: { daysOfWeek: settings.workHours.days.map((d) => d % 7), startTime: settings.workHours.start, endTime: settings.workHours.end },
            slotDuration: SLOT_DURATION[slot],
            slotLabelFormat: slot === 15 ? SLOT_LABEL_FULL : SLOT_LABEL,
            expandRows: true,
            snapDuration: "00:15:00",
            nowIndicator: true,
            editable: true,
            droppable: true,
            dayMaxEvents: 4,
            events,
            datesSet: onDates,
            drop: onDrop,
            eventDrop: onEventDrop,
            eventResize: onResize,
            eventDragStart: hold,
            eventDragStop: onDragStop,
            eventResizeStart: hold,
            eventResizeStop: release,
            eventClick: onClick,
            dateClick: onDateClick,
            eventContent: (arg) => {
              const taskId = arg.event.extendedProps.taskId as string | null;
              return taskId ? <TaskBlockContent arg={arg} pressed={openTaskId === taskId && openTaskMode === "preview"} /> : true;
            },
            eventDidMount: (info) => {
              const { hint, taskId, eventId } = info.event.extendedProps as { hint: string | null; taskId: string | null; eventId: string | null };
              const menu = taskId ? "Prawy przycisk, Shift+F10 — menu bloku" : eventId ? "Klik — szczegóły" : null;
              info.el.title = [info.event.title, hint, menu].filter(Boolean).join("\n");
              // Menu bloku (`onContextMenu`) szuka wydarzenia po kluczu; fokus wraca na blok zadania po `data-tp-task`.
              info.el.dataset.tpKey = info.event.id;
              if (taskId) {
                info.el.dataset.tpTask = taskId;
                info.el.setAttribute("aria-haspopup", "menu");
              }
            },
          }}
        />
        </div>
      </div>
      {popup?.kind === "task" && byId.get(popup.taskId) ? (
        <CalendarTaskMenu
          key={`${popup.taskId}:${popup.anchor.left}:${popup.anchor.top}`}
          task={byId.get(popup.taskId)!}
          allDay={popup.allDay}
          editable={popup.editable}
          anchor={popup.anchor}
          today={ctx.today}
          defaultDurationMin={duration}
          workStart={settings.workHours.start}
          onOpen={() => openFromCalendar(popup.taskId)}
          onSave={(patch, text) => save(byId.get(popup.taskId)!, patch, text)}
          onClose={closePopup}
        />
      ) : popup?.kind === "event" && calendarEvents.info.get(popup.eventId) ? (
        <CalendarEventDetails key={`${popup.eventId}:${popup.anchor.left}:${popup.anchor.top}`} event={calendarEvents.info.get(popup.eventId)!} anchor={popup.anchor} today={ctx.today} timeZone={timeZone} onClose={closePopup} />
      ) : null}
    </div>
  );
}
