import { describe, expect, it } from 'vitest';

import { appInviteLink, appInviteMailto, appInviteMessage, inviteMatches, invitePattern, invitePatternFor, invitesIntro, isDomainInvite } from '../invites.ts';

describe('zaproszenia', () => {
  it('adres i domena — normalizacja', () => {
    expect(invitePattern('  Jan@Example.COM ')).toBe('jan@example.com');
    expect(invitePattern('@Firma.pl')).toBe('@firma.pl');
  });
  it('złe wzorce', () => {
    for (const bad of ['', 'jan', 'jan@', '@firma', 'jan@@firma.pl', 'jan kowalski@firma.pl', 'jan@firma.pl@x.pl']) expect(invitePattern(bad), bad).toBeNull();
  });
  it('dopasowanie jak hook', () => {
    expect(isDomainInvite('@firma.pl')).toBe(true);
    expect(inviteMatches('@firma.pl', 'Ktos@Firma.pl')).toBe(true);
    expect(inviteMatches('@firma.pl', 'ktos@nie-firma.pl')).toBe(false);
    expect(inviteMatches('@firma.pl', 'ktos@dzial.firma.pl')).toBe(false);
    expect(inviteMatches('jan@example.com', 'JAN@example.com')).toBe(true);
    expect(inviteMatches('jan@example.com', 'anna@example.com')).toBe(false);
  });
  it('link i wiadomość z zaproszeniem', () => {
    expect(appInviteLink('https://app.example//')).toBe('https://app.example/');
    expect(appInviteMessage('jan@example.com', 'https://app.example/').body).toContain('zaloguj się adresem jan@example.com');
    expect(appInviteMessage('@firma.pl', 'https://app.example/').body).toContain('z domeny firma.pl');
    const mailto = appInviteMailto('jan+tp@example.com', 'https://app.example/');
    expect(mailto?.startsWith('mailto:jan%2Btp@example.com?subject=Zaproszenie%20do%20Task%20Plannera&body=')).toBe(true);
    expect(decodeURIComponent(mailto!.split('body=')[1]!)).toContain('https://app.example/');
    expect(appInviteMailto('@firma.pl', 'https://app.example/')).toBeNull();
  });
});

describe('zaproszenia według roli', () => {
  it('zapraszający dodaje tylko dokładne adresy', () => {
    expect(invitePatternFor(' Jan@Example.com ', 'inviter')).toBe('jan@example.com');
    expect(invitePatternFor('@firma.pl', 'inviter')).toBeNull();
    expect(invitePatternFor('@firma.pl', 'admin')).toBe('@firma.pl');
    expect(invitePatternFor('jan', 'admin')).toBeNull();
  });
  it('opis karty zależy od roli', () => {
    expect(invitesIntro('admin')).toContain('administrator');
    expect(invitesIntro('inviter')).toContain('dokładny adres');
  });
});
