/** Komentarz w Markdown jak opis: skrót Ctrl+B, kontynuacja listy, „Podgląd” przed wysłaniem, wysłany komentarz wyrenderowany. */
import { expect, openApp, taskRow, test, unique } from '../src/fixtures.ts';

test('komentarz w Markdown z podglądem', async ({ page, server }) => {
  await openApp(page, '#/inbox');
  const title = unique('Komentarz MD');
  await page.keyboard.press('q');
  const input = page.getByRole('dialog', { name: 'Szybkie dodawanie' }).getByRole('textbox', { name: 'Dodaj zadanie' });
  await input.fill(title);
  await input.press('Enter');
  await page.keyboard.press('Escape');
  const task = await server.waitForTask(title);

  const panel = page.getByRole('complementary', { name: 'Zadanie', exact: true });
  await taskRow(page, title).getByText(title).click();
  const field = panel.getByRole('textbox', { name: 'Nowy komentarz', exact: true });
  await field.click();
  await page.keyboard.press('Control+b');
  await page.keyboard.type('Ważne');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- jeden');
  await page.keyboard.press('Enter');
  await page.keyboard.type('dwa');
  const body = ['**Ważne**', '- jeden', '- dwa'].join('\n');
  await expect(field).toHaveValue(body);

  const mode = panel.getByRole('group', { name: 'Tryb nowego komentarza' });
  await mode.getByRole('button', { name: 'Podgląd', exact: true }).click();
  const draft = panel.getByTestId('comment-preview');
  await expect(draft.locator('strong')).toHaveText('Ważne');
  await expect(draft.locator('li')).toHaveCount(2);

  await panel.getByRole('button', { name: 'Dodaj komentarz' }).click();
  // Po wysłaniu pole wraca do pisania.
  await expect(field).toHaveValue('');
  const posted = panel.getByRole('list', { name: 'Komentarze' }).getByTestId('comment-body');
  await expect(posted.locator('strong')).toHaveText('Ważne');
  await expect(posted.locator('li')).toHaveCount(2);

  await expect
    .poll(async () => (await server.client.from('task_comments').select('body').eq('task_id', (task as { id: string }).id)).data?.map((c) => c.body))
    .toEqual([body]);
});
