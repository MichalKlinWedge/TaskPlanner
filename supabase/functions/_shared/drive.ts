/**
 * Dysk Google (Drive API v3) przez `fetch`, bez SDK — etap G1 (PoC), `docs/DOKUMENTY_GOOGLE_DRIVE.md`.
 * Tylko zakres `drive.file`: aplikacja widzi pliki, które utworzyła albo które użytkownik wskazał w Google
 * Picker. Adres API z parametru (testy podstawiają fałszywy Dysk). Bez Deno — testowane w Node.
 */
import { failure } from './google.ts';

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
/** Osobna zgoda na Dysk (bez kalendarza): adres konta + `drive.file`. */
export const DRIVE_SCOPES = ['openid', 'email', DRIVE_FILE_SCOPE];
export const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';

/** Pola pliku potrzebne dokumentom (wersja = `headRevisionId` / `version`, `md5Checksum` tylko dla zwykłych plików). */
export const DRIVE_FILE_FIELDS =
  'id,name,mimeType,modifiedTime,version,headRevisionId,md5Checksum,size,webViewLink,iconLink,trashed,parents,owners(emailAddress),capabilities(canEdit)';

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  version?: string;
  headRevisionId?: string;
  md5Checksum?: string;
  size?: string;
  webViewLink?: string;
  iconLink?: string;
  trashed?: boolean;
  parents?: string[];
  owners?: { emailAddress?: string }[];
  capabilities?: { canEdit?: boolean };
}

export interface DriveRevision {
  id: string;
  modifiedTime?: string;
  mimeType?: string;
  keepForever?: boolean;
  size?: string;
  md5Checksum?: string;
  lastModifyingUser?: { displayName?: string; emailAddress?: string };
}

export interface DriveChange {
  changeType?: string;
  time?: string;
  removed?: boolean;
  fileId?: string;
  file?: DriveFile;
}

export interface DriveChannel {
  id: string;
  resourceId: string;
  token: string;
  /** ms od epoki */
  expiration: number;
}

/** Folder Google i typy „natywne” (bez `md5Checksum`, eksport zamiast pobrania). */
export const DRIVE_FOLDER = 'application/vnd.google-apps.folder';
export const isGoogleNative = (mime: string) => mime.startsWith('application/vnd.google-apps.');

async function call<T>(base: string, token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...(init.headers ?? {}) },
  });
  if (!res.ok) throw await failure(res, `drive ${path.split('?')[0]}`);
  if (res.status === 204 || res.headers.get('content-length') === '0') return undefined as T;
  return res.json();
}

/** Id pliku / folderu z Pickera albo żądania — litery, cyfry, `-`, `_` (wchodzi do ścieżki i zapytania `q`). */
export function driveId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(value) ? value : null;
}

export const getFile = (base: string, token: string, fileId: string) =>
  call<DriveFile>(base, token, `/files/${fileId}?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}&supportsAllDrives=true`);

export async function listRevisions(base: string, token: string, fileId: string): Promise<DriveRevision[]> {
  const fields = 'revisions(id,modifiedTime,mimeType,keepForever,size,md5Checksum,lastModifyingUser(displayName,emailAddress)),nextPageToken';
  const out: DriveRevision[] = [];
  let page: string | undefined;
  do {
    const q = new URLSearchParams({ fields, pageSize: '200', ...(page && { pageToken: page }) });
    const r = await call<{ revisions?: DriveRevision[]; nextPageToken?: string }>(base, token, `/files/${fileId}/revisions?${q}`);
    out.push(...(r.revisions ?? []));
    page = r.nextPageToken;
  } while (page && out.length < 1000);
  return out;
}

/** Pliki w folderze widoczne dla aplikacji (przy `drive.file` — tylko utworzone przez nią / wskazane). */
export async function listChildren(base: string, token: string, folderId: string): Promise<DriveFile[]> {
  const q = new URLSearchParams({
    q: `'${folderId}' in parents and trashed = false`,
    fields: `files(${DRIVE_FILE_FIELDS}),nextPageToken`,
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  const r = await call<{ files?: DriveFile[] }>(base, token, `/files?${q}`);
  return r.files ?? [];
}

export async function startPageToken(base: string, token: string): Promise<string> {
  const r = await call<{ startPageToken: string }>(base, token, '/changes/startPageToken?supportsAllDrives=true');
  return r.startPageToken;
}

/** Zmiany od `pageToken` (wszystkie strony); zwraca nowy punkt startowy. */
export async function listChanges(base: string, token: string, pageToken: string): Promise<{ changes: DriveChange[]; next: string }> {
  const changes: DriveChange[] = [];
  let page = pageToken;
  for (let i = 0; i < 20; i++) {
    const q = new URLSearchParams({
      pageToken: page,
      fields: `changes(changeType,time,removed,fileId,file(${DRIVE_FILE_FIELDS})),nextPageToken,newStartPageToken`,
      pageSize: '100',
      includeRemoved: 'true',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const r = await call<{ changes?: DriveChange[]; nextPageToken?: string; newStartPageToken?: string }>(base, token, `/changes?${q}`);
    changes.push(...(r.changes ?? []));
    if (r.newStartPageToken) return { changes, next: r.newStartPageToken };
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  return { changes, next: page };
}

/** Kanał `changes.watch` (maks. tydzień; bez automatycznego odnawiania — USLUGI.md). */
export async function watchChanges(base: string, token: string, pageToken: string, address: string, channel: { id: string; token: string; ttlSeconds?: number }): Promise<DriveChannel> {
  const expiration = Date.now() + (channel.ttlSeconds ?? 7 * 86_400) * 1000;
  const q = new URLSearchParams({ pageToken, supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' });
  const r = await call<{ id: string; resourceId: string; expiration?: string }>(base, token, `/changes/watch?${q}`, {
    method: 'POST',
    body: JSON.stringify({ id: channel.id, type: 'web_hook', address, token: channel.token, expiration }),
  });
  return { id: r.id, resourceId: r.resourceId, token: channel.token, expiration: Number(r.expiration ?? expiration) };
}

export async function stopChannel(base: string, token: string, channel: Pick<DriveChannel, 'id' | 'resourceId'>): Promise<void> {
  // Kanał wygasł albo już zatrzymany — 404 nie jest błędem.
  try {
    await call(base, token, '/channels/stop', { method: 'POST', body: JSON.stringify({ id: channel.id, resourceId: channel.resourceId }) });
  } catch (error) {
    if ((error as { status?: number }).status !== 404) throw error;
  }
}

/** Nowy plik / folder utworzony przez aplikację (przy `drive.file` od razu dostępny). */
export const createFile = (base: string, token: string, meta: { name: string; mimeType: string; parents?: string[] }) =>
  call<DriveFile>(base, token, `/files?fields=${encodeURIComponent(DRIVE_FILE_FIELDS)}&supportsAllDrives=true`, { method: 'POST', body: JSON.stringify(meta) });

/** Skrót zmiany do dziennika PoC (bez treści, tylko to, co potrzebne do odpowiedzi na pytania). */
export function changeSummary(c: DriveChange) {
  return {
    at: c.time ?? null,
    fileId: c.fileId ?? c.file?.id ?? null,
    name: c.file?.name ?? null,
    mime: c.file?.mimeType ?? null,
    removed: !!c.removed,
    trashed: !!c.file?.trashed,
    version: c.file?.version ?? null,
    head: c.file?.headRevisionId ?? null,
    modified: c.file?.modifiedTime ?? null,
  };
}

/** Dziennik PoC: najnowsze na początku, najwyżej `limit` wpisów. */
export function pushLog<T>(list: readonly T[] | undefined, items: readonly T[], limit = 50): T[] {
  return [...items.slice().reverse(), ...(list ?? [])].slice(0, limit);
}
