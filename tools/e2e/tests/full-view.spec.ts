/** „⛶ Pełny ekran” widoków zbiorczych i widoku tagu (`full-view.tsx`; lista — `list-full.spec.ts`). */
import type { Page } from '@playwright/test';

import { expect, openApp, taskRow, test, unique } from '../src/fixtures.ts';

// Zadania na dziś do kosza — kalendarz innych testów schowałby swoje pod „+więcej”.
test.afterEach(async ({ server }) => {
  const { error } = await server.client.from('tasks').update({ deleted_at: new Date().toISOString() }).eq('created_by', server.userId).or(['Pełny widok', 'Z tagiem'].map((t) => `title.like.${t} *`).join(','));
  expect(error).toBeNull();
});

/** Warstwa na całe okno, pasek boczny pod nią, nagłówek widoku widoczny. */
async function expectFull(page: Page, heading: string | RegExp) {
  const view = page.getByTestId('full-view');
  await expect(view).toHaveAttribute('data-full', 'true');
  await expect(page.getByTestId('view-full')).toHaveText('✕ Zamknij pełny ekran');
  const size = page.viewportSize()!;
  expect(await view.boundingBox()).toMatchObject({ x: 0, y: 0, width: size.width, height: size.height });
  expect(await page.evaluate((y) => !!document.elementFromPoint(5, y)?.closest('[data-testid="full-view"]'), size.height / 2)).toBe(true);
  await expect(view.getByRole('heading', { name: heading, level: 1 })).toBeVisible();
}

test('„Dziś” na pełnym ekranie: dodawanie działa w nim, Esc z niego wychodzi, otwarte zadanie staje w panelu nad nim', async ({ page, server }) => {
  await openApp(page, '#/today');
  const view = page.getByTestId('full-view');
  const full = page.getByTestId('view-full');
  const title = unique('Pełny widok');

  await full.click();
  await expectFull(page, 'Dziś');
  const field = view.getByRole('textbox', { name: 'Dodaj zadanie na dziś' });
  await field.fill(title);
  await field.press('Enter');
  await server.waitForTask(title);
  await expect(taskRow(page, title)).toBeVisible();
  await expect(view).toHaveAttribute('data-full', 'true');

  await view.click({ position: { x: 5, y: 5 } });
  await page.keyboard.press('Escape');
  await expect(view).not.toHaveAttribute('data-full');
  await expect(full).toHaveText('⛶ Pełny ekran');

  await full.click();
  await expect(view).toHaveAttribute('data-full', 'true');
  await taskRow(page, title).getByText(title).click();
  await expect(page.locator('[data-task-panel]')).toBeVisible();
  await expect(view).toHaveAttribute('data-full', 'true');
});

test('widok tagu na pełnym ekranie, przycisk z niego wychodzi', async ({ page, server }) => {
  const tag = `pelny${Date.now().toString(36)}`;
  const title = unique('Z tagiem');
  await openApp(page, '#/today');
  await page.getByRole('textbox', { name: 'Dodaj zadanie na dziś' }).fill(`${title} @${tag}`);
  await page.keyboard.press('Enter');
  await server.waitForTask(title);
  let id: string | undefined;
  await expect
    .poll(async () => {
      const { data } = await server.client.from('tags').select('id').eq('name', tag).is('deleted_at', null);
      id = data?.[0]?.id as string | undefined;
      return id;
    })
    .toBeTruthy();

  await page.goto(`/#/tag/${id}`);
  await expect(taskRow(page, title)).toBeVisible();
  const full = page.getByTestId('view-full');
  await full.click();
  await expectFull(page, `@${tag}`);
  await expect(taskRow(page, title)).toBeVisible();
  await full.click();
  await expect(page.getByTestId('full-view')).not.toHaveAttribute('data-full');
});

test('tablica widoku zbiorczego nie ma przycisku widoku — ma własny', async ({ page, server }) => {
  await openApp(page, '#/inbox');
  await expect(page.getByTestId('view-full')).toBeVisible();
  const mode = page.getByRole('radiogroup', { name: 'Widok' });
  await mode.getByRole('radio', { name: 'Tablica' }).click();
  try {
    await expect(page.getByTestId('board-full')).toBeVisible();
    await expect(page.getByTestId('view-full')).toHaveCount(0);
  } finally {
    // Ustawienie widoku jest w profilu konta — inne testy zakładają listę, więc czekamy na zapis na serwerze.
    await mode.getByRole('radio', { name: 'Lista' }).click();
    await expect(page.getByTestId('view-full')).toBeVisible();
    await expect
      .poll(async () => {
        const { data } = await server.client.from('profiles').select('settings').eq('id', server.userId).single();
        return (data?.settings as { views?: { inbox?: { view?: string } } } | null)?.views?.inbox?.view ?? 'list';
      })
      .toBe('list');
  }
});
