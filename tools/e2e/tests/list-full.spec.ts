/** Widok listy: „⛶ Pełny ekran” przykrywa aplikację listą; Esc i przycisk z niego wychodzą, panel zadania staje nad nim. */
import { uuidv7 } from '@taskplanner/core';

import { expect, openApp, taskRow, test, unique } from '../src/fixtures.ts';
import { sharedIds } from '../src/global-setup.ts';

test('„⛶ Pełny ekran” listy: szybkie dodawanie działa w nim, Esc i przycisk z niego wychodzą, zadanie otwiera się nad nim', async ({ page, server }) => {
  const { workspace } = sharedIds(server.userId);
  const db = server.client;
  const must = async (query: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await query;
    if (error) throw new Error(error.message);
  };
  const list = uuidv7();
  const name = unique('Pełna lista');
  const first = unique('Pierwsze');
  const added = unique('Dodane');
  await must(db.from('lists').insert({ id: list, scope_id: workspace, kind: 'list', name, sort_key: 'z' }));
  await must(db.from('tasks').insert({ id: uuidv7(), list_id: list, title: first, sort_key: 'a', created_by: server.userId }));

  try {
    await openApp(page, `#/list/${list}`);
    const view = page.getByTestId('list-view');
    const full = page.getByTestId('list-full');
    await expect(taskRow(page, first)).toBeVisible();

    // Warstwa na całe okno (pasek boczny pod nią), z nagłówkiem listy.
    await full.click();
    await expect(view).toHaveAttribute('data-full', 'true');
    await expect(full).toHaveText('✕ Zamknij pełny ekran');
    const size = page.viewportSize()!;
    expect(await view.boundingBox()).toMatchObject({ x: 0, y: 0, width: size.width, height: size.height });
    expect(await page.evaluate((y) => !!document.elementFromPoint(5, y)?.closest('[data-testid="list-view"]'), size.height / 2)).toBe(true);
    await expect(view.getByRole('heading', { name })).toBeVisible();

    // Szybkie dodawanie w pełnym ekranie; Esc w polu nie zamyka warstwy.
    const field = view.getByRole('textbox', { name: `Dodaj do „${name}”` });
    await field.fill(added);
    await field.press('Enter');
    expect(await server.waitForTask(added)).toMatchObject({ list_id: list });
    await expect(view.getByText(added)).toBeVisible();
    await field.press('Escape');
    await expect(view).toHaveAttribute('data-full', 'true');

    await view.click({ position: { x: 5, y: size.height - 5 } });
    await page.keyboard.press('Escape');
    await expect(view).not.toHaveAttribute('data-full');
    await expect(full).toHaveText('⛶ Pełny ekran');

    // Przycisk zamyka tak samo.
    await full.click();
    await expect(view).toHaveAttribute('data-full', 'true');
    await full.click();
    await expect(view).not.toHaveAttribute('data-full');

    // Klik w zadanie otwiera je w panelu po prawej nad warstwą — pełny ekran zostaje; Esc najpierw zamyka panel.
    await full.click();
    await expect(view).toHaveAttribute('data-full', 'true');
    await taskRow(page, first).getByText(first).click();
    const panel = page.locator('[data-task-panel]');
    await expect(panel).toBeVisible();
    await expect(view).toHaveAttribute('data-full', 'true');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    await expect(view).toHaveAttribute('data-full', 'true');
  } finally {
    await must(db.from('lists').update({ deleted_at: new Date().toISOString() }).eq('id', list));
  }
});
