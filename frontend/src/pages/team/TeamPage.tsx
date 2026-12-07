import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsTabActive } from '@/components/workTabsContext';
import api from '@/lib/api';
import { dailyLoad, workItems, type TeamData } from './teamPlan';
import { CapacityView, HierarchyView, ResourcePlanView, TeamGanttView, TimelineView } from './TeamViews';

/** A manager's line: everyone reporting to them, their open work, and how loaded they are. */
export default function TeamPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'tickets';
  const tabActive = useIsTabActive();
  const { data, isLoading } = useQuery<TeamData>({
    queryKey: ['team-overview'],
    queryFn: async () => (await api.get('/api/team')).data,
    // This screen stays mounted in its tab, so it refreshes when shown again.
    enabled: tabActive,
    refetchOnMount: 'always',
  });
  const items = useMemo(() => (data ? workItems(data) : []), [data]);
  const load = useMemo(() => dailyLoad(items), [items]);

  if (isLoading || !data) return <p className="text-muted-foreground">Loading...</p>;

  return (
    <div>
      <h1 className="mb-1 text-2xl font-bold text-foreground">My Team</h1>
      <p className="mb-4 text-sm text-muted-foreground">
        {data.members.length
          ? `${data.members.length - 1} people report to you, directly or indirectly. Open tickets and ticket tasks only.`
          : 'Nobody reports to you. A person joins your team when you are picked as their manager in the Employee Master.'}
      </p>
      {data.members.length > 0 && (
        <Tabs value={view} onValueChange={(v) => setParams({ view: v }, { replace: true })}>
          <TabsList>
            <TabsTrigger value="tickets">Tickets</TabsTrigger>
            <TabsTrigger value="plan">Resource plan</TabsTrigger>
            <TabsTrigger value="capacity">Capacity load</TabsTrigger>
            <TabsTrigger value="timeline">Timeline</TabsTrigger>
            <TabsTrigger value="gantt">Gantt chart</TabsTrigger>
          </TabsList>
          <TabsContent value="tickets" className="mt-4"><HierarchyView data={data} /></TabsContent>
          <TabsContent value="plan" className="mt-4"><ResourcePlanView data={data} load={load} /></TabsContent>
          <TabsContent value="capacity" className="mt-4"><CapacityView data={data} items={items} load={load} /></TabsContent>
          <TabsContent value="timeline" className="mt-4"><TimelineView data={data} items={items} /></TabsContent>
          <TabsContent value="gantt" className="mt-4">{tabActive && <TeamGanttView data={data} items={items} />}</TabsContent>
        </Tabs>
      )}
    </div>
  );
}
