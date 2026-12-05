import SplitPane from '@/components/SplitPane';
import { stagesFor, stageIndexIn, type ChangeRequest } from '../changeRequestMeta';
import ContentPanel from './ContentPanel';
import StagePanel from './StagePanel';
import CrTasksPanel from './CrTasksPanel';

/**
 * The change's working screen: its content on the left (editable at every
 * stage), the selected stage's own fields on the right. The pipeline above
 * picks the stage; the divider between the two columns can be dragged. At
 * Implementation the tasks grid heads the left column (client request) — it
 * needs the width.
 */
export default function GeneralTab({ cr, stage }: { cr: ChangeRequest; stage: string }) {
  const stages = stagesFor(cr.billing);
  // A stage not reached yet is read-only, as on the right.
  const future = stageIndexIn(stages, stage) > stageIndexIn(stages, cr.stage);
  return (
    <SplitPane
      storageKey="cr-stage-pane-width"
      left={
        stage === 'Implementation' ? (
          <div className="space-y-4">
            <div className="min-w-0 overflow-hidden rounded-xl border">
              <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">Tasks</div>
              <div className="min-w-0 p-4"><CrTasksPanel cr={cr} readOnly={future} /></div>
            </div>
            <ContentPanel cr={cr} />
          </div>
        ) : <ContentPanel cr={cr} />
      }
      right={<StagePanel key={stage} cr={cr} stage={stage} />}
    />
  );
}
