import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Paperclip, Send, Upload, X } from 'lucide-react';
import { acceptAttr, MAX_UPLOAD_MB, splitAllowed, uploadHint } from '../../../lib/uploads';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { DateField } from '@/components/ui/date-field';
import { Combobox } from '@/components/ui/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  approvalText, dateVal, latestOf, type ChangeRequest, type CrApproval,
} from '../changeRequestMeta';
import { CR_LIST_ROWS } from '../OptionSelect';
import { Field, ReadField } from './section';
import ApprovalHistoryGrid from './ApprovalHistoryGrid';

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
    qc.invalidateQueries({ queryKey: ['cr-approval-history', crId] });
  };
}

const PILL_CLS: Record<string, string> = {
  APPROVED: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  REJECTED: 'border-destructive/30 bg-destructive/15 text-destructive',
  PENDING: 'border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-400',
};

/** Where an approval stands, as a pill — "Approved by <customer>", "Awaiting the customer", … */
export function ApprovalPill({ a, by }: { a?: CrApproval; by?: string | null }) {
  return (
    <span className={`inline-flex rounded-full border px-2 py-0.5 text-xs font-semibold ${PILL_CLS[a?.status ?? ''] ?? 'border-border bg-muted text-muted-foreground'}`}>
      {approvalText(a, by)}
    </span>
  );
}

/**
 * Submission: an Admin reviews the change — Commercial or Free, and the
 * functional agent. Commercial asks the customer to accept the charge; Free
 * goes straight on to Implementation. Everyone else reads the decision.
 */
export function ReviewSection({ cr, beforeSave }: {
  cr: ChangeRequest;
  /** Saves the stage's notes with the review — Submission has no Save of its own (client request). */
  beforeSave?: () => Promise<unknown>;
}) {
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
    enabled: isAdmin && !cr.productId,
  });
  // A CR on a product takes its agent from the client's own Functional
  // consultants for that product / module (client request); an older CR with
  // no product still offers every active staff member.
  const { data: candidates } = useQuery<{ scoped: boolean; users: StaffUser[] }>({
    queryKey: ['change-requests', cr.id, 'agent-candidates'],
    queryFn: async () => (await api.get(`/api/change-requests/${cr.id}/agent-candidates`)).data,
    enabled: isAdmin && !!cr.productId,
  });
  const agentOptions = (cr.productId ? candidates?.users ?? [] : staff.filter((u) => u.isActive !== false))
    .map((u) => ({ value: u.id, label: u.name?.trim() || u.username }));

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

  // Naming the agent ends Submission: the server moves the change straight on
  // (client request — Planning for a commercial change, Implementation for a free one).
  const save = useMutation({
    mutationFn: async () => {
      await beforeSave?.();
      return (await api.post(`/api/change-requests/${cr.id}/review`, {
        billing,
        ...(showAgent && agentId ? { functionalAgentUserId: agentId } : {}),
        ...(asksCharge ? { comment } : {}),
      })).data as ChangeRequest;
    },
    onSuccess: (updated) => {
      refresh();
      setComment('');
      toast.success(asksCharge ? 'Sent to the customer to accept the charge'
        : updated?.stage && updated.stage !== 'Submission' ? `Functional agent assigned — moved to ${updated.stage}`
          : 'Functional agent assigned');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save the review'),
  });

  const commercialRecord = cr.billing === 'COMMERCIAL' && isAdmin;
  const agentField = (
    <Field label="Functional agent">
      <Combobox
        value={agentId}
        options={agentOptions}
        onChange={(v) => { if (v && v !== agentId) setAgentId(v); }}
        placeholder="Select the functional agent"
        maxRows={CR_LIST_ROWS}
        className="w-full"
      />
      {cr.productId && candidates && candidates.users.length === 0 && (
        <p className="text-xs text-amber-700">
          {cr.customer || 'This client'} has no functional consultant for {cr.productName}{cr.moduleName ? ` · ${cr.moduleName}` : ''} — add one on the client's product page.
        </p>
      )}
    </Field>
  );

  // Past Submission the review is a record: read-only for everyone, Admins
  // included — in the order it happened: the decision, the charge and what was
  // said about it (money: Admins only), then the agent picked after.
  if (!isAdmin || !atSubmission) {
    return (
      <div className="space-y-3">
        {/* Once the stage is behind it, the title line goes (client request) — the grid is the record. */}
        {atSubmission && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold">Review</span>
            {commercialRecord && <ApprovalPill a={charge} by={cr.customer} />}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ReadField label="Commercial / Free">{cr.billing === 'COMMERCIAL' ? 'Commercial' : cr.billing === 'FREE' ? 'Free' : 'Not reviewed yet'}</ReadField>
        </div>
        {commercialRecord && <ApprovalHistoryGrid crId={cr.id} kind="CHARGE" />}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <ReadField label="Functional agent">{cr.functionalAgentName}</ReadField>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">Review</span>
        {savedCommercial && charge && <ApprovalPill a={charge} by={cr.customer} />}
      </div>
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
      {/* Commercial, in the order it happens: the charge (and the customer's
          answer), and only then the functional agent. */}
      {savedCommercial && charge && billing === 'COMMERCIAL' && <ApprovalHistoryGrid crId={cr.id} kind="CHARGE" />}
      {asksCharge && (
        <Field label={charge ? 'Comment for the customer (optional)' : 'Comment (optional)'}>
          <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Sent to the customer with the charge to accept" />
        </Field>
      )}
      {chargePending && billing === 'COMMERCIAL' && (
        <p className="text-xs text-muted-foreground">The functional agent is picked once the customer accepts the charge.</p>
      )}
      {showAgent && agentField}
      {(asksCharge || showAgent) && (
        <div className="flex justify-end">
          <Button size="sm" disabled={save.isPending || (showAgent && !agentId) || (!showAgent && !dirty && !asksCharge)} onClick={() => save.mutate()}>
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
 * comments) goes to the customer for approval. The amount follows at CAB
 * Evaluation (`CabApprovals`).
 */
export function PlanningApprovals({ cr, readOnly, completed = false }: { cr: ChangeRequest; readOnly: boolean; completed?: boolean }) {
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const mayFsd = isAdmin || (!!cr.functionalAgentUserId && cr.functionalAgentUserId === user?.id);
  const refresh = useRefresh(cr.id);
  const { data: approvals = [] } = useCrApprovals(cr.id);
  const fsd = latestOf(approvals, 'FSD');
  // One send is one FSD (client request): the file and the comment go out
  // together on Upload. Before that the file can be changed or removed; once
  // sent the composer is gone until the customer decides, and a rejection
  // brings it back empty — nothing of the last send carries over.
  const [file, setFile] = useState<File | null>(null);
  const [comments, setComments] = useState('');
  const picker = useRef<HTMLInputElement>(null);

  const fsdOpen = !fsd || fsd.status === 'REJECTED' || fsd.status === 'WITHDRAWN';

  const sendFsd = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append('file', file!);
      if (comments.trim()) body.append('comments', comments.trim());
      return api.post(`/api/change-requests/${cr.id}/fsd/send`, body);
    },
    onSuccess: () => { refresh(); setFile(null); setComments(''); toast.success('FSD sent to the customer for approval'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not send'),
  });

  const pick = (f?: File) => {
    if (!f) return;
    const { ok, tooBig, badType } = splitAllowed([f]);
    if (tooBig.length) return toast.error(`The file is over ${MAX_UPLOAD_MB} MB`);
    if (badType.length) return toast.error(`That file type isn't accepted (${uploadHint()})`);
    setFile(ok[0]);
  };

  const editable = !readOnly && mayFsd && fsdOpen;
  return (
    <div className="space-y-3">
      {/* Once the stage is completed the title line goes (client request) — the grid is the record. */}
      {!completed && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Functional specification (FSD)</span>
          <ApprovalPill a={fsd} by={cr.customer} />
        </div>
      )}
      {editable && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={picker} type="file" hidden accept={acceptAttr()}
            onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ''; }} />
          {file ? (
            <span className="flex h-9 max-w-64 items-center gap-1.5 rounded-md border bg-muted/30 pl-2.5 pr-1 text-sm" title={file.name}>
              <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
              <button type="button" className="truncate hover:underline" title="Change the file" onClick={() => picker.current?.click()}>{file.name}</button>
              <button type="button" aria-label="Remove the file" className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => setFile(null)}>
                <X className="size-3.5" />
              </button>
            </span>
          ) : (
            <Button type="button" variant="outline" size="sm" className="h-9" onClick={() => picker.current?.click()} title={uploadHint()}>
              <Paperclip className="size-3.5" /> Choose FSD
            </Button>
          )}
          <Input className="min-w-48 flex-1" value={comments} onChange={(e) => setComments(e.target.value)} placeholder="Comment for the customer (optional)" />
          <Button size="sm" className="h-9" disabled={!file || sendFsd.isPending} onClick={() => sendFsd.mutate()}>
            <Upload className="size-3.5" /> {sendFsd.isPending ? 'Uploading…' : 'Upload'}
          </Button>
        </div>
      )}
      {fsd?.status === 'PENDING' && (
        <p className="text-xs text-muted-foreground">Sent to {cr.customer || 'the customer'} — a new FSD can be uploaded if they reject it.</p>
      )}
      {/* Every FSD sent and what became of it. */}
      {mayFsd && <ApprovalHistoryGrid crId={cr.id} kind="FSD" />}
    </div>
  );
}

/**
 * Commercial on a commercial change (client request): an Admin enters the
 * commercial amount and sends it to the customer, again until approved. The
 * stage is shown to Admins only, and the server keeps the amount from
 * everyone else.
 */
export function CabApprovals({ cr, readOnly, completed = false }: { cr: ChangeRequest; readOnly: boolean; completed?: boolean }) {
  const { user } = useAuth();
  const { currency } = useDateFormat();
  const isAdmin = !!user?.roles.includes('Admin');
  const refresh = useRefresh(cr.id);
  const { data: approvals = [] } = useCrApprovals(cr.id);
  const quote = latestOf(approvals, 'QUOTE');
  const [amount, setAmount] = useState(cr.commercialAmount != null ? String(Number(cr.commercialAmount)) : '');
  const [quoteComment, setQuoteComment] = useState('');
  // The agreed delivery date goes with the amount (client request).
  const [deliveryDate, setDeliveryDate] = useState(dateVal(cr.agreedDeliveryDate));
  const quoteOpen = !quote || quote.status === 'REJECTED' || quote.status === 'WITHDRAWN';

  const sendQuote = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${cr.id}/quote/send`, { amount: Number(amount), deliveryDate, comment: quoteComment }),
    onSuccess: () => { refresh(); setQuoteComment(''); toast.success('Commercial amount sent to the customer for approval'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not send'),
  });

  if (!isAdmin) return null;
  return (
    <div className="space-y-3">
      {/* Once the stage is completed the title line goes (client request) — the grid is the record. */}
      {!completed && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-semibold">Commercial amount</span>
          <ApprovalPill a={quote} by={cr.customer} />
        </div>
      )}
      {/* Every amount sent and the customer's answer, then the next send. */}
      <ApprovalHistoryGrid crId={cr.id} kind="QUOTE" />
      {!readOnly && quoteOpen && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={`Amount (${currency})`}>
              <Input type="number" min="0" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
            </Field>
            <Field label="Agreed delivery date">
              <DateField value={deliveryDate} onChange={setDeliveryDate} min={new Date().toISOString().slice(0, 10)} />
            </Field>
          </div>
          <Field label="Comment (optional)">
            <Textarea rows={2} value={quoteComment} onChange={(e) => setQuoteComment(e.target.value)} placeholder="Sent to the customer with the amount" />
          </Field>
          <div className="flex justify-end">
            <Button size="sm" disabled={!(Number(amount) > 0) || !deliveryDate || sendQuote.isPending} onClick={() => sendQuote.mutate()}
              title={!deliveryDate ? 'Enter the agreed delivery date with the amount' : undefined}>
              <Send className="size-3.5" /> {quote?.status === 'REJECTED' ? 'Resend amount for approval' : 'Send amount for customer approval'}
            </Button>
          </div>
        </>
      )}
      {quote?.status === 'APPROVED' && !completed && (
        <p className="text-xs text-muted-foreground">Approved — the change moves to Implementation.</p>
      )}
    </div>
  );
}
