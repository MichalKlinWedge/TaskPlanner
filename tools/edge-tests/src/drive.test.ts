import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  changeSummary,
  DRIVE_FILE_SCOPE,
  DRIVE_SCOPES,
  driveId,
  getFile,
  listChanges,
  listChildren,
  pushLog,
  stopChannel,
  watchChanges,
} from '../../../supabase/functions/_shared/drive.ts';
import { authorizationUrl, GOOGLE_DEFAULTS, GoogleError } from '../../../supabase/functions/_shared/google.ts';

const BASE = 'https://drive.test/drive/v3';
const ID = '1AbC-dEf_GhIjKlMnOpQr';

type Call = { url: URL; init: RequestInit };
function fakeFetch(responses: Array<{ status?: number; body?: unknown }>): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    calls.push({ url: new URL(url), init });
    const r = responses.shift() ?? { status: 500, body: { error: { message: 'brak odpowiedzi' } } };
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Dysk Google', () => {
  it('zgoda tylko na drive.file (bez kalendarza i pełnego Dysku)', () => {
    const cfg = { clientId: 'cid', clientSecret: 'cs', redirectUri: 'https://x.supabase.co/functions/v1/drive/oauth/callback', ...GOOGLE_DEFAULTS };
    const scopes = new URL(authorizationUrl(cfg, 's', undefined, DRIVE_SCOPES)).searchParams.get('scope')!.split(' ');
    expect(scopes).toEqual(['openid', 'email', DRIVE_FILE_SCOPE]);
    expect(scopes.join(' ')).not.toMatch(/calendar|auth\/drive(\s|$)|drive\.readonly/);
  });

  it('id pliku: tylko bezpieczne znaki (trafia do ścieżki i zapytania q)', () => {
    expect(driveId(ID)).toBe(ID);
    expect(driveId("abc' or 1=1 or 'x")).toBeNull();
    expect(driveId('../../files')).toBeNull();
    expect(driveId('krotki')).toBeNull();
    expect(driveId(42)).toBeNull();
  });

  it('metadane pliku z tokenem w nagłówku, błąd → GoogleError ze statusem', async () => {
    const calls = fakeFetch([{ body: { id: ID, name: 'Budżet', mimeType: 'application/vnd.google-apps.spreadsheet' } }, { status: 404, body: { error: { message: 'File not found', errors: [{ reason: 'notFound' }] } } }]);
    expect(await getFile(BASE, 'tok', ID)).toMatchObject({ name: 'Budżet' });
    expect(calls[0]!.url.pathname).toBe(`/drive/v3/files/${ID}`);
    expect(calls[0]!.url.searchParams.get('fields')).toContain('headRevisionId');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok');
    const error = await getFile(BASE, 'tok', ID).catch((e) => e);
    expect(error).toBeInstanceOf(GoogleError);
    expect(error).toMatchObject({ status: 404, reason: 'notFound' });
  });

  it('pliki folderu: zapytanie po rodzicu bez kosza', async () => {
    const calls = fakeFetch([{ body: { files: [{ id: 'x', name: 'a', mimeType: 'text/plain' }] } }]);
    expect(await listChildren(BASE, 't', ID)).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('q')).toBe(`'${ID}' in parents and trashed = false`);
  });

  it('zmiany: kolejne strony aż do newStartPageToken', async () => {
    const calls = fakeFetch([
      { body: { changes: [{ fileId: 'a', time: '2026-12-10T10:00:00Z' }], nextPageToken: 'p2' } },
      { body: { changes: [{ fileId: 'b', removed: true }], newStartPageToken: 'n9' } },
    ]);
    const r = await listChanges(BASE, 't', 'p1');
    expect(r).toEqual({ changes: [{ fileId: 'a', time: '2026-12-10T10:00:00Z' }, { fileId: 'b', removed: true }], next: 'n9' });
    expect(calls.map((c) => c.url.searchParams.get('pageToken'))).toEqual(['p1', 'p2']);
  });

  it('kanał zmian: adres, token kanału i wygaśnięcie', async () => {
    const calls = fakeFetch([{ body: { id: 'ch', resourceId: 'res', expiration: '1765400000000' } }]);
    const ch = await watchChanges(BASE, 't', 'p1', 'https://x/functions/v1/drive/notify', { id: 'ch', token: 'sekret', ttlSeconds: 3600 });
    expect(ch).toEqual({ id: 'ch', resourceId: 'res', token: 'sekret', expiration: 1765400000000 });
    const sent = JSON.parse(String(calls[0]!.init.body));
    expect(sent).toMatchObject({ id: 'ch', type: 'web_hook', address: 'https://x/functions/v1/drive/notify', token: 'sekret' });
    expect(calls[0]!.url.searchParams.get('pageToken')).toBe('p1');
  });

  it('zatrzymanie wygasłego kanału (404) nie jest błędem', async () => {
    fakeFetch([{ status: 404, body: { error: { message: 'Channel not found' } } }, { status: 403, body: { error: { message: 'Forbidden' } } }]);
    await expect(stopChannel(BASE, 't', { id: 'a', resourceId: 'b' })).resolves.toBeUndefined();
    await expect(stopChannel(BASE, 't', { id: 'a', resourceId: 'b' })).rejects.toBeInstanceOf(GoogleError);
  });

  it('dziennik PoC: skrót zmiany, najnowsze na początku, limit', () => {
    expect(changeSummary({ fileId: 'a', time: 't', file: { id: 'a', name: 'n', mimeType: 'm', version: '7', headRevisionId: 'r', trashed: true } })).toEqual({
      at: 't',
      fileId: 'a',
      name: 'n',
      mime: 'm',
      removed: false,
      trashed: true,
      version: '7',
      head: 'r',
      modified: null,
    });
    expect(pushLog([3, 2, 1], [4, 5], 4)).toEqual([5, 4, 3, 2]);
  });
});
