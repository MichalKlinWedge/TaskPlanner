/**
 * Etykiety wartości ze schematów (SPECYFIKACJA §7.9). Aplikacje nie definiują własnych.
 */
import type { AiAccountStatus, AiProvider } from './ai.ts';
import type { ReminderMode } from './alarms.ts';
import type { BackupTable } from './backup.ts';
import type { UnplacedReason } from './day-planner.ts';
import type { FocusPhase } from './focus.ts';
import type { PluginEvent } from './plugins/events.ts';
import type { DocumentKind, DocumentRelationKind, DocumentStatus,IsoWeekday, ListKind, Priority, ProjectStatus, ReminderKind, RequiredDocumentStatus, TaskDocumentRole, TaskStatus } from './schemas/primitives.ts';

export const PRIORITY: Record<Priority, { label: string; short: string; color: string }> = {
  1: { label: 'Krytyczny', short: '!1', color: '#dc2626' },
  2: { label: 'Wysoki', short: '!2', color: '#ea580c' },
  3: { label: 'Średni', short: '!3', color: '#2563eb' },
  4: { label: 'Niski', short: '!4', color: '#71717a' },
};

export const TASK_STATUS: Record<TaskStatus, string> = {
  todo: 'Do zrobienia',
  in_progress: 'W trakcie',
  waiting: 'Oczekuje',
  done: 'Gotowe',
  cancelled: 'Anulowane',
};

/** Znaczenie statusów — podpowiedź (np. dymek nad kolumną tablicy). */
export const TASK_STATUS_HINT: Record<TaskStatus, string> = {
  todo: 'Otwarte, jeszcze nie zaczęte — domyślny status nowego zadania.',
  in_progress: 'Zaczęte, właśnie nad nim pracujesz. Działa jak „Do zrobienia”, tylko informuje.',
  waiting: 'Zablokowane przez kogoś lub coś z zewnątrz (odpowiedź, dostawa, decyzja). Nadal otwarte; przegląd tygodnia pokazuje czekające dłużej niż 7 dni.',
  done: 'Ukończone (to samo co odhaczenie; w serii przesuwa termin na następne wystąpienie). Na tablicy — z ostatnich 7 dni.',
  cancelled: 'Zamknięte bez wykonania — znika z widoków i nie liczy się do ukończonych.',
};

/** Dokumenty projektu (M23): status — od zaślepki „Wymagany” do „Gotowy”. */
export const DOCUMENT_STATUS: Record<DocumentStatus, string> = {
  required: 'Wymagany',
  draft: 'W przygotowaniu',
  review: 'Do akceptacji',
  ready: 'Gotowy',
  obsolete: 'Nieaktualny',
};

export const DOCUMENT_STATUS_HINT: Record<DocumentStatus, string> = {
  required: 'Dokument jest potrzebny, ale jeszcze go nie ma (zaślepka bez pliku).',
  draft: 'Dokument powstaje albo czeka na kolejną wersję.',
  review: 'Wersja czeka na sprawdzenie albo akceptację.',
  ready: 'Podpisany, otrzymany albo zatwierdzony. Nowa wersja wymaga ponownego otwarcia.',
  obsolete: 'Zastąpiony albo nieobowiązujący — zostaje w historii.',
};

export const TASK_DOCUMENT_ROLE: Record<TaskDocumentRole, { label: string; hint: string }> = {
  requires: { label: 'Wymaga', hint: 'Zadanie da się ukończyć bez pytania dopiero, gdy dokument ma wymagany status.' },
  produces: { label: 'Tworzy', hint: 'Wynikiem zadania jest ten dokument.' },
  reference: { label: 'Dotyczy', hint: 'Dokument jest związany z zadaniem, bez wpływu na ukończenie.' },
};

export const REQUIRED_DOCUMENT_STATUS: Record<RequiredDocumentStatus, string> = {
  draft: 'jest (dowolny status)',
  review: 'do akceptacji lub gotowy',
  ready: 'gotowy',
};

/** Relacje dokumentów: `out` = ten dokument → wskazany, `in` = jak widać ją u wskazanego. */
export const DOCUMENT_RELATION: Record<DocumentRelationKind, { out: string; in: string; hint: string }> = {
  reply_to: { out: 'Odpowiedź na', in: 'Odpowiedzi', hint: 'Mail odpowiada na inny mail (z nagłówków wiadomości).' },
  supersedes: { out: 'Zastępuje', in: 'Zastąpiony przez', hint: 'Nowszy dokument zastępuje starszy — starszy dostaje status „Nieaktualny”.' },
  derived_from: { out: 'Wynika z', in: 'Na jego podstawie', hint: 'Dokument powstał na podstawie innego (np. protokół z maila).' },
  attachment_of: { out: 'Załącznik do', in: 'Załączniki', hint: 'Plik był załącznikiem maila.' },
};

export const DOCUMENT_KIND: Record<DocumentKind, string> = {
  file: 'Plik',
  link: 'Link',
  email: 'E-mail',
  note: 'Notatka',
};

/** Rodzaj daty w kolumnie „Data” listy dokumentów (`documentListDate`). */
export const DOCUMENT_DATE_KIND: Record<'received' | 'sent' | 'added', string> = {
  received: 'Odebrano',
  sent: 'Wysłano',
  added: 'Dodano',
};

export const LIST_KIND: Record<ListKind, string> = {
  inbox: 'Inbox',
  project: 'Projekt',
  list: 'Lista',
};

export const PROJECT_STATUS: Record<ProjectStatus, string> = {
  active: 'Aktywny',
  on_hold: 'Wstrzymany',
  done: 'Zakończony',
};

/** Motyw (`profiles.settings.theme`). */
export const THEME: Record<'system' | 'light' | 'dark', string> = {
  system: 'Jak w systemie',
  light: 'Jasny',
  dark: 'Ciemny',
};

/** Ukończone w widoku (`CompletedMode`), sortowanie (`SortBy`) i grupowanie (`GroupBy`). */
export const COMPLETED_MODE: Record<'hidden' | 'today' | 'all', string> = {
  hidden: 'Ukryj ukończone',
  today: 'Ukończone dziś',
  all: 'Wszystkie ukończone',
};

/** Które zadania listy pokazują „Karteczki” (`view_prefs.canvasTasks`). */
export const CANVAS_TASKS: Record<'top' | 'all', string> = {
  top: 'Tylko główne',
  all: 'Z podzadaniami',
};

/** Które strzałki rysują „Karteczki” (dwa niezależne przełączniki): linie rodzic → podzadanie oraz „blokuje” i „wynika z”. */
export const CANVAS_ARROWS_SHOWN: Record<'parents' | 'links', { label: string; hint: string }> = {
  parents: { label: 'Hierarchia', hint: 'Linie od zadania do jego podzadań' },
  links: { label: 'Zależności', hint: 'Strzałki „blokuje” i „wynika z”' },
};

/** „Ułóż według …” w widoku „Karteczki” (`canvas-arrange.ts`), w kolejności menu. */
export const CANVAS_ARRANGE_BY: Record<'color' | 'priority' | 'assignee' | 'status' | 'due', string> = {
  color: 'Koloru (tagu)',
  priority: 'Priorytetu',
  assignee: 'Odpowiedzialnego',
  status: 'Statusu',
  due: 'Terminu',
};

/**
 * Dodatkowe kolumny widoku listy, w kolejności wyświetlania. Odpowiedzialnego nie ma — jego znaczek stoi
 * przy tytule (zapisane `assignee` z dawnych ustawień `ViewPrefs` pomija).
 */
export const LIST_COLUMN: Record<'start' | 'due' | 'duration' | 'description' | 'attachments' | 'tags', string> = {
  start: 'Początek',
  due: 'Koniec',
  duration: 'Czas',
  description: 'Opis',
  attachments: 'Załączniki',
  tags: 'Tagi',
};

/** Wybrane kolumny listy w stałej kolejności `LIST_COLUMN`, bez powtórzeń i nieznanych. */
export const orderedColumns = <C extends keyof typeof LIST_COLUMN>(columns: readonly C[] | undefined): C[] =>
  (Object.keys(LIST_COLUMN) as C[]).filter((c) => columns?.includes(c));

export const SORT_BY: Record<'manual' | 'priority' | 'due' | 'start' | 'title' | 'created', string> = {
  manual: 'Ręcznie',
  priority: 'Priorytet',
  due: 'Termin',
  start: 'Początek',
  title: 'Nazwa (A–Z)',
  created: 'Data dodania',
};

/** Sortowanie w widokach zbiorczych (Inbox, Dziś, Nadchodzące): `manual` = kolejność widoku. */
export const SMART_SORT_BY: typeof SORT_BY = { ...SORT_BY, manual: 'Domyślnie' };

/** Kierunek sortowania (`SortDir`) dla danego kryterium: `asc` = domyślny. */
export const sortDirLabel = (by: 'manual' | 'priority' | 'due' | 'start' | 'title' | 'created', dir: 'asc' | 'desc'): string => {
  const words: Record<typeof by, [string, string]> = {
    manual: ['', ''],
    priority: ['od najważniejszych', 'od najmniej ważnych'],
    due: ['od najbliższego', 'od najdalszego'],
    start: ['od najwcześniejszego', 'od najpóźniejszego'],
    title: ['A → Z', 'Z → A'],
    created: ['od najnowszych', 'od najstarszych'],
  };
  return words[by][dir === 'asc' ? 0 : 1];
};

export const GROUP_BY: Record<'none' | 'priority' | 'list' | 'date' | 'tag' | 'status', string> = {
  none: 'Bez grupowania',
  priority: 'Priorytet',
  list: 'Lista',
  date: 'Termin',
  tag: 'Tag',
  status: 'Status',
};

/** Pola zadania w historii zmian (`activity_log.changes`). */
export const TASK_FIELD: Record<string, string> = {
  title: 'Tytuł',
  description_md: 'Opis',
  status: 'Status',
  priority: 'Priorytet',
  start_date: 'Początek',
  due_date: 'Termin',
  due_time: 'Godzina',
  duration_min: 'Czas',
  time_zone: 'Strefa',
  recurrence: 'Powtarzanie',
  habit: 'Nawyk',
  kind: 'Rodzaj',
  list_id: 'Lista',
  parent_id: 'Zadanie nadrzędne',
  completed_at: 'Ukończono',
  deleted_at: 'Kosz',
  sort_key: 'Kolejność',
  board_sort_key: 'Kolejność na tablicy',
  postpone_count: 'Przesunięcia terminu',
  source: 'Źródło',
  assignee_id: 'Odpowiedzialny',
  board_column_id: 'Kolumna tablicy',
};

/** Gotowe przypomnienia względne (minuty przed terminem). */
export const REMINDER_PRESETS = [0, 15, 30, 60, 120, 1440] as const;

/** Rodzaje rozpoznanych fragmentów szybkiego dodawania (chipy). */
export const QUICK_ADD_KIND: Record<'date' | 'time' | 'duration' | 'priority' | 'target' | 'tag' | 'recurrence' | 'reminder', string> = {
  date: 'Termin',
  time: 'Godzina',
  duration: 'Czas',
  priority: 'Priorytet',
  target: 'Lista',
  tag: 'Tag',
  recurrence: 'Powtarzanie',
  reminder: 'Przypomnienie',
};

/** Pola okna szybkiego dodawania (web, klawisz `Q`) obok wpisu z parserem. */
export const QUICK_ADD_FIELD = {
  description: 'Opis',
  descriptionPlaceholder: 'Opis (Markdown) — opcjonalnie; trafi do pierwszego zadania',
  date: 'Termin',
  time: 'Godzina',
  clear: 'Wyczyść termin',
  /** Dopisek chipa, gdy fragment wpisu przegrał z polem okna. */
  overridden: 'wygrywa pole',
  /** Podpowiedź pod polami. */
  note: 'Termin i godzina wybrane tutaj mają pierwszeństwo przed wpisanymi w treści.',
} as const;

/** Nazwy sekcji widoków (`views.ts`) i grup bez wartości. */
export const VIEW_SECTION = {
  overdue: 'Zaległe',
  today: 'Dziś',
  lateToday: 'Dziś, godzina minęła',
  earlier: 'Wcześniejsze dni',
  ongoing: 'Trwające',
  habits: 'Nawyki na dziś',
  done: 'Ukończone',
  later: 'Później',
  noDate: 'Bez terminu',
  noTag: 'Bez tagu',
  noList: 'Bez listy',
} as const;

export const REMINDER_KIND: Record<ReminderKind, string> = {
  relative: 'Przed terminem',
  absolute: 'O wybranej porze',
};

/** Dni tygodnia ISO; `short` bez kropki — na chipach i w „pt 21 lis”. */
export const WEEKDAY: Record<IsoWeekday, { label: string; short: string }> = {
  1: { label: 'poniedziałek', short: 'pon' },
  2: { label: 'wtorek', short: 'wt' },
  3: { label: 'środa', short: 'śr' },
  4: { label: 'czwartek', short: 'czw' },
  5: { label: 'piątek', short: 'pt' },
  6: { label: 'sobota', short: 'sob' },
  7: { label: 'niedziela', short: 'ndz' },
};

/** Kolory przestrzeni, list i tagów do wyboru w UI (#RRGGBB, jak `Color` w modelu). */
export const COLORS: readonly { value: string; label: string }[] = [
  { value: '#4F46E5', label: 'indygo' },
  { value: '#2563EB', label: 'niebieski' },
  { value: '#0891B2', label: 'turkusowy' },
  { value: '#16A34A', label: 'zielony' },
  { value: '#CA8A04', label: 'żółty' },
  { value: '#EA580C', label: 'pomarańczowy' },
  { value: '#DC2626', label: 'czerwony' },
  { value: '#DB2777', label: 'różowy' },
  { value: '#9333EA', label: 'fioletowy' },
  { value: '#57534E', label: 'szary' },
];

/** Skróty miesięcy (od stycznia). */
export const MONTH_SHORT = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'] as const;
export const MONTH_NAME = ['styczeń', 'luty', 'marzec', 'kwiecień', 'maj', 'czerwiec', 'lipiec', 'sierpień', 'wrzesień', 'październik', 'listopad', 'grudzień'] as const;

/**
 * Błędy Supabase Auth po polsku (kody `ErrorCode` z GoTrue i `error_code` z adresu powrotu).
 * Tekst do pokazania wybiera `authErrorMessage` (`format.ts`); kod spoza listy = komunikat serwera.
 */
/**
 * Znacznik odmowy rejestracji spoza listy zaproszonych: hook Supabase Auth „Before User Created”
 * zwraca go na początku komunikatu błędu (mail z linkiem i powrót z Google), `authErrorMessage`
 * rozpoznaje go po treści, bo GoTrue nie przenosi własnego kodu błędu z hooka.
 */
export const SIGNUP_NOT_INVITED = 'signup_not_invited';

/** Podpis ekranu logowania (web i telefon): kto może się zalogować. */
export const LOGIN_INVITE_NOTE = 'Dostęp na zaproszenie — zaloguj się adresem e-mail, który dostał zaproszenie od właściciela aplikacji.';

/** Ustawienia → „Usuń konto” (web i telefon, Edge Function `account-delete`). */
export const ACCOUNT_DELETE_NOTE =
  'Usuwa konto i wszystkie dane na serwerze: zadania, listy, nawyki, załączniki i połączone kalendarze. Przestrzenie, które udostępniasz innym, znikną także u nich, chyba że mają jeszcze innego właściciela — wtedy przejdą na niego; z cudzych przestrzeni po prostu wychodzisz. Tego nie da się cofnąć — jeśli chcesz zachować dane, najpierw zrób kopię zapasową. Wpisz adres e-mail konta, żeby potwierdzić.';

export const AUTH_ERROR: Record<string, string> = {
  // GoTrue zwraca `otp_expired` także dla błędnie wpisanego kodu („Token has expired or is invalid”).
  otp_expired: 'Kod albo link z maila jest błędny, wygasł lub został już użyty — sprawdź kod albo wyślij nowy.',
  flow_state_expired: 'Logowanie trwało za długo — zacznij je od nowa.',
  flow_state_not_found: 'Logowanie wygasło albo zostało już dokończone — zacznij je od nowa.',
  pkce_code_verifier_not_found: 'Link otwarto w innej aplikacji albo na innym urządzeniu niż to, z którego go wysłano — wyślij nowy stąd.',
  bad_code_verifier: 'Link otwarto w innej aplikacji albo na innym urządzeniu niż to, z którego go wysłano — wyślij nowy stąd.',
  over_email_send_rate_limit: 'Za dużo maili logowania — odczekaj chwilę i spróbuj ponownie.',
  over_request_rate_limit: 'Za dużo prób — odczekaj chwilę i spróbuj ponownie.',
  email_address_invalid: 'Niepoprawny adres e-mail.',
  email_address_not_authorized: 'Ten serwer nie wysyła maili na ten adres.',
  email_provider_disabled: 'Logowanie przez e-mail jest wyłączone na tym serwerze.',
  otp_disabled: 'Logowanie linkiem z maila jest wyłączone na tym serwerze.',
  provider_disabled: 'Logowanie Google nie jest włączone na tym serwerze.',
  oauth_provider_not_supported: 'Logowanie Google nie jest włączone na tym serwerze.',
  bad_oauth_state: 'Logowanie Google przerwane — spróbuj ponownie.',
  bad_oauth_callback: 'Logowanie Google przerwane — spróbuj ponownie.',
  signup_disabled: 'Dostęp jest na zaproszenie, a ten adres nie ma konta. Poproś właściciela aplikacji o zaproszenie.',
  signup_not_invited: 'Dostęp jest na zaproszenie, a tego adresu nie ma na liście. Poproś właściciela aplikacji o zaproszenie.',
  user_banned: 'To konto jest zablokowane.',
  email_not_confirmed: 'Adres e-mail nie jest jeszcze potwierdzony.',
  session_not_found: 'Sesja wygasła — zaloguj się ponownie.',
  session_expired: 'Sesja wygasła — zaloguj się ponownie.',
  refresh_token_not_found: 'Sesja wygasła — zaloguj się ponownie.',
  refresh_token_already_used: 'Sesja wygasła — zaloguj się ponownie.',
  request_timeout: 'Serwer nie odpowiedział na czas — spróbuj ponownie.',
  access_denied: 'Logowanie odrzucone.',
  network: 'Brak połączenia z serwerem.',
};

/** Etapy timera skupienia (M14). */
export const FOCUS_PHASE: Record<FocusPhase, string> = {
  idle: 'Bez timera',
  focus: 'Praca',
  short_break: 'Krótka przerwa',
  long_break: 'Długa przerwa',
  ready: 'Przerwa skończona',
  stopwatch: 'Stoper',
};

/** Sposób przypominania na telefonie (ustawienie urządzenia). */
export const REMINDER_MODE = {
  banner: 'Powiadomienie na belce',
  alarm: 'Alarm na cały ekran',
} as const satisfies Record<ReminderMode, string>;

/** Decyzje przeglądu (M16) z klawiszami 1–6 na webie. */
export const REVIEW_ACTION = {
  done: { key: '1', label: 'Ukończ', icon: '✓' },
  today: { key: '2', label: 'Dziś', icon: 'Dziś' },
  tomorrow: { key: '3', label: 'Jutro', icon: 'Jutro' },
  date: { key: '4', label: 'Wybierz datę', icon: '📅' },
  someday: { key: '5', label: 'Kiedyś', icon: 'Kiedyś' },
  delete: { key: '6', label: 'Usuń', icon: '🗑' },
} as const;

/** Tabele kopii JSON (Etap 13) — podsumowanie importu w Ustawieniach. */
export const BACKUP_TABLE: Record<BackupTable, string> = {
  profiles: 'Profil',
  workspaces: 'Przestrzenie',
  lists: 'Listy i projekty',
  collaborators: 'Współpracownicy',
  tasks: 'Zadania i nawyki',
  tags: 'Tagi',
  task_tags: 'Tagi zadań',
  task_completions: 'Ukończenia i wpisy nawyków',
  reminders: 'Przypomnienia',
  task_dependencies: 'Zależności',
  time_entries: 'Wpisy czasu',
  attachments: 'Załączniki (opis)',
  saved_filters: 'Zapisane filtry',
  review_sessions: 'Przeglądy',
  task_participants: 'Uczestnicy zadań',
  task_comments: 'Komentarze',
  project_templates: 'Szablony projektów',
  doc_folders: 'Foldery dokumentów',
  documents: 'Dokumenty',
  document_versions: 'Wersje dokumentów (opis)',
  task_documents: 'Powiązania zadań z dokumentami',
};

/** Rodzaje wpisów dziennika błędów (Ustawienia → „Błędy aplikacji”, `core/errors.ts`). */
export const ERROR_KIND: Record<'error' | 'unhandled' | 'render' | 'sync' | 'rejected', string> = {
  error: 'Błąd',
  unhandled: 'Nieobsłużony błąd',
  render: 'Błąd widoku',
  sync: 'Synchronizacja',
  rejected: 'Odrzucona zmiana',
};

/**
 * Ikony sekcji panelu zadania (web) i ekranu zadania (telefon) — klucz = id sekcji (`PanelSection`),
 * ten sam co w `settings.taskPanel.collapsed`.
 */
export const TASK_SECTION_ICON: Record<string, string> = {
  details: '📋',
  'Zadanie nadrzędne': '🗂️',
  Osoby: '👥',
  Nawyk: '🌱',
  Powtarzanie: '🔁',
  Tagi: '🏷️',
  Przypomnienia: '🔔',
  Opis: '📝',
  Podzadania: '☑️',
  attachments: '📎',
  documents: '📄',
  time: '⏱️',
  Zależności: '🔗',
  Komentarze: '💬',
  history: '🕘',
  // Panel dokumentu (M23) — te same karty co w panelu zadania.
  'doc-mail': '✉️',
  'doc-versions': '🗃️',
  'doc-tasks': '☑️',
  'doc-relations': '🔗',
};

// ── Integracje wychodzące (pluginy, M21) ─────────────────────────────────────────────────────

export const PLUGIN_EVENT: Record<PluginEvent, string> = {
  'task.created': 'Dodane zadanie',
  'task.completed': 'Ukończone',
  'task.reopened': 'Przywrócone do pracy',
  'task.deleted': 'Przeniesione do kosza',
  'task.restored': 'Przywrócone z kosza',
  'task.moved': 'Przeniesione',
  'task.tagged': 'Dodany tag',
  'task.untagged': 'Usunięty tag',
  'task.due_changed': 'Zmiana terminu',
  'task.assigned': 'Zmiana odpowiedzialnego',
  'task.commented': 'Nowy komentarz',
  'task.sent': 'Wysłane ręcznie',
  'document.created': 'Nowy dokument',
  'document.version_added': 'Nowa wersja dokumentu',
  'document.status_changed': 'Zmiana statusu dokumentu',
};

/** Stan wysyłki (`plugin_deliveries.status`). */
export const DELIVERY_STATUS: Record<'pending' | 'sending' | 'sent' | 'skipped' | 'failed' | 'dead', { label: string; tone: 'muted' | 'ok' | 'error' }> = {
  pending: { label: 'Czeka', tone: 'muted' },
  sending: { label: 'Wysyłanie', tone: 'muted' },
  sent: { label: 'Wysłane', tone: 'ok' },
  skipped: { label: 'Pominięte', tone: 'muted' },
  failed: { label: 'Błąd', tone: 'error' },
  dead: { label: 'Porzucone po ponowieniach', tone: 'error' },
};

/** Stan połączenia (`plugin_connections.status`). */
export const PLUGIN_CONNECTION_STATUS: Record<'active' | 'disabled' | 'error', string> = {
  active: 'aktywne',
  disabled: 'wyłączone',
  error: 'wyłączone po błędzie',
};

/** Stan konta kalendarza zewnętrznego (`calendar_accounts.status`). */
export const CALENDAR_ACCOUNT_STATUS: Record<'active' | 'error' | 'revoked', string> = {
  active: 'połączone',
  error: 'błąd synchronizacji',
  revoked: 'dostęp odwołany — połącz ponownie',
};

/** Rodzaj wyzwalacza reguły. */
export const PLUGIN_TRIGGER: Record<'manual' | 'event', string> = {
  manual: 'Ręcznie — „Wyślij do…”',
  event: 'Zmiana zadania',
};

/** Wysyłki wymagają serwera — tekst dla „Wyślij do…” offline. */
export const PLUGIN_SEND_NOTE = 'Wysyłka wyjdzie z serwera po synchronizacji — także gdy teraz nie ma sieci.';

// ── Asystent AI na własnym koncie (v1.x) ─────────────────────────────────────────────────────

/** Dostawca AI: nazwa, firma (zdanie „dane idą do…”), skąd wziąć klucz i jak włączyć rozliczenie. */
export const AI_PROVIDER: Record<AiProvider, { label: string; company: string; keyUrl: string; keyHelp: string; billingUrl: string }> = {
  gemini: {
    label: 'Gemini (Google)',
    company: 'Google',
    keyUrl: 'https://aistudio.google.com/apikey',
    keyHelp:
      'W Google AI Studio wybierz projekt z podpiętym kontem rozliczeniowym (Billing → „Set up billing”, poziom Tier 1), '
      + 'utwórz klucz („Create API key”, ograniczony do Gemini API) i wklej go tutaj. Klucz bez rozliczenia działa na darmowym '
      + 'limicie, ale wtedy Google może wykorzystywać treść zapytań — w aplikacji dla osób w UE wolno używać tylko usług płatnych.',
    billingUrl: 'https://aistudio.google.com/usage',
  },
};

/** Stan konta AI (`ai_accounts.status`). */
export const AI_ACCOUNT_STATUS: Record<AiAccountStatus, { label: string; tone: 'muted' | 'ok' | 'error' }> = {
  unverified: { label: 'niesprawdzone — kliknij „Sprawdź”', tone: 'muted' },
  active: { label: 'działa', tone: 'ok' },
  error: { label: 'błąd klucza', tone: 'error' },
};

/** Wstęp karty „Asystent AI”. */
export const AI_INTRO =
  'Funkcje ✨ („Rozbij na kroki” przy podzadaniach, „Ułóż z AI” w „Planie dnia”, „Opisz tydzień” w przeglądzie tygodnia i „Streść” przy dodawaniu strony z zakładki) korzystają z Twojego własnego klucza AI — '
  + 'aplikacja nie ma wspólnego klucza, a koszt i limity zapytań są po stronie Twojego projektu u dostawcy. Bez podpiętego konta '
  + 'wszystko inne działa jak dotąd.';

/** Oświadczenie (checkbox) przy podpinaniu i zmianie klucza. */
export const AI_BILLING_STATEMENT = 'Klucz pochodzi z projektu Google z włączonym rozliczeniem';

/** Dokąd idą dane przy funkcjach AI. */
export const aiDataNote = (provider: AiProvider): string =>
  `Przy użyciu funkcji ✨ dane potrzebnych zadań (tytuły, skrócone opisy, daty, czasy; osoby tylko skrótami, bez e-maili), a przy „Streść” wycinek strony, idą do ${AI_PROVIDER[provider].company}. `
  + 'Klucz jest przechowywany zaszyfrowany na serwerze (Supabase Vault) i nigdy nie trafia do przeglądarki ani telefonu.';

/** Zmiany konta AI wymagają serwera. */
export const AI_OFFLINE_NOTE = 'Konto AI zmienia się tylko online.';

/** Przycisk ✨ bez sieci. */
export const AI_NEEDS_NETWORK = 'Wymaga połączenia z internetem.';

/** Opis z wycinka strony w oknie szybkiego dodawania (zakładka „+ Task Planner”). */
export const WEB_CLIP = {
  description: 'Opis',
  placeholder: 'Opis zadania (Markdown, opcjonalnie)',
  quoted: 'Zaznaczony fragment strony jako cytat — popraw go albo usuń przed dodaniem.',
  page: 'Na stronie nic nie było zaznaczone. Zaznacz fragment przed kliknięciem zakładki, żeby trafił do opisu jako cytat.',
  add: 'Dodaj zadanie',
} as const;

/** „✨ Streść” w oknie szybkiego dodawania (wycinek strony z zakładki). */
export const AI_CLIP = {
  button: '✨ Streść',
  again: '✨ Streść ponownie',
  busy: 'AI streszcza stronę…',
  undo: 'Cofnij streszczenie',
  proposal: 'Propozycja tytułu:',
  use: 'Użyj',
} as const;

/** Dokąd idą dane przy „Streść”. */
export const aiClipNote = (provider: AiProvider, selected: boolean): string =>
  `Tytuł i domena strony oraz ${selected ? 'zaznaczony fragment' : 'jej widoczny tekst'} (do 8000 znaków) idą do ${AI_PROVIDER[provider].company} na Twoim kluczu; adresy e-mail są zasłaniane, pełny adres strony nie wychodzi. Wynik tylko wypełnia pola — nic się nie zapisze, dopóki nie dodasz zadania.`;

/** „✨ Rozbij na kroki” (panel zadania na webie, ekran zadania na telefonie). */
export const AI_BREAKDOWN = {
  button: '✨ Rozbij na kroki',
  hint: 'Wskazówka (opcjonalnie), np. „mam tylko wieczory”',
  ask: 'Zaproponuj kroki',
  again: 'Zaproponuj ponownie',
  busy: 'AI przygotowuje kroki…',
  empty: 'AI nie zaproponowało nic nowego — wszystkie kroki są już wśród podzadań. Dopisz wskazówkę i spróbuj ponownie.',
  blocked: 'Tych kroków nie da się już dodać — zadanie zmieniło się w międzyczasie.',
  after: 'po poprzednim',
} as const;

/** Ułożenie dnia („Plan dnia” w „Dziś” i w przeglądzie) — wspólne teksty weba i telefonu. */
export const DAY_PLANNER = {
  button: 'Ułóż dzień',
  days: 'Plan na',
  today: 'Dziś',
  tomorrow: 'Jutro',
  hint: 'Preferencja (opcjonalnie), np. „rano trudne rzeczy”',
  ai: '✨ Ułóż z AI',
  auto: 'Ułóż bez AI',
  busy: 'AI układa dzień…',
  buffer: 'Przerwa',
  apply: 'Zastosuj',
  discard: 'Odrzuć',
  remove: 'Bez godziny',
  nothing: 'Nie ma czego układać — brak zadań z terminem na ten dzień bez godziny i zaległych.',
  dayOff: 'To dzień wolny od pracy — godziny i dni pracy zmienisz w Ustawieniach.',
  noSlots: 'Brak wolnego okna w godzinach pracy.',
  unplaced: 'Nie zmieściło się',
  postpone: 'Przełóż na jutro',
  postponeNext: 'Przełóż na następny dzień',
  stale: 'Zadania zmieniły się w międzyczasie — ułóż jeszcze raz.',
} as const;

export const UNPLACED_REASON: Record<UnplacedReason, string> = {
  no_slot: 'brak wolnego okna',
  dependency: 'czeka na inne zadanie',
  omitted: 'AI nie dało godziny',
};

/** Do kogo idą dane przy „Ułóż z AI”. */
export const aiDayPlanNote = (provider: AiProvider): string =>
  `Tytuły zadań, czasy, priorytety, terminy i wolne okna idą do ${AI_PROVIDER[provider].company} na Twoim kluczu; adresy e-mail są zasłaniane, wydarzenia z kalendarza nie wychodzą. Nic się nie zapisze bez „Zastosuj”.`;

/** „Podsumowanie” w przeglądzie tygodnia. */
export const WEEK_SUMMARY = {
  step: 'Podsumowanie',
  lists: 'Ukończone według list',
  habits: 'Nawyki',
  hint: 'Na czym się skupić (opcjonalnie), np. „praca”',
  ai: '✨ Opisz tydzień',
  again: '✨ Opisz ponownie',
  busy: 'AI opisuje tydzień…',
  discard: 'Odrzuć opis',
  saved: 'Opis zapisze się w tym przeglądzie po „Zakończ przegląd”.',
  suggestions: 'Sugestie',
  previous: 'Poprzednie podsumowanie',
  invalid: 'AI nie napisało opisu zgodnego z liczbami — spróbuj ponownie.',
} as const;

/** Dokąd idą dane przy „Opisz tydzień”. */
export const aiWeekSummaryNote = (provider: AiProvider): string =>
  `Liczby z podsumowania, nazwy list i nawyków oraz tytuły i terminy zadań (zaległych, przekładanych, oczekujących i ukończonych) idą do ${AI_PROVIDER[provider].company} na Twoim kluczu; adresy e-mail są zasłaniane, opisy zadań nie wychodzą. Liczby w opisie wstawia aplikacja, sugestie działają dopiero po kliknięciu.`;

/** Do kogo idą dane przy „Rozbij na kroki”. */
export const aiBreakdownNote = (provider: AiProvider): string =>
  `Tytuł, opis (do 2000 znaków), daty, czas i tytuły podzadań idą do ${AI_PROVIDER[provider].company} na Twoim kluczu; adresy e-mail są zasłaniane. Nic się nie zapisze bez „Dodaj”.`;
