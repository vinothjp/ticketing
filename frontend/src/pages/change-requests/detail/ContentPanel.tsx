import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { OptionSelect } from '../OptionSelect';
import type { ChangeRequest } from '../changeRequestMeta';
import { DetailsPanel, Field } from './section';

// The change's own details — what it is, who it's for, who owns it. They belong
// to the record rather than to any one stage, so they stay on screen (and stay
// editable) whichever stage is open on the right.
const seed = (cr: ChangeRequest) => ({
  changeSource: cr.changeSource === 'INTERNAL' ? 'INTERNAL' : 'CUSTOMER',
  title: cr.title ?? '',
  description: cr.description ?? '',
  reasonForCr: cr.reasonForCr ?? '',
  customerCompanyId: cr.customerCompanyId ?? '',
  customer: cr.customer ?? '',
  changeGroup: cr.changeGroup ?? '',
  changeType: cr.changeType ?? '',
  crCategory: cr.crCategory ?? '',
  subCategory: cr.subCategory ?? '',
  priority: cr.priority ?? '',
  changeCoordinator: cr.changeCoordinator ?? '',
  changeOwner: cr.changeOwner ?? '',
  comments: cr.comments ?? '',
});

export default function ContentPanel({ cr }: { cr: ChangeRequest }) {
  const qc = useQueryClient();
  const [form, setForm] = useState(() => seed(cr));
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));

  // Key the re-hydrate on the saved content, not the query's object identity —
  // a refetch on window focus hands back a new object and would wipe typing.
  const savedKey = JSON.stringify(seed(cr));
  useEffect(() => { setForm(seed(cr)); }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const internal = form.changeSource === 'INTERNAL';

  const save = useMutation({
    mutationFn: () => api.patch(`/api/change-requests/${cr.id}`, {
      changeSource: form.changeSource,
      title: form.title,
      description: form.description,
      reasonForCr: form.reasonForCr,
      ...(internal ? {} : { customerCompanyId: form.customerCompanyId || null, customer: form.customer }),
      changeGroup: form.changeGroup,
      changeType: form.changeType,
      crCategory: form.crCategory,
      subCategory: form.subCategory,
      priority: form.priority,
      changeCoordinator: form.changeCoordinator,
      changeOwner: form.changeOwner,
      comments: form.comments,
    }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['change-requests'] }); toast.success('Details saved'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save'),
  });

  return (
    <DetailsPanel
      // A closed CR is a record — its details are no longer edited (client request).
      action={cr.stage === 'Close' ? undefined :
        <Button size="sm" variant="outline" disabled={save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save'}
        </Button>
      }
    >
      {/* Full width now, so the long text sits side by side. The customer it is
          for is in the page header, beside the CR title. */}
      <fieldset disabled={cr.stage === 'Close'} className="grid grid-cols-1 gap-3 disabled:opacity-70 md:grid-cols-2 xl:grid-cols-4">
        {/* Picked on the New CR form and fixed after it: it decides the CR
            limit and the functional-agent list (older CRs have none). */}
        {cr.productId && (
          <>
            <Field label="Product"><p className="flex h-9 items-center text-sm">{cr.productName || '—'}</p></Field>
            <Field label="Module"><p className="flex h-9 items-center text-sm">{cr.moduleName || '—'}</p></Field>
          </>
        )}
        <Field label="Title" className={cr.productId ? 'md:col-span-2 xl:col-start-1' : 'md:col-span-2'}><Input value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Field label="Change Group"><OptionSelect listKey="change_group" value={form.changeGroup} onChange={(v) => set({ changeGroup: v })} /></Field>
        <Field label="Change Type"><OptionSelect listKey="change_type" value={form.changeType} onChange={(v) => set({ changeType: v })} placeholder="Select a change type" /></Field>
        <Field label="Description" className="md:col-span-2"><Textarea rows={3} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
        <Field label="Reason for the change" className="md:col-span-2"><Textarea rows={3} value={form.reasonForCr} onChange={(e) => set({ reasonForCr: e.target.value })} /></Field>
        <Field label="Comments" className="md:col-span-2 xl:col-span-4"><Textarea rows={2} value={form.comments} onChange={(e) => set({ comments: e.target.value })} /></Field>
      </fieldset>
    </DetailsPanel>
  );
}
