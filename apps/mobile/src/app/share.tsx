/**
 * Udostępnianie z innej aplikacji (Chrome: ⋮ → Udostępnij → Task Planner): pole szybkiego dodawania
 * z tekstem z `core` `sharedText` (Chrome wkłada adres do `text`, czasem tytuł strony do tematu).
 * Link trafia do zadania jako załącznik i `source` (`withLinkOps`, jak Web Share Target na webie);
 * zadanie z samym adresem w tytule dostaje tytuł strony z `link-preview` — offline po synchronizacji.
 * Po dodaniu udostępnionego: „Gotowe” wraca do aplikacji, z której przyszło (bez ponownej klawiatury).
 * Udostępnione pliki (PDF, `.eml`, zdjęcia) idą do dokumentów projektu (`ShareFiles`, M23 D4).
 * Link Dysku Google (aplikacja Dysku → Udostępnij) od razu proponuje dokument projektu (G0), inny link —
 * na żądanie („📄 Do dokumentów projektu”); w obie strony można się przełączyć przed dodaniem.
 */
import { driveLink, sharedText } from '@taskplanner/core';
import { router } from 'expo-router';
import { useShareIntentContext } from 'expo-share-intent';
import { useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, Text, View } from 'react-native';

import { QuickAddField } from '@/components/quick-add-field';
import { ShareFiles } from '@/components/share-files';
import type { PickedFile } from '@/components/documents';
import { Button, usePalette } from '@/components/ui';

export default function ShareScreen() {
  const p = usePalette();
  const { hasShareIntent, shareIntent, resetShareIntent } = useShareIntentContext();
  // Komunikat poza polem: reset udostępnienia zmienia `key` i montuje pole od nowa.
  const [saved, setSaved] = useState<string | null>(null);
  // Po dodaniu udostępnionego linku pole się nie montuje od nowa z klawiaturą — użytkownik zwykle chce wrócić do przeglądarki.
  const [done, setDone] = useState(false);
  const shared = hasShareIntent ? sharedText({ title: shareIntent.meta?.title, text: shareIntent.text, url: shareIntent.webUrl }) : null;
  // Pliki zostają po `resetShareIntent` (ekran wyniku po dodaniu); nowe udostępnienie je podmienia.
  const [kept, setKept] = useState<{ from: unknown; files: PickedFile[] } | null>(null);
  const incoming = hasShareIntent ? shareIntent.files : null;
  if (incoming?.length && kept?.from !== incoming) setKept({ from: incoming, files: incoming.map((f) => ({ uri: f.path, name: f.fileName, mime: f.mimeType, size: f.size ?? undefined })) });
  const files = kept?.files ?? null;
  // Link jako dokument: zostaje po `resetShareIntent` (ekran wyniku), nowy adres ustawia go od nowa (Dysk = od razu).
  const [docLink, setDocLink] = useState<{ url: string; title: string | null } | null>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const sharedUrl = shared?.url ?? null;
  const asLink = shared && sharedUrl ? { url: sharedUrl, title: shared.text !== sharedUrl ? shared.text : null } : null;
  if (sharedUrl && seen !== sharedUrl) {
    setSeen(sharedUrl);
    setDocLink(driveLink(sharedUrl) ? asLink : null);
  }

  if (docLink && !files) {
    return (
      <ScrollView style={{ backgroundColor: p.bg }} contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        <ShareFiles key={docLink.url} link={docLink} onDone={resetShareIntent} />
        {hasShareIntent ? <Button kind="secondary" title="Zamiast tego: zadanie" onPress={() => setDocLink(null)} /> : null}
      </ScrollView>
    );
  }

  if (files) {
    return (
      <ScrollView style={{ backgroundColor: p.bg }} contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
        <ShareFiles key={files.map((f) => f.uri).join('|')} files={files} onDone={resetShareIntent} />
      </ScrollView>
    );
  }

  return (
    <ScrollView style={{ backgroundColor: p.bg }} contentContainerStyle={styles.wrap} keyboardShouldPersistTaps="handled">
      {done ? (
        <View style={{ gap: 12 }}>
          <Text style={{ color: p.ok, fontSize: 16 }}>{saved}</Text>
          <Button title="Gotowe — wróć" onPress={() => BackHandler.exitApp()} />
          <Button kind="secondary" title="Dodaj kolejne" onPress={() => setDone(false)} />
          <Button kind="secondary" title="Dziś" onPress={() => router.replace('/today')} />
        </View>
      ) : null}
      {done ? null : shared?.url ? (
        <View style={[styles.link, { borderColor: p.border, backgroundColor: p.card }]}>
          <Text style={{ color: p.fg, fontWeight: '600' }} numberOfLines={2}>
            {shared.text !== shared.url ? shared.text : 'Udostępniony link — tytuł strony uzupełni się sam'}
          </Text>
          <Text style={{ color: p.muted, fontSize: 12 }} numberOfLines={2}>
            {shared.url}
          </Text>
        </View>
      ) : (
        <Text style={{ color: p.muted }}>W Chrome: menu ⋮ → Udostępnij → Task Planner. Albo wpisz zadanie tutaj.</Text>
      )}
      {done ? null : (
        <QuickAddField
          key={shared ? `${shared.url}|${shared.text}` : 'pusty'}
          autoFocus
          initialText={shared?.text ?? ''}
          link={shared?.url}
          placeholder="np. Przeczytać artykuł jutro o 20 !2"
          submitLabel="Dodaj"
          onAdded={() => {
            setSaved(shared ? `Dodano „${shared.text}”.` : 'Dodano.');
            if (shared) setDone(true);
            resetShareIntent();
          }}
        />
      )}
      {done ? null : (
        <>
          {asLink ? <Button kind="secondary" title="📄 Do dokumentów projektu" onPress={() => setDocLink(asLink)} /> : null}
          {saved ? <Text style={{ color: p.ok }}>{saved}</Text> : null}
          <Button kind="secondary" title="Dziś" onPress={() => router.replace('/today')} />
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { padding: 16, gap: 12 },
  link: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 4 },
});
