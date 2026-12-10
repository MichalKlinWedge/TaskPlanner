"use client";

/**
 * Dysk Google (etap G1 PoC, `docs/DOKUMENTY_GOOGLE_DRIVE.md`): wywołania Edge Function `drive` z JWT użytkownika
 * i Google Picker w przeglądarce. Token Pickera przychodzi z serwera (≤ 1 h, tylko `drive.file`) i żyje tylko
 * w pamięci — nigdy w `localStorage` ani w bazie. Token odświeżania zostaje w Vault.
 */
import { supabaseBrowser } from "./supabase-browser";

export async function driveCall<T>(path: string, body: Record<string, unknown> = {}): Promise<T> {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) throw new Error("Brak NEXT_PUBLIC_SUPABASE_URL.");
  const { data } = await supabaseBrowser().auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sesja wygasła — zaloguj się ponownie.");
  const res = await fetch(`${base.replace(/\/$/, "")}/functions/v1/drive/${path}`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Serwer Dysku: ${res.status}`);
  return json;
}

/** Konto Dysku bez sekretu (RLS: tylko własne; kolumny jak `grant select` w migracji). */
export interface DriveAccount {
  id: string;
  email: string;
  status: string;
  scopes: string[];
  last_error: string | null;
  changes_token: string | null;
  channel: { id: string; expiration: number } | null;
  sync_state: { notifications?: Record<string, unknown>[]; changes?: Record<string, unknown>[] };
  updated_at: string;
}

export async function driveAccounts(): Promise<DriveAccount[]> {
  const { data, error } = await supabaseBrowser()
    .from("drive_accounts")
    .select("id, email, status, scopes, last_error, changes_token, channel, sync_state, updated_at")
    .order("created_at");
  if (error) throw new Error(error.message);
  return (data ?? []) as DriveAccount[];
}

/** Ekran zgody Google na `drive.file`; po zgodzie Google wraca na `returnTo`. */
export async function connectDrive(returnTo: string): Promise<void> {
  const { url } = await driveCall<{ url: string }>("accounts/start", { redirectTo: returnTo });
  window.location.assign(url);
}

// ── Google Picker ───────────────────────────────────────────────────────────────────────────

export interface PickedFile {
  id: string;
  name: string;
  mimeType: string;
  url: string;
}

interface PickerDoc {
  id: string;
  name: string;
  mimeType: string;
  url: string;
}

interface PickerApi {
  DocsView: new (viewId?: string) => PickerView;
  PickerBuilder: new () => PickerBuilder;
  ViewId: { DOCS: string };
  Feature: { MULTISELECT_ENABLED: string };
  Action: { PICKED: string; CANCEL: string };
}
interface PickerView {
  setIncludeFolders(on: boolean): PickerView;
  setSelectFolderEnabled(on: boolean): PickerView;
}
interface PickerBuilder {
  addView(view: PickerView): PickerBuilder;
  enableFeature(feature: string): PickerBuilder;
  setOAuthToken(token: string): PickerBuilder;
  setDeveloperKey(key: string): PickerBuilder;
  setAppId(appId: string): PickerBuilder;
  setLocale(locale: string): PickerBuilder;
  setCallback(cb: (data: { action: string; docs?: PickerDoc[] }) => void): PickerBuilder;
  build(): { setVisible(on: boolean): void };
}
type PickerWindow = Window & { gapi?: { load(name: string, cb: () => void): void }; google?: { picker?: PickerApi } };

let loading: Promise<PickerApi> | null = null;

function loadPicker(): Promise<PickerApi> {
  loading ??= new Promise<PickerApi>((resolve, reject) => {
    const w = window as PickerWindow;
    const ready = () => w.gapi!.load("picker", () => (w.google?.picker ? resolve(w.google.picker) : reject(new Error("Google Picker się nie wczytał."))));
    if (w.gapi) return ready();
    const script = document.createElement("script");
    script.src = "https://apis.google.com/js/api.js";
    script.async = true;
    script.onload = ready;
    script.onerror = () => {
      loading = null;
      reject(new Error("Nie udało się pobrać Google Picker (sieć?)."));
    };
    document.head.appendChild(script);
  });
  return loading;
}

/**
 * Wybór plików (i folderów) z Dysku. Klucz API i numer projektu (app ID — bez niego Google nie przyzna
 * aplikacji dostępu `drive.file` do wybranych plików) z `NEXT_PUBLIC_GOOGLE_PICKER_API_KEY` / `NEXT_PUBLIC_GOOGLE_APP_ID`.
 * `null` = anulowano.
 */
export async function pickDriveFiles(accountId: string): Promise<PickedFile[] | null> {
  const key = process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY;
  const appId = process.env.NEXT_PUBLIC_GOOGLE_APP_ID;
  if (!key || !appId) throw new Error("Brak NEXT_PUBLIC_GOOGLE_PICKER_API_KEY / NEXT_PUBLIC_GOOGLE_APP_ID w .env.local.");
  const [picker, { accessToken }] = await Promise.all([loadPicker(), driveCall<{ accessToken: string }>("token", { accountId })]);
  return new Promise((resolve) => {
    const view = new picker.DocsView(picker.ViewId.DOCS).setIncludeFolders(true).setSelectFolderEnabled(true);
    new picker.PickerBuilder()
      .addView(view)
      .enableFeature(picker.Feature.MULTISELECT_ENABLED)
      .setOAuthToken(accessToken)
      .setDeveloperKey(key)
      .setAppId(appId)
      .setLocale("pl")
      .setCallback((data) => {
        if (data.action === picker.Action.PICKED) resolve((data.docs ?? []).map((d) => ({ id: d.id, name: d.name, mimeType: d.mimeType, url: d.url })));
        else if (data.action === picker.Action.CANCEL) resolve(null);
      })
      .build()
      .setVisible(true);
  });
}
