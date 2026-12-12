import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';

/**
 * "TRs to production need customer approval" (client request — TR Review), on a
 * client's SAP S/4HANA product. Yes: a TR that passed QA waits for the client's
 * Customer admin before the Basis team imports it to PRD. Saves on pick. The
 * RadioGroup is the hand-rolled one and fires on every click, so a re-pick is ignored.
 */
export default function TrApprovalChoice({ value, onChange, disabled, className }: {
  value: boolean; onChange: (v: boolean) => void; disabled?: boolean; className?: string;
}) {
  return (
    <div className={cn('flex items-start gap-x-5', className)}>
      <span className="shrink-0 whitespace-nowrap text-sm font-medium text-foreground"
        title="Yes: a Transport Request that passed QA waits for the client's Customer admin to approve it before it is imported to production">
        TRs to production need customer approval
      </span>
      <RadioGroup value={value ? 'yes' : 'no'} disabled={disabled}
        onValueChange={(v) => { if (v && (v === 'yes') !== value) onChange(v === 'yes'); }}
        className="flex min-w-0 flex-wrap gap-x-8 gap-y-1.5">
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="yes" /> Yes</label>
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="no" /> No</label>
      </RadioGroup>
    </div>
  );
}
