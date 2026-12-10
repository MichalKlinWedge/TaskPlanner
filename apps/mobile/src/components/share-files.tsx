/**
 * Pliki i linki udostępnione z innej aplikacji (M23, D4: PDF z poczty, `.eml`, zdjęcie z galerii) → dokumenty projektu:
 * nowe dokumenty w wybranym folderze (`.eml` = import maila z wątkiem i załącznikami) albo nowa wersja wybranego
 * dokumentu (opcjonalnie od razu „Gotowy” — np. skan podpisanego protokołu). Ostatni folder pamięta urządzenie
 * (kv `documents.shareFolder`). Działa offline: dokumenty w lokalnej bazie, pliki w kolejce.
 * Link (`link`, np. z aplikacji Dysku Google — G0) = dokument-link w folderze albo nowa wersja dokumentu-linku.
 */
import { compareText, DOCUMENT_STATUS, DRIVE_LINK_ICON, DRIVE_LINK_TYPE, driveLink, folderTree, formatBytes, linkName, plural, type DocItem, type FolderNode } from '@taskplanner/core';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { BackHandler, StyleSheet, Text, View } from 'react-native';

import { useAppData } from '@/lib/app-data';
import { readJson, writeJson } from '@/lib/config';
import { canEditDocs, docLists, isEmailFile, useDocsData } from '@/lib/documents';

import { DOC_ICON, openDocument, useDocumentActions, type PickedFile } from './documents';
import { pickOption } from './pickers';
import { Button, Chip, Row, usePalette } from './ui';

const LAST_FOLDER = 'documents.shareFolder';

type Target = { kind: 'folder'; node: FolderNode; workspaceId: string } | { kind: 'version'; doc: DocItem };

export function ShareFiles({ files = [], link, onDone }: { files?: PickedFile[]; link?: { url: string; title: string | null }; onDone: () => void }) {
  const p = usePalette();
  const data = useAppData();
  const all = useDocsData(null);
  const lists = useMemo(() => docLists(data), [data]);
  /** Foldery, do których wolno dodawać, ze wszystkich przestrzeni (nazwa przestrzeni w etykiecie). */
  const folders = useMemo(
    () =>
      data.workspaces.flatMap((w) => {
        const flat = (nodes: FolderNode[]): FolderNode[] => nodes.flatMap((n) => [n, ...flat(n.children)]);
        return flat(folderTree(w.id, all.folders, lists, all.documents))
          .filter((n) => !n.archived && canEditDocs(data, w.id, n.listId))
          .map((node) => ({ node, workspace: w }));
      }),
    [data, all.folders, all.documents, lists],
  );
  const [chosen, setTarget] = useState<Target | null>(null);
  // Bez wyboru — ostatni folder (dane wczytują się po otwarciu ekranu, więc liczony przy każdym renderze).
  const last = chosen ? null : folders.find((f) => f.node.id === readJson<string | null>(LAST_FOLDER, null));
  const target: Target | null = chosen ?? (last ? { kind: 'folder', node: last.node, workspaceId: last.workspace.id } : null);
  const [ready, setReady] = useState(false);
  const [result, setResult] = useState<{ text: string; open: () => void } | null>(null);
  const workspaceId = target?.kind === 'folder' ? target.workspaceId : (target?.doc.workspaceId ?? null);
  const docs = useDocsData(workspaceId);
  const actions = useDocumentActions(data, docs, workspaceId);
  const mails = files.filter((f) => isEmailFile({ name: f.name, mime: f.mime }));
  const single = link ? true : files.length === 1 && !mails.length;
  const drive = link ? driveLink(link.url) : null;

  const chooseFolder = async () => {
    const picked = await pickOption(
      'Folder dokumentów',
      folders.map(({ node, workspace }) => ({
        label: `${'  '.repeat(node.depth - 1)}${node.root ? '🗂' : '📁'} ${node.name}${node.depth === 1 && data.workspaces.length > 1 ? `  · ${workspace.name}` : ''}`,
        value: { node, workspaceId: workspace.id },
        selected: target?.kind === 'folder' && target.node.id === node.id,
      })),
      { search: true },
    );
    if (picked) setTarget({ kind: 'folder', ...picked });
  };
  const chooseDocument = async () => {
    const editable = all.documents
      .filter((d) => !d.deletedAt && d.kind === (link ? 'link' : 'file') && canEditDocs(data, d.workspaceId, d.listId))
      .sort((a, b) => Number(b.status === 'required') - Number(a.status === 'required') || compareText(a.title, b.title));
    if (!editable.length) return;
    const doc = await pickOption(
      'Nowa wersja dokumentu',
      editable.map((d) => ({ label: `${DOC_ICON[d.kind]} ${d.title} · ${DOCUMENT_STATUS[d.status]}`, value: d })),
      { search: true },
    );
    if (doc) setTarget({ kind: 'version', doc });
  };

  const add = async () => {
    if (!target) return;
    if (link && target.kind === 'folder') {
      writeJson(LAST_FOLDER, target.node.id);
      const id = await actions.addLink(target.node, link.url, link.title);
      if (!id) return;
      setResult({ text: `Dodano „${link.title?.trim() || linkName(link.url)}” do „${target.node.name}”.`, open: () => openDocument(id) });
    } else if (link && target.kind === 'version') {
      const doc = target.doc;
      if (!(await actions.addLinkVersion(doc, link.url))) return;
      setResult({ text: `„${doc.title}” — nowa wersja.`, open: () => openDocument(doc.id) });
    } else if (target.kind === 'folder') {
      writeJson(LAST_FOLDER, target.node.id);
      const added = await actions.addFiles(target.node, files);
      if (!added.length) return;
      const folder = target.node;
      setResult({
        text: `Dodano ${plural(added.length, ['dokument', 'dokumenty', 'dokumentów'])} do „${folder.name}”.`,
        open: () => (added.length === 1 ? openDocument(added[0]!) : router.push({ pathname: '/documents', params: { ws: target.workspaceId, folder: folder.id } })),
      });
    } else {
      const doc = target.doc;
      if (!(await actions.addVersions(doc, files, { status: ready ? 'ready' : undefined }))) return;
      setResult({ text: `„${doc.title}” — nowa wersja${ready ? ', „Gotowy”' : ''}.`, open: () => openDocument(doc.id) });
    }
    onDone();
  };

  if (result) {
    return (
      <View style={{ gap: 12 }}>
        <Text style={{ color: p.ok, fontSize: 16 }}>{result.text}</Text>
        <Button title="Gotowe — wróć" onPress={() => BackHandler.exitApp()} />
        <Button kind="secondary" title="Otwórz w Task Planner" onPress={result.open} />
      </View>
    );
  }

  return (
    <View style={{ gap: 12 }}>
      <View style={[styles.box, { borderColor: p.border, backgroundColor: p.card }]}>
        {link ? (
          <>
            <Text style={{ color: p.fg }} numberOfLines={2}>
              {drive ? DRIVE_LINK_ICON[drive.type] : '🔗'} {link.title?.trim() || linkName(link.url)}
            </Text>
            <Text style={{ color: p.muted, fontSize: 12 }} numberOfLines={1}>
              {drive ? `${DRIVE_LINK_TYPE[drive.type]} · ` : ''}
              {link.url}
            </Text>
          </>
        ) : null}
        {files.map((f, i) => (
          <Text key={`${f.uri}:${i}`} style={{ color: p.fg }} numberOfLines={1}>
            {isEmailFile({ name: f.name, mime: f.mime }) ? '✉️' : '📄'} {f.name || 'plik'}
            <Text style={{ color: p.muted, fontSize: 12 }}>{f.size ? `  ${formatBytes(f.size)}` : ''}</Text>
          </Text>
        ))}
      </View>
      <Text style={{ color: p.muted }}>
        {link ? 'Dodaj jako dokument-link w folderze albo nową wersję istniejącego linku.' : mails.length ? 'Maile trafią do folderu razem z załącznikami i wątkiem.' : 'Dodaj jako nowe dokumenty albo nową wersję istniejącego dokumentu.'}
      </Text>
      <View style={styles.chips}>
        <Chip label={target?.kind === 'folder' ? `📁 ${target.node.name}` : '📁 Wybierz folder…'} selected={target?.kind === 'folder'} onPress={() => void chooseFolder()} />
        {single ? <Chip label={target?.kind === 'version' ? `📄 ${target.doc.title}` : '📄 Nowa wersja dokumentu…'} selected={target?.kind === 'version'} onPress={() => void chooseDocument()} /> : null}
      </View>
      {target?.kind === 'version' && !link ? <Chip label="Oznacz jako „Gotowy” (np. podpisany)" selected={ready} onPress={() => setReady((r) => !r)} /> : null}
      {!folders.length ? <Text style={{ color: p.muted }}>Nie masz folderów dokumentów, do których możesz dodawać — każdy projekt ma swój folder.</Text> : null}
      <Row>
        <Button title={target?.kind === 'version' ? 'Dodaj wersję' : 'Dodaj'} disabled={!target} onPress={() => void add()} />
      </Row>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 4 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
});
