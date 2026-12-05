import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Paperclip } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { OptionSelect } from './OptionSelect';
import { CrProductFields } from './CrProductFields';
import type { CrProductOption } from './changeRequestMeta';

const emptyDraft = {
  productId: '', moduleId: '', title: '', description: '', changeType: '', changeGroup: 'Software', crType: '',
  objective: '', reasonForCr: '', benefitToCustomer: '',
};

const Req = () => <span className="text-destructive">*</span>;

/**
 * The customer raises a change request for their own company — the provider's
 * New Change Request form without the provider-only fields (customer, internal
 * / customer, project). It lands with the provider, who plans it and sends it
 * back for approval.
 */
export default function CustomerChangeRequestCreatePage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(emptyDraft);
  const [files, setFiles] = useState<File[]>([]);
  const set = (patch: Partial<typeof emptyDraft>) => setDraft((d) => ({ ...d, ...patch }));

  // Their products with CRs applicable (client request).
  const products = useQuery<CrProductOption[]>({
    queryKey: ['my-change-requests', 'products'],
    queryFn: async () => (await api.get('/api/my-change-requests/products')).data,
  });

  const canSave = !!(draft.productId && draft.title.trim() && draft.description.trim());

  const create = useMutation({
    mutationFn: async () => {
      const opt = (v: string) => v.trim() || undefined;
      const res = await api.post('/api/my-change-requests', {
        productId: draft.productId,
        moduleId: opt(draft.moduleId),
        title: draft.title.trim(),
        description: draft.description.trim(),
        changeType: opt(draft.changeType),
        changeGroup: opt(draft.changeGroup),
        crType: opt(draft.crType),
        objective: opt(draft.objective),
        reasonForCr: opt(draft.reasonForCr),
        benefitToCustomer: opt(draft.benefitToCustomer),
      });
      // Their requirement document(s), if any, go up straight after.
      if (files.length) {
        const fd = new FormData();
        files.forEach((f) => fd.append('attachments', f));
        await api.post(`/api/my-change-requests/${res.data.id}/attachments/upload`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      }
      return res.data as { id: string; crNumber: string };
    },
    onSuccess: (cr) => {
      qc.invalidateQueries({ queryKey: ['my-change-requests'] });
      toast.success(`Change request ${cr.crNumber} submitted`);
      navigate(`/my-change-requests/${cr.id}`);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error submitting change request'),
  });

  return (
    <div className="mx-auto max-w-4xl">
      <Button variant="ghost" size="sm" onClick={() => navigate('/my-change-requests')} className="mb-3 -ml-2">
        <ArrowLeft className="size-4" /> Change Request
      </Button>

      <div className="mb-6">
        <h1 className="text-2xl font-bold text-foreground">New Change Request</h1>
        <p className="text-sm text-muted-foreground">
          Tell us what you would like changed. Fields marked <Req /> are required.
        </p>
      </div>

      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <CrProductFields
            products={products.data ?? []}
            ready={products.isSuccess}
            productId={draft.productId}
            moduleId={draft.moduleId}
            onChange={(next) => set(next)}
            emptyText="None of your products covers change requests — please contact us."
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Title <Req /></label>
          <Input value={draft.title} onChange={(e) => set({ title: e.target.value })} placeholder="Short summary of the change" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Description <Req /></label>
          <Textarea rows={3} value={draft.description} onChange={(e) => set({ description: e.target.value })} placeholder="What is changing?" />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Change Type</label>
            <OptionSelect customer listKey="change_type" value={draft.changeType} onChange={(v) => set({ changeType: v })} placeholder="Select a change type" />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Change Group</label>
            <OptionSelect customer listKey="change_group" value={draft.changeGroup} onChange={(v) => set({ changeGroup: v })} />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">CR Type</label>
            <OptionSelect customer listKey="type" value={draft.crType} onChange={(v) => set({ crType: v })} />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Objective</label>
          <Textarea rows={3} value={draft.objective} onChange={(e) => set({ objective: e.target.value })} placeholder="What should this change achieve?" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Reason for the change</label>
          <Textarea rows={3} value={draft.reasonForCr} onChange={(e) => set({ reasonForCr: e.target.value })} placeholder="Why is this change needed?" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Benefit to you</label>
          <Textarea rows={2} value={draft.benefitToCustomer} onChange={(e) => set({ benefitToCustomer: e.target.value })} placeholder="Optional — how you gain from it" />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Requirement document</label>
          <label className="flex w-fit cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm text-muted-foreground hover:bg-muted/40 hover:text-foreground">
            <Paperclip className="size-4" />
            {files.length ? files.map((f) => f.name).join(', ') : 'Attach a document (optional, up to 5 files, 5 MB each)'}
            <input type="file" multiple className="hidden" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} />
          </label>
        </div>

        <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-end">
          {!canSave && (
            <span className="mr-auto text-xs text-muted-foreground">Fill all <Req /> fields to continue</span>
          )}
          <Button variant="outline" onClick={() => navigate('/my-change-requests')} disabled={create.isPending}>
            Cancel
          </Button>
          <Button disabled={!canSave || create.isPending} onClick={() => create.mutate()}>
            {create.isPending ? 'Submitting…' : 'Submit change request'}
          </Button>
        </div>
      </div>
    </div>
  );
}
