import { describe, expect, it } from 'vitest';

import {
  accountPerson,
  addParticipantByNameOps,
  addParticipantOps,
  assigneeChoices,
  assigneeOf,
  assignSelfOps,
  collaboratorBadge,
  collaboratorBadgeColors,
  collaboratorFields,
  collaboratorsByStatus,
  collaboratorMatches,
  collaboratorSaveOps,
  collaboratorsForWorkspace,
  collaboratorVisibleIn,
  creatorLabel,
  deleteCollaboratorOps,
  findCollaborator,
  initials,
  memberCandidates,
  memberCollaboratorOps,
  nameFromEmail,
  ownCollaborators,
  removeParticipantOps,
  scopeCollaborator,
  selfCollaborator,
  selfName,
  sortCollaborators,
  spacePeople,
  takeOverCollaboratorOps,
  takeOverTarget,
  withSharedCollaborators,
  type Collaborator,
  type MemberCandidate,
} from '../collaborators.ts';
import { contrastRatio } from '../colors.ts';
import { collaboratorId, participantId } from '../ids.ts';
import { MODEL } from '../schemas/model.ts';

const USER = '00000000-0000-4000-8000-000000000001';
const TASK = '01900000-0000-7000-8000-000000000001';
const anna: Collaborator = { id: collaboratorId(USER, 'Anna Nowak'), name: 'Anna Nowak', email: 'anna@example.com' };
const lukasz: Collaborator = { id: collaboratorId(USER, 'Łukasz'), name: 'Łukasz', email: null };
const people = [lukasz, anna];

describe('współpracownicy', () => {
  it('pola formularza: przycięte, pusty e-mail = brak, błędy po polsku', () => {
    expect(collaboratorFields({ name: '  Ola ', email: '  ' })).toEqual({ ok: true, name: 'Ola', email: null, acronym: null });
    expect(collaboratorFields({ name: ' ' })).toEqual({ ok: false, error: 'Nazwa nie może być pusta.' });
    expect(collaboratorFields({ name: 'Ola', email: 'ola@' })).toEqual({ ok: false, error: 'Niepoprawny adres e-mail.' });
  });

  it('id z nazwy: ta sama osoba z dwóch urządzeń to jeden wiersz', () => {
    const a = collaboratorSaveOps(USER, [], { name: 'Łukasz' });
    const b = collaboratorSaveOps(USER, [], { name: ' lukasz ' });
    expect(a.ok && b.ok && a.id === b.id).toBe(true);
    expect(a.ok && a.ops).toEqual([{ table: 'collaborators', id: lukasz.id, patch: { scope_id: USER, name: 'Łukasz', deleted_at: null } }]);
    // Ponowne dodanie (ta sama osoba usunięta albo dodana równolegle) z e-mailem go ustawia, bez — nie kasuje.
    const withEmail = collaboratorSaveOps(USER, [], { name: 'Łukasz', email: 'l@example.com' });
    expect(withEmail.ok && withEmail.ops[0]!.patch.email).toBe('l@example.com');
  });

  it('nowa osoba o nazwie, która już jest — błąd; edycja zmienia tylko różniące się pola', () => {
    expect(collaboratorSaveOps(USER, people, { name: 'anna nowak' })).toEqual({ ok: false, error: '„Anna Nowak” już jest na liście współpracowników.' });
    expect(collaboratorSaveOps(USER, people, { name: 'Anna Nowak', email: 'a@n.pl' }, anna)).toEqual({ ok: true, id: anna.id, ops: [{ table: 'collaborators', id: anna.id, patch: { email: 'a@n.pl' } }] });
    expect(collaboratorSaveOps(USER, people, { name: 'Anna Nowak', email: 'anna@example.com' }, anna)).toEqual({ ok: true, id: anna.id, ops: [] });
    expect(collaboratorSaveOps(USER, people, { name: 'Łukasz' }, anna).ok).toBe(false);
  });

  it('wyszukiwanie bez polskich znaków, po e-mailu, bez wybranych; kolejność alfabetyczna', () => {
    expect(findCollaborator(people, 'lukasz')).toBe(lukasz);
    expect(collaboratorMatches(people, 'luk').map((c) => c.name)).toEqual(['Łukasz']);
    expect(collaboratorMatches(people, 'example').map((c) => c.name)).toEqual(['Anna Nowak']);
    expect(collaboratorMatches(people, '', [anna.id]).map((c) => c.name)).toEqual(['Łukasz']);
    expect(sortCollaborators(people).map((c) => c.name)).toEqual(['Anna Nowak', 'Łukasz']);
  });

  it('usunięcie: zadania wracają do twórcy, uczestnicy znikają; cofnięcie przywraca', () => {
    const part = participantId(TASK, anna.id);
    const { ops, undo } = deleteCollaboratorOps(anna, { assignedTaskIds: [TASK], participantRowIds: [part] }, '2026-11-20T10:00:00Z');
    expect(ops).toEqual([
      { table: 'tasks', id: TASK, patch: { assignee_id: null } },
      { table: 'task_participants', id: part, patch: { deleted_at: '2026-11-20T10:00:00.000Z' } },
      { table: 'collaborators', id: anna.id, patch: { deleted_at: '2026-11-20T10:00:00.000Z' } },
    ]);
    expect(undo).toEqual([
      { table: 'collaborators', id: anna.id, patch: { deleted_at: null } },
      { table: 'task_participants', id: part, patch: { deleted_at: null } },
      { table: 'tasks', id: TASK, patch: { assignee_id: anna.id } },
    ]);
  });

  it('operacje przechodzą schematy wierszy', () => {
    const saved = collaboratorSaveOps(USER, [], { name: 'Ola', email: 'ola@example.com' });
    expect(saved.ok && MODEL.collaborators.safeParse({ id: saved.id, acronym: null, color: null, archived_at: null, workspace_ids: null, ...saved.ops[0]!.patch }).success).toBe(true);
    const [op] = addParticipantOps(TASK, anna.id);
    expect(MODEL.task_participants.safeParse({ id: op!.id, ...op!.patch }).success).toBe(true);
  });
});

describe('akronim i status', () => {
  const ewa: Collaborator = { id: collaboratorId(USER, 'Ewa Kot'), name: 'Ewa Kot', email: null, acronym: 'EK2', archivedAt: '2026-11-19T10:00:00.000Z' };
  const all = [...people, ewa];

  it('akronim: przycięty, pusty = brak, najwyżej 5 znaków; znaczek = akronim albo inicjały', () => {
    expect(collaboratorFields({ name: 'Ola', acronym: ' OL ' })).toEqual({ ok: true, name: 'Ola', email: null, acronym: 'OL' });
    expect(collaboratorFields({ name: 'Ola', acronym: ' ' })).toMatchObject({ ok: true, acronym: null });
    expect(collaboratorFields({ name: 'Ola', acronym: 'ABCDEF' })).toEqual({ ok: false, error: 'Akronim: najwyżej 5 znaków.' });
    expect(collaboratorBadge(ewa)).toBe('EK2');
    expect(collaboratorBadge(anna)).toBe('AN');
  });

  it('status: zmiana tylko przy różnicy; nowa osoba może być od razu nieaktywna', () => {
    const at = '2026-11-20T10:00:00.000Z';
    expect(collaboratorSaveOps(USER, all, { name: 'Anna Nowak', email: anna.email, active: false }, anna, at)).toMatchObject({ ops: [{ patch: { archived_at: at } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2', active: true }, ewa, at)).toMatchObject({ ops: [{ patch: { archived_at: null } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2', active: false }, ewa, at)).toMatchObject({ ops: [] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: '' }, ewa, at)).toMatchObject({ ops: [{ patch: { acronym: null } }] });
    const created = collaboratorSaveOps(USER, [], { name: 'Ola', acronym: 'OL', active: false }, undefined, at);
    expect(created.ok && created.ops[0]!.patch).toMatchObject({ acronym: 'OL', archived_at: at });
    expect(created.ok && MODEL.collaborators.safeParse({ id: created.id, email: null, acronym: null, color: null, archived_at: null, workspace_ids: null, ...created.ops[0]!.patch }).success).toBe(true);
  });

  it('kolor: #RRGGBB wielkimi literami, null = domyślny, brak = bez zmiany; zły zapis = błąd', () => {
    expect(collaboratorFields({ name: 'Ola' })).not.toHaveProperty('color');
    expect(collaboratorFields({ name: 'Ola', color: '4f46e5' })).toMatchObject({ ok: true, color: '#4F46E5' });
    expect(collaboratorFields({ name: 'Ola', color: null })).toMatchObject({ ok: true, color: null });
    expect(collaboratorFields({ name: 'Ola', color: '' })).toMatchObject({ ok: true, color: null });
    expect(collaboratorFields({ name: 'Ola', color: 'zielony' })).toEqual({ ok: false, error: 'Kolor w formacie #RRGGBB.' });
    const created = collaboratorSaveOps(USER, [], { name: 'Ola', color: '#DC2626' });
    expect(created.ok && created.ops[0]!.patch).toMatchObject({ color: '#DC2626' });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2' }, ewa)).toMatchObject({ ops: [] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2', color: '#16A34A' }, ewa)).toMatchObject({ ops: [{ patch: { color: '#16A34A' } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2', color: null }, { ...ewa, color: '#16A34A' })).toMatchObject({ ops: [{ patch: { color: null } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot', acronym: 'EK2', color: '#16a34a' }, { ...ewa, color: '#16A34A' })).toMatchObject({ ops: [] });
  });

  it('kolory znaczka: bez koloru null; pełny z czytelnym tekstem, obrys czytelny na tle', () => {
    expect(collaboratorBadgeColors(ewa, '#FFFFFF', '#18181B')).toBeNull();
    expect(collaboratorBadgeColors({ color: 'zły' }, '#FFFFFF', '#18181B')).toBeNull();
    expect(collaboratorBadgeColors({ color: '#DC2626' }, '#FFFFFF', '#18181B')).toEqual({ fill: '#DC2626', ink: '#FFFFFF', line: '#DC2626' });
    expect(collaboratorBadgeColors({ color: '#FDE047' }, '#FFFFFF', '#18181B')).toMatchObject({ fill: '#FDE047', ink: '#18181B' });
    const pale = collaboratorBadgeColors({ color: '#FEF9C3' }, '#FFFFFF', '#18181B')!;
    expect(contrastRatio(pale.line, '#FFFFFF')).toBeGreaterThanOrEqual(3);
  });

  it('kopia w przestrzeni niesie kolor', () => {
    const merged = withSharedCollaborators([], [scopeCollaborator({ scope_id: 'w', collaborator_id: ewa.id, name: 'Ewa Kot', acronym: null, color: '#2563EB', archived_at: null })]);
    expect(merged[0]).toMatchObject({ shared: true, color: '#2563EB' });
  });

  it('podpowiedzi tylko z aktywnych (także po akronimie); odpowiedzialny: aktywni + obecny', () => {
    expect(collaboratorMatches(all, '').map((c) => c.name)).toEqual(['Anna Nowak', 'Łukasz']);
    expect(collaboratorMatches(all, 'ewa')).toEqual([]);
    expect(collaboratorMatches([{ ...ewa, archivedAt: null }], 'ek2').map((c) => c.name)).toEqual(['Ewa Kot']);
    expect(assigneeChoices(all, null).map((c) => c.name)).toEqual(['Anna Nowak', 'Łukasz']);
    expect(assigneeChoices(all, ewa.id).map((c) => c.name)).toEqual(['Anna Nowak', 'Ewa Kot', 'Łukasz']);
    expect(collaboratorsByStatus(all).map((c) => c.name)).toEqual(['Anna Nowak', 'Łukasz', 'Ewa Kot']);
  });
});

describe('przestrzenie', () => {
  const WORK = '01900000-0000-7000-8000-0000000000a1';
  const HOME = '01900000-0000-7000-8000-0000000000a2';
  const piotr: Collaborator = { id: collaboratorId(USER, 'Piotr'), name: 'Piotr', email: null, workspaceIds: [WORK] };
  const all = [...people, piotr];

  it('brak listy = wszędzie; lista = tylko te przestrzenie; bez przestrzeni (widoki zbiorcze) = wszyscy', () => {
    expect(collaboratorVisibleIn(anna, HOME)).toBe(true);
    expect(collaboratorVisibleIn({ workspaceIds: [] }, HOME)).toBe(true);
    expect(collaboratorVisibleIn(piotr, WORK)).toBe(true);
    expect(collaboratorVisibleIn(piotr, HOME)).toBe(false);
    expect(collaboratorVisibleIn(piotr, null)).toBe(true);
    expect(collaboratorsForWorkspace(all, HOME).map((c) => c.name)).toEqual(['Łukasz', 'Anna Nowak']);
    // Już przy zadaniu / zaznaczony w filtrze zostaje.
    expect(collaboratorsForWorkspace(all, HOME, [null, piotr.id]).map((c) => c.name)).toEqual(['Łukasz', 'Anna Nowak', 'Piotr']);
  });

  it('zapis: lista bez powtórzeń, pusta = wszystkie (`null`), zmiana tylko przy różnicy', () => {
    expect(collaboratorSaveOps(USER, all, { name: 'Piotr', workspaceIds: [WORK, WORK] }, piotr)).toMatchObject({ ops: [] });
    expect(collaboratorSaveOps(USER, all, { name: 'Piotr', workspaceIds: [] }, piotr)).toMatchObject({ ops: [{ patch: { workspace_ids: null } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Piotr', workspaceIds: [HOME, WORK] }, piotr)).toMatchObject({ ops: [{ patch: { workspace_ids: [HOME, WORK] } }] });
    expect(collaboratorSaveOps(USER, all, { name: 'Piotr' }, piotr)).toMatchObject({ ops: [] });
    expect(collaboratorSaveOps(USER, all, { name: 'Anna Nowak', email: anna.email, workspaceIds: [] }, anna)).toMatchObject({ ops: [] });
    const created = collaboratorSaveOps(USER, [], { name: 'Ola', workspaceIds: [HOME] });
    expect(created.ok && created.ops[0]!.patch).toMatchObject({ workspace_ids: [HOME] });
    // Nowa osoba wpisana w zadaniu dostaje przestrzeń zadania; istniejąca zostaje bez zmian.
    const typed = addParticipantByNameOps(USER, all, TASK, 'Ola', HOME);
    expect(typed.ok && typed.ops[0]!.patch).toMatchObject({ name: 'Ola', workspace_ids: [HOME] });
    expect(addParticipantByNameOps(USER, all, TASK, 'Piotr', HOME)).toMatchObject({ created: false, ops: [{ table: 'task_participants' }] });
    const all_ = collaboratorSaveOps(USER, [], { name: 'Ola', workspaceIds: [] });
    expect(all_.ok && 'workspace_ids' in all_.ops[0]!.patch).toBe(false);
  });
});

describe('uczestnicy i odpowiedzialny', () => {
  it('uczestnik z nazwy: istniejący współpracownik albo nowy w tej samej paczce', () => {
    expect(addParticipantByNameOps(USER, people, TASK, 'anna nowak')).toEqual({ ok: true, collaboratorId: anna.id, created: false, name: 'Anna Nowak', ops: addParticipantOps(TASK, anna.id) });
    const created = addParticipantByNameOps(USER, people, TASK, 'Ola');
    expect(created.ok && created.created).toBe(true);
    expect(created.ok && created.ops.map((o) => o.table)).toEqual(['collaborators', 'task_participants']);
    expect(addParticipantByNameOps(USER, people, TASK, '  ').ok).toBe(false);
  });

  it('usunięcie uczestnika z cofnięciem, ten sam id wiersza', () => {
    const { ops, undo } = removeParticipantOps(TASK, anna.id, '2026-11-20T10:00:00Z');
    expect(ops[0]!.id).toBe(participantId(TASK, anna.id));
    expect(undo).toEqual([{ table: 'task_participants', id: participantId(TASK, anna.id), patch: { deleted_at: null } }]);
  });

  it('odpowiedzialny: brak / nieznany = twórca; etykieta twórcy', () => {
    expect(assigneeOf(null, people)).toBeNull();
    expect(assigneeOf('01900000-0000-7000-8000-00000000dead', people)).toBeNull();
    expect(assigneeOf(anna.id, people)).toBe(anna);
    expect(creatorLabel(null, USER)).toBe('Ty');
    expect(creatorLabel(USER, USER)).toBe('Ty');
    expect(creatorLabel('00000000-0000-4000-8000-000000000002', USER)).toBe('Twórca zadania');
  });

  it('inicjały', () => {
    expect(initials('Anna Nowak')).toBe('AN');
    expect(initials('łukasz')).toBe('Ł');
    expect(initials('Jan Maria Rokita')).toBe('JM');
  });
});

describe('osoby z udostępnionych przestrzeni', () => {
  const W1 = 'b0000000-0000-4000-8000-000000000001';
  const W2 = 'b0000000-0000-4000-8000-000000000002';
  const ewa = 'e0000000-0000-4000-8000-000000000001';
  const copies = [
    { scopeId: W1, collaboratorId: ewa, name: 'Ewa Kot', acronym: 'EK' },
    { scopeId: W2, collaboratorId: ewa, name: 'Ewa Kot', acronym: 'EK' },
    { scopeId: W1, collaboratorId: anna.id, name: 'Anna (kopia)' },
  ];

  it('przejęcie: nowy własny wpis z nazwą, akronimem i kolorem; zadania i uczestnicy przechodzą na niego', () => {
    const at = '2026-11-27T08:00:00.000Z';
    const shared: Collaborator = { id: ewa, name: 'Ewa Kot', email: null, acronym: 'EK', color: '#DC2626', workspaceIds: [W1], shared: true };
    const T2 = '01900000-0000-7000-8000-000000000002';
    const pRow = participantId(T2, ewa);
    expect(takeOverTarget(people, shared)).toBeNull();
    const result = takeOverCollaboratorOps(USER, people, shared, [W1], { assignedTaskIds: [TASK], participations: [{ id: pRow, taskId: T2 }], targetParticipantTaskIds: [] }, at);
    const id = collaboratorId(USER, 'Ewa Kot');
    expect(result).toEqual({
      ok: true,
      collaboratorId: id,
      created: true,
      ops: [
        { table: 'collaborators', id, patch: { scope_id: USER, name: 'Ewa Kot', acronym: 'EK', color: '#DC2626', archived_at: null, workspace_ids: [W1], deleted_at: null } },
        { table: 'tasks', id: TASK, patch: { assignee_id: id } },
        { table: 'task_participants', id: pRow, patch: { deleted_at: at } },
        { table: 'task_participants', id: participantId(T2, id), patch: { task_id: T2, collaborator_id: id, deleted_at: null } },
      ],
      undo: [
        { table: 'task_participants', id: participantId(T2, id), patch: { deleted_at: at } },
        { table: 'task_participants', id: pRow, patch: { deleted_at: null } },
        { table: 'tasks', id: TASK, patch: { assignee_id: ewa } },
        { table: 'collaborators', id, patch: { deleted_at: at } },
      ],
    });
  });

  it('przejęcie duplikatu: własny wpis o tej nazwie, bez drugiego uczestnictwa; przestrzeń dopisana do jego listy', () => {
    const at = '2026-11-27T08:00:00.000Z';
    const own: Collaborator = { ...anna, workspaceIds: [W2] };
    const copy: Collaborator = { id: 'e0000000-0000-4000-8000-000000000009', name: 'anna nowak', email: null, shared: true, workspaceIds: [W1] };
    const result = takeOverCollaboratorOps(USER, [own, lukasz], copy, [W1], { assignedTaskIds: [], participations: [{ id: 'p1', taskId: TASK }], targetParticipantTaskIds: [TASK] }, at);
    expect(result).toMatchObject({ ok: true, collaboratorId: anna.id, created: false });
    expect(result.ok && result.ops).toEqual([
      { table: 'collaborators', id: anna.id, patch: { workspace_ids: [W2, W1] } },
      { table: 'task_participants', id: 'p1', patch: { deleted_at: at } },
    ]);
    expect(result.ok && result.undo).toEqual([
      { table: 'task_participants', id: 'p1', patch: { deleted_at: null } },
      { table: 'collaborators', id: anna.id, patch: { workspace_ids: [W2] } },
    ]);
    // Własny wpis widoczny wszędzie — bez zmiany listy przestrzeni.
    expect(takeOverCollaboratorOps(USER, people, copy, [W1], { assignedTaskIds: [], participations: [], targetParticipantTaskIds: [] }, at)).toMatchObject({ ops: [], undo: [] });
  });

  it('kopie łączą się z własnymi: jedna osoba, przestrzenie użycia, własny wpis wygrywa', () => {
    const all = withSharedCollaborators(people, copies);
    expect(all.map((c) => c.name)).toEqual(['Anna Nowak', 'Ewa Kot', 'Łukasz']);
    expect(all[1]).toEqual({ id: ewa, name: 'Ewa Kot', email: null, acronym: 'EK', color: null, archivedAt: null, workspaceIds: [W1, W2], shared: true });
    expect(ownCollaborators(all).map((c) => c.name)).toEqual(['Anna Nowak', 'Łukasz']);
    expect(assigneeOf(ewa, all)?.name).toBe('Ewa Kot');
  });

  it('osoba z kopii: wskazanie w jej przestrzeni, gdzie indziej i przy dodawaniu — własny wpis', () => {
    const all = withSharedCollaborators(people, copies);
    expect(addParticipantByNameOps(USER, all, TASK, 'ewa kot', W1)).toMatchObject({ created: false, collaboratorId: ewa });
    const other = addParticipantByNameOps(USER, all, TASK, 'Ewa Kot', 'b0000000-0000-4000-8000-000000000009');
    expect(other.ok && other.created).toBe(true);
    expect(collaboratorSaveOps(USER, all, { name: 'Ewa Kot' }).ok).toBe(true);
  });
});

describe('osoby z przestrzeni (konta i zaproszenia)', () => {
  it('jedna pozycja na adres, bez siebie i wygasłych zaproszeń, z własnym wpisem', () => {
    const people_ = spacePeople(
      [
        {
          workspaceId: 'w1',
          workspace: 'Wspólna',
          members: [
            { email: 'ja@x.pl', role: 'owner', me: true },
            { email: 'Anna@Example.com', role: 'editor', joinedAt: '2026-11-20T10:00:00Z' },
          ],
          invites: [
            { email: 'nowy@x.pl', role: 'viewer' },
            { email: 'stary@x.pl', role: 'viewer', expired: true },
          ],
        },
        { workspaceId: 'w2', workspace: 'Dom', members: [{ email: 'anna@example.com', role: 'viewer' }, { email: 'ja@x.pl', role: 'editor', me: true }] },
      ],
      people,
    );
    expect(people_.map((p) => p.email)).toEqual(['anna@example.com', 'nowy@x.pl']);
    expect(people_[0]).toEqual({
      email: 'anna@example.com',
      collaboratorId: anna.id,
      spaces: [
        { workspaceId: 'w1', workspace: 'Wspólna', role: 'editor', pending: false, joinedAt: '2026-11-20T10:00:00Z' },
        { workspaceId: 'w2', workspace: 'Dom', role: 'viewer', pending: false, joinedAt: null },
      ],
    });
    expect(people_[1]).toMatchObject({ collaboratorId: null, spaces: [{ pending: true, role: 'viewer', joinedAt: null }] });
  });

  it('nazwa z adresu', () => {
    expect(nameFromEmail('jan.kowalski@firma.pl')).toBe('Jan Kowalski');
    expect(nameFromEmail('ola_m-n@x.pl')).toBe('Ola M N');
  });
});

describe('konta członków przestrzeni w zadaniu', () => {
  const W = 'b0000000-0000-4000-8000-000000000001';
  const OTHER = 'b0000000-0000-4000-8000-000000000002';
  const ME = { userId: USER, email: 'ja@example.com', me: true };
  const jan = { userId: '00000000-0000-4000-8000-000000000003', email: 'Jan.Kowalski@example.com' };
  const ewa = { userId: '00000000-0000-4000-8000-000000000004', email: 'ewa@example.com' };

  it('podpowiada konta bez wpisu widocznego w przestrzeni, bez zalogowanego', () => {
    const list = memberCandidates([ME, jan, { ...anna, userId: '00000000-0000-4000-8000-000000000005', email: 'anna@example.com' }], people, W);
    expect(list).toEqual([{ userId: jan.userId, email: 'jan.kowalski@example.com', name: 'Jan Kowalski', collaboratorId: null }]);
  });

  it('pomija konto połączone z widocznym wpisem (także cudzym), ale nie z ukrytym', () => {
    const shared: Collaborator = { id: collaboratorId('00000000-0000-4000-8000-000000000009', 'Ewa'), name: 'Ewa', email: null, shared: true, workspaceIds: [W] };
    expect(memberCandidates([ewa], [...people, shared], W, [{ collaboratorId: shared.id, userId: ewa.userId }])).toEqual([]);
    expect(memberCandidates([ewa], [...people, { ...shared, workspaceIds: [OTHER] }], W, [{ collaboratorId: shared.id, userId: ewa.userId }]).map((m) => m.email)).toEqual(['ewa@example.com']);
  });

  it('własny wpis z e-mailem ukryty w przestrzeni albo nieaktywny — wybór go przywraca', () => {
    const hidden: Collaborator = { ...anna, workspaceIds: [OTHER], archivedAt: '2026-11-01T00:00:00Z' };
    const [member] = memberCandidates([{ userId: '00000000-0000-4000-8000-000000000005', email: 'ANNA@example.com' }], [lukasz, hidden], W);
    expect(member).toEqual({ userId: '00000000-0000-4000-8000-000000000005', email: 'anna@example.com', name: 'Anna Nowak', collaboratorId: anna.id });
    const result = memberCollaboratorOps(USER, [lukasz, hidden], member!, W);
    expect(result).toEqual({ ok: true, collaboratorId: anna.id, created: null, name: 'Anna Nowak', ops: [{ table: 'collaborators', id: anna.id, patch: { archived_at: null, workspace_ids: [OTHER, W] } }] });
  });

  it('nowy wpis z e-mailem konta i przestrzenią; ta sama nazwa bez e-maila dostaje adres, z innym — nazwa = e-mail', () => {
    const member: MemberCandidate = { userId: jan.userId, email: 'jan.kowalski@example.com', name: 'Jan Kowalski', collaboratorId: null };
    const created = memberCollaboratorOps(USER, people, member, W);
    expect(created).toMatchObject({ ok: true, created: 'Jan Kowalski', collaboratorId: collaboratorId(USER, 'Jan Kowalski') });
    expect(created.ok && created.ops[0]!.patch).toMatchObject({ name: 'Jan Kowalski', email: 'jan.kowalski@example.com', workspace_ids: [W] });
    const noEmail: Collaborator = { id: collaboratorId(USER, 'Jan Kowalski'), name: 'Jan Kowalski', email: null };
    expect(memberCollaboratorOps(USER, [noEmail], member, W)).toEqual({ ok: true, collaboratorId: noEmail.id, created: null, name: 'Jan Kowalski', ops: [{ table: 'collaborators', id: noEmail.id, patch: { email: 'jan.kowalski@example.com' } }] });
    const otherJan = { ...noEmail, email: 'jan@inna.pl' };
    expect(memberCollaboratorOps(USER, [otherJan], member, W)).toMatchObject({ ok: true, created: 'jan.kowalski@example.com' });
  });

  it('„+ osoba”: e-mail albo nazwa konta zakłada wpis i dodaje uczestnika; znany wpis o tej nazwie wygrywa', () => {
    const members = memberCandidates([jan], people, W);
    const byEmail = addParticipantByNameOps(USER, people, TASK, ' jan.kowalski@EXAMPLE.com ', W, members);
    expect(byEmail).toMatchObject({ ok: true, created: true, name: 'Jan Kowalski' });
    expect(byEmail.ok && byEmail.ops.map((o) => o.table)).toEqual(['collaborators', 'task_participants']);
    expect(byEmail.ok && byEmail.ops[0]!.patch).toMatchObject({ email: 'jan.kowalski@example.com' });
    expect(addParticipantByNameOps(USER, people, TASK, 'jan kowalski', W, members)).toMatchObject({ ok: true, created: true, name: 'Jan Kowalski' });
    const lukaszMember: MemberCandidate = { userId: ewa.userId, email: 'l@example.com', name: 'Łukasz', collaboratorId: null };
    expect(addParticipantByNameOps(USER, people, TASK, 'Łukasz', W, [lukaszMember])).toMatchObject({ ok: true, created: false, collaboratorId: lukasz.id });
    // E-mail istniejącego wpisu — ten wpis, nie nowy o nazwie = adres.
    expect(addParticipantByNameOps(USER, people, TASK, 'Anna@Example.com', W)).toEqual({ ok: true, collaboratorId: anna.id, created: false, name: 'Anna Nowak', ops: addParticipantOps(TASK, anna.id) });
  });
});

describe('„Ja” jako odpowiedzialny', () => {
  const self = { userId: USER, email: 'Jan.Kowal@Example.com', displayName: 'Jan' };
  const assign = (id: string) => ({ table: 'tasks', id: TASK, patch: { assignee_id: id } });
  const jan = (over: Partial<Collaborator> = {}): Collaborator => ({ id: collaboratorId(USER, 'Jan'), name: 'Jan', email: null, ...over });

  it('bez wpisu: nowy współpracownik z profilu i e-maila, potem wskazanie', () => {
    const id = collaboratorId(USER, 'Jan');
    expect(assignSelfOps(people, self, TASK)).toEqual({
      ok: true,
      collaboratorId: id,
      created: 'Jan',
      ops: [{ table: 'collaborators', id, patch: { scope_id: USER, name: 'Jan', email: self.email, archived_at: null, deleted_at: null } }, assign(id)],
    });
    expect(selfName(people, self)).toBe('Jan');
    expect(selfName(people, { ...self, displayName: ' ' })).toBe('Jan Kowal');
    expect(selfName(people, { ...self, displayName: null, email: null })).toBe('Ja');
  });

  it('wpis z e-mailem konta (bez wielkości liter): samo wskazanie; nieaktywny wraca', () => {
    const me = jan({ id: 'me', name: 'Szef', email: 'jan.kowal@example.com' });
    expect(selfCollaborator([...people, me], self)?.id).toBe('me');
    expect(assignSelfOps([...people, me], self, TASK)).toEqual({ ok: true, collaboratorId: 'me', created: null, ops: [assign('me')] });
    const result = assignSelfOps([{ ...me, archivedAt: '2026-11-01T00:00:00Z' }], self, TASK);
    expect(result.ok && result.ops).toEqual([{ table: 'collaborators', id: 'me', patch: { archived_at: null } }, assign('me')]);
  });

  it('ta sama nazwa: bez e-maila — uzupełniony, z innym — inna osoba', () => {
    const same = assignSelfOps([jan({ acronym: 'JK' })], self, TASK);
    expect(same.ok && same.ops).toEqual([{ table: 'collaborators', id: jan().id, patch: { email: self.email } }, assign(jan().id)]);
    const other = assignSelfOps([jan({ email: 'inny@example.com' })], self, TASK);
    expect(other).toMatchObject({ ok: true, created: 'Jan (ja)', collaboratorId: collaboratorId(USER, 'Jan (ja)') });
  });

  it('cudzy wpis połączony z kontem w przestrzeni — bez własnej kopii; własny wygrywa', () => {
    const shared = jan({ id: 'shared', shared: true, workspaceIds: ['w1'] });
    expect(assignSelfOps([shared], self, TASK, ['shared'])).toMatchObject({ ok: true, created: null, collaboratorId: 'shared' });
    expect(assignSelfOps([shared], self, TASK)).toMatchObject({ ok: true, created: 'Jan' });
    expect(selfCollaborator([shared, jan({ id: 'me', email: self.email })], self, ['shared'])?.id).toBe('me');
  });
});

describe('autor (konto → osoba)', () => {
  const self = { userId: USER, email: 'ja@example.com', displayName: 'Jan Kowal' };
  const OTHER = '00000000-0000-4000-8000-000000000002';
  const mine: Collaborator = { id: 'mine', name: 'Jan K.', email: 'ja@example.com', acronym: 'JK', color: '#2563EB' };
  const ola: Collaborator = { id: 'ola', name: 'Ola Lis', email: 'ola@example.com' };
  const copy: Collaborator = { id: 'copy', name: 'Aleksandra', email: null, shared: true };

  it('własne konto: własny wpis, bez niego nazwa z profilu; brak autora = ja', () => {
    expect(accountPerson(USER, { self, collaborators: [mine] })).toEqual({ name: 'Jan K.', badge: 'JK', color: '#2563EB', me: true });
    expect(accountPerson(null, { self, collaborators: [] })).toEqual({ name: 'Jan Kowal', badge: 'JK', color: null, me: true });
  });

  it('inne konto: wpis z e-mailem członka, połączony w przestrzeni, nazwa z e-maila, nieznane', () => {
    const members = [{ userId: OTHER, email: 'ola@example.com' }];
    expect(accountPerson(OTHER, { self, collaborators: [ola], members })).toMatchObject({ name: 'Ola Lis', badge: 'OL', me: false });
    expect(accountPerson(OTHER, { self, collaborators: [copy], linked: [{ collaboratorId: 'copy', userId: OTHER }] })).toMatchObject({ name: 'Aleksandra', badge: 'A' });
    expect(accountPerson(OTHER, { self, collaborators: [ola], linked: [{ collaboratorId: 'ola', userId: OTHER }] })).toMatchObject({ name: 'Ola Lis' });
    expect(accountPerson(OTHER, { self, collaborators: [], members: [{ userId: OTHER, email: 'piotr.nowak@example.com' }] })).toEqual({ name: 'Piotr Nowak', badge: 'PN', color: null, me: false });
    expect(accountPerson(OTHER, { self, collaborators: [mine] })).toEqual({ name: 'Inna osoba', badge: '?', color: null, me: false });
  });
});
