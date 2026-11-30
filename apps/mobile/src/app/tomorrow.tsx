/**
 * „Jutro” (v1.x): układ jak „Dziś” na jutrzejszy dzień — zadania z terminem na jutro, trwające jutro
 * i nawyki z okresem na jutro; bez zaległych i ukończonych (reguły z `selectTomorrow`, core). Nawyki tylko
 * do podglądu (odhacza się je w dniu). Na górze „Plan dnia” otwarty na jutro. Chipy filtra jak na „Dziś”.
 */
import { addDays, applyFilter, capitalized, dayLabel, isEmptyFilter, plural, selectTomorrow, sortSection, VIEW_SECTION, type ViewTask } from '@taskplanner/core';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { View } from 'react-native';

import { DayPlanCard } from '@/components/day-plan';
import { FilterBar, filterEmptyText } from '@/components/filter-bar';
import { ScreenHeader } from '@/components/sync-banner';
import { TaskSections, type TaskSection } from '@/components/task-list';
import { P } from '@/components/ui';
import { smartSort, useSmartView } from '@/components/view-options';
import { useAdhocFilter } from '@/lib/adhoc-filters';
import { targetInbox, useView } from '@/lib/app-data';
import { usePerfReady } from '@/lib/perf';

const TASKS = ['zadanie', 'zadania', 'zadań'] as const;

export default function TomorrowScreen() {
  const router = useRouter();
  const { data, today, ctx, workspaceId } = useView();
  const tomorrow = addDays(today, 1);
  const [filter, setFilter] = useAdhocFilter(data.userId, 'tomorrow');
  const { by, dir } = smartSort(data, 'tomorrow');
  const view = useMemo(() => {
    const day = selectTomorrow(isEmptyFilter(filter) ? data.tasks : applyFilter(data.tasks, filter, today), ctx);
    const sort = (items: ViewTask[]) => sortSection(items, by, dir, (t) => t);
    return { tomorrow: sort(day.tomorrow), ongoing: sort(day.ongoing), habits: day.habits };
  }, [data.tasks, filter, today, ctx, by, dir]);
  const exportRows = () => [...view.tomorrow.map((task) => ({ task, section: 'Jutro' })), ...view.ongoing.map((task) => ({ task, section: VIEW_SECTION.ongoing }))];
  const { row, options, columnsHeader } = useSmartView('tomorrow', data, today, workspaceId, { title: 'Jutro', rows: exportRows });
  usePerfReady('/tomorrow', data.loaded);
  const sections: TaskSection[] = [
    { key: 'plan', data: [], chrome: true, footer: data.loaded ? <><DayPlanCard data={data} today={today} workspaceId={workspaceId} initial={tomorrow} />{columnsHeader}</> : undefined },
    { key: 'tomorrow', title: 'Jutro', count: view.tomorrow.length, data: view.tomorrow.map((t) => row(t, { showDate: false, withList: true })) },
    { key: 'ongoing', title: VIEW_SECTION.ongoing, count: view.ongoing.length, data: view.ongoing.map((t) => row(t, { withList: true })) },
    {
      key: 'habits',
      title: view.habits.length ? VIEW_SECTION.habits : undefined,
      count: view.habits.length,
      data: [],
      footer: view.habits.length ? (
        <View>
          {view.habits.map((h) => (
            <P key={h.id} onPress={() => router.push({ pathname: '/habit/[id]', params: { id: h.id } })}>
              {h.title}
            </P>
          ))}
        </View>
      ) : undefined,
    },
  ];
  return (
    <TaskSections
      sections={sections}
      header={
        <ScreenHeader subtitle={`${capitalized(dayLabel(tomorrow))} · ${plural(view.tomorrow.length, TASKS)}`}>
          {options}
          <FilterBar query={filter} onChange={setFilter} save />
        </ScreenHeader>
      }
      empty={data.loaded ? filterEmptyText(filter, 'Na jutro nic nie ma.') : 'Wczytywanie…'}
      quickAdd={{ listId: targetInbox(data, workspaceId)?.id, dueDate: tomorrow }}
    />
  );
}
