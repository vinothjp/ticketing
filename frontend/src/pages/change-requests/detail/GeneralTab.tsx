import type { ChangeRequest } from '../changeRequestMeta';
import StagePanel from './StagePanel';

/**
 * The change's working screen: the selected stage's own fields at full width —
 * at Implementation that is the tasks grid. The pipeline above picks the stage;
 * the change's own details open from the page header (client request).
 */
export default function GeneralTab({ cr, stage }: { cr: ChangeRequest; stage: string }) {
  return <StagePanel key={stage} cr={cr} stage={stage} />;
}
