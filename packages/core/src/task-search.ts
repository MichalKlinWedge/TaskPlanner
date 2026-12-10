/**
 * Szybkie szukanie zadań (v1.x, web F4 / lupa): jedno pole szuka naraz w nazwie, opisie, osobach
 * (odpowiedzialny, uczestnicy), tagach, nazwie listy i datach (termin / początek). Każde słowo
 * zapytania musi pasować gdzieś — jak w palecie (`search.ts`): bez ogonków i wielkości liter, od
 * początku słowa, w środku słowa od 3 znaków. Słowo, które jest datą („15.12”, „15.12.2026”,
 * „2026-12-15”, „dziś”, „jutro”…), pasuje też do zadań z tym dniem w terminie / początku albo
 * trwających w tym dniu. Domyślnie tylko aktywne zadania (nie zakończone i nie anulowane) —
 * warunek „Status” filtra (`DEFAULT_SEARCH_FILTER`), który da się zmienić jak każdy inny
 * warunek zaawansowany (`FilterQuery`). Wynik niesie zakresy do podświetlenia w każdym polu.
 */
import { addDays } from './dates.ts';
import { compareText } from './format.ts';
import { parseMarkdown, spansText, type MdBlock } from './markdown.ts';
import { normalizeText } from './search.ts';
import type { TaskStatus } from './schemas/primitives.ts';
import { matchesFilter, type FilterQuery, type ViewContext, type ViewTask } from './views.ts';

/** Statusy „aktywne” — domyślny warunek szukania. */
export const ACTIVE_STATUSES: readonly TaskStatus[] = ['todo', 'in_progress', 'waiting'];

/** Filtr na start szukania: tylko aktywne zadania. */
export const DEFAULT_SEARCH_FILTER: FilterQuery = { statuses: [...ACTIVE_STATUSES] };

/** Czy warunek statusu to dokładnie „aktywne” (chip „Status: aktywne”). */
export const isActiveStatuses = (statuses: readonly TaskStatus[] | undefined): boolean =>
  !!statuses && statuses.length === ACTIVE_STATUSES.length && ACTIVE_STATUSES.every((s) => statuses.includes(s));

export type TextRange = readonly [number, number];

/** Zadanie z danymi do szukania (aplikacja dokłada opis, nazwy listy, tagów i osób z lokalnej bazy). */
export interface TaskSearchSource {
  task: ViewTask;
  /** Opis w Markdownie. */
  description?: string | null;
  listName?: string;
  tagNames?: readonly string[];
  /** Odpowiedzialny i uczestnicy (nazwy współpracowników). */
  people?: readonly { name: string; role: 'assignee' | 'participant' }[];
}

export interface TaskSearchHit {
  task: ViewTask;
  score: number;
  /** Zakresy `[od, do)` w tytule. */
  title: TextRange[];
  /** Fragment opisu (zwykły tekst) z trafieniem; `null` = opis nie pasował. */
  snippet: { text: string; ranges: TextRange[] } | null;
  /** Pasujące osoby. */
  people: { name: string; role: 'assignee' | 'participant'; ranges: TextRange[] }[];
  /** Pasujące tagi. */
  tags: { name: string; ranges: TextRange[] }[];
  /** Zakresy w nazwie listy (puste = nie pasowała). */
  list: TextRange[];
  /** Które daty pasowały do słowa-daty. */
  dates: ('due' | 'start' | 'span')[];
}

// ── Zapytanie ────────────────────────────────────────────────────────────────────────────────

interface Term {
  /** Słowa po normalizacji (z „15.12” → „15”, „12”); wszystkie muszą pasować do jednego pola tekstu. */
  words: string[];
  /** Dzień, jeśli słowo jest datą. */
  date: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

function validDate(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

const RELATIVE: Record<string, number> = { dzis: 0, dzisiaj: 0, jutro: 1, pojutrze: 2, wczoraj: -1, przedwczoraj: -2 };

/**
 * Słowo zapytania jako dzień: `dziś` / `jutro` / `pojutrze` / `wczoraj`, `D.M` / `D/M` (najbliższy taki
 * dzień od dziś − 6 miesięcy, czyli raczej nadchodzący niż dawny), `D.M.RRRR` / `D.M.RR`, `RRRR-MM-DD`.
 */
export function searchDate(word: string, today: string): string | null {
  const w = normalizeText(word).replace(/[.,]$/, '');
  if (w in RELATIVE) return addDays(today, RELATIVE[w]!);
  let m = w.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return validDate(+m[1]!, +m[2]!, +m[3]!);
  m = w.match(/^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})$/);
  if (m) return validDate(m[3]!.length === 2 ? 2000 + +m[3]! : +m[3]!, +m[2]!, +m[1]!);
  m = w.match(/^(\d{1,2})[./](\d{1,2})$/);
  if (m) {
    const year = +today.slice(0, 4);
    const from = addDays(today, -183);
    for (const y of [year - 1, year, year + 1]) {
      const date = validDate(y, +m[2]!, +m[1]!);
      if (date && date >= from) return date;
    }
  }
  return null;
}

const splitWords = (text: string) => text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function parseSearchText(text: string, today: string): Term[] {
  const seen = new Set<string>();
  const terms: Term[] = [];
  for (const raw of text.trim().split(/\s+/)) {
    const words = splitWords(normalizeText(raw));
    const date = searchDate(raw, today);
    // Słowo z samych znaków (np. „-”) nic nie wnosi.
    if (!words.length && !date) continue;
    const key = `${words.join(' ')}|${date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push({ words, date });
  }
  return terms;
}

// ── Tekst i zakresy ──────────────────────────────────────────────────────────────────────────

/**
 * Normalizacja znak po znaku (ta sama długość co tekst — zakresy trafień pasują do oryginału).
 * Znak, który po normalizacji ma inną długość, zostaje jaki był (bez dopasowania z ogonkami).
 */
function normalizeChars(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const n = normalizeText(ch);
    out += n.length === 1 ? n : ch.length === 1 && ch.toLowerCase().length === 1 ? ch.toLowerCase() : ch;
  }
  return out;
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);

/** Wynik dopasowania słowa w tekście: 1 całe słowo, 0,8 początek słowa, 0,3 środek (od 3 znaków), 0 brak. */
function occurrences(normalized: string, word: string): { at: number; score: number }[] {
  const out: { at: number; score: number }[] = [];
  if (!word) return out;
  let at = normalized.indexOf(word);
  while (at !== -1) {
    const start = !isWordChar(normalized[at - 1]);
    const end = !isWordChar(normalized[at + word.length]);
    const score = start ? (end ? 1 : 0.8) : word.length >= 3 ? 0.3 : 0;
    if (score) out.push({ at, score });
    at = normalized.indexOf(word, at + 1);
  }
  return out;
}

interface FieldText {
  text: string;
  normalized: string;
}

const fieldText = (text: string): FieldText => ({ text, normalized: normalizeChars(text) });

/** Najlepszy wynik słowa w polu. */
function bestScore(field: FieldText, word: string): number {
  let best = 0;
  for (const o of occurrences(field.normalized, word)) best = Math.max(best, o.score);
  return best;
}

/** Zakresy wszystkich trafień słów w polu, scalone. */
function rangesIn(field: FieldText, words: readonly string[]): TextRange[] {
  const ranges: [number, number][] = [];
  for (const w of words) for (const o of occurrences(field.normalized, w)) ranges.push([o.at, o.at + w.length]);
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}

function blockText(block: MdBlock): string {
  switch (block.kind) {
    case 'heading':
    case 'paragraph':
    case 'quote':
      return spansText(block.spans);
    case 'list':
      return block.items.map((i) => spansText(i.spans)).join(' · ');
    case 'code':
      return block.text;
    case 'table':
      return [block.header, ...block.rows].map((row) => row.map(spansText).join(' | ')).join(' · ');
    case 'rule':
      return '';
  }
}

/** Opis w Markdownie jako jeden wiersz zwykłego tekstu (bez znaczników, linki jako tekst). */
export const markdownPlainText = (md: string | null | undefined): string =>
  parseMarkdown(md)
    .map(blockText)
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();

/** Fragment tekstu wokół pierwszego trafienia (≤ `size` znaków) z przesuniętymi zakresami. */
export function searchSnippet(text: string, ranges: readonly TextRange[], size = 160): { text: string; ranges: TextRange[] } {
  if (text.length <= size || !ranges.length) {
    const cut = text.length <= size ? text : `${text.slice(0, size).trimEnd()}…`;
    return { text: cut, ranges: ranges.filter(([, to]) => to <= size) };
  }
  const first = ranges[0]!;
  let start = Math.max(0, first[0] - Math.floor(size / 3));
  // Od początku słowa.
  while (start > 0 && isWordChar(text[start - 1])) start--;
  const end = Math.min(text.length, start + size);
  const prefix = start > 0 ? '…' : '';
  const body = text.slice(start, end);
  const suffix = end < text.length ? '…' : '';
  const shifted = ranges
    .filter(([from, to]) => from >= start && to <= end)
    .map(([from, to]) => [from - start + prefix.length, to - start + prefix.length] as const);
  return { text: prefix + body + suffix, ranges: shifted };
}

// ── Szukanie ─────────────────────────────────────────────────────────────────────────────────

const WEIGHT = { title: 10, people: 6, tags: 6, date: 6, list: 4, description: 2 } as const;

interface Prepared {
  source: TaskSearchSource;
  title: FieldText;
  description: FieldText | null;
  list: FieldText | null;
  tags: FieldText[];
  people: (FieldText & { role: 'assignee' | 'participant' })[];
}

/** Dopasowanie dat zadania do dnia: termin / początek (pełny wynik) albo dzień w trakcie zadania. */
function dateHit(task: ViewTask, date: string): 'due' | 'start' | 'span' | null {
  if (task.dueDate === date) return 'due';
  if (task.startDate === date) return 'start';
  if (task.startDate && task.dueDate && task.startDate < date && date < task.dueDate) return 'span';
  return null;
}

/** Wynik słowa (wszystkie jego części w jednym polu) — największy po polach. */
function termScore(p: Prepared, term: Term): number {
  let best = 0;
  if (term.date) {
    const hit = dateHit(p.source.task, term.date);
    if (hit) best = hit === 'span' ? WEIGHT.date / 2 : WEIGHT.date;
  }
  if (!term.words.length) return best;
  const fields: [FieldText, number][] = [
    [p.title, WEIGHT.title],
    ...p.people.map((f) => [f, WEIGHT.people] as [FieldText, number]),
    ...p.tags.map((f) => [f, WEIGHT.tags] as [FieldText, number]),
    ...(p.list ? [[p.list, WEIGHT.list] as [FieldText, number]] : []),
    ...(p.description ? [[p.description, WEIGHT.description] as [FieldText, number]] : []),
  ];
  for (const [field, weight] of fields) {
    let sum = 0;
    for (const w of term.words) {
      const s = bestScore(field, w);
      if (!s) {
        sum = 0;
        break;
      }
      sum += s;
    }
    if (sum) best = Math.max(best, (sum / term.words.length) * weight);
  }
  return best;
}

const byDue = (a: ViewTask, b: ViewTask) => (a.dueDate === b.dueDate ? 0 : a.dueDate === null ? 1 : b.dueDate === null ? -1 : a.dueDate < b.dueDate ? -1 : 1);
const isClosed = (t: ViewTask) => t.status === 'done' || t.status === 'cancelled';

export interface TaskSearchOptions {
  /** Warunki zaawansowane; brak `statuses` = wszystkie statusy. */
  filter?: FilterQuery;
}

/**
 * Szukanie zadań (bez nawyków) w bieżącej przestrzeni `ctx` (brak = wszystkie). Bez słów — wszystkie
 * zadania spełniające filtr (według terminu). Kolejność: wynik, aktywne przed zamkniętymi, termin, nazwa.
 */
export function searchTasks(sources: readonly TaskSearchSource[], text: string, ctx: ViewContext, { filter = {} }: TaskSearchOptions = {}): TaskSearchHit[] {
  const terms = parseSearchText(text, ctx.today);
  const matches = matchesFilter(filter, ctx.today);
  const hits: TaskSearchHit[] = [];
  for (const source of sources) {
    const { task } = source;
    if (task.kind !== 'task' || (ctx.workspaceId && task.workspaceId !== ctx.workspaceId) || !matches(task)) continue;
    if (!terms.length) {
      hits.push({ task, score: 0, title: [], snippet: null, people: [], tags: [], list: [], dates: [] });
      continue;
    }
    const description = source.description ? markdownPlainText(source.description) : '';
    const p: Prepared = {
      source,
      title: fieldText(task.title),
      description: description ? fieldText(description) : null,
      list: source.listName ? fieldText(source.listName) : null,
      tags: (source.tagNames ?? []).filter(Boolean).map(fieldText),
      people: (source.people ?? []).map((person) => ({ ...fieldText(person.name), role: person.role })),
    };
    let score = 0;
    for (const term of terms) {
      const s = termScore(p, term);
      if (!s) {
        score = 0;
        break;
      }
      score += s;
    }
    if (!score) continue;
    const words = terms.flatMap((t) => t.words);
    const titleRanges = rangesIn(p.title, words);
    // Cała fraza na początku tytułu — wyżej.
    if (p.title.normalized.startsWith(words.join(' '))) score += 4;
    const descRanges = p.description ? rangesIn(p.description, words) : [];
    const dates = [...new Set(terms.flatMap((t) => (t.date ? [dateHit(task, t.date)] : [])).filter((d): d is 'due' | 'start' | 'span' => !!d))];
    hits.push({
      task,
      score,
      title: titleRanges,
      snippet: p.description && descRanges.length ? searchSnippet(p.description.text, descRanges) : null,
      people: p.people.map((f) => ({ name: f.text, role: f.role, ranges: rangesIn(f, words) })).filter((f) => f.ranges.length),
      tags: p.tags.map((f) => ({ name: f.text, ranges: rangesIn(f, words) })).filter((f) => f.ranges.length),
      list: p.list ? rangesIn(p.list, words) : [],
      dates,
    });
  }
  return hits.sort(
    (a, b) =>
      b.score - a.score ||
      Number(isClosed(a.task)) - Number(isClosed(b.task)) ||
      byDue(a.task, b.task) ||
      a.task.priority - b.task.priority ||
      compareText(a.task.title, b.task.title) ||
      (a.task.id < b.task.id ? -1 : 1),
  );
}

/** Podpowiedź pod polem szukania. */
export const TASK_SEARCH_HINT = 'Szuka w nazwie, opisie, osobach, tagach, liście i datach (np. 15.12, jutro). Domyślnie tylko aktywne zadania — zmień w „+ Filtr”.';
