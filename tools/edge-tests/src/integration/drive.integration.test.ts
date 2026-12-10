/**
 * Dysk Google, etap G1 (PoC): OAuth z samym `drive.file` → Vault → token dla Pickera → pliki tokenem serwera
 * (dostęp tylko do wskazanych) → `changes` + kanał i webhook → odłączenie. Fałszywy Dysk w `fake-services.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FakeServices } from './fake-services.ts';
import { adminClient, createUser, fn, sql, type TestUser } from './helpers.ts';

const fake = new FakeServices();
const db = adminClient();
const SHEET = 'arkusz00000000000001';
const HIDDEN = 'ukryty00000000000002';
const FOLDER = 'folder00000000000003';
const INSIDE = 'wsrodku0000000000004';

beforeAll(async () => {
  await fake.start();
  fake.email = 'dysk@gmail.com';
  fake.driveFile({ id: SHEET, name: 'Budżet', mimeType: 'application/vnd.google-apps.spreadsheet' });
  fake.driveFile({ id: HIDDEN, name: 'Prywatne', mimeType: 'application/pdf' }, false);
  fake.driveFile({ id: FOLDER, name: 'Projekt', mimeType: 'application/vnd.google-apps.folder' });
  // Plik w wybranym folderze, którego użytkownik nie wskazał — przy `drive.file` niewidoczny.
  fake.driveFile({ id: INSIDE, name: 'Stary.pdf', mimeType: 'application/pdf', parents: [FOLDER] }, false);
});

afterAll(() => fake.stop());

const post = async (user: TestUser, path: string, body: Record<string, unknown>) => {
  const res = await fn(`drive/${path}`, { jwt: user.jwt, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

describe('Dysk Google (G1)', () => {
  let user: TestUser;
  let accountId: string;

  it('OAuth: zgoda tylko na drive.file → konto, token odświeżania w Vault, powrót do aplikacji', async () => {
    user = await createUser('drive');
    const start = await post(user, 'accounts/start', { redirectTo: 'http://localhost:3000/dev/drive' });
    expect(start.status).toBe(200);
    const consent = new URL(start.body.url);
    expect(consent.searchParams.get('scope')).toBe('openid email https://www.googleapis.com/auth/drive.file');
    expect(consent.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:54521/functions/v1/drive/oauth/callback');

    const cb = await fetch(`${consent.searchParams.get('redirect_uri')}?code=drive-code&state=${consent.searchParams.get('state')}`, { redirect: 'manual' });
    expect(cb.status, await cb.text()).toBe(302);
    const back = new URL(cb.headers.get('location')!);
    expect(back.pathname).toBe('/dev/drive');
    accountId = back.searchParams.get('driveAccount')!;

    const { data } = await user.client.from('drive_accounts').select('id, email, status, scopes').single();
    expect(data).toMatchObject({ id: accountId, email: 'dysk@gmail.com', status: 'active' });
    expect(data!.scopes).toContain('https://www.googleapis.com/auth/drive.file');
    expect(sql(`select count(*) from vault.secrets where name = 'drive_account:${accountId}'`)).toBe('1');
  });

  it('zgoda bez Dysku (kod z zakresami kalendarza) → odmowa, ten sam state drugi raz → wygasły', async () => {
    const other = await createUser('drive-bez');
    const { body } = await post(other, 'accounts/start', {});
    const u = new URL(body.url);
    const cb = await fetch(`${u.searchParams.get('redirect_uri')}?code=good-code&state=${u.searchParams.get('state')}`);
    expect(cb.status).toBe(400);
    expect(await cb.text()).toContain('Brak dostępu do Dysku');
    const again = await fetch(`${u.searchParams.get('redirect_uri')}?code=drive-code&state=${u.searchParams.get('state')}`);
    expect(again.status).toBe(400);
    expect((await other.client.from('drive_accounts').select('id')).data).toEqual([]);
  });

  it('token dla Pickera tylko dla właściciela konta', async () => {
    const t = await post(user, 'token', { accountId });
    expect(t.status).toBe(200);
    expect(t.body.accessToken).toMatch(/^at-/);
    expect(t.body.expiresAt).toBeGreaterThan(Date.now() + 9 * 60_000);
    const stranger = await createUser('drive-obcy');
    expect((await post(stranger, 'token', { accountId })).status).toBe(404);
    expect((await fn('drive/token', { body: JSON.stringify({ accountId }) })).status).toBe(401);
  });

  it('pliki tokenem serwera: wskazany widoczny, inny 404, folder bez niewskazanych plików, rewizje', async () => {
    const got = await post(user, 'files/get', { accountId, fileId: SHEET });
    expect(got.body).toMatchObject({ ok: true, result: { id: SHEET, name: 'Budżet', version: '1' } });
    const hidden = await post(user, 'files/get', { accountId, fileId: HIDDEN });
    expect(hidden.body).toMatchObject({ ok: false, status: 404, reason: 'notFound' });
    expect((await post(user, 'files/children', { accountId, folderId: FOLDER })).body).toEqual({ ok: true, result: [] });
    expect((await post(user, 'files/get', { accountId, fileId: "x' or '1'='1" })).status).toBe(400);

    fake.driveEdit(SHEET);
    const revs = await post(user, 'files/revisions', { accountId, fileId: SHEET });
    expect(revs.body.result).toHaveLength(2);
  });

  it('nowy plik aplikacji w folderze jest od razu widoczny', async () => {
    const made = await post(user, 'files/create', { accountId, name: 'Protokół', kind: 'document', parentId: FOLDER });
    expect(made.body).toMatchObject({ ok: true, result: { name: 'Protokół', mimeType: 'application/vnd.google-apps.document' } });
    const children = await post(user, 'files/children', { accountId, folderId: FOLDER });
    expect(children.body.result.map((f: { name: string }) => f.name)).toEqual(['Protokół']);
    expect((await post(user, 'files/create', { accountId, name: 'X', kind: 'exe' })).status).toBe(400);
  });

  it('zmiany: start → edycja → lista tylko dostępnych plików, dziennik w sync_state', async () => {
    expect((await post(user, 'changes/list', { accountId })).status).toBe(409);
    const start = await post(user, 'changes/start', { accountId });
    expect(start.body.ok).toBe(true);
    fake.driveEdit(SHEET);
    fake.driveEdit(HIDDEN);
    const list = await post(user, 'changes/list', { accountId });
    expect(list.body.result.changes.map((c: { fileId: string }) => c.fileId)).toEqual([SHEET]);
    expect(list.body.result.changes[0]).toMatchObject({ version: '3', source: 'ręcznie' });
    const { data } = await user.client.from('drive_accounts').select('sync_state, changes_token').single();
    expect(data!.sync_state.changes[0]).toMatchObject({ fileId: SHEET });
    expect(data!.changes_token).toBe(list.body.result.next);
    expect((await post(user, 'changes/list', { accountId })).body.result.changes).toEqual([]);
  });

  it('kanał: watch → webhook (zły token 401, sync, zmiana → changes.list) → stop', async () => {
    const watch = await post(user, 'changes/watch', { accountId, ttlSeconds: 3600 });
    expect(watch.body.ok, JSON.stringify(watch.body)).toBe(true);
    const ch = fake.drive.channels.at(-1)!;
    expect(ch.address).toBe('http://127.0.0.1:54521/functions/v1/drive/notify');
    const hook = (state: string, token = ch.token) =>
      fetch(ch.address, { method: 'POST', headers: { 'x-goog-channel-id': ch.id, 'x-goog-channel-token': token, 'x-goog-resource-state': state, 'x-goog-message-number': '1' } });
    expect((await hook('change', 'zly')).status).toBe(401);
    expect((await fetch(ch.address, { method: 'POST', headers: { 'x-goog-channel-id': crypto.randomUUID() } })).status).toBe(200);
    expect((await hook('sync')).status).toBe(200);
    fake.driveEdit(SHEET);
    expect((await hook('change')).status).toBe(200);
    const { data } = await user.client.from('drive_accounts').select('sync_state').single();
    expect(data!.sync_state.notifications.map((n: { state: string }) => n.state)).toEqual(['change', 'sync']);
    expect(data!.sync_state.changes[0]).toMatchObject({ fileId: SHEET, version: '4', source: 'powiadomienie' });

    expect((await post(user, 'changes/stop', { accountId })).body).toEqual({ ok: true });
    expect(fake.drive.stopped).toContain(ch.id);
  });

  it('odłączenie: odwołany token, wiersz i sekret usunięte', async () => {
    const revokes = fake.counts.revoke;
    expect((await post(user, 'accounts/delete', { accountId })).body).toEqual({ ok: true });
    expect(fake.counts.revoke).toBe(revokes + 1);
    expect((await user.client.from('drive_accounts').select('id')).data).toEqual([]);
    expect(sql(`select count(*) from vault.secrets where name = 'drive_account:${accountId}'`)).toBe('0');
  });
});
