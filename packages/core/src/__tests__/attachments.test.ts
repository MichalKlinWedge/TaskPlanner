import { describe, expect, it } from 'vitest';

import {
  appendAttachments,
  attachmentInsertEdit,
  attachmentMarkdown,
  attachmentPath,
  attachmentRefId,
  attachmentView,
  descriptionAttachmentIds,
  fileAttachmentPatch,
  fileProblem,
  findUrl,
  isUrlOnly,
  linkName,
  linkPreviewOps,
  normalizePreview,
  sharedText,
  storageFileName,
  withLinkOps,
} from '../attachments.ts';
import { formatBytes } from '../format.ts';
import { AttachmentRow } from '../schemas/model.ts';

describe('adresy w tekście', () => {
  it('pierwszy adres bez interpunkcji końca zdania', () => {
    expect(findUrl('Przeczytać https://blog.pl/post-o-czyms, jutro')).toBe('https://blog.pl/post-o-czyms');
    expect(findUrl('(zob. https://pl.wikipedia.org/wiki/Kot_(ujednoznacznienie))')).toBe('https://pl.wikipedia.org/wiki/Kot_(ujednoznacznienie)');
    expect(findUrl('https://example.com/a#sekcja?x=1&y=!2')).toBe('https://example.com/a#sekcja?x=1&y=!2');
    expect(findUrl('bez adresu, ftp://x.pl i mailto:a@b.pl')).toBeNull();
    expect(isUrlOnly(' https://x.com/user/status/123 ')).toBe(true);
    expect(isUrlOnly('Przeczytać https://x.com')).toBe(false);
  });

  it('nazwa linku bez podglądu', () => {
    expect(linkName('https://www.onet.pl/')).toBe('onet.pl');
    expect(linkName('https://blog.pl/zielono%C5%9B%C4%87/wpis')).toBe('blog.pl/zieloność/wpis');
    expect(linkName(`https://a.pl/${'x'.repeat(200)}`)).toHaveLength(80);
  });
});

describe('pliki', () => {
  it('bezpieczna nazwa w kluczu Storage i ścieżka z folderem użytkownika i zadania', () => {
    expect(storageFileName('Zażółć gęślą jaźń (skan) #2.PDF')).toBe('Zazolc-gesla-jazn-skan-2.pdf');
    expect(storageFileName('.env')).toBe('env');
    expect(storageFileName('???')).toBe('plik');
    expect(storageFileName(`${'a'.repeat(300)}.jpeg`)).toHaveLength(100);
    expect(attachmentPath('u1', 't1', 'a1', 'Zdjęcie 1.jpg')).toBe('u1/t1/a1-Zdjecie-1.jpg');
  });

  it('rodzaj podglądu, limit 25 MB i rozmiar po polsku', () => {
    expect(attachmentView('image/jpeg')).toBe('image');
    expect(attachmentView('application/pdf')).toBe('pdf');
    expect(attachmentView('application/zip')).toBe('other');
    expect(fileProblem({ name: 'film.mp4', mime: 'video/mp4', size: 26 * 1024 * 1024 })).toMatch('25 MB');
    expect(fileProblem({ name: 'a.txt', mime: 'text/plain', size: 10 })).toBeNull();
    expect([830, 12_300, 3_565_158].map(formatBytes)).toEqual(['830 B', '12 kB', '3,4 MB']);
  });

  it('wiersz pliku przechodzi schemat `attachments`', () => {
    const patch = fileAttachmentPatch({ taskId: '01900000-0000-7000-8000-000000000001', storagePath: 'u/t/a-x.pdf', name: 'x.pdf', mime: 'application/pdf', size: 1000 });
    const { deleted_at: _, ...row } = patch;
    expect(AttachmentRow.safeParse({ id: '01900000-0000-7000-8000-000000000002', ...row }).success).toBe(true);
  });
});

describe('link → zadanie', () => {
  const created = () => ({ taskId: 't1', ops: [{ table: 'tasks' as const, id: 't1', patch: { title: 'x', source: { kind: 'quick_add', text: 'x' } } }] });

  it('szybkie dodawanie z adresem dokłada załącznik, źródło zostaje', () => {
    const ops = withLinkOps(created(), { title: 'Przeczytać https://blog.pl/a', newId: () => 'a1' });
    expect(ops).toHaveLength(2);
    expect(ops[0]!.patch.source).toEqual({ kind: 'quick_add', text: 'x' });
    expect(ops[1]).toMatchObject({ table: 'attachments', id: 'a1', patch: { task_id: 't1', kind: 'link', url: 'https://blog.pl/a', name: 'blog.pl/a', preview: null } });
    expect(withLinkOps(created(), { title: 'Bez adresu' })).toHaveLength(1);
  });

  it('udostępnienie zapisuje źródło `link`', () => {
    const ops = withLinkOps(created(), { title: 'https://x.pl/a', url: 'https://x.pl/a', shared: true, newId: () => 'a1' });
    expect(ops[0]!.patch.source).toEqual({ kind: 'link', url: 'https://x.pl/a' });
    const titled = withLinkOps(created(), { title: 'Artykuł o kotach', url: 'https://x.pl/a', shared: true });
    expect(titled[0]!.patch.source).toEqual({ kind: 'link', url: 'https://x.pl/a', title: 'Artykuł o kotach' });
  });

  it('tekst udostępnienia: adres z `text` (Chrome na Androidzie), tytuł strony bez powtórzeń', () => {
    expect(sharedText({ title: 'Artykuł', text: 'https://x.pl/a' })).toEqual({ text: 'Artykuł', url: 'https://x.pl/a' });
    expect(sharedText({ title: '', text: 'Zobacz to https://x.pl/a', url: '' })).toEqual({ text: 'Zobacz to', url: 'https://x.pl/a' });
    expect(sharedText({ url: 'https://x.pl/a' })).toEqual({ text: 'https://x.pl/a', url: 'https://x.pl/a' });
    expect(sharedText({ title: 'Notatka', text: 'Notatka' })).toEqual({ text: 'Notatka', url: null });
  });

  it('podgląd strony uzupełnia tytuł zadania tylko, gdy to wciąż sam adres', () => {
    const preview = normalizePreview({ title: '  Kot\n domowy ', siteName: 'Wikipedia', image: 'javascript:alert(1)', icon: 'https://pl.wikipedia.org/favicon.ico', extra: 1 });
    expect(preview).toEqual({ title: 'Kot domowy', siteName: 'Wikipedia', icon: 'https://pl.wikipedia.org/favicon.ico' });
    const att = { id: 'a1', url: 'https://pl.wikipedia.org/wiki/Kot' };
    expect(linkPreviewOps(att, { id: 't1', title: 'https://pl.wikipedia.org/wiki/Kot' }, preview)).toEqual([
      { table: 'attachments', id: 'a1', patch: { preview, name: 'Kot domowy' } },
      { table: 'tasks', id: 't1', patch: { title: 'Kot domowy' } },
    ]);
    expect(linkPreviewOps(att, { id: 't1', title: 'Poczytać o kotach' }, preview)).toHaveLength(1);
    expect(linkPreviewOps(att, null, {})).toEqual([{ table: 'attachments', id: 'a1', patch: { preview: {} } }]);
  });
});

describe('pliki w opisie (Ctrl+V / upuszczenie)', () => {
  const A = '0190a000-0000-7000-8000-00000000000a';
  const B = '0190a000-0000-7000-8000-00000000000b';
  const png = { id: A, name: 'image.png', mime: 'image/png' };
  const pdf = { id: B, name: 'Umowa [wersja 2].pdf', mime: 'application/pdf' };
  const pdfRef = `[Umowa \\[wersja 2\\].pdf](attachment:${B})`;

  it('obraz = `![nazwa bez rozszerzenia]`, inny plik = link z nazwą (nawiasy uciekają)', () => {
    expect(attachmentMarkdown(png)).toBe(`![image](attachment:${A})`);
    expect(attachmentMarkdown(pdf)).toBe(pdfRef);
    expect(attachmentMarkdown({ id: A, name: '.png', mime: 'image/png' })).toBe(`![.png](attachment:${A})`);
    expect(attachmentMarkdown({ id: A, name: 'zrzut\nekranu.webp', mime: 'image/webp' })).toBe(`![zrzut ekranu](attachment:${A})`);
  });

  it('id z adresu i z tekstu', () => {
    expect(attachmentRefId(`attachment:${A.toUpperCase()}`)).toBe(A);
    expect(attachmentRefId('attachment:abc')).toBeNull();
    expect(attachmentRefId(`https://x.pl/attachment:${A}`)).toBeNull();
    expect(attachmentRefId(null)).toBeNull();
    expect(descriptionAttachmentIds(`a ![x](attachment:${A}) [y](attachment:${B}) ![z](attachment:${A}) attachment:${B}`)).toEqual([A, B]);
    expect(descriptionAttachmentIds(null)).toEqual([]);
  });

  it('wstawienie w miejscu kursora: każdy plik w osobnej linii, nie skleja się z tekstem', () => {
    const one = `![image](attachment:${A})`;
    const two = `${one}\n${pdfRef}`;
    expect(attachmentInsertEdit('', 0, 0, [png])).toEqual({ from: 0, to: 0, insert: one, selStart: one.length, selEnd: one.length });
    expect(attachmentInsertEdit('ab\n', 3, 3, [png, pdf])).toEqual({ from: 3, to: 3, insert: two, selStart: 3 + two.length, selEnd: 3 + two.length });
    // W środku słowa, zaznaczenie zastąpione.
    expect(attachmentInsertEdit('abcd', 1, 3, [png])).toEqual({ from: 1, to: 3, insert: `\n${one}\n`, selStart: 2 + one.length, selEnd: 2 + one.length });
    expect(attachmentInsertEdit('abc', 0, 0, [])).toMatchObject({ insert: '' });
  });

  it('dopisanie na końcu opisu (upuszczenie w podglądzie)', () => {
    expect(appendAttachments('', [png])).toBe(`![image](attachment:${A})`);
    expect(appendAttachments('Opis\n\n', [png])).toBe(`Opis\n\n![image](attachment:${A})`);
  });
});
