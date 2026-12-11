import type { ChangeRequest } from '../changeRequestMeta';
import StagePanel from './StagePanel';
import LimitedStagePanel from './LimitedStagePanel';

/**
 * The change's working screen: the selected stage's own fields at full width —
 * at Implementation that is the tasks grid. The pipeline above picks the stage;
 * the change's own details open from the page header (client request).
 * `full` = the stage's whole panel (a handler, or the FSD agent on their own
 * Submission / Planning, which reads back locked); otherwise only what the
 * viewer works on there (`LimitedStagePanel`).
 */
export default function GeneralTab({ cr, stage, full = true, userId }: { cr: ChangeRequest; stage: string; full?: boolean; userId?: string }) {
  return full
    ? <StagePanel key={stage} cr={cr} stage={stage} />
    : <LimitedStagePanel key={stage} cr={cr} stage={stage} userId={userId} />;
}
