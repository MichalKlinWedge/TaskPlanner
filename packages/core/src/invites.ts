/**
 * Lista zaproszonych (v1.x, Ustawienia → „Zaproszenia”): wzorzec to dokładny adres e-mail albo cała
 * domena („@firma.pl”). Te same reguły co `check` tabeli `allowed_emails` i hook
 * `hook_before_user_created` (migracje `*_v1x_signup_allowlist.sql`, `*_v1x_invites_admin.sql`).
 */

import { pluralForm } from './format.ts';

const PATTERN = /^[^@\s]*@[^@\s]+\.[^@\s]+$/;

/** Wzorzec po normalizacji (małe litery, bez spacji) albo `null`, gdy nie jest adresem ani domeną. */
export function invitePattern(input: string): string | null {
  const pattern = input.trim().toLowerCase();
  return PATTERN.test(pattern) ? pattern : null;
}

/** Czy wzorzec obejmuje całą domenę. */
export const isDomainInvite = (pattern: string): boolean => pattern.startsWith('@');

/** Czy adres pasuje do wzorca (jak hook: dokładny adres albo koniec adresu = „@domena”). */
export function inviteMatches(pattern: string, email: string): boolean {
  const address = email.trim().toLowerCase();
  return isDomainInvite(pattern) ? address.endsWith(pattern) : address === pattern;
}

/** Link do wysłania zaproszonej osobie: strona logowania aplikacji (konto zakłada się przy pierwszym logowaniu). */
export function appInviteLink(origin: string): string {
  return `${origin.replace(/\/+$/, '')}/`;
}

/** Temat i treść wiadomości z zaproszeniem do aplikacji (wysyłanej z poczty administratora). */
export function appInviteMessage(pattern: string, link: string): { subject: string; body: string } {
  const who = isDomainInvite(pattern) ? `dowolnym adresem z domeny ${pattern.slice(1)}` : `adresem ${pattern}`;
  return {
    subject: 'Zaproszenie do Task Plannera',
    body: `Cześć!\n\nZapraszam Cię do Task Plannera. Otwórz ${link} i zaloguj się ${who} — konto założy się przy pierwszym logowaniu.\n`,
  };
}

/** Adres `mailto:` z gotową wiadomością zaproszenia (tylko dla dokładnego adresu, nie dla domeny). */
export function appInviteMailto(pattern: string, link: string): string | null {
  if (isDomainInvite(pattern)) return null;
  const { subject, body } = appInviteMessage(pattern, link);
  return `mailto:${encodeURIComponent(pattern).replace(/%40/g, '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

/** Rola konta w zarządzaniu zaproszeniami (RPC `app_role`): administrator albo osoba z uprawnieniem do zapraszania. */
export type AppRole = 'admin' | 'inviter';

/** Wzorzec, który dana rola może dodać: zapraszający — tylko dokładny adres (domeny dodaje administrator). */
export function invitePatternFor(input: string, role: AppRole): string | null {
  const pattern = invitePattern(input);
  return pattern && (role === 'admin' || !isDomainInvite(pattern)) ? pattern : null;
}

/** Opis karty „Zaproszenia” dla danej roli. */
export function invitesIntro(role: AppRole): string {
  return role === 'admin'
    ? 'Konto może założyć tylko adres z tej listy albo dowolny adres z wpisanej domeny („@firma.pl”, bez subdomen). Usunięcie z listy nie usuwa konta, które już powstało. Widzisz tę kartę jako administrator.'
    : 'Administrator pozwolił Ci zapraszać nowe osoby do aplikacji. Wpisz dokładny adres — ta osoba założy konto przy pierwszym logowaniu tym adresem. Widzisz tylko adresy dodane przez siebie; osobie, która ma już konto, po prostu udostępnij przestrzeń.';
}

/** Opis listy osób z uprawnieniem do zapraszania (tylko dla administratora). */
export const APP_INVITERS_NOTE =
  'Te osoby mogą dopisywać dokładne adresy do zaproszonych (bez całych domen, najwyżej 20 na dobę) i widzą tylko własne wpisy. Uprawnienie nadaje się istniejącemu kontu; odebranie go nie usuwa dodanych adresów.';

/**
 * Stan zaproszenia (RPC `list_invites`): `waiting` — z adresu nie powstało konto, `unconfirmed` — konto
 * powstało (np. wysłany link logowania), ale nikt się jeszcze nie zalogował, `active` — ktoś się zalogował.
 */
export type InviteState = 'waiting' | 'unconfirmed' | 'active';

export function inviteState(accounts: number, lastSignInAt: string | null): InviteState {
  return lastSignInAt ? 'active' : accounts > 0 ? 'unconfirmed' : 'waiting';
}

export const INVITE_STATE: Record<InviteState, string> = {
  waiting: 'Czeka na pierwsze logowanie',
  unconfirmed: 'Konto założone, logowanie niepotwierdzone',
  active: 'Zalogowano',
};

/** Podsumowanie nad listą: ile zaproszonych adresów (bez domen) ma już logowanie. */
export function invitesSummary(invites: readonly { pattern: string; accounts: number; lastSignInAt: string | null }[]): string | null {
  const exact = invites.filter((i) => !isDomainInvite(i.pattern));
  if (!exact.length) return null;
  const active = exact.filter((i) => inviteState(i.accounts, i.lastSignInAt) === 'active').length;
  return `Zalogowało się ${active} z ${exact.length} ${pluralForm(exact.length, ['zaproszonej osoby', 'zaproszonych osób', 'zaproszonych osób'])}`;
}
