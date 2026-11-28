"use client";

/**
 * Przeciąganie zadań (dnd-kit, jak w PoC-5): kolejność ręczna i drzewo w widoku listy
 * (`dropTaskOps`) oraz przenoszenie między dniami w „Nadchodzących” (`bulkTaskOps` → termin).
 * Uchwyt „⋮⋮” w wierszu; klawiatura: fokus na uchwycie, Spacja, strzałki, Spacja. Przeciągnięcie
 * w prawo nad wierszem robi z zadania jego podzadanie (wiersz-rodzic podświetlony), w lewo — poziom wyżej.
 */
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { bulkTaskOps, dropTaskOps, nudgeTaskOps, relativeDay, type LocalDate, type TaskOp, type ViewTask } from "@taskplanner/core";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

import { useAppEnv } from "./app-env";
import { TaskItem, useTaskActions, type TaskItemProps } from "./task-item";

const useTaskSensors = () =>
  useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));

// ── Lista: kolejność i drzewo ────────────────────────────────────────────────────────────────

/** Margines w poziomie, w którym wskaźnik nadal „jest nad wierszem” — uchwyt stoi na lewo od wiersza, a krok w lewo = poziom wyżej. */
const ROW_SLACK_PX = 120;

/** Wiersz pod wskaźnikiem (z klawiatury — najbliższy); puszczenie poza listą nic nie zmienia. */
const rowCollision: CollisionDetection = (args) => {
  const p = args.pointerCoordinates;
  if (!p) return closestCenter(args);
  const hits = args.droppableContainers.filter((c) => {
    const r = args.droppableRects.get(c.id);
    return r && p.y >= r.top && p.y <= r.bottom && p.x >= r.left - ROW_SLACK_PX && p.x <= r.right + ROW_SLACK_PX;
  });
  return hits.length ? closestCenter({ ...args, droppableContainers: hits }) : [];
};

/** Przesunięcie w prawo (px), od którego upuszczenie robi z zadania podzadanie; w lewo — poziom wyżej. */
const NEST_PX = 32;

/** Rodzic, pod który trafi przeciągane zadanie (podświetlony wiersz w czasie przeciągania). */
const NestTarget = createContext<string | null>(null);

type DropPlan = { ops: TaskOp[] | null; parentId: string | null; inside: boolean };

/**
 * Co zrobi upuszczenie: nad innym wierszem przed / za nim, a z przesunięciem w prawo — do środka (ostatnie
 * podzadanie); nad własnym miejscem przesunięcie w prawo / w lewo = krok w głąb / poziom wyżej (`nudgeTaskOps`).
 */
function dropPlan(tasks: readonly ViewTask[], ids: readonly string[], activeId: string, overId: string, dx: number): DropPlan | null {
  const nest = dx >= NEST_PX ? "in" : dx <= -NEST_PX ? "out" : null;
  let ops: TaskOp[] | null;
  if (activeId === overId) {
    if (!nest) return null;
    ops = nudgeTaskOps(tasks, ids, activeId, nest);
  } else if (nest === "in") ops = dropTaskOps(tasks, activeId, overId, "inside");
  else ops = dropTaskOps(tasks, activeId, overId, ids.indexOf(activeId) < ids.indexOf(overId) ? "after" : "before");
  const move = ops?.find((op) => op.id === activeId && "parent_id" in op.patch);
  const parentId = move ? ((move.patch.parent_id as string | null) ?? null) : null;
  return { ops, parentId, inside: !!parentId };
}

/** Lista z przeciąganiem: `ids` — wiersze w kolejności na ekranie (spłaszczone drzewo). */
export function SortableTaskList({ ids, children }: { ids: readonly string[]; children: ReactNode }) {
  const { data } = useAppEnv();
  const { run, notify } = useTaskActions();
  const sensors = useTaskSensors();
  const [nestTarget, setNestTarget] = useState<string | null>(null);
  const planKey = useRef("");

  const onDragMove = ({ active, over, delta }: DragMoveEvent) => {
    const key = `${over?.id ?? ""}|${delta.x >= NEST_PX ? 1 : delta.x <= -NEST_PX ? -1 : 0}`;
    if (key === planKey.current) return;
    planKey.current = key;
    const plan = over ? dropPlan(data.tasks, ids, String(active.id), String(over.id), delta.x) : null;
    setNestTarget(plan?.inside ? plan.parentId : null);
  };

  const reset = () => {
    planKey.current = "";
    setNestTarget(null);
  };

  const onDragEnd = ({ active, over, delta }: DragEndEvent) => {
    reset();
    if (!over) return;
    const plan = dropPlan(data.tasks, ids, String(active.id), String(over.id), delta.x);
    if (!plan) return;
    const { ops } = plan;
    if (ops === null) return notify("Tu nie można upuścić: we własne podzadanie albo ponad 4 poziomy zadań.");
    if (!ops.length) return;
    // „Cofnij” = poprzednie wartości tych samych pól (kolejność, rodzic, lista) — chybione upuszczenie robi z zadania podzadanie.
    const byId = new Map(data.tasks.map((t) => [t.id, t]));
    const undo = ops.flatMap((op): TaskOp[] => {
      const t = byId.get(op.id);
      if (!t) return [];
      const before: Record<string, unknown> = {};
      if ("sort_key" in op.patch) before.sort_key = t.sortKey;
      if ("parent_id" in op.patch) before.parent_id = t.parentId ?? null;
      if ("list_id" in op.patch) before.list_id = t.listId;
      return [{ table: "tasks", id: op.id, patch: before }];
    });
    const dragged = byId.get(String(active.id));
    const nested = ops.some((op) => op.id === String(active.id) && "parent_id" in op.patch);
    const parent = plan.parentId ? byId.get(plan.parentId) : undefined;
    const text = parent
      ? `„${dragged?.title ?? ""}” jest teraz podzadaniem „${parent.title}”`
      : nested
        ? `Przeniesiono „${dragged?.title ?? ""}” w drzewie zadań`
        : `Zmieniono kolejność „${dragged?.title ?? ""}”`;
    void run(ops, { text, undo });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={rowCollision} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={reset}>
      <SortableContext items={[...ids]} strategy={verticalListSortingStrategy}>
        <NestTarget.Provider value={nestTarget}>
          <ul className="divide-y divide-[var(--line)]">{children}</ul>
        </NestTarget.Provider>
      </SortableContext>
    </DndContext>
  );
}

export function SortableTaskItem(props: TaskItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.task.id });
  const nest = useContext(NestTarget) === props.task.id;
  return (
    <TaskItem
      {...props}
      dnd={{ ref: setNodeRef, style: { transform: CSS.Transform.toString(transform), transition }, handle: { ...attributes, ...listeners }, dragging: isDragging, nest }}
    />
  );
}

// ── Nadchodzące: między dniami ───────────────────────────────────────────────────────────────

const DAY = "day:";

/** Kontener dni: upuszczenie zadania na dzień zmienia termin (godzina zostaje, zakres się przesuwa). */
export function DayDnd({ children }: { children: ReactNode }) {
  const { data, today, timeZone } = useAppEnv();
  const { run, notify } = useTaskActions();
  const sensors = useTaskSensors();

  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const date = over && String(over.id).startsWith(DAY) ? (String(over.id).slice(DAY.length) as LocalDate) : null;
    const task = data.tasks.find((t) => t.id === active.data.current?.taskId);
    if (!date || !task || task.dueDate === date) return;
    const { ops, undo } = bulkTaskOps([task], data.tasks, { kind: "date", date }, { today, now: new Date(), timeZone });
    if (!ops.length) return notify("Nic do zmiany.");
    void run(ops, { text: `„${task.title}” → ${relativeDay(date, today)}`, undo });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragEnd={onDragEnd}>
      {children}
    </DndContext>
  );
}

/** Sekcja dnia jako cel upuszczenia (podświetlona, gdy nad nią jest zadanie). */
export function DayDrop({ date, children }: { date: LocalDate; children: (over: boolean) => ReactNode }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${DAY}${date}` });
  return <div ref={setNodeRef}>{children(isOver)}</div>;
}

/** Zadanie do przeciągnięcia na inny dzień (wirtualne wystąpienia serii — nie). */
export function DraggableTaskItem(props: TaskItemProps & { dragKey: string }) {
  const { dragKey, ...rest } = props;
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({ id: dragKey, data: { taskId: props.task.id } });
  return (
    <TaskItem
      {...rest}
      dnd={{ ref: setNodeRef, style: { transform: CSS.Translate.toString(transform), zIndex: isDragging ? 20 : undefined, position: "relative" }, handle: { ...attributes, ...listeners }, dragging: isDragging }}
    />
  );
}
