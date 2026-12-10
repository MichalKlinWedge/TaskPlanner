"use client";

/**
 * Powłoka aplikacji (MVP-2): pasek boczny z widokami stałymi i licznikami, przełącznik przestrzeni
 * z trybem „Wszystkie” (M2), listy i projekty przestrzeni, treść według `#` adresu.
 */
import { addDays, applyFilter, assignSelfOps, BOARD_BY, bulkTaskOps, dayLabel, sharedText, habitsForDay, isEmptyFilter, isOpen, keepShownSelection, listShareBadge, plural, pluginRequestOps, selectInbox, selectToday, selectUndated, SORT_BY, tagsForWorkspace, VIEW_SECTION, type BoardBy, type BulkAction, type FilterQuery, type ListShareBadge, type LocalDate, type ProfileSettings, type QuickAddSlot, type SortBy, type SortDir, type ViewContext, type WebClip } from "@taskplanner/core";
import type { TabStore } from "@taskplanner/sync";
import dynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { useAdhocFilter } from "@/lib/adhoc-filters";
import { listEditable, useAppData, useLateCount, useToday, type List, type Workspace } from "@/lib/app-data";
import { confirmDocGate } from "@/lib/doc-gate";
import { setLocalListPrefs, useLocalListPrefs } from "@/lib/local-list-prefs";
import { GOOGLE_RETURN_PARAM } from "@/lib/calendars";
import { DEFAULT_ROUTE, routeHash, useRoute, type Route } from "@/lib/route";
import { useLocalQuery } from "@/lib/local-store";
import { OPEN_DOCUMENT_EVENT, OPEN_TASK_EVENT } from "@/lib/notifications";
import { dropClip, pendingClip } from "@/lib/web-clip";

import { AppEnvProvider, useAppEnv, visibleTaskIds, type TaskPanelMode } from "./app-env";
import { Board } from "./board";
import { CalendarScreen } from "./calendar";
import { confirmTrash } from "./choice-dialog";
import { DayPlan } from "./day-plan";
import { CommandPalette, ShortcutsDialog, type PaletteMode, type PalettePick } from "./command-palette";
import { TaskExportButton } from "./export";
import { FilterBar } from "./filter-bar";
import { FocusIndicator, FocusProvider, FocusScreen, useFocus } from "./focus";
import { DailyReview, ReviewNudge, WeeklyReview } from "./review";
import { filterCount, SavedFilterView, SaveFilter, TagView } from "./filter-views";
import { AttachmentsProvider } from "./attachments";
import { CollaboratorsView } from "./collaborators";
import { DocumentsView } from "./documents";
import { HabitDetail, HabitNotificationActions, HabitsView } from "./habits";
import { HomeView } from "./home";
import { DeliveryLogScreen } from "./plugins-card";
import { ChangelogScreen } from "./changelog";
import { NotificationsScreen, NotificationToasts } from "./notifications";
import { QuickAddDialog } from "./quick-add";
import { ReminderNotificationActions } from "./reminder-actions";
import { ReminderPopup } from "./reminder-popup";
import { DocumentPanel } from "./document-panel";
import { TaskPanel } from "./task-panel";
import { TaskActionsProvider, useTaskActions } from "./task-item";
import { FOCUS_SEARCH_EVENT, SearchIcon, TaskSearchView } from "./task-search";
import { Select, Splash } from "./ui";
import { FilterEmptyContext, InboxView, ListView, OverdueView, TodayView, TomorrowView, TrashView, UndatedView, UpcomingView } from "./views";

// Oś czasu (SVAR Gantt) — osobny kawałek kodu, dociągany w wolnej chwili po starcie i przy pierwszym otwarciu.
const loadTimeline = () => import("./timeline");
const TimelineScreen = dynamic(() => loadTimeline().then((m) => m.TimelineScreen), { ssr: false, loading: () => <Splash text="Wczytywanie osi czasu…" /> });

const WORKSPACE_KEY = "tp-workspace";
const ALL = "all";

// Wybrana przestrzeń — per przeglądarka (jak ostatni widok), nie synchronizowana.
const workspaceListeners = new Set<() => void>();
function readWorkspace(): string {
  try {
    return localStorage.getItem(WORKSPACE_KEY) ?? ALL;
  } catch {
    return ALL;
  }
}
function writeWorkspace(id: string) {
  try {
    localStorage.setItem(WORKSPACE_KEY, id);
  } catch {
    // Bez pamięci przeglądarki wybór działa do odświeżenia.
  }
  workspaceListeners.forEach((l) => l());
}
const subscribeWorkspace = (listener: () => void) => {
  workspaceListeners.add(listener);
  return () => void workspaceListeners.delete(listener);
};

/** Pole tekstowe albo edytor — skróty jednoklawiszowe wtedy nie działają. */
const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

export function Shell({
  store,
  userId,
  email,
  settings,
  manage,
  settingsView,
}: {
  store: TabStore;
  userId: string;
  email: string | null;
  settings: ProfileSettings;
  manage: ReactNode;
  settingsView: ReactNode;
}) {
  const today = useToday(settings.timeZone);
  const tomorrow = addDays(today, 1);
  const data = useAppData(store, today);
  const [route, navigate] = useRoute();
  const stored = useSyncExternalStore(subscribeWorkspace, readWorkspace, () => ALL);
  const workspaceId = stored !== ALL && data.workspaces.some((w) => w.id === stored) ? stored : null;
  const [menuOpen, setMenuOpen] = useState(false);
  // Pasek boczny zwinięty do ikon (per przeglądarka); `peek` = rozwinięty chwilowo nad treścią, chowa się po wyborze.
  const [collapsed, setCollapsedState] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [peek, setPeek] = useState(false);
  const setCollapsed = useCallback((value: boolean) => {
    setCollapsedState(value);
    setPeek(false);
    try {
      localStorage.setItem(COLLAPSED_KEY, value ? "1" : "0");
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  }, []);
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!peek) return;
    const onDown = (e: PointerEvent) => {
      if (!asideRef.current?.contains(e.target as Node)) setPeek(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setPeek(false);
    };
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [peek]);
  // Etap 10: udostępnienie (Web Share Target) i starsza zakładka: `/?share_title=…&share_text=…&share_url=…`;
  // nowa zakładka: wycinek z `/#share?…` (zdjęty z adresu w `lib/web-clip.ts`).
  const [shared, setShared] = useState(() => (typeof window !== "undefined" ? (sharedClip(pendingClip()) ?? readShare(new URLSearchParams(window.location.search))) : null));
  // Skrót „Szybkie dodawanie” z ikony aplikacji: `/?quick=1`.
  const [quickOpen, setQuickOpen] = useState(() => typeof window !== "undefined" && (new URLSearchParams(window.location.search).has("quick") || shared !== null));
  const headerSlot = useSyncExternalStore(noSubscribe, headerActions, noHeaderActions);
  // Puste miejsce kliknięte w kalendarzu: okno dodaje na ten dzień i godzinę.
  const [quickSlot, setQuickSlot] = useState<QuickAddSlot | null>(null);
  const openQuickAt = (slot: QuickAddSlot) => {
    setQuickSlot(slot);
    setQuickOpen(true);
  };
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("quick") || SHARE_PARAMS.some((p) => url.searchParams.has(p))) {
      url.searchParams.delete("quick");
      for (const p of SHARE_PARAMS) url.searchParams.delete(p);
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    // Powrót z ekranu zgody Google (`lib/calendars.ts`) → ustawienia z listą kalendarzy.
    if (url.searchParams.has(GOOGLE_RETURN_PARAM)) {
      url.searchParams.delete(GOOGLE_RETURN_PARAM);
      url.searchParams.delete("account");
      url.hash = "#/settings/calendars";
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    }
  }, []);
  // Klik w przypomnienie przy zamkniętej karcie: `/?task=<id>` (Service Worker, M8).
  const [openTaskId, setOpenTaskId] = useState<string | null>(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("task") : null));
  // Panel jako formularz (domyślnie) albo podgląd (ikona oka w wierszu zadania).
  const [openTaskMode, setOpenTaskMode] = useState<TaskPanelMode>("edit");
  // Panel dokumentu (M23) zajmuje to samo miejsce: otwarcie jednego zamyka drugi.
  // Push o dokumencie przy zamkniętej karcie: `/?doc=<id>`.
  const [openDocumentId, setOpenDocumentId] = useState<string | null>(() => (typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("doc") : null));
  const openTask = useCallback((id: string | null, mode: TaskPanelMode = "edit") => {
    setOpenTaskId(id);
    setOpenTaskMode(mode);
    if (id) setOpenDocumentId(null);
  }, []);
  const openDocument = useCallback((id: string | null) => {
    setOpenDocumentId(id);
    if (id) setOpenTaskId(null);
  }, []);
  // Klik poza panelem zadania zamyka go — po obsłudze kliknięcia (zamknięcie przy `pointerdown` przesunęłoby
  // układ pod kursorem), chyba że to kliknięcie otworzyło inne zadanie. Bez zamykania: wiersze i karty zadań
  // (zaznaczanie, odhaczanie, przeciąganie; też obszar z `data-keep-task-panel`, np. oś czasu), okna dialogowe,
  // komunikat z „Cofnij”, pasek boczny (zamyka sam) i pasek przewijania.
  const openTaskRef = useRef(openTaskId ?? (openDocumentId && `doc:${openDocumentId}`));
  useLayoutEffect(() => {
    openTaskRef.current = openTaskId ?? (openDocumentId && `doc:${openDocumentId}`);
  });
  useEffect(() => {
    let pressed: { id: string | null; outside: boolean } | null = null;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      const id = openTaskRef.current;
      const scrollbar = !!target && target.scrollHeight > target.clientHeight && e.offsetX > target.clientWidth;
      pressed = {
        id,
        outside:
          !!id &&
          !!target?.isConnected &&
          e.button === 0 &&
          !scrollbar &&
          !target.closest('aside[aria-label="Zadanie"], [data-task-panel], #sidebar, [role=dialog], [role=status], [data-task-id], [data-document-id], [data-card], [data-keep-task-panel], [data-bulk-bar], [data-notifications]'),
      };
    };
    const onClick = () => {
      const p = pressed;
      pressed = null;
      if (p?.outside && openTaskRef.current === p.id) {
        setOpenTaskId(null);
        setOpenDocumentId(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("click", onClick);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("click", onClick);
    };
  }, []);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.has("task") || url.searchParams.has("doc")) {
      url.searchParams.delete("task");
      url.searchParams.delete("doc");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "open-task" && typeof event.data.taskId === "string") openTask(event.data.taskId);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [openTask]);
  // Klik w powiadomienie w nagłówku (poza `Shell`).
  useEffect(() => {
    const onOpen = (event: Event) => {
      const taskId = (event as CustomEvent<{ taskId?: unknown }>).detail?.taskId;
      if (typeof taskId === "string") openTask(taskId);
    };
    window.addEventListener(OPEN_TASK_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_TASK_EVENT, onOpen);
  }, [openTask]);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const documentId = (event as CustomEvent<{ documentId?: unknown }>).detail?.documentId;
      if (typeof documentId === "string") openDocument(documentId);
    };
    window.addEventListener(OPEN_DOCUMENT_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DOCUMENT_EVENT, onOpen);
  }, [openDocument]);

  const [palette, setPalette] = useState<PaletteMode | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [reminderPopup, setReminderPopup] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);

  const selectedIds = useMemo(() => new Set(selected), [selected]);
  const select = useCallback((id: string, mode: "only" | "toggle" | "range" = "only") => {
    setSelected((current) => {
      if (mode === "toggle") return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      if (mode === "range" && anchor.current) {
        const ids = visibleTaskIds();
        const [a, b] = [ids.indexOf(anchor.current), ids.indexOf(id)].sort((x, y) => x - y);
        if (a! >= 0 && b! >= 0) return ids.slice(a, b! + 1);
      }
      return [id];
    });
    if (mode !== "range") anchor.current = id;
  }, []);

  const ctx: ViewContext = useMemo(() => ({ today, timeZone: settings.timeZone, workspaceId, firstDayOfWeek: settings.firstDayOfWeek }), [today, settings.timeZone, workspaceId, settings.firstDayOfWeek]);

  // Nowe zadania z widoków zbiorczych: Inbox bieżącej przestrzeni, w trybie „Wszystkie” — pierwszej.
  const targetInbox = data.lists.find((l) => l.kind === "inbox" && l.workspaceId === (workspaceId ?? data.workspaces[0]?.id));

  // Licznik „Bez terminu” bez list ukrytych filtrem „Listy” widoku.
  const undatedHidden = settings.views.undated?.hiddenLists;
  const counts = useMemo(() => {
    const inboxIds = new Set(data.lists.filter((l) => l.kind === "inbox").map((l) => l.id));
    const view = selectToday(data.tasks, ctx, { completed: "hidden" });
    const perList = new Map<string, number>();
    const perTag = new Map<string, number>();
    for (const t of data.tasks) {
      if (!isOpen(t) || t.kind !== "task") continue;
      perList.set(t.listId, (perList.get(t.listId) ?? 0) + 1);
      if (!ctx.workspaceId || t.workspaceId === ctx.workspaceId) for (const id of t.tagIds) perTag.set(id, (perTag.get(id) ?? 0) + 1);
    }
    const perFilter = new Map(data.savedFilters.map((f) => [f.id, filterCount(data.tasks, f.query, ctx)]));
    const habits = habitsForDay(data.tasks, data.habitCompletions, ctx.today, ctx.today, ctx.workspaceId).filter((h) => !h.settled).length;
    return { inbox: selectInbox(data.tasks, inboxIds, ctx).length, today: view.overdue.length + view.today.length, overdue: view.overdue.length, undated: selectUndated(data.tasks, ctx, undatedHidden).length, todayTasks: view.today, habits, perList, perTag, perFilter };
  }, [data.tasks, data.lists, data.savedFilters, data.habitCompletions, ctx, undatedHidden]);

  const overdueCount = counts.overdue + useLateCount(counts.todayTasks, settings.timeZone);

  // Kryterium kolumn tablicy `#/board` — per przeglądarka (tablica listy ma je w `view_prefs`).
  const [boardBy, setBoardByState] = useState<BoardBy>(() => {
    try {
      const value = localStorage.getItem("tp-board-by");
      return value && value in BOARD_BY ? (value as BoardBy) : "status";
    } catch {
      return "status";
    }
  });
  const setBoardBy = (by: BoardBy) => {
    setBoardByState(by);
    try {
      localStorage.setItem("tp-board-by", by);
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };

  // „Podzadania” na tablicy `#/board` — per przeglądarka (brak zapisu = tylko główne zadania).
  const [boardSubtasks, setBoardSubtasksState] = useState<boolean | undefined>(() => {
    try {
      return localStorage.getItem("tp-board-subtasks") === "1" || undefined;
    } catch {
      return undefined;
    }
  });
  const setBoardSubtasks = (shown: boolean) => {
    setBoardSubtasksState(shown);
    try {
      localStorage.setItem("tp-board-subtasks", shown ? "1" : "0");
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };

  // Sortowanie kart tablicy `#/board` — też per przeglądarka (`{ by, dir }`; brak = „Ręcznie”).
  const [boardSort, setBoardSortState] = useState<{ by: SortBy; dir: SortDir }>(() => {
    try {
      const value = JSON.parse(localStorage.getItem("tp-board-sort") ?? "null") as { by?: unknown; dir?: unknown } | null;
      const by = typeof value?.by === "string" && value.by in SORT_BY ? (value.by as SortBy) : "manual";
      return { by, dir: by !== "manual" && value?.dir === "desc" ? "desc" : "asc" };
    } catch {
      return { by: "manual", dir: "asc" };
    }
  });
  const setBoardSort = (patch: { sortBy?: SortBy; sortDir?: SortDir }) => {
    const by = "sortBy" in patch ? (patch.sortBy ?? "manual") : boardSort.by;
    const next = { by, dir: by === "manual" ? "asc" : (patch.sortDir ?? ("sortBy" in patch ? "asc" : boardSort.dir)) } as const;
    setBoardSortState(next);
    try {
      localStorage.setItem("tp-board-sort", JSON.stringify(next));
    } catch {
      // Bez pamięci przeglądarki — do odświeżenia.
    }
  };

  // Filtr doraźny (chipy) nad Inbox / Dziś / Nadchodzące / Tablicą — pamiętany per widok do zamknięcia karty (R-06); lista pamięta swój w `view_prefs.filter`.
  const [adhoc, setAdhoc] = useAdhocFilter(userId, routeHash(route));

  // Nowy widok: od góry, a na wąskim ekranie menu się chowa.
  const hash = routeHash(route);
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    void Promise.resolve().then(() => {
      setMenuOpen(false);
      setPeek(false);
      setSelected([]);
    });
  }, [hash]);

  // Zaznaczenie zostaje po akcji (R-12); zadania, które po zmianie danych zniknęły z widoku (usunięte,
  // przeniesione, ukończone tam, gdzie ukończonych nie widać), z niego wypadają. Migawka widocznych
  // wierszy odświeża się też po zmianie widoku i zaznaczenia.
  const shownBefore = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const shown = new Set(visibleTaskIds());
      const before = shownBefore.current;
      shownBefore.current = shown;
      setSelected((current) => keepShownSelection(current, before, shown) as string[]);
    });
    return () => cancelAnimationFrame(frame);
  }, [data.tasks, hash, selected]);

  // „Wyjdź” z trybu skupienia wraca do ostatniego innego widoku.
  const [lastRoute, setLastRoute] = useState<Route>(DEFAULT_ROUTE);
  if (route.view !== "focus" && route.view !== "review" && routeHash(route) !== routeHash(lastRoute)) setLastRoute(route);

  // Oś czasu zostaje zamontowana po pierwszym otwarciu — powrót do niej bez ponownego rysowania.
  const [timelineOpened, setTimelineOpened] = useState(false);
  if (route.view === "timeline" && !timelineOpened) setTimelineOpened(true);
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 2000));
    idle(() => void loadTimeline());
  }, []);

  // Lista tylko do podglądu: ustawienia widoku (filtr, sortowanie, kolumny…) gościa w tej karcie, bo zapis do bazy jest odrzucany.
  const routeListId = route.view === "list" ? route.id : null;
  const localPrefs = useLocalListPrefs(routeListId && data.loaded && !listEditable(data, routeListId) ? routeListId : null);

  if (!data.loaded) return <Splash text="Wczytywanie zadań…" />;

  const foundList = route.view === "list" ? data.lists.find((l) => l.id === route.id) : undefined;
  const list = foundList && localPrefs ? { ...foundList, prefs: localPrefs } : foundList;
  const tag = route.view === "tag" ? data.tags.find((t) => t.id === route.id) : undefined;
  const savedFilter = route.view === "filter" ? data.savedFilters.find((f) => f.id === route.id) : undefined;
  const filterable = ["inbox", "today", "tomorrow", "overdue", "upcoming", "undated", "list", "board"].includes(route.view);
  const smartPrefs = route.view === "inbox" || route.view === "today" || route.view === "tomorrow" || route.view === "overdue" || route.view === "upcoming" || route.view === "undated" || route.view === "tag" || route.view === "filter" ? settings.views[route.view] : undefined;
  const hasColumns = !!(list?.prefs ?? smartPrefs)?.columns?.length;
  const wide = smartPrefs?.view === "kanban" || route.view === "board" || route.view === "calendar" || route.view === "timeline" || list?.prefs.view === "kanban" || list?.prefs.view === "canvas";
  // Widoki dostają zadania po filtrze doraźnym; liczniki paska bocznego liczą się z pełnych danych.
  const query = list ? (list.prefs.filter ?? {}) : adhoc;
  const viewData = filterable && !isEmptyFilter(query) ? { ...data, tasks: applyFilter(data.tasks, query, today) } : data;
  const toolbar = !filterable ? null : list ? (
    <ListFilterBar list={list} store={store} onSaved={(id) => navigate({ view: "filter", id })} />
  ) : (
    <FilterBar query={adhoc} onChange={setAdhoc}>
      <SaveFilter query={adhoc} onSaved={(id) => navigate({ view: "filter", id })} />
    </FilterBar>
  );
  const props = { data: viewData, ctx, targetInbox, toolbar };
  const filterActive = filterable && !isEmptyFilter(query);
  const clearFilter = () => {
    if (!list) return setAdhoc({});
    const prefs = { ...list.prefs };
    delete prefs.filter;
    if (!listEditable(data, list.id)) setLocalListPrefs(list.id, list.prefs, () => ({ filter: undefined }));
    else void store.mutate("lists", list.id, { view_prefs: prefs });
  };
  const boardTasks = route.view === "board" ? viewData.tasks.filter((t) => !workspaceId || t.workspaceId === workspaceId) : [];
  const body =
    route.view === "home" ? (
      <HomeView data={data} ctx={ctx} targetInbox={targetInbox} navigate={navigate} />
    ) : route.view === "inbox" ? (
      <InboxView {...props} />
    ) : route.view === "today" ? (
      <TodayView {...props} aside={<DayPlan key={`${today}:${workspaceId ?? ""}`} data={data} ctx={ctx} settings={settings} />} />
    ) : route.view === "tomorrow" ? (
      <TomorrowView {...props} aside={<DayPlan key={`${tomorrow}:${workspaceId ?? ""}`} data={data} ctx={ctx} settings={settings} date={tomorrow} />} />
    ) : route.view === "overdue" ? (
      <OverdueView {...props} />
    ) : route.view === "upcoming" ? (
      <UpcomingView {...props} />
    ) : route.view === "undated" ? (
      <UndatedView {...props} />
    ) : route.view === "board" ? (
      <>
        <header className="tp-view-header mb-2 flex flex-wrap items-end gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-semibold">Tablica</h1>
            <p className="text-sm text-[var(--muted)]">{workspaceId ? data.workspaces.find((w) => w.id === workspaceId)?.name : "Wszystkie przestrzenie"} — zawęź chipami filtrów</p>
          </div>
          <TaskExportButton title="Tablica" data={data} ctx={ctx} count={boardTasks.length} rows={() => boardTasks.map((task) => ({ task }))} />
        </header>
        {toolbar}
        <Board
          data={data}
          ctx={ctx}
          tasks={boardTasks}
          by={boardBy}
          onBy={setBoardBy}
          subtasks={boardSubtasks}
          onSubtasks={setBoardSubtasks}
          sort={{ ...boardSort, labels: SORT_BY, onChange: setBoardSort }}
          listId={targetInbox?.id}
          showList
          addLabel={targetInbox ? `Dodaj do Inboxu („${data.workspaces.find((w) => w.id === targetInbox.workspaceId)?.name ?? ""}”)` : undefined}
        />
      </>
    ) : route.view === "calendar" ? (
      <>
        <h1 className="sr-only">Kalendarz</h1>
        <CalendarScreen data={data} ctx={ctx} settings={settings} onAdd={openQuickAt} />
      </>
    ) : route.view === "habits" ? (
      <HabitsView data={data} ctx={ctx} targetInbox={targetInbox} navigate={navigate} />
    ) : route.view === "habit" ? (
      <HabitDetail key={route.id} id={route.id} data={data} ctx={ctx} navigate={navigate} />
    ) : route.view === "timeline" ? null : route.view === "focus" && !settings.focus.enabled ? (
      <p className="p-6 text-sm text-[var(--muted)]" data-testid="focus-disabled">
        Tryb skupienia jest wyłączony — włącz go w <a href="#/settings/general" className="text-[var(--accent)] underline">Ustawieniach</a>.
      </p>
    ) : route.view === "focus" ? (
      <FocusScreen key={route.id ?? ""} taskId={route.id ?? null} ctx={ctx} onExit={() => navigate(lastRoute)} navigate={navigate} />
    ) : route.view === "review" ? (
      route.id === "weekly" ? (
        <WeeklyReview ctx={ctx} onExit={() => navigate(lastRoute)} navigate={navigate} />
      ) : (
        <DailyReview ctx={ctx} settings={settings} onExit={() => navigate(lastRoute)} navigate={navigate} />
      )
    ) : route.view === "manage" ? (
      manage
    ) : route.view === "settings" ? (
      settingsView
    ) : route.view === "deliveries" ? (
      <DeliveryLogScreen />
    ) : route.view === "notifications" ? (
      <NotificationsScreen />
    ) : route.view === "search" ? (
      <TaskSearchView data={data} ctx={ctx} />
    ) : route.view === "changelog" ? (
      <ChangelogScreen />
    ) : route.view === "trash" ? (
      <TrashView data={data} store={store} today={today} />
    ) : route.view === "people" ? (
      <CollaboratorsView />
    ) : route.view === "docs" ? (
      <DocumentsView id={route.id} />
    ) : list ? (
      <ListView key={list.id} data={viewData} ctx={ctx} list={list} store={store} toolbar={toolbar} />
    ) : tag ? (
      <TagView key={tag.id} data={data} ctx={ctx} tag={tag} navigate={navigate} />
    ) : savedFilter ? (
      <SavedFilterView key={savedFilter.id} data={data} ctx={ctx} filter={savedFilter} navigate={navigate} />
    ) : route.view === "tag" || route.view === "filter" ? (
      <p className="py-6 text-sm text-[var(--muted)]">{route.view === "tag" ? "Ten tag został usunięty." : "Ten filtr został usunięty."}</p>
    ) : (
      <p className="py-6 text-sm text-[var(--muted)]">Ta lista nie istnieje albo jest zarchiwizowana.</p>
    );

  const content = (
    <>
      <FilterEmptyContext.Provider value={{ active: filterActive, clear: clearFilter }}>{body}</FilterEmptyContext.Provider>
      {timelineOpened ? (
        // Oś czasu wypełnia wysokość obszaru głównego (przewija się sam wykres, nie strona).
        <div hidden={route.view !== "timeline"} className="h-full">
          <TimelineScreen data={data} ctx={ctx} active={route.view === "timeline"} />
        </div>
      ) : null}
    </>
  );

  const workspaces = workspaceId ? data.workspaces.filter((w) => w.id === workspaceId) : data.workspaces;
  // „Wszystkie przestrzenie”: górny Inbox to suma, więc Inbox każdej przestrzeni stoi też na czele jej sekcji.
  // Przy jednej przestrzeni górny Inbox jest właśnie nim — bez powtórki.
  const sectionLists = (id: string) => {
    const own = data.lists.filter((l) => l.workspaceId === id);
    const inbox = workspaceId ? [] : own.filter((l) => l.kind === "inbox");
    return [...inbox, ...own.filter((l) => l.kind !== "inbox")];
  };
  // Tagi przypisane do innych przestrzeni chowają się (otwarty zostaje do wyjścia z jego widoku).
  const sidebarTags = tagsForWorkspace(data.tags, workspaceId, route.view === "tag" ? [route.id] : []);
  const mainNav: NavEntry[] = [
    { route: { view: "home" }, icon: "🏠", label: "Start" },
    { route: { view: "inbox" }, icon: "📥", label: "Inbox", count: counts.inbox },
    { route: { view: "overdue" }, icon: "⏰", label: VIEW_SECTION.overdue, count: overdueCount || undefined, alert: overdueCount > 0 },
    { route: { view: "today" }, icon: "☀️", label: "Dziś", count: counts.today, alert: counts.overdue > 0 },
    { route: { view: "tomorrow" }, icon: "🌅", label: "Jutro" },
    { route: { view: "upcoming" }, icon: "📅", label: "Nadchodzące" },
    { route: { view: "undated" }, icon: "🗂", label: VIEW_SECTION.noDate, count: counts.undated || undefined },
    { route: { view: "board" }, icon: "▦", label: "Tablica" },
    { route: { view: "calendar" }, icon: "🗓", label: "Kalendarz" },
    { route: { view: "timeline" }, icon: "📊", label: "Oś czasu" },
    { route: { view: "habits" }, icon: "🌱", label: "Cykliczne", count: counts.habits || undefined },
    { route: { view: "docs" }, icon: "📄", label: "Dokumenty" },
    ...(settings.focus.enabled ? [{ route: { view: "focus" } as Route, icon: "🎯", label: "Skupienie" }] : []),
  ];
  // Linia oddziela widoki zadań od widoków planowania (od „Tablicy”).
  const boardAt = mainNav.findIndex((n) => n.route.view === "board");
  const navGroups = [mainNav.slice(0, boardAt), mainNav.slice(boardAt)];
  const bottomNav: NavEntry[] = [
    { route: { view: "review", id: "daily" }, icon: "🧭", label: "Przegląd dnia" },
    { route: { view: "review", id: "weekly" }, icon: "🗒️", label: "Przegląd tygodnia" },
    { route: { view: "trash" }, icon: "🗑️", label: "Kosz" },
  ];
  const rail = collapsed && !peek;
  // F4 / lupa: widok szukania; gdy już otwarty — fokus w polu (zaznaczona fraza do nadpisania).
  const openTaskSearch = () => {
    setPeek(false);
    if (route.view === "search") window.dispatchEvent(new Event(FOCUS_SEARCH_EVENT));
    else navigate({ view: "search" });
  };
  const openQuickFromHeader = () => {
    setPeek(false);
    setQuickOpen(true);
  };
  const sideButton = "hidden shrink-0 rounded-md px-2 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--foreground)] md:block";
  // Okno szybkiego dodawania dodaje tam, skąd je wywołano (lista / „Dziś” z dzisiejszym terminem);
  // udostępnione z innej aplikacji / zakładki — zawsze do Inboxu, bez terminu, jak na telefonie (R-09).
  const quickDefaults = shared ? { listId: targetInbox?.id } : list ? { listId: list.id } : route.view === "today" ? { listId: targetInbox?.id, dueDate: today } : route.view === "tomorrow" ? { listId: targetInbox?.id, dueDate: tomorrow } : { listId: targetInbox?.id };

  return (
    <AppEnvProvider value={{ store, data, userId, email, timeZone: settings.timeZone, settings, today, workspaceId, openTask, openTaskId, openTaskMode, openDocument, openDocumentId, selectedIds, select }}>
      <TaskActionsProvider store={store} userId={userId} timeZone={settings.timeZone} tasks={data.tasks}>
        <AttachmentsProvider store={store} userId={userId}>
        <FocusProvider store={store} userId={userId} settings={settings}>
        <ReminderToasts muted={settings.notifications.reminders === "popup"} />
        <ReminderPopup onOpenChange={setReminderPopup} />
        <NotificationToasts store={store} userId={userId} />
        <HabitNotificationActions />
        <ReminderNotificationActions />
        <Keyboard
          blocked={quickOpen || palette !== null || shortcutsOpen || reminderPopup || route.view === "focus" || route.view === "review"}
          selected={selected}
          setSelected={setSelected}
          navigate={navigate}
          openQuick={() => setQuickOpen(true)}
          openPalette={setPalette}
          openSearch={openTaskSearch}
          openShortcuts={() => setShortcutsOpen(true)}
          toggleSidebar={() => setCollapsed(!collapsed)}
        />
        {headerSlot && route.view !== "focus"
          ? createPortal(
              <button
                type="button"
                onClick={openTaskSearch}
                title="Szukaj zadań (F4)"
                aria-label="Szukaj zadań"
                aria-current={route.view === "search" ? "page" : undefined}
                className="flex shrink-0 items-center gap-1.5 rounded-md border border-[var(--line)] px-2 py-1 text-sm text-[var(--muted)] outline-none hover:bg-[var(--hover)] hover:text-[var(--foreground)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                data-testid="header-search"
              >
                <SearchIcon />
                <kbd className="hidden rounded bg-[var(--hover)] px-1.5 text-xs font-normal md:inline">F4</kbd>
              </button>,
              headerSlot,
            )
          : null}
        {headerSlot && route.view !== "focus"
          ? createPortal(
              <button
                type="button"
                onClick={openQuickFromHeader}
                title="Szybkie dodawanie (Q, Ctrl+Spacja)"
                aria-label="Dodaj zadanie"
                className="flex shrink-0 items-center gap-1.5 rounded-md bg-[var(--accent)] px-2.5 py-1 text-sm font-medium text-white outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2"
                data-testid="header-quick-add"
              >
                <span aria-hidden>+</span>
                <span className="hidden sm:inline">Dodaj zadanie</span>
                <kbd className="hidden rounded bg-white/20 px-1.5 text-xs font-normal md:inline">Q</kbd>
              </button>,
              headerSlot,
            )
          : null}
        <div className="relative flex min-h-0 flex-1">
          {route.view === "focus" ? null : (
          <button
            type="button"
            className="fixed right-4 bottom-4 z-20 rounded-full bg-[var(--accent)] px-4 py-2 text-sm font-medium text-white shadow-lg md:hidden"
            aria-expanded={menuOpen}
            aria-controls="sidebar"
            onClick={() => setMenuOpen((o) => !o)}
          >
            {menuOpen ? "Zamknij" : "Menu"}
          </button>
          )}
          {collapsed && peek && route.view !== "focus" ? <div aria-hidden className="hidden w-14 shrink-0 border-r border-[var(--line)] bg-[var(--surface)] md:block" /> : null}
          <aside
            id="sidebar"
            ref={asideRef}
            aria-label="Nawigacja"
            className={`${menuOpen ? "fixed inset-0 z-10 block" : "hidden"} w-full shrink-0 overflow-y-auto border-r border-[var(--line)] bg-[var(--surface)] p-3 text-sm ${route.view === "focus" ? "md:hidden" : "md:block"} ${rail ? "md:static md:w-14 md:px-2" : peek ? "md:absolute md:inset-y-0 md:left-0 md:z-30 md:w-64 md:shadow-xl" : "md:static md:w-64"}`}
            // Każda pozycja panelu bocznego zamyka panel zadania (edycje zapisały się już przy `blur`), a rozwinięty chwilowo — też siebie.
            onClickCapture={(e) => {
              const target = e.target as Element;
              if (openTaskId && target.closest("a, button, select, [role=button]")) setOpenTaskId(null);
              if (peek && target.closest("a")) setPeek(false);
            }}
          >
            {rail ? (
              <div className="hidden flex-col items-center gap-0.5 md:flex">
                <button type="button" onClick={() => setPeek(true)} title="Rozwiń panel boczny ([)" aria-label="Rozwiń panel boczny" aria-expanded={false} className="mb-1 h-9 w-10 rounded-md text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--foreground)]">
                  »
                </button>
                <FocusIndicator navigate={navigate} compact />
                {navGroups.map((group, i) => [
                  i ? <div key={`line-${i}`} className="my-1 w-8 border-t border-[var(--line)]" /> : null,
                  ...group.map((n) => <NavItem key={routeHash(n.route)} {...n} current={route} navigate={navigate} compact />),
                ])}
                <div className="my-1 w-8 border-t border-[var(--line)]" />
                {bottomNav.map((n) => (
                  <NavItem key={routeHash(n.route)} {...n} current={route} navigate={navigate} compact />
                ))}
              </div>
            ) : null}
            {/* Zwinięty: pełna treść tylko schowana — przypomnienia o przeglądzie i licznik skupienia działają dalej. */}
            <div className={rail ? "md:hidden" : undefined}>
            <div className="mb-3 flex gap-1">
              <Select aria-label="Przestrzeń" value={workspaceId ?? ALL} onChange={(e) => writeWorkspace(e.target.value)} className="min-w-0 flex-1">
                <option value={ALL}>Wszystkie przestrzenie</option>
                {data.workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.role === "viewer" ? `${w.name} (podgląd)` : w.role === "editor" ? `${w.name} (udostępniona)` : w.name}
                  </option>
                ))}
              </Select>
              {peek ? (
                <button type="button" onClick={() => setCollapsed(false)} title="Przypnij panel boczny ([)" aria-label="Przypnij panel boczny" className={sideButton}>
                  📌
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => (peek ? setPeek(false) : setCollapsed(true))}
                title={peek ? "Schowaj panel boczny (Esc)" : "Zwiń panel boczny do ikon ([)"}
                aria-label={peek ? "Schowaj panel boczny" : "Zwiń panel boczny"}
                className={sideButton}
              >
                «
              </button>
            </div>
            <FocusIndicator navigate={navigate} />
            <ReviewNudge settings={settings} navigate={navigate} />
            <nav className="flex flex-col gap-0.5">
              {navGroups.map((group, i) => [
                i ? <div key={`line-${i}`} className="my-1 border-t border-[var(--line)]" /> : null,
                ...group.map((n) => <NavItem key={routeHash(n.route)} {...n} current={route} navigate={navigate} />),
              ])}
            </nav>
            {workspaces.length ? (
              <div className="mt-2 border-t border-[var(--line)] pt-1.5 [&>section:first-child]:mt-0">
                {workspaces.map((w) => (
                  <WorkspaceLists key={w.id} name={w.name} color={w.color} role={w.role} members={w.members} lists={sectionLists(w.id)} counts={counts.perList} route={route} navigate={navigate} />
                ))}
              </div>
            ) : null}
            {data.savedFilters.length ? (
              <SidebarSection title="Filtry">
                {data.savedFilters.map((f) => (
                  <NavItem key={f.id} route={{ view: "filter", id: f.id }} current={route} navigate={navigate} icon="⚲" label={f.name} count={counts.perFilter.get(f.id)} />
                ))}
              </SidebarSection>
            ) : null}
            {sidebarTags.length ? (
              <SidebarSection title="Tagi">
                {sidebarTags.map((t) => (
                  <NavItem key={t.id} route={{ view: "tag", id: t.id }} current={route} navigate={navigate} color={t.color} label={`@${t.name}`} count={counts.perTag.get(t.id)} />
                ))}
              </SidebarSection>
            ) : null}
            <nav className="mt-2 flex flex-col gap-0.5 border-t border-[var(--line)] pt-1.5">
              {bottomNav.map((n) => (
                <NavItem key={routeHash(n.route)} {...n} current={route} navigate={navigate} />
              ))}
            </nav>
            </div>
          </aside>
          <main ref={mainRef} className="@container relative min-w-0 flex-1 overflow-y-auto lg:[&:has(~[data-task-panel=full])]:hidden">
            <div className={route.view === "settings" ? "h-full" : `mx-auto w-full p-4 pb-20 [--tp-pad:1rem] sm:p-6 sm:[--tp-pad:1.5rem] ${route.view === "timeline" ? "h-full" : ""} ${wide ? "" : route.view === "docs" ? "max-w-7xl" : route.view === "today" || route.view === "tomorrow" || route.view === "home" ? (hasColumns && (route.view === "today" || route.view === "tomorrow") ? "max-w-7xl" : "max-w-5xl") : hasColumns ? "max-w-6xl" : route.view === "manage" ? "max-w-5xl" : "max-w-3xl"}`}>{content}</div>
          </main>
          {openTaskId ? <TaskPanel key={openTaskId} taskId={openTaskId} /> : openDocumentId ? <DocumentPanel key={openDocumentId} documentId={openDocumentId} /> : null}
        </div>
        {/* Jedno zaznaczone zadanie otwarte w panelu — akcje są w panelu, a pasek zasłaniałby go na wąskim ekranie. */}
        {selected.length && !(openTaskId && selected.length === 1 && selected[0] === openTaskId) && route.view !== "focus" && route.view !== "review" && palette === null ? <BulkBar selected={selected} setSelected={setSelected} openPalette={setPalette} /> : null}
        <QuickAddDialog
          key={shared ? "shared" : "quick"}
          open={quickOpen}
          onClose={() => {
            setQuickOpen(false);
            setQuickSlot(null);
            setShared(null);
            dropClip();
          }}
          {...quickDefaults}
          slot={quickSlot}
          heading={quickSlot ? `Nowe zadanie: ${dayLabel(quickSlot.date)}${quickSlot.time ? `, ${quickSlot.time}` : ""}` : undefined}
          {...(shared && { initialText: shared.text, link: shared.url ? { url: shared.url, shared: true } : undefined, clip: shared.clip, placeholder: "Zadanie z udostępnionego linku" })}
        />
        {palette ? (
          <PaletteHost
            mode={palette}
            setMode={setPalette}
            selected={selected}
            navigate={navigate}
            openQuick={() => setQuickOpen(true)}
            openShortcuts={() => setShortcutsOpen(true)}
            settings={settings}
          />
        ) : null}
        {shortcutsOpen ? <ShortcutsDialog onClose={() => setShortcutsOpen(false)} /> : null}
        </FocusProvider>
        </AttachmentsProvider>
      </TaskActionsProvider>
    </AppEnvProvider>
  );
}

// „Dokumenty” w pasku bocznym świecą się w każdym folderze.
const sameRoute = (a: Route, b: Route) => routeHash(a) === routeHash(b) || (a.view === "docs" && b.view === "docs");

const COLLAPSED_KEY = "tp-sidebar-collapsed";

type NavEntry = { route: Route; icon: string; label: string; count?: number; alert?: boolean };

/** Sekcja paska bocznego zwijana kliknięciem w nagłówek (stan per przeglądarka). */
/** Chipy filtra listy: zapis w `view_prefs.filter` tej listy (synchronizowany), więc wybór wraca po powrocie do listy. */
function ListFilterBar({ list, store, onSaved }: { list: List; store: TabStore; onSaved: (id: string) => void }) {
  const { notify } = useTaskActions();
  const query = list.prefs.filter ?? {};
  const { data } = useAppEnv();
  const onChange = (next: FilterQuery) => {
    const prefs = { ...list.prefs };
    delete prefs.filter;
    if (!isEmptyFilter(next)) prefs.filter = next;
    if (!listEditable(data, list.id)) return setLocalListPrefs(list.id, list.prefs, () => ({ filter: prefs.filter }));
    void store.mutate("lists", list.id, { view_prefs: prefs }).catch((e: unknown) => notify(e instanceof Error ? e.message : String(e)));
  };
  return (
    <FilterBar query={query} onChange={onChange} hide={["lists"]}>
      <SaveFilter query={query} scope={{ lists: [list.id] }} onSaved={onSaved} />
    </FilterBar>
  );
}

function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  const key = `tp-section-${title}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== "0";
    } catch {
      return true;
    }
  });
  return (
    <section className="mt-4">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
            try {
              localStorage.setItem(key, open ? "0" : "1");
            } catch {
              // Bez pamięci przeglądarki — tylko do odświeżenia.
            }
          }}
          className="mb-1 flex w-full items-center gap-1 px-2 text-left text-xs font-semibold tracking-wide text-[var(--muted)] uppercase hover:text-[var(--foreground)]"
        >
          <span aria-hidden>{open ? "▾" : "▸"}</span> {title}
        </button>
      </h2>
      {open ? <nav className="flex flex-col gap-0.5">{children}</nav> : null}
    </section>
  );
}

function NavItem({
  route,
  current,
  navigate,
  icon,
  color,
  label,
  count,
  alert,
  project,
  compact,
  badge,
}: {
  route: Route;
  current: Route;
  navigate: (route: Route) => void;
  icon?: string;
  color?: string | null;
  label: string;
  count?: number;
  alert?: boolean;
  /** Projekt: znacznik w kształcie rombu (lista — kropka). */
  project?: boolean;
  /** Zwinięty pasek boczny: sama ikona, nazwa w podpowiedzi, licznik jako plakietka. */
  compact?: boolean;
  /** Ikona udostępnienia listy (core `listShareBadge`). */
  badge?: ListShareBadge | null;
}) {
  const active = sameRoute(route, current);
  if (compact)
    return (
      <a
        href={routeHash(route)}
        onClick={(e) => {
          e.preventDefault();
          navigate(route);
        }}
        aria-current={active ? "page" : undefined}
        title={count ? `${label} (${count})` : label}
        className={`relative flex h-9 w-10 items-center justify-center rounded-md ${active ? "bg-[var(--hover)]" : "hover:bg-[var(--hover)]"}`}
      >
        <span aria-hidden>{icon}</span>
        <span className="sr-only">{label}</span>
        {count ? (
          <span
            className={`absolute -top-0.5 -right-1 min-w-4 rounded-full px-1 text-center text-[10px] leading-4 ${alert ? "bg-[var(--danger)] font-semibold text-white" : "border border-[var(--line)] bg-[var(--surface)] text-[var(--muted)]"}`}
          >
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </a>
    );
  return (
    <a
      href={routeHash(route)}
      onClick={(e) => {
        e.preventDefault();
        navigate(route);
      }}
      aria-current={active ? "page" : undefined}
      className={`flex items-center gap-2 rounded-md px-2 py-1.5 ${active ? "bg-[var(--hover)] font-medium" : "hover:bg-[var(--hover)]"}`}
    >
      {icon ? (
        <span aria-hidden className="w-5 text-center">
          {icon}
        </span>
      ) : (
        <span aria-hidden className="flex w-5 justify-center">
          <span className={`h-2.5 w-2.5 ${project ? "rotate-45 rounded-[2px]" : "rounded-full"}`} style={{ background: color ?? "var(--muted)" }} />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge ? (
        <span className="shrink-0 text-xs opacity-70" title={badge.label} aria-label={badge.label} data-testid="list-share-badge">
          {badge.icon}
        </span>
      ) : null}
      {count ? <span className={`text-xs ${alert ? "font-semibold text-[var(--danger)]" : "text-[var(--muted)]"}`}>{count}</span> : null}
    </a>
  );
}

function WorkspaceLists({
  name,
  color,
  role,
  members,
  lists,
  counts,
  route,
  navigate,
}: {
  name: string;
  color: string | null;
  role: Workspace["role"];
  members: number;
  lists: List[];
  counts: Map<string, number>;
  route: Route;
  navigate: (route: Route) => void;
}) {
  return (
    <section className="mt-4">
      <h2 className="mb-1 flex items-center gap-2 px-2 text-xs font-semibold tracking-wide text-[var(--muted)] uppercase">
        <span className="h-2 w-2 rounded-full" style={{ background: color ?? "var(--muted)" }} />
        {name}
        {role === "editor" || role === "viewer" ? (
          <span className="font-normal tracking-normal normal-case" title={role === "viewer" ? "Udostępniona Ci do podglądu" : "Udostępniona Ci do edycji"}>
            {role === "viewer" ? "· podgląd" : "· udostępniona"}
          </span>
        ) : null}
      </h2>
      {lists.length ? (
        <nav className="flex flex-col gap-0.5">
          {lists.map((l) => (
            <NavItem key={l.id} route={{ view: "list", id: l.id }} current={route} navigate={navigate} color={l.color} label={l.name} project={l.kind === "project"} count={counts.get(l.id)} badge={listShareBadge(role, l.guestAccess, members)} />
          ))}
        </nav>
      ) : (
        <p className="px-2 text-xs text-[var(--muted)]">Brak list</p>
      )}
    </section>
  );
}

// ── Klawiatura i polecenia ───────────────────────────────────────────────────────────────────

/** Tryb skupienia z zadaniem (zaznaczonym albo otwartym) albo bez. */
const focusRoute = (taskId: string | null | undefined): Route => (taskId ? { view: "focus", id: taskId } : { view: "focus" });

/** Miejsce w górnej belce (`AppHeader`), do którego `Shell` wstawia przycisk „+ Dodaj zadanie”. */
export const HEADER_ACTIONS_ID = "tp-header-actions";
const noSubscribe = () => () => undefined;
const headerActions = () => document.getElementById(HEADER_ACTIONS_ID);
const noHeaderActions = () => null;

/** Parametry udostępnienia (manifest `share_target`, zakładka w „Ustawieniach”). */
export const SHARE_PARAMS = ["share_title", "share_text", "share_url"] as const;

interface Shared {
  text: string;
  url: string | null;
  clip?: WebClip;
}

function sharedClip(clip: WebClip | null): Shared | null {
  return clip && { ...sharedText({ title: clip.title, url: clip.url }), clip };
}

function readShare(params: URLSearchParams): Shared | null {
  if (!SHARE_PARAMS.some((p) => params.get(p))) return null;
  const result = sharedText({ title: params.get("share_title"), text: params.get("share_text"), url: params.get("share_url") });
  return result.text ? result : null;
}

const GO: Record<string, Route> = { s: { view: "home" }, i: { view: "inbox" }, t: { view: "today" }, z: { view: "overdue" }, u: { view: "upcoming" }, b: { view: "undated" }, k: { view: "board" }, c: { view: "calendar" }, o: { view: "timeline" }, h: { view: "habits" } };

/** Akcja na zaznaczonych z dymkiem „Cofnij”. */
function useBulk(selected: readonly string[]) {
  const { data, today, timeZone, userId, store } = useAppEnv();
  const { run, notify } = useTaskActions();
  return useCallback(
    async (action: BulkAction, label: string) => {
      let tasks = data.tasks.filter((t) => selected.includes(t.id));
      if (!tasks.length) return notify("Najpierw zaznacz zadanie (klik albo J / K).");
      const now = new Date();
      // M23: brakujące dokumenty — jedno pytanie na całe zaznaczenie.
      const gate = action.kind === "complete" ? await confirmDocGate(store, tasks, now) : null;
      if (action.kind === "complete") {
        if (!gate) return;
        tasks = tasks.filter((t) => !gate.skip.has(t.id));
        if (!tasks.length) return;
      }
      const { ops, undo } = bulkTaskOps(tasks, data.tasks, action, { today, now, timeZone, tagScope: { userId, tags: data.tags } });
      if (gate && ops.length) {
        ops.push(...gate.waive.ops);
        undo.push(...gate.waive.undo);
      }
      if (!ops.length || (action.kind === "assignee" && ops.length === (action.prepare?.length ?? 0))) return notify("Nic do zmiany.");
      if (action.kind === "delete" && !(await confirmTrash(tasks.map((t) => t.title), ops.length - tasks.length))) return;
      void run(ops, { text: `${label}: ${tasks.length === 1 ? `„${tasks[0]!.title}”` : plural(tasks.length, ["zadanie", "zadania", "zadań"])}`, undo });
    },
    [data.tasks, data.tags, userId, selected, today, timeZone, run, notify, store],
  );
}

/**
 * Pasek akcji na zaznaczonych (jak na telefonie, `M/components/task-list.tsx` `BulkBar`): te same akcje co
 * skróty E / T / M / D / 1–4 / → / Del, widoczne bez znajomości klawiszy. Nad dymkiem „Cofnij” (ten stoi niżej).
 */
function BulkBar({ selected, setSelected, openPalette }: { selected: readonly string[]; setSelected: (ids: string[]) => void; openPalette: (mode: PaletteMode) => void }) {
  const { data } = useAppEnv();
  const bulk = useBulk(selected);
  const count = data.tasks.reduce((n, t) => (selected.includes(t.id) ? n + 1 : n), 0);
  if (!count) return null;
  const items: { label: string; title: string; onClick: () => void; danger?: boolean }[] = [
    { label: "✓", title: "Ukończ zaznaczone (E)", onClick: () => bulk({ kind: "complete" }, "Ukończono") },
    { label: "Dziś", title: "Na dziś (T)", onClick: () => bulk({ kind: "today" }, "Na dziś") },
    { label: "Jutro", title: "Na jutro (M)", onClick: () => bulk({ kind: "tomorrow" }, "Na jutro") },
    { label: "📅", title: "Wybierz termin… (D)", onClick: () => openPalette("date") },
    { label: "!", title: "Zmień priorytet… (1–4)", onClick: () => openPalette("priority") },
    { label: "→", title: "Przenieś do listy…", onClick: () => openPalette("move") },
    { label: "#", title: "Dodaj albo zdejmij tag…", onClick: () => openPalette("tag") },
    { label: "👤", title: "Zmień odpowiedzialnego…", onClick: () => openPalette("assignee") },
    { label: "🗑", title: "Przenieś do kosza (Del)", onClick: () => bulk({ kind: "delete" }, "W koszu"), danger: true },
  ];
  return (
    <div
      role="toolbar"
      aria-label="Akcje na zaznaczonych"
      data-bulk-bar
      data-testid="bulk-bar"
      className="fixed bottom-16 left-1/2 z-30 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-0.5 overflow-x-auto rounded-full border border-[var(--line)] bg-[var(--surface)] px-1.5 py-1 text-sm shadow-lg"
    >
      <button
        type="button"
        onClick={() => setSelected([])}
        title="Anuluj zaznaczenie (Esc)"
        aria-label={`Anuluj zaznaczenie (${count})`}
        className="flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 hover:bg-[var(--hover)]"
      >
        <span aria-hidden className="text-[var(--muted)]">
          ✕
        </span>
        <span className="font-semibold tabular-nums">{count}</span>
      </button>
      <span aria-hidden className="mx-0.5 h-5 border-l border-[var(--line)]" />
      {items.map((item) => (
        <button
          key={item.label}
          type="button"
          onClick={item.onClick}
          title={item.title}
          aria-label={item.title}
          className={`shrink-0 rounded-full px-2.5 py-1 font-semibold hover:bg-[var(--hover)] ${item.danger ? "text-[var(--danger)]" : "text-[var(--accent)]"}`}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** Skróty klawiszowe (M17); jednoklawiszowe nie działają w polach tekstowych ani przy otwartym oknie. */
/** Przypomnienie push przy otwartej karcie — także dymek w aplikacji (M8); w trybie okna na środku ekranu — bez dymka. */
function ReminderToasts({ muted }: { muted: boolean }) {
  const { notify } = useTaskActions();
  useEffect(() => {
    if (!("serviceWorker" in navigator) || muted) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "reminder") notify(`🔔 ${event.data.title ?? "Przypomnienie"}${event.data.body ? ` — ${event.data.body}` : ""}`);
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [notify, muted]);
  return null;
}

function Keyboard({
  blocked,
  selected,
  setSelected,
  navigate,
  openQuick,
  openPalette,
  openSearch,
  openShortcuts,
  toggleSidebar,
}: {
  blocked: boolean;
  selected: string[];
  setSelected: (ids: string[]) => void;
  navigate: (route: Route) => void;
  openQuick: () => void;
  openPalette: (mode: PaletteMode) => void;
  openSearch: () => void;
  openShortcuts: () => void;
  toggleSidebar: () => void;
}) {
  const { openTask, openTaskId, openTaskMode, data } = useAppEnv();
  // Otwarte zadanie z kosza (podgląd) nie wchodzi do trybu skupienia.
  const focusTaskId = selected.at(-1) ?? (data.tasks.some((t) => t.id === openTaskId) ? openTaskId : null);
  const focusOn = useFocus().settings.enabled;
  const bulk = useBulk(selected);
  const pendingG = useRef(0);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      if (ctrl && event.code === "Space") {
        event.preventDefault();
        return openQuick();
      }
      if (ctrl && event.key.toLowerCase() === "k") {
        event.preventDefault();
        if (!blocked) openPalette("all");
        return;
      }
      // F4 — szukanie zadań, także z pola tekstowego (klawisz funkcyjny niczego nie wpisuje).
      if (event.key === "F4" && !ctrl && !event.altKey) {
        event.preventDefault();
        if (!blocked) openSearch();
        return;
      }
      if (blocked || ctrl || event.altKey || isTyping(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

      // Sekwencja G → I / T / U, najwyżej sekundę po G.
      if (Date.now() - pendingG.current < 1000 && GO[key]) {
        pendingG.current = 0;
        event.preventDefault();
        return navigate(GO[key]);
      }
      pendingG.current = 0;

      // Shift — rozszerzenie zaznaczenia od pierwszego zaznaczonego (zakres w kolejności na ekranie).
      const move = (delta: number, extend: boolean) => {
        const ids = visibleTaskIds();
        if (!ids.length) return;
        const last = selected.at(-1);
        const at = last ? ids.indexOf(last) : -1;
        const next = ids[at === -1 ? (delta > 0 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, at + delta))]!;
        const anchor = extend && selected.length ? ids.indexOf(selected[0]!) : -1;
        if (anchor >= 0) {
          const end = ids.indexOf(next);
          const range = anchor <= end ? ids.slice(anchor, end + 1) : ids.slice(end, anchor + 1).reverse();
          setSelected(range);
        } else setSelected([next]);
        // J / K przy otwartym panelu zostaje w jego trybie.
        if (openTaskId) openTask(next, openTaskMode);
        document.querySelector(`main [data-task-id="${next}"]`)?.scrollIntoView({ block: "nearest" });
      };

      const handlers: Record<string, () => void> = {
        g: () => void (pendingG.current = Date.now()),
        q: openQuick,
        "/": () => openPalette("search"),
        "?": openShortcuts,
        "[": toggleSidebar,
        j: () => move(1, event.shiftKey),
        k: () => move(-1, event.shiftKey),
        Enter: () => openTask(selected.at(-1)!),
        Escape: () => (openTaskId ? openTask(null) : setSelected([])),
        e: () => bulk({ kind: "complete" }, "Ukończono"),
        t: () => bulk({ kind: "today" }, "Na dziś"),
        m: () => bulk({ kind: "tomorrow" }, "Na jutro"),
        d: () => (selected.length ? openPalette("date") : bulk({ kind: "today" }, "")),
        Delete: () => bulk({ kind: "delete" }, "W koszu"),
        "1": () => bulk({ kind: "priority", priority: 1 }, "Priorytet krytyczny"),
        "2": () => bulk({ kind: "priority", priority: 2 }, "Priorytet wysoki"),
        "3": () => bulk({ kind: "priority", priority: 3 }, "Priorytet średni"),
        "4": () => bulk({ kind: "priority", priority: 4 }, "Priorytet niski"),
        ...(focusOn && { f: () => navigate(focusRoute(focusTaskId)) }),
      };
      const handler = handlers[key];
      // Enter bez zaznaczenia zostaje przyciskom i linkom (także w pasku akcji na zaznaczonych).
      if (!handler || (key === "Enter" && (!selected.length || (event.target instanceof Element && event.target.closest("[data-bulk-bar]"))))) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [blocked, selected, setSelected, navigate, openQuick, openPalette, openSearch, openShortcuts, toggleSidebar, openTask, openTaskId, openTaskMode, focusTaskId, bulk, focusOn]);

  return null;
}

/** Paleta i wykonanie wybranego polecenia. */
function PaletteHost({
  mode,
  setMode,
  selected,
  navigate,
  openQuick,
  openShortcuts,
  settings,
}: {
  mode: PaletteMode;
  setMode: (mode: PaletteMode | null) => void;
  selected: string[];
  navigate: (route: Route) => void;
  openQuick: () => void;
  openShortcuts: () => void;
  settings: ProfileSettings;
}) {
  const { data, store, userId, email, openTask, openDocument, select } = useAppEnv();
  const { notify, run } = useTaskActions();
  const bulk = useBulk(selected);
  const displayName = useLocalQuery<{ display_name: string | null }>(store, "select display_name from profiles where id = ?", [userId], ["profiles"]).rows[0]?.display_name ?? null;
  const close = () => setMode(null);
  const then = (work: () => void) => {
    close();
    work();
  };

  const onPick = (pick: PalettePick) => {
    if (pick.kind === "priority") return then(() => bulk({ kind: "priority", priority: pick.priority }, "Priorytet"));
    if (pick.kind === "move") return then(() => bulk({ kind: "move", listId: pick.listId }, `Przeniesiono do „${data.lists.find((l) => l.id === pick.listId)?.name}”`));
    if (pick.kind === "date") return then(() => (pick.date ? bulk({ kind: "date", date: pick.date as LocalDate }, "Nowy termin") : bulk({ kind: "someday" }, "Bez terminu")));
    if (pick.kind === "workspace") return then(() => writeWorkspace(pick.workspaceId ?? ALL));
    if (pick.kind === "tag")
      return then(() => (pick.remove && pick.tagId ? bulk({ kind: "removeTag", tagId: pick.tagId }, `Bez tagu „${pick.name}”`) : bulk({ kind: "addTag", name: pick.name }, `Tag „${pick.name}”`)));
    if (pick.kind === "assignee") {
      return then(() => {
        if (!pick.self) return bulk({ kind: "assignee", collaboratorId: pick.collaboratorId }, pick.collaboratorId ? `Odpowiedzialny: ${data.collaborators.find((c) => c.id === pick.collaboratorId)?.name ?? "?"}` : "Odpowiedzialny: twórca zadania");
        // „Ja”: własny wpis (może dopiero powstać — bez cofania), potem zmiana na zaznaczonych.
        const self = assignSelfOps(data.collaborators, { userId, email, displayName }, selected[0] ?? "", []);
        if (!self.ok) return notify(self.error);
        bulk({ kind: "assignee", collaboratorId: self.collaboratorId, prepare: self.ops.filter((o) => o.table !== "tasks") }, "Odpowiedzialny: Ja");
      });
    }
    if (pick.kind === "send") {
      return then(() => {
        if (!selected.length) return notify("Zaznacz zadania do wysłania.");
        void run(pluginRequestOps(userId, pick.ruleId, selected), { text: `Wysyłka czeka na serwer: ${plural(selected.length, ["zadanie", "zadania", "zadań"])}` });
      });
    }

    const { item } = pick;
    if (item.kind === "task") {
      const task = data.tasks.find((t) => t.id === item.id);
      // Zadanie otwiera się w panelu w bieżącym widoku (zajrzenie w opis nie zmienia miejsca); „Pokaż na liście ›” w panelu przenosi.
      return then(() => {
        if (!task) return;
        select(task.id);
        openTask(task.id);
        document.querySelector(`main [data-task-id="${task.id}"]`)?.scrollIntoView({ block: "center" });
      });
    }
    if (item.kind === "document") return then(() => openDocument(item.id.slice("document:".length)));
    if (item.kind === "list") return then(() => navigate({ view: "list", id: item.id.slice("list:".length) }));
    if (item.kind === "workspace") return then(() => writeWorkspace(item.id.slice("workspace:".length)));
    if (item.kind === "tag") return then(() => navigate({ view: "tag", id: item.id.slice("tag:".length) }));
    if (item.kind === "filter") return then(() => navigate({ view: "filter", id: item.id.slice("filter:".length) }));

    const actions: Record<string, () => void> = {
      "view.home": () => then(() => navigate({ view: "home" })),
      "view.inbox": () => then(() => navigate({ view: "inbox" })),
      "view.today": () => then(() => navigate({ view: "today" })),
      "view.overdue": () => then(() => navigate({ view: "overdue" })),
      "view.upcoming": () => then(() => navigate({ view: "upcoming" })),
      "view.undated": () => then(() => navigate({ view: "undated" })),
      "view.kanban": () => then(() => navigate({ view: "board" })),
      "view.calendar": () => then(() => navigate({ view: "calendar" })),
      "view.timeline": () => then(() => navigate({ view: "timeline" })),
      "view.habits": () => then(() => navigate({ view: "habits" })),
      "focus.start": () => then(() => navigate(focusRoute(selected.at(-1) ?? null))),
      "review.daily": () => then(() => navigate({ view: "review", id: "daily" })),
      "review.weekly": () => then(() => navigate({ view: "review", id: "weekly" })),
      "task.quick_add": () => then(openQuick),
      "task.complete": () => then(() => bulk({ kind: "complete" }, "Ukończono")),
      "task.today": () => then(() => bulk({ kind: "today" }, "Na dziś")),
      "task.tomorrow": () => then(() => bulk({ kind: "tomorrow" }, "Na jutro")),
      "task.delete": () => then(() => bulk({ kind: "delete" }, "W koszu")),
      "task.priority": () => setMode("priority"),
      "task.move": () => setMode("move"),
      "task.tag": () => setMode("tag"),
      "task.assignee": () => setMode("assignee"),
      "plugin.send": () => setMode("send"),
      "task.date": () => setMode("date"),
      "workspace.switch": () => setMode("workspace"),
      "list.new_project": () => then(() => navigate({ view: "manage" })),
      "app.search": () => setMode("search"),
      "app.task_search": () => then(() => navigate({ view: "search" })),
      "app.palette": () => setMode("all"),
      "app.shortcuts": () => then(openShortcuts),
      "app.theme": () =>
        then(() => {
          const theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
          void store.mutate("profiles", userId, { settings: { ...settings, theme, onboarded: true } }).catch((e: unknown) => notify(String(e)));
        }),
    };
    actions[item.id]?.();
  };

  return <CommandPalette key={mode} mode={mode} onClose={close} onPick={onPick} />;
}
