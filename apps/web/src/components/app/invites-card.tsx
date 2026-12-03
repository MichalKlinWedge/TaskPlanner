"use client";

/**
 * Ustawienia → „Zaproszenia” (v1.x): lista adresów i domen, z których można założyć konto
 * (`allowed_emails`, hook `hook_before_user_created`). Widoczna dla administratora (`app_admins`) i dla
 * osób, którym nadał uprawnienie do zapraszania (`app_inviters`, RPC `app_role`) — te widzą tylko własne
 * wpisy i nie dodają domen. Czyta i zmienia listę przez RPC na serwerze — wymaga sieci.
 */
import { APP_INVITERS_NOTE, INVITE_STATE, appInviteLink, appInviteMailto, inviteState, invitePatternFor, invitesIntro, invitesSummary, isDomainInvite, plural, type AppRole, type InviteState } from "@taskplanner/core";
import { useCallback, useEffect, useState, type FormEvent } from "react";

import { supabaseBrowser } from "@/lib/supabase-browser";

import { SettingsSection } from "./settings-section";
import { Button, Input, Notice } from "./ui";

interface Invite {
  pattern: string;
  note: string | null;
  created_at: string;
  accounts: number;
  invited_by_email: string | null;
  mine: boolean;
  /** Pierwsze konto z tego adresu / domeny i ostatnie logowanie (brak na serwerze sprzed migracji `*_v1x_invites_status.sql`). */
  account_created_at?: string | null;
  last_sign_in_at?: string | null;
}

interface Inviter {
  user_id: string;
  email: string;
  created_at: string;
  granted_by_email: string | null;
  invites: number;
}

const date = (iso: string) => new Date(iso).toLocaleDateString("pl-PL", { dateStyle: "medium" });
const dateTime = (iso: string) => new Date(iso).toLocaleString("pl-PL", { dateStyle: "medium", timeStyle: "short" });

const STATE_DOT: Record<InviteState, string> = { active: "bg-green-500", unconfirmed: "bg-amber-500", waiting: "bg-gray-400" };

/** Czy ktoś przyjął zaproszenie: konto z tego adresu i ostatnie logowanie. */
function InviteStatus({ invite }: { invite: Invite }) {
  const state = inviteState(invite.accounts, invite.last_sign_in_at ?? null);
  const domain = isDomainInvite(invite.pattern);
  const text =
    state === "active"
      ? `${domain ? `${plural(invite.accounts, ["konto", "konta", "kont"])} · ostatnie` : "Zalogowano · ostatnie"} logowanie ${dateTime(invite.last_sign_in_at!)}`
      : state === "unconfirmed"
        ? `${INVITE_STATE.unconfirmed}${invite.account_created_at ? ` (${date(invite.account_created_at)})` : ""}`
        : domain
          ? "Nikt z tej domeny jeszcze się nie zalogował"
          : INVITE_STATE.waiting;
  return (
    <div className="flex items-center gap-1.5 truncate text-xs" data-testid="app-invite-status" data-state={state}>
      <span aria-hidden className={`inline-block size-2 shrink-0 rounded-full ${STATE_DOT[state]}`} />
      <span className={state === "active" ? "" : "opacity-70"}>{text}</span>
    </div>
  );
}

/**
 * Rola konta w zaproszeniach (z serwera): `admin`, `inviter`, `false` — żadna albo bez sieci, `null` — jeszcze
 * nie wiadomo. Gdy serwer nie zna jeszcze `app_role` (migracja niewdrożona), pyta o `is_app_admin`.
 */
export function useAppRole(): AppRole | false | null {
  const [role, setRole] = useState<AppRole | false | null>(null);
  useEffect(() => {
    let alive = true;
    const client = supabaseBrowser();
    void client.rpc("app_role").then(async ({ data, error }) => {
      let next: AppRole | false = data === "admin" || data === "inviter" ? data : false;
      if (error) next = (await client.rpc("is_app_admin")).data === true ? "admin" : false;
      if (alive) setRole(next);
    });
    return () => {
      alive = false;
    };
  }, []);
  return role;
}

export function InvitesCard({ role }: { role: AppRole }) {
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [pattern, setPattern] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabaseBrowser().rpc("list_invites");
    if (e) setError(navigator.onLine ? `Nie udało się wczytać listy: ${e.message}` : "Lista jest na serwerze — wczyta się po powrocie sieci.");
    // Bez czyszczenia błędu: `act` wczytuje listę po akcji, a jej odmowa ma zostać na ekranie.
    else setInvites(data as Invite[]);
  }, []);

  useEffect(() => {
    // Wczytanie przy pierwszym otwarciu sekcji (zapytanie do serwera, nie do lokalnej bazy).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const normalized = invitePatternFor(pattern, role);
  const summary = invites ? invitesSummary(invites.map((i) => ({ pattern: i.pattern, accounts: i.accounts, lastSignInAt: i.last_sign_in_at ?? null }))) : null;
  const admin = role === "admin";

  const act = async (work: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    const { error: e } = await work();
    if (e) setError(e.message);
    await load();
    setBusy(false);
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    if (!normalized) return;
    void act(async () => {
      const result = await supabaseBrowser().rpc("add_invite", { p_pattern: normalized, p_note: note.trim() || null });
      if (!result.error) {
        setPattern("");
        setNote("");
      }
      return result;
    });
  };

  const remove = (invite: Invite) => {
    const extra = invite.accounts ? ` ${plural(invite.accounts, ["założone konto", "założone konta", "założonych kont"])} zostanie — usuwa się je osobno.` : "";
    if (!window.confirm(`Usunąć ${invite.pattern} z zaproszonych?${extra}`)) return;
    void act(() => supabaseBrowser().rpc("remove_invite", { p_pattern: invite.pattern }));
  };

  /** Aplikacja nie wysyła maili — „Wyślij ponownie” otwiera gotową wiadomość w programie pocztowym. */
  const resend = (invite: Invite) => {
    const mailto = appInviteMailto(invite.pattern, appInviteLink(window.location.origin));
    if (mailto) window.location.href = mailto;
  };

  const copyLink = async (invite: Invite) => {
    const link = appInviteLink(window.location.origin);
    setError(null);
    try {
      await navigator.clipboard.writeText(link);
      setInfo(`Link do aplikacji skopiowany — wyślij go ${isDomainInvite(invite.pattern) ? `osobie z domeny ${invite.pattern.slice(1)}` : invite.pattern}; konto założy się przy pierwszym logowaniu tym adresem.`);
    } catch {
      window.prompt("Skopiuj link do aplikacji:", link);
    }
  };

  return (
    <SettingsSection title="Zaproszenia">
      <p className="mb-3 text-sm opacity-70">{invitesIntro(role)}</p>
      <form onSubmit={add} className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Adres albo domena"
          placeholder={admin ? "jan@example.com albo @firma.pl" : "jan@example.com"}
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          autoComplete="off"
          className="min-w-0 flex-1"
        />
        <Input aria-label="Notatka" placeholder="Notatka (opcjonalnie)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} className="min-w-0 flex-1" />
        <Button kind="primary" type="submit" disabled={busy || !normalized}>
          Zaproś
        </Button>
      </form>
      {pattern.trim() && !normalized ? (
        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
          {admin ? "Wpisz adres e-mail albo domenę z „@” na początku." : isDomainInvite(pattern.trim()) ? "Całą domenę może zaprosić tylko administrator — wpisz dokładny adres." : "Wpisz adres e-mail."}
        </p>
      ) : null}
      {summary ? (
        <p className="mt-3 text-sm opacity-70" data-testid="app-invites-summary">
          {summary}
        </p>
      ) : null}
      {invites === null ? null : invites.length === 0 ? (
        <p className="mt-3 text-sm opacity-60">{admin ? "Lista jest pusta — nikt nowy nie założy konta." : "Nie dodano jeszcze żadnego adresu."}</p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
          {invites.map((invite) => (
            <li key={invite.pattern} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid="app-invite">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">
                  {invite.pattern}
                  {isDomainInvite(invite.pattern) ? <span className="ml-2 text-xs font-normal opacity-60">cała domena</span> : null}
                </div>
                <div className="truncate text-xs opacity-60">
                  {[invite.note, `od ${date(invite.created_at)}`, admin && !invite.mine ? `dodane przez: ${invite.invited_by_email ?? "administratora"}` : null].filter(Boolean).join(" · ")}
                </div>
                <InviteStatus invite={invite} />
              </div>
              <Button kind="ghost" disabled={busy} onClick={() => void copyLink(invite)} title="Link do strony logowania aplikacji — do wysłania zaproszonej osobie">
                Pobierz link udostępnienia
              </Button>
              {isDomainInvite(invite.pattern) ? null : (
                <Button kind="ghost" disabled={busy} onClick={() => resend(invite)} title="Otwiera wiadomość z zaproszeniem w Twoim programie pocztowym">
                  Wyślij ponownie
                </Button>
              )}
              <Button kind="ghost" disabled={busy} onClick={() => remove(invite)} aria-label={`Usuń ${invite.pattern}`}>
                Usuń
              </Button>
            </li>
          ))}
        </ul>
      )}
      {info ? (
        <div className="mt-3">
          <Notice tone="ok">{info}</Notice>
        </div>
      ) : null}
      {error ? (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
      {admin ? <InvitersSection /> : null}
    </SettingsSection>
  );
}

/** Administrator: kto jeszcze może zapraszać do aplikacji (`list_app_inviters`, `grant_app_inviter`, `revoke_app_inviter`). */
function InvitersSection() {
  const [inviters, setInviters] = useState<Inviter[] | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: e } = await supabaseBrowser().rpc("list_app_inviters");
    if (e) setError(navigator.onLine ? `Nie udało się wczytać listy: ${e.message}` : "Lista jest na serwerze — wczyta się po powrocie sieci.");
    else setInviters(data as Inviter[]);
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const act = async (work: () => PromiseLike<{ error: { message: string } | null }>) => {
    setBusy(true);
    setError(null);
    const { error: e } = await work();
    if (e) setError(e.message);
    await load();
    setBusy(false);
  };

  const address = email.trim().toLowerCase();
  const grant = (event: FormEvent) => {
    event.preventDefault();
    if (!address) return;
    void act(async () => {
      const result = await supabaseBrowser().rpc("grant_app_inviter", { p_email: address });
      if (!result.error) setEmail("");
      return result;
    });
  };

  const revoke = (inviter: Inviter) => {
    if (!window.confirm(`Odebrać ${inviter.email} uprawnienie do zapraszania? Dodane przez tę osobę adresy zostaną na liście.`)) return;
    void act(() => supabaseBrowser().rpc("revoke_app_inviter", { p_user: inviter.user_id }));
  };

  return (
    <div className="mt-6 border-t border-[var(--line)] pt-4">
      <h3 className="mb-1 text-sm font-semibold">Kto może zapraszać</h3>
      <p className="mb-3 text-sm opacity-70">{APP_INVITERS_NOTE}</p>
      <form onSubmit={grant} className="flex flex-wrap items-center gap-2">
        <Input
          aria-label="Adres konta"
          placeholder="Adres istniejącego konta"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          autoComplete="off"
          className="min-w-0 flex-1"
        />
        <Button kind="primary" type="submit" disabled={busy || !address}>
          Pozwól zapraszać
        </Button>
      </form>
      {inviters === null ? null : inviters.length === 0 ? (
        <p className="mt-3 text-sm opacity-60">Tylko administratorzy mogą teraz zapraszać.</p>
      ) : (
        <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
          {inviters.map((inviter) => (
            <li key={inviter.user_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2" data-testid="app-inviter">
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{inviter.email}</div>
                <div className="truncate text-xs opacity-60">
                  {[`od ${date(inviter.created_at)}`, inviter.granted_by_email ? `nadane przez: ${inviter.granted_by_email}` : null, inviter.invites ? plural(inviter.invites, ["zaproszony adres", "zaproszone adresy", "zaproszonych adresów"]) : "bez zaproszeń"]
                    .filter(Boolean)
                    .join(" · ")}
                </div>
              </div>
              <Button kind="ghost" disabled={busy} onClick={() => revoke(inviter)} aria-label={`Odbierz uprawnienie ${inviter.email}`}>
                Odbierz
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <div className="mt-3">
          <Notice tone="error">{error}</Notice>
        </div>
      ) : null}
    </div>
  );
}
