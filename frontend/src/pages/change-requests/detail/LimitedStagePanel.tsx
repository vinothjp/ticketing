import { useQuery } from '@tanstack/react-query';
import api from '../../../lib/api';
import { shownStage, stageIndexIn, stagesFor, type ChangeRequest } from '../changeRequestMeta';
import CrTasksPanel from './CrTasksPanel';
import UatPanel from './UatPanel';

/**
 * One stage's section for someone on a CR who doesn't handle it (client
 * request): a task or defect assignee. Laid out like the customer's — every
 * stage keeps its section, but only the stages they work on show anything:
 * Implementation for a task assignee (their own task's status moves there),
 * UAT for a defect assignee (status and time on their own defect). Everything
 * else reads "Nothing for you at this stage". Commercial is hidden from them.
 */
export default function LimitedStagePanel({ cr, stage, userId }: { cr: ChangeRequest; stage: string; userId?: string }) {
  const STAGES = stagesFor(cr.billing, true);
  const current = stageIndexIn(STAGES, shownStage(cr.stage, true));
  const idx = stageIndexIn(STAGES, stage);
  const relation = idx < current ? 'done' : idx === current ? 'current' : 'future';
  const all = stagesFor(cr.billing);
  const pastImplementation = stageIndexIn(all, cr.stage) > all.indexOf('Implementation') || cr.stage === 'Close';

  // The same queries the grids read, so the check costs nothing extra.
  const { data: tasks = [] } = useQuery<{ assigneeUserId?: string | null }[]>({
    queryKey: ['cr-tasks', cr.id],
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/tasks`)).data,
  });
  const { data: uat } = useQuery<{ defects: { assigneeUserId?: string | null }[] }>({
    queryKey: ['cr-uat', 'provider', cr.id],
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/uat`)).data,
  });
  const hasTask = !!userId && tasks.some((t) => t.assigneeUserId === userId);
  const hasDefect = !!userId && !!uat?.defects.some((d) => d.assigneeUserId === userId);

  const body = stage === 'Implementation' && hasTask
    ? <CrTasksPanel cr={cr} readOnly={pastImplementation} />
    : stage === 'UAT' && hasDefect
      ? <UatPanel crId={cr.id} side="provider" userId={userId} />
      : <p className="text-sm text-muted-foreground">Nothing for you at this stage.</p>;

  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2">
        <span className="text-sm font-semibold text-foreground">{stage}</span>
        {relation === 'done' && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">Completed</span>}
        {relation === 'current' && <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-accent-foreground">Current stage</span>}
      </div>
      <div className="min-w-0 p-4">{body}</div>
    </div>
  );
}
