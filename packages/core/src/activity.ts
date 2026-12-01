/**
 * Historia zmian zadania (M3): wiersze `activity_log` → czytelne wpisy. Serwer zapisuje zmienione pola zadania,
 * dodane / usunięte tagi (`tag_added`, `tag_removed`), wysyłki integracji (`delivery`), powiązania z dokumentami
 * (`doc_linked`, `doc_unlinked`, „Ukończ mimo to” = `doc_waived`, `doc_unwaived`); `source` = zmiana
 * z integracji (reguła po udanej wysyłce, Kalendarz Google). Nazwa reguły jest znana tylko jej właścicielowi
 * (`names.rules` = reguły z lokalnej bazy) — inni widzą samą usługę.
 */
import { shortDate } from './format.ts';
import { DOCUMENT_KIND, DOCUMENT_RELATION, DOCUMENT_STATUS, PRIORITY, TASK_DOCUMENT_ROLE, TASK_FIELD, TASK_STATUS } from './labels.ts';
import { pluginDef } from './plugins/catalog.ts';
import type { LocalDate } from './schemas/primitives.ts';

export interface ActivityRow {
  id: number;
  at: string;
  changes: Record<string, unknown>;
  source: unknown;
}

/** Nazwy do podstawienia za id. */
export interface ActivityNames {
  lists: ReadonlyMap<string, string>;
  people: ReadonlyMap<string, string>;
  /** Własne reguły integracji (także usunięte, jeśli są lokalnie). */
  rules: ReadonlyMap<string, string>;
}

export interface ActivityEntry {
  /** Id najnowszego wiersza wpisu. */
  id: number;
  at: string;
  created: boolean;
  /** Skąd zmiana, jeśli nie od użytkownika. */
  by: string | null;
  lines: string[];
}

const object = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Wpis z utworzenia zadania ma wszystkie kolumny. */
const isCreation = (changes: Record<string, unknown>) => 'kind' in changes && 'list_id' in changes && 'title' in changes;

const ruleName = (id: unknown, names: ActivityNames): string | undefined => (typeof id === 'string' ? names.rules.get(id) : undefined);

function sourceText(source: unknown, names: ActivityNames): string | null {
  const { kind, ruleId } = object(source);
  if (kind === 'plugin') {
    const name = ruleName(ruleId, names);
    return name ? `reguła integracji „${name}”` : 'reguła integracji';
  }
  if (kind === 'calendar') return 'Kalendarz Google';
  if (kind === 'api') return 'aplikacja przez token API';
  return kind ? 'integracja' : null;
}

function deliveryText(value: unknown, names: ActivityNames): string {
  const d = object(value);
  const plugin = typeof d.plugin === 'string' ? (pluginDef(d.plugin)?.name ?? d.plugin) : null;
  const to = plugin ? ` do ${plugin}` : '';
  const name = ruleName(d.ruleId, names);
  const result =
    d.status === 'sent' ? `wysłano${to}` : d.status === 'skipped' ? `wysyłka${to} pominięta` : `wysyłka${to} nie powiodła się`;
  return `${d.trigger === 'manual' ? 'Wyślij do…' : 'Integracja'}: ${result}${name ? ` (reguła „${name}”)` : ''}`;
}

function fieldText(field: string, v: unknown, names: ActivityNames): string {
  if (field === 'deleted_at') return v ? 'w koszu' : 'przywrócone';
  if (field === 'assignee_id') return v ? (names.people.get(String(v)) ?? 'usunięty współpracownik') : 'twórca zadania';
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'status') return TASK_STATUS[v as keyof typeof TASK_STATUS] ?? String(v);
  if (field === 'priority') return PRIORITY[v as keyof typeof PRIORITY]?.label ?? String(v);
  if (field === 'list_id') return names.lists.get(String(v)) ?? 'inna lista';
  if (field === 'due_date' || field === 'start_date') return shortDate(String(v) as LocalDate);
  if (field === 'due_time') return String(v).slice(0, 5);
  if (field === 'completed_at') return new Date(String(v)).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' });
  if (field === 'recurrence' && typeof v === 'object') return 'zmieniona reguła';
  if (field === 'description_md') return 'zmieniony';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

const tagName = (v: unknown) => String(object(v).name ?? '');

/** Powiązanie z dokumentem w historii zadania. */
function documentText(field: string, v: unknown): string {
  const d = object(v);
  const title = `„${String(d.title ?? 'dokument')}”`;
  const role = TASK_DOCUMENT_ROLE[d.role as keyof typeof TASK_DOCUMENT_ROLE]?.label.toLowerCase();
  if (field === 'doc_linked') return `Powiązano dokument ${title}${role ? ` (${role})` : ''}`;
  if (field === 'doc_unlinked') return `Usunięto powiązanie z dokumentem ${title}`;
  if (field === 'doc_waived') return `Ukończono mimo braku dokumentu ${title}`;
  return `Cofnięto pominięcie braku dokumentu ${title}`;
}
const DOCUMENT_FIELDS = new Set(['doc_linked', 'doc_unlinked', 'doc_waived', 'doc_unwaived']);

/**
 * Wiersze (od najnowszych) → wpisy w tej samej kolejności. Sąsiednie wiersze jednej transakcji (ta sama chwila
 * i źródło, np. nowe zadanie z tagami) to jeden wpis; tagi są w nim zebrane w jedną linię. Kolejność ręczna
 * i puste pola nowego zadania są pomijane.
 */
function groupRows(rows: readonly ActivityRow[]): ActivityRow[][] {
  const groups: ActivityRow[][] = [];
  const key = (r: ActivityRow) => `${r.at}|${JSON.stringify(r.source ?? null)}`;
  for (const row of rows) {
    const last = groups.at(-1);
    if (last && key(last[0]!) === key(row)) last.push(row);
    else groups.push([row]);
  }
  return groups;
}

export function activityEntries(rows: readonly ActivityRow[], names: ActivityNames): ActivityEntry[] {
  return groupRows(rows).flatMap((group) => {
    const lines: string[] = [];
    const added: string[] = [];
    const removed: string[] = [];
    let created = false;
    for (const { changes } of [...group].reverse()) {
      const creation = isCreation(changes);
      created ||= creation;
      for (const [field, v] of Object.entries(changes)) {
        if (field === 'sort_key' || field === 'board_sort_key') continue;
        if (creation && (v === null || field === 'kind' || field === 'postpone_count')) continue;
        if (field === 'tag_added') added.push(tagName(v));
        else if (field === 'tag_removed') removed.push(tagName(v));
        else if (field === 'delivery') lines.push(deliveryText(v, names));
        else if (DOCUMENT_FIELDS.has(field)) lines.push(documentText(field, v));
        else lines.push(`${TASK_FIELD[field] ?? field}: ${fieldText(field, v, names)}`);
      }
    }
    if (added.length) lines.push(`${added.length > 1 ? 'Dodano tagi' : 'Dodano tag'}: ${added.join(', ')}`);
    if (removed.length) lines.push(`${removed.length > 1 ? 'Usunięto tagi' : 'Usunięto tag'}: ${removed.join(', ')}`);
    if (!lines.length) return [];
    return [{ id: group[0]!.id, at: group[0]!.at, created, by: sourceText(group[0]!.source, names), lines }];
  });
}

// ── Historia dokumentu (D3) ──────────────────────────────────────────────────────────────────

export interface DocumentActivityNames {
  people: ReadonlyMap<string, string>;
  /** Foldery: id → nazwa (folder projektu = nazwa projektu). */
  folders: ReadonlyMap<string, string>;
  /** Dokumenty: id → tytuł (do relacji). */
  documents: ReadonlyMap<string, string>;
}

const DOCUMENT_FIELD: Record<string, string> = {
  kind: 'Rodzaj',
  title: 'Nazwa',
  number: 'Numer',
  status: 'Status',
  folder_id: 'Folder',
  owner_id: 'Odpowiedzialny',
  due_date: 'Potrzebny do',
  valid_until: 'Ważny do',
  description_md: 'Opis',
  current_version_id: 'Bieżąca wersja',
};

function documentFieldText(field: string, v: unknown, names: DocumentActivityNames): string {
  if (field === 'deleted_at') return v ? 'w koszu' : 'przywrócony';
  if (v === null || v === undefined || v === '') return '—';
  if (field === 'status') return DOCUMENT_STATUS[v as keyof typeof DOCUMENT_STATUS] ?? String(v);
  if (field === 'kind') return DOCUMENT_KIND[v as keyof typeof DOCUMENT_KIND] ?? String(v);
  if (field === 'folder_id') return names.folders.get(String(v)) ?? 'inny folder';
  if (field === 'owner_id') return names.people.get(String(v)) ?? 'usunięty współpracownik';
  if (field === 'due_date' || field === 'valid_until') return shortDate(String(v) as LocalDate);
  if (field === 'description_md') return 'zmieniony';
  if (field === 'current_version_id') return 'zmieniona';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

const relationKey = (r: unknown) => `${String(object(r).kind)}:${String(object(r).id)}`;

/** Zmiana listy relacji jako dodane / usunięte (w jednym wierszu jest stan po zmianie, poprzedni — w starszym wierszu). */
function relationLines(after: unknown, before: unknown, names: DocumentActivityNames): string[] {
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  const prev = new Set(list(before).map(relationKey));
  const next = new Set(list(after).map(relationKey));
  const text = (r: unknown) => {
    const { kind, id } = object(r);
    const label = DOCUMENT_RELATION[kind as keyof typeof DOCUMENT_RELATION]?.out ?? String(kind);
    return `${label} „${names.documents.get(String(id)) ?? 'dokument'}”`;
  };
  return [
    ...list(after).filter((r) => !prev.has(relationKey(r))).map((r) => `Relacja dodana: ${text(r)}`),
    ...list(before).filter((r) => !next.has(relationKey(r))).map((r) => `Relacja usunięta: ${text(r)}`),
  ];
}

const VERSION_TEXT: Record<string, string> = { version_added: 'Nowa wersja', version_removed: 'Wersja usunięta', version_restored: 'Wersja przywrócona' };

/**
 * Historia dokumentu: wiersze `activity_log` dokumentu (zmienione pola `documents` i wersje) od najnowszych →
 * wpisy. Relacje są zapisane jako cały stan pola, więc różnicę liczy się względem starszego wiersza.
 */
export function documentActivityEntries(rows: readonly ActivityRow[], names: DocumentActivityNames): ActivityEntry[] {
  const sourceNames: ActivityNames = { lists: new Map(), people: names.people, rules: new Map() };
  // Poprzedni stan relacji dla każdego wiersza (wiersze od najnowszych → szukamy starszego z `relations`).
  const before = new Map<number, unknown>();
  let older: unknown = [];
  for (const row of [...rows].reverse()) {
    if ('relations' in row.changes) {
      before.set(row.id, older);
      older = row.changes.relations;
    }
  }
  return groupRows(rows).flatMap((group) => {
    const lines: string[] = [];
    let created = false;
    for (const row of [...group].reverse()) {
      const { changes } = row;
      const creation = 'kind' in changes && 'title' in changes && 'folder_id' in changes;
      created ||= creation;
      for (const [field, v] of Object.entries(changes)) {
        if (field === 'sort_key' || (creation && (field === 'kind' || field === 'current_version_id'))) continue;
        if (field in VERSION_TEXT) lines.push(`${VERSION_TEXT[field]}: ${String(object(v).name ?? 'plik')}`);
        else if (field === 'relations') lines.push(...relationLines(v, before.get(row.id), names));
        else lines.push(`${DOCUMENT_FIELD[field] ?? (field === 'deleted_at' ? 'Dokument' : field)}: ${documentFieldText(field, v, names)}`);
      }
    }
    if (!lines.length) return [];
    return [{ id: group[0]!.id, at: group[0]!.at, created, by: sourceText(group[0]!.source, sourceNames), lines }];
  });
}
