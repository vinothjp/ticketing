import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/ui/date-field';
import { EntitySelect } from '../OptionSelect';
import { dateVal, type ChangeRequest } from '../changeRequestMeta';
import { Field, Section, useCrSaver, ROLE_HINTS } from './section';
import CrAttachments from './CrAttachments';

const fromCr = (cr: ChangeRequest) => ({
  blueprintName: cr.blueprintName ?? '',
  blueprintVersionNumber: cr.blueprintVersionNumber ?? '',
  blueprintPreparedBy: cr.blueprintPreparedBy ?? '',
  blueprintReviewedBy: cr.blueprintReviewedBy ?? '',
  blueprintApprovedBy: cr.blueprintApprovedBy ?? '',
  blueprintApprovalDate: dateVal(cr.blueprintApprovalDate),
  blueprintRemarks: cr.blueprintRemarks ?? '',
});

/** `readOnly`: someone who may read the CR but not handle it (client request). */
export default function BluePrintTab({ cr, readOnly = false }: { cr: ChangeRequest; readOnly?: boolean }) {
  const [form, setForm] = useState(() => fromCr(cr));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  useEffect(() => { setForm(fromCr(cr)); }, [cr.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const saver = useCrSaver(cr.id);
  const save = () => saver.mutate({
    blueprintName: form.blueprintName,
    blueprintVersionNumber: form.blueprintVersionNumber,
    blueprintPreparedBy: form.blueprintPreparedBy,
    blueprintReviewedBy: form.blueprintReviewedBy,
    blueprintApprovedBy: form.blueprintApprovedBy,
    blueprintApprovalDate: form.blueprintApprovalDate || null,
    blueprintRemarks: form.blueprintRemarks,
  });

  return (
    <div className="space-y-4">
      <Section title="Blue Print" action={!readOnly && (
        <Button size="sm" disabled={saver.isPending} onClick={save}>
          {saver.isPending ? 'Saving...' : 'Save changes'}
        </Button>
      )}>
        <fieldset disabled={readOnly} className="contents">
        <Field label="Blue Print Name"><Input value={form.blueprintName} onChange={(e) => set({ blueprintName: e.target.value })} placeholder="e.g. BBP Version1, Signed Blueprint" /></Field>
        <Field label="Version Number"><Input value={form.blueprintVersionNumber} onChange={(e) => set({ blueprintVersionNumber: e.target.value })} /></Field>
        <Field label="Prepared By" hint={ROLE_HINTS.blueprintPreparedBy}><EntitySelect source="person" value={form.blueprintPreparedBy} onChange={(v) => set({ blueprintPreparedBy: v })} /></Field>
        <Field label="Reviewed By" hint={ROLE_HINTS.blueprintReviewedBy}><EntitySelect source="person" value={form.blueprintReviewedBy} onChange={(v) => set({ blueprintReviewedBy: v })} /></Field>
        <Field label="Approved By" hint={ROLE_HINTS.blueprintApprovedBy}><EntitySelect source="person" value={form.blueprintApprovedBy} onChange={(v) => set({ blueprintApprovedBy: v })} /></Field>
        <Field label="Approval Date"><DateField value={form.blueprintApprovalDate} onChange={(v) => set({ blueprintApprovalDate: v })} /></Field>
        <Field label="Remarks" className="sm:col-span-2"><Textarea rows={3} value={form.blueprintRemarks} onChange={(e) => set({ blueprintRemarks: e.target.value })} /></Field>
        {/* The document is part of the blueprint, not a box of its own. It
            uploads / links on its own action — Save changes doesn't carry it. */}
        <Field label="Doc Attachment" className="sm:col-span-2">
          {!readOnly && <p className="text-xs text-muted-foreground">Attach the blueprint document (upload a file or paste a link).</p>}
          <CrAttachments crId={cr.id} entityType="blueprint" canEdit={!readOnly} />
        </Field>
        </fieldset>
      </Section>
    </div>
  );
}
