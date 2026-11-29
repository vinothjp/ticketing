import { Button } from '@/components/ui/button';
import type { useConsultantDraft } from './useConsultantDraft';

/**
 * Save / Discard for a consultant grid held as a draft (`useConsultantDraft`),
 * sat at the right of the grid's heading. Save is greyed out until something
 * has changed; Discard appears only then.
 */
export default function ConsultantSaveBar({ draft }: { draft: ReturnType<typeof useConsultantDraft> }) {
  return (
    <div className="flex items-center gap-2">
      {draft.dirty && <span className="text-xs text-muted-foreground">Unsaved changes</span>}
      {draft.dirty && (
        <Button size="sm" variant="outline" onClick={draft.discard} disabled={draft.saving}>Discard</Button>
      )}
      <Button size="sm" onClick={draft.save} disabled={!draft.dirty || draft.saving}>
        {draft.saving ? 'Saving…' : 'Save consultants'}
      </Button>
    </div>
  );
}
