/**
 * Dokumenty w koszu (M23) — pod zadaniami na ekranie „Kosz” (jak `document-trash.tsx` na webie): ostatnie
 * 30 dni, „Przywróć” (z folderami w koszu, z „Cofnij”) i „Usuń na stałe” (`purge_documents`, tylko z siecią).
 */
import { canEditScope, docFolderFromRow, documentFromRow, documentPurgeErrorText, documentPurgeQuestion, restoreDocumentsOps, restoredFolderNames, trashedDocuments, trashSince, type DocItem } from '@taskplanner/core';
import { purgeDocuments, type SqlRow } from '@taskplanner/sync';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { listEditable, useAppData } from '@/lib/app-data';
import { reportError } from '@/lib/error-log';
import { useLocalQuery } from '@/lib/local-query';
import { supabaseClient, syncNow } from '@/lib/sync';

import { confirm, useTaskActions } from './actions';
import { DOC_ICON } from './documents';
import { Button, usePalette } from './ui';

export function DocumentTrash() {
  const p = usePalette();
  const data = useAppData();
  const { run, notify } = useTaskActions();
  const [since] = useState(() => trashSince(Date.now()));
  const [busy, setBusy] = useState<string | null>(null);
  const loaded = useLocalQuery(
    ['documents', 'doc_folders'],
    async (engine) => {
      const [docs, folders] = await Promise.all([
        engine.db.all<SqlRow>('select * from documents where deleted_at is not null and deleted_at > ?', [since]),
        engine.db.all<SqlRow>('select * from doc_folders'),
      ]);
      return { docs: trashedDocuments(docs.map(documentFromRow)), folders: folders.map(docFolderFromRow) };
    },
    [since],
  );
  if (!loaded?.docs.length) return null;
  const { docs, folders } = loaded;

  const editable = (d: DocItem) => (d.listId ? listEditable(data, d.listId) : canEditScope(data.workspaces.find((w) => w.id === d.workspaceId)?.role));
  const restore = (d: DocItem) => {
    const made = restoreDocumentsOps([d], folders);
    const extra = restoredFolderNames(d, folders);
    void run(made.ops, { text: `Przywrócono „${d.title}”${extra.length ? ` z folderem ${extra.map((n) => `„${n}”`).join(' / ')}` : ''}`, undo: made.undo });
  };
  const purge = async (d: DocItem) => {
    const shared = (data.workspaces.find((w) => w.id === d.workspaceId)?.members ?? 1) > 1;
    const q = documentPurgeQuestion([d.title], shared);
    if (!(await confirm(q.title, q.text, 'Usuń na stałe', 'Anuluj'))) return;
    setBusy(d.id);
    try {
      await purgeDocuments(supabaseClient(), [d.id], { sync: syncNow, onError: (e) => reportError('sync', e, { op: 'purge_documents' }) });
      notify(`Usunięto na stałe „${d.title}”`);
    } catch (e) {
      notify(documentPurgeErrorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={{ paddingTop: 16 }}>
      <Text style={{ color: p.fg, fontWeight: '700', fontSize: 15, paddingHorizontal: 12, paddingBottom: 4 }}>Dokumenty</Text>
      {docs.map((d) => (
        <View key={d.id} style={[styles.row, { borderColor: p.border }]}>
          <Text style={{ fontSize: 18 }}>{DOC_ICON[d.kind]}</Text>
          <View style={{ flex: 1 }}>
            <Text style={{ color: p.fg, fontSize: 15 }}>{d.title}</Text>
            <Text style={{ color: p.muted, fontSize: 12 }}>
              {data.workspaces.find((w) => w.id === d.workspaceId)?.name ?? ''} · usunięty {new Date(d.deletedAt!).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' })}
            </Text>
          </View>
          <View style={{ gap: 6 }}>
            <Button kind="secondary" title="Przywróć" disabled={!editable(d)} onPress={() => restore(d)} />
            <Button kind="danger" title={busy === d.id ? 'Usuwanie…' : 'Usuń na stałe'} disabled={busy === d.id || !editable(d)} onPress={() => void purge(d)} />
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
});
