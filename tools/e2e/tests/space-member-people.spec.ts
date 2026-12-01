/**
 * Konto, które dołączyło do przestrzeni, podpowiada się w zadaniu („Odpowiedzialny”, „+ osoba”), zanim
 * powstanie dla niego wpis współpracownika — wybór zakłada wpis z e-mailem konta i przestrzenią zadania.
 */
import { uuidv7 } from '@taskplanner/core';

import { E2E_EMAIL_2 } from '../src/constants.ts';
import { expect, openApp, test, unique } from '../src/fixtures.ts';
import { sharedIds } from '../src/global-setup.ts';

test('członek przestrzeni jako odpowiedzialny i uczestnik bez ręcznego dodawania', async ({ page, server }) => {
  const { workspace } = sharedIds(server.userId);
  const db = server.client;
  const must = async (query: PromiseLike<{ error: { message: string } | null }>) => {
    const { error } = await query;
    if (error) throw new Error(error.message);
  };
  const entries = async () => (await db.from('collaborators').select('id, name, email, workspace_ids').eq('scope_id', server.userId).ilike('email', E2E_EMAIL_2).is('deleted_at', null)).data ?? [];
  // Po poprzednich przebiegach — wpis z tym e-mailem ukryłby podpowiedź.
  for (const p of await entries()) await must(db.from('collaborators').update({ deleted_at: new Date().toISOString() }).eq('id', p.id));
  const [list, first, second] = [uuidv7(), uuidv7(), uuidv7()];
  const titles = [unique('Członek odpowiedzialny'), unique('Członek uczestnik')];
  await must(db.from('lists').insert({ id: list, scope_id: workspace, kind: 'list', name: unique('Członkowie'), sort_key: 'z' }));
  await must(db.from('tasks').insert([first, second].map((id, i) => ({ id, list_id: list, title: titles[i]!, sort_key: `a${i}`, created_by: server.userId }))));
  try {
    const open = async (title: string) => {
      await page.locator('main').getByText(title).first().click();
      const section = page.getByRole('complementary', { name: 'Zadanie', exact: true }).locator('[data-section="Osoby"]');
      const toggle = section.locator('button[aria-expanded="false"]');
      if (await toggle.count()) await toggle.first().click();
      return section;
    };
    await openApp(page, `#/list/${list}`);
    let section = await open(titles[0]!);
    const select = section.getByLabel('Odpowiedzialny');
    const member = select.locator('optgroup[label="Członkowie przestrzeni"] option');
    await expect(member).toHaveText([`E2e 2 — ${E2E_EMAIL_2}`]);
    await select.selectOption({ label: `E2e 2 — ${E2E_EMAIL_2}` });
    await expect.poll(async () => (await db.from('tasks').select('assignee_id').eq('id', first).single()).data?.assignee_id).toBeTruthy();
    const [entry] = await entries();
    expect(entry).toMatchObject({ name: 'E2e 2', email: E2E_EMAIL_2, workspace_ids: [workspace] });
    expect((await db.from('tasks').select('assignee_id').eq('id', first).single()).data?.assignee_id).toBe(entry!.id);
    // Teraz już zwykły współpracownik — bez drugiej pozycji „Członkowie przestrzeni”.
    await expect(select.locator('option:checked')).toHaveText('E2e 2');
    await expect(member).toHaveCount(0);

    // Drugie zadanie: uczestnik wpisany e-mailem — ten sam wpis, bez nowego.
    section = await open(titles[1]!);
    await section.getByLabel('Dodaj uczestnika').fill(E2E_EMAIL_2);
    await section.getByLabel('Dodaj uczestnika').press('Enter');
    await expect(section.getByRole('button', { name: 'Usuń z uczestników: E2e 2' })).toBeVisible();
    await expect.poll(async () => (await db.from('task_participants').select('collaborator_id').eq('task_id', second).is('deleted_at', null)).data?.map((r) => r.collaborator_id)).toEqual([entry!.id]);
    expect(await entries()).toHaveLength(1);
  } finally {
    const at = new Date().toISOString();
    await db.from('task_participants').update({ deleted_at: at }).in('task_id', [first, second]);
    await db.from('tasks').update({ assignee_id: null, deleted_at: at }).in('id', [first, second]);
    await db.from('lists').update({ deleted_at: at }).eq('id', list);
    for (const p of await entries()) await db.from('collaborators').update({ deleted_at: at }).eq('id', p.id);
  }
});
