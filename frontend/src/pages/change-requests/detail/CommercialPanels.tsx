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
 * The two optional comments on one approval — what was sent with it and what
 * the customer said deciding it. Shared by the provider and customer screens.
 */
export function ApprovalComments({ a, sentLabel = 'Comment sent', replyLabel = "Customer's comment" }: { a?: CrApproval; sentLabel?: string; replyLabel?: string }) {
  if (!a || (!a.requestComment?.trim() && !a.reason?.trim())) return null;
  return (
    <div className="space-y-1 text-sm">
      {a.requestComment?.trim() && <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{sentLabel}: </span>{a.requestComment}</p>}
      {a.reason?.trim() && <p className="whitespace-pre-wrap"><span className="text-muted-foreground">{replyLabel}: </span>{a.reason}</p>}
    </div>
  );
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
  // Not reviewed yet: Commercial is preselected (client request); an internal
  // change has nobody to charge, so it can only be Free.
  const initialBilling = cr.billing ?? (cr.changeSource === 'INTERNAL' ? 'FREE' : 'COMMERCIAL');
  const [billing, setBilling] = useState<string>(initialBilling);
  const [agentId, setAgentId] = useState<string>(cr.functionalAgentUserId ?? '');
  const [comment, setComment] = useState('');
  useEffect(() => { setBilling(initialBilling); setAgentId(cr.functionalAgentUserId ?? ''); }, [initialBilling, cr.functionalAgentUserId]);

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
  // Commercial runs in two steps (client request): the charge goes to the
  // customer first, and only once they accept is the functional agent picked.
  // Free shows the agent straight away.
  const savedCommercial = cr.billing === 'COMMERCIAL';
  const chargeAccepted = charge?.status === 'APPROVED';
  const chargePending = savedCommercial && charge?.status === 'PENDING';
  const showAgent = billing === 'FREE' || (billing === 'COMMERCIAL' && savedCommercial && chargeAccepted);
  const asksCharge = billing === 'COMMERCIAL' && !chargeAccepted && !chargePending;

  const save = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/review`, {
      billing,
      ...(showAgent && agentId ? { functionalAgentUserId: agentId } : {}),
      ...(asksCharge ? { comment } : {}),
    }),
    onSuccess: () => {
      refresh();
      setComment('');
      toast.success(asksCharge ? 'Sent to the customer to accept the charge'
        : billing === 'FREE' && cr.billing !== 'FREE' ? 'Reviewed — free of charge' : 'Functional agent assigned');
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
        {cr.billing === 'COMMERCIAL' && <ApprovalComments a={charge} />}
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
            ? 'Paid: the customer first accepts the charge, then you pick the functional agent. The FSD and the amount follow for their approval.'
            : billing === 'FREE'
              ? 'No customer approval: after Submission the change goes straight to Implementation.'
              : internal ? 'An internal change can only be free.' : 'Decide whether this change is chargeable.'}
        </p>
      </Field>
      {showAgent && <Field label="Functional agent">
        <Combobox
          value={agentId}
          options={staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }))}
          onChange={(v) => { if (v && v !== agentId) setAgentId(v); }}
          placeholder="Select the functional agent"
          maxRows={CR_LIST_ROWS}
          className="w-full"
        />
      </Field>}
      {asksCharge && (
        <Field label="Comment (optional)">
          <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Sent to the customer with the charge to accept" />
        </Field>
      )}
      {cr.billing === 'COMMERCIAL' && <p className="text-sm"><span className="font-medium text-foreground">Customer acceptance of the charge:</span> <Status a={charge} by={cr.customer} /></p>}
      {cr.billing === 'COMMERCIAL' && <ApprovalComments a={charge} />}
      {chargePending && billing === 'COMMERCIAL' && (
        <p className="text-xs text-muted-foreground">The functional agent is picked once the customer accepts the charge.</p>
      )}
      {(asksCharge || showAgent) && (
        <div className="flex justify-end">
          <Button size="sm" disabled={save.isPending || (showAgent && (!agentId || !dirty))} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…'
              : asksCharge ? (savedCommercial && charge ? 'Send to customer again' : 'Send to customer')
              : cr.functionalAgentUserId ? 'Save' : 'Confirm'}
          </Button>
        </div>
      )}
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
  const [quoteComment, setQuoteComment] = useState('');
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
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/quote/send`, { amount: Number(amount), comment: quoteComment }),
    onSuccess: () => { refresh(); setQuoteComment(''); toast.success('Commercial amount sent to the customer for approval'); },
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
        {/* The comment sent lives in the box below; only the customer's reply is extra. */}
        {fsd?.reason?.trim() && <p className="whitespace-pre-wrap text-sm"><span className="text-muted-foreground">Customer's comment: </span>{fsd.reason}</p>}
        <Field label="Comments (optional)">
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
            <ApprovalComments a={quote} />
            {!readOnly && quoteOpen && (
              <>
                <Field label={`Amount (${currency})`}>
                  <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
                </Field>
                <Field label="Comment (optional)">
                  <Textarea rows={2} value={quoteComment} onChange={(e) => setQuoteComment(e.target.value)} placeholder="Sent to the customer with the amount" />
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
