/** Oś czasu (Etap 6, M12): przesunięcie paska zadania o dwa dni (skala „Dzień”, 30 px na dzień). */
import { addDays } from '@taskplanner/core';

import { E2E_PROJECT, E2E_TIMELINE_TASK } from '../src/constants.ts';
import { center, drag } from '../src/drag.ts';
import { expect, openApp, test, unique } from '../src/fixtures.ts';

test('pasek przesunięty o dwa dni zmienia daty zadania', async ({ page, server }) => {
  const before = await server.waitForTask(E2E_TIMELINE_TASK);
  await openApp(page, '#/timeline');
  const timeline = page.getByTestId('timeline');
  await timeline.getByRole('group', { name: 'Skala' }).getByRole('button', { name: 'Dzień', exact: true }).click();
  const bar = timeline.locator('.wx-bar').filter({ hasText: E2E_TIMELINE_TASK });
  await expect(bar).toBeVisible();

  const from = await center(bar);
  await drag(page, from, { x: from.x + 60, y: from.y });
  const moved = await server.waitForTask(E2E_TIMELINE_TASK, (t) => t.due_date !== before.due_date);
  expect(moved).toMatchObject({ start_date: addDays(before.start_date!, 2), due_date: addDays(before.due_date!, 2) });
  await expect(page.getByText(`Nowe daty „${E2E_TIMELINE_TASK}”`)).toBeVisible();
});

test('„+” w wierszu projektu dodaje zadanie, a w wierszu zadania — podzadanie', async ({ page, server }) => {
  const anchor = await server.waitForTask(E2E_TIMELINE_TASK);
  await openApp(page, '#/timeline');
  const timeline = page.getByTestId('timeline');
  const add = timeline.getByTestId('timeline-add');
  const title = unique('Zadanie z osi');
  const sub = unique('Podzadanie z osi');

  // Wiersz projektu: pole nad osią dodaje do tego projektu (termin z wpisu — pasek od razu na osi).
  const projectRow = timeline.locator('.wx-row').filter({ hasText: E2E_PROJECT }).first();
  await projectRow.hover();
  await projectRow.getByTestId('timeline-add-row').click();
  await expect(add.getByRole('textbox').first()).toBeFocused();
  await page.keyboard.type(`${title} jutro`);
  await page.keyboard.press('Enter');
  const task = await server.waitForTask(title);
  expect(task).toMatchObject({ list_id: anchor.list_id, parent_id: null });
  await expect(timeline.locator('.wx-bar').filter({ hasText: title })).toBeVisible();

  // Wiersz zadania: podzadanie (bez otwierania panelu zadania).
  const taskRow = timeline.locator('.wx-row').filter({ hasText: title }).first();
  await taskRow.hover();
  await taskRow.getByTestId('timeline-add-row').click();
  await expect(add.getByTestId('subtask-context')).toContainText(title);
  await page.keyboard.type(sub);
  await page.keyboard.press('Enter');
  expect(await server.waitForTask(sub)).toMatchObject({ list_id: anchor.list_id, parent_id: task.id });
  await expect(add.getByTestId('subtask-context')).toHaveCount(0);
  await expect(timeline.locator('.wx-row').filter({ hasText: sub })).toBeVisible();
});

test('„⛶ Pełny ekran” przykrywa aplikację osią; Esc i przycisk z niego wychodzą, zadanie otwiera się nad nim', async ({ page, server }) => {
  await server.waitForTask(E2E_TIMELINE_TASK);
  await openApp(page, '#/timeline');
  const timeline = page.getByTestId('timeline');
  const full = timeline.getByTestId('timeline-full');
  await expect(timeline.locator('.wx-bar').filter({ hasText: E2E_TIMELINE_TASK })).toBeVisible();

  // Warstwa na całe okno (pasek boczny pod nią), wykres wypełnia wysokość.
  await full.click();
  await expect(timeline).toHaveAttribute('data-full', 'true');
  await expect(full).toHaveText('✕ Zamknij pełny ekran');
  const size = page.viewportSize()!;
  const box = (await timeline.boundingBox())!;
  expect(box).toMatchObject({ x: 0, y: 0, width: size.width, height: size.height });
  const chart = (await timeline.locator('.wx-gantt').first().boundingBox())!;
  expect(chart.y + chart.height).toBeGreaterThan(size.height - 40);
  // W miejscu paska bocznego (lewa krawędź) jest oś, nie nawigacja.
  expect(await page.evaluate((y) => !!document.elementFromPoint(20, y)?.closest('[data-testid="timeline"]'), size.height / 2)).toBe(true);

  await page.keyboard.press('Escape');
  await expect(timeline).not.toHaveAttribute('data-full');
  await expect(full).toHaveText('⛶ Pełny ekran');

  // Przycisk zamyka tak samo.
  await full.click();
  await expect(timeline).toHaveAttribute('data-full', 'true');
  await full.click();
  await expect(timeline).not.toHaveAttribute('data-full');

  // Kliknięcie wiersza otwiera zadanie w panelu po prawej nad warstwą — pełny ekran zostaje, oś zwęża się o panel.
  await full.click();
  await expect(timeline).toHaveAttribute('data-full', 'true');
  const row = timeline.locator('.wx-row').filter({ hasText: E2E_TIMELINE_TASK }).first();
  await row.click();
  const panel = page.locator('[data-task-panel]');
  await expect(panel).toBeVisible();
  await expect(timeline).toHaveAttribute('data-full', 'true');
  await expect.poll(async () => (await timeline.boundingBox())!.width + (await panel.boundingBox())!.width).toBe(size.width);
  expect(await page.evaluate((y) => !!document.elementFromPoint(window.innerWidth - 20, y)?.closest('[data-task-panel]'), size.height / 2)).toBe(true);

  // Kółko ukończenia jak na liście (status w dymku), oko przełącza panel w podgląd.
  await expect(row.getByRole('checkbox', { name: `Ukończ „${E2E_TIMELINE_TASK}”` })).toHaveAttribute('data-status', 'todo');
  await row.getByTestId('timeline-preview').click();
  await expect(page.getByTestId('task-mode-switch')).toContainText('Edytuj');
  await expect(row.getByTestId('timeline-preview')).toHaveAttribute('aria-pressed', 'true');

  // Esc najpierw zamyka panel, potem pełny ekran.
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(timeline).toHaveAttribute('data-full', 'true');
  await page.keyboard.press('Escape');
  await expect(timeline).not.toHaveAttribute('data-full');
});

test('ukończone przekreślone i ukrywane przełącznikiem „Ukończone”; ścieżka krytyczna na czerwonawym tle wierszy', async ({ page, server }) => {
  await server.waitForTask(E2E_TIMELINE_TASK);
  await openApp(page, '#/timeline');
  const timeline = page.getByTestId('timeline');
  const title = unique('Ukończone z osi');

  // Nowe zadanie odhaczone kółkiem w wierszu: tytuł i daty przekreślone.
  const projectRow = timeline.locator('.wx-row').filter({ hasText: E2E_PROJECT }).first();
  await projectRow.hover();
  await projectRow.getByTestId('timeline-add-row').click();
  await page.keyboard.type(`${title} jutro`);
  await page.keyboard.press('Enter');
  const created = await server.waitForTask(title);
  const row = timeline.locator('.wx-row').filter({ hasText: title }).first();
  const circle = row.getByRole('checkbox', { name: `Ukończ „${title}”` });
  await expect(circle).toHaveAttribute('data-status', 'todo');
  // Status w kółku: „W trakcie” = wypełnione do połowy.
  const { error } = await server.client.from('tasks').update({ status: 'in_progress' }).eq('id', created.id);
  expect(error).toBeNull();
  await expect(circle).toHaveAttribute('data-status', 'in_progress');
  expect(await circle.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain('linear-gradient');
  await circle.click();
  await server.waitForTask(title, (t) => t.status === 'done');
  await expect(row.getByText(title)).toHaveCSS('text-decoration-line', 'line-through');
  await expect(row.locator('.line-through')).toHaveCount(3);

  // „Ukończone” wyłączone: wiersz znika, po włączeniu wraca.
  const done = timeline.getByTestId('timeline-done').getByRole('checkbox');
  await done.uncheck();
  await expect(timeline.locator('.wx-row').filter({ hasText: title })).toHaveCount(0);
  await done.check();
  await expect(row).toBeVisible();

  // Oko w każdym wierszu zadania przy prawej krawędzi kolumny — wszystkie w jednej linii, bez najechania.
  await page.mouse.move(5, 5);
  const eyes = await timeline.getByTestId('timeline-preview').evaluateAll((all) => all.map((el) => Math.round(el.getBoundingClientRect().right)));
  expect(eyes.length).toBeGreaterThan(2);
  expect(new Set(eyes).size).toBe(1);

  // Ścieżka krytyczna: wiersz w siatce i pas na wykresie na czerwonawym tle.
  await timeline.getByText('Ścieżka krytyczna', { exact: true }).click();
  const critical = timeline.locator('.wx-bar:has([data-critical])').first();
  await expect(critical).toBeVisible();
  const id = (await critical.getAttribute('data-id'))!;
  const gridRow = timeline.locator(`.wx-row[data-id="${id}"]`);
  await page.mouse.click(5, 5); // bez zaznaczenia wiersza (zaznaczony ma własne tło)
  await expect(gridRow).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  expect(await timeline.locator('.wx-area').first().evaluate((el) => getComputedStyle(el, '::before').backgroundImage)).toContain('linear-gradient');
});

test('wiersza siatki nie da się przeciągnąć — kolejność wynika z dat', async ({ page, server }) => {
  await server.waitForTask(E2E_TIMELINE_TASK);
  await openApp(page, '#/timeline');
  const timeline = page.getByTestId('timeline');
  const row = timeline.locator('.wx-row').filter({ hasText: E2E_TIMELINE_TASK }).first();
  await expect(row).toBeVisible();
  const order = () => timeline.locator('.wx-table-container .wx-row[data-id]').evaluateAll((all) => all.map((el) => el.getAttribute('data-id')));
  const before = await order();

  // Przeciągnięcie w dół o kilka wierszy: bez „ducha” wiersza SVAR, wiersz widoczny, kolejność ta sama.
  const from = await center(row);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(from.x, from.y + i * 12);
  await expect(timeline.locator('.wx-reorder-task')).toHaveCount(0);
  await expect(row).toHaveCSS('visibility', 'visible');
  await page.mouse.up();
  expect(await order()).toEqual(before);
});
