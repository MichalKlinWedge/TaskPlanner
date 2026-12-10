/**
 * Dysk Google, etap G0: link Dysku jako dokument projektu — nazwa z adresu („Arkusz Google”), ikona rodzaju pliku
 * Google w wierszu i panelu, nowa wersja z tym samym plikiem Dysku odrzucona, inny link przyjęty.
 */
import { projectFolderId } from '@taskplanner/core';

import { expect, openApp, test } from '../src/fixtures.ts';
import { canvasIds } from '../src/global-setup.ts';

const SHEET = '1AbC-dEf_GhIjKlMnOpQrStUvWxYz0123456789';

test('link Dysku Google w dokumentach projektu', async ({ page, server }) => {
  const folder = projectFolderId(canvasIds(server.userId).list);
  await openApp(page, `#/docs/${folder}`);

  // Link bez nazwy: nazwa z adresu.
  await page.getByRole('button', { name: '🔗 Link' }).click();
  const form = page.getByTestId('doc-add-form');
  await form.getByRole('textbox', { name: 'Adres linku' }).fill(`https://docs.google.com/spreadsheets/u/1/d/${SHEET}/edit?usp=sharing#gid=0`);
  await form.getByRole('button', { name: 'Dodaj' }).click();
  await expect(page.getByText('Dodano „Arkusz Google”')).toBeVisible();

  const panel = page.getByTestId('doc-panel');
  await expect(panel.locator('[title="Arkusz Google"]')).toHaveText('📗');
  const docId = await panel.getAttribute('data-panel-document');
  const row = page.locator(`[data-document-id="${docId}"]`);
  await expect(row.locator('[title="Arkusz Google"]')).toHaveText('📗');
  await expect(row).toContainText('Arkusz Google');

  // Na serwerze: dokument-link z wersją z adresem (bez pliku w Storage).
  await expect
    .poll(async () => (await server.client.from('document_versions').select('url, storage_path, name').eq('document_id', docId!)).data, { timeout: 15_000 })
    .toEqual([{ url: `https://docs.google.com/spreadsheets/u/1/d/${SHEET}/edit?usp=sharing#gid=0`, storage_path: null, name: 'Arkusz Google' }]);

  // Ten sam plik pod innym adresem — odmowa; inny plik — nowa wersja.
  const next = page.getByRole('textbox', { name: 'Adres nowej wersji' });
  await next.fill(`https://docs.google.com/spreadsheets/d/${SHEET}/view`);
  await next.press('Enter');
  await expect(page.getByText(/To ten sam plik na Dysku Google co bieżąca wersja/)).toBeVisible();
  await next.fill(`https://drive.google.com/drive/folders/${SHEET}X`);
  await next.press('Enter');
  await expect(page.getByText('Dodano wersję linku')).toBeVisible();
  await expect(panel.locator('[title="Folder na Dysku Google"]')).toHaveText('📂');
  await expect
    .poll(async () => (await server.client.from('document_versions').select('id').eq('document_id', docId!)).data?.length, { timeout: 15_000 })
    .toBe(2);
});
