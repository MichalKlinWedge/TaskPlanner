"use client";

/**
 * Szybkie szukanie zadań (`#/search`, F4, lupa w nagłówku): jedno pole szuka w nazwie, opisie,
 * osobach, tagach, liście i datach; wyniki z podświetloną frazą. Domyślnie tylko aktywne zadania
 * (chip „Status: aktywne”), pozostałe warunki — „+ Filtr” (ten sam `FilterBar` co w widokach).
 * Reguły dopasowania i kolejności są w `core` (`task-search.ts`). Fraza i filtr zostają do końca
 * sesji karty, więc powrót do szukania pokazuje ostatnie wyniki.
 */
import {
  assigneeOf,
  dayChip,
  DEFAULT_SEARCH_FILTER,
  highlightParts,
  isEmptyFilter,
  isActiveStatuses,
  isOpen,
  plural,
  searchTasks,
  TASK_SEARCH_HINT,
  TASK_STATUS,
  type FilterQuery,
  type TaskSearchHit,
  type TaskSearchSource,
  type TextRange,
  type ViewContext,
} from "@taskplanner/core";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { listEditable, type AppData } from "@/lib/app-data";
import { useLocalQuery } from "@/lib/local-store";

import { useAppEnv } from "./app-env";
import { FilterBar } from "./filter-bar";
import { DoneCircle, useTaskActions } from "./task-item";
import { inputClass } from "./ui";

/** Zdarzenie okna: F4 / lupa przy otwartym szukaniu — fokus w polu i zaznaczenie frazy. */
export const FOCUS_SEARCH_EVENT = "tp-focus-search";

const PAGE = 50;

/** Ostatnie szukanie (pamięć karty, bez zapisu). */
let last: { text: string; filter: FilterQuery } = { text: "", filter: DEFAULT_SEARCH_FILTER };

function Marked({ text, ranges }: { text: string; ranges: readonly TextRange[] }): ReactNode {
  return highlightParts(text, ranges).map((p, i) =>
    p.hit ? (
      <mark key={i} className="rounded bg-amber-200/80 text-inherit dark:bg-amber-700/60">
        {p.text}
      </mark>
    ) : (
      <span key={i}>{p.text}</span>
    ),
  );
}

/** Warunki poza statusem — wtedy puste pole też pokazuje wyniki (sam status pokazałby prawie wszystko). */
const hasConditions = (filter: FilterQuery) => !isEmptyFilter({ ...filter, statuses: undefined });
/** Filtr = domyślny „tylko aktywne”. */
const isDefault = (filter: FilterQuery) => isActiveStatuses(filter.statuses) && !hasConditions(filter);

export function TaskSearchView({ data, ctx }: { data: AppData; ctx: ViewContext }) {
  const { store, openTask, select, selectedIds } = useAppEnv();
  const [text, setText] = useState(last.text);
  const [filter, setFilter] = useState<FilterQuery>(last.filter);
  const [everywhere, setEverywhere] = useState(false);
  const [shown, setShown] = useState(PAGE);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    last = { text, filter };
  }, [text, filter]);

  useEffect(() => {
    const focus = () => {
      input.current?.focus();
      input.current?.select();
    };
    focus();
    window.addEventListener(FOCUS_SEARCH_EVENT, focus);
    return () => window.removeEventListener(FOCUS_SEARCH_EVENT, focus);
  }, []);

  // Opisy tylko w otwartym widoku (dane widoków ich nie trzymają).
  const { rows: descriptionRows } = useLocalQuery<{ id: string; d: string }>(
    store,
    "select id, description_md as d from tasks where deleted_at is null and description_md is not null and description_md <> ''",
    [],
    ["tasks"],
  );

  const sources = useMemo((): TaskSearchSource[] => {
    const descriptions = new Map(descriptionRows.map((r) => [r.id, r.d]));
    const workspaceName = new Map(data.workspaces.map((w) => [w.id, w.name]));
    const listName = new Map(data.lists.map((l) => [l.id, l.kind === "inbox" ? `Inbox (${workspaceName.get(l.workspaceId) ?? ""})` : l.name]));
    const tagName = new Map(data.tags.map((t) => [t.id, t.name]));
    return data.tasks.map((task) => {
      const assignee = assigneeOf(task.assigneeId, data.collaborators);
      const participants = (data.participants.get(task.id) ?? []).filter((id) => id !== task.assigneeId).flatMap((id) => assigneeOf(id, data.collaborators) ?? []);
      return {
        task,
        description: descriptions.get(task.id),
        listName: listName.get(task.listId),
        tagNames: task.tagIds.flatMap((id) => tagName.get(id) ?? []),
        people: [...(assignee ? [{ name: assignee.name, role: "assignee" as const }] : []), ...participants.map((p) => ({ name: p.name, role: "participant" as const }))],
      };
    });
  }, [data.tasks, data.lists, data.workspaces, data.tags, data.collaborators, data.participants, descriptionRows]);

  const searching = text.trim() !== "" || hasConditions(filter);
  const workspaceId = everywhere ? null : (ctx.workspaceId ?? null);
  const hits = useMemo(() => (searching ? searchTasks(sources, text, { today: ctx.today, workspaceId }, { filter }) : []), [searching, sources, text, ctx.today, workspaceId, filter]);
  const current = Math.min(active, Math.max(0, hits.length - 1));
  const workspaceName = ctx.workspaceId ? data.workspaces.find((w) => w.id === ctx.workspaceId)?.name : null;

  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const open = (hit: TaskSearchHit | undefined) => {
    if (!hit) return;
    select(hit.task.id);
    openTask(hit.task.id);
  };

  return (
    <div className="mx-auto max-w-4xl" data-testid="task-search">
      <header className="tp-view-header mb-2">
        <h1 className="text-xl font-semibold">Szukaj zadań</h1>
        <p className="text-sm text-[var(--muted)]">{TASK_SEARCH_HINT}</p>
      </header>
      <div className="relative mb-2">
        <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-[var(--muted)]">
          <SearchIcon />
        </span>
        <input
          ref={input}
          type="search"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setActive(0);
            setShown(PAGE);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive(Math.min(current + 1, Math.min(hits.length, shown) - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive(Math.max(current - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              open(hits[current]);
            } else if (e.key === "Escape" && text) {
              // Pierwszy Esc czyści pole, drugi (pusty) zostaje skrótom powłoki.
              e.preventDefault();
              e.stopPropagation();
              setText("");
            }
          }}
          placeholder="Nazwa, opis, osoba, tag, data (np. 15.12, jutro)…"
          aria-label="Szukaj zadań"
          aria-controls="task-search-results"
          aria-activedescendant={hits[current] ? `task-search-${current}` : undefined}
          className={`${inputClass} w-full py-2.5 pl-9 text-base`}
          data-testid="task-search-input"
        />
      </div>
      <FilterBar
        query={filter}
        onChange={(next) => {
          setFilter(next);
          setActive(0);
          setShown(PAGE);
        }}
      >
        {!isDefault(filter) ? (
          <button type="button" className="px-1 text-[var(--muted)] hover:text-[var(--foreground)]" onClick={() => setFilter(DEFAULT_SEARCH_FILTER)}>
            Domyślne (aktywne)
          </button>
        ) : null}
      </FilterBar>
      {workspaceName ? (
        <p className="mb-2 text-xs text-[var(--muted)]">
          {everywhere ? "We wszystkich przestrzeniach. " : `W przestrzeni „${workspaceName}”. `}
          <button type="button" className="text-[var(--accent)] underline" onClick={() => setEverywhere(!everywhere)}>
            {everywhere ? `Tylko „${workspaceName}”` : "Szukaj we wszystkich"}
          </button>
        </p>
      ) : null}
      {searching ? (
        <p className="mb-1 text-xs text-[var(--muted)]" aria-live="polite" data-testid="task-search-count">
          {hits.length ? `Znaleziono ${plural(hits.length, ["zadanie", "zadania", "zadań"])}` : "Nic nie znaleziono — zmień frazę albo warunki (np. usuń „Status: aktywne”, żeby szukać też w zakończonych)."}
        </p>
      ) : (
        <p className="py-6 text-center text-sm text-[var(--muted)]">Wpisz frazę — wyniki pojawiają się od razu. ↑↓ wybiera, Enter otwiera zadanie.</p>
      )}
      <ul ref={list} id="task-search-results" role="listbox" aria-label="Wyniki szukania" className="divide-y divide-[var(--line)]">
        {hits.slice(0, shown).map((hit, i) => (
          <SearchRow key={hit.task.id} hit={hit} index={i} active={i === current} selected={selectedIds.has(hit.task.id)} today={ctx.today} data={data} onOpen={() => open(hit)} onHover={() => setActive(i)} />
        ))}
      </ul>
      {hits.length > shown ? (
        <button type="button" className="mt-2 text-sm text-[var(--accent)] underline" onClick={() => setShown(shown + PAGE)}>
          Pokaż więcej ({hits.length - shown})
        </button>
      ) : null}
    </div>
  );
}

function SearchRow({ hit, index, active, selected, today, data, onOpen, onHover }: { hit: TaskSearchHit; index: number; active: boolean; selected: boolean; today: string; data: AppData; onOpen: () => void; onHover: () => void }) {
  const { toggle } = useTaskActions();
  const { task } = hit;
  const closed = !isOpen(task);
  const list = data.lists.find((l) => l.id === task.listId);
  const workspace = data.workspaces.find((w) => w.id === task.workspaceId);
  const listLabel = list ? (list.kind === "inbox" ? `Inbox (${workspace?.name ?? ""})` : list.name) : "";
  const overdue = !closed && task.dueDate !== null && task.dueDate < today;
  return (
    <li
      id={`task-search-${index}`}
      data-index={index}
      data-task-id={task.id}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      className={`flex items-start gap-2 px-2 py-2 text-sm ${active ? "bg-[var(--hover)]" : ""} ${selected ? "shadow-[inset_3px_0_0_var(--accent)]" : ""}`}
    >
      <DoneCircle task={task} closed={closed} readOnly={!listEditable(data, task.listId)} onToggle={() => void toggle(task)} className="mt-0.5" />
      <button type="button" className="min-w-0 flex-1 cursor-pointer text-left" onClick={onOpen}>
        <span className={`block font-medium ${closed ? "text-[var(--muted)] line-through" : ""}`}>
          <Marked text={task.title} ranges={hit.title} />
        </span>
        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[var(--muted)]">
          {listLabel ? (
            <span>
              <Marked text={listLabel} ranges={hit.list} />
            </span>
          ) : null}
          {closed || task.status !== "todo" ? <span>{TASK_STATUS[task.status]}</span> : null}
          {task.startDate ? <DateChip label="od" date={task.startDate} hit={hit.dates.includes("start")} /> : null}
          {task.dueDate ? <DateChip label="termin" date={task.dueDate} hit={hit.dates.includes("due") || hit.dates.includes("span")} danger={overdue} /> : null}
          {hit.people.map((p) => (
            <span key={`${p.role}:${p.name}`}>
              {p.role === "assignee" ? "odpowiedzialny" : "uczestnik"}: <Marked text={p.name} ranges={p.ranges} />
            </span>
          ))}
          {hit.tags.map((t) => (
            <span key={t.name} className="rounded-full bg-black/5 px-1.5 dark:bg-white/10">
              @<Marked text={t.name} ranges={t.ranges} />
            </span>
          ))}
        </span>
        {hit.snippet ? (
          <span className="mt-0.5 block text-xs text-[var(--foreground)]/80" data-testid="task-search-snippet">
            <Marked text={hit.snippet.text} ranges={hit.snippet.ranges} />
          </span>
        ) : null}
      </button>
    </li>
  );
}

function DateChip({ label, date, hit, danger = false }: { label: string; date: string; hit: boolean; danger?: boolean }) {
  return (
    <span className={danger ? "text-[var(--danger)]" : undefined}>
      {label}{" "}
      {hit ? <mark className="rounded bg-amber-200/80 text-inherit dark:bg-amber-700/60">{dayChip(date)}</mark> : dayChip(date)}
    </span>
  );
}

export function SearchIcon({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}
