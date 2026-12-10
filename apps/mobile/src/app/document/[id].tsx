/**
 * Dokument na telefonie (M23, D4 — jak panel dokumentu na webie): nazwa, status, sygnatura, folder, termin,
 * ważność, opis / treść notatki; wersje (podgląd w aplikacji systemowej przez `File.preview`, udostępnienie,
 * „bieżąca”, 📷 zdjęcie i 📎 plik jako nowa wersja — offline do kolejki; „Gotowy” najpierw pyta o ponowne
 * otwarcie, ten sam plik — o duplikat; „📷 Podpisany” = zdjęcie + status „Gotowy” w jednym kroku), mail (nagłówki,
 * wyciąg, cała treść z pliku `.eml`, wątek, załączniki), relacje i powiązane zadania. Historia zmian — na webie.
 */
import {
  addRelationOps,
  compareText,
  currentVersion,
  DOCUMENT_KIND,
  DOCUMENT_RELATION,
  DOCUMENT_STATUS,
  DOCUMENT_STATUS_HINT,
  deleteDocumentsOps,
  documentActivityEntries,
  documentPatchOps,
  documentRelations,
  documentTitleProblem,
  documentVersions,
  EDITABLE_RELATIONS,
  emailAttachments,
  emailBodyMarkdown,
  emailThread,
  flattenFolders,
  folderPath,
  formatBytes,
  isOpen,
  documentDriveLink,
  documentIcon,
  documentKindLabel,
  driveLink,
  driveVersionProblem,
  linkVersionOp,
  parseHttpUrl,
  relationCandidates,
  relationProblem,
  removeRelationOps,
  shortDate,
  TASK_DOCUMENT_ROLE,
  type DocItem,
  type DocumentRelationKind,
  type DocumentStatus,
  type DocVersion,
  type ActivityRow,
  type FolderNode,
} from '@taskplanner/core';
import * as Sharing from 'expo-sharing';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirm, useTaskActions } from '@/components/actions';
import { DOC_ICON, openDocument, pickFiles, StatusText, takePhoto, useDocumentActions, type PickedFile } from '@/components/documents';
import { MailAi } from '@/components/mail-ai';
import { MarkdownView } from '@/components/markdown-view';
import { LockedSections, PanelSection } from '@/components/panel-section';
import { pickDate, pickOption } from '@/components/pickers';
import { Button, Chip, Row, Screen, usePalette } from '@/components/ui';
import { useView } from '@/lib/app-data';
import { previewVersion, readEmail, useDocsData, useDocumentTasks, useFolderTree, type DocsData } from '@/lib/documents';
import { retryFile, shareableFile, usePendingFiles } from '@/lib/files';
import { supabaseClient } from '@/lib/sync';
import { useLocalQuery } from '@/lib/local-query';

const STATUSES = Object.keys(DOCUMENT_STATUS) as DocumentStatus[];
const ROLE_ORDER = { requires: 0, produces: 1, reference: 2 } as const;

export default function DocumentScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const p = usePalette();
  const scope = useLocalQuery(['documents'], async (engine) => (await engine.db.all<{ scope_id: string }>('select scope_id from documents where id = ? and deleted_at is null', [id]))[0]?.scope_id ?? null, [id]);
  const docs = useDocsData(scope ?? null);
  const doc = docs.documents.find((d) => d.id === id);
  if (!doc || !scope) {
    return (
      <Screen>
        <Stack.Screen options={{ title: 'Dokument' }} />
        <Text style={{ color: p.muted, textAlign: 'center', padding: 24 }}>{scope === undefined || scope ? 'Wczytywanie…' : 'Tego dokumentu już nie ma (w koszu albo niedostępny na tym urządzeniu).'}</Text>
      </Screen>
    );
  }
  return <DocumentDetails doc={doc} docs={docs} workspaceId={scope} />;
}

function DocumentDetails({ doc, docs, workspaceId }: { doc: DocItem; docs: DocsData; workspaceId: string }) {
  const p = usePalette();
  const { data, today } = useView();
  const { run, notify } = useTaskActions();
  const tree = useFolderTree(data, workspaceId, docs);
  const { canEdit, addVersions, moveDocs } = useDocumentActions(data, docs, workspaceId);
  const editable = canEdit(doc.listId);
  const [title, setTitle] = useState<string | null>(null);
  const [number, setNumber] = useState<string | null>(null);
  const [description, setDescription] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const versions = documentVersions(docs.versions, doc.id);
  const current = currentVersion(doc, docs.versions);
  const drive = documentDriveLink(doc, docs.versions);
  const waiting = usePendingFiles().filter((f) => f.documentId === doc.id && !versions.some((v) => v.id === f.id));
  const path = folderPath(tree, doc.folderId);

  const patch = (fields: Parameters<typeof documentPatchOps>[1], text: string) => {
    const changed = documentPatchOps(doc, fields);
    if (changed.ops.length) void run(changed.ops, { text, undo: changed.undo });
  };
  const addFiles = (files: PickedFile[], status?: DocumentStatus) => (files.length ? addVersions(doc, files, { status }) : Promise.resolve(false));
  const signed = async () => {
    const files = await takePhoto(notify);
    if (files.length) await addFiles(files, 'ready');
  };
  const open = async (v: DocVersion) => {
    if (v.url) return void Linking.openURL(v.url);
    try {
      await previewVersion(v);
    } catch (error) {
      notify(`Nie udało się otworzyć: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const versionMenu = async (v: DocVersion, index: number) => {
    const action = await pickOption<'open' | 'share' | 'current' | 'remove'>(`v${index + 1} · ${v.name}`, [
      { label: v.url ? (driveLink(v.url) ? 'Otwórz w aplikacji Google' : 'Otwórz w przeglądarce') : 'Podgląd', value: 'open' },
      ...(v.url ? [] : [{ label: 'Udostępnij / zapisz', value: 'share' as const }]),
      ...(editable && v.id !== current?.id ? [{ label: 'Ustaw jako bieżącą', value: 'current' as const }] : []),
      ...(editable ? [{ label: 'Usuń wersję', value: 'remove' as const }] : []),
    ]);
    if (action === 'open') return open(v);
    if (action === 'share') {
      try {
        const file = await shareableFile({ id: v.id, storagePath: v.storagePath, name: v.name });
        await Sharing.shareAsync(file.uri, { mimeType: v.mime ?? undefined, dialogTitle: v.name });
      } catch (error) {
        notify(`Nie udało się udostępnić: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (action === 'current') patch({ current_version_id: v.id }, `Bieżąca: v${index + 1}`);
    if (action === 'remove') {
      const reset = doc.currentVersionId === v.id ? documentPatchOps(doc, { current_version_id: null }) : { ops: [], undo: [] };
      void run([{ table: 'document_versions', id: v.id, patch: { deleted_at: new Date().toISOString() } }, ...reset.ops], {
        text: `Usunięto v${index + 1}`,
        undo: [{ table: 'document_versions', id: v.id, patch: { deleted_at: null } }, ...reset.undo],
      });
    }
  };
  const addLinkVersion = () => {
    const parsed = parseHttpUrl(url);
    if (!parsed) return notify('Podaj adres zaczynający się od http:// albo https://');
    const same = driveVersionProblem(doc, docs.versions, parsed.href);
    if (same) return notify(same);
    const op = linkVersionOp(doc.id, parsed.href);
    const reset = doc.currentVersionId ? documentPatchOps(doc, { current_version_id: null }) : { ops: [], undo: [] };
    void run([op, ...reset.ops], { text: 'Dodano wersję linku', undo: [{ table: 'document_versions', id: op.id, patch: { deleted_at: new Date().toISOString() } }, ...reset.undo] });
    setUrl('');
  };
  const move = async () => {
    const target = await pickOption(
      'Przenieś do folderu',
      flattenFolders(tree)
        .filter((n) => n.id !== doc.folderId && canEdit(n.listId))
        .map((n) => ({ label: `${'  '.repeat(n.depth - 1)}${n.root ? '🗂' : '📁'} ${n.name}`, value: n })),
      { search: true },
    );
    if (target) await moveDocs([doc], target);
  };
  const remove = async () => {
    if (!(await confirm(`Przenieść „${doc.title}” do kosza?`, 'Powiązania z zadaniami przestaną blokować ich ukończenie.', 'Do kosza', 'Anuluj'))) return;
    const removed = deleteDocumentsOps([doc]);
    void run(removed.ops, { text: `„${doc.title}” w koszu`, undo: removed.undo });
    router.back();
  };

  return (
    <Screen>
      <Stack.Screen options={{ title: documentKindLabel(doc.kind, drive, DOCUMENT_KIND) }} />
      {path.length ? (
        <Text style={{ color: p.muted, fontSize: 13 }} numberOfLines={2}>
          📂{' '}
          {path.map((n, i) => (
            <Text key={n.id} style={{ color: p.accent }} onPress={() => router.push({ pathname: '/documents', params: { ws: workspaceId, folder: n.id } })}>
              {i ? ' / ' : ''}
              {n.name}
            </Text>
          ))}
        </Text>
      ) : null}
      {editable ? null : <Text style={{ color: p.muted, fontSize: 13 }}>Dokument jest udostępniony Ci tylko do podglądu — nie da się go zmienić.</Text>}
      <View style={styles.head}>
        <Text style={{ fontSize: 22 }}>{documentIcon(doc.kind, drive, DOC_ICON)}</Text>
        <TextInput
          value={title ?? doc.title}
          editable={editable}
          multiline
          accessibilityLabel="Nazwa dokumentu"
          onChangeText={setTitle}
          onBlur={() => {
            if (title !== null && title.trim() !== doc.title) {
              const problem = documentTitleProblem(title);
              if (problem) notify(problem);
              else patch({ title: title.trim() }, 'Zmieniono nazwę');
            }
            setTitle(null);
          }}
          style={[styles.title, { color: p.fg }]}
        />
      </View>
      <View style={styles.chips}>
        {STATUSES.map((s) => (
          <Chip key={s} label={DOCUMENT_STATUS[s]} selected={doc.status === s} disabled={!editable} onPress={() => patch({ status: s }, `Status: ${DOCUMENT_STATUS[s]}`)} />
        ))}
      </View>
      <Text style={{ color: p.muted, fontSize: 12 }}>{DOCUMENT_STATUS_HINT[doc.status]}</Text>

      {doc.kind === 'email' ? <EmailSection doc={doc} docs={docs} versions={versions} editable={editable} /> : null}

      {doc.kind === 'file' || doc.kind === 'link' ? (
        <PanelSection id="doc-versions" title="Wersje" count={versions.length + waiting.length || undefined}>
          {editable && doc.kind === 'file' ? (
            <View style={styles.chips}>
              <Chip label="📷 Zdjęcie" onPress={() => void takePhoto(notify).then((f) => addFiles(f))} />
              <Chip label="📎 Plik" onPress={() => void pickFiles().then((f) => addFiles(f))} />
              {doc.status !== 'ready' ? <Chip label="📷 Podpisany → Gotowy" onPress={() => void signed()} /> : null}
            </View>
          ) : null}
          {editable && doc.kind === 'link' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TextInput
                value={url}
                onChangeText={setUrl}
                placeholder="https://… (nowa wersja)"
                placeholderTextColor={p.muted}
                autoCapitalize="none"
                keyboardType="url"
                onSubmitEditing={addLinkVersion}
                style={[styles.input, { flex: 1, color: p.fg, borderColor: p.border }]}
              />
              <Button title="Dodaj" onPress={addLinkVersion} />
            </View>
          ) : null}
          {[...versions].reverse().map((v) => {
            const index = versions.indexOf(v);
            return (
              <Pressable
                key={v.id}
                accessibilityRole="button"
                accessibilityLabel={`Wersja ${index + 1}: ${v.name}`}
                accessibilityHint="Otwiera podgląd; przytrzymaj, aby zobaczyć więcej"
                onPress={() => void open(v)}
                onLongPress={() => void versionMenu(v, index)}
                style={({ pressed }) => [styles.version, { borderColor: v.id === current?.id ? p.accent : p.border, opacity: pressed ? 0.6 : 1 }]}
              >
                <Text style={{ color: p.muted, fontSize: 12, width: 26 }}>v{index + 1}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: p.fg, fontSize: 14 }} numberOfLines={1}>
                    {v.name}
                  </Text>
                  <Text style={{ color: p.muted, fontSize: 12 }}>
                    {[v.sizeBytes !== null ? formatBytes(v.sizeBytes) : null, new Date(v.uploadedAt).toLocaleDateString('pl-PL'), v.id === current?.id ? 'bieżąca' : null].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel={`Więcej: wersja ${index + 1}`} hitSlop={8} onPress={() => void versionMenu(v, index)}>
                  <Text style={{ color: p.muted, fontSize: 18 }}>⋯</Text>
                </Pressable>
              </Pressable>
            );
          })}
          {waiting.map((f) => (
            <View key={f.id} style={[styles.version, { borderColor: p.border, borderStyle: 'dashed' }]}>
              <Text style={{ color: p.muted, fontSize: 12, width: 26 }}>⏳</Text>
              <Text style={{ color: p.fg, fontSize: 14, flex: 1 }} numberOfLines={1}>
                {f.name}
              </Text>
              {f.failed ? (
                <Text style={{ color: p.bad, fontSize: 12 }} onPress={() => void retryFile(f.id)}>
                  Nie wysłano · ponów
                </Text>
              ) : (
                <Text style={{ color: p.muted, fontSize: 12 }}>czeka na wysłanie</Text>
              )}
            </View>
          ))}
          {!versions.length && !waiting.length ? <Text style={{ color: p.muted, fontSize: 13 }}>{doc.kind === 'file' && editable ? 'Brak pliku — zrób zdjęcie albo wybierz plik.' : 'Brak wersji.'}</Text> : null}
        </PanelSection>
      ) : null}

      <LockedSections value={!editable}>
        <PanelSection id="details" title="Szczegóły">
          <View style={styles.cells}>
            <Cell label="Termin" value={doc.dueDate ? shortDate(doc.dueDate) : '—'} onPress={() => void pickDate({ title: 'Termin', value: doc.dueDate, today, allowNone: true }).then((d) => d !== undefined && patch({ due_date: d }, 'Zmieniono termin'))} />
            <Cell
              label="Ważny do"
              value={doc.validUntil ? shortDate(doc.validUntil) : '—'}
              tone={doc.validUntil && doc.validUntil < today ? 'bad' : undefined}
              onPress={() => void pickDate({ title: 'Ważny do', value: doc.validUntil, today, allowNone: true }).then((d) => d !== undefined && patch({ valid_until: d }, 'Zmieniono ważność'))}
            />
            <Cell label="Folder" value={path.at(-1)?.name ?? '—'} onPress={() => void move()} />
          </View>
          <Text style={{ color: p.muted, fontSize: 12 }}>Sygnatura</Text>
          <TextInput
            value={number ?? doc.number ?? ''}
            placeholder="np. UM/2026/14"
            placeholderTextColor={p.muted}
            onChangeText={setNumber}
            onBlur={() => {
              if (number !== null) patch({ number: number.trim() || null }, 'Zmieniono sygnaturę');
              setNumber(null);
            }}
            style={[styles.input, { color: p.fg, borderColor: p.border }]}
          />
        </PanelSection>

        <PanelSection id="Opis" title={doc.kind === 'note' ? 'Treść' : doc.kind === 'email' ? 'Notatka' : 'Opis'}>
          <TextInput
            value={description ?? doc.descriptionMd ?? ''}
            multiline
            maxLength={20000}
            placeholder={doc.kind === 'note' ? 'Treść notatki…' : 'Dodaj opis…'}
            placeholderTextColor={p.muted}
            onChangeText={setDescription}
            onBlur={() => {
              if (description !== null) patch({ description_md: description.trim() ? description : null }, 'Zapisano opis');
              setDescription(null);
            }}
            style={[styles.input, { color: p.fg, borderColor: p.border, minHeight: 96, textAlignVertical: 'top' }]}
          />
        </PanelSection>
      </LockedSections>

      <DocumentTasks documentId={doc.id} />
      <Relations doc={doc} docs={docs} editable={editable} canEdit={canEdit} />
      <PanelSection id="history" title="Historia zmian" defaultCollapsed readable>
        <DocumentHistoryRows doc={doc} docs={docs} tree={tree} />
      </PanelSection>

      <Text style={{ color: p.muted, fontSize: 12 }}>
        {doc.createdAt ? `Dodano ${shortDate(doc.createdAt.slice(0, 10))}` : 'Dodano teraz (jeszcze nie wysłane)'}
      </Text>
      {editable ? (
        <Row>
          {doc.status === 'ready' ? <Button title="Otwórz ponownie" kind="secondary" onPress={() => patch({ status: 'draft' }, 'Otwarto ponownie')} /> : null}
          <Button title="Do kosza" kind="danger" onPress={() => void remove()} />
        </Row>
      ) : null}
    </Screen>
  );
}

function Cell({ label, value, tone, onPress }: { label: string; value: string; tone?: 'bad'; onPress: () => void }) {
  const p = usePalette();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}: ${value}`} onPress={onPress} style={({ pressed }) => [styles.cell, { borderColor: p.border, opacity: pressed ? 0.6 : 1 }]}>
      <Text style={{ color: p.muted, fontSize: 12 }}>{label}</Text>
      <Text style={{ color: tone ? p[tone] : p.fg, fontSize: 14 }} numberOfLines={1}>
        {value}
      </Text>
    </Pressable>
  );
}

/** Mail: nagłówki, wyciąg albo cała treść z pliku `.eml`, wątek i załączniki. */
function EmailSection({ doc, docs, versions, editable }: { doc: DocItem; docs: DocsData; versions: DocVersion[]; editable: boolean }) {
  const p = usePalette();
  const { notify } = useTaskActions();
  const [body, setBody] = useState<string | 'loading' | null>(null);
  const meta = doc.email;
  const file = versions.find((v) => v.storagePath) ?? null;
  const thread = emailThread(doc.id, docs.documents);
  const attachments = emailAttachments(doc.id, docs.documents);
  const showAll = async () => {
    if (!file) return;
    setBody('loading');
    try {
      setBody(emailBodyMarkdown(await readEmail(file)));
    } catch (error) {
      setBody(null);
      notify(`Nie udało się odczytać maila: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  if (!meta) return null;
  const mailDateTime = (at: string) => new Date(at).toLocaleString('pl-PL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const line = (label: string, value: string) => (
    <Text style={{ color: p.fg, fontSize: 13 }}>
      <Text style={{ color: p.muted }}>{label}: </Text>
      {value}
    </Text>
  );
  return (
    <PanelSection id="doc-mail" title="Wiadomość" readable>
      {line('Od', meta.from ?? '—')}
      {meta.to.length ? line('Do', meta.to.join(', ')) : null}
      {meta.cc.length ? line('DW', meta.cc.join(', ')) : null}
      {line('Wysłano', meta.date ? mailDateTime(meta.date) : '—')}
      {meta.received ? line('Odebrano', mailDateTime(meta.received)) : null}
      {meta.subject && meta.subject !== doc.title ? line('Temat', meta.subject) : null}
      {body && body !== 'loading' ? <MarkdownView source={body || 'Wiadomość bez treści.'} /> : doc.excerpt ? <Text style={{ color: p.fg, fontSize: 14 }}>{doc.excerpt}</Text> : <Text style={{ color: p.muted, fontSize: 13 }}>Wiadomość bez treści.</Text>}
      {file && (body === null || body === 'loading') ? (
        <Row>
          <Button title={body === 'loading' ? 'Wczytywanie…' : 'Pokaż całą wiadomość'} kind="secondary" disabled={body === 'loading'} onPress={() => void showAll()} />
          <Button title="Otwórz .eml" kind="secondary" onPress={() => void previewVersion(file).catch((e: unknown) => notify(String(e)))} />
        </Row>
      ) : null}
      {attachments.length ? (
        <View style={{ gap: 2 }}>
          <Text style={{ color: p.muted, fontSize: 12 }}>Załączniki</Text>
          {attachments.map((a) => (
            <Text key={a.id} style={{ color: p.accent, fontSize: 14 }} onPress={() => openDocument(a.id)}>
              📎 {a.title}
            </Text>
          ))}
        </View>
      ) : null}
      {thread.length > 1 ? (
        <View style={{ gap: 2 }}>
          <Text style={{ color: p.muted, fontSize: 12 }}>Wątek ({thread.length})</Text>
          {thread.map((t) => (
            <Text
              key={t.doc.id}
              onPress={t.doc.id === doc.id ? undefined : () => openDocument(t.doc.id)}
              style={{ color: t.doc.id === doc.id ? p.fg : p.accent, fontSize: 14, paddingLeft: Math.min(t.depth, 6) * 12, fontWeight: t.doc.id === doc.id ? '600' : 'normal' }}
              numberOfLines={1}
            >
              {t.orphan ? '… ' : ''}✉️ {t.doc.title}
              <Text style={{ color: p.muted, fontSize: 12 }}>{t.doc.email?.date ? `  ${new Date(t.doc.email.date).toLocaleDateString('pl-PL')}` : ''}</Text>
            </Text>
          ))}
        </View>
      ) : null}
      <MailAi doc={doc} docs={docs} editable={editable} />
    </PanelSection>
  );
}

/** Zadania, które dokumentu wymagają, tworzą go albo go dotyczą (powiązania dodaje się na ekranie zadania). */
function DocumentTasks({ documentId }: { documentId: string }) {
  const p = usePalette();
  const { data } = useView();
  const links = useDocumentTasks(documentId);
  const tasks = new Map(data.tasks.map((t) => [t.id, t]));
  const items = links
    .filter((l) => tasks.has(l.link.taskId))
    .sort((a, b) => ROLE_ORDER[a.link.role] - ROLE_ORDER[b.link.role] || Number(!isOpen(tasks.get(a.link.taskId)!)) - Number(!isOpen(tasks.get(b.link.taskId)!)) || compareText(a.title, b.title));
  if (!items.length) return null;
  return (
    <PanelSection id="doc-tasks" title="Powiązane zadania" count={items.length} readable>
      {items.map(({ link, title }) => {
        const task = tasks.get(link.taskId)!;
        return (
          <Pressable key={link.id} accessibilityRole="button" onPress={() => router.push({ pathname: '/task/[id]', params: { id: task.id } })} style={({ pressed }) => [styles.taskRow, { opacity: pressed ? 0.6 : 1 }]}>
            <Text style={{ color: p.muted, fontSize: 12, width: 60 }}>{TASK_DOCUMENT_ROLE[link.role].label}</Text>
            <Text style={{ color: isOpen(task) ? p.fg : p.muted, fontSize: 14, flex: 1, textDecorationLine: isOpen(task) ? 'none' : 'line-through' }} numberOfLines={1}>
              {title}
            </Text>
            {link.waivedAt ? <Text style={{ color: p.muted, fontSize: 12 }}>pominięto</Text> : null}
          </Pressable>
        );
      })}
    </PanelSection>
  );
}

/** Relacje w obie strony; „zastępuje” i „wynika z” można dodawać i usuwać. */
function Relations({ doc, docs, editable, canEdit }: { doc: DocItem; docs: DocsData; editable: boolean; canEdit: (listId: string | null) => boolean }) {
  const p = usePalette();
  const { run, notify } = useTaskActions();
  const rows = documentRelations(doc, docs.documents);
  const add = async () => {
    const kind = await pickOption<DocumentRelationKind>(
      'Rodzaj relacji',
      EDITABLE_RELATIONS.map((k) => ({ label: `${DOCUMENT_RELATION[k].out} — ${DOCUMENT_RELATION[k].hint}`, value: k })),
    );
    if (!kind) return;
    const target = await pickOption<DocItem>(
      DOCUMENT_RELATION[kind].out,
      relationCandidates(doc, kind, docs.documents).map((d) => ({ label: `${DOC_ICON[d.kind]} ${d.title}${d.number ? ` · ${d.number}` : ''}`, value: d })),
      { search: true },
    );
    if (!target) return;
    const problem = relationProblem(doc, kind, target, docs.documents);
    if (problem) return notify(problem);
    if (kind === 'supersedes' && !canEdit(target.listId)) return notify('Zastępowanego dokumentu nie możesz zmienić (status „Nieaktualny”).');
    const made = addRelationOps(doc, kind, target, docs.documents);
    void run(made.ops, { text: `${DOCUMENT_RELATION[kind].out} „${target.title}”`, undo: made.undo });
  };
  if (!rows.length && !editable) return null;
  return (
    <PanelSection id="doc-relations" title="Relacje" count={rows.length || undefined} readable right={editable ? <Chip label="+ Dodaj" onPress={() => void add()} /> : undefined}>
      {rows.map((r) => {
        const owner = r.direction === 'out' ? doc : r.doc;
        const removable = editable && !!owner && EDITABLE_RELATIONS.includes(r.kind) && canEdit(owner.listId);
        return (
          <View key={`${r.direction}:${r.kind}:${r.id}`} style={styles.taskRow}>
            <Text style={{ color: p.muted, fontSize: 12, width: 96 }}>{DOCUMENT_RELATION[r.kind][r.direction]}</Text>
            {r.doc ? (
              <Text style={{ color: p.accent, fontSize: 14, flex: 1 }} numberOfLines={1} onPress={() => openDocument(r.doc!.id)}>
                {DOC_ICON[r.doc.kind]} {r.doc.title}
              </Text>
            ) : (
              <Text style={{ color: p.muted, fontSize: 14, flex: 1 }}>niedostępny</Text>
            )}
            {r.doc ? <StatusText status={r.doc.status} /> : null}
            {removable && owner ? (
              <Text
                accessibilityRole="button"
                accessibilityLabel="Usuń relację"
                style={{ color: p.muted, fontSize: 16, paddingHorizontal: 6 }}
                onPress={() => {
                  const removed = removeRelationOps(owner, r.kind, r.direction === 'out' ? r.id : doc.id);
                  void run(removed.ops, { text: 'Usunięto relację', undo: removed.undo });
                }}
              >
                ✕
              </Text>
            ) : null}
          </View>
        );
      })}
      {!rows.length ? <Text style={{ color: p.muted, fontSize: 13 }}>Brak relacji.</Text> : null}
    </PanelSection>
  );
}

/** Wpisy `activity_log` dokumentu (serwer — tylko z siecią), pobierane po rozwinięciu sekcji. */
function DocumentHistoryRows({ doc, docs, tree }: { doc: DocItem; docs: DocsData; tree: FolderNode[] }) {
  const p = usePalette();
  const { data } = useView();
  const [state, setState] = useState<{ rows: ActivityRow[]; error: string | null } | null>(null);
  useEffect(() => {
    let alive = true;
    void supabaseClient()
      .from('activity_log')
      .select('id, at, changes, source')
      .eq('row_id', doc.id)
      .order('at', { ascending: false })
      .order('id', { ascending: false })
      .limit(100)
      .then(({ data: rows, error }) => alive && setState({ rows: (rows as ActivityRow[] | null) ?? [], error: error ? 'Historia jest dostępna z siecią.' : null }));
    return () => {
      alive = false;
    };
  }, [doc.id, doc.updatedAt]);
  const entries = useMemo(
    () =>
      documentActivityEntries(state?.rows ?? [], {
        people: new Map(data.collaborators.map((c) => [c.id, c.name])),
        folders: new Map(flattenFolders(tree).map((n) => [n.id, n.name])),
        documents: new Map(docs.documents.map((d) => [d.id, d.title])),
      }),
    [state, data.collaborators, tree, docs.documents],
  );
  if (state === null) return <Text style={{ color: p.muted, fontSize: 13 }}>Wczytywanie…</Text>;
  if (state.error) return <Text style={{ color: p.muted, fontSize: 13 }}>{state.error}</Text>;
  if (!entries.length) return <Text style={{ color: p.muted, fontSize: 13 }}>Brak wpisów.</Text>;
  return (
    <View style={{ gap: 8 }}>
      {entries.map((entry) => (
        <View key={entry.id}>
          <Text style={{ color: p.muted, fontSize: 12 }}>
            {new Date(entry.at).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit' })}
            {entry.created ? ' · utworzono' : ''}
            {entry.by ? ` · ${entry.by}` : ''}
          </Text>
          {entry.lines.map((line, i) => (
            <Text key={i} style={{ color: p.fg, fontSize: 13, paddingLeft: 10 }}>
              {line}
            </Text>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
  title: { flex: 1, fontSize: 20, fontWeight: '600', paddingVertical: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  input: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15 },
  version: { flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8 },
  cells: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  cell: { flexGrow: 1, flexBasis: '30%', borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6 },
  taskRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
});
