import { shownStage, stageIndexIn, stagesFor, type ChangeRequest } from '../changeRequestMeta';
import StagePipeline from './StagePipeline';
import CrTasksPanel from './CrTasksPanel';
import UatPanel from './UatPanel';
import CrHistory from './CrHistory';

/**
 * What someone sees on a CR they don't handle (client request): a task or
 * defect assignee. Only an Admin and the functional agent handle a CR, so this
 * is read-only — where the change is, the tasks (where the assignee moves their
 * own task's status), UAT and the audit history, from which the server keeps
 * every charge / amount entry (client request). Commercial is hidden from
 * them. The details open from the page header. No chat, no Save or Move.
 */
export default function TaskOnlyView({ cr, userId }: { cr: ChangeRequest; userId?: string }) {
  const card = (title: string, body: React.ReactNode) => (
    <div className="overflow-hidden rounded-xl border">
      <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">{title}</div>
      <div className="min-w-0 p-4">{body}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      {/* Shows where the change is; picking a stage changes nothing here. */}
      <StagePipeline cr={cr} selected={shownStage(cr.stage, true)} onSelect={() => {}} hideCab />
      {/* The tasks lock once the change has left Implementation (client request). */}
      {card('Tasks', <CrTasksPanel cr={cr} readOnly={stageIndexIn(stagesFor(cr.billing), cr.stage) > stagesFor(cr.billing).indexOf('Implementation') || cr.stage === 'Close'} />)}
      {/* UAT defects: an assignee moves their defect's status and logs time on it. */}
      {card('UAT', <UatPanel crId={cr.id} side="provider" userId={userId} />)}
      {card('Audit history', <CrHistory url={`/api/change-requests/${cr.id}/history`} />)}
    </div>
  );
}
