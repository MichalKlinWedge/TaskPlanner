/** „⧉ Powiel” w panelu zadania: kopia z podzadaniem i tagami, bez terminu, godziny i komentarzy; czas zostaje. */
import { expect, openApp, taskRow, test, unique, type ServerTask } from '../src/fixtures.ts';

test('powielenie zadania z panelu', async ({ page, server }) => {
  await openApp(page, '#/inbox');
  const title = unique('Do powielenia');
  const step = unique('Krok kopii');

  await page.keyboard.press('q');
  const input = page.getByRole('dialog', { name: 'Szybkie dodawanie' }).getByRole('textbox', { name: 'Dodaj zadanie' });
  await input.fill(`${title} jutro 14:00 ~45m !wysoki @powiel`);
  await input.press('Enter');
  const original = await server.waitForTask(title, (t) => t.due_time !== null);
  await taskRow(page, title).getByText(title).click();
  const panel = page.getByRole('complementary', { name: 'Zadanie', exact: true });
  await panel.getByRole('textbox', { name: 'Nowy komentarz' }).fill('Komentarz oryginału');
  await panel.getByRole('button', { name: 'Dodaj komentarz' }).click();
  const subtask = panel.getByPlaceholder('Dodaj podzadanie');
  await subtask.fill(step);
  await subtask.press('Enter');
  await server.waitForTask(step);

  await panel.getByTestId('task-duplicate').click();
  await expect(page.getByText(`Powielono „${title}” z podzadaniami (1)`)).toBeVisible();
  // Panel pokazuje kopię: bez komentarza, z podzadaniem i tagiem.
  await expect(panel.getByRole('textbox', { name: 'Tytuł' })).toHaveValue(title);
  await expect(panel.getByText('Komentarz oryginału')).toHaveCount(0);
  await expect(panel.getByTestId('task-tag-chip')).toHaveText([/powiel/]);
  await expect(panel.getByRole('button', { name: step, exact: true })).toBeVisible();

  const rows = async (name: string) => {
    const { data, error } = await server.client.from('tasks').select('*').eq('title', name).is('deleted_at', null);
    if (error) throw new Error(error.message);
    return data as ServerTask[];
  };
  await expect.poll(async () => (await rows(title)).length, { timeout: 15_000 }).toBe(2);
  await expect.poll(async () => (await rows(step)).length, { timeout: 15_000 }).toBe(2);
  const copy = (await rows(title)).find((t) => t.id !== original.id)!;
  expect(copy).toMatchObject({ list_id: original.list_id, priority: original.priority, due_date: null, due_time: null, start_date: null, duration_min: 45, status: 'todo' });
  const { data: comments } = await server.client.from('task_comments').select('id').eq('task_id', copy.id);
  expect(comments).toEqual([]);
  const copyStep = (await rows(step)).find((t) => t.parent_id === copy.id);
  expect(copyStep).toBeTruthy();
});
