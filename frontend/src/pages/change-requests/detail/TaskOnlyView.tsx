import SplitPane from '@/components/SplitPane';
import { CAB_STAGE, type ChangeRequest } from '../changeRequestMeta';
import StagePipeline from './StagePipeline';
import CrTasksPanel from './CrTasksPanel';
import StagePanel from './StagePanel';
import { Field } from './section';

/**
 * What someone sees on a CR they don't handle (client request): a task
 * assignee, or the CAB approver. Only an Admin and the functional agent handle
 * a CR, so this is read-only — where the change is, what it is, and the tasks,
 * where the assignee moves their own task's status. The CAB approver also gets
 * the CAB panel while the change sits there. No chat, no other stage, no
 * Save or Move.
 */
export default function TaskOnlyView({ cr, userId }: { cr: ChangeRequest; userId?: string }) {
  const cabDecider = !!userId && cr.changeApproverUserId === userId && cr.stage === CAB_STAGE;
  const row = (label: string, value?: string | null) => (
    <Field label={label}><p className="text-sm whitespace-pre-wrap">{value?.trim() || '—'}</p></Field>
  );
  return (
    <div className="space-y-4">
      {/* Shows where the change is; picking a stage changes nothing here. */}
      <StagePipeline cr={cr} selected={cr.stage ?? 'Submission'} onSelect={() => {}} />
      <SplitPane
        storageKey="cr-stage-pane-width"
        defaultRightShare={0.64}
        left={
          <div className="overflow-hidden rounded-xl border">
            <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">Details</div>
            <div className="space-y-4 p-4">
              {row('Title', cr.title)}
              {row('Description', cr.description)}
              {row('Reason for the change', cr.reasonForCr)}
              <div className="grid grid-cols-2 gap-3">
                {row('Change Group', cr.changeGroup)}
                {row('Change Type', cr.changeType)}
              </div>
              {row('Functional agent', cr.functionalAgentName)}
            </div>
          </div>
        }
        right={
          <div className="space-y-4">
            {cabDecider && <StagePanel cr={cr} stage={CAB_STAGE} viewOnly />}
            <div className="overflow-hidden rounded-xl border">
              <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">Tasks</div>
              <div className="min-w-0 p-4"><CrTasksPanel cr={cr} /></div>
            </div>
          </div>
        }
      />
    </div>
  );
}
