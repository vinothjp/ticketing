import type { ChangeRequest } from '../changeRequestMeta';
import ContentPanel from './ContentPanel';
import StagePanel from './StagePanel';

/**
 * The change's working screen: its details across the top (collapsible,
 * editable at every stage), then the selected stage's own fields at full width
 * — at Implementation that is the tasks grid. The pipeline above picks the stage.
 */
export default function GeneralTab({ cr, stage }: { cr: ChangeRequest; stage: string }) {
  return (
    <div className="space-y-4">
      <ContentPanel cr={cr} />
      <StagePanel key={stage} cr={cr} stage={stage} />
    </div>
  );
}
