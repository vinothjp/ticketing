import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '../../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import PicklistSelect from '@/components/PicklistSelect';
import { useDateFormat } from '@/lib/dateFormat';
import type { ChangeRequest } from '../changeRequestMeta';
import { DetailsPanel, Field } from './section';

// The change's own details — what it is, who it's for, who owns it. They belong
// to the record rather than to any one stage, so they stay on screen (and stay
// editable) whichever stage is open on the right.
const seed = (cr: ChangeRequest) => ({
  changeSource: cr.changeSource === 'INTERNAL' ? 'INTERNAL' : 'CUSTOMER',
  title: cr.title ?? '',
  description: cr.description ?? '',
  customerCompanyId: cr.customerCompanyId ?? '',
  customer: cr.customer ?? '',
  crCategory: cr.crCategory ?? '',
  subCategory: cr.subCategory ?? '',
  priority: cr.priority ?? '',
  changeCoordinator: cr.changeCoordinator ?? '',
  changeOwner: cr.changeOwner ?? '',
});

export default function ContentPanel({ cr }: { cr: ChangeRequest }) {
  const qc = useQueryClient();
  const { fmtDate } = useDateFormat();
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
      ...(internal ? {} : { customerCompanyId: form.customerCompanyId || null, customer: form.customer }),
      crCategory: form.crCategory,
      subCategory: form.subCategory,
      priority: form.priority,
      changeCoordinator: form.changeCoordinator,
      changeOwner: form.changeOwner,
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
      {/* Product · Priority · Required by date, then Title and Description
          (client request; no Comments here). */}
      <fieldset disabled={cr.stage === 'Close'} className="grid grid-cols-1 gap-3 disabled:opacity-70 md:grid-cols-3">
        {/* Product is picked on the New CR form and fixed after it; a CR records
            no module — Priority sits beside the Product (client request). */}
        {cr.productId && <Field label="Product"><p className="flex h-9 items-center text-sm">{cr.productName || '—'}</p></Field>}
        <Field label="Priority"><PicklistSelect listKey="priority" value={form.priority} onChange={(v) => set({ priority: v })} placeholder="Select a priority" /></Field>
        {/* The customer's own date, from their New CR form — shown only. */}
        {!internal && <Field label="Required by date"><p className="flex h-9 items-center text-sm">{cr.requiredByDate ? fmtDate(cr.requiredByDate) : '—'}</p></Field>}
        <Field label="Title" className="md:col-span-3"><Input value={form.title} onChange={(e) => set({ title: e.target.value })} /></Field>
        <Field label="Description" className="md:col-span-3"><Textarea rows={4} value={form.description} onChange={(e) => set({ description: e.target.value })} /></Field>
      </fieldset>
    </DetailsPanel>
  );
}
