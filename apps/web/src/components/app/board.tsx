"use client";

/**
 * Tablica kanban (M10) na webie: kolumny z `core/kanban.ts`, przeciąganie kart (dnd-kit) zmienia
 * atrybut kolumny i kolejność (`board_sort_key`), szybkie dodanie u góry kolumny z atrybutem
 * kolumny, zwijanie kolumn. Tryb „Własne”: kolumny listy tablicy (`lists.board_columns`) —
 * dodawanie, zmiana nazwy, usuwanie (z cofnięciem) i przeciąganie kolumn za uchwyt. Warunek z PoC-5: kolumna rysuje porcję kart (`PAGE`) — tylko one są
 * sortowalne, reszta po „Pokaż więcej”. „⛶ Pełny ekran” (jak w kalendarzu i osi czasu) przykrywa aplikację
 * tablicą; Esc i przycisk z niego wychodzą, otwarte zadanie staje w panelu po prawej nad warstwą.
 */
import { closestCenter, closestCorners, DndContext, KeyboardSensor, PointerSensor, pointerWithin, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent } from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { addBoardColumnOps, BOARD_BY, type BoardColumnDef, type TaskOp, boardColumns, boardDropOps, BOARD_SUBTASKS, boardSubtasksShown, describeRecurrence, moveBoardColumnOps, removeBoardColumnOps, renameBoardColumnOps, isOpen, PRIORITY, relativeDay, tagsForWorkspace, type BoardBy, type BoardColumn, type LocalDate, type SmartBoard, type ViewContext, type ViewTask } from "@taskplanner/core";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { confirmDocGate, useDocGates } from "@/lib/doc-gate";

import { useAppEnv } from "./app-env";
import { keyForTaskPanel } from "./full-view";
import { PeopleBadges } from "./people-badges";
import { QuickAdd } from "./quick-add";
import { TAG_CHIP, tagChipStyle } from "./tag-chip";
import { SortControls, type SortChoice } from "./sort-controls";
import { DoneCircle, useTaskActions } from "./task-item";
import { Button, EyeIcon, Input, Select } from "./ui";

/** Ile kart kolumna rysuje od razu (PoC-5: ~400 sortowalnych kart = 150–184 ms na starcie przeciągania). */
const PAGE = 40;
const cardId = (column: string, task: string) => `card:${column}:${task}`;
const columnSortId = (column: string) => `colsort:${column}`;

/**
 * Cel upuszczenia: pod wskaźnikiem (karta albo kolumna); z klawiatury (bez wskaźnika) — najbliższy.
 * Puszczenie poza kolumnami nic nie zmienia (`closestCorners` sam wybrałby najbliższą kolumnę).
 * Przeciągana kolumna (tryb „Własne”) celuje tylko w inne kolumny-do-sortowania, karta — nigdy w nie.
 */
const collision: CollisionDetection = (args) => {
  const columnDrag = String(args.active.id).startsWith("colsort:");
  args = { ...args, droppableContainers: args.droppableContainers.filter((c) => String(c.id).startsWith("colsort:") === columnDrag) };
  if (columnDrag) return closestCenter(args);
  if (!args.pointerCoordinates) return closestCorners(args);
  const hits = pointerWithin(args);
  const cards = hits.filter((h) => String(h.id).startsWith("card:"));
  return cards.length ? closestCorners({ ...args, droppableContainers: args.droppableContainers.filter((c) => cards.some((h) => h.id === c.id)) }) : hits;
};

interface CardData {
  taskId: string;
  column: string;
}

interface ColumnDragData {
  kind: "column";
  key: string;
}

/** Uchwyt i edycja własnej kolumny (tryb „Własne”, bez „Do przypisania”). */
interface ColumnEdit {
  handle: ReactNode;
  onRename: (name: string) => void;
  onRemove: () => void;
}

/** Klawiatura na karcie: Spacja podnosi / upuszcza, Enter (poza przeciąganiem) otwiera zadanie. */
const KEYBOARD_CODES = { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] };

const Card = memo(function Card({ task, column, by, today, tags, listName, parentTitle, progress }: { task: ViewTask; column: string; by: BoardBy; today: LocalDate; tags: readonly { id: string; name: string; color: string | null }[]; listName?: string; parentTitle?: string; progress?: { done: number; total: number } }) {
  const { openTask, openTaskId, openTaskMode, select, selectedIds, data } = useAppEnv();
  const { toggle } = useTaskActions();
  // Karta listy „tylko podgląd” nie daje się chwycić, ale zostaje miejscem upuszczenia innych.
  const readOnly = !listEditable(data, task.listId);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: cardId(column, task.id), data: { taskId: task.id, column } satisfies CardData, disabled: { draggable: readOnly } });
  const color = PRIORITY[task.priority]?.color ?? PRIORITY[4].color;
  const overdue = isOpen(task) && task.dueDate !== null && task.dueDate < today;
  const docsMissing = useDocGates().get(task.id) ?? 0;
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition, borderLeftColor: color }}
      {...(readOnly ? { role: "button", tabIndex: 0 } : attributes)}
      {...listeners}
      // Enter otwiera zadanie; podnoszenie karty z klawiatury tylko Spacją (`KEYBOARD_CODES`).
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          select(task.id);
          openTask(task.id);
          return;
        }
        listeners?.onKeyDown?.(e);
      }}
      data-card={task.id}
      onClick={(e) => {
        if (e.ctrlKey || e.metaKey) return select(task.id, "toggle");
        select(task.id);
        openTask(task.id);
      }}
      className={`group/card ${readOnly ? "cursor-pointer" : "cursor-grab"} rounded-md border border-l-4 border-[var(--line)] bg-[var(--surface)] px-2.5 py-2 text-sm shadow-sm ${isDragging ? "opacity-40" : ""} ${selectedIds.has(task.id) ? "ring-2 ring-[var(--accent)]" : ""}`}
    >
      <div className="flex items-start gap-2">
        {/* Spacja / Enter na kółku odhacza, a nie podnosi karty. */}
        <span className="contents" onKeyDown={(e) => e.stopPropagation()}>
          <DoneCircle task={task} closed={!isOpen(task)} readOnly={readOnly} onToggle={() => void toggle(task)} className="mt-px" />
        </span>
        <div className={`min-w-0 flex-1 break-words ${task.status === "done" ? "text-[var(--muted)] line-through" : ""}`}>{task.title}</div>
        <PeopleBadges task={task} className="mt-px" />
        {/* Podgląd jak na listach; klik, wciśnięcie i klawisze nie dochodzą do karty (otwarcie do edycji, przeciąganie). */}
        <button
          type="button"
          aria-label={`Podgląd zadania „${task.title}”`}
          title="Podgląd zadania"
          aria-pressed={openTaskId === task.id && openTaskMode === "preview"}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            select(task.id);
            openTask(task.id, "preview");
          }}
          className="flex h-5 shrink-0 items-center rounded px-1 text-[var(--muted)] opacity-50 group-hover/card:opacity-100 hover:bg-[var(--hover)] hover:text-[var(--accent)] focus:opacity-100 aria-pressed:text-[var(--accent)] aria-pressed:opacity-100"
          data-testid="board-preview-open"
        >
          <EyeIcon />
        </button>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--muted)]">
        {task.dueDate ? <span className={overdue ? "font-medium text-[var(--danger)]" : ""}>{relativeDay(task.dueDate, today)}{task.dueTime ? ` ${task.dueTime}` : ""}</span> : null}
        {task.recurrence ? <span title={describeRecurrence(task.recurrence)}>↻</span> : null}
        {by !== "status" && (task.status === "in_progress" || task.status === "waiting") ? <span>{task.status === "in_progress" ? "w trakcie" : "oczekuje"}</span> : null}
        {progress && progress.total ? <span title="Podzadania">☑ {progress.done}/{progress.total}</span> : null}
        {docsMissing && isOpen(task) ? (
          <span className="text-amber-700 dark:text-amber-300" title={`Brakujące dokumenty: ${docsMissing} — wstrzymują ukończenie`}>
            📄 {docsMissing}
          </span>
        ) : null}
        {tags.map((tag) => (
          <span key={tag.id} className={`px-1.5 ${TAG_CHIP}`} style={tagChipStyle(tag.color)}>
            {tag.name}
          </span>
        ))}
        {parentTitle ? <span className="truncate" title={`Podzadanie: ${parentTitle}`}>↑ {parentTitle}</span> : null}
        {listName ? <span className="truncate">{listName}</span> : null}
      </div>
    </li>
  );
});

function Column({
  column,
  by,
  data,
  today,
  listId,
  showList,
  smart,
  subtasks,
  edit,
  sortRef,
  sortStyle,
}: {
  column: BoardColumn;
  by: BoardBy;
  data: AppData;
  today: LocalDate;
  /** Lista nowych kart (widok listy / domyślny Inbox). */
  listId?: string;
  showList: boolean;
  /** Tablica widoku zbiorczego: termin nowych kart, podzadania z nazwą rodzica. */
  smart?: SmartBoard;
  /** Karty podzadań na tablicy — z nazwą rodzica. */
  subtasks: boolean;
  edit?: ColumnEdit;
  /** Węzeł i styl kolumny przeciąganej (tryb „Własne”). */
  sortRef?: (node: HTMLElement | null) => void;
  sortStyle?: CSSProperties;
}) {
  // Postęp podzadań i tytuł rodzica z pełnych danych, nie z przefiltrowanych (jak na telefonie): filtr nie zmienia „☑ 2/5”.
  const { workspaceId, data: all } = useAppEnv();
  const { setNodeRef, isOver } = useDroppable({ id: `column:${column.key}`, data: { column: column.key } });
  const [shown, setShown] = useState(PAGE);
  const [collapsed, setCollapsed] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const ref = (node: HTMLElement | null) => {
    setNodeRef(node);
    sortRef?.(node);
  };
  const visible = column.tasks.slice(0, shown);
  const ids = useMemo(() => visible.map((t) => cardId(column.key, t.id)), [visible, column.key]);
  const tagById = useMemo(() => new Map(data.tags.map((t) => [t.id, t])), [data.tags]);
  const listName = useMemo(() => boardListNames(data, workspaceId), [data, workspaceId]);
  const parents = useMemo(() => (subtasks ? new Map(all.tasks.map((t) => [t.id, t.title])) : null), [subtasks, all.tasks]);
  const children = useMemo(() => {
    const map = new Map<string, { done: number; total: number }>();
    for (const t of all.tasks) {
      if (!t.parentId || t.status === "cancelled") continue;
      const p = map.get(t.parentId) ?? { done: 0, total: 0 };
      p.total++;
      if (t.status === "done") p.done++;
      map.set(t.parentId, p);
    }
    return map;
  }, [all.tasks]);

  // Dodanie w kolumnie dostaje jej atrybut (status / priorytet / dzień / tag / lista).
  const add = {
    dueDate: smart?.addDue,
    ...(by === "status"
      ? { defaults: { status: column.key } }
      : by === "priority"
        ? { defaults: { priority: Number(column.key) } }
        : by === "weekday"
          ? { dueDate: column.key === "none" ? null : (column.key as LocalDate) }
          : by === "tag" && column.key !== "none"
            ? { defaults: { tagNames: [column.label] } }
            : by === "list"
              ? { listId: column.key }
              : by === "custom" && column.key !== "none"
                ? { defaults: { boardColumnId: column.key } }
                : {}),
  };

  if (collapsed) {
    return (
      <section ref={sortRef} style={sortStyle} className="flex w-10 shrink-0 flex-col items-center rounded-lg bg-black/5 py-2 dark:bg-white/5" data-column={column.key}>
        <button type="button" className="text-xs text-[var(--muted)] [writing-mode:vertical-rl]" onClick={() => setCollapsed(false)} aria-label={`Rozwiń kolumnę ${column.label}`}>
          {column.label} · {column.tasks.length}
        </button>
      </section>
    );
  }

  return (
    <section
      ref={ref}
      style={sortStyle}
      className={`flex w-72 shrink-0 flex-col rounded-lg p-2 transition-colors ${isOver ? "bg-indigo-50 ring-2 ring-[var(--accent)] dark:bg-indigo-950/40" : "bg-black/5 dark:bg-white/5"}`}
      data-column={column.key}
      aria-label={`Kolumna ${column.label}`}
    >
      <header className="group mb-2 flex items-center gap-2 px-1 text-sm font-semibold">
        {edit?.handle}
        {renaming && edit ? (
          <input
            autoFocus
            defaultValue={column.label}
            maxLength={60}
            aria-label="Nazwa kolumny"
            className="min-w-0 flex-1 rounded border border-[var(--accent)] bg-[var(--surface)] px-1 py-0.5 text-sm font-semibold outline-none"
            onBlur={(e) => {
              setRenaming(false);
              if (e.target.value.trim()) edit.onRename(e.target.value);
            }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                e.currentTarget.value = column.label;
                e.currentTarget.blur();
              }
            }}
          />
        ) : (
          <span
            className={`min-w-0 flex-1 truncate ${column.hint ? "cursor-help" : ""}`}
            title={column.hint ?? (edit ? "Kliknij dwukrotnie, aby zmienić nazwę" : undefined)}
            onDoubleClick={edit ? () => setRenaming(true) : undefined}
          >
            {column.label}
          </span>
        )}
        <span className="text-xs font-normal text-[var(--muted)]">{column.tasks.length}</span>
        {edit ? (
          <>
            <button type="button" className="text-xs text-[var(--muted)] opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 focus:opacity-100 hover:text-[var(--foreground)]" onClick={() => setRenaming(true)} aria-label={`Zmień nazwę kolumny ${column.label}`} title="Zmień nazwę">
              ✎
            </button>
            <button type="button" className="text-xs text-[var(--muted)] opacity-0 group-hover:opacity-100 pointer-coarse:opacity-100 focus:opacity-100 hover:text-[var(--danger)]" onClick={edit.onRemove} aria-label={`Usuń kolumnę ${column.label}`} title="Usuń kolumnę (zadania wrócą do „Do przypisania”)">
              ✕
            </button>
          </>
        ) : null}
        <button type="button" className="text-xs text-[var(--muted)] hover:text-[var(--foreground)]" onClick={() => setCollapsed(true)} aria-label={`Zwiń kolumnę ${column.label}`} title="Zwiń">
          ⟨
        </button>
      </header>
      {/* Dodanie nad kartami — widoczne bez przewijania długiej kolumny. */}
      {!column.fixed && canAdd(smart) && (!listId || listEditable(data, listId)) ? (
        <div className="mb-1.5">
          <QuickAdd placeholder="Dodaj kartę" listId={listId} {...add} />
        </div>
      ) : null}
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className="flex min-h-12 flex-col gap-1.5">
          {visible.map((t) => (
            <Card key={t.id} task={t} column={column.key} by={by} today={today} tags={t.tagIds.flatMap((id) => tagById.get(id) ?? [])} listName={showList ? listName.get(t.listId) : undefined} parentTitle={t.parentId ? parents?.get(t.parentId) : undefined} progress={children.get(t.id)} />
          ))}
        </ul>
      </SortableContext>
      {column.tasks.length > shown ? (
        <button type="button" className="mt-1 text-xs text-[var(--accent)] hover:underline" onClick={() => setShown((n) => n + PAGE)}>
          Pokaż więcej ({column.tasks.length - shown})
        </button>
      ) : null}
    </section>
  );
}

/** Własna kolumna z uchwytem do przeciągania (dnd-kit `useSortable`, poziomo). */
function SortableColumn({ onRename, onRemove, ...props }: Omit<Parameters<typeof Column>[0], "edit" | "sortRef" | "sortStyle"> & { onRename: (name: string) => void; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: columnSortId(props.column.key),
    data: { kind: "column", key: props.column.key } satisfies ColumnDragData,
  });
  const handle = (
    <button
      ref={setActivatorNodeRef}
      type="button"
      {...attributes}
      {...listeners}
      className="cursor-grab touch-none text-[var(--muted)] hover:text-[var(--foreground)]"
      aria-label={`Przenieś kolumnę ${props.column.label}`}
      title="Przeciągnij, aby zmienić kolejność"
    >
      ⠿
    </button>
  );
  return (
    <Column
      {...props}
      edit={{ handle, onRename, onRemove }}
      sortRef={setNodeRef}
      sortStyle={{ transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.6 : undefined, zIndex: isDragging ? 10 : undefined }}
    />
  );
}

const NO_COLUMNS: never[] = [];

/** Na tablicy widoku bez terminu nowych kart („Zaległe”) się nie dodaje. */
const canAdd = (smart: SmartBoard | undefined) => !smart || smart.addDue !== undefined;

/** Nazwy list na kartach i kolumnach; przy wszystkich przestrzeniach Inbox z nazwą przestrzeni. */
function boardListNames(data: AppData, workspaceId: string | null): Map<string, string> {
  const spaces = new Map(data.workspaces.map((w) => [w.id, w.name]));
  return new Map(data.lists.map((l) => [l.id, l.kind !== "inbox" ? l.name : workspaceId ? "Inbox" : `Inbox (${spaces.get(l.workspaceId) ?? ""})`]));
}

/** Dodanie własnej kolumny (pole nazwy w pasku tablicy). */
function AddColumn({ onAdd }: { onAdd: (name: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button className="py-1 text-xs" onClick={() => setOpen(true)} data-testid="board-add-column">
        + Kolumna
      </Button>
    );
  }
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(e) => {
        e.preventDefault();
        const input = e.currentTarget.elements.namedItem("name") as HTMLInputElement;
        if (!input.value.trim()) return;
        onAdd(input.value);
        input.value = "";
      }}
    >
      <Input name="name" autoFocus maxLength={60} placeholder="Nazwa kolumny" aria-label="Nazwa nowej kolumny" className="w-44 py-1 text-xs" onKeyDown={(e) => e.key === "Escape" && setOpen(false)} />
      <Button kind="primary" type="submit" className="py-1 text-xs">
        Dodaj
      </Button>
      <Button kind="ghost" className="py-1 text-xs" onClick={() => setOpen(false)}>
        Gotowe
      </Button>
    </form>
  );
}

/**
 * Tablica z zadań `tasks` (lista, przestrzeń albo wynik filtra). `listId` — lista nowych kart (pole
 * dodawania nad tablicą i „Dodaj kartę” u góry kolumny z jej polami); `showList` — nazwa listy na karcie.
 */
export function Board({
  data,
  ctx,
  tasks,
  by,
  onBy,
  listId,
  showList,
  addLabel,
  smart,
  sort,
  subtasks,
  onSubtasks,
}: {
  data: AppData;
  ctx: ViewContext;
  tasks: readonly ViewTask[];
  by: BoardBy;
  onBy: (by: BoardBy) => void;
  listId?: string;
  showList: boolean;
  /** Podpowiedź pola dodawania nad tablicą (dokąd trafi zadanie). */
  addLabel?: string;
  /** Widok zbiorczy (`smartBoard`): opcje kolumn, opis „Gotowe”, termin nowych kart. */
  smart?: SmartBoard;
  /** Kolejność kart w kolumnach (wspólna z widokiem listy); brak / „Ręcznie” — przeciąganie układa karty. */
  sort?: SortChoice;
  /** Zapisany wybór „Podzadania” (brak = domyślnie widoku) i jego zmiana; bez `onSubtasks` — bez przełącznika. */
  subtasks?: boolean;
  onSubtasks?: (shown: boolean) => void;
}) {
  const { run, notify } = useTaskActions();
  const { store } = useAppEnv();
  const showSubtasks = boardSubtasksShown(subtasks, smart?.options);
  const smartOptions = smart?.options;
  const options = useMemo(() => ({ ...smartOptions, subtasks: showSubtasks }), [smartOptions, showSubtasks]);
  // Kryterium (nie „Ręcznie” / „Domyślnie”): karty w kolumnie układa sortowanie, nie przeciąganie.
  const sortKey = sort?.by ?? "manual";
  const sortDir = sort?.dir ?? "asc";
  const sortBy = useMemo(() => (sortKey !== "manual" ? { by: sortKey, dir: sortDir } : undefined), [sortKey, sortDir]);
  const doneNote = smart ? smart.doneNote : "„Gotowe” z ostatnich 7 dni";
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes: KEYBOARD_CODES }));
  const lists = useMemo(() => {
    const used = new Set(tasks.map((t) => t.listId));
    return data.lists.filter((l) => used.has(l.id) || l.id === listId);
  }, [data.lists, tasks, listId]);
  // Przestrzeń tablicy: wybrana albo wspólna dla jej list (tagi przestrzeni, własne kolumny).
  const space = ctx.workspaceId ?? (lists.length && lists.every((l) => l.workspaceId === lists[0]!.workspaceId) ? lists[0]!.workspaceId : null);
  const custom = by === "custom";
  // Własne kolumny należą do listy: tylko tablica jednej listy (widok listy albo przestrzeń z jedną listą).
  const owner = lists.length === 1 ? lists[0] : undefined;
  // Lista tylko do podglądu (gość): bez dodawania kart i zmian kolumn.
  const locked = listId ? !listEditable(data, listId) : false;
  const columnsLocked = owner ? !listEditable(data, owner.id) : locked;
  const defs = owner?.boardColumns ?? NO_COLUMNS;
  // Kolumny tagów: tagi przestrzeni tablicy + użyte na kartach.
  const tags = useMemo(() => tagsForWorkspace(data.tags, space, tasks.flatMap((t) => t.tagIds)), [data.tags, space, tasks]);
  const columns = useMemo(() => {
    if (custom && !owner) return [];
    const names = boardListNames(data, ctx.workspaceId ?? null);
    const named = lists.map((l) => ({ id: l.id, name: names.get(l.id) ?? l.name, sortKey: l.sortKey }));
    return boardColumns(tasks, by, { today: ctx.today, firstDayOfWeek: ctx.firstDayOfWeek, ...options, sort: sortBy }, { tags, lists: named, columns: defs });
  }, [tasks, by, custom, owner, data, ctx.workspaceId, ctx.today, ctx.firstDayOfWeek, options, tags, lists, defs, sortBy]);
  // Kolumna bez wartości (do przypisania / bez terminu / bez tagu) — pierwsza i przypięta.
  const pinned = columns[0]?.key === "none" ? columns[0] : undefined;
  const scrolled = pinned ? columns.filter((c) => c !== pinned) : columns;
  const columnIds = useMemo(() => (custom ? defs.map((d) => columnSortId(d.id)) : []), [custom, defs]);
  // Kolumny po ostatniej własnej zmianie: dwie zmiany szybciej niż odświeżenie zapytania nie nadpisują się.
  const latest = useRef(defs);
  useEffect(() => {
    latest.current = defs;
  }, [defs]);
  const editColumns = (make: (current: readonly BoardColumnDef[]) => TaskOp[] | { ops: TaskOp[]; undo?: TaskOp[] }, text?: string) => {
    try {
      const result = make(latest.current);
      const { ops, undo } = Array.isArray(result) ? { ops: result, undo: undefined } : result;
      const next = ops.find((op) => op.table === "lists")?.patch.board_columns;
      if (next !== undefined) latest.current = (next as BoardColumnDef[] | null) ?? [];
      void run(ops, text ? { text, undo } : undefined);
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  };

  // Pełny ekran: tablica przykrywa aplikację (warstwa `fixed`, przewijana), a przeglądarka — o ile pozwoli —
  // przechodzi w tryb pełnoekranowy. Szybkie dodawanie i dymki leżą nad warstwą.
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
  // Esc bez przeglądarkowego pełnego ekranu — poza polami, okienkami i przeciąganiem z klawiatury (tam Esc je anuluje).
  const dragging = useRef(false);
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || dragging.current || keyForTaskPanel()) return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.closest("input, textarea, select, [role=dialog], [role=menu]"))) return;
      e.preventDefault();
      exitFull();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, exitFull]);

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    dragging.current = false;
    if (!over) return;
    const dragged = active.data.current as CardData | ColumnDragData | undefined;
    if (dragged && "kind" in dragged) {
      const target = over.data.current as ColumnDragData | undefined;
      if (owner && target?.kind === "column") editColumns((current) => moveBoardColumnOps(owner.id, current, dragged.key, current.findIndex((d) => d.id === target.key)));
      return;
    }
    const from = dragged;
    const overCard = over.data.current as (CardData & { sortable?: { index: number } }) | { column: string } | undefined;
    if (!from || !overCard) return;
    const toKey = overCard.column;
    const target = columns.find((c) => c.key === toKey);
    const task = data.tasks.find((t) => t.id === from.taskId);
    if (!target || !task) return;
    // Na kartę — jej miejsce (przy przesuwaniu w dół tej samej kolumny — za nią); na pustą część kolumny — koniec.
    const rest = target.tasks.filter((t) => t.id !== task.id);
    const same = from.column === toKey;
    const fromIndex = target.tasks.findIndex((t) => t.id === task.id);
    let index = rest.length;
    if ("taskId" in overCard) {
      const overIndex = rest.findIndex((t) => t.id === overCard.taskId);
      index = same && fromIndex < target.tasks.findIndex((t) => t.id === overCard.taskId) ? overIndex + 1 : overIndex;
    }
    if (same && index === fromIndex) return;
    if (same && sortBy && sort) return notify(`Kolejność kart ustala sortowanie „${sort.labels[sort.by] ?? sort.by}” — wybierz „${sort.labels.manual ?? "Ręcznie"}”, żeby układać karty.`);
    if (!same && target.fixed) return notify(`Na kolumnę „${target.label}” nie da się przenieść — wybierz dzień.`);
    if (by === "tag" && toKey !== "none" && from.column !== toKey && task.tagIds.includes(toKey)) return notify("Zadanie ma już ten tag.");
    const drop = async () => {
      const now = new Date();
      // M23: karta na „Gotowe” — jak „Ukończ”, z pytaniem o brakujące dokumenty.
      const gate = by === "status" && toKey === "done" && !same ? await confirmDocGate(store, [task], now) : null;
      if (gate === null && by === "status" && toKey === "done" && !same) return;
      const { ops, undo } = boardDropOps(task, data.tasks, by, from.column, toKey, target.tasks, Math.max(0, index), { today: ctx.today, now, timeZone: ctx.timeZone, sorted: !!sortBy });
      if (gate) {
        ops.push(...gate.waive.ops);
        undo.push(...gate.waive.undo);
      }
      void run(ops, same ? undefined : { text: `„${task.title}” → ${target.label}`, undo });
    };
    void drop();
  };

  return (
    <div className={`flex min-h-0 flex-col gap-2 ${full ? "fixed inset-0 z-[25] overflow-auto bg-[var(--background)] p-3" : ""}`} data-testid="board-view" data-full={full || undefined}>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-[var(--muted)]">Kolumny:</span>
        <Select aria-label="Kryterium kolumn" value={by} onChange={(e) => onBy(e.target.value as BoardBy)} className="py-1 text-xs">
          {(Object.keys(BOARD_BY) as BoardBy[]).map((k) => (
            <option key={k} value={k}>
              {BOARD_BY[k]}
            </option>
          ))}
        </Select>
        {sort ? (
          <SortControls
            by={sort.by}
            dir={sort.dir}
            labels={sort.labels}
            title="Kolejność kart w kolumnach"
            onBy={(next) => sort.onChange({ sortBy: next, sortDir: undefined })}
            onDir={() => sort.onChange({ sortDir: sort.dir === "desc" ? undefined : "desc" })}
          />
        ) : null}
        {onSubtasks ? (
          <label className="flex items-center gap-1.5" title={BOARD_SUBTASKS.hint}>
            <input type="checkbox" checked={showSubtasks} onChange={(e) => onSubtasks(e.target.checked)} data-testid="board-subtasks" />
            {BOARD_SUBTASKS.label}
          </label>
        ) : null}
        {by === "status" && doneNote ? <span className="text-[var(--muted)]">{doneNote}</span> : null}
        {custom && owner ? <span className="text-[var(--muted)]">Kolumny listy „{owner.kind === "inbox" ? "Inbox" : owner.name}” — przeciągnij ⠿, by zmienić kolejność</span> : null}
        <div className="ml-auto flex items-center gap-2">
          {custom && owner && !columnsLocked ? <AddColumn onAdd={(name) => editColumns((current) => addBoardColumnOps(owner.id, current, name))} /> : null}
          <Button className="py-1 text-xs" onClick={full ? exitFull : enterFull} title={full ? "Zamknij pełny ekran (Esc)" : "Tablica na cały ekran"} data-testid="board-full">
            {full ? "✕ Zamknij pełny ekran" : "⛶ Pełny ekran"}
          </Button>
        </div>
      </div>
      {locked || !canAdd(smart) ? null : (
        <div className="max-w-xl">
          <QuickAdd listId={listId} dueDate={smart?.addDue} placeholder={addLabel ?? "Dodaj zadanie"} />
        </div>
      )}
      {custom && !owner ? (
        <p className="py-6 text-sm text-[var(--muted)]" data-testid="board-custom-no-list">
          Własne kolumny należą do listy — otwórz listę i przełącz ją na „Tablica”.
        </p>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={collision}
        onDragStart={() => void (dragging.current = true)}
        onDragCancel={() => void (dragging.current = false)}
        onDragEnd={onDragEnd}
      >
        {/* Kolumna bez wartości stoi w miejscu, przewijają się pozostałe (na wąskim ekranie — całość). */}
        <div className="flex gap-3 overflow-x-auto pb-4 sm:overflow-visible sm:pb-0" data-testid="board">
          {pinned ? (
            <div className="flex shrink-0 sm:pb-4">
              <Column column={pinned} by={by} data={data} today={ctx.today} listId={listId} showList={showList} smart={smart} subtasks={showSubtasks} />
            </div>
          ) : null}
          <div className="flex gap-3 sm:min-w-0 sm:flex-1 sm:overflow-x-auto sm:pb-4" data-testid="board-scroll">
          <SortableContext items={columnIds} strategy={horizontalListSortingStrategy}>
            {scrolled.map((c) =>
              custom && owner && !columnsLocked && c.key !== "none" ? (
                <SortableColumn
                  key={c.key}
                  column={c}
                  by={by}
                  data={data}
                  today={ctx.today}
                  listId={listId}
                  showList={showList}
                  smart={smart}
                  subtasks={showSubtasks}
                  onRename={(name) => editColumns((current) => renameBoardColumnOps(owner.id, current, c.key, name))}
                  onRemove={() => editColumns((current) => removeBoardColumnOps(owner.id, current, c.key, data.tasks), `Usunięto kolumnę „${c.label}”`)}
                />
              ) : (
                <Column key={c.key} column={c} by={by} data={data} today={ctx.today} listId={listId} showList={showList} smart={smart} subtasks={showSubtasks} />
              ),
            )}
          </SortableContext>
          {!columns.length && !custom ? <p className="py-6 text-sm text-[var(--muted)]">{by === "tag" ? "Brak tagów." : "Brak kolumn."}</p> : null}
          </div>
        </div>
      </DndContext>
    </div>
  );
}
