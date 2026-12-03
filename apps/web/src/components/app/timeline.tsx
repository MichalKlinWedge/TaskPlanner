"use client";

/**
 * Oś czasu (M12, Etap 6): SVAR React Gantt (D18) nad `core/timeline.ts` — projekty → zadania →
 * podzadania, paski od `start_date` do `due_date`, postęp, linia „dziś”, skale dzień / tydzień /
 * miesiąc. Przesunięcie i rozciągnięcie paska zapisuje daty (`timelineChangeOps`, z „Przesuń zależne”
 * albo „Tylko to zadanie”), pasek projektu przesuwa cały projekt (`shiftProjectOps`). Klik w wiersz
 * albo pasek zadania otwiera panel zadania (oko w wierszu — podgląd), a projektu — listę projektu; kółko przy
 * tytule (jak na liście) pokazuje i zmienia ukończenie, ukończone są przekreślone, a przełącznik „Ukończone” je
 * ukrywa (`withDone`). Zależność
 * koniec→początek: przeciągnięcie z końca paska na początek drugiego — zapis dopiero po
 * `addDependencyOps` (blokada cyklu; SVAR cykle przyjmuje). Naruszenia: czerwone paski i strzałki
 * oraz lista z „Popraw”. „Ścieżka krytyczna” (core `criticalPath`, zapas w dniach roboczych z ustawień) barwi
 * zadania bez zapasu, ich zależności i paski ich zadań nadrzędnych na pomarańczowo (zadania z zapasem prowadzące do nich — jaśniej), ich całe wiersze daje na czerwonawym tle, dodaje kolumnę „Zapas” i podsumowanie projektów. Filtr „Projekty” ukrywa wybrane projekty (pamiętany w przeglądarce; nowy projekt
 * jest widoczny), „Eksport XLSX” zapisuje widoczne wiersze osi (`timelineSheet` + `xlsxWorkbook`).
 * Pole nad osią dodaje zadania do wybranego projektu (składnia szybkiego dodawania jak na listach), a „+” w
 * wierszu siatki — podzadanie zadania albo zadanie do tego projektu (rozwija zwinięty wiersz).
 *
 * SVAR dostaje dane tylko z lokalnej bazy: własnych zmian SVAR (dodanie zależności, przeciąganie
 * w siatce, edytor) nie przepuszczamy. Widok zostaje zamontowany po pierwszym otwarciu (`active` =
 * widoczny); ukryty nie przelicza danych, więc nie spowalnia innych widoków.
 */
import { Locale } from "@svar-ui/react-core";
import { Gantt, Willow, WillowDark, type IApi, type IColumnConfig, type ILink, type IScaleConfig, type ITask } from "@svar-ui/react-gantt";
import "@svar-ui/react-gantt/all.css";
import {
  addDays,
  addDependencyOps,
  canAddSubtask,
  contrastRatio,
  daysBetween,
  dependencyErrorText,
  documentFromRow,
  documentTimeline,
  dayMonth,
  isOpen,
  plural,
  projectFilterLabel,
  READONLY_LIST_NOTE,
  removeDependencyOps,
  shiftProjectOps,
  TASK_STATUS,
  taskDocumentFromRow,
  timelineChangeOps,
  timelineFileName,
  timelineGridSheet,
  timelineModel,
  timelineRowSpans,
  timelineSheet,
  visibleProjects,
  type Dependency,
  type LocalDate,
  type ProfileSettings,
  type Span,
  type TimelineModel,
  type ViewContext,
  type ViewTask,
} from "@taskplanner/core";
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type SyntheticEvent } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { useDependencies } from "@/lib/dependencies";
import { useLocalQuery } from "@/lib/local-store";
import { GANTT_PL } from "@/lib/gantt-locale";
import { useRoute } from "@/lib/route";

import { useAppEnv } from "./app-env";
import { ExportButton } from "./export";
import { Check, Popover } from "./filter-bar";
import { keyForTaskPanel } from "./full-view";
import { PeopleBadges } from "./people-badges";
import { QuickAdd } from "./quick-add";
import { DoneCircle, useTaskActions } from "./task-item";
import { EyeIcon } from "./ui";

type Scale = "day" | "week" | "month";
const SCALE_KEY = "tp-timeline-scale";
const CASCADE_KEY = "tp-timeline-cascade";
const HIDDEN_KEY = "tp-timeline-hidden";
const UNDATED_KEY = "tp-timeline-undated";
const DONE_KEY = "tp-timeline-done";
const CRITICAL_KEY = "tp-timeline-critical";
const WIDTHS_KEY = "tp-timeline-widths";
const ADD_PROJECT_KEY = "tp-timeline-add-project";
type DocRow = Record<string, string | number | null>;
const PROJECT = "p:";
/** Kamień milowy dokumentu (M23): wiersz `d:<id dokumentu>` pod projektem — tylko do podglądu. */
const DOC = "d:";
/** Wysokość wiersza osi (`cellHeight` SVAR) — też dla pasów ścieżki krytycznej na wykresie. */
const ROW_HEIGHT = 34;

/** Wiersz osi (zadanie albo `PROJECT` + id listy) na liście, którą użytkownik może edytować. */
const rowEditable = (d: AppData, rowId: string): boolean => {
  const listId = rowId.startsWith(PROJECT) ? rowId.slice(PROJECT.length) : d.tasks.find((t) => t.id === rowId)?.listId;
  return !listId || listEditable(d, listId);
};

const pad = (n: number) => String(n).padStart(2, "0");
/** Daty osi w lokalnej północy przeglądarki (dni bez stref — jak `due_date`). */
const toDate = (d: LocalDate) => new Date(`${d}T00:00:00`);
const fromDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` as LocalDate;

const SCALES: Record<Scale, { label: string; cellWidth: number; scales: IScaleConfig[] }> = {
  day: {
    label: "Dzień",
    cellWidth: 30,
    scales: [
      { unit: "month", step: 1, format: "%F %Y" },
      { unit: "day", step: 1, format: "%j" },
    ],
  },
  week: {
    label: "Tydzień",
    cellWidth: 84,
    scales: [
      { unit: "month", step: 1, format: "%F %Y" },
      { unit: "week", step: 1, format: (d: Date) => `${d.getDate()}.${pad(d.getMonth() + 1)}` },
    ],
  },
  month: {
    label: "Miesiąc",
    cellWidth: 120,
    scales: [
      { unit: "year", step: 1, format: "%Y" },
      { unit: "month", step: 1, format: "%F" },
    ],
  },
};

const shortDay = (d: unknown) => (d instanceof Date ? `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)}` : "");
const tasksById = new WeakMap<readonly ViewTask[], Map<string, ViewTask>>();
/** „+” w wierszu siatki (id wiersza osi): podzadanie zadania albo zadanie projektu. */
const AddRowContext = createContext<((rowId: string) => void) | null>(null);
/** Zatrzymuje początek przeciągania wiersza siatki SVAR (kolejność na osi wynika z dat, nie z ręcznego układu). */
const stopRowDrag = (e: SyntheticEvent) => {
  if ((e.target as Element).closest?.(".wx-table-container .wx-row[data-id]")) e.stopPropagation();
};

const rowTask = (tasks: readonly ViewTask[], id: string): ViewTask | undefined => {
  let byId = tasksById.get(tasks);
  if (!byId) tasksById.set(tasks, (byId = new Map(tasks.map((t) => [t.id, t]))));
  return byId.get(id);
};
/**
 * Tytuł w siatce jak wiersz listy: kółko ukończenia w kolorze priorytetu (odhacza; status w środku — pół = w trakcie,
 * „‖” = oczekuje, ✓ = gotowe — i w dymku), znaczki osób (odpowiedzialny, uczestnicy); projekt — sam tytuł. „+” na edytowalnej liście dodaje
 * podzadanie, oko otwiera podgląd zadania (jak na liście).
 */
function TitleCell({ row: cellRow }: { row: object }) {
  const row = cellRow as { id?: unknown; text?: unknown };
  const { data, openTask, openTaskId, openTaskMode, select } = useAppEnv();
  const { toggle } = useTaskActions();
  const onAdd = useContext(AddRowContext);
  const id = String(row.id);
  const task = rowTask(data.tasks, id);
  const title = String(row.text ?? "");
  const project = id.startsWith(PROJECT);
  const canAdd = !!onAdd && (project ? listEditable(data, id.slice(PROJECT.length)) : !!task && task.kind === "task" && listEditable(data, task.listId) && canAddSubtask(data.tasks, task.id));
  return (
    // Oko stoi zawsze przy prawej krawędzi (przygaszone jak na liście; tytuł kończy się przed nim), „+” dochodzi obok
    // niego nakładką po najechaniu na wiersz albo przy fokusie — w wąskiej kolumnie tytuł nie traci więcej miejsca.
    <span className={`relative flex w-full min-w-0 items-center gap-1.5 ${task ? "pr-6" : ""}`}>
      {task ? (
        // Kliknięcie nie dochodzi do siatki SVAR (zaznaczenie wiersza otwiera panel).
        <span className="flex shrink-0" title={`Status: ${TASK_STATUS[task.status]}`} onMouseDown={(e) => e.stopPropagation()}>
          <DoneCircle task={task} closed={!isOpen(task)} readOnly={!listEditable(data, task.listId)} onToggle={() => void toggle(task)} status />
        </span>
      ) : null}
      <span className={`truncate ${task && !isOpen(task) ? "text-[var(--muted)] line-through" : ""}`}>{title}</span>
      {task ? <PeopleBadges task={task} /> : null}
      <span className="tp-timeline-actions absolute inset-y-0 right-0 flex items-center gap-0.5 pl-3">
        {canAdd ? (
          <button
            type="button"
            className="tp-timeline-add shrink-0 rounded px-1 text-base leading-5 font-semibold text-[var(--accent)] hover:bg-[var(--hover)]"
            aria-label={project ? `Dodaj zadanie do „${title}”` : `Dodaj podzadanie do „${title}”`}
            title={project ? "Dodaj zadanie do projektu" : "Dodaj podzadanie"}
            data-testid="timeline-add-row"
            // Kliknięcie nie dochodzi do siatki SVAR (zaznaczenie wiersza = otwarcie panelu albo listy projektu).
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onAdd(id);
            }}
          >
            +
          </button>
        ) : null}
        {task ? (
          <button
            type="button"
            className="tp-timeline-eye flex h-5 shrink-0 items-center rounded px-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--accent)] aria-pressed:text-[var(--accent)]"
            aria-label={`Podgląd zadania „${title}”`}
            title="Podgląd zadania"
            aria-pressed={openTaskId === task.id && openTaskMode === "preview"}
            data-testid="timeline-preview"
            // Kliknięcie nie dochodzi do siatki SVAR (zaznaczenie wiersza otwiera panel w trybie edycji).
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              select(task.id);
              openTask(task.id, "preview");
            }}
          >
            <EyeIcon />
          </button>
        ) : null}
      </span>
    </span>
  );
}

/** Komórka daty / liczby dni: ukończone zadanie przekreślone jak tytuł. */
function DoneText({ row, children }: { row: object; children: string }) {
  return <span className={"done" in row && row.done ? "text-[var(--muted)] line-through" : undefined}>{children}</span>;
}
// Wiersz bez żadnej daty (`barless`) ma w SVAR zastępczy dzisiejszy dzień — w tabeli „—”.
function StartCell({ row }: { row: object }) {
  return <DoneText row={row}>{"barless" in row ? "—" : shortDay((row as { start?: unknown }).start)}</DoneText>;
}
function DaysCell({ row }: { row: object }) {
  return <DoneText row={row}>{"barless" in row ? "—" : String((row as { duration?: unknown }).duration ?? "")}</DoneText>;
}

// `resize` = szerokość kolumny przeciągana na krawędzi nagłówka. Uchwyt ostatniej kolumny leży pod podziałem
// siatka / oś SVAR, więc na końcu jest wąska pusta kolumna `pad` — dzięki niej każdą kolumnę z danymi da się poszerzyć.
const PAD_COLUMN: IColumnConfig = { id: "pad", header: "", width: 12, sort: false, template: () => "" };
const DATA_COLUMNS: IColumnConfig[] = [
  { id: "text", header: "Zadanie", flexgrow: 1, width: 200, sort: false, resize: true, cell: TitleCell },
  { id: "start", header: "Początek", width: 78, align: "center", sort: false, resize: true, cell: StartCell },
  { id: "duration", header: "Dni", width: 56, align: "center", sort: false, resize: true, cell: DaysCell },
];
const COLUMNS: IColumnConfig[] = [...DATA_COLUMNS, PAD_COLUMN];
/** Z „Ścieżką krytyczną”: zapas zadania w dniach (roboczych); projekt, ukończone i bez paska — „—”. */
const CRITICAL_COLUMNS: IColumnConfig[] = [...DATA_COLUMNS, { id: "float", header: "Zapas", width: 60, align: "center", sort: false, resize: true, template: (v: unknown) => (typeof v === "number" ? String(v) : "—") }, PAD_COLUMN];

/**
 * Szerokości przeciągnięte w siatce (per przeglądarka): kolumny jak po `set-columns` SVAR (szerokość +
 * która kolumna wypełnia resztę — po poszerzeniu „Zadanie” SVAR przenosi `flexgrow` na inną) i szerokość
 * całej siatki (podział siatka / oś, `resize-grid`).
 */
interface StoredWidths {
  columns: Record<string, { width: number; flexgrow?: number }>;
  grid?: number;
}
const sane = (v: unknown, min: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= 4000;
function readWidths(): StoredWidths {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
    if (!v || typeof v !== "object") return { columns: {} };
    const raw = v as { columns?: unknown; grid?: unknown };
    const columns: StoredWidths["columns"] = {};
    if (raw.columns && typeof raw.columns === "object") {
      for (const [id, c] of Object.entries(raw.columns as Record<string, { width?: unknown; flexgrow?: unknown }>)) {
        if (c && sane(c.width, 20)) columns[id] = { width: c.width, ...(sane(c.flexgrow, 0.01) ? { flexgrow: c.flexgrow } : {}) };
      }
    }
    return { columns, ...(sane(raw.grid, 100) ? { grid: raw.grid } : {}) };
  } catch {
    return { columns: {} };
  }
}
function saveWidths(change: (w: StoredWidths) => StoredWidths) {
  remember(WIDTHS_KEY, JSON.stringify(change(readWidths())));
}
/** Kolumny z zapamiętanymi szerokościami; gdy żadna nie wypełnia reszty (np. inny zestaw kolumn), wypełnia „Zadanie”. */
function withWidths(columns: IColumnConfig[], stored: StoredWidths["columns"]): IColumnConfig[] {
  const out = columns.map((c) => {
    const s = c.id ? stored[c.id] : undefined;
    if (!s) return c;
    const next: IColumnConfig = { ...c, width: s.width };
    if (s.flexgrow) next.flexgrow = s.flexgrow;
    else delete next.flexgrow;
    return next;
  });
  return out.some((c) => c.flexgrow) ? out : out.map((c) => (c.id === "text" ? { ...c, flexgrow: 1 } : c));
}

function readStored<T extends string>(key: string, allowed: readonly T[], fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v as T) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}
/** Ukryte projekty filtra (id) z pamięci przeglądarki. */
function readHidden(): ReadonlySet<string> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Bez pamięci przeglądarki — do odświeżenia.
  }
}

/** Ciemny motyw z `data-theme` na `<html>` (`lib/theme.ts`). */
const subscribeTheme = (listener: () => void) => {
  const observer = new MutationObserver(listener);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
};
const useDark = () =>
  useSyncExternalStore(
    subscribeTheme,
    () => document.documentElement.dataset.theme === "dark",
    () => false,
  );

interface FilterProject {
  id: string;
  name: string;
  color: string | null;
}

/** Wybór projektów na osi: lista z polami wyboru, „Wszystkie” / „Żaden”, „tylko” przy projekcie. */
function ProjectFilter({ projects, hidden, onChange }: { projects: readonly FilterProject[]; hidden: ReadonlySet<string>; onChange: (hidden: ReadonlySet<string>) => void }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  const filtered = visibleProjects(projects, hidden).length !== projects.length;
  const toggle = (id: string) => {
    const next = new Set(hidden);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onChange(next);
  };
  return (
    <span className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="timeline-projects"
        className={`max-w-56 truncate rounded-md border px-2.5 py-1 text-xs ${filtered ? "border-transparent bg-indigo-100 text-indigo-900 dark:bg-indigo-900/50 dark:text-indigo-100" : "border-[var(--line)] hover:bg-black/5 dark:hover:bg-white/10"}`}
        onClick={() => setOpen((o) => !o)}
      >
        Projekty: {projectFilterLabel(projects, hidden)} ▾
      </button>
      {open ? (
        <Popover onClose={close}>
          <div className="mb-1 flex gap-3 px-2 text-xs">
            <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => onChange(new Set())}>
              Wszystkie
            </button>
            <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => onChange(new Set(projects.map((p) => p.id)))}>
              Żaden
            </button>
          </div>
          {projects.map((p) => (
            <div key={p.id} className="group flex items-center">
              <div className="min-w-0 flex-1">
                <Check checked={!hidden.has(p.id)} onChange={() => toggle(p.id)}>
                  <span className="size-2.5 shrink-0 rounded-full" style={{ background: p.color && /^#[0-9a-f]{3,8}$/i.test(p.color) ? p.color : "var(--muted)" }} aria-hidden />
                  <span className="truncate">{p.name}</span>
                </Check>
              </div>
              <button type="button" title={`Pokaż tylko „${p.name}”`} className="px-1.5 text-xs text-[var(--muted)] opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 hover:text-[var(--foreground)] focus:opacity-100" onClick={() => onChange(new Set(projects.filter((x) => x.id !== p.id).map((x) => x.id)))}>
                tylko
              </button>
            </div>
          ))}
        </Popover>
      ) : null}
    </span>
  );
}

/**
 * Pasek: tytuł od lewej (pełny w dymku), ukończone przekreślone, naruszenie na czerwono, ścieżka krytyczna (gdy włączona) na pomarańczowo.
 * `relative z-[2]` jak domyślne `.wx-content` SVAR — inaczej absolutny `.wx-progress-wrapper` (pasek z postępem, np. zbiorczy) zasłania tytuł.
 */
function Bar({ data }: { data: ITask }) {
  // Pasek zbiorczy na ścieżce barwią zmienne SVAR (`branchCss`) — tło treści zasłoniłoby jego postęp.
  const onPath = data.critical || (data.criticalBranch && data.type !== "summary");
  // Zadanie z zapasem w łańcuchu do ścieżki (`feeds`) — jaśniejszy odcień, jak jaśniejsze tło jego wiersza.
  const tone = data.violated ? "tp-gantt-violated" : onPath ? "tp-gantt-critical" : data.feeds ? "tp-gantt-critical-feed" : "";
  return (
    <div
      className={`relative z-[2] h-full w-full truncate px-1 text-left text-[11px] leading-[inherit] ${tone} ${data.done ? "line-through opacity-70" : ""}`}
      title={`${data.violated ? "⚠ " : ""}${data.text ?? ""}`}
      data-violated={data.violated || undefined}
      data-critical={data.critical || undefined}
    >
      {data.violated ? "⚠ " : ""}
      {data.text}
    </div>
  );
}

interface ChartProps {
  tasks: ITask[];
  links: ILink[];
  columns: IColumnConfig[];
  scale: Scale;
  start: Date;
  end: Date;
  highlight: (date: Date, unit: string) => string;
  dark: boolean;
  gridWidth: number | undefined;
  init: (api: IApi) => void;
}

/** SVAR rysuje się od nowa tylko przy zmianie danych osi (memo). */
const Chart = memo(function Chart({ tasks, links, columns, scale, start, end, highlight, dark, gridWidth, init }: ChartProps) {
  const Theme = dark ? WillowDark : Willow;
  return (
    <Locale words={GANTT_PL}>
      <Theme>
        <Gantt
          init={init}
          tasks={tasks}
          links={links}
          columns={columns}
          {...(gridWidth ? { gridWidth } : {})}
          scales={SCALES[scale].scales}
          cellWidth={SCALES[scale].cellWidth}
          cellHeight={ROW_HEIGHT}
          lengthUnit="day"
          durationUnit="day"
          start={start}
          end={end}
          highlightTime={highlight}
          taskTemplate={Bar}
        />
      </Theme>
    </Locale>
  );
});

interface Latest {
  data: AppData;
  deps: Dependency[];
  model: TimelineModel;
  cascade: boolean;
  settings: ProfileSettings;
}

export function TimelineScreen({ data, ctx, active }: { data: AppData; ctx: ViewContext; active: boolean }) {
  const { store: tabStore, openTask, openTaskId, openDocument, select, settings, userId } = useAppEnv();
  const { run, notify } = useTaskActions();
  const [, navigate] = useRoute();
  const deps = useDependencies(tabStore);
  const dark = useDark();
  const [scale, setScaleState] = useState<Scale>(() => readStored(SCALE_KEY, ["day", "week", "month"], "day"));
  const [cascade, setCascadeState] = useState(() => readStored(CASCADE_KEY, ["1", "0"], "1") === "1");
  // Zadania bez terminu jako wiersze bez paska — widać całe drzewo projektu.
  const [withUndated, setWithUndatedState] = useState(() => readStored(UNDATED_KEY, ["1", "0"], "1") === "1");
  // Ukończone zadania na osi (przekreślone); bez nich zostają tylko ukończeni rodzice otwartych podzadań.
  const [withDone, setWithDoneState] = useState(() => readStored(DONE_KEY, ["1", "0"], "1") === "1");
  const [showCritical, setShowCriticalState] = useState(() => readStored(CRITICAL_KEY, ["1", "0"], "0") === "1");
  // Zapamiętane szerokości; po każdym przeciągnięciu wracają do propsów — SVAR przy przerysowaniu bierze kolumny z propsa.
  const [widthsVersion, setWidthsVersion] = useState(0);
  const columns = useMemo(() => withWidths(showCritical ? CRITICAL_COLUMNS : COLUMNS, readWidths().columns), [showCritical, widthsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  const gridWidth = useMemo(() => readWidths().grid, [widthsVersion]); // eslint-disable-line react-hooks/exhaustive-deps
  // Zwinięte zadania — do odświeżenia; zwinięte projekty — w profilu (`settings.timeline.collapsed`,
  // synchronizowane), więc zostają dla użytkownika na każdym urządzeniu.
  const [closedTasks, setClosedTasks] = useState<ReadonlySet<string>>(() => new Set());
  const collapsedProjects = settings.timeline.collapsed;
  const closed = useMemo(() => new Set([...closedTasks, ...collapsedProjects.map((id) => `${PROJECT}${id}`)]), [closedTasks, collapsedProjects]);
  const [hidden, setHiddenState] = useState<ReadonlySet<string>>(readHidden);
  // Dodawanie: projekt pola nad osią (pamiętany w przeglądarce) albo rodzic z „+” w wierszu.
  const [addProject, setAddProjectState] = useState(() => {
    try {
      return localStorage.getItem(ADD_PROJECT_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [addParent, setAddParent] = useState<{ id: string; title: string; listId: string } | null>(null);
  const [addFocus, setAddFocus] = useState(0);
  // Pełny ekran (jak w „Karteczkach”): oś przykrywa aplikację (warstwa `fixed`), a przeglądarka — o ile
  // pozwoli — przechodzi w tryb pełnoekranowy. Panel zadania staje po prawej nad warstwą (globals.css),
  // więc otwarcie zadania zostawia pełny ekran; lista projektu to inny widok — z niego wychodzi.
  const [full, setFull] = useState(false);
  const api = useRef<IApi | null>(null);
  const { today, workspaceId } = ctx;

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
  // Widok zostaje zamontowany po przejściu gdzie indziej — warstwa nie może zostać na wierzchu.
  if (!active && full) setFull(false);
  useEffect(() => {
    if (!active && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [active]);
  // Esc (bez przeglądarkowego pełnego ekranu, np. odmowa API) — poza polami tekstowymi (szybkie dodawanie ma własne Esc)
  // i przy otwartym panelu zadania (wtedy zamyka panel).
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || keyForTaskPanel()) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select, [role=dialog]"))) return;
      e.preventDefault();
      e.stopPropagation();
      exitFull();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [full, exitFull]);

  const allProjects = useMemo(
    () => data.lists.filter((l) => l.kind === "project" && (!workspaceId || l.workspaceId === workspaceId)).map((l) => ({ id: l.id, name: l.name, color: l.color, startDate: l.startDate, endDate: l.endDate })),
    [data.lists, workspaceId],
  );
  const projects = useMemo(() => visibleProjects(allProjects, hidden), [allProjects, hidden]);
  // Dokumenty projektów (M23): termin dokumentu = kamień milowy w wierszu projektu, „wymaga” z terminem po początku zadania = naruszenie.
  const docRows = useLocalQuery<DocRow>(tabStore, "select * from documents where deleted_at is null and due_date is not null", [], ["documents"]).rows;
  const docLinkRows = useLocalQuery<DocRow>(tabStore, "select * from task_documents where deleted_at is null and role = 'requires' and waived_at is null", [], ["task_documents"]).rows;
  const docTimeline = useMemo(
    () => documentTimeline({ documents: docRows.map(documentFromRow), links: docLinkRows.map(taskDocumentFromRow), tasks: data.tasks, projectIds: new Set(projects.map((p) => p.id)) }),
    [docRows, docLinkRows, data.tasks, projects],
  );
  const docTitle = (id: string) => docRows.find((r) => r.id === id)?.title ?? "?";
  // Ukryty widok nie przelicza osi; po powrocie przelicza ją tylko, gdy dane się zmieniły (inaczej SVAR
  // nie dostaje nowych tablic i nic nie rysuje — przełączenie < 150 ms).
  // Zapas ścieżki krytycznej w dniach roboczych z ustawień („Godziny pracy”).
  const workdays = settings.workHours.days;
  const [cache, setCache] = useState(() => ({ projects, tasks: data.tasks, deps, withUndated, withDone, workdays, model: timelineModel(projects, data.tasks, deps, { withUndated, withDone, workdays }) }));
  if (active && (cache.projects !== projects || cache.tasks !== data.tasks || cache.deps !== deps || cache.withUndated !== withUndated || cache.withDone !== withDone || cache.workdays !== workdays)) {
    setCache({ projects, tasks: data.tasks, deps, withUndated, withDone, workdays, model: timelineModel(projects, data.tasks, deps, { withUndated, withDone, workdays }) });
  }
  const { model } = cache;

  const latest = useRef<Latest>({ data, deps, model, cascade, settings });
  useEffect(() => {
    latest.current = { data, deps, model, cascade, settings };
  });

  const editableProjects = useMemo(() => projects.filter((p) => listEditable(data, p.id)), [projects, data]);
  // Rodzic usunięty albo przeniesiony poza oś — z powrotem dodawanie do projektu.
  const parent = addParent && data.tasks.some((t) => t.id === addParent.id) ? addParent : null;
  const addListId = parent?.listId ?? (editableProjects.some((p) => p.id === addProject) ? addProject : editableProjects[0]?.id);
  const chooseProject = (id: string) => {
    setAddProjectState(id);
    remember(ADD_PROJECT_KEY, id);
  };
  useEffect(() => {
    if (addFocus) document.querySelector<HTMLInputElement>("[data-timeline-add] input")?.focus();
  }, [addFocus]);

  /** Zwinięcie projektu: zapis do profilu (bez id projektów, których już nie ma). */
  const setProjectOpen = useCallback((listId: string, open: boolean) => {
    const { settings: current, data: now } = latest.current;
    const projects = new Set(now.lists.filter((l) => l.kind === "project").map((l) => l.id));
    const next = current.timeline.collapsed.filter((x) => x !== listId && projects.has(x));
    if (!open) next.push(listId);
    if (next.join() === current.timeline.collapsed.join()) return;
    void tabStore.mutate("profiles", userId, { settings: { ...current, timeline: { ...current.timeline, collapsed: next } } }).catch((e: unknown) => notify(String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // „+” w wierszu: projekt → pole dodaje do niego; zadanie → podzadanie (zwinięty wiersz się rozwija, żeby było je widać).
  const addRow = useCallback(
    (rowId: string) => {
      if (rowId.startsWith(PROJECT)) {
        const listId = rowId.slice(PROJECT.length);
        setAddParent(null);
        setAddProjectState(listId);
        remember(ADD_PROJECT_KEY, listId);
        setProjectOpen(listId, true);
      } else {
        const task = latest.current.data.tasks.find((t) => t.id === rowId);
        if (!task) return;
        setAddParent({ id: task.id, title: task.title, listId: task.listId });
        setClosedTasks((all) => {
          if (!all.has(rowId)) return all;
          const next = new Set(all);
          next.delete(rowId);
          return next;
        });
      }
      setAddFocus((n) => n + 1);
    },
    [setProjectOpen],
  );

  const setScale = (s: Scale) => {
    setScaleState(s);
    remember(SCALE_KEY, s);
  };
  const setCascade = (on: boolean) => {
    setCascadeState(on);
    remember(CASCADE_KEY, on ? "1" : "0");
  };
  const setWithUndated = (on: boolean) => {
    setWithUndatedState(on);
    remember(UNDATED_KEY, on ? "1" : "0");
  };
  const setWithDone = (on: boolean) => {
    setWithDoneState(on);
    remember(DONE_KEY, on ? "1" : "0");
  };
  const setShowCritical = (on: boolean) => {
    setShowCriticalState(on);
    remember(CRITICAL_KEY, on ? "1" : "0");
  };
  const setHidden = (next: ReadonlySet<string>) => {
    setHiddenState(next);
    remember(HIDDEN_KEY, JSON.stringify([...next]));
  };

  // Eksport: karta „Oś czasu” = siatka okresów bieżącej skali (komórka na dzień / tydzień / miesiąc,
  // pasek w kolorze projektu), karta „Szczegóły” = tabela wierszy z poprzednikami i naruszeniami.
  const exportSheets = () => [
    timelineGridSheet(model, { scale, today, colors: new Map(projects.map((p) => [p.id, p.color])), firstDayOfWeek: ctx.firstDayOfWeek }),
    timelineSheet(model, data.tasks, "Szczegóły"),
  ];
  const exportSummary = () => `${plural(projects.length, ["projekt", "projekty", "projektów"])}, ${plural(model.rows.filter((r) => r.kind === "task").length, ["zadanie", "zadania", "zadań"])}, skala: ${SCALES[scale].label.toLowerCase()}`;

  const { ganttTasks, barless, branch } = useMemo(() => {
    const kinds = new Map(model.rows.map((r) => [r.id, r.kind]));
    const docLate = new Set(docTimeline.violations.map((v) => v.taskId));
    // Darmowy SVAR nie ma wierszy bez dat: zadanie bez terminu (z podzadaniami z terminem) i pusty
    // projekt dostają zakres potomków albo dzisiejszy dzień — bez przeciągania (`update-task` blokuje).
    // Wiersz bez żadnej daty (ani własnej, ani potomków) ma pasek ukryty (`barless`).
    const shown = timelineRowSpans(model.rows);
    const barless: string[] = [];
    // Zadania nadrzędne zadań krytycznych (też bez własnego terminu — pasek zbiorczy) mają pasek w kolorze ścieżki,
    // jak ich krytyczne podzadania; tło wiersza i zapas zostają ich własne.
    const branch = new Set<string>();
    if (showCritical) {
      const byId = new Map(model.rows.map((r) => [r.id, r]));
      for (const r of model.rows) {
        if (!r.critical) continue;
        for (let up = r.parentId ? byId.get(r.parentId) : undefined; up?.kind === "task" && !branch.has(up.id); up = up.parentId ? byId.get(up.parentId) : undefined) branch.add(up.id);
      }
    }
    const ganttTasks = model.rows.map((r): ITask => {
      const id = r.kind === "project" ? `${PROJECT}${r.id}` : r.id;
      const none = !shown.has(r.id);
      if (none) barless.push(id);
      const parent = r.parentId ? (kinds.get(r.parentId) === "project" ? `${PROJECT}${r.parentId}` : r.parentId) : undefined;
      return {
        id,
        ...(parent ? { parent } : {}),
        text: r.title,
        type: r.kind === "project" || !r.span ? "summary" : "task",
        start: toDate(shown.get(r.id)?.start ?? today),
        end: toDate(addDays(shown.get(r.id)?.end ?? today, 1)),
        progress: r.progress,
        open: !closed.has(id),
        violated: r.violated || docLate.has(r.id),
        done: r.done,
        ...(showCritical ? { critical: r.critical, feeds: r.feeds, float: r.float, criticalBranch: branch.has(r.id) } : {}),
        ...(none ? { barless: true } : {}),
      };
    });
    for (const m of docTimeline.milestones) {
      if (kinds.get(m.projectId) !== "project") continue;
      ganttTasks.push({ id: `${DOC}${m.documentId}`, parent: `${PROJECT}${m.projectId}`, text: `📄 ${m.title}`, type: "milestone", start: toDate(m.date), end: toDate(m.date), progress: m.done ? 100 : 0, done: m.done });
    }
    return { ganttTasks, barless, branch: [...branch] };
  }, [model.rows, closed, today, showCritical, docTimeline]);

  // Ścieżka krytyczna: czerwonawe tło całych wierszy krytycznych, jaśniejsze — zadań prowadzących do niej zależnościami
  // (`feeds`). W siatce — wiersz SVAR (`.wx-row[data-id]`); wykres nie ma elementów wierszy, więc pasy rysuje warstwa
  // nad tłem `.wx-area` na wysokości widocznych wierszy (zwinięte gałęzie pominięte).
  const criticalRowCss = useMemo(() => {
    if (!showCritical) return "";
    const hidden = new Set<string>();
    const rows: { id: string; top: number; color: string }[] = [];
    let index = 0;
    for (const t of ganttTasks) {
      const id = String(t.id);
      if (t.parent !== undefined && hidden.has(String(t.parent))) {
        hidden.add(id);
        continue;
      }
      if (t.open === false) hidden.add(id);
      if (t.critical || t.feeds) rows.push({ id, top: index * ROW_HEIGHT, color: t.critical ? "var(--critical-row)" : "var(--critical-feed-row)" });
      index++;
    }
    if (!rows.length) return "";
    const grid = rows.map((r) => `.tp-timeline .wx-row[data-id=":${r.id}"]:not(.wx-selected){background:${r.color}}`).join("");
    const chart = `.tp-timeline .wx-area::before{content:"";position:absolute;inset:0;pointer-events:none;background-repeat:no-repeat;background-size:100% ${ROW_HEIGHT}px;background-image:${rows.map((r) => `linear-gradient(${r.color},${r.color})`).join(",")};background-position:${rows.map((r) => `0 ${r.top}px`).join(",")}}`;
    return grid + chart;
  }, [ganttTasks, showCritical]);

  const ganttLinks = useMemo<ILink[]>(() => model.links.map((d) => ({ id: d.id, type: "e2s", source: d.predecessorId, target: d.successorId, lag: d.lagDays })), [model.links]);

  // Zakres osi: od 2 tygodni przed dziś (albo początkiem planu) do 2 miesięcy po (albo końcu planu).
  const range = useMemo(() => {
    let from = addDays(today, -14);
    let to = addDays(today, 60);
    for (const r of model.rows) {
      if (!r.span) continue;
      if (r.span.start < addDays(from, 7)) from = addDays(r.span.start, -7);
      if (r.span.end > addDays(to, -14)) to = addDays(r.span.end, 30);
    }
    return { start: toDate(from), end: toDate(to) };
  }, [model.rows, today]);
  // Linia „dziś” (znaczniki SVAR są tylko w wersji PRO): kolumna dzisiejszego dnia / tygodnia / miesiąca.
  const lowest = SCALES[scale].scales.at(-1)!.unit;
  const highlight = useCallback(
    (date: Date, unit: string) => {
      if (unit !== lowest) return "";
      const day = fromDate(date);
      if (unit === "day") return day === today ? "tp-gantt-today" : "";
      if (unit === "week") return day <= today && today < addDays(day, 7) ? "tp-gantt-today-period" : "";
      if (unit === "month") return day.slice(0, 7) === today.slice(0, 7) ? "tp-gantt-today-period" : "";
      return "";
    },
    [today, lowest],
  );

  const scrollToday = useCallback(() => void api.current?.exec("scroll-chart", { date: toDate(addDays(today, -3)) }), [today]);

  // Zadanie otwarte w panelu (np. „↑ rodzic” w panelu, palety, innego widoku) = zaznaczony wiersz osi.
  // `select-task` bez `toggle` nie otwiera panelu ponownie (słuchacz niżej reaguje tylko na kliknięcia).
  useEffect(() => {
    const gantt = api.current;
    if (!active || !openTaskId || !gantt) return;
    const { selected } = gantt.getState();
    if (selected?.length === 1 && String(selected[0]) === openTaskId) return;
    if (!gantt.getTask(openTaskId)) return; // brak wiersza: zadanie spoza osi albo ukryty projekt
    void gantt.exec("select-task", { id: openTaskId, show: "y" });
  }, [openTaskId, active, ganttTasks]);

  const init = useCallback(
    (gantt: IApi) => {
      api.current = gantt;
      // Szerokości przeciągnięte w siatce — zapamiętane do następnego otwarcia (`tp-timeline-widths`).
      gantt.on("set-columns", (ev: { columns: { id?: string; width?: number; flexgrow?: number }[] }) => {
        saveWidths((w) => {
          const columns = { ...w.columns };
          for (const c of ev.columns) if (c.id && c.width) columns[c.id] = { width: c.width, ...(c.flexgrow ? { flexgrow: c.flexgrow } : {}) };
          return { ...w, columns };
        });
        setWidthsVersion((v) => v + 1);
      });
      gantt.on("resize-grid", (ev: { width: number; section?: string; inProgress?: boolean }) => {
        if (ev.inProgress || (ev.section ?? "grid") !== "grid") return;
        saveWidths((w) => ({ ...w, grid: Math.round(ev.width) }));
        setWidthsVersion((v) => v + 1);
      });
      const titleOf = (id: string) => latest.current.data.tasks.find((t) => t.id === id)?.title ?? "?";
      // Edytor, menu i zmiany drzewa SVAR — nie: zadania edytuje panel zadania.
      for (const action of ["add-task", "delete-task", "move-task", "copy-task", "indent-task", "update-link"] as const) gantt.intercept(action, () => false);
      gantt.intercept("show-editor", (ev: { id: string | number | null }) => {
        const id = ev.id === null ? null : String(ev.id);
        if (id?.startsWith(DOC)) {
          openDocument(id.slice(DOC.length));
          return false;
        }
        if (id && !id.startsWith(PROJECT)) {
          select(id);
          openTask(id);
        }
        return false;
      });
      // Pojedyncze kliknięcie paska albo wiersza też otwiera panel zadania, a projektu — jego listę. SVAR
      // wysyła `select-task` z `toggle`/`range` tylko z kliknięcia myszą (nie po przeciągnięciu paska, nie ze
      // strzałek, menu kontekstowego ani strzałki zwijania); Ctrl / Shift zostawiamy na zaznaczanie w SVAR.
      gantt.on("select-task", (ev: { id: string | number; toggle?: boolean; range?: boolean }) => {
        const id = String(ev.id);
        if (typeof ev.toggle !== "boolean" || ev.toggle || ev.range) return;
        if (id.startsWith(DOC)) return openDocument(id.slice(DOC.length));
        if (id.startsWith(PROJECT)) {
          exitFull();
          return navigate({ view: "list", id: id.slice(PROJECT.length) });
        }
        select(id);
        openTask(id);
      });
      gantt.on("open-task", (ev: { id: string | number; mode: boolean }) => {
        const id = String(ev.id);
        if (id.startsWith(PROJECT)) return setProjectOpen(id.slice(PROJECT.length), ev.mode);
        setClosedTasks((all) => {
          const next = new Set(all);
          if (ev.mode) next.delete(id);
          else next.add(id);
          return next;
        });
      });

      gantt.intercept("update-task", (ev: { id: string | number; task: Partial<ITask>; diff?: number; inProgress?: boolean; eventSource?: string }) => {
        // Kamień milowy dokumentu — termin zmienia się w panelu dokumentu.
        if (String(ev.id).startsWith(DOC)) return false;
        // Przesunięcia wyliczone przez SVAR (podzadania projektu, zakres projektu) i podgląd w trakcie przeciągania.
        if (ev.inProgress || ev.eventSource) return true;
        if (!ev.task.start && !ev.task.end) return false; // np. uchwyt postępu — postęp wynika z ukończonych
        const id = String(ev.id);
        const { data: d, deps: all, model: m, cascade: on } = latest.current;
        // Lista tylko do podglądu (udostępniona) — `false` cofa pasek na miejsce zamiast zostawić go po odrzuconym zapisie.
        if (!rowEditable(d, id)) {
          notify(READONLY_LIST_NOTE);
          return false;
        }
        // Wiersz bez własnego terminu (zakres z potomków) — nie do przeciągania.
        const span = m.rows.find((r) => (r.kind === "project" ? `${PROJECT}${r.id}` : r.id) === id)?.span;
        if (!span) return false;
        let next: Span;
        if (ev.task.start && ev.task.end && ev.diff) {
          // Przesunięcie całego paska: SVAR podaje je w `diff` (dni), a daty w zdarzeniu bywają sprzed ruchu (projekt).
          next = { start: addDays(span.start, ev.diff), end: addDays(span.end, ev.diff) };
        } else {
          const current = gantt.getTask(ev.id);
          const start = ev.task.start ?? current?.start;
          const end = ev.task.end ?? current?.end;
          if (!start || !end) return false;
          next = { start: fromDate(start), end: addDays(fromDate(end), -1) };
        }
        if (id.startsWith(PROJECT)) {
          const projectId = id.slice(PROJECT.length);
          const list = d.lists.find((l) => l.id === projectId);
          if (!list) return false;
          const delta = daysBetween(span.start, next.start);
          if (delta && delta === daysBetween(span.end, next.end)) {
            const result = shiftProjectOps({ id: list.id, name: list.name, startDate: list.startDate, endDate: list.endDate }, d.tasks, all, delta, { cascade: on });
            void run(result.ops, { text: `„${list.name}” przesunięty o ${plural(Math.abs(delta), ["dzień", "dni", "dni"])} ${delta > 0 ? "później" : "wcześniej"} (${plural(result.changed, ["zadanie", "zadania", "zadań"])})`, undo: result.undo });
            return true;
          }
          // Rozciągnięcie projektu — daty projektu.
          void run([{ table: "lists", id: list.id, patch: { start_date: next.start, end_date: next.end } }], { text: `Daty projektu „${list.name}” zmienione`, undo: [{ table: "lists", id: list.id, patch: { start_date: list.startDate, end_date: list.endDate } }] });
          return true;
        }
        const result = timelineChangeOps(d.tasks, all, id, next, { cascade: on });
        if (!result.ops.length) return true;
        const others = result.changed - (result.ops.some((o) => o.id === id) ? 1 : 0);
        void run(result.ops, { text: others ? `„${titleOf(id)}” i ${plural(others, ["zależne zadanie", "zależne zadania", "zależnych zadań"])} przesunięte` : `Nowe daty „${titleOf(id)}”`, undo: result.undo });
        return true;
      });

      gantt.intercept("add-link", (ev: { link: Partial<ILink> }) => {
        const source = String(ev.link.source ?? "");
        const target = String(ev.link.target ?? "");
        if (source.startsWith(PROJECT) || target.startsWith(PROJECT)) {
          notify("Zależności łączą zadania, nie projekty.");
          return false;
        }
        if (ev.link.type !== "e2s") {
          notify("Tylko zależność koniec → początek: przeciągnij z prawego końca paska na lewy koniec następnego.");
          return false;
        }
        const { data: d, deps: all } = latest.current;
        if (!rowEditable(d, source) || !rowEditable(d, target)) {
          notify(READONLY_LIST_NOTE);
          return false;
        }
        const result = addDependencyOps(d.tasks, all, { predecessorId: source, successorId: target });
        if ("error" in result) notify(dependencyErrorText(result.error, (id) => `„${titleOf(id)}”`));
        else void run(result.ops, { text: `Zależność: „${titleOf(source)}” → „${titleOf(target)}”`, undo: result.undo });
        return false;
      });
      gantt.intercept("delete-link", (ev: { id: string | number }) => {
        const dep = latest.current.deps.find((x) => x.id === String(ev.id));
        if (dep && !rowEditable(latest.current.data, dep.successorId)) notify(READONLY_LIST_NOTE);
        else if (dep) {
          const result = removeDependencyOps(dep.id);
          void run(result.ops, { text: `Usunięto zależność „${titleOf(dep.predecessorId)}” → „${titleOf(dep.successorId)}”`, undo: result.undo });
        }
        return false;
      });
      setTimeout(() => void gantt.exec("scroll-chart", { date: toDate(addDays(today, -3)) }), 0);
    },
    // `init` SVAR woła raz; bieżące dane bierze z `latest`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // „Popraw” przesuwa następnika razem z jego następnikami — bez nowych naruszeń dalej w łańcuchu.
  const fix = (successorId: string, days: number) => {
    const { data: d, deps: all } = latest.current;
    const task = d.tasks.find((t) => t.id === successorId);
    const row = model.rows.find((r) => r.id === successorId);
    if (!task || !row?.span) return;
    const result = timelineChangeOps(d.tasks, all, successorId, { start: addDays(row.span.start, days), end: addDays(row.span.end, days) });
    void run(result.ops, { text: `„${task.title}” przesunięte o ${plural(days, ["dzień", "dni", "dni"])}`, undo: result.undo });
  };
  const titleOf = (id: string) => data.tasks.find((t) => t.id === id)?.title ?? "?";
  const barlessCss = barless.length ? `${barless.map((id) => `.tp-timeline .wx-bar[data-id=":${id}"]`).join(",")}{display:none}` : "";
  const branchCss = branch.length ? `${branch.map((id) => `.tp-timeline .wx-bar.wx-summary[data-id=":${id}"]`).join(",")}{--wx-gantt-summary-color:color-mix(in srgb, var(--critical) 55%, white);--wx-gantt-summary-fill-color:var(--critical);--wx-gantt-summary-font-color:#fff}` : "";
  const criticalCss = showCritical ? model.criticalLinks.map((id) => `.tp-timeline [data-link-id=":${id}"] .wx-line-draw{stroke:var(--critical);stroke-width:2px}`).join("") : "";
  const linkCss = model.violations.map((v) => `.tp-timeline [data-link-id=":${v.dependency.id}"] .wx-line-draw{stroke:var(--danger);stroke-width:2px}`).join("");
  // Pasek projektu w kolorze projektu z paska bocznego (postęp pełnym kolorem, reszta jaśniej); bez koloru —
  // szary jak znacznik w pasku bocznym.
  const projectCss = projects
    .map((p) => {
      const color = p.color && /^#[0-9a-f]{3,8}$/i.test(p.color) ? p.color : "var(--muted)";
      // Dowolny jasny kolor: ciemny podpis zamiast białego.
      const font = color.startsWith("#") && contrastRatio("#FFFFFF", color) < 2.5 ? "#18181b" : "#fff";
      return `.tp-timeline .wx-bar[data-id=":${PROJECT}${p.id}"]{--wx-gantt-summary-color:color-mix(in srgb, ${color} 55%, white);--wx-gantt-summary-fill-color:${color};--wx-gantt-summary-font-color:${font}}`;
    })
    .join("");

  return (
    <section className={`tp-timeline flex flex-col gap-2 ${full ? "@container fixed inset-0 z-[25] bg-[var(--background)] p-3 [--tp-pad:0px]" : "h-full"}`} aria-label="Oś czasu" data-testid="timeline" data-full={full || undefined}>
      <header className="tp-view-header flex flex-wrap items-center gap-2">
        <h1 className="mr-2 text-xl font-semibold">Oś czasu</h1>
        <div className="flex overflow-hidden rounded-md border border-[var(--line)] text-xs" role="group" aria-label="Skala">
          {(Object.keys(SCALES) as Scale[]).map((s) => (
            <button key={s} type="button" aria-pressed={scale === s} className={`px-2.5 py-1 ${scale === s ? "bg-[var(--accent)] text-white" : "hover:bg-black/5 dark:hover:bg-white/10"}`} onClick={() => setScale(s)}>
              {SCALES[s].label}
            </button>
          ))}
        </div>
        <button type="button" className="rounded-md border border-[var(--line)] px-2.5 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10" onClick={scrollToday}>
          Dziś
        </button>
        <label className="flex items-center gap-1.5 text-xs" title="Przesunięcie zadania przesuwa też zadania od niego zależne (kaskadowo, z zachowaniem odstępów)">
          <input type="checkbox" checked={cascade} onChange={(e) => setCascade(e.target.checked)} />
          Przesuń zależne
        </label>
        <label className="flex items-center gap-1.5 text-xs" title="Pokaż też zadania bez terminu (wiersze bez paska) — termin ustawisz w panelu zadania">
          <input type="checkbox" checked={withUndated} onChange={(e) => setWithUndated(e.target.checked)} />
          Bez terminu
        </label>
        <label className="flex items-center gap-1.5 text-xs" title="Pokaż ukończone zadania (przekreślone). Bez zaznaczenia zostaje tylko ukończone zadanie, które ma otwarte podzadania." data-testid="timeline-done">
          <input type="checkbox" checked={withDone} onChange={(e) => setWithDone(e.target.checked)} />
          Ukończone
        </label>
        <label className="flex items-center gap-1.5 text-xs" title="Zadania bez zapasu: ich spóźnienie przesuwa koniec projektu. Zapas w dniach roboczych z Ustawień (Godziny pracy).">
          <input type="checkbox" checked={showCritical} onChange={(e) => setShowCritical(e.target.checked)} />
          Ścieżka krytyczna
        </label>
        {allProjects.length ? <ProjectFilter projects={allProjects} hidden={hidden} onChange={setHidden} /> : null}
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          <span className="text-xs text-[var(--muted)]">
            {projects.length === allProjects.length ? plural(projects.length, ["projekt", "projekty", "projektów"]) : `${projects.length} z ${plural(allProjects.length, ["projektu", "projektów", "projektów"])}`} · {plural(model.links.length, ["zależność", "zależności", "zależności"])}
            {model.undated ? ` · ${plural(model.undated, ["zadanie", "zadania", "zadań"])} bez terminu${withUndated ? "" : " poza osią"}` : ""}
          </span>
          <ExportButton
            fileName={timelineFileName(today)}
            build={exportSheets}
            summary={exportSummary}
            disabled={!model.rows.length}
            title="Zapisz widoczne wiersze osi (po filtrze projektów) do pliku Excel — kolumna na każdy dzień / tydzień / miesiąc bieżącej skali"
            testId="timeline-export"
          />
          <button
            type="button"
            className="rounded-md border border-[var(--line)] px-2.5 py-1 text-xs hover:bg-black/5 dark:hover:bg-white/10"
            onClick={full ? exitFull : enterFull}
            title={full ? "Zamknij pełny ekran (Esc)" : "Oś czasu na cały ekran"}
            data-testid="timeline-full"
          >
            {full ? "✕ Zamknij pełny ekran" : "⛶ Pełny ekran"}
          </button>
        </div>
      </header>

      {model.violations.length ? (
        <section className="rounded-md border border-[var(--danger)]/40 bg-red-50 p-2 text-xs dark:bg-red-950/30" aria-label="Naruszenia zależności">
          <h2 className="mb-1 font-semibold text-[var(--danger)]">⚠ {plural(model.violations.length, ["naruszona zależność", "naruszone zależności", "naruszonych zależności"])}</h2>
          <ul className="flex flex-col gap-0.5">
            {model.violations.map((v) => (
              <li key={v.dependency.id} className="flex flex-wrap items-center gap-x-2">
                <span>
                  „{titleOf(v.dependency.successorId)}” zaczyna się {plural(v.days, ["dzień", "dni", "dni"])} za wcześnie po „{titleOf(v.dependency.predecessorId)}”
                  {v.dependency.lagDays ? ` (+${plural(v.dependency.lagDays, ["dzień", "dni", "dni"])} odstępu)` : ""}
                </span>
                <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => fix(v.dependency.successorId, v.days)}>
                  Popraw
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {docTimeline.violations.length ? (
        <section className="rounded-md border border-[var(--danger)]/40 bg-red-50 p-2 text-xs dark:bg-red-950/30" aria-label="Dokumenty po początku zadań" data-testid="timeline-doc-violations">
          <h2 className="mb-1 font-semibold text-[var(--danger)]">📄 {plural(docTimeline.violations.length, ["zadanie czeka", "zadania czekają", "zadań czeka"])} na dokument z późniejszym terminem</h2>
          <ul className="flex flex-col gap-0.5">
            {docTimeline.violations.map((v) => (
              <li key={`${v.taskId}:${v.documentId}`} className="flex flex-wrap items-center gap-x-2">
                <span>
                  „{titleOf(v.taskId)}” zaczyna się {plural(v.days, ["dzień", "dni", "dni"])} przed terminem dokumentu „{docTitle(v.documentId)}”
                </span>
                <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => openDocument(v.documentId)}>
                  Otwórz dokument
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {addListId ? (
        <div className="flex flex-wrap items-start gap-x-3 gap-y-1" data-timeline-add data-testid="timeline-add">
          {parent ? (
            <p className="flex items-center gap-2 py-1.5 text-xs text-[var(--muted)]" data-testid="subtask-context">
              <span className="max-w-72 truncate">
                ↳ Podzadanie do <strong className="font-medium text-[var(--foreground)]">„{parent.title}”</strong>
              </span>
              <button type="button" className="shrink-0 rounded px-1 hover:bg-[var(--hover)]" onClick={() => setAddParent(null)} aria-label="Wróć do dodawania zadań do projektu" title="Esc — wróć do dodawania do projektu">
                ✕
              </button>
            </p>
          ) : editableProjects.length > 1 ? (
            <label className="flex items-center gap-1.5 py-1.5 text-xs">
              Do projektu
              <select value={addListId} onChange={(e) => chooseProject(e.target.value)} className="max-w-48 rounded-md border border-[var(--line)] bg-[var(--surface)] px-1.5 py-1 text-xs" data-testid="timeline-add-project">
                {editableProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="min-w-64 flex-1">
            <QuickAdd
              key={parent?.id ?? "project"}
              listId={addListId}
              parent={parent ? { id: parent.id, listId: parent.listId } : undefined}
              placeholder={parent ? `Dodaj podzadanie do „${parent.title}”` : `Dodaj zadanie do „${editableProjects.find((p) => p.id === addListId)?.name ?? ""}”`}
              onAdded={parent ? (more) => !more && setAddParent(null) : undefined}
              onCancel={parent ? () => setAddParent(null) : undefined}
            />
          </div>
          {withUndated ? null : <p className="w-full text-xs text-[var(--muted)]">Zadanie bez terminu pojawi się na osi po zaznaczeniu „Bez terminu”.</p>}
        </div>
      ) : null}

      {showCritical && projects.length ? <CriticalSummary model={model} projects={projects} titleOf={titleOf} openTask={openTask} /> : null}

      {projects.length ? (
        // Wiersze i paski SVAR nie mają `data-task-id` — klik w nie (też w oko otwartego zadania) nie zamyka panelu zadania.
        // Kolejność wierszy wynika z dat (`timelineModel`), więc przeciąganie wiersza siatki jest wyłączone: `mousedown` /
        // `touchstart` na wierszu nie dochodzi do SVAR (przeciąganie zaczyna nasłuch na `.wx-table`); klik działa dalej.
        <div
          className={`overflow-hidden rounded-md border border-[var(--line)] ${full ? "min-h-0 flex-1" : "min-h-80 flex-1"}`}
          data-keep-task-panel
          onMouseDownCapture={stopRowDrag}
          onTouchStartCapture={stopRowDrag}
        >
          <style>{criticalCss + branchCss + criticalRowCss + linkCss + projectCss + barlessCss}</style>
          <AddRowContext.Provider value={addRow}>
            <Chart tasks={ganttTasks} links={ganttLinks} columns={columns} gridWidth={gridWidth} scale={scale} start={range.start} end={range.end} highlight={highlight} dark={dark} init={init} />
          </AddRowContext.Provider>
        </div>
      ) : allProjects.length ? (
        <p className="py-6 text-sm text-[var(--muted)]">
          Żaden projekt nie jest wybrany.{" "}
          <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => setHidden(new Set())}>
            Pokaż wszystkie
          </button>
        </p>
      ) : (
        <p className="py-6 text-sm text-[var(--muted)]">Brak projektów — oś czasu pokazuje listy typu „projekt” z ich zadaniami. Projekt utworzysz w „Przestrzenie i listy”.</p>
      )}
      <p className={`text-xs text-[var(--muted)] ${full ? "hidden" : ""}`}>Przeciągnij pasek, żeby zmienić daty, krawędź — żeby zmienić początek albo koniec. Zależność: z prawego końca paska na lewy koniec następnego; kliknij strzałkę, żeby ją usunąć. Kliknięcie paska albo wiersza otwiera zadanie, oko — jego podgląd, „+” w wierszu dodaje podzadanie (w wierszu projektu — zadanie).</p>
    </section>
  );
}

/**
 * Podsumowanie ścieżki krytycznej: dla każdego projektu koniec i zadania bez zapasu w kolejności początku
 * („→” między zadaniami połączonymi zależnością na ścieżce, „·” — równoległe).
 */
function CriticalSummary({
  model,
  projects,
  titleOf,
  openTask,
}: {
  model: TimelineModel;
  projects: readonly { id: string; name: string }[];
  titleOf: (id: string) => string;
  openTask: (id: string) => void;
}) {
  const onPath = new Set(model.criticalLinks);
  const linked = new Set(model.links.filter((d) => onPath.has(d.id)).map((d) => `${d.predecessorId}>${d.successorId}`));
  const nameOf = new Map(projects.map((p) => [p.id, p.name]));
  return (
    <section className="rounded-md border border-[var(--critical)]/40 bg-orange-50 p-2 text-xs dark:bg-orange-950/30" aria-label="Ścieżka krytyczna">
      <h2 className="mb-1 font-semibold text-[var(--critical)]">Ścieżka krytyczna</h2>
      {model.criticalChains.length ? (
        <ul className="flex max-h-28 flex-col gap-0.5 overflow-y-auto">
          {model.criticalChains.map((c) => (
            <li key={c.projectId}>
              <span className="font-medium">{nameOf.get(c.projectId)}</span> — koniec {dayMonth(c.end)}:{" "}
              {c.taskIds.map((id, i) => (
                <span key={id}>
                  {i ? (linked.has(`${c.taskIds[i - 1]}>${id}`) ? " → " : " · ") : ""}
                  <button type="button" className="text-[var(--accent)] hover:underline" onClick={() => openTask(id)}>
                    {titleOf(id)}
                  </button>
                </span>
              ))}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[var(--muted)]">Brak otwartych zadań z terminem w widocznych projektach.</p>
      )}
    </section>
  );
}
