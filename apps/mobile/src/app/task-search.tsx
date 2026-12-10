/**
 * Szybkie szukanie zadań (jak `#/search` na webie; lupa ⌕ w nagłówku): jedno pole szuka w nazwie,
 * opisie, osobach, tagach, liście i datach („15.12”, „jutro”), wyniki z wyróżnioną frazą i wierszem
 * „gdzie pasuje”. Domyślnie tylko aktywne zadania (chip „Status: aktywne”), dalsze warunki w „+ Filtr”.
 * Reguły w `core` (`task-search.ts`); działa offline na lokalnej bazie. Fraza i filtr zostają do
 * zamknięcia aplikacji. Listy, tagi, dokumenty i polecenia — ogólna wyszukiwarka (`/search`).
 */
import {
  assigneeOf,
  dayChip,
  DEFAULT_SEARCH_FILTER,
  isActiveStatuses,
  isEmptyFilter,
  plural,
  searchTasks,
  type FilterQuery,
  type TaskSearchHit,
  type TaskSearchSource,
  type TextRange,
} from '@taskplanner/core';
import { router, Stack } from 'expo-router';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { FilterBar } from '@/components/filter-bar';
import { Highlighted, TaskRow } from '@/components/task-row';
import { usePalette } from '@/components/ui';
import { listLabel, useView } from '@/lib/app-data';
import { useLocalQuery } from '@/lib/local-query';

/** Ostatnie szukanie (pamięć procesu, bez zapisu). */
let last: { text: string; filter: FilterQuery } = { text: '', filter: DEFAULT_SEARCH_FILTER };

const PAGE = 50;

/** Warunki poza statusem — wtedy puste pole też pokazuje wyniki. */
const hasConditions = (filter: FilterQuery) => !isEmptyFilter({ ...filter, statuses: undefined });
const isDefault = (filter: FilterQuery) => isActiveStatuses(filter.statuses) && !hasConditions(filter);

export default function TaskSearchScreen() {
  const p = usePalette();
  const { data, today, workspaceId } = useView();
  const [text, setText] = useState(last.text);
  const [filter, setFilter] = useState<FilterQuery>(last.filter);
  const [everywhere, setEverywhere] = useState(false);
  const [shown, setShown] = useState(PAGE);

  useEffect(() => {
    last = { text, filter };
  }, [text, filter]);

  // Opisy tylko na tym ekranie (dane widoków ich nie trzymają).
  const descriptions = useLocalQuery(['tasks'], async (engine) => {
    const rows = await engine.db.all<{ id: string; d: string }>("select id, description_md as d from tasks where deleted_at is null and description_md is not null and description_md <> ''");
    return new Map(rows.map((r) => [r.id, r.d]));
  });

  const sources = useMemo((): TaskSearchSource[] => {
    const listName = new Map(data.lists.map((l) => [l.id, listLabel(data, l.id)]));
    const tagName = new Map(data.tags.map((t) => [t.id, t.name]));
    return data.tasks.map((task) => {
      const assignee = assigneeOf(task.assigneeId, data.collaborators);
      const participants = (data.participants.get(task.id) ?? []).filter((id) => id !== task.assigneeId).flatMap((id) => assigneeOf(id, data.collaborators) ?? []);
      return {
        task,
        description: descriptions?.get(task.id),
        listName: listName.get(task.listId),
        tagNames: task.tagIds.flatMap((id) => tagName.get(id) ?? []),
        people: [...(assignee ? [{ name: assignee.name, role: 'assignee' as const }] : []), ...participants.map((c) => ({ name: c.name, role: 'participant' as const }))],
      };
    });
  }, [data, descriptions]);

  // Szukanie przy każdym znaku — odroczone, żeby pisanie nie czekało na wyniki.
  const query = useDeferredValue(text);
  const searching = query.trim() !== '' || hasConditions(filter);
  const scopeId = everywhere ? null : workspaceId;
  const hits = useMemo(() => (searching ? searchTasks(sources, query, { today, workspaceId: scopeId }, { filter }) : []), [searching, sources, query, today, scopeId, filter]);
  const workspaceName = workspaceId ? data.workspaces.find((w) => w.id === workspaceId)?.name : null;

  const header = (
    <View>
      <View style={styles.filters}>
        <FilterBar
          query={filter}
          onChange={(next) => {
            setFilter(next);
            setShown(PAGE);
          }}
        />
      </View>
      <View style={styles.links}>
        {!isDefault(filter) ? <Link text="Domyślne (aktywne)" onPress={() => setFilter(DEFAULT_SEARCH_FILTER)} /> : null}
        {workspaceName ? <Link text={everywhere ? `Tylko „${workspaceName}”` : 'We wszystkich przestrzeniach'} onPress={() => setEverywhere(!everywhere)} /> : null}
        <Link text="Listy, tagi, dokumenty, polecenia ›" onPress={() => router.replace('/search')} />
      </View>
      {searching ? (
        <Text style={[styles.count, { color: p.muted }]} accessibilityLiveRegion="polite">
          {hits.length ? `Znaleziono ${plural(hits.length, ['zadanie', 'zadania', 'zadań'])}${workspaceName && !everywhere ? ` w „${workspaceName}”` : ''}` : ''}
        </Text>
      ) : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <Stack.Screen options={{ title: 'Szukaj zadań' }} />
      <TextInput
        value={text}
        onChangeText={(value) => {
          setText(value);
          setShown(PAGE);
        }}
        autoFocus
        selectTextOnFocus
        placeholder="Nazwa, opis, osoba, tag, data (15.12, jutro)…"
        placeholderTextColor={p.muted}
        returnKeyType="search"
        autoCorrect={false}
        clearButtonMode="while-editing"
        accessibilityLabel="Szukaj zadań"
        style={[styles.input, { color: p.fg, borderColor: p.border, backgroundColor: p.card }]}
      />
      <FlatList
        data={hits.slice(0, shown)}
        keyExtractor={(h) => h.task.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={header}
        ListEmptyComponent={
          <Text style={[styles.empty, { color: p.muted }]}>
            {searching
              ? 'Nic nie znaleziono — zmień frazę albo warunki (np. usuń „Status: aktywne”, żeby szukać też w zakończonych).'
              : 'Szuka w nazwie, opisie, osobach, tagach, liście i datach. Domyślnie tylko aktywne zadania — zmień w „+ Filtr”.'}
          </Text>
        }
        ListFooterComponent={hits.length > shown ? <Link text={`Pokaż więcej (${hits.length - shown})`} onPress={() => setShown(shown + PAGE)} center /> : undefined}
        renderItem={({ item: hit }) => <TaskRow task={hit.task} today={today} listName={hit.list.length ? undefined : listLabel(data, hit.task.listId)} highlights={hit.title} details={<HitDetails hit={hit} />} />}
      />
    </View>
  );
}

/** „Gdzie pasuje”: lista, data, osoby, tagi z wyróżnieniem i fragment opisu. */
function HitDetails({ hit }: { hit: TaskSearchHit }) {
  const p = usePalette();
  const { data } = useView();
  const parts: { key: string; label?: string; text: string; ranges: readonly TextRange[] }[] = [];
  if (hit.list.length) parts.push({ key: 'list', text: listLabel(data, hit.task.listId), ranges: hit.list });
  if (hit.dates.includes('start') && hit.task.startDate) parts.push({ key: 'start', label: 'od ', text: dayChip(hit.task.startDate), ranges: [[0, dayChip(hit.task.startDate).length]] });
  if ((hit.dates.includes('due') || hit.dates.includes('span')) && hit.task.dueDate) parts.push({ key: 'due', label: 'termin ', text: dayChip(hit.task.dueDate), ranges: [[0, dayChip(hit.task.dueDate).length]] });
  for (const person of hit.people) parts.push({ key: `p:${person.role}:${person.name}`, label: person.role === 'assignee' ? 'odpowiedzialny: ' : 'uczestnik: ', text: person.name, ranges: person.ranges });
  for (const tag of hit.tags) parts.push({ key: `t:${tag.name}`, label: '@', text: tag.name, ranges: tag.ranges });
  if (!parts.length && !hit.snippet) return null;
  return (
    <>
      {parts.length ? (
        <Text style={[styles.detail, { color: p.muted }]} numberOfLines={2}>
          {parts.map((part, i) => (
            <Text key={part.key}>
              {i ? ' · ' : ''}
              {part.label}
              <Highlighted text={part.text} ranges={part.ranges} />
            </Text>
          ))}
        </Text>
      ) : null}
      {hit.snippet ? (
        <Text style={[styles.detail, { color: p.fg, opacity: 0.8 }]} numberOfLines={3}>
          <Highlighted text={hit.snippet.text} ranges={hit.snippet.ranges} />
        </Text>
      ) : null}
    </>
  );
}

function Link({ text, onPress, center = false }: { text: string; onPress: () => void; center?: boolean }) {
  const p = usePalette();
  return (
    <Pressable accessibilityRole="button" hitSlop={6} onPress={onPress} style={center ? styles.more : undefined}>
      <Text style={{ color: p.accent, fontSize: 13 }}>{text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  input: { margin: 12, marginBottom: 8, borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 17 },
  filters: { paddingHorizontal: 12 },
  links: { flexDirection: 'row', flexWrap: 'wrap', gap: 14, paddingHorizontal: 14, paddingBottom: 6 },
  count: { fontSize: 12, paddingHorizontal: 14, paddingBottom: 4 },
  empty: { textAlign: 'center', padding: 32, fontSize: 14 },
  detail: { fontSize: 12, marginTop: 2 },
  more: { alignItems: 'center', padding: 16 },
});
