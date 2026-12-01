/**
 * Jedyne mapowanie tabel synchronizowanych (migracja `*_poc1_sync.sql`) na lokalną bazę.
 * Nowa kolumna w migracji → tutaj też; typy z `packages/db` pilnują zgodności przy `tsc`
 * (każda kolumna bazy musi być albo systemowa, albo w `columns`).
 */
import type { Tables } from '@taskplanner/db';

/** Kolejność = `synced_tables()` w bazie (rodzice przed dziećmi). */
export const SYNCED_TABLES = [
  'workspaces', 'lists', 'tasks', 'tags', 'task_tags', 'task_completions', 'profiles', 'devices',
  'reminders', 'task_dependencies', 'time_entries', 'attachments', 'saved_filters', 'review_sessions',
  'collaborators', 'task_participants', 'task_comments', 'plugin_rules', 'plugin_requests', 'project_templates',
  'notifications', 'doc_folders', 'documents', 'document_versions', 'task_documents',
] as const;
export type SyncedTable = (typeof SYNCED_TABLES)[number];

export const SYSTEM_COLUMNS = ['id', 'scope_id', 'created_at', 'updated_at', 'created_by', 'deleted_at', 'row_version', 'field_clock'] as const;
type SystemColumn = (typeof SYSTEM_COLUMNS)[number];

/**
 * `self` — zakres = id wiersza (przestrzeń, profil), `writable` — `scope_id` ustawia klient (lista →
 * przestrzeń), `personal` — zakres osobisty (klient może podać, domyślnie zalogowany użytkownik),
 * `derived` — zakres wylicza się z rodzica (zadanie z listy, wiersze zadania z zadania, zależność
 * z poprzednika, wpis czasu z zadania albo zakres osobisty).
 */
export type ScopeRule = 'self' | 'writable' | 'personal' | 'derived';

export interface TableSpec<T extends SyncedTable = SyncedTable> {
  /** Kolumny danych (bez systemowych), które klient może zapisać; `scope_id` tylko przy `writable` i `personal`. */
  columns: readonly (keyof Tables<T> & string)[];
  /** Kolumny `jsonb` — lokalnie tekst JSON. */
  json: readonly (keyof Tables<T> & string)[];
  scope: ScopeRule;
  /** Gdy klient może zapisać tylko część kolumn (resztę pisze serwer) — te kolumny (= `writable_columns` bez `deleted_at`). */
  client?: readonly (keyof Tables<T> & string)[];
}

type Exhaustive<T extends SyncedTable, C extends readonly string[]> =
  Exclude<keyof Tables<T> & string, SystemColumn | C[number]> extends never ? C : { brakujące_kolumny: Exclude<keyof Tables<T> & string, SystemColumn | C[number]> };

const columns = <T extends SyncedTable>() => <const C extends readonly (keyof Tables<T> & string)[]>(cols: C & Exhaustive<T, C>) => cols;

export const TABLES: { [T in SyncedTable]: TableSpec<T> } = {
  workspaces: {
    columns: columns<'workspaces'>()(['name', 'color', 'icon', 'sort_key', 'archived_at', 'board_columns']),
    json: ['board_columns'],
    scope: 'self',
  },
  lists: {
    columns: columns<'lists'>()(['scope_id', 'kind', 'name', 'color', 'icon', 'description_md', 'start_date', 'end_date', 'project_status', 'sort_key', 'view_prefs', 'archived_at', 'board_columns', 'guest_access', 'canvas_groups']),
    json: ['view_prefs', 'board_columns', 'canvas_groups'],
    scope: 'writable',
  },
  tasks: {
    columns: columns<'tasks'>()([
      'list_id', 'parent_id', 'kind', 'title', 'description_md', 'status', 'priority', 'start_date', 'due_date', 'due_time',
      'duration_min', 'time_zone', 'recurrence', 'habit', 'completed_at', 'sort_key', 'board_sort_key', 'source', 'postpone_count',
      'assignee_id', 'board_column_id', 'canvas_pos', 'derived_from',
    ]),
    json: ['recurrence', 'habit', 'source', 'canvas_pos', 'derived_from'],
    scope: 'derived',
  },
  tags: {
    columns: columns<'tags'>()(['scope_id', 'name', 'color', 'sort_key', 'workspace_ids']),
    json: ['workspace_ids'],
    scope: 'personal',
  },
  task_tags: {
    columns: columns<'task_tags'>()(['task_id', 'tag_id', 'sort_key']),
    json: [],
    scope: 'derived',
  },
  task_completions: {
    columns: columns<'task_completions'>()(['task_id', 'occurrence_date', 'kind', 'value', 'completed_at']),
    json: [],
    scope: 'derived',
  },
  profiles: {
    columns: columns<'profiles'>()(['display_name', 'settings', 'focus', 'calendar_sync']),
    json: ['settings', 'focus', 'calendar_sync'],
    scope: 'self',
  },
  devices: {
    columns: columns<'devices'>()(['scope_id', 'name', 'platform', 'reminder_channel', 'push_subscription', 'last_sync_at']),
    json: ['push_subscription'],
    scope: 'personal',
  },
  reminders: {
    columns: columns<'reminders'>()(['task_id', 'kind', 'offset_min', 'at_date', 'at_time']),
    json: [],
    scope: 'derived',
  },
  task_dependencies: {
    columns: columns<'task_dependencies'>()(['predecessor_id', 'successor_id', 'kind', 'lag_days']),
    json: [],
    scope: 'derived',
  },
  time_entries: {
    columns: columns<'time_entries'>()(['task_id', 'kind', 'started_at', 'ended_at', 'pomodoro_index']),
    json: [],
    scope: 'derived',
  },
  attachments: {
    columns: columns<'attachments'>()(['task_id', 'kind', 'storage_path', 'name', 'mime', 'size_bytes', 'url', 'preview']),
    json: ['preview'],
    scope: 'derived',
  },
  saved_filters: {
    columns: columns<'saved_filters'>()(['scope_id', 'name', 'icon', 'query', 'sort_key']),
    json: ['query'],
    scope: 'personal',
  },
  review_sessions: {
    columns: columns<'review_sessions'>()(['scope_id', 'kind', 'started_at', 'finished_at', 'stats']),
    json: ['stats'],
    scope: 'personal',
  },
  collaborators: {
    columns: columns<'collaborators'>()(['scope_id', 'name', 'email', 'acronym', 'color', 'archived_at', 'workspace_ids']),
    json: ['workspace_ids'],
    scope: 'personal',
  },
  task_participants: {
    columns: columns<'task_participants'>()(['task_id', 'collaborator_id']),
    json: [],
    scope: 'derived',
  },
  task_comments: {
    columns: columns<'task_comments'>()(['task_id', 'body', 'posted_at', 'edited_at']),
    json: [],
    scope: 'derived',
  },
  /** Reguły pluginów (M21): „Gdy … → akcja przez połączenie”. */
  plugin_rules: {
    columns: columns<'plugin_rules'>()(['scope_id', 'name', 'connection_id', 'enabled', 'trigger', 'action', 'options', 'sort_key']),
    json: ['trigger', 'action', 'options'],
    scope: 'personal',
  },
  /** „Wyślij do…” — prośby o wysyłkę (tylko dopisywane, wysyła serwer po synchronizacji). */
  plugin_requests: {
    columns: columns<'plugin_requests'>()(['scope_id', 'rule_id', 'task_id', 'requested_at']),
    json: [],
    scope: 'personal',
  },
  /** Szablony projektów (v1.x): migawka projektu w jednym polu `content` (`core/templates.ts`). */
  project_templates: {
    columns: columns<'project_templates'>()(['scope_id', 'name', 'content', 'sort_key']),
    json: ['content'],
    scope: 'personal',
  },
  /** Centrum powiadomień (v1.x): wiersze tworzy serwer, klient zaznacza tylko „przeczytane” i usuwa z listy. */
  notifications: {
    columns: columns<'notifications'>()(['user_id', 'kind', 'task_id', 'workspace_id', 'actor_id', 'data', 'group_key', 'at', 'read_at']),
    json: ['data'],
    scope: 'personal',
    client: ['read_at'],
  },
  /**
   * Dokumenty projektu (M23): foldery przestrzeni (folder główny projektu = `root_list_id`), dokumenty i tylko
   * dopisywane wersje. `list_id` wylicza serwer z przodków (dostęp gości jak dla list) — klient go nie wysyła.
   */
  doc_folders: {
    columns: columns<'doc_folders'>()(['scope_id', 'parent_id', 'root_list_id', 'list_id', 'name', 'sort_key']),
    json: [],
    scope: 'writable',
    client: ['scope_id', 'parent_id', 'root_list_id', 'name', 'sort_key'],
  },
  documents: {
    columns: columns<'documents'>()([
      'folder_id', 'list_id', 'kind', 'title', 'number', 'status', 'owner_id', 'due_date', 'valid_until', 'description_md',
      'relations', 'email', 'excerpt', 'current_version_id', 'sort_key',
    ]),
    json: ['relations', 'email'],
    scope: 'derived',
    client: [
      'folder_id', 'kind', 'title', 'number', 'status', 'owner_id', 'due_date', 'valid_until', 'description_md', 'relations',
      'email', 'excerpt', 'current_version_id', 'sort_key',
    ],
  },
  document_versions: {
    columns: columns<'document_versions'>()([
      'document_id', 'list_id', 'storage_path', 'url', 'preview', 'name', 'mime', 'size_bytes', 'sha256', 'note', 'uploaded_at',
    ]),
    json: ['preview'],
    scope: 'derived',
    client: ['document_id', 'storage_path', 'url', 'preview', 'name', 'mime', 'size_bytes', 'sha256', 'note', 'uploaded_at'],
  },
  /** Powiązanie zadania z dokumentem (M23, D2): wymaga / tworzy / dotyczy; `waived_at` = „Ukończ mimo to”. */
  task_documents: {
    columns: columns<'task_documents'>()(['task_id', 'document_id', 'role', 'required_status', 'waived_at']),
    json: [],
    scope: 'derived',
  },
};

// ── Tylko do odczytu (integracje, `pulled_readonly_tables()`) ─────────────────────────────────

/**
 * Tabele, które przychodzą w `pull_changes`, ale klient ich nie pisze (zapis: Edge Functions).
 * Lokalnie bez `field_clock` i outboxu; usunięcie (nagrobek / `deleted_at`) kasuje wiersz.
 */
export const READONLY_TABLES = ['calendar_accounts', 'calendars', 'calendar_events', 'scope_collaborators', 'scope_tags', 'plugin_connections', 'ai_accounts', 'api_tokens'] as const;
export type ReadonlyTable = (typeof READONLY_TABLES)[number];

const readonlyColumns = <T extends ReadonlyTable>() => <const C extends readonly (keyof Tables<T> & string)[]>(cols: C) => cols;

/** Lokalne kolumny (poza `id`, `scope_id`) — tylko te, które `pull_changes` wysyła klientom. */
export const READONLY: { [T in ReadonlyTable]: { columns: readonly string[]; bool: readonly string[] } } = {
  calendar_accounts: {
    columns: readonlyColumns<'calendar_accounts'>()(['provider', 'label', 'status', 'last_synced_at', 'last_error', 'created_at', 'updated_at', 'row_version']),
    bool: [],
  },
  calendars: {
    columns: readonlyColumns<'calendars'>()(['account_id', 'name', 'color', 'visible', 'is_task_target', 'last_synced_at', 'created_at', 'updated_at', 'row_version']),
    bool: ['visible', 'is_task_target'],
  },
  calendar_events: {
    columns: readonlyColumns<'calendar_events'>()([
      'calendar_id', 'external_id', 'title', 'all_day', 'start_at', 'end_at', 'start_date', 'end_date', 'location', 'task_id', 'created_at', 'updated_at', 'row_version',
    ]),
    bool: ['all_day'],
  },
  /** Kopie współpracowników użytych w przestrzeni (v1.x) — osoba widoczna dla wszystkich członków. */
  scope_collaborators: {
    columns: readonlyColumns<'scope_collaborators'>()(['collaborator_id', 'name', 'acronym', 'color', 'user_id', 'archived_at', 'created_at', 'updated_at', 'row_version']),
    bool: [],
  },
  /** Kopie tagów użytych / przypisanych w przestrzeni (v1.x) — tag widoczny dla wszystkich członków. */
  scope_tags: {
    columns: readonlyColumns<'scope_tags'>()(['tag_id', 'name', 'color', 'created_at', 'updated_at', 'row_version']),
    bool: [],
  },
  /** Połączenia pluginów (M21) bez sekretów — pisze Edge Function `plugins`. */
  plugin_connections: {
    columns: readonlyColumns<'plugin_connections'>()(['plugin', 'label', 'config', 'status', 'last_error', 'last_used_at', 'created_at', 'updated_at', 'row_version']),
    bool: [],
  },
  /** Konto AI użytkownika (v1.x) bez klucza — pisze Edge Function `ai`, klucz tylko w Vault. */
  ai_accounts: {
    columns: readonlyColumns<'ai_accounts'>()([
      'provider', 'model', 'models', 'key_hint', 'status', 'last_error', 'verified_at', 'billing_confirmed_at', 'created_at', 'updated_at', 'row_version',
    ]),
    bool: [],
  },
  /** Tokeny przychodzącego API (v1.x) bez skrótu — pisze Edge Function `inbound-api`; odwołany = usunięty. */
  api_tokens: {
    columns: readonlyColumns<'api_tokens'>()(['label', 'token_hint', 'list_id', 'last_used_at', 'created_at', 'updated_at', 'row_version']),
    bool: [],
  },
};

export const readonlyColumnsOf = (table: ReadonlyTable): readonly string[] => ['id', 'scope_id', ...READONLY[table].columns];

/** Pola, które klient wysyła w `push_changes` (= `writable_columns` w bazie). */
export const writableFields = (table: SyncedTable): readonly string[] => [...((TABLES[table] as TableSpec).client ?? TABLES[table].columns), 'deleted_at'];

/** Wszystkie kolumny lokalnej tabeli. */
export const localColumns = (table: SyncedTable): readonly string[] => [
  ...SYSTEM_COLUMNS,
  ...TABLES[table].columns.filter((c) => c !== 'scope_id'),
];

export const isSyncedTable = (value: string): value is SyncedTable => (SYNCED_TABLES as readonly string[]).includes(value);

/** Schemat lokalnej bazy: tabele synchronizowane + outbox + metadane + role w zakresach. */
export function localSchema(): string[] {
  const statements: string[] = [];
  for (const table of SYNCED_TABLES) {
    const cols = localColumns(table)
      .map((c) => (c === 'id' ? 'id text primary key' : c === 'field_clock' ? "field_clock text not null default '{}'" : c))
      .join(', ');
    statements.push(`create table if not exists ${table} (${cols})`);
    statements.push(`create index if not exists ${table}_scope on ${table} (scope_id)`);
  }
  statements.push('create index if not exists tasks_list on tasks (list_id, parent_id)');
  // Etap 13 (10 000 zadań): tagi zadania w zapytaniu widoków (`app-data.ts`) i podzadania bez listy
  // — bez indeksu każde zadanie przeglądało całe `task_tags` (start weba ~13 s).
  statements.push('create index if not exists tasks_parent on tasks (parent_id)');
  for (const table of ['reminders', 'attachments', 'time_entries', 'task_tags', 'task_completions', 'task_participants', 'task_comments', 'task_documents'] as const) {
    statements.push(`create index if not exists ${table}_task on ${table} (task_id)`);
  }
  statements.push('create index if not exists doc_folders_parent on doc_folders (parent_id)');
  statements.push('create index if not exists documents_folder on documents (folder_id)');
  statements.push('create index if not exists document_versions_document on document_versions (document_id)');
  statements.push('create index if not exists task_documents_document on task_documents (document_id)');
  statements.push('create index if not exists task_dependencies_predecessor on task_dependencies (predecessor_id)');
  statements.push('create index if not exists task_dependencies_successor on task_dependencies (successor_id)');
  for (const table of READONLY_TABLES) {
    statements.push(`create table if not exists ${table} (${readonlyColumnsOf(table).map((c) => (c === 'id' ? 'id text primary key' : c)).join(', ')})`);
  }
  statements.push('create index if not exists calendars_account on calendars (account_id)');
  statements.push('create index if not exists calendar_events_calendar on calendar_events (calendar_id)');
  statements.push('create index if not exists calendar_events_start on calendar_events (start_at)');
  statements.push('create index if not exists scope_collaborators_collaborator on scope_collaborators (collaborator_id)');
  statements.push('create index if not exists scope_tags_tag on scope_tags (tag_id)');
  statements.push(
    "create table if not exists _outbox (seq integer primary key autoincrement, op_id text not null unique, tbl text not null, row_id text not null, data text not null, hlc text not null, status text not null default 'pending', error text)",
  );
  statements.push('create index if not exists _outbox_status on _outbox (status, seq)');
  statements.push('create table if not exists _meta (key text primary key, value text not null)');
  // Zakresy użytkownika z rolą i ukrytymi listami (JSON) z ostatniego `pull_changes` (współdzielenie przestrzeni, v1.x).
  statements.push("create table if not exists _scopes (id text primary key, kind text not null, role text not null, hidden text not null default '[]', members integer not null default 1)");
  return statements;
}
