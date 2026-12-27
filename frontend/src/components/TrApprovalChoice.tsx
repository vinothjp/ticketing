import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/utils';

/**
 * "TRs need customer approval" (client request — TR Review), on a client's SAP
 * S/4HANA product: two switches, one per approval (client request) — before QA
 * (once released, before the Basis team imports it to QA) and before production
 * (once it passed QA, before PRD). Each saves on pick. The RadioGroup is the
 * hand-rolled one and fires on every click, so a re-pick is ignored.
 */
export default function TrApprovalChoice({ qa, prd, onChange, disabled, className }: {
  qa: boolean; prd: boolean; onChange: (stage: 'QA' | 'PRD', v: boolean) => void; disabled?: boolean; className?: string;
}) {
  const row = (stage: 'QA' | 'PRD', value: boolean, label: string, hint: string) => (
    <div className="flex items-start gap-x-5">
      <span className="w-72 shrink-0 whitespace-nowrap text-sm font-medium text-foreground" title={hint}>{label}</span>
      <RadioGroup value={value ? 'yes' : 'no'} disabled={disabled}
        onValueChange={(v) => { if (v && (v === 'yes') !== value) onChange(stage, v === 'yes'); }}
        className="flex min-w-0 flex-wrap gap-x-8 gap-y-1.5">
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="yes" /> Yes</label>
        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="no" /> No</label>
      </RadioGroup>
    </div>
  );
  return (
    <div className={cn('space-y-2', className)}>
      {row('QA', qa, 'TRs need customer approval before QA',
        "Yes: the client's Customer admin approves each released Transport Request before it is imported to QA")}
      {row('PRD', prd, 'TRs need customer approval before production',
        "Yes: the client's Customer admin approves each Transport Request that passed QA before it is imported to production")}
    </div>
  );
}
