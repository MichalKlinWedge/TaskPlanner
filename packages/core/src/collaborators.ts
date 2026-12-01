/**
 * Współpracownicy, uczestnicy zadań i odpowiedzialny (v1.x, pierwsza część „Uczestników zadań” —
 * bez udostępniania). Współpracownik to wpis w książce adresowej użytkownika (zakres osobisty,
 * jak tag): nazwa i opcjonalny e-mail. Uczestnicy i odpowiedzialny tylko opisują zadanie — nikt
 * nie dostaje przez nie dostępu. Odpowiedzialny `null` = twórca zadania (domyślnie).
 *
 * Web i telefon budują zmiany tylko tutaj (`mutateMany`), z cofnięciem tam, gdzie zmiana coś zabiera.
 */
import { inkOn, parseHexColor, readableColor } from './colors.ts';
import { collaboratorId, participantId } from './ids.ts';
import { CollaboratorRow } from './schemas/model.ts';
import { normalizeText } from './search.ts';
import { tagVisibleIn, tagWorkspacesPatch, type TaskOp } from './tasks.ts';

export interface Collaborator {
  id: string;
  name: string;
  email: string | null;
  /** Skrót przy zadaniu; brak = inicjały z nazwy (`collaboratorBadge`). */
  acronym?: string | null;
  /** Kolor znaczka (`#RRGGBB`); brak = domyślny (`collaboratorBadgeColors`). */
  color?: string | null;
  /** Nieaktywny od (ISO); brak = aktywny. */
  archivedAt?: string | null;
  /** Przestrzenie, w których osoba się podpowiada; brak / `null` = wszystkie (jak przy tagach). */
  workspaceIds?: readonly string[] | null;
  /**
   * Cudzy współpracownik znany z udostępnionej przestrzeni (`scope_collaborators`): tylko do
   * wskazania w zadaniach tych przestrzeni (`workspaceIds`), bez edycji i bez e-maila.
   */
  shared?: boolean;
}

/** Wiersz `scope_collaborators` (kopia współpracownika w przestrzeni). */
export interface ScopeCollaborator {
  scopeId: string;
  collaboratorId: string;
  name: string;
  acronym?: string | null;
  color?: string | null;
  archivedAt?: string | null;
}

/** Lokalny wiersz `scope_collaborators` → `ScopeCollaborator`. */
export const scopeCollaborator = (row: Record<string, unknown>): ScopeCollaborator => ({
  scopeId: String(row.scope_id),
  collaboratorId: String(row.collaborator_id),
  name: String(row.name),
  acronym: (row.acronym as string | null) ?? null,
  color: (row.color as string | null) ?? null,
  archivedAt: (row.archived_at as string | null) ?? null,
});

/**
 * Własni współpracownicy i osoby z kopii w przestrzeniach (`shared`, jedna na osobę, z listą
 * przestrzeni, w których jej użyto). Własny wpis wygrywa z kopią tej samej osoby.
 */
export function withSharedCollaborators(own: readonly Collaborator[], copies: readonly ScopeCollaborator[]): Collaborator[] {
  const known = new Set(own.map((c) => c.id));
  const shared = new Map<string, Collaborator & { workspaceIds: string[] }>();
  for (const copy of copies) {
    if (known.has(copy.collaboratorId)) continue;
    const entry = shared.get(copy.collaboratorId);
    if (entry) entry.workspaceIds.push(copy.scopeId);
    else
      shared.set(copy.collaboratorId, {
        id: copy.collaboratorId,
        name: copy.name,
        email: null,
        acronym: copy.acronym ?? null,
        color: copy.color ?? null,
        archivedAt: copy.archivedAt ?? null,
        workspaceIds: [copy.scopeId],
        shared: true,
      });
  }
  return sortCollaborators([...own, ...shared.values()]);
}

/** Tylko własni (książka adresowa w ustawieniach). */
export const ownCollaborators = <T extends Collaborator>(collaborators: readonly T[]): T[] => collaborators.filter((c) => !c.shared);

export interface CollaboratorInput {
  name: string;
  email?: string | null;
  acronym?: string | null;
  /** Kolor znaczka; `null` = domyślny, brak = bez zmiany (nowy — domyślny). */
  color?: string | null;
  /** Status; brak = bez zmiany (nowy — aktywny). */
  active?: boolean;
  /** Przestrzenie, w których osoba się podpowiada; puste = wszystkie, brak = bez zmiany. */
  workspaceIds?: readonly string[];
}

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

const Fields = CollaboratorRow.pick({ name: true, email: true, acronym: true, color: true }).partial({ color: true });

/**
 * Nazwa, e-mail, akronim i kolor z formularza: przycięte, puste e-mail / akronim = brak, kolor jako
 * `#RRGGBB` (`undefined` = bez zmiany); błąd po polsku.
 */
export function collaboratorFields(input: CollaboratorInput): Result<{ name: string; email: string | null; acronym: string | null; color?: string | null }> {
  const email = input.email?.trim() || null;
  const acronym = input.acronym?.trim() || null;
  const color = input.color === undefined ? undefined : input.color && (parseHexColor(input.color) ?? input.color);
  const parsed = Fields.safeParse({ name: input.name, email, acronym, ...(color !== undefined && { color: color || null }) });
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'Niepoprawne dane.' };
  return { ok: true, name: parsed.data.name, email: parsed.data.email, acronym: parsed.data.acronym, ...(parsed.data.color !== undefined && { color: parsed.data.color }) };
}

/** Aktywny = podpowiada się przy zadaniach. */
export const isActiveCollaborator = (collaborator: Pick<Collaborator, 'archivedAt'>): boolean => !collaborator.archivedAt;

/**
 * Czy osoba podpowiada się w przestrzeni (uczestnicy, odpowiedzialny, filtr „Odpowiedzialny”) —
 * ta sama reguła co przy tagach: brak przestrzeni albo brak listy = wszędzie.
 */
export const collaboratorVisibleIn = (collaborator: Pick<Collaborator, 'workspaceIds'>, workspaceId: string | null | undefined): boolean =>
  tagVisibleIn({ workspaceIds: collaborator.workspaceIds ?? null }, workspaceId ?? null);

/**
 * Współpracownicy do pokazania w przestrzeni; `keep` — ukryci tam, ale już przy zadaniu albo
 * zaznaczeni w filtrze (nie mogą zniknąć z wyboru).
 */
export function collaboratorsForWorkspace<T extends Collaborator>(collaborators: readonly T[], workspaceId: string | null | undefined, keep: Iterable<string | null | undefined> = []): T[] {
  const kept = new Set(keep);
  return collaborators.filter((c) => kept.has(c.id) || collaboratorVisibleIn(c, workspaceId));
}

/** Współpracownik o tej nazwie (bez wielkości liter i polskich znaków). */
export const findCollaborator = (collaborators: readonly Collaborator[], name: string): Collaborator | undefined => {
  const needle = normalizeText(name.trim());
  return needle ? collaborators.find((c) => normalizeText(c.name) === needle) : undefined;
};

/** Alfabetycznie po polsku (lista w ustawieniach i w wyborze). */
export const sortCollaborators = <T extends Collaborator>(collaborators: readonly T[]): T[] =>
  [...collaborators].sort((a, b) => a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' }) || (a.id < b.id ? -1 : 1));

/** Podpowiedzi do pola „+ osoba”: aktywni, po nazwie, akronimie albo e-mailu, bez już wybranych. */
export function collaboratorMatches(collaborators: readonly Collaborator[], query: string, exclude: readonly string[] = [], limit = 8): Collaborator[] {
  const needle = normalizeText(query.trim());
  const skip = new Set(exclude);
  return sortCollaborators(collaborators.filter((c) => !skip.has(c.id) && isActiveCollaborator(c) && (!needle || normalizeText(c.name).includes(needle) || normalizeText(c.acronym ?? '') === needle || (c.email ?? '').toLowerCase().includes(needle)))).slice(0, limit);
}

/**
 * Nowy współpracownik albo zmiana istniejącego. Nowy dostaje id z nazwy (`collaboratorId`), więc ta
 * sama osoba dodana na dwóch urządzeniach offline to jeden wiersz, a dodanie usuniętej — jej przywrócenie.
 */
export function collaboratorSaveOps(
  userId: string,
  collaborators: readonly Collaborator[],
  input: CollaboratorInput,
  existing?: Collaborator,
  now: Date | string = new Date(),
): Result<{ id: string; ops: TaskOp[] }> {
  const fields = collaboratorFields(input);
  if (!fields.ok) return fields;
  const twin = findCollaborator(ownCollaborators(collaborators), fields.name);
  if (twin && twin.id !== existing?.id) return { ok: false, error: `„${twin.name}” już jest na liście współpracowników.` };
  if (!existing) {
    // Ten sam id co osoba usunięta albo dodana równolegle na innym urządzeniu: bez podanego e-maila
    // nie nadpisujemy tamtego (nowy wiersz i tak ma pusty).
    const id = collaboratorId(userId, fields.name);
    const patch = {
      scope_id: userId,
      name: fields.name,
      ...(fields.email && { email: fields.email }),
      ...(fields.acronym && { acronym: fields.acronym }),
      ...(fields.color && { color: fields.color }),
      ...(input.active !== undefined && { archived_at: input.active ? null : new Date(now).toISOString() }),
      ...(input.workspaceIds?.length && tagWorkspacesPatch(input.workspaceIds)),
      deleted_at: null,
    };
    return { ok: true, id, ops: [{ table: 'collaborators', id, patch }] };
  }
  const patch: Record<string, unknown> = {};
  if (fields.name !== existing.name) patch.name = fields.name;
  if (fields.email !== existing.email) patch.email = fields.email;
  if (fields.acronym !== (existing.acronym ?? null)) patch.acronym = fields.acronym;
  if (fields.color !== undefined && fields.color !== (existing.color ?? null)) patch.color = fields.color;
  if (input.active !== undefined && input.active !== isActiveCollaborator(existing)) patch.archived_at = input.active ? null : new Date(now).toISOString();
  if (input.workspaceIds) {
    const next = tagWorkspacesPatch(input.workspaceIds).workspace_ids;
    const same = (next ?? []).length === (existing.workspaceIds ?? []).length && (next ?? []).every((id) => existing.workspaceIds?.includes(id));
    if (!same) patch.workspace_ids = next;
  }
  return { ok: true, id: existing.id, ops: Object.keys(patch).length ? [{ table: 'collaborators', id: existing.id, patch }] : [] };
}

/**
 * Usunięcie współpracownika: znika z uczestników zadań, a zadania, za które odpowiadał, wracają do
 * twórcy. `undo` przywraca wszystko (te same id).
 */
export function deleteCollaboratorOps(
  collaborator: Pick<Collaborator, 'id'>,
  usage: { assignedTaskIds: readonly string[]; participantRowIds: readonly string[] },
  now: Date | string,
): { ops: TaskOp[]; undo: TaskOp[] } {
  const at = new Date(now).toISOString();
  return {
    ops: [
      ...usage.assignedTaskIds.map((id): TaskOp => ({ table: 'tasks', id, patch: { assignee_id: null } })),
      ...usage.participantRowIds.map((id): TaskOp => ({ table: 'task_participants', id, patch: { deleted_at: at } })),
      { table: 'collaborators', id: collaborator.id, patch: { deleted_at: at } },
    ],
    undo: [
      { table: 'collaborators', id: collaborator.id, patch: { deleted_at: null } },
      ...usage.participantRowIds.map((id): TaskOp => ({ table: 'task_participants', id, patch: { deleted_at: null } })),
      ...usage.assignedTaskIds.map((id): TaskOp => ({ table: 'tasks', id, patch: { assignee_id: collaborator.id } })),
    ],
  };
}

// ── Przejęcie osoby z udostępnionej przestrzeni ─────────────────────────────────────────────

/**
 * Własny wpis, na który przejdzie cudza osoba (`shared`): własny o tej samej nazwie (np. ten sam
 * człowiek wpisany przez dwie osoby) albo nowy — `null`.
 */
export const takeOverTarget = (collaborators: readonly Collaborator[], shared: Pick<Collaborator, 'name'>): Collaborator | null =>
  findCollaborator(ownCollaborators(collaborators), shared.name) ?? null;

/** Użycie cudzej osoby w przestrzeniach, które się przejmuje (z lokalnej bazy). */
export interface TakeOverUsage {
  /** Zadania z tą osobą jako odpowiedzialną. */
  assignedTaskIds: readonly string[];
  /** Jej wiersze uczestnictwa (`task_participants`). */
  participations: readonly { id: string; taskId: string }[];
  /** Zadania, w których wpis docelowy (`takeOverTarget`) już jest uczestnikiem. */
  targetParticipantTaskIds: readonly string[];
}

/**
 * „Przejmij”: cudza osoba (kopia z przestrzeni, np. po poprzednim właścicielu, którego wpisu nikt już
 * nie zmieni) staje się własnym współpracownikiem — nowym (nazwa, akronim, kolor, przestrzenie) albo
 * istniejącym o tej nazwie (dostaje przestrzenie, jeśli ma listę) — a zadania przestrzeni
 * (`usage`) przechodzą na niego: odpowiedzialny i uczestnicy. Jedna paczka z cofnięciem; serwer
 * usuwa nieużywaną kopię, gdy jej autor nie jest już członkiem przestrzeni.
 */
export function takeOverCollaboratorOps(
  userId: string,
  collaborators: readonly Collaborator[],
  shared: Collaborator,
  spaces: readonly string[],
  usage: TakeOverUsage,
  now: Date | string = new Date(),
): Result<{ collaboratorId: string; created: boolean; ops: TaskOp[]; undo: TaskOp[] }> {
  const at = new Date(now).toISOString();
  const ops: TaskOp[] = [];
  const undo: TaskOp[] = [];
  const twin = takeOverTarget(collaborators, shared);
  let id: string;
  if (twin) {
    id = twin.id;
    const missing = spaces.filter((s) => twin.workspaceIds?.length && !twin.workspaceIds.includes(s));
    if (missing.length) {
      ops.push({ table: 'collaborators', id, patch: tagWorkspacesPatch([...(twin.workspaceIds ?? []), ...missing]) });
      undo.push({ table: 'collaborators', id, patch: { workspace_ids: [...(twin.workspaceIds ?? [])] } });
    }
  } else {
    const saved = collaboratorSaveOps(userId, collaborators, { name: shared.name, acronym: shared.acronym ?? null, color: shared.color ?? null, active: isActiveCollaborator(shared), workspaceIds: spaces });
    if (!saved.ok) return saved;
    id = saved.id;
    ops.push(...saved.ops);
    undo.push({ table: 'collaborators', id, patch: { deleted_at: at } });
  }
  for (const taskId of usage.assignedTaskIds) {
    ops.push(...assignTaskOps(taskId, id));
    undo.unshift(...assignTaskOps(taskId, shared.id));
  }
  const already = new Set(usage.targetParticipantTaskIds);
  for (const row of usage.participations) {
    ops.push({ table: 'task_participants', id: row.id, patch: { deleted_at: at } });
    undo.unshift({ table: 'task_participants', id: row.id, patch: { deleted_at: null } });
    if (already.has(row.taskId)) continue;
    already.add(row.taskId);
    ops.push(...addParticipantOps(row.taskId, id));
    undo.unshift({ table: 'task_participants', id: participantId(row.taskId, id), patch: { deleted_at: at } });
  }
  return { ok: true, collaboratorId: id, created: !twin, ops, undo };
}

// ── Uczestnicy zadania ───────────────────────────────────────────────────────────────────────

/** Dodanie współpracownika do uczestników (powtórka i ponowne dodanie usuniętego — ten sam wiersz). */
export const addParticipantOps = (taskId: string, collaboratorId: string): TaskOp[] => [
  { table: 'task_participants', id: participantId(taskId, collaboratorId), patch: { task_id: taskId, collaborator_id: collaboratorId, deleted_at: null } },
];

export function removeParticipantOps(taskId: string, collaboratorId: string, now: Date | string): { ops: TaskOp[]; undo: TaskOp[] } {
  const id = participantId(taskId, collaboratorId);
  return {
    ops: [{ table: 'task_participants', id, patch: { deleted_at: new Date(now).toISOString() } }],
    undo: [{ table: 'task_participants', id, patch: { deleted_at: null } }],
  };
}

/**
 * Uczestnik z pola tekstowego: istniejący współpracownik o tej nazwie albo nowy (jedna paczka:
 * współpracownik, potem uczestnik — serwer sprawdza dostęp do współpracownika). Nowy dostaje
 * przestrzeń zadania (`workspaceId`, jak nowy tag); istniejącego nie zmienia. `members` —
 * podpowiedzi z kont przestrzeni (`memberCandidates`): ich e-mail albo nazwa (gdy nie ma już wpisu
 * o tej nazwie) zakłada wpis z adresem konta (`memberCollaboratorOps`).
 */
export function addParticipantByNameOps(
  userId: string,
  collaborators: readonly Collaborator[],
  taskId: string,
  name: string,
  workspaceId?: string | null,
  members: readonly MemberCandidate[] = [],
): Result<{ collaboratorId: string; created: boolean; name: string; ops: TaskOp[] }> {
  const typed = name.trim();
  const viaMember = (member: MemberCandidate) => {
    const result = memberCollaboratorOps(userId, collaborators, member, workspaceId);
    return result.ok ? { ...result, created: result.created !== null, ops: [...result.ops, ...addParticipantOps(taskId, result.collaboratorId)] } : result;
  };
  const email = typed.includes('@') ? typed.toLowerCase() : null;
  const byEmail = workspaceId && email ? members.find((m) => m.email === email) : undefined;
  if (byEmail) return viaMember(byEmail);
  // Osoba z innej udostępnionej przestrzeni nie da się tu wskazać (serwer: TP003) — wtedy własny wpis.
  const usable = collaborators.filter((c) => !c.shared || collaboratorVisibleIn(c, workspaceId));
  const sameEmail = email ? ownCollaborators(usable).filter((c) => c.email?.trim().toLowerCase() === email) : [];
  const known = findCollaborator(usable, name) ?? sameEmail.find(isActiveCollaborator) ?? sameEmail[0];
  if (known) return { ok: true, collaboratorId: known.id, created: false, name: known.name, ops: addParticipantOps(taskId, known.id) };
  const byName = workspaceId ? members.find((m) => normalizeText(m.name) === normalizeText(typed)) : undefined;
  if (byName) return viaMember(byName);
  const saved = collaboratorSaveOps(userId, collaborators, { name, ...(workspaceId && { workspaceIds: [workspaceId] }) });
  if (!saved.ok) return saved;
  return { ok: true, collaboratorId: saved.id, created: true, name: typed, ops: [...saved.ops, ...addParticipantOps(taskId, saved.id)] };
}

// ── Konta członków przestrzeni jako podpowiedzi ─────────────────────────────────────────────

/** Członek przestrzeni z `workspace_sharing` (wystarczy to, czego używają podpowiedzi). */
export interface MemberAccount {
  userId: string;
  email: string;
  me?: boolean;
}

/**
 * Konto z przestrzeni zadania, którego nie da się jeszcze w niej wskazać: bez aktywnego wpisu
 * widocznego w tej przestrzeni. `collaboratorId` — własny wpis z tym e-mailem (nieaktywny albo
 * ukryty w tej przestrzeni), który wybór przywróci; `null` — wybór założy nowy.
 */
export interface MemberCandidate {
  userId: string;
  email: string;
  name: string;
  collaboratorId: string | null;
}

/**
 * Podpowiedzi z kont członków przestrzeni (poza zalogowanym) w polach „Odpowiedzialny” i „+ osoba”.
 * Pomija konta, które już mają aktywny wpis widoczny w przestrzeni: własny z tym e-mailem albo
 * połączony z kontem po stronie serwera (`linked` — `scope_collaborators.collaborator_id` → `user_id`
 * tej przestrzeni). Alfabetycznie po nazwie.
 */
export function memberCandidates(
  members: readonly MemberAccount[],
  collaborators: readonly Collaborator[],
  workspaceId: string,
  linked: readonly { collaboratorId: string; userId: string | null }[] = [],
): MemberCandidate[] {
  const visible = collaboratorsForWorkspace(collaborators, workspaceId).filter(isActiveCollaborator);
  const visibleIds = new Set(visible.map((c) => c.id));
  const linkedUsers = new Set(linked.filter((l) => l.userId && visibleIds.has(l.collaboratorId)).map((l) => l.userId));
  const own = ownCollaborators(collaborators);
  const result: MemberCandidate[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const email = member.email.trim().toLowerCase();
    if (member.me || !email || seen.has(email) || linkedUsers.has(member.userId)) continue;
    seen.add(email);
    const mine = own.filter((c) => c.email?.trim().toLowerCase() === email);
    if (mine.some((c) => visibleIds.has(c.id))) continue;
    const existing = mine.find(isActiveCollaborator) ?? mine[0];
    result.push({ userId: member.userId, email, name: existing?.name ?? (nameFromEmail(email) || email).slice(0, 100), collaboratorId: existing?.id ?? null });
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, 'pl', { sensitivity: 'base' }) || a.email.localeCompare(b.email));
}

/**
 * Wpis dla konta z przestrzeni (`memberCandidates`): istniejący z tym e-mailem wraca do aktywnych
 * i dostaje przestrzeń (jeśli ma listę przestrzeni), wpis o tej nazwie bez e-maila dostaje adres,
 * a inaczej powstaje nowy (nazwa z e-maila, adres konta, przestrzeń zadania) — po e-mailu serwer
 * łączy go z kontem (przypomnienia osoby odpowiedzialnej). `created` — nazwa nowego wpisu.
 */
export function memberCollaboratorOps(
  userId: string,
  collaborators: readonly Collaborator[],
  member: MemberCandidate,
  workspaceId: string | null | undefined,
  now: Date | string = new Date(),
): Result<{ collaboratorId: string; created: string | null; name: string; ops: TaskOp[] }> {
  const own = ownCollaborators(collaborators);
  const reuse = (person: Collaborator, email: string | null) => {
    const spaces = workspaceId && person.workspaceIds?.length && !person.workspaceIds.includes(workspaceId) ? [...person.workspaceIds, workspaceId] : undefined;
    const saved = collaboratorSaveOps(userId, collaborators, { name: person.name, email, acronym: person.acronym ?? null, active: true, ...(spaces && { workspaceIds: spaces }) }, person, now);
    return saved.ok ? { ok: true as const, collaboratorId: person.id, created: null, name: person.name, ops: saved.ops } : saved;
  };
  const existing = own.find((c) => c.id === member.collaboratorId) ?? own.find((c) => c.email?.trim().toLowerCase() === member.email);
  if (existing) return reuse(existing, existing.email);
  let name = member.name.trim() || member.email;
  const twin = findCollaborator(own, name);
  if (twin && !twin.email) return reuse(twin, member.email);
  if (twin) name = member.email;
  name = name.slice(0, 100);
  const saved = collaboratorSaveOps(userId, collaborators, { name, email: member.email, active: true, ...(workspaceId && { workspaceIds: [workspaceId] }) }, undefined, now);
  return saved.ok ? { ok: true, collaboratorId: saved.id, created: name, name, ops: saved.ops } : saved;
}

// ── Odpowiedzialny ───────────────────────────────────────────────────────────────────────────

/** Odpowiedzialny za zadanie; `null` = twórca. */
export const assignTaskOps = (taskId: string, collaboratorId: string | null): TaskOp[] => [{ table: 'tasks', id: taskId, patch: { assignee_id: collaboratorId } }];

/** Etykieta twórcy zadania: „Ty” (zadanie z tego konta albo jeszcze niewysłane) lub „Twórca zadania”. */
export const creatorLabel = (createdBy: string | null | undefined, userId: string): string => (!createdBy || createdBy === userId ? 'Ty' : 'Twórca zadania');

/**
 * Kto odpowiada za zadanie: współpracownik albo twórca. Usunięty / nieznany współpracownik (np.
 * jeszcze niezsynchronizowany) — twórca, jak w bazie po usunięciu.
 */
export function assigneeOf(assigneeId: string | null | undefined, collaborators: readonly Collaborator[]): Collaborator | null {
  return assigneeId ? (collaborators.find((c) => c.id === assigneeId) ?? null) : null;
}

/** Znaczek przy zadaniu: akronim osoby albo inicjały z nazwy. */
export const collaboratorBadge = (collaborator: Pick<Collaborator, 'name' | 'acronym'>): string => collaborator.acronym?.trim() || initials(collaborator.name);

/** Kolory znaczka osoby w jej kolorze: pełny (odpowiedzialny) i obrys (uczestnik). */
export interface BadgeColors {
  /** Tło pełnego znaczka. */
  fill: string;
  /** Tekst na pełnym znaczku (biały albo prawie czarny). */
  ink: string;
  /** Obrys i tekst znaczka z obrysem — czytelne na tle `background`. */
  line: string;
}

/**
 * Kolory znaczka współpracownika (`color`) na tle `background`; bez koloru (albo zły zapis) — `null`,
 * czyli domyślny wygląd aplikacji. `text` = kolor tekstu motywu, do którego zbliża się za jasny / za
 * ciemny obrys (`readableColor`).
 */
export function collaboratorBadgeColors(collaborator: Pick<Collaborator, 'color'> | null | undefined, background: string, text: string): BadgeColors | null {
  const color = collaborator?.color ? parseHexColor(collaborator.color) : null;
  if (!color) return null;
  return { fill: color, ink: inkOn(color), line: readableColor(color, background, text) };
}

/** Kolejność listy współpracowników: aktywni, potem nieaktywni, w grupie alfabetycznie. */
export const collaboratorsByStatus = <T extends Collaborator>(collaborators: readonly T[]): T[] => {
  const sorted = sortCollaborators(collaborators);
  return [...sorted.filter(isActiveCollaborator), ...sorted.filter((c) => !isActiveCollaborator(c))];
};

/**
 * Wybór odpowiedzialnego: aktywni i obecny odpowiedzialny (także nieaktywny — żeby lista pokazała,
 * kto jest wybrany).
 */
export const assigneeChoices = <T extends Collaborator>(collaborators: readonly T[], currentId: string | null | undefined): T[] =>
  sortCollaborators(collaborators.filter((c) => isActiveCollaborator(c) || c.id === currentId));

/** Własne konto przy wyborze odpowiedzialnego. */
export interface SelfAccount {
  userId: string;
  email: string | null;
  /** Nazwa z profilu. */
  displayName?: string | null;
}

/**
 * „Ja” wśród współpracowników: własny wpis z e-mailem konta (aktywny pierwszy), potem cudzy wpis
 * połączony z tym kontem w przestrzeni zadania (`linked` — id z `scope_collaborators.user_id`).
 */
export function selfCollaborator<T extends Collaborator>(collaborators: readonly T[], self: Pick<SelfAccount, 'email'>, linked: readonly string[] = []): T | null {
  const email = self.email?.trim().toLowerCase();
  const own = email ? ownCollaborators(collaborators).filter((c) => c.email?.trim().toLowerCase() === email) : [];
  return own.find(isActiveCollaborator) ?? own[0] ?? collaborators.find((c) => c.shared && isActiveCollaborator(c) && linked.includes(c.id)) ?? null;
}

/** Nazwa własnego wpisu: istniejącego albo tego, który powstanie (z profilu, potem z e-maila). */
export const selfName = (collaborators: readonly Collaborator[], self: SelfAccount, linked: readonly string[] = []): string =>
  selfCollaborator(collaborators, self, linked)?.name ?? (self.displayName?.trim() || (self.email && nameFromEmail(self.email)) || 'Ja').slice(0, 100);

/**
 * Jawne wskazanie siebie jako odpowiedzialnego. Bez własnego wpisu powstaje współpracownik z nazwą
 * z profilu i e-mailem konta (po nim serwer łączy wpis z kontem — automatyczne przypomnienia);
 * wpis o tej nazwie bez e-maila dostaje go, a o tej nazwie z innym adresem to inna osoba.
 * Nieaktywny własny wpis wraca do aktywnych.
 */
export function assignSelfOps(
  collaborators: readonly Collaborator[],
  self: SelfAccount,
  taskId: string,
  linked: readonly string[] = [],
  now: Date | string = new Date(),
): Result<{ collaboratorId: string; /** Nazwa nowego wpisu; `null` — już był. */ created: string | null; ops: TaskOp[] }> {
  const done = (id: string, ops: TaskOp[], created: string | null = null) => ({ ok: true as const, collaboratorId: id, created, ops: [...ops, ...assignTaskOps(taskId, id)] });
  const me = selfCollaborator(collaborators, self, linked);
  if (me) return done(me.id, isActiveCollaborator(me) ? [] : [{ table: 'collaborators', id: me.id, patch: { archived_at: null } }]);
  let name = selfName(collaborators, self, linked);
  const twin = findCollaborator(ownCollaborators(collaborators), name);
  if (twin && (!twin.email || !self.email)) {
    const saved = collaboratorSaveOps(self.userId, collaborators, { name: twin.name, email: twin.email ?? self.email, acronym: twin.acronym, active: true }, twin, now);
    return saved.ok ? done(twin.id, saved.ops) : saved;
  }
  if (twin) name = `${name.slice(0, 95)} (ja)`;
  const saved = collaboratorSaveOps(self.userId, collaborators, { name, email: self.email, active: true }, undefined, now);
  return saved.ok ? done(saved.id, saved.ops, name) : saved;
}

/** Inicjały do znaczka na wierszu zadania: „Anna Nowak” → „AN”, „ania” → „A”. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  return words
    .slice(0, 2)
    .map((w) => Array.from(w)[0]!.toLocaleUpperCase('pl'))
    .join('');
}

/** Osoba stojąca za kontem (np. autor dokumentu) do znaczka przy nazwie. */
export interface AccountPerson {
  name: string;
  badge: string;
  /** Kolor znaczka (`collaborators.color`); `null` = domyślny. */
  color: string | null;
  /** Własne konto (albo brak autora — wiersz jeszcze niezsynchronizowany). */
  me: boolean;
}

/**
 * Konto → osoba: własny wpis współpracownika z e-mailem konta, wpis połączony z kontem w przestrzeni
 * (`linked` = `scope_collaborators.user_id`), dla innych kont też własny wpis z e-mailem członka
 * przestrzeni (`members`, tylko online), a bez wpisu — nazwa z e-maila członka. Nic nie wiadomo —
 * „Inna osoba” ze znaczkiem „?”.
 */
export function accountPerson(
  accountId: string | null | undefined,
  ctx: {
    self: SelfAccount;
    collaborators: readonly Collaborator[];
    linked?: readonly { collaboratorId: string; userId: string | null }[];
    members?: readonly { userId: string; email: string }[];
  },
): AccountPerson {
  const linkedTo = (user: string) => (ctx.linked ?? []).filter((l) => l.userId === user).map((l) => l.collaboratorId);
  const from = (c: Collaborator, me: boolean): AccountPerson => ({ name: c.name, badge: collaboratorBadge(c), color: c.color ?? null, me });
  if (!accountId || accountId === ctx.self.userId) {
    const own = selfCollaborator(ctx.collaborators, ctx.self, linkedTo(ctx.self.userId));
    if (own) return from(own, true);
    const name = selfName(ctx.collaborators, ctx.self);
    return { name, badge: initials(name) || '?', color: null, me: true };
  }
  const email = ctx.members?.find((m) => m.userId === accountId)?.email ?? null;
  const linked = linkedTo(accountId);
  const person = selfCollaborator(ctx.collaborators, { email }, linked) ?? ctx.collaborators.find((c) => linked.includes(c.id));
  if (person) return from(person, false);
  const name = email ? nameFromEmail(email) || email : 'Inna osoba';
  return { name, badge: email ? initials(name) || '?' : '?', color: null, me: false };
}

// ── Osoby z udostępnionych przestrzeni ───────────────────────────────────────────────────────

/** Członkowie i zaproszenia jednej przestrzeni (`workspace_sharing`). */
export interface SpaceSharing {
  workspaceId: string;
  workspace: string;
  members: readonly { email: string; role: 'owner' | 'editor' | 'viewer'; me?: boolean; joinedAt?: string | null }[];
  invites?: readonly { email: string; role: 'editor' | 'viewer'; expired?: boolean }[];
}

/** Konto (albo zaproszony adres) z przestrzeni, z rolą w każdej z nich. */
export interface SpacePerson {
  email: string;
  /** `joinedAt` — kiedy dołączył (`null` — zaproszenie albo członek sprzed zapisywania tej daty). */
  spaces: { workspaceId: string; workspace: string; role: 'owner' | 'editor' | 'viewer'; pending: boolean; joinedAt: string | null }[];
  /** Własny współpracownik z tym adresem (już na liście). */
  collaboratorId: string | null;
}

/**
 * Osoby z udostępnionych przestrzeni bez zalogowanego: konta członków i ważne zaproszenia, jedna
 * pozycja na adres (bez wielkości liter), alfabetycznie; `collaboratorId` — własny wpis z tym e-mailem.
 */
export function spacePeople(spaces: readonly SpaceSharing[], own: readonly Collaborator[]): SpacePerson[] {
  const byEmail = new Map<string, SpacePerson>();
  const mine = new Map(ownCollaborators(own).filter((c) => c.email).map((c) => [c.email!.toLowerCase(), c.id]));
  const add = (email: string, space: SpacePerson['spaces'][number]) => {
    const key = email.trim().toLowerCase();
    if (!key) return;
    const person = byEmail.get(key) ?? { email: key, spaces: [], collaboratorId: mine.get(key) ?? null };
    if (!person.spaces.some((s) => s.workspaceId === space.workspaceId)) person.spaces.push(space);
    byEmail.set(key, person);
  };
  for (const space of spaces) {
    const me = space.members.find((m) => m.me)?.email.toLowerCase();
    for (const m of space.members) if (!m.me && m.email.toLowerCase() !== me) add(m.email, { workspaceId: space.workspaceId, workspace: space.workspace, role: m.role, pending: false, joinedAt: m.joinedAt ?? null });
    for (const i of space.invites ?? []) if (!i.expired) add(i.email, { workspaceId: space.workspaceId, workspace: space.workspace, role: i.role, pending: true, joinedAt: null });
  }
  return [...byEmail.values()].sort((a, b) => a.email.localeCompare(b.email));
}

/** Nazwa na start z adresu: „jan.kowalski@firma.pl” → „Jan Kowalski”. */
export function nameFromEmail(email: string): string {
  const local = email.split('@')[0] ?? '';
  return local
    .split(/[._-]+/u)
    .filter(Boolean)
    .map((w) => w.charAt(0).toLocaleUpperCase('pl') + w.slice(1))
    .join(' ')
    .slice(0, 100);
}
