# Dokumenty projektu ↔ Google Drive — rozpoznanie i plan (10.12.2026)

Decyzja 10.12.2026: wariant B (`drive.file` + Picker) z wyjątkiem — krótki token dostępu dla Pickera w przeglądarce (pyt. 1 rozstrzygnięte). Kolejność: G0 → G1 PoC → G2–G4. Dotyczy modułu M23 (dokumenty projektu, D1–D5 zrobione). Fakty o usługach — `docs/USLUGI.md` § Google Drive API.

## 1. Co chcemy osiągnąć

1. Dokument projektu może **wskazywać plik z Dysku** (Docs, Sheets, PDF, skan) zamiast kopii w Supabase Storage — bez zjadania limitu 250 MB na konto i wspólnej pojemności projektu Free (ryzyko R15).
2. Zmiana pliku na Dysku (nowa rewizja) **widać w Task Plannerze** jako nowa wersja dokumentu → powiadomienie `document_version`, zdarzenie pluginu `document.version_added`, historia.
3. Zaślepka „Wymagany” może **utworzyć dokument na Dysku** (pusty Google Doc / Sheet w folderze projektu) jednym kliknięciem.
4. Opcjonalnie: **kopia w Storage** wersji „Gotowej” (dowód niezmienności, `sha256`), bo plik na Dysku można później zmienić albo usunąć.

Poza zakresem: dwukierunkowe lustro całych istniejących folderów Dysku, przeszukiwanie całego Dysku, Gmail.

## 2. Ustalenia (sprawdzone 10.12.2026)

- **Zakresy OAuth.** `drive.file` jest **niewrażliwy** (non-sensitive): aplikacja widzi tylko pliki, które sama utworzyła albo które użytkownik jej wskazał przez Google Picker. `drive.readonly`, `drive`, `drive.metadata.readonly` są **ograniczone** (restricted): weryfikacja + coroczna ocena bezpieczeństwa CASA, gdy dane trafiają na serwer — tak samo jak odrzucony Gmail API (D23). Google sam zaleca `drive.file` + Picker.
- **Wniosek z zakresów:** tylko `drive.file`. Dodanie go do istniejącego klienta OAuth „Task Planner” nie pogarsza stanu weryfikacji (aplikacja już jest *In production* bez weryfikacji przez zakresy kalendarza; limit 100 nowych użytkowników łącznie dalej obowiązuje).
- **Foldery przy `drive.file`.** Wybranie folderu w Pickerze daje dostęp do samego folderu (można w nim tworzyć pliki), ale **nie do plików, które już w nim są** — według zgłoszeń społeczności, oficjalna dokumentacja tego nie opisuje. Pliki trzeba zaznaczyć w Pickerze (zaznaczanie wielu działa). Do sprawdzenia w PoC.
- **Picker.** Web: biblioteka JS w przeglądarce, potrzebuje klucza API, numeru projektu (app ID) i **tokenu dostępu w przeglądarce** (`setOAuthToken`). Android: Picker przez systemową przeglądarkę w trakcie autoryzacji (`PICKER_OAUTH_TRIGGER`), wyłącznie z samym `drive.file`. Picker nie przenosi ani nie kopiuje plików.
- **Powiadomienia o zmianach.** `changes.watch` — kanał do 1 tygodnia, `files.watch` — do 1 dnia (domyślnie 1 h); brak automatycznego odnawiania; treść powiadomienia pusta, szczegóły przez `changes.list` / `files.get`. Jeden kanał `changes` na konto wystarcza (przy `drive.file` zwraca tylko pliki dostępne aplikacji — do potwierdzenia w PoC).
- **Eksport.** `files.export` (Docs/Sheets → PDF/DOCX/XLSX) ma limit **10 MB** treści; zwykłe pliki pobiera się `files.get?alt=media` bez tego limitu.
- **Limity.** 325 000 jednostek / min / użytkownik, 1 000 000 / min / projekt; odczyt 5, lista 100, edycja 50, pobranie 200 jednostek. Przy naszej skali bez znaczenia.

## 3. Warianty

| | Co daje | Koszt | Ocena |
|---|---|---|---|
| **A. Mądre linki** (bez API) | wklejony / udostępniony link Dysku rozpoznany jako „Dokument Google / Arkusz / PDF na Dysku”, ikona, otwarcie w aplikacji Dysku | ≈ 0,5 dnia | robić od razu |
| **B. Połączony Dysk, `drive.file` + Picker** | „Dołącz z Dysku”, metadane i rewizje → wersje, „Utwórz na Dysku” dla zaślepek, opcjonalna kopia PDF przy „Gotowy” | ≈ 6–9 dni | **rekomendowany** |
| C. Pełny Dysk (`drive` / `drive.readonly`) | lustro folderów, import całych drzew | weryfikacja + CASA co rok | odrzucić (jak Gmail) |
| D. Pliki TP przechowywane na Dysku zamiast Storage | odciąża Storage | psuje offline-first wysyłki, cudze pliki na Dysku jednej osoby w wspólnej przestrzeni | odrzucić; zamiast tego B + linki |

## 4. Projekt wariantu B

### Konto Dysku
- Osobna tabela `drive_accounts` (zakres osobisty, jak `ai_accounts` / `plugin_connections`): zapisuje tylko Edge Function `drive` / `service_role`, refresh token w Vault (`drive_account:<id>`), do klientów tylko do odczytu bez `secret_id` (`READONLY_TABLES`). Kolumny: `email`, `status` (`active` / `error` / `revoked`), `changes_token`, kanał (`channel_id`, `resource_id`, `expires_at`), `last_error`.
- Ten sam klient OAuth i projekt Google Cloud co kalendarz, ale **osobna zgoda** tylko na `openid email drive.file` (połączenie Dysku nie wymaga kalendarza i odwrotnie). Kod OAuth z `_shared/google.ts` uogólniony (zakresy jako parametr).
- Utrata dostępu (401 / `invalid_grant`) → `status = error` + powiadomienie systemowe `drive_error` (jak `calendar_error`).

### Model danych
- Wersja z Dysku = wiersz `document_versions` z `url` = `webViewLink` i nową kolumną `drive jsonb` (`DriveRef`: `accountId`, `fileId`, `revisionId` / `version`, `mimeType`, `modifiedTime`, `md5`, `size`). `storage_path` puste, więc limit 250 MB nie liczy. `documentView` → nowy widok `drive`.
- Dokument wie, że „śledzi” plik Dysku przez bieżącą wersję z `drive.fileId`; nowa rewizja = nowa wersja (tylko dopisywana, jak dziś). Id wersji = UUIDv5(`fileId`, `revisionId`), więc dwa wykrycia tej samej rewizji (webhook + cron) dają ten sam wiersz.
- Wersję z Dysku dopisuje serwer (funkcja `drive`, HLC serwera, `taskplanner.source = 'drive'` → historia „z Dysku Google”), klient tylko przy „Dołącz z Dysku”.
- Migracja: kolumna `drive`, tabela `drive_accounts`, `drive_files` (konto × `fileId` → dokument; z niej webhook szuka dokumentów do aktualizacji), `TAB_PROTOCOL` + `READONLY_VERSION` w górę, `grant`-y dla chmury.

### Przepływy
1. **Dołącz z Dysku** (web): przycisk w panelu dokumentu / folderze → funkcja `drive` wydaje **krótki token dostępu** (≤ 1 h, tylko `drive.file`) dla Pickera; refresh token nie opuszcza Vault. To wyjątek od zasady „tokeny OAuth nigdy w przeglądarce”, zaakceptowany 10.12.2026: token ≤ 1 h, tylko `drive.file`, nie zapisywany (ani w `localStorage`, ani w bazie). Wybrane pliki → `drive/link` → metadane (`files.get`) → wersje.
2. **Utwórz na Dysku**: zaślepka „Wymagany” → `drive/create` (Google Doc / Sheet / folder projektu „Task Planner / <przestrzeń> / <projekt>” tworzony przez aplikację, więc dostępny przy `drive.file`) → wersja + status „W przygotowaniu”.
3. **Śledzenie zmian**: jeden kanał `changes.watch` na konto (odnawiany codziennie przez `cron/renew` jak kalendarz), webhook `drive/notify` → `changes.list` od `changes_token` → nowe rewizje plików z `drive_files` → nowe wersje. Zapas: `cron/poll` co 10 min. Kosz / usunięcie pliku na Dysku → notatka w wersji, dokument zostaje (bez automatycznej zmiany statusu).
4. **Kopia przy „Gotowy”** (opcja w ustawieniach przestrzeni): serwer pobiera plik albo eksportuje PDF (≤ 10 MB) do Storage `{uid}/docs/…`, `sha256`; jest liczona do limitu konta tego, kto połączył Dysk.
5. **Telefon**: na start tylko podgląd (otwarcie `webViewLink` w aplikacji Dysku) i „Udostępnij → Task Planner” z aplikacji Dysku jako link (wariant A). Picker na Androidzie później (osobny przepływ autoryzacji z samym `drive.file`).

### Uprawnienia we wspólnej przestrzeni
- Dostęp do pliku na Dysku jest **osobny** od ról w przestrzeni: członek widzi dokument w TP, ale Dysk może mu odmówić. Panel pokazuje „Plik na Dysku: <konto właściciela połączenia>”, bez prób synchronizacji uprawnień w MVP.
- Później: „Udostępnij członkom przestrzeni” (`permissions.create` dla adresów członków, czytelnik / komentujący) — wymaga ostrożności, osobny etap.
- Gość z ukrytą listą nie dostaje wierszy jak dotąd (`list_id` dokumentu); `drive_files` czyta tylko serwer.

### Offline
- Lista, statusy, powiązania, blokada ukończenia działają offline jak dziś (wersja z Dysku to zwykły zsynchronizowany wiersz). Picker, tworzenie i kopia wymagają sieci → wpis w `NEEDS_NETWORK`.

## 5. Etapy

| Etap | Zakres | Odbiór |
|---|---|---|
| **G0** (0,5 dnia) | wariant A: rozpoznawanie linków Dysku w `linkVersionOp` / podglądach, ikona typu, telefon: udostępniony link Dysku → dokument | link z aplikacji Dysku na telefonie daje dokument „Arkusz Google” w folderze |
| **G1 PoC** (1–2 dni) | klient OAuth + `drive.file`, Picker na lokalnym webie, odpowiedzi na pytania z §6 | protokół w `docs/POC_WYNIKI.md` |
| **G2** (2–3 dni) | migracja, funkcja `drive` (`accounts/*`, `token`, `link`, `create`), Ustawienia → „Dysk Google”, „Dołącz z Dysku” / „Utwórz na Dysku” na webie, testy pgTAP + edge z fałszywym Dyskiem w `fake-services.ts` | dokument z Dysku ma wersję bez pliku w Storage |
| **G3** (2 dni) | `changes.watch`, `notify`, `cron/renew` + `cron/poll`, nowe wersje z rewizji, `drive_error` | edycja Google Doc → nowa wersja i powiadomienie < 1 min |
| **G4** (1–2 dni) | kopia przy „Gotowy”, ekran dokumentu na telefonie (widok `drive`), E2E | dokument „Gotowy” ma PDF w Storage z `sha256` |

**Stan G0 (10.12.2026): kod gotowy, testy core + typy + lint; w przeglądarce sprawdzony E2E `documents-drive.spec.ts` (build produkcyjny, lokalny Supabase); telefon niesprawdzony.** Core `drive-links.ts` (`driveLink` → rodzaj + id z adresów `docs.google.com/{document,spreadsheets,presentation,forms,drawings}/d/…` — także `/u/N/`, `/a/<domena>/`, `forms/d/e/…` — i `drive.google.com/{file/d/…,open?id=,uc?id=,drive/folders/…}`; `sameDriveFile`; `drivePreviewTitle` = tytuł podglądu bez „- Arkusze Google”, strona logowania → `null`; `DRIVE_LINK_TYPE` / `DRIVE_LINK_ICON`), `linkName` linku Dysku = „Arkusz Google” itd. (też załączniki zadań), `linkPreviewOps` nie wpisuje „Zaloguj się” jako tytułu; `documents.ts`: `documentDriveLink(s)`, `documentIcon`, `documentKindLabel`, `driveVersionProblem` (nowa wersja z tym samym plikiem Dysku odrzucona). Web: ikona rodzaju w wierszu i panelu, ikona przed wersją-linkiem, link bez nazwy = nazwa z adresu. Telefon: to samo plus udostępnienie linku (`app/share.tsx`): link Dysku od razu proponuje dokument (`ShareFiles` z `link` — folder albo nowa wersja dokumentu-linku, `useDocumentActions` `addLink` / `addLinkVersion`), inny link — przycisk „📄 Do dokumentów projektu”; wersja z Dysku otwiera się przez „Otwórz w aplikacji Google”. Testy `drive-links.test.ts`. Nie wymaga nowego APK (bez zmian natywnych).

## 6. Do sprawdzenia w PoC (G1)

1. Czy plik wybrany w Pickerze z tokenem wydanym przeglądarce jest potem dostępny dla serwera z refresh tokenem tego samego klienta OAuth (zgoda `drive.file` jest per aplikacja, nie per token — tak zakładamy).
2. Czy `changes.list` przy samym `drive.file` zwraca zmiany wybranych (nieutworzonych przez aplikację) plików i jak szybko przychodzi powiadomienie.
3. Wybranie folderu w Pickerze → dostęp do istniejących plików w środku (spodziewane: nie).
4. Czy `headRevisionId` / `version` zmienia się przy każdej edycji Google Doc (wtedy zbyt wiele wersji → łączenie zmian w oknie np. 30 min, jak `delaySec` pluginów).
5. Ekran zgody „niezweryfikowana aplikacja” z samym `drive.file` (niewrażliwy) — czy znika ostrzeżenie dla tej osobnej zgody.

### Stan G1 (10.12.2026): kod PoC gotowy, przebieg na prawdziwym Google czeka na konfigurację projektu Google Cloud

Kod: migracja `*_v1x_drive_accounts.sql` (`drive_accounts` — konto, zakresy, `changes_token`, `channel`, dziennik PoC w `sync_state`; token w Vault `drive_account:<id>` przez `drive_secret_set/get`; na razie bez `pull_changes`, klient czyta własne wiersze przez RLS), Edge Function `drive` (trasy w nagłówku `supabase/functions/drive/index.ts`), Deno-free `_shared/drive.ts` (testy `tools/edge-tests/src/drive.test.ts`), `authorizationUrl(…, scopes)` i `googleConfig(callback)` wspólne z kalendarzem, web `lib/drive.ts` (`driveCall`, `pickDriveFiles` — Picker, token tylko w pamięci) i strona `/dev/drive` (`components/drive-lab.tsx`, 404 w produkcji) z przyciskami pod pytania 1–5. Testy: pgTAP `drive_accounts.test.sql`, `tools/edge-tests` `drive.test.ts` + `drive.integration.test.ts` (fałszywy Dysk w `fake-services.ts`: `drive.file` widzi tylko pliki z `drive.granted`, `driveEdit` = edycja w Google; kod OAuth `drive-code`) — zielone na lokalnym Supabase; Picker i prawdziwe Google niesprawdzone.

**Konfiguracja (jednorazowo, projekt Google Cloud „Task Planner”):**
1. APIs & Services → Library: włączyć **Google Drive API** i **Google Picker API**.
2. Google Auth Platform → Data access: dodać zakres `…/auth/drive.file` (niewrażliwy).
3. Clients → klient OAuth (Web) → Authorized redirect URIs: `http://127.0.0.1:54521/functions/v1/drive/oauth/callback` (lokalnie) i `https://sakjrlpfbclcjlnpjcrt.supabase.co/functions/v1/drive/oauth/callback` (chmura).
4. Credentials → Create credentials → API key: ograniczenie API = Google Picker API, ograniczenie aplikacji = HTTP referrers `http://localhost:3000/*` (i później adres produkcji).
5. Numer projektu (IAM & Admin → Settings → Project number) = app ID.
6. Główny `.env.local`: `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY`, `NEXT_PUBLIC_GOOGLE_APP_ID`.

**Przebieg lokalny:** `npm run supabase -- migration up` (bez kasowania danych), `npm run serve --workspace tools/edge-tests` (prawdziwe usługi), `npm run web:local`, zalogować się, otworzyć `http://localhost:3000/dev/drive`. Pytania 1, 3, 4, 5 i „Pobierz zmiany” z pyt. 2 działają lokalnie; czas dotarcia powiadomienia (kanał `changes.watch`) wymaga publicznego HTTPS — migracja + `functions deploy drive` w chmurze i `npm run web` (web lokalnie, Supabase w chmurze). Wyniki → `docs/POC_WYNIKI.md`.

## 7. Ryzyka

- Rewizje Google Docs przy edycji na żywo — zalew wersji (pyt. 4).
- Wspólna przestrzeń, plik na prywatnym Dysku jednej osoby — inni go nie otworzą; po usunięciu konta TP link zostaje martwy.
- Limit 100 nowych użytkowników OAuth bez weryfikacji jest wspólny dla kalendarza i Dysku.
- Token dostępu w przeglądarce dla Pickera (krótki, wąski zakres) — wyjątek od reguły architektury.
