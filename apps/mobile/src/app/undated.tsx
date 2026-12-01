/**
 * „Bez terminu”: otwarte zadania bez terminu do przejrzenia i zaplanowania, w sekcjach list — reguły
 * z `selectUndated` / `undatedSections` (core). „→ Dziś” przy wierszu, przesunięcie w lewo zmienia termin.
 * Chipy filtra zawężają zadania; filtr pamiętany per widok do zamknięcia aplikacji (R-06), nie jest zapisywany.
 * Chip „Listy” ukrywa wybrane listy (`settings.views.undated.hiddenLists`, wspólne z webem).
 */
import {
  applyFilter,
  bulkTaskOps,
  isEmptyFilter,
  plural,
  relativeDay,
  selectUndated,
  smartViewsPatch,
  sortSection,
  undatedListChoices,
  undatedListsLabel,
  undatedSections,
  type ViewTask,
} from '@taskplanner/core';
import { useMemo } from 'react';

import { useTaskActions } from '@/components/actions';
import { FilterBar, filterEmptyText } from '@/components/filter-bar';
import { ScreenHeader } from '@/components/sync-banner';
import { TaskSections, type TaskSection } from '@/components/task-list';
import { pickMany } from '@/components/pickers';
import { OptionChip, smartSort, useSmartView } from '@/components/view-options';
import { useAdhocFilter } from '@/lib/adhoc-filters';
import { targetInbox, useView } from '@/lib/app-data';
import { usePerfReady } from '@/lib/perf';
import { updateSettings } from '@/lib/profile';

const TASKS = ['zadanie', 'zadania', 'zadań'] as const;

export default function UndatedScreen() {
  const { data, today, ctx, workspaceId } = useView();
  usePerfReady('/undated', data.loaded);
  const [filter, setFilter] = useAdhocFilter(data.userId, 'undated');
  const { by, dir } = smartSort(data, 'undated');
  const hiddenLists = data.settings.views.undated?.hiddenLists;
  const lookup = useMemo(() => ({ lists: data.lists, workspaces: data.workspaces }), [data.lists, data.workspaces]);
  const all = useMemo(() => selectUndated(isEmptyFilter(filter) ? data.tasks : applyFilter(data.tasks, filter, today), ctx), [data.tasks, filter, today, ctx]);
  const choices = useMemo(() => undatedListChoices(all, lookup, ctx, hiddenLists), [all, lookup, ctx, hiddenLists]);
  // Wybrane sortowanie działa w obrębie sekcji listy.
  const sections = useMemo(() => {
    const hidden = new Set(hiddenLists);
    return undatedSections(sortSection(hidden.size ? all.filter((t) => !hidden.has(t.listId)) : all, by, dir, (t) => t), lookup);
  }, [all, hiddenLists, lookup, by, dir]);
  const { run, notify } = useTaskActions();
  // Zaznaczone = widoczne; ukryte listy innych przestrzeni zostają ukryte.
  const pickLists = () =>
    void pickMany<string>(
      'Listy (pokazane)',
      choices.map((c) => ({ label: `${c.title} · ${c.count}`, value: c.id, selected: !c.hidden })),
    ).then((shown) => {
      if (!shown) return;
      const on = new Set(shown);
      void updateSettings((s) => {
        const next = new Set(s.views.undated?.hiddenLists);
        for (const c of choices) {
          if (on.has(c.id)) next.delete(c.id);
          else next.add(c.id);
        }
        return { views: smartViewsPatch(s.views, 'undated', { hiddenLists: [...next] }) };
      }).catch((e: unknown) => notify(e instanceof Error ? e.message : String(e)));
    });
  const filtered = choices.some((c) => c.hidden);
  const listsChip = choices.length ? <OptionChip label={`Listy: ${undatedListsLabel(choices)}`} accent={filtered} onPress={pickLists} /> : null;
  const { row, options, columnsHeader } = useSmartView('undated', data, today, workspaceId, undefined, listsChip);
  const toToday = (task: ViewTask) => () => {
    const { ops, undo } = bulkTaskOps([task], data.tasks, { kind: 'today' }, { today, now: new Date(), timeZone: ctx.timeZone });
    void run(ops, { text: `„${task.title}” → ${relativeDay(today, today)}`, undo });
  };
  const count = sections.reduce((n, s) => n + s.tasks.length, 0);
  const list: TaskSection[] = sections.map((s) => ({ key: s.key, title: s.title, count: s.tasks.length, data: s.tasks.map((t) => row(t, { onToday: toToday(t) })) }));
  return (
    <TaskSections
      sections={list}
      header={
        <ScreenHeader subtitle={`${plural(count, TASKS)} do zaplanowania · przesuń zadanie w lewo, żeby nadać termin`}>
          {options}
          <FilterBar query={filter} onChange={setFilter} save />
          {count ? columnsHeader : null}
        </ScreenHeader>
      }
      empty={data.loaded ? filterEmptyText(filter, filtered ? 'Na wybranych listach wszystko ma termin.' : 'Wszystko ma termin.') : 'Wczytywanie…'}
      quickAdd={{ listId: targetInbox(data, workspaceId)?.id }}
    />
  );
}
