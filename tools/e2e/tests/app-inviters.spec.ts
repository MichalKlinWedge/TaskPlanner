/**
 * Uprawnienie „może zapraszać do aplikacji” (v1.x, `app_inviters`): administrator nadaje je innemu kontu
 * w Ustawieniach → „Zaproszenia”, ta osoba widzi sekcję, dodaje dokładny adres (bez domen) i widzi tylko
 * własne wpisy. Konto E2E jest administratorem tylko na czas testu.
 */
import { E2E_EMAIL_2 } from '../src/constants.ts';
import { expect, openApp, test } from '../src/fixtures.ts';
import { AUTH_FILE_2 } from '../src/global-setup.ts';

test('administrator pozwala zapraszać innemu kontu', async ({ page, browser, server }, info) => {
  const stamp = Date.now().toString(36);
  const fromAdmin = `od-admina-${stamp}@example.com`;
  const fromInviter = `od-zapraszajacego-${stamp}@example.com`;
  const { data: users } = await server.client.auth.admin.listUsers({ perPage: 1000 });
  const secondId = users.users.find((u) => u.email === E2E_EMAIL_2)?.id ?? null;
  await server.client.from('app_admins').upsert({ user_id: server.userId });

  const use = info.project.use;
  const other = await browser.newContext({ baseURL: use.baseURL, locale: use.locale, timezoneId: use.timezoneId, viewport: use.viewport, storageState: AUTH_FILE_2 });
  const inviterPage = await other.newPage();
  try {
    page.on('dialog', (d) => void d.accept());
    await openApp(page, '#/settings/invites');
    const main = page.getByRole('main');
    await expect(main.getByText('Widzisz tę kartę jako administrator.')).toBeVisible();
    await main.getByLabel('Adres albo domena').fill(fromAdmin);
    await main.getByRole('button', { name: 'Zaproś' }).click();
    await expect(main.getByTestId('app-invite').filter({ hasText: fromAdmin })).toBeVisible();
    // Stan zaproszenia: adres bez konta czeka; adres istniejącego konta już nie.
    await expect(main.getByTestId('app-invite').filter({ hasText: fromAdmin }).getByTestId('app-invite-status')).toHaveText('Czeka na pierwsze logowanie');
    await main.getByLabel('Adres albo domena').fill(E2E_EMAIL_2);
    await main.getByRole('button', { name: 'Zaproś' }).click();
    await expect(main.getByTestId('app-invite').filter({ hasText: E2E_EMAIL_2 }).getByTestId('app-invite-status')).not.toHaveAttribute('data-state', 'waiting');
    await expect(main.getByTestId('app-invites-summary')).toContainText(/Zalogowało się \d+ z \d+/);

    await main.getByLabel('Adres konta').fill(E2E_EMAIL_2);
    await main.getByRole('button', { name: 'Pozwól zapraszać' }).click();
    await expect(main.getByTestId('app-inviter').filter({ hasText: E2E_EMAIL_2 })).toBeVisible();

    // Zapraszający: sekcja widoczna, bez domen, tylko własne wpisy.
    await openApp(inviterPage, '#/settings/invites');
    const own = inviterPage.getByRole('main');
    await expect(own.getByText('Administrator pozwolił Ci zapraszać')).toBeVisible();
    await own.getByLabel('Adres albo domena').fill('@example.com');
    await expect(own.getByText('Całą domenę może zaprosić tylko administrator')).toBeVisible();
    await expect(own.getByRole('button', { name: 'Zaproś' })).toBeDisabled();
    await own.getByLabel('Adres albo domena').fill(fromAdmin);
    await own.getByRole('button', { name: 'Zaproś' }).click();
    await expect(own.getByText('Ten adres jest już zaproszony')).toBeVisible();
    await own.getByLabel('Adres albo domena').fill(fromInviter);
    await own.getByRole('button', { name: 'Zaproś' }).click();
    await expect(own.getByTestId('app-invite')).toHaveCount(1);
    await expect(own.getByTestId('app-invite').filter({ hasText: fromInviter })).toBeVisible();
    await expect(own.getByTestId('app-invite-status')).toHaveText('Czeka na pierwsze logowanie');
    await expect(own.getByTestId('app-invites-summary')).toHaveText('Zalogowało się 0 z 1 zaproszonej osoby');
    await expect(own.getByRole('heading', { name: 'Kto może zapraszać' })).toHaveCount(0);

    // Administrator widzi autora wpisu i odbiera uprawnienie.
    await page.reload();
    await expect(main.getByTestId('app-invite').filter({ hasText: fromInviter })).toContainText(`dodane przez: ${E2E_EMAIL_2}`);
    await main.getByRole('button', { name: `Odbierz uprawnienie ${E2E_EMAIL_2}` }).click();
    await expect(main.getByTestId('app-inviter')).toHaveCount(0);
    await expect(main.getByTestId('app-invite').filter({ hasText: fromInviter })).toBeVisible();

    await inviterPage.reload();
    await expect(inviterPage.getByRole('navigation', { name: 'Sekcje ustawień' }).getByRole('link', { name: 'Zaproszenia', exact: true })).toHaveCount(0);
  } finally {
    await other.close();
    await server.client.from('allowed_emails').delete().in('pattern', [fromAdmin, fromInviter, E2E_EMAIL_2]);
    if (secondId) await server.client.from('app_inviters').delete().eq('user_id', secondId);
    await server.client.from('app_admins').delete().eq('user_id', server.userId);
  }
});
