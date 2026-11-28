/**
 * Widok listy: przeciągnięcie w prawo nad innym zadaniem robi z przeciąganego jego podzadanie (także gdy cel
 * nie ma jeszcze podzadań; cel podświetlony w trakcie), przeciągnięcie w lewo nad własnym wierszem — poziom wyżej.
 */
import { uuidv7 } from '@taskplanner/core';
import type { Page } from '@playwright/test';

import { center } from '../src/drag.ts';
import { expect, openApp, taskRow, test, unique } from '../src/fixtures.ts';
import { sharedIds } from '../src/global-setup.ts';

/** Chwyta uchwyt „⋮⋮” wiersza i prowadzi wskaźnik do `to`, nie puszczając. */
async function grab(page: Page, title: string, to: (start: { x: number; y: number }) => Promise<{ x: number; y: number }>) {
  const row = taskRow(page, title);
  await row.hover();
  const start = await center(row.getByRole('button', { name: `Przeciągnij „${title}”` }));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y, { steps: 3 });
  const end = await to(start);
  await page.mouse.move(end.x, end.y, { steps: 20 });
  await page.mouse.move(end.x + 1, end.y);
}

test('przeciągnięcie w prawo = podzadanie, w lewo = poziom wyżej', async ({ page, server }) => {
  const { workspace } = sharedIds(server.userId);
  const db = server.client;
  const must = async (query: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await query;
    if (error) throw new Error(error.message);
  };
  const [list, parentId] = [uuidv7(), uuidv7()];
  const parent = unique('Rodzic');
  const child = unique('Dziecko');
  await must(db.from('lists').insert({ id: list, scope_id: workspace, kind: 'list', name: unique('Drzewo'), sort_key: 'z' }));
  await must(db.from('tasks').insert({ id: parentId, list_id: list, title: parent, sort_key: 'a', created_by: server.userId }));
  await must(db.from('tasks').insert({ id: uuidv7(), list_id: list, title: child, sort_key: 'b', created_by: server.userId }));

  try {
    await openApp(page, `#/list/${list}`);
    await expect(taskRow(page, child)).toBeVisible();

    // W prawo nad „Rodzic” (bez podzadań) → podświetlony cel, po puszczeniu podzadanie.
    await grab(page, child, async (start) => ({ x: start.x + 80, y: (await center(taskRow(page, parent))).y }));
    await expect(page.locator('main [data-nest-target]')).toHaveText(new RegExp(parent));
    await page.mouse.up();
    await expect(page.getByText(`„${child}” jest teraz podzadaniem „${parent}”`)).toBeVisible();
    await expect(page.locator('main [data-nest-target]')).toHaveCount(0);
    await server.waitForTask(child, (t) => t.parent_id === parentId);

    // W lewo nad własnym wierszem → znów zadanie główne.
    await grab(page, child, async (start) => ({ x: start.x - 60, y: start.y }));
    await page.mouse.up();
    await server.waitForTask(child, (t) => t.parent_id === null);
  } finally {
    await must(db.from('lists').update({ deleted_at: new Date().toISOString() }).eq('id', list));
  }
});
