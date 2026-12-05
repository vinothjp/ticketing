import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/ui/combobox';
import { OptionSelect, EntitySelect, CR_LIST_ROWS } from './OptionSelect';
import { CrProductFields } from './CrProductFields';
import type { CrProductOption } from './changeRequestMeta';

const emptyDraft = {
  changeSource: 'CUSTOMER', title: '', description: '', customerCompanyId: '', customer: '', productId: '', moduleId: '',
  objective: '', reasonForCr: '', benefitToCustomer: '',
  projectName: '', crType: '',
  changeType: '', changeGroup: 'Software',
};

const Req = () => <span className="text-destructive">*</span>;

export default function ChangeRequestCreatePage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [draft, setDraft] = useState(emptyDraft);

  const { data: companies = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['customer-companies'],
    queryFn: async () => (await api.get('/api/customer-companies')).data,
  });

  // An internal change has no customer to review it, so it needs no company.
  const internal = draft.changeSource === 'INTERNAL';
  // The picked client's products with CRs applicable (client request).
  const products = useQuery<CrProductOption[]>({
    queryKey: ['change-requests', 'products', draft.customerCompanyId],
    queryFn: async () => (await api.get('/api/change-requests/products', { params: { customerCompanyId: draft.customerCompanyId } })).data,
    enabled: !internal && !!draft.customerCompanyId,
  });
  const canSave = !!(
    draft.title.trim() && draft.description.trim() && (internal || (draft.customerCompanyId && draft.productId))
  );

  const createMutation = useMutation({
    mutationFn: async (send: boolean) => {
      const res = await api.post('/api/change-requests', {
        title: draft.title.trim(),
        description: draft.description.trim() || undefined,
        changeSource: draft.changeSource,
        customerCompanyId: internal ? undefined : draft.customerCompanyId || undefined,
        customer: internal ? undefined : draft.customer || undefined,
        productId: internal ? undefined : draft.productId || undefined,
        moduleId: internal ? undefined : draft.moduleId || undefined,
        objective: draft.objective.trim() || undefined,
        reasonForCr: draft.reasonForCr.trim() || undefined,
        benefitToCustomer: draft.benefitToCustomer.trim() || undefined,
        projectName: draft.projectName || undefined,
        crType: draft.crType || undefined,
        changeType: draft.changeType || undefined,
        changeGroup: draft.changeGroup || undefined,
      });
      // Send straight to the customer admin — no need to reopen the CR.
      if (send && !internal) await api.post(`/api/change-requests/${res.data.id}/send-approval`);
      return { id: res.data.id as string, send };
    },
    onSuccess: ({ id, send }) => {
      qc.invalidateQueries({ queryKey: ['change-requests'] });
      toast.success(send ? 'Change request created & sent for approval' : 'Change request created');
      navigate(`/change-requests/${id}`);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error creating change request'),
  });

  return (
    <div className="mx-auto max-w-4xl">
      <Button variant="ghost" size="sm" onClick={() => navigate('/change-requests')} className="mb-3 -ml-2">
        <ArrowLeft className="size-4" /> Change Request
      </Button>

      <div className="mb-6">
        <h1 className="text-2xl font-bold text-foreground">New Change Request</h1>
        <p className="text-sm text-muted-foreground">
          Fill in everything the customer needs to review. Fields marked <Req /> are required before it can be sent.
        </p>
      </div>

      <div className="space-y-6">
        {/* The customer, then the product the change is on and its module,
            above the title (client request). Changing the customer clears the
            product; the combobox emits on a re-pick too, so that is ignored. */}
        {!internal && (
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="min-w-0 space-y-1.5">
              <label className="text-sm font-medium">Customer name <Req /></label>
              <Combobox
                value={draft.customerCompanyId}
                options={companies.map((c) => ({ value: c.id, label: c.name }))}
                onChange={(v) => {
                  if (!v || v === draft.customerCompanyId) return;
                  const co = companies.find((c) => c.id === v);
                  setDraft((d) => ({ ...d, customerCompanyId: v, customer: co?.name ?? '', productId: '', moduleId: '' }));
                }}
                placeholder="Select the customer"
                maxRows={CR_LIST_ROWS}
                className="w-full"
              />
            </div>
            <CrProductFields
              products={draft.customerCompanyId ? products.data ?? [] : []}
              ready={!!draft.customerCompanyId && products.isSuccess}
              productId={draft.productId}
              moduleId={draft.moduleId}
              onChange={(next) => setDraft((d) => ({ ...d, ...next }))}
              emptyText="None of this client's products has CRs applicable — turn it on in the client's contract services."
            />
          </div>
        )}
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Title <Req /></label>
          <Input value={draft.title} onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))} placeholder="Short summary of the change" />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Description <Req /></label>
          <Textarea rows={3} value={draft.description} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} placeholder="What is changing?" />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Change Type</label>
            <OptionSelect listKey="change_type" value={draft.changeType} onChange={(v) => setDraft((d) => ({ ...d, changeType: v }))} placeholder="Select a change type" />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Change Group</label>
            <OptionSelect listKey="change_group" value={draft.changeGroup} onChange={(v) => setDraft((d) => ({ ...d, changeGroup: v }))} />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Project</label>
            <EntitySelect source="project" value={draft.projectName} onChange={(v) => setDraft((d) => ({ ...d, projectName: v }))} />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">CR Type</label>
            <OptionSelect listKey="type" value={draft.crType} onChange={(v) => setDraft((d) => ({ ...d, crType: v }))} />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">Objective</label>
          <Textarea rows={3} value={draft.objective} onChange={(e) => setDraft((d) => ({ ...d, objective: e.target.value }))} placeholder="What should this change achieve?" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Reason for the change</label>
          <Textarea rows={3} value={draft.reasonForCr} onChange={(e) => setDraft((d) => ({ ...d, reasonForCr: e.target.value }))} placeholder="Why is this change needed?" />
        </div>
        <div className="space-y-1.5">
          <label className="text-sm font-medium">Benefit to the customer</label>
          <Textarea rows={2} value={draft.benefitToCustomer} onChange={(e) => setDraft((d) => ({ ...d, benefitToCustomer: e.target.value }))} placeholder="Optional — how the customer gains from it" />
        </div>

        <div className="flex flex-col gap-2 border-t pt-4 sm:flex-row sm:items-center sm:justify-end">
          {!canSave && (
            <span className="mr-auto text-xs text-muted-foreground">Fill all <Req /> fields to continue</span>
          )}
          <Button variant="outline" onClick={() => navigate('/change-requests')} disabled={createMutation.isPending}>
            Cancel
          </Button>
          <Button
            variant={internal ? 'default' : 'outline'}
            disabled={!canSave || createMutation.isPending}
            onClick={() => createMutation.mutate(false)}
          >
            {internal ? (createMutation.isPending ? 'Working…' : 'Create change') : 'Save without sending'}
          </Button>
          {!internal && (
            <Button disabled={!canSave || createMutation.isPending} onClick={() => createMutation.mutate(true)}>
              {createMutation.isPending ? 'Working…' : 'Create & send for approval'}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
