import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsTabActive } from '@/components/workTabsContext';
import api from '@/lib/api';
import { dailyLoad, workItems, type TeamData } from './teamPlan';
import { CapacityView, HierarchyView, ResourcePlanView, TeamGanttView, TimelineView } from './TeamViews';
import { ClientTicketsView } from './ClientTicketsView';
import ScreenHelp from '@/components/ScreenHelp';

/**
 * A manager's line: everyone reporting to them, their open work, and how loaded
 * they are — and, for a client's account manager or project manager, that
 * client's tickets (Client tickets tab), whether or not anyone reports to them.
 */
export default function TeamPage() {
  const [params, setParams] = useSearchParams();
  const tabActive = useIsTabActive();
  const { data: access } = useQuery<{ hasTeam: boolean; hasClients?: boolean }>({
    queryKey: ['team-access-page'],
    queryFn: async () => (await api.get('/api/team/access')).data,
  });
  const { data, isLoading } = useQuery<TeamData>({
    queryKey: ['team-overview'],
    queryFn: async () => (await api.get('/api/team')).data,
    // This screen stays mounted in its tab, so it refreshes when shown again.
    enabled: tabActive,
    refetchOnMount: 'always',
  });
  const items = useMemo(() => (data ? workItems(data) : []), [data]);
  const load = useMemo(() => dailyLoad(items), [items]);

  if (isLoading || !data || !access) return <p className="text-muted-foreground">Loading...</p>;
  const hasTeam = data.members.length > 0;
  const hasClients = !!access.hasClients;
  const view = params.get('view') ?? (hasTeam ? 'tickets' : 'clients');

  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">My Team</h1>
        <ScreenHelp />
      </div>
      <p className="mb-4 text-sm text-muted-foreground">
        {hasTeam
          ? `${data.members.length - 1} people report to you, directly or indirectly. Open tickets and ticket tasks only.`
          : hasClients
          ? 'The tickets of the clients you are account manager or project manager of.'
          : 'Nobody reports to you. A person joins your team when you are picked as their manager in the Employee Master.'}
      </p>
      {(hasTeam || hasClients) && (
        <Tabs value={view} onValueChange={(v) => setParams({ view: v }, { replace: true })}>
          <TabsList>
            {hasTeam && (
              <>
                <TabsTrigger value="tickets">Tickets</TabsTrigger>
                <TabsTrigger value="plan">Resource plan</TabsTrigger>
                <TabsTrigger value="capacity">Capacity load</TabsTrigger>
                <TabsTrigger value="timeline">Timeline</TabsTrigger>
                <TabsTrigger value="gantt">Gantt chart</TabsTrigger>
              </>
            )}
            {hasClients && <TabsTrigger value="clients">Client tickets</TabsTrigger>}
          </TabsList>
          <TabsContent value="clients" className="mt-4">{hasClients && <ClientTicketsView />}</TabsContent>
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
