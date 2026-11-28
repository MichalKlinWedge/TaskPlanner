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
