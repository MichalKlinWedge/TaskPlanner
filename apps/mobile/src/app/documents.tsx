/**
 * Dokumenty projektu na telefonie (M23, D4 — jak `#/docs` na webie): przestrzeń (chipy), wyszukiwarka po nazwie
 * i sygnaturze, foldery inteligentne (brakujące, w przygotowaniu, do akceptacji, wygasające, poza projektami),
 * ścieżka folderu, podfoldery i dokumenty. W folderze: 📷 zdjęcie i 📎 pliki jako nowe dokumenty (`.eml` = import
 * maili z wątkiem i załącznikami), nowy folder, notatka, link i „Wymagany” (zaślepka bez pliku); folder
 * przestrzeni — zmiana nazwy, przeniesienie, kosz. Wszystko działa offline (lokalna baza + kolejka plików).
 * Przytrzymanie dokumentu włącza zaznaczanie (stuknięcie zaznacza / odznacza, „wstecz” kończy) z paskiem zmian
 * grupowych `components/document-bulk.tsx` (status, powiązanie z zadaniem, termin, ważność, przeniesienie, kosz).
 * Parametry: `ws` (przestrzeń), `folder` (id folderu, też folderu projektu `projectFolderId`), `smart`.
 */
import {
  createDocumentOps,
  createFolderOps,
  deleteFolderOps,
  documentTitleProblem,
  findNode,
  flattenFolders,
  folderDocs,
  folderNameProblem,
  folderPath,
  documentDriveLinks,
  linkName,
  linkVersionOp,
  moveFolderOps,
  moveFolderProblem,
  parseHttpUrl,
  plural,
  projectFolderId,
  renameFolderOps,
  searchDocs,
  smartFolderDocs,
  type FolderNode,
  type SmartFolder,
  type TaskOp,
} from '@taskplanner/core';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { BackHandler, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { confirm, useTaskActions } from '@/components/actions';
import { DocumentBulkBar } from '@/components/document-bulk';
import { DocRow, openDocument, pickFiles, takePhoto, useDocAuthors, useDocumentActions } from '@/components/documents';
import { pickOption } from '@/components/pickers';
import { Button, Chip, Row, Screen, usePalette } from '@/components/ui';
import { useView } from '@/lib/app-data';
import { readJson, writeJson } from '@/lib/config';
import { useDocsData, useFolderTree } from '@/lib/documents';
import { useLocalQuery } from '@/lib/local-query';

const SMART: { id: SmartFolder; icon: string; label: string; hint: string }[] = [
  { id: 'missing', icon: '❗', label: 'Brakujące', hint: 'Dokumenty w statusie „Wymagany” — potrzebne, a jeszcze ich nie ma.' },
  { id: 'draft', icon: '✏️', label: 'W przygotowaniu', hint: 'Dokumenty w statusie „W przygotowaniu” — jeszcze w pracy.' },
  { id: 'review', icon: '👀', label: 'Do akceptacji', hint: 'Dokumenty czekające na sprawdzenie.' },
  { id: 'expiring', icon: '⏳', label: 'Wygasające', hint: 'Ważność kończy się w ciągu 30 dni albo już minęła.' },
  { id: 'workspace', icon: '🗄', label: 'Poza projektami', hint: 'Dokumenty w folderach przestrzeni (wspólne dla kilku projektów).' },
];
const isSmart = (id: string | undefined): id is SmartFolder => SMART.some((s) => s.id === id);

type Adding = null | 'folder' | 'note' | 'link' | 'required' | 'rename';
const ADDING_LABEL: Record<Exclude<Adding, null>, string> = { folder: 'Nowy folder', note: 'Nowa notatka', link: 'Nowy link', required: 'Wymagany dokument (bez pliku)', rename: 'Nazwa folderu' };

/** Ostatnio wybrana przestrzeń (chipy) — kv per konto na tym telefonie. */
const pickedKey = (userId: string) => `documents.workspace:${userId}`;

/**
 * Przestrzeń folderu z parametrów: wprost, z projektu (folder główny), z wiersza folderu, ostatnio wybrana chipem
 * (usunięta / niedostępna pomijana) albo bieżąca.
 */
function useDocsWorkspace(ws: string | undefined, folder: string | undefined): string | null {
  const { data, workspaceId } = useView();
  const row = useLocalQuery(
    ['doc_folders'],
    async (engine) => (folder ? ((await engine.db.all<{ scope_id: string }>('select scope_id from doc_folders where id = ?', [folder]))[0]?.scope_id ?? null) : null),
    [folder],
  );
  const known = (id: string | null | undefined): id is string => !!id && data.workspaces.some((w) => w.id === id);
  if (known(ws)) return ws;
  const project = folder ? data.lists.find((l) => projectFolderId(l.id) === folder) : undefined;
  if (project) return project.workspaceId;
  if (row) return row;
  const stored = data.userId ? readJson<string | null>(pickedKey(data.userId), null) : null;
  return (known(stored) ? stored : null) ?? workspaceId ?? data.workspaces[0]?.id ?? null;
}

export default function DocumentsScreen() {
  const p = usePalette();
  const params = useLocalSearchParams<{ ws?: string; folder?: string; smart?: string }>();
  const { data, today } = useView();
  const { run, notify } = useTaskActions();
  const workspaceId = useDocsWorkspace(params.ws, params.folder);
  const docs = useDocsData(workspaceId);
  const tree = useFolderTree(data, workspaceId, docs);
  const actions = useDocumentActions(data, docs, workspaceId);
  const authorOf = useDocAuthors(data, workspaceId);
  const smart = isSmart(params.smart) ? params.smart : null;
  const node = params.folder && !smart ? findNode(tree, params.folder) : null;
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<Adding>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');

  const searching = !!query.trim();
  const driveLinks = useMemo(() => documentDriveLinks(docs.documents, docs.versions), [docs.documents, docs.versions]);
  const shown = searching ? searchDocs(docs.documents, query) : smart ? smartFolderDocs(smart, docs.documents, today) : node ? folderDocs(docs.documents, node.id) : [];
  const subfolders = searching || smart ? [] : node ? node.children : tree;
  const editable = node ? actions.canEdit(node.listId) : !smart && actions.canEdit(null);
  const path = node ? folderPath(tree, node.id) : [];
  const title = smart ? SMART.find((s) => s.id === smart)!.label : (node?.name ?? 'Dokumenty');
  const counts = new Map(SMART.map((s) => [s.id, smartFolderDocs(s.id, docs.documents, today).length]));
  const spaces = data.workspaces;

  // Zaznaczanie (`null` = wyłączone); tylko dokumenty widoczne na liście.
  const [picked, setPicked] = useState<ReadonlySet<string> | null>(null);
  const selected = picked ? shown.filter((d) => picked.has(d.id)) : [];
  const toggle = (id: string) => {
    const next = new Set(selected.map((d) => d.id));
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next.size ? next : null);
  };
  const selecting = picked !== null;
  useEffect(() => {
    if (!selecting) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setPicked(null);
      return true;
    });
    return () => sub.remove();
  }, [selecting]);

  const go = (next: { folder?: string; smart?: SmartFolder }) => router.push({ pathname: '/documents', params: { ws: workspaceId ?? undefined, ...next } });
  const startAdding = (kind: Adding) => {
    setAdding(kind);
    setName(kind === 'rename' ? (node?.name ?? '') : '');
    setUrl('');
  };

  const submit = () => {
    if (!workspaceId) return;
    if (adding === 'folder') {
      const problem = folderNameProblem(name);
      if (problem) return notify(problem);
      try {
        const made = createFolderOps({ workspaceId, parent: node, name });
        void run(made.ops, { text: `Dodano folder „${name.trim()}”`, undo: made.undo });
      } catch (error) {
        return notify(error instanceof Error ? error.message : String(error));
      }
    } else if (adding === 'rename') {
      if (!node?.folder) return;
      const problem = folderNameProblem(name);
      if (problem) return notify(problem);
      try {
        const renamed = renameFolderOps(node.folder, name);
        void run(renamed.ops, { text: 'Zmieniono nazwę folderu', undo: renamed.undo });
      } catch (error) {
        return notify(error instanceof Error ? error.message : String(error));
      }
    } else if (adding && node) {
      const link = adding === 'link' ? parseHttpUrl(url) : null;
      if (adding === 'link' && !link) return notify('Podaj adres zaczynający się od http:// albo https://');
      // Link bez nazwy: „Arkusz Google” / host strony (`linkName`).
      const title = name.trim() || (link ? linkName(link.href) : '');
      const problem = documentTitleProblem(title);
      if (problem) return notify(problem);
      const made = createDocumentOps({ folder: node, kind: adding === 'link' ? 'link' : adding === 'note' ? 'note' : 'file', title, status: adding === 'required' ? 'required' : 'draft' });
      const ops: TaskOp[] = link ? [...made.ops, linkVersionOp(made.id, link.href)] : made.ops;
      void run(ops, { text: `Dodano „${title}”`, undo: made.undo });
      openDocument(made.id);
    }
    setAdding(null);
  };

  const addPicked = async (files: Awaited<ReturnType<typeof pickFiles>>) => {
    if (!node || !files.length) return;
    const added = await actions.addFiles(node, files);
    if (added.length === 1) openDocument(added[0]!);
  };

  const moveFolder = async () => {
    if (!node?.folder) return;
    const targets = flattenFolders(tree).filter((f) => !moveFolderProblem(tree, node.id, f) && actions.canEdit(f.listId));
    const target = await pickOption<FolderNode | 'top'>(
      'Przenieś folder do',
      [
        ...(node.parentId && !node.listId ? [{ label: '🗄 Główny poziom przestrzeni', value: 'top' as const }] : []),
        ...targets.map((f) => ({ label: `${'  '.repeat(f.depth - 1)}📁 ${f.name}`, value: f })),
      ],
      { search: true },
    );
    if (!target) return;
    const dest = target === 'top' ? null : target;
    const problem = moveFolderProblem(tree, node.id, dest);
    if (problem) return notify(problem);
    const moved = moveFolderOps(node.folder, dest);
    void run(moved.ops, { text: `Przeniesiono folder „${node.name}”`, undo: moved.undo });
  };

  const removeFolder = async () => {
    if (!node?.folder) return;
    if (node.total && !(await confirm(`Przenieść do kosza folder „${node.name}”?`, `Razem z ${plural(node.total, ['dokumentem', 'dokumentami', 'dokumentami'])}.`, 'Do kosza', 'Anuluj'))) return;
    try {
      const removed = deleteFolderOps(docs.folders, docs.documents, node.id);
      void run(removed.ops, { text: `Folder „${node.name}” w koszu`, undo: removed.undo });
      router.back();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <Screen>
      <Stack.Screen options={{ title }} />
      {!node && !smart && spaces.length > 1 ? (
        <View style={styles.chips}>
          {spaces.map((w) => (
            <Chip
              key={w.id}
              label={w.name}
              selected={w.id === workspaceId}
              onPress={() => {
                if (data.userId) writeJson(pickedKey(data.userId), w.id);
                router.setParams({ ws: w.id });
              }}
            />
          ))}
        </View>
      ) : null}
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="Szukaj po nazwie i sygnaturze"
        placeholderTextColor={p.muted}
        accessibilityLabel="Szukaj dokumentów"
        style={[styles.search, { color: p.fg, borderColor: p.border }]}
      />
      {!node && !searching ? (
        <View style={styles.chips}>
          {SMART.map((s) => (
            <Chip key={s.id} label={`${s.icon} ${s.label}${counts.get(s.id) ? ` ${counts.get(s.id)}` : ''}`} selected={smart === s.id} onPress={() => (smart === s.id ? router.back() : go({ smart: s.id }))} />
          ))}
        </View>
      ) : null}
      {smart ? <Text style={{ color: p.muted, fontSize: 13 }}>{SMART.find((s) => s.id === smart)!.hint}</Text> : null}
      {path.length ? (
        <Text style={{ color: p.muted, fontSize: 13 }} numberOfLines={2}>
          📂{' '}
          {path.map((n, i) => (
            <Text key={n.id} onPress={n.id === node?.id ? undefined : () => go({ folder: n.id })} style={{ color: n.id === node?.id ? p.fg : p.accent }}>
              {i ? ' / ' : ''}
              {n.name}
            </Text>
          ))}
        </Text>
      ) : null}
      {node && !editable ? <Text style={{ color: p.muted, fontSize: 13 }}>Ten folder jest udostępniony Ci tylko do podglądu.</Text> : null}

      {editable && !searching && !smart ? (
        <View style={styles.chips}>
          {node ? (
            <>
              <Chip label="📷 Zdjęcie" onPress={() => void takePhoto(notify).then(addPicked)} />
              <Chip label="📎 Pliki" onPress={() => void pickFiles().then(addPicked)} />
              <Chip label="＋ Notatka" onPress={() => startAdding('note')} />
              <Chip label="＋ Link" onPress={() => startAdding('link')} />
              <Chip label="❗ Wymagany" onPress={() => startAdding('required')} />
            </>
          ) : null}
          <Chip label="＋ Folder" onPress={() => startAdding('folder')} />
          {node?.folder && !node.root ? (
            <>
              <Chip label="✎ Nazwa" onPress={() => startAdding('rename')} />
              <Chip label="⇄ Przenieś" onPress={() => void moveFolder()} />
              <Chip label="🗑 Usuń" onPress={() => void removeFolder()} />
            </>
          ) : null}
        </View>
      ) : null}

      {adding ? (
        <View style={[styles.form, { borderColor: p.border, backgroundColor: p.card }]}>
          <Text style={{ color: p.muted, fontSize: 13 }}>{ADDING_LABEL[adding]}</Text>
          <TextInput
            autoFocus
            value={name}
            onChangeText={setName}
            placeholder={adding === 'folder' || adding === 'rename' ? 'Nazwa folderu' : adding === 'link' ? 'Nazwa (puste = z adresu)' : 'Nazwa dokumentu'}
            placeholderTextColor={p.muted}
            onSubmitEditing={adding === 'link' ? undefined : submit}
            style={[styles.search, { color: p.fg, borderColor: p.border }]}
          />
          {adding === 'link' ? (
            <TextInput
              value={url}
              onChangeText={setUrl}
              placeholder="https://…"
              placeholderTextColor={p.muted}
              autoCapitalize="none"
              keyboardType="url"
              onSubmitEditing={submit}
              style={[styles.search, { color: p.fg, borderColor: p.border }]}
            />
          ) : null}
          <Row>
            <Button title={adding === 'rename' ? 'Zapisz' : 'Dodaj'} onPress={submit} />
            <Button title="Anuluj" kind="secondary" onPress={() => setAdding(null)} />
          </Row>
        </View>
      ) : null}

      {selecting && workspaceId ? (
        <DocumentBulkBar
          selected={selected}
          total={shown.length}
          workspaceId={workspaceId}
          tree={tree}
          canEdit={actions.canEdit}
          moveDocs={actions.moveDocs}
          onSelectAll={() => setPicked(new Set(shown.map((d) => d.id)))}
          onClear={() => setPicked(null)}
        />
      ) : shown.length > 1 ? (
        <Text style={{ color: p.muted, fontSize: 12 }}>Przytrzymaj dokument, żeby zaznaczyć kilka i zmienić je naraz.</Text>
      ) : null}

      <View style={[styles.list, { borderColor: p.border, backgroundColor: p.card }]}>
        {subfolders.map((f) => (
          <Pressable
            key={f.id}
            accessibilityRole="button"
            accessibilityLabel={`Folder ${f.name}, ${plural(f.total, ['dokument', 'dokumenty', 'dokumentów'])}`}
            onPress={() => go({ folder: f.id })}
            style={({ pressed }) => [styles.folder, { borderColor: p.border, backgroundColor: pressed ? p.border : 'transparent', opacity: f.archived ? 0.6 : 1 }]}
          >
            <Text style={{ fontSize: 18 }}>{f.root ? '🗂' : '📁'}</Text>
            <Text style={{ color: p.fg, fontSize: 15, flex: 1 }} numberOfLines={1}>
              {f.name}
              {f.archived ? '  · zarchiwizowany' : ''}
            </Text>
            {f.total ? <Text style={{ color: p.muted, fontSize: 13 }}>{f.total}</Text> : null}
            <Text style={{ color: p.muted, fontSize: 18 }}>›</Text>
          </Pressable>
        ))}
        {shown.map((d) => (
          <DocRow
            key={d.id}
            doc={d}
            drive={driveLinks.get(d.id)}
            today={today}
            author={authorOf(d.createdBy)}
            timeZone={data.settings.timeZone}
            hint={searching || smart ? folderPath(tree, d.folderId).map((n) => n.name).join(' / ') : undefined}
            checked={selecting ? picked.has(d.id) : undefined}
            onPress={selecting ? () => toggle(d.id) : undefined}
            onLongPress={() => toggle(d.id)}
            right={selecting ? <View /> : undefined}
          />
        ))}
        {!subfolders.length && !shown.length ? (
          <Text style={{ color: p.muted, textAlign: 'center', padding: 24 }}>
            {searching ? 'Nic nie pasuje.' : smart ? 'Brak takich dokumentów.' : node ? 'Pusty folder. Dodaj zdjęcie, plik albo notatkę.' : 'Brak folderów. Projekty mają foldery same z siebie.'}
          </Text>
        ) : null}
      </View>
    </Screen>
  );
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  search: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 15 },
  form: { gap: 8, padding: 12, borderWidth: 1, borderRadius: 10 },
  list: { borderWidth: 1, borderRadius: 10, overflow: 'hidden' },
  folder: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 12, borderBottomWidth: StyleSheet.hairlineWidth },
});
