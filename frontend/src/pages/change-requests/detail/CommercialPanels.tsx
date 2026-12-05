import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Send } from 'lucide-react';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { formatMoney } from '@/lib/currencies';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/ui/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  approvalText, approvalTone, latestOf, type ChangeRequest, type CrApproval,
} from '../changeRequestMeta';
import { CR_LIST_ROWS } from '../OptionSelect';
import { Field } from './section';
import CrAttachments from './CrAttachments';

type StaffUser = { id: string; username: string; name?: string | null; isActive?: boolean };

export function useCrApprovals(crId: string) {
  return useQuery<CrApproval[]>({
    queryKey: ['cr-approvals', crId],
    queryFn: async () => (await api.get(`/api/change-requests/${crId}/approvals`)).data,
  });
}

function useRefresh(crId: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['change-requests'] });
    qc.invalidateQueries({ queryKey: ['cr-approvals', crId] });
  };
}

function Status({ a, by }: { a?: CrApproval; by?: string | null }) {
  return <span className={`text-sm font-medium ${approvalTone(a?.status)}`}>{approvalText(a, by)}</span>;
}

/**
 * Submission: an Admin reviews the change — Commercial or Free, and the
 * functional agent. Commercial asks the customer to accept the charge; Free
 * goes straight on to Implementation. Everyone else reads the decision.
 */
export function ReviewSection({ cr }: { cr: ChangeRequest }) {
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const refresh = useRefresh(cr.id);
  const [billing, setBilling] = useState<string>(cr.billing ?? '');
  const [agentId, setAgentId] = useState<string>(cr.functionalAgentUserId ?? '');
  useEffect(() => { setBilling(cr.billing ?? ''); setAgentId(cr.functionalAgentUserId ?? ''); }, [cr.billing, cr.functionalAgentUserId]);

  const { data: approvals = [] } = useCrApprovals(cr.id);
  const charge = latestOf(approvals, 'CHARGE');
  const { data: staff = [] } = useQuery<StaffUser[]>({
    queryKey: ['users'],
    queryFn: async () => (await api.get('/api/users')).data,
    enabled: isAdmin,
  });

  const atSubmission = (cr.stage ?? 'Submission') === 'Submission';
  // Once the customer has accepted the charge it stays commercial.
  const billingLocked = !atSubmission || charge?.status === 'APPROVED';
  const internal = cr.changeSource === 'INTERNAL';
  const dirty = billing !== (cr.billing ?? '') || agentId !== (cr.functionalAgentUserId ?? '');

  const save = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/review`, { billing, functionalAgentUserId: agentId }),
    onSuccess: () => {
      refresh();
      toast.success(cr.reviewedAt ? 'Review updated' : billing === 'COMMERCIAL' ? 'Reviewed — sent to the customer to accept the charge' : 'Reviewed — free of charge');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save the review'),
  });

  // Past Submission the review is a record: read-only for everyone, Admins included.
  if (!isAdmin || !atSubmission) {
    return (
      <div className="space-y-3 rounded-lg border p-3">
        <Field label="Commercial / Free"><p className="text-sm">{cr.billing === 'COMMERCIAL' ? 'Commercial' : cr.billing === 'FREE' ? 'Free' : 'Not reviewed yet'}</p></Field>
        <Field label="Functional agent"><p className="text-sm">{cr.functionalAgentName || '—'}</p></Field>
        {cr.billing === 'COMMERCIAL' && <p className="text-sm"><span className="font-medium text-foreground">Customer acceptance of the charge:</span> <Status a={charge} by={cr.customer} /></p>}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <Field label="Commercial / Free">
        {/* The hand-rolled radio fires on a re-pick too — ignore it. */}
        <RadioGroup
          value={billing}
          onValueChange={(v) => { if (v !== billing && !billingLocked && !(internal && v === 'COMMERCIAL')) setBilling(v); }}
          className="flex h-9 items-center gap-5"
        >
          <label className={`flex items-center gap-2 text-sm ${billingLocked || internal ? 'opacity-60' : 'cursor-pointer'}`}>
            <RadioGroupItem value="COMMERCIAL" /> Commercial
          </label>
          <label className={`flex items-center gap-2 text-sm ${billingLocked ? 'opacity-60' : 'cursor-pointer'}`}>
            <RadioGroupItem value="FREE" /> Free
          </label>
        </RadioGroup>
        <p className="text-xs text-muted-foreground">
          {billing === 'COMMERCIAL'
            ? 'Paid: the customer accepts the charge, approves the FSD, then approves the amount. All stages run.'
            : billing === 'FREE'
              ? 'No customer approval: after Submission the change goes straight to Implementation.'
              : internal ? 'An internal change can only be free.' : 'Decide whether this change is chargeable.'}
        </p>
      </Field>
      <Field label="Functional agent">
        <Combobox
          value={agentId}
          options={staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }))}
          onChange={(v) => { if (v && v !== agentId) setAgentId(v); }}
          placeholder="Select the functional agent"
          maxRows={CR_LIST_ROWS}
          className="w-full"
        />
      </Field>
      {cr.billing === 'COMMERCIAL' && <p className="text-sm"><span className="font-medium text-foreground">Customer acceptance of the charge:</span> <Status a={charge} by={cr.customer} /></p>}
      <div className="flex justify-end">
        <Button size="sm" disabled={!billing || !agentId || !dirty || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : cr.reviewedAt ? 'Save review' : 'Confirm'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Planning on a commercial change: the functional agent's FSD (optional file +
 * comments) goes to the customer for approval; once approved, an Admin enters
 * the commercial amount and sends that for approval. Both approved → the
 * change moves on and work starts. The amount is the Admins' (and the customer's) only.
 */
export function PlanningApprovals({ cr, readOnly }: { cr: ChangeRequest; readOnly: boolean }) {
  const { user } = useAuth();
  const { currency } = useDateFormat();
  const isAdmin = !!user?.roles.includes('Admin');
  const mayFsd = isAdmin || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user?.id);
  const refresh = useRefresh(cr.id);
  const { data: approvals = [] } = useCrApprovals(cr.id);
  const fsd = latestOf(approvals, 'FSD');
  const quote = latestOf(approvals, 'QUOTE');
  const [comments, setComments] = useState(cr.fsdComments ?? '');
  const [amount, setAmount] = useState(cr.commercialAmount != null ? String(Number(cr.commercialAmount)) : '');
  useEffect(() => { setComments(cr.fsdComments ?? ''); }, [cr.fsdComments]);

  const fsdOpen = !fsd || fsd.status === 'REJECTED' || fsd.status === 'WITHDRAWN';
  const quoteOpen = fsd?.status === 'APPROVED' && (!quote || quote.status === 'REJECTED' || quote.status === 'WITHDRAWN');
  const err = (e: any) => toast.error(e.response?.data?.message || 'Could not send');

  const sendFsd = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/fsd/send`, { comments }),
    onSuccess: () => { refresh(); toast.success('FSD sent to the customer for approval'); },
    onError: err,
  });
  const sendQuote = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/quote/send`, { amount: Number(amount) }),
    onSuccess: () => { refresh(); toast.success('Commercial amount sent to the customer for approval'); },
    onError: err,
  });

  return (
    <div className="space-y-3">
      <div className="space-y-3 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Functional specification (FSD)</span>
          <Status a={fsd} by={cr.customer} />
        </div>
        <Field label="FSD document (optional)">
          <CrAttachments crId={cr.id} entityType="fsd" canEdit={!readOnly && mayFsd && fsdOpen} />
        </Field>
        <Field label="Comments">
          <Textarea rows={2} value={comments} disabled={readOnly || !mayFsd || !fsdOpen}
            onChange={(e) => setComments(e.target.value)} placeholder="Sent to the customer with the FSD" />
        </Field>
        {!readOnly && mayFsd && fsdOpen && (
          <div className="flex justify-end">
            <Button size="sm" disabled={sendFsd.isPending} onClick={() => sendFsd.mutate()}>
              <Send className="size-3.5" /> {fsd?.status === 'REJECTED' ? 'Resend FSD for approval' : 'Send FSD for customer approval'}
            </Button>
          </div>
        )}
      </div>

      <div className="space-y-3 rounded-lg border p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Commercial amount</span>
          <Status a={quote} by={cr.customer} />
        </div>
        {isAdmin ? (
          <>
            {quote?.amount != null && !quoteOpen && (
              <p className="text-sm">Amount sent: <span className="font-semibold">{formatMoney(Number(quote.amount), currency)}</span></p>
            )}
            {!readOnly && quoteOpen && (
              <>
                <Field label={`Amount (${currency})`}>
                  <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
                </Field>
                <div className="flex justify-end">
                  <Button size="sm" disabled={!(Number(amount) > 0) || sendQuote.isPending} onClick={() => sendQuote.mutate()}>
                    <Send className="size-3.5" /> {quote?.status === 'REJECTED' ? 'Resend amount for approval' : 'Send amount for customer approval'}
                  </Button>
                </div>
              </>
            )}
            {fsd?.status !== 'APPROVED' && <p className="text-xs text-muted-foreground">Entered once the customer has approved the FSD.</p>}
          </>
        ) : (
          <p className="text-xs text-muted-foreground">Entered by an Admin once the customer has approved the FSD.</p>
        )}
      </div>
    </div>
  );
}
