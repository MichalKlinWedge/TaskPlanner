/**
 * Przeniesienie listy do innej przestrzeni (v1.x): „Przestrzenie i listy” → „Przenieś do przestrzeni…” →
 * pytanie ze skutkami → lista z zadaniami w nowej przestrzeni (serwer), „Cofnij” wraca. Inbox nie ma przycisku.
 */
import { defaultWorkspaceId } from '@taskplanner/core';

import { expect, openApp, test, unique, type Server } from '../src/fixtures.ts';

/** Zakres zadania na serwerze (`ServerTask` go nie ma). */
async function taskScope(server: Server, id: string): Promise<string | null> {
  const { data, error } = await server.client.from('tasks').select('scope_id').eq('id', id).single();
  if (error) throw new Error(`tasks: ${error.message}`);
  return String(data.scope_id);
}

test('lista z zadaniami przechodzi do innej przestrzeni, „Cofnij” ją przywraca', async ({ page, server }) => {
  const work = defaultWorkspaceId(server.userId, 'work');
  const personal = defaultWorkspaceId(server.userId, 'personal');
  const name = unique('Przeprowadzka').replace(' ', '-');
  const first = unique('Spakować książki');
  const second = unique('Zamówić transport');
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.message());
    void d.accept();
  });

  await openApp(page, '#/manage');
  const workCard = page.locator('main').getByRole('button', { name: 'Praca', exact: true }).locator('xpath=ancestor::*[.//input[@aria-label="Nazwa nowej listy"]][1]');
  await workCard.getByLabel('Nazwa nowej listy').fill(name);
  await workCard.getByRole('button', { name: 'Dodaj', exact: true }).click();
  const row = page.locator('main li[data-list]').filter({ hasText: name });
  await expect(row).toBeVisible();
  // Inbox nie ma przycisku przeniesienia.
  await expect(workCard.locator('li[data-list]').first().getByRole('button', { name: 'Przenieś do przestrzeni…' })).toHaveCount(0);

  await openApp(page, '#/inbox');
  for (const title of [first, second]) {
    await page.locator('body').press('q');
    const input = page.getByRole('dialog', { name: 'Szybkie dodawanie' }).getByRole('textbox', { name: 'Dodaj zadanie' });
    await input.fill(`${title} #${name}`);
    await input.press('Enter');
    await server.waitForTask(title);
    await page.keyboard.press('Escape');
  }
  const task = await server.waitForTask(first);
  await server.waitForTask(second, (t) => t.list_id === task.list_id);
  expect(await taskScope(server, task.id)).toBe(work);
  await openApp(page, '#/manage');

  await row.getByRole('button', { name: 'Przenieś do przestrzeni…' }).click();
  const menu = page.getByRole('menu', { name: `Przenieś listę „${name}” do przestrzeni` });
  await expect(menu.getByRole('menuitem', { name: 'Praca', exact: true })).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Osobiste', exact: true }).click();
  await expect.poll(() => asked.at(-1)).toContain(`Przenieść listę „${name}” z przestrzeni „Praca” do „Osobiste”? 2 zadania przejdą razem z nią`);

  await expect.poll(() => taskScope(server, task.id)).toBe(personal);
  const personalCard = page.locator('main').getByRole('button', { name: 'Osobiste', exact: true }).locator('xpath=ancestor::*[.//input[@aria-label="Nazwa nowej listy"]][1]');
  await expect(personalCard.locator('li[data-list]').filter({ hasText: name })).toBeVisible();
  await expect(workCard.locator('li[data-list]').filter({ hasText: name })).toHaveCount(0);
  const { data: list } = await server.client.from('lists').select('scope_id').eq('id', task.list_id).single();
  expect(list?.scope_id).toBe(personal);

  await page.getByRole('status').filter({ hasText: 'Przeniesiono listę' }).getByRole('button', { name: 'Cofnij' }).click();
  await expect.poll(() => taskScope(server, task.id)).toBe(work);
  await expect(workCard.locator('li[data-list]').filter({ hasText: name })).toBeVisible();
});
