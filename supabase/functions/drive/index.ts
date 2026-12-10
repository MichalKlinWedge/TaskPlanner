/**
 * `drive` — Dysk Google, etap G1 (PoC; `docs/DOKUMENTY_GOOGLE_DRIVE.md` §6). Tylko zakres `drive.file`.
 *
 *   POST accounts/start    (użytkownik) → {url} zgody Google (openid, email, drive.file; offline); {redirectTo?, loginHint?}
 *   GET  oauth/callback    (Google)     → wymiana kodu, token odświeżania do Vault, `drive_accounts`
 *   POST accounts/delete   (użytkownik) → {accountId} zatrzymaj kanał, odwołaj token, usuń konto (Vault — wyzwalacz)
 *   POST token             (użytkownik) → {accountId} krótki token dostępu dla Google Picker w przeglądarce
 *                                         (≤ 1 h, tylko `drive.file`; wyjątek zaakceptowany 10.12.2026)
 *   POST files/get         (użytkownik) → {accountId, fileId} metadane pliku tokenem serwera (pyt. 1)
 *   POST files/revisions   (użytkownik) → {accountId, fileId} rewizje (pyt. 4)
 *   POST files/children    (użytkownik) → {accountId, folderId} pliki folderu widoczne dla aplikacji (pyt. 3)
 *   POST files/create      (użytkownik) → {accountId, name, kind: document|spreadsheet|folder, parentId?}
 *   POST changes/start     (użytkownik) → {accountId} punkt startowy `changes.list`
 *   POST changes/list      (użytkownik) → {accountId} zmiany od punktu startowego → dziennik (pyt. 2)
 *   POST changes/watch     (użytkownik) → {accountId, ttlSeconds?} kanał `changes.watch` (wymaga HTTPS)
 *   POST changes/stop      (użytkownik) → {accountId}
 *   POST notify            (Google)     → powiadomienie kanału → `changes.list` → dziennik z czasem dotarcia
 *
 * Dziennik PoC w `drive_accounts.sync_state` (`notifications`, `changes`); bez zapisu w dokumentach (to G2–G3).
 */
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  changeSummary,
  createFile,
  DRIVE_API_BASE,
  DRIVE_FILE_SCOPE,
  DRIVE_FOLDER,
  DRIVE_SCOPES,
  driveId,
  getFile,
  listChanges,
  listChildren,
  listRevisions,
  pushLog,
  startPageToken,
  stopChannel,
  watchChanges,
  type DriveChannel,
} from '../_shared/drive.ts';
import { authorizationUrl, ensureAccessToken, exchangeCode, GoogleError, idTokenEmail, revokeToken, type GoogleSecret } from '../_shared/google.ts';
import { admin, functionsUrl, googleConfig, html, HttpError, json, optionalEnv, requireUser, route, safeEqual, serve } from '../_shared/runtime.ts';

const FN = 'drive';
const cfg = () => googleConfig(`${FN}/oauth/callback`);
const api = () => optionalEnv('DRIVE_API_BASE') ?? DRIVE_API_BASE;

interface DriveAccountRow {
  id: string;
  user_id: string;
  email: string;
  status: string;
  changes_token: string | null;
  channel: DriveChannel | null;
  sync_state: { notifications?: unknown[]; changes?: unknown[] };
}

/** Webhook kanału wymaga publicznego HTTPS; lokalnie (http) — bez kanału, chyba że testy na to pozwalają. */
function webhookUrl(): string | null {
  const url = optionalEnv('DRIVE_WEBHOOK_URL') ?? `${functionsUrl()}/${FN}/notify`;
  return url.startsWith('https://') || optionalEnv('GOOGLE_ALLOW_HTTP_WEBHOOK') === '1' ? url : null;
}

const check = <T>(r: { data: T; error: unknown }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${(r.error as { message?: string }).message ?? r.error}`);
  return r.data;
};

async function readSecret(db: SupabaseClient, accountId: string): Promise<GoogleSecret> {
  const value = check(await db.rpc('drive_secret_get', { p_account: accountId }), 'drive_secret_get') as string | null;
  if (!value) throw new HttpError(409, 'Brak tokenu konta Dysku — połącz konto ponownie');
  return JSON.parse(value) as GoogleSecret;
}

const writeSecret = async (db: SupabaseClient, accountId: string, secret: GoogleSecret) =>
  check(await db.rpc('drive_secret_set', { p_account: accountId, p_secret: JSON.stringify(secret) }), 'drive_secret_set');

/** Token dostępu konta; `minMs` = ile ma jeszcze być ważny (Picker — kilka minut). Odwołany → `revoked`. */
async function accessToken(db: SupabaseClient, account: DriveAccountRow, minMs = 60_000): Promise<{ token: string; expiresAt: number }> {
  let secret = await readSecret(db, account.id);
  if (secret.expiresAt && secret.expiresAt - Date.now() < minMs) secret = { refreshToken: secret.refreshToken };
  try {
    const r = await ensureAccessToken(cfg(), secret);
    if (r.changed) await writeSecret(db, account.id, r.secret);
    return { token: r.token, expiresAt: r.secret.expiresAt ?? Date.now() + 3_000_000 };
  } catch (error) {
    if (error instanceof GoogleError && error.revoked) {
      await db.from('drive_accounts').update({ status: 'revoked', last_error: 'Dostęp odwołany — połącz konto ponownie' }).eq('id', account.id);
      throw new HttpError(409, 'Dostęp do Dysku odwołany — połącz konto ponownie');
    }
    throw error;
  }
}

async function ownAccount(req: Request): Promise<{ account: DriveAccountRow; body: Record<string, unknown> }> {
  const user = await requireUser(req);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.accountId !== 'string') throw new HttpError(400, 'Brak accountId');
  const { data } = await admin().from('drive_accounts').select('*').eq('id', body.accountId).eq('user_id', user.id).maybeSingle();
  if (!data) throw new HttpError(404, 'Nie ma takiego konta Dysku');
  return { account: data as DriveAccountRow, body };
}

/** Błąd Google → odpowiedź z kodem i komunikatem (PoC: widać, co Google odmówił, np. 404 bez dostępu `drive.file`). */
async function google<T>(work: () => Promise<T>): Promise<Response> {
  try {
    return json({ ok: true, result: await work() });
  } catch (error) {
    if (error instanceof GoogleError) return json({ ok: false, status: error.status, reason: error.reason, error: error.message });
    throw error;
  }
}

async function start(req: Request): Promise<Response> {
  const user = await requireUser(req);
  const body = await req.json().catch(() => ({}));
  const state = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const { error } = await admin().from('oauth_states').insert({ state, user_id: user.id, provider: 'drive', redirect_to: body.redirectTo ?? null });
  if (error) throw error;
  return json({ url: authorizationUrl(cfg(), state, body.loginHint, DRIVE_SCOPES) });
}

async function callback(url: URL): Promise<Response> {
  const db = admin();
  const state = url.searchParams.get('state') ?? '';
  const { data: st } = await db.from('oauth_states').delete().eq('state', state).eq('provider', 'drive').select().maybeSingle();
  if (!st || Date.now() - Date.parse(st.created_at) > 15 * 60_000) return html('Link wygasł', 'Zacznij łączenie Dysku od nowa.', 400);
  if (url.searchParams.get('error')) return html('Nie połączono', `Google: ${url.searchParams.get('error')}`, 400);
  const tokens = await exchangeCode(cfg(), url.searchParams.get('code') ?? '');
  const scopes = tokens.scope?.split(' ').filter(Boolean) ?? [];
  if (!scopes.includes(DRIVE_FILE_SCOPE)) return html('Brak dostępu do Dysku', 'Na ekranie zgody Google zaznacz dostęp do plików i spróbuj ponownie.', 400);
  if (!tokens.refresh_token) return html('Nie połączono', 'Google nie zwrócił tokenu odświeżania — spróbuj ponownie.', 400);
  const email = idTokenEmail(tokens.id_token) ?? 'Google';
  const { data: account, error } = await db
    .from('drive_accounts')
    .upsert({ user_id: st.user_id, email, status: 'active', scopes, last_error: null }, { onConflict: 'user_id,email' })
    .select()
    .single();
  if (error) throw error;
  await writeSecret(db, account.id, { refreshToken: tokens.refresh_token, accessToken: tokens.access_token, expiresAt: Date.now() + tokens.expires_in * 1000 });
  if (st.redirect_to) return Response.redirect(`${st.redirect_to}${st.redirect_to.includes('?') ? '&' : '?'}driveAccount=${account.id}`, 302);
  return html('Połączono Dysk Google', `${email}: Task Planner widzi tylko pliki, które sam utworzy albo które wskażesz.`);
}

async function remove(req: Request): Promise<Response> {
  const { account } = await ownAccount(req);
  const db = admin();
  try {
    const secret = await readSecret(db, account.id);
    if (account.channel) {
      const { token } = await accessToken(db, account);
      await stopChannel(api(), token, account.channel);
    }
    await revokeToken(cfg(), secret.refreshToken);
  } catch (error) {
    console.error('odłączenie Dysku', account.id, error);
  }
  check(await db.from('drive_accounts').delete().eq('id', account.id), 'delete');
  return json({ ok: true });
}

async function pickerToken(req: Request): Promise<Response> {
  const { account } = await ownAccount(req);
  // Picker działa do kilku minut — token ważny co najmniej 10 min.
  const t = await accessToken(admin(), account, 10 * 60_000);
  return json({ accessToken: t.token, expiresAt: t.expiresAt, email: account.email });
}

async function fileRoute(req: Request, what: 'get' | 'revisions' | 'children' | 'create'): Promise<Response> {
  const { account, body } = await ownAccount(req);
  const { token } = await accessToken(admin(), account);
  if (what === 'create') {
    const kinds: Record<string, string> = { document: 'application/vnd.google-apps.document', spreadsheet: 'application/vnd.google-apps.spreadsheet', folder: DRIVE_FOLDER };
    const mimeType = kinds[String(body.kind)];
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 255) : '';
    if (!mimeType || !name) throw new HttpError(400, 'Podaj nazwę i rodzaj (document / spreadsheet / folder)');
    const parent = body.parentId === undefined || body.parentId === null ? null : driveId(body.parentId);
    if (body.parentId && !parent) throw new HttpError(400, 'Zły parentId');
    return google(() => createFile(api(), token, { name, mimeType, ...(parent && { parents: [parent] }) }));
  }
  const id = driveId(what === 'children' ? body.folderId : body.fileId);
  if (!id) throw new HttpError(400, what === 'children' ? 'Zły folderId' : 'Zły fileId');
  if (what === 'get') return google(() => getFile(api(), token, id));
  if (what === 'revisions') return google(() => listRevisions(api(), token, id));
  return google(() => listChildren(api(), token, id));
}

/** `changes.list` od zapisanego punktu → dziennik; zwraca zmiany. */
async function pullChanges(db: SupabaseClient, account: DriveAccountRow, token: string, source: string) {
  if (!account.changes_token) throw new HttpError(409, 'Najpierw „changes/start”');
  const r = await listChanges(api(), token, account.changes_token);
  const items = r.changes.map((c) => ({ ...changeSummary(c), seen: new Date().toISOString(), source }));
  const { data } = await db.from('drive_accounts').select('sync_state').eq('id', account.id).single();
  const state = { ...(data?.sync_state ?? {}), changes: pushLog(data?.sync_state?.changes, items) };
  check(await db.from('drive_accounts').update({ changes_token: r.next, sync_state: state }).eq('id', account.id), 'update');
  return { changes: items, next: r.next };
}

async function changesRoute(req: Request, what: 'start' | 'list' | 'watch' | 'stop'): Promise<Response> {
  const { account, body } = await ownAccount(req);
  const db = admin();
  const { token } = await accessToken(db, account);
  if (what === 'start') {
    return google(async () => {
      const pageToken = await startPageToken(api(), token);
      check(await db.from('drive_accounts').update({ changes_token: pageToken }).eq('id', account.id), 'update');
      return { pageToken };
    });
  }
  if (what === 'list') return google(() => pullChanges(db, account, token, 'ręcznie'));
  if (what === 'stop') {
    if (account.channel) await stopChannel(api(), token, account.channel);
    check(await db.from('drive_accounts').update({ channel: null }).eq('id', account.id), 'update');
    return json({ ok: true });
  }
  const address = webhookUrl();
  if (!address) throw new HttpError(409, 'Kanał wymaga publicznego adresu HTTPS funkcji (chmura albo DRIVE_WEBHOOK_URL)');
  if (!account.changes_token) throw new HttpError(409, 'Najpierw „changes/start”');
  return google(async () => {
    if (account.channel) await stopChannel(api(), token, account.channel);
    const ttl = typeof body.ttlSeconds === 'number' ? Math.min(Math.max(body.ttlSeconds, 300), 7 * 86_400) : undefined;
    const channel = await watchChanges(api(), token, account.changes_token!, address, {
      id: crypto.randomUUID(),
      token: crypto.randomUUID().replaceAll('-', ''),
      ttlSeconds: ttl,
    });
    check(await db.from('drive_accounts').update({ channel }).eq('id', account.id), 'update');
    return { channel: { id: channel.id, expiration: new Date(channel.expiration).toISOString() } };
  });
}

async function notify(req: Request): Promise<Response> {
  const channelId = req.headers.get('x-goog-channel-id');
  if (!channelId) return new Response(null, { status: 400 });
  const db = admin();
  const { data } = await db.from('drive_accounts').select('*').eq('channel->>id', channelId).maybeSingle();
  // Nieznany kanał (np. po odłączeniu) — 200, żeby Google nie ponawiał; wygaśnie sam.
  if (!data) return new Response(null, { status: 200 });
  const account = data as DriveAccountRow;
  if (!safeEqual(req.headers.get('x-goog-channel-token'), account.channel?.token)) return new Response(null, { status: 401 });
  const entry = {
    at: new Date().toISOString(),
    state: req.headers.get('x-goog-resource-state'),
    changed: req.headers.get('x-goog-changed'),
    message: req.headers.get('x-goog-message-number'),
  };
  const state = { ...account.sync_state, notifications: pushLog(account.sync_state.notifications, [entry]) };
  check(await db.from('drive_accounts').update({ sync_state: state }).eq('id', account.id), 'update');
  if (entry.state !== 'sync') {
    try {
      const { token } = await accessToken(db, account);
      const r = await pullChanges(db, { ...account, sync_state: state }, token, 'powiadomienie');
      console.log(`drive notify ${account.id}: ${r.changes.length} zmian`);
    } catch (error) {
      console.error('drive notify', account.id, error);
    }
  }
  return new Response(null, { status: 200 });
}

serve(async (req, url) => {
  const path = route(url, FN);
  const m = req.method;
  if (m === 'GET' && path === 'oauth/callback') return callback(url);
  if (m === 'POST' && path === 'notify') return notify(req);
  if (m === 'POST' && path === 'accounts/start') return start(req);
  if (m === 'POST' && path === 'accounts/delete') return remove(req);
  if (m === 'POST' && path === 'token') return pickerToken(req);
  if (m === 'POST' && path === 'files/get') return fileRoute(req, 'get');
  if (m === 'POST' && path === 'files/revisions') return fileRoute(req, 'revisions');
  if (m === 'POST' && path === 'files/children') return fileRoute(req, 'children');
  if (m === 'POST' && path === 'files/create') return fileRoute(req, 'create');
  if (m === 'POST' && path === 'changes/start') return changesRoute(req, 'start');
  if (m === 'POST' && path === 'changes/list') return changesRoute(req, 'list');
  if (m === 'POST' && path === 'changes/watch') return changesRoute(req, 'watch');
  if (m === 'POST' && path === 'changes/stop') return changesRoute(req, 'stop');
  throw new HttpError(404, `Nieznana ścieżka ${m} ${path}`);
});
