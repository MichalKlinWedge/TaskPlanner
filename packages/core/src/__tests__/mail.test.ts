import PostalMime from 'postal-mime';
import { describe, expect, it } from 'vitest';

import { addRelationOps, documentRelations, relationProblem, removeRelationOps } from '../document-relations.ts';
import { documentFromRow, projectRootNode, type DocItem } from '../documents.ts';
import { emailAddress, emailAttachments, emailBodyMarkdown, emailDocumentId, emailDocumentOps, emailExcerpt, emailSenderName, emailThread, documentListDate, messageIds, receivedDate, rfc5322Date, type ParsedMail } from '../mail.ts';
import { documentActivityEntries } from '../activity.ts';
import type { TaskOp } from '../tasks.ts';

const W = '00000000-0000-4000-8000-0000000000aa';
const folder = projectRootNode({ id: '00000000-0000-4000-8000-0000000000b1', name: 'Budowa' });

const parse = (eml: string) => PostalMime.parse(eml) as Promise<ParsedMail>;

/** Lokalna „baza” dokumentów: łączy patche jak `mutateMany`. */
function database() {
  const rows = new Map<string, Record<string, unknown>>();
  let n = 0;
  return {
    apply(ops: readonly TaskOp[]) {
      for (const op of ops) {
        if (op.table !== 'documents') continue;
        const row = rows.get(op.id) ?? { id: op.id, scope_id: W, list_id: folder.listId, created_at: new Date(Date.UTC(2026, 10, 1, 0, n++)).toISOString() };
        rows.set(op.id, { ...row, ...op.patch });
      }
    },
    docs: (): DocItem[] => [...rows.values()].map(documentFromRow),
  };
}

function mail(input: { id: string; subject?: string; date: string; received?: string[]; inReplyTo?: string; references?: string[]; body?: string; from?: string; attachments?: { name: string; mime: string; data: string; inline?: boolean }[] }): string {
  const head = [
    ...(input.received ?? []).map((r) => `Received: ${r}`),
    `From: ${input.from ?? 'Anna Nowak <anna@example.com>'}`,
    'To: Jan Kowalski <jan@example.com>, Zespół: Ola <ola@example.com>, Piotr <piotr@example.com>;',
    `Subject: ${input.subject ?? 'Odbiór robót'}`,
    `Date: ${input.date}`,
    `Message-ID: <${input.id}>`,
    ...(input.inReplyTo ? [`In-Reply-To: <${input.inReplyTo}>`] : []),
    ...(input.references?.length ? [`References: ${input.references.map((r) => `<${r}>`).join(' ')}`] : []),
    'MIME-Version: 1.0',
  ];
  const body = input.body ?? `Treść ${input.id}`;
  if (!input.attachments?.length) return [...head, 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', body, ''].join('\r\n');
  const parts = [
    ['Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', '', body].join('\r\n'),
    ...(input.attachments.some((a) => a.inline) ? [['Content-Type: text/html; charset=utf-8', '', `<p>${body}</p><img src="cid:obrazek@x">`].join('\r\n')] : []),
    ...input.attachments.map((a) =>
      [
        `Content-Type: ${a.mime}; name="${a.name}"`,
        `Content-Disposition: ${a.inline ? 'inline' : 'attachment'}; filename="${a.name}"`,
        ...(a.inline ? ['Content-ID: <obrazek@x>'] : []),
        'Content-Transfer-Encoding: base64',
        '',
        Buffer.from(a.data).toString('base64'),
      ].join('\r\n'),
    ),
  ];
  return [...head, 'Content-Type: multipart/mixed; boundary="GRANICA"', '', ...parts.map((p) => `--GRANICA\r\n${p}`), '--GRANICA--', ''].join('\r\n');
}

describe('nagłówki', () => {
  it('messageIds wyciąga identyfikatory z nawiasów, bez nich — słowa z @', () => {
    expect(messageIds('<a@x> <b@y>\r\n <a@x>')).toEqual(['a@x', 'b@y']);
    expect(messageIds('a@x b@y')).toEqual(['a@x', 'b@y']);
    expect(messageIds(undefined)).toEqual([]);
  });

  it('nadawca: nazwa, adres', () => {
    expect(emailAddress('Anna Nowak <Anna@Example.com>')).toBe('anna@example.com');
    expect(emailAddress('jan@example.com')).toBe('jan@example.com');
    expect(emailSenderName('"Anna Nowak" <anna@example.com>')).toBe('Anna Nowak');
    expect(emailSenderName('jan@example.com')).toBe('jan@example.com');
  });

  it('wyciąg bez cytatu i stopki, HTML bez znaczników, ≤ 2 000 znaków', () => {
    expect(emailExcerpt({ text: 'Dzień dobry,\nproszę o protokół.\n\nW dniu 1.12.2026 Jan napisał:\n> stary tekst' })).toBe('Dzień dobry,\nproszę o protokół.');
    expect(emailExcerpt({ html: '<p>Raz <b>dwa</b></p><script>alert(1)</script>' })).toBe('Raz dwa');
    expect(emailExcerpt({ text: 'x'.repeat(5000) })!.length).toBeLessThanOrEqual(2000);
    expect(emailExcerpt({ text: '' })).toBeNull();
    expect(emailExcerpt({ text: 'a \u0096 b\tc' })).toBe('a  b\tc');
  });
});

describe('emailBodyMarkdown', () => {
  it('HTML jako Markdown bez obrazków (żadnych zdalnych pobrań), bez HTML — tekst', () => {
    expect(emailBodyMarkdown({ html: '<p>Dzień <b>dobry</b></p><img src="https://tracker.example/x.png" alt="logo"><script>alert(1)</script>', text: 'x' })).toBe('Dzień **dobry**\n\n[logo](https://tracker.example/x.png)');
    expect(emailBodyMarkdown({ text: 'Zdjęcie: ![a](https://x.example/a.png)' })).toBe('Zdjęcie: [obrazek: a]');
    expect(emailBodyMarkdown({ text: 'Zwykły tekst' })).toBe('Zwykły tekst');
  });
});

describe('data odebrania', () => {
  it('rfc5322Date: strefa liczbowa i nazwana, komentarz, rok dwucyfrowy, bzdury', () => {
    expect(rfc5322Date('Tue, 1 Dec 2026 10:05:07 +0100 (CET)')).toBe('2026-12-01T09:05:07.000Z');
    expect(rfc5322Date(' 30 Nov 2026 23:30 -0800')).toBe('2026-12-01T07:30:00.000Z');
    expect(rfc5322Date('Mon, 30 Nov 26 12:00:00 GMT')).toBe('2026-11-30T12:00:00.000Z');
    expect(rfc5322Date('Mon, 30 Nov 2026 12:00:00 PST')).toBe('2026-11-30T20:00:00.000Z');
    expect(rfc5322Date('wczoraj')).toBeNull();
    expect(rfc5322Date('32 Foo 2026 10:00:00 +0000')).toBeNull();
    expect(rfc5322Date(undefined)).toBeNull();
  });

  it('receivedDate bierze pierwszy (najnowszy) nagłówek Received z datą', () => {
    expect(
      receivedDate([
        { key: 'received', value: 'by mx.example.com with LMTP id abc' },
        { key: 'received', value: 'from a.example (a.example [10.0.0.1]) by mx.example.com; Tue, 01 Dec 2026 10:00:05 +0100' },
        { key: 'received', value: 'from b by a.example; Tue, 01 Dec 2026 10:00:01 +0100' },
      ]),
    ).toBe('2026-12-01T09:00:05.000Z');
    expect(receivedDate([{ key: 'subject', value: 'x; 1 Dec 2026 10:00:00 +0000' }])).toBeNull();
    expect(receivedDate(undefined)).toBeNull();
  });

  it('import zapisuje datę odebrania z pliku .eml', async () => {
    const parsed = await parse(mail({ id: 'm1@x', date: 'Tue, 01 Dec 2026 10:00:00 +0100', received: ['from smtp.example by mx.example; Tue, 01 Dec 2026 10:02:30 +0100 (CET)', 'from x by smtp.example; Tue, 01 Dec 2026 10:00:10 +0100'] }));
    const r = emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'a.eml', sha256: 'h' } });
    expect(r.ops[1]!.patch.email).toMatchObject({ date: '2026-12-01T09:00:00.000Z', received: '2026-12-01T09:02:30.000Z' });
  });

  it('documentListDate: odebrano, bez tego wysłano, poza mailami dodano', () => {
    const email = { from: null, to: [], cc: [], date: '2026-12-01T09:00:00.000Z', subject: '', messageId: null, inReplyTo: null, references: [] };
    const createdAt = '2026-12-02T08:00:00.000Z';
    expect(documentListDate({ email: { ...email, received: '2026-12-01T09:02:00.000Z' }, createdAt })).toEqual({ at: '2026-12-01T09:02:00.000Z', kind: 'received' });
    expect(documentListDate({ email, createdAt })).toEqual({ at: '2026-12-01T09:00:00.000Z', kind: 'sent' });
    expect(documentListDate({ email: { ...email, date: null }, createdAt })).toEqual({ at: createdAt, kind: 'added' });
    expect(documentListDate({ email: null, createdAt: null })).toEqual({ at: null, kind: 'added' });
  });
});

describe('emailDocumentOps', () => {
  it('mail = dokument „E-mail” z nagłówkami, odbiorcy grup są rozwinięci, plik .eml jako wersja', async () => {
    const parsed = await parse(mail({ id: 'm1@x', date: 'Tue, 01 Dec 2026 10:00:00 +0100' }));
    const r = emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'odbior', sha256: 'abc' } });
    expect(r.id).toBe(emailDocumentId(W, 'm1@x'));
    expect(r.ops[0]).toEqual({ table: 'doc_folders', id: folder.id, patch: { root_list_id: folder.listId, sort_key: 'n' } });
    const patch = r.ops[1]!.patch;
    expect(patch).toMatchObject({ kind: 'email', title: 'Odbiór robót', status: 'ready', relations: [], excerpt: 'Treść m1@x', folder_id: folder.id });
    expect(patch.email).toEqual({
      from: 'Anna Nowak <anna@example.com>',
      to: ['Jan Kowalski <jan@example.com>', 'Ola <ola@example.com>', 'Piotr <piotr@example.com>'],
      cc: [],
      date: '2026-12-01T09:00:00.000Z',
      received: null,
      subject: 'Odbiór robót',
      messageId: 'm1@x',
      inReplyTo: null,
      references: [],
    });
    expect(r.files).toEqual([{ documentId: r.id, name: 'odbior.eml', mime: 'message/rfc822', part: null }]);
  });

  it('bez Message-ID id wynika ze skrótu pliku', async () => {
    const parsed = await parse('From: a@x\r\nSubject: \r\n\r\nTekst\r\n');
    const a = emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'a.eml', sha256: 'h1' } });
    const b = emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'b.eml', sha256: 'h1' } });
    expect(a.id).toBe(b.id);
    expect(a.ops[1]!.patch.title).toBe('(bez tematu)');
  });

  it('załączniki to osobne dokumenty „załącznik do” (bez obrazków osadzonych w treści)', async () => {
    const parsed = await parse(
      mail({
        id: 'z@x',
        date: 'Tue, 01 Dec 2026 10:00:00 +0100',
        attachments: [
          { name: 'protokół.pdf', mime: 'application/pdf', data: '%PDF-1.4 test' },
          { name: 'logo.png', mime: 'image/png', data: 'PNG', inline: true },
          { name: 'zdjęcie_1.jpg', mime: 'image/jpeg', data: 'JPG' },
        ],
      }),
    );
    const r = emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'z.eml', sha256: 'z' } });
    const db = database();
    db.apply(r.ops);
    const parts = emailAttachments(r.id, db.docs());
    expect(parts.map((d) => [d.title, d.kind, d.relations])).toEqual([
      ['protokół', 'file', [{ kind: 'attachment_of', id: r.id }]],
      ['zdjęcie 1', 'file', [{ kind: 'attachment_of', id: r.id }]],
    ]);
    expect(r.files.map((f) => [f.name, f.mime, f.part])).toEqual([
      ['z.eml', 'message/rfc822', null],
      ['protokół.pdf', 'application/pdf', 0],
      ['zdjęcie_1.jpg', 'image/jpeg', 2],
    ]);
    // Ten sam mail ponownie — te same id dokumentów.
    expect(emailDocumentOps(parsed, { folder, workspaceId: W, file: { name: 'kopia.eml', sha256: 'inny' } }).files.map((f) => f.documentId)).toEqual(r.files.map((f) => f.documentId));
  });

  it.each([
    ['UTF-8', 'utf-8', 'Za=C5=BC=C3=B3=C5=82=C4=87 g=C4=99=C5=9Bl=C4=85 ja=C5=BA=C5=84', '=?UTF-8?Q?Za=C5=BC=C3=B3=C5=82=C4=87_g=C4=99=C5=9Bl=C4=85_ja=C5=BA=C5=84?='],
    ['ISO-8859-2', 'iso-8859-2', 'Za=BF=F3=B3=E6 g=EA=B6l=B1 ja=BC=F1', '=?ISO-8859-2?Q?Za=BF=F3=B3=E6_g=EA=B6l=B1_ja=BC=F1?='],
    ['Windows-1250', 'windows-1250', 'Za=BF=F3=B3=E6 g=EA=9Cl=B9 ja=9F=F1', '=?windows-1250?Q?Za=BF=F3=B3=E6_g=EA=9Cl=B9_ja=9F=F1?='],
  ])('polskie znaki w temacie i treści: %s', async (_name, charset, body, subject) => {
    const eml = [
      'From: =?UTF-8?Q?Pawe=C5=82_=C5=BB=C3=B3=C5=82w?= <pawel@example.com>',
      `Subject: ${subject}`,
      'Message-ID: <pl@x>',
      'Date: Tue, 01 Dec 2026 10:00:00 +0100',
      'MIME-Version: 1.0',
      `Content-Type: text/plain; charset=${charset}`,
      'Content-Transfer-Encoding: quoted-printable',
      '',
      body,
      '',
    ].join('\r\n');
    const r = emailDocumentOps(await parse(eml), { folder, workspaceId: W, file: { name: 'pl.eml', sha256: 'p' } });
    expect(r.ops[1]!.patch).toMatchObject({ title: 'Zażółć gęślą jaźń', excerpt: 'Zażółć gęślą jaźń' });
    expect((r.ops[1]!.patch.email as { from: string }).from).toBe('Paweł Żółw <pawel@example.com>');
  });
});

describe('emailThread', () => {
  // m1 ← m2 ← m3, m1 ← m4 (druga gałąź), m3 ← m5
  const thread = [
    mail({ id: 'm1@x', date: 'Mon, 30 Nov 2026 09:00:00 +0100' }),
    mail({ id: 'm2@x', subject: 'Re: Odbiór robót', date: 'Mon, 30 Nov 2026 10:00:00 +0100', inReplyTo: 'm1@x', references: ['m1@x'] }),
    mail({ id: 'm3@x', subject: 'Re: Odbiór robót', date: 'Mon, 30 Nov 2026 12:00:00 +0100', inReplyTo: 'm2@x', references: ['m1@x', 'm2@x'] }),
    mail({ id: 'm4@x', subject: 'Re: Odbiór robót', date: 'Mon, 30 Nov 2026 11:00:00 +0100', inReplyTo: 'm1@x', references: ['m1@x'] }),
    mail({ id: 'm5@x', subject: 'Re: Odbiór robót', date: 'Tue, 01 Dec 2026 08:00:00 +0100', inReplyTo: 'm3@x' }),
  ];
  const other = mail({ id: 'inny@x', subject: 'Faktura', date: 'Mon, 30 Nov 2026 09:30:00 +0100' });

  it('pięć maili w losowej kolejności (jeden dwa razy) → pięć dokumentów w jednym poprawnym wątku', async () => {
    const parsed = await Promise.all([...thread, other].map(parse));
    let seed = 7;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (let round = 0; round < 20; round++) {
      const order = [...parsed.keys(), 2].sort(() => random() - 0.5);
      const db = database();
      const expected: string[] = [];
      for (const i of order) {
        const r = emailDocumentOps(parsed[i]!, { folder, workspaceId: W, file: { name: `${i}.eml`, sha256: String(i) } });
        db.apply(r.ops);
        expected.push(r.id);
      }
      const docs = db.docs();
      expect(docs.filter((d) => d.kind === 'email')).toHaveLength(6);
      const m = (n: number) => emailDocumentId(W, `m${n}@x`);
      for (const start of [1, 3, 5]) {
        const t = emailThread(m(start), docs);
        expect(t.map((x) => [x.doc.id, x.depth, x.orphan])).toEqual([
          [m(1), 0, false],
          [m(2), 1, false],
          [m(3), 2, false],
          [m(5), 3, false],
          [m(4), 1, false],
        ]);
      }
      expect(emailThread(emailDocumentId(W, 'inny@x'), docs).map((x) => x.doc.title)).toEqual(['Faktura']);
    }
  });

  it('odpowiedź bez oryginału jest „sierotą”, a relacja wskazuje id, które dostanie oryginał', async () => {
    const [p1, p3] = await Promise.all([parse(thread[0]!), parse(thread[2]!)]);
    const db = database();
    const r3 = emailDocumentOps(p3!, { folder, workspaceId: W, file: { name: '3.eml', sha256: '3' } });
    db.apply(r3.ops);
    expect(r3.ops.at(-1)!.patch.relations).toEqual([{ kind: 'reply_to', id: emailDocumentId(W, 'm2@x') }]);
    expect(emailThread(r3.id, db.docs()).map((x) => [x.depth, x.orphan])).toEqual([[0, true]]);
    db.apply(emailDocumentOps(p1!, { folder, workspaceId: W, file: { name: '1.eml', sha256: '1' } }).ops);
    // m2 nadal brak: m3 wisi pod m1 (najbliższy zaimportowany przodek z References), jako sierota.
    expect(emailThread(r3.id, db.docs()).map((x) => [x.doc.title, x.depth, x.orphan])).toEqual([
      ['Odbiór robót', 0, false],
      ['Re: Odbiór robót', 1, true],
    ]);
  });

  it('dokument, który nie jest mailem, nie ma wątku', () => {
    expect(emailThread('x', [])).toEqual([]);
  });
});

describe('relacje dokumentów', () => {
  const d = (id: string, patch: Partial<DocItem> = {}): DocItem => ({
    ...documentFromRow({ id, scope_id: W, folder_id: folder.id, title: id.toUpperCase(), status: 'ready' }),
    ...patch,
  });

  it('„zastępuje” ustawia staremu dokumentowi „Nieaktualny” w tym samym zapisie; cofnięcie przywraca', () => {
    const a = d('a');
    const b = d('b', { status: 'review' });
    const r = addRelationOps(a, 'supersedes', b, [a, b]);
    expect(r.ops).toEqual([
      { table: 'documents', id: 'a', patch: { relations: [{ kind: 'supersedes', id: 'b' }] } },
      { table: 'documents', id: 'b', patch: { status: 'obsolete' } },
    ]);
    expect(r.undo).toEqual([
      { table: 'documents', id: 'a', patch: { relations: [] } },
      { table: 'documents', id: 'b', patch: { status: 'review' } },
    ]);
  });

  it('odrzuca siebie, duplikat, pętlę, inną przestrzeń i podwójne zastąpienie', () => {
    const a = d('a', { relations: [{ kind: 'derived_from', id: 'b' }] });
    const b = d('b', { relations: [{ kind: 'derived_from', id: 'c' }] });
    const c = d('c');
    const x = d('x', { workspaceId: 'inna' });
    const s = d('s', { relations: [{ kind: 'supersedes', id: 'c' }] });
    const all = [a, b, c, x, s];
    expect(relationProblem(a, 'derived_from', a, all)).toMatch(/sam siebie/);
    expect(relationProblem(a, 'derived_from', b, all)).toMatch(/już jest/);
    expect(relationProblem(c, 'derived_from', a, all)).toMatch(/pętl/);
    expect(relationProblem(c, 'supersedes', a, all)).toBeNull();
    expect(relationProblem(a, 'derived_from', x, all)).toMatch(/przestrzeni/);
    expect(relationProblem(a, 'supersedes', c, all)).toMatch(/zastąpiony/);
  });

  it('relacje w obie strony; usunięcie z dokumentu, który wskazuje', () => {
    const a = d('a', { relations: [{ kind: 'supersedes', id: 'b' }, { kind: 'reply_to', id: 'brak' }] });
    const b = d('b');
    expect(documentRelations(b, [a, b]).map((r) => [r.kind, r.direction, r.id])).toEqual([['supersedes', 'in', 'a']]);
    expect(documentRelations(a, [a, b]).map((r) => [r.kind, r.direction, r.doc?.id ?? null])).toEqual([
      ['supersedes', 'out', 'b'],
      ['reply_to', 'out', null],
    ]);
    expect(removeRelationOps(a, 'supersedes', 'b').ops).toEqual([{ table: 'documents', id: 'a', patch: { relations: [{ kind: 'reply_to', id: 'brak' }] } }]);
    expect(removeRelationOps(b, 'supersedes', 'a')).toEqual({ ops: [], undo: [] });
  });
});

describe('documentActivityEntries', () => {
  const names = { people: new Map([['p1', 'Anna']]), folders: new Map([['f1', 'Umowy']]), documents: new Map([['b', 'Umowa v1']]) };

  it('utworzenie, zmiany pól, relacje jako różnica, wersje', () => {
    const rows = [
      { id: 5, at: '2026-12-01T12:00:00Z', changes: { relations: [] }, source: null },
      { id: 4, at: '2026-12-01T11:00:00Z', changes: { relations: [{ kind: 'supersedes', id: 'b' }] }, source: null },
      { id: 3, at: '2026-12-01T10:00:00Z', changes: { version_added: { id: 'v', name: 'umowa.pdf' } }, source: null },
      { id: 2, at: '2026-12-01T10:00:00Z', changes: { current_version_id: 'v', status: 'review' }, source: null },
      { id: 1, at: '2026-12-01T09:00:00Z', changes: { kind: 'file', title: 'Umowa', folder_id: 'f1', status: 'draft', description_md: true }, source: null },
    ];
    expect(documentActivityEntries(rows, names).map((e) => [e.created, e.lines])).toEqual([
      [false, ['Relacja usunięta: Zastępuje „Umowa v1”']],
      [false, ['Relacja dodana: Zastępuje „Umowa v1”']],
      [false, ['Bieżąca wersja: zmieniona', 'Status: Do akceptacji', 'Nowa wersja: umowa.pdf']],
      [true, ['Nazwa: Umowa', 'Folder: Umowy', 'Status: W przygotowaniu', 'Opis: zmieniony']],
    ]);
  });
});
