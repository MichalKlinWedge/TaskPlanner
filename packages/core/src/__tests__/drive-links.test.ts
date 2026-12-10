import { describe, expect, it } from 'vitest';

import { linkName, linkPreviewOps } from '../attachments.ts';
import { documentDriveLinks, driveVersionProblem, type DocItem, type DocVersion } from '../documents.ts';
import { driveLink, drivePreviewTitle, sameDriveFile } from '../drive-links.ts';

const ID = '1AbC-dEf_GhIjKlMnOpQrStUvWxYz0123456789';

describe('driveLink', () => {
  it.each([
    [`https://docs.google.com/document/d/${ID}/edit?usp=sharing`, 'document'],
    [`https://docs.google.com/spreadsheets/d/${ID}/edit#gid=0`, 'spreadsheet'],
    [`https://docs.google.com/spreadsheets/u/1/d/${ID}/edit?usp=drivesdk`, 'spreadsheet'],
    [`https://docs.google.com/a/firma.pl/presentation/d/${ID}/edit`, 'presentation'],
    [`https://docs.google.com/forms/d/${ID}/edit`, 'form'],
    [`https://docs.google.com/forms/d/e/${ID}/viewform`, 'form'],
    [`https://docs.google.com/drawings/d/${ID}/edit`, 'drawing'],
    [`https://drive.google.com/file/d/${ID}/view?usp=drive_link`, 'file'],
    [`https://drive.google.com/open?id=${ID}`, 'file'],
    [`https://drive.google.com/uc?id=${ID}&export=download`, 'file'],
    [`https://drive.google.com/drive/folders/${ID}`, 'folder'],
    [`https://drive.google.com/drive/u/0/folders/${ID}?usp=sharing`, 'folder'],
  ])('%s → %s', (url, type) => {
    expect(driveLink(url)).toEqual({ type, id: ID });
  });

  it.each([
    'https://docs.google.com/',
    'https://docs.google.com/document/u/0/',
    'https://drive.google.com/drive/my-drive',
    'https://drive.google.com/drive/folders/krotki',
    `https://example.com/document/d/${ID}/edit`,
    `ftp://docs.google.com/document/d/${ID}`,
    'nie adres',
    null,
  ])('nie Dysk: %s', (url) => {
    expect(driveLink(url)).toBeNull();
  });

  it('ten sam plik pod różnymi adresami', () => {
    expect(sameDriveFile(`https://docs.google.com/document/d/${ID}/edit`, `https://docs.google.com/document/u/1/d/${ID}/view?usp=sharing`)).toBe(true);
    expect(sameDriveFile(`https://docs.google.com/document/d/${ID}/edit`, `https://docs.google.com/document/d/${ID}x/edit`)).toBe(false);
    expect(sameDriveFile('https://a.pl/x', 'https://a.pl/x')).toBe(false);
  });
});

describe('nazwy i tytuły linków Dysku', () => {
  it('linkName = rodzaj pliku Google', () => {
    expect(linkName(`https://docs.google.com/spreadsheets/d/${ID}/edit`)).toBe('Arkusz Google');
    expect(linkName(`https://drive.google.com/drive/folders/${ID}`)).toBe('Folder na Dysku Google');
    expect(linkName('https://www.onet.pl/')).toBe('onet.pl');
  });

  it('tytuł strony bez dopisku, strona logowania pominięta', () => {
    const url = `https://docs.google.com/spreadsheets/d/${ID}/edit`;
    expect(drivePreviewTitle(url, 'Budżet 2027 - Arkusze Google')).toBe('Budżet 2027');
    expect(drivePreviewTitle(url, 'Budżet 2027 – Google Sheets')).toBe('Budżet 2027');
    expect(drivePreviewTitle(url, 'Google Sheets: Sign-in')).toBeNull();
    expect(drivePreviewTitle(url, 'Arkusze Google: zaloguj się')).toBeNull();
    expect(drivePreviewTitle(url, 'Google Drive: Sign-in')).toBeNull();
    expect(drivePreviewTitle(url, 'Arkusze Google')).toBeNull();
    expect(drivePreviewTitle('https://blog.pl/x', 'Wpis - Google Docs')).toBe('Wpis - Google Docs');
  });

  it('podgląd prywatnego pliku nie zmienia nazwy ani tytułu zadania', () => {
    const url = `https://docs.google.com/document/d/${ID}/edit`;
    const ops = linkPreviewOps({ id: 'a', url }, { id: 't', title: url }, { title: 'Google Docs: Sign-in', description: null, image: null, siteName: null } as never);
    expect(ops).toEqual([{ table: 'attachments', id: 'a', patch: { preview: expect.anything() } }]);
    const named = linkPreviewOps({ id: 'a', url }, { id: 't', title: url }, { title: 'Umowa - Dokumenty Google', description: null, image: null, siteName: null } as never);
    expect(named.at(-1)).toEqual({ table: 'tasks', id: 't', patch: { title: 'Umowa' } });
  });
});

const doc = (id: string, kind: DocItem['kind'], currentVersionId: string | null = null) => ({ id, kind, currentVersionId }) as DocItem;
const version = (id: string, documentId: string, url: string | null, uploadedAt: string, deletedAt: string | null = null) => ({ id, documentId, url, uploadedAt, deletedAt }) as DocVersion;

describe('dokumenty-linki Dysku', () => {
  const sheet = `https://docs.google.com/spreadsheets/d/${ID}/edit`;
  const folder = `https://drive.google.com/drive/folders/${ID}`;

  it('bieżąca wersja decyduje o rodzaju', () => {
    const versions = [
      version('v1', 'd1', 'https://a.pl/x', '2026-12-01T10:00:00Z'),
      version('v2', 'd1', sheet, '2026-12-02T10:00:00Z'),
      version('v3', 'd2', folder, '2026-12-02T10:00:00Z'),
      version('v4', 'd2', sheet, '2026-12-03T10:00:00Z', '2026-12-04T10:00:00Z'),
      version('v5', 'd3', sheet, '2026-12-02T10:00:00Z'),
      version('v6', 'd4', sheet, '2026-12-02T10:00:00Z'),
      version('v7', 'd4', 'https://a.pl/y', '2026-12-03T10:00:00Z'),
    ];
    const links = documentDriveLinks([doc('d1', 'link'), doc('d2', 'link'), doc('d3', 'file'), doc('d4', 'link', 'v6')], versions);
    expect(links.get('d1')?.type).toBe('spreadsheet');
    expect(links.get('d2')?.type).toBe('folder');
    expect(links.has('d3')).toBe(false);
    expect(links.get('d4')?.type).toBe('spreadsheet');
  });

  it('nowa wersja z tym samym plikiem Dysku jest odrzucana', () => {
    const versions = [version('v1', 'd1', sheet, '2026-12-01T10:00:00Z')];
    expect(driveVersionProblem(doc('d1', 'link'), versions, `https://docs.google.com/spreadsheets/u/0/d/${ID}/view`)).toMatch(/ten sam plik/);
    expect(driveVersionProblem(doc('d1', 'link'), versions, folder.replace(ID, `${ID}Z`))).toBeNull();
  });
});
