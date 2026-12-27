import { useTabTitle } from '@/components/workTabsContext';
import { useEffect, useState } from 'react';
import { useParams, useSearchParams, Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Building2 } from 'lucide-react';
import { toast } from 'sonner';
import api from '../../lib/api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { crStatusVariant, handlesCr, hidesCab, shownStage, type ChangeRequest } from './changeRequestMeta';
import GeneralTab from './detail/GeneralTab';
import StagePipeline from './detail/StagePipeline';
import BusinessRequirementTab from './detail/BusinessRequirementTab';
import BluePrintTab from './detail/BluePrintTab';
import SupportiveDocumentsTab from './detail/SupportiveDocumentsTab';
import ImpactAnalysisTab from './detail/ImpactAnalysisTab';
import ContentPanel from './detail/ContentPanel';
import CrDetailsView from './detail/CrDetailsView';
import CrChat from './detail/CrChat';
import CrHistory from './detail/CrHistory';
import { DetailsPanel, DetailsToggle, useDetailsOpen } from './detail/section';
import { useAuth } from '../../context/AuthContext';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

export default function ChangeRequestDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState(searchParams.get('tab') ?? 'general');
  // The stage pipeline (General tab) is rendered full-width by this page, so the
  // stage whose fields the right-hand panel shows lives here. One is always
  // open: it defaults to, and follows, the record's current stage.
  const [selectedStage, setSelectedStage] = useState<string | null>(null);

  const qc = useQueryClient();
  const { user } = useAuth();
  const [detailsOpen, toggleDetails] = useDetailsOpen();
  const { data: cr, isLoading } = useQuery<ChangeRequest>({
    queryKey: ['change-requests', id],
    queryFn: async () => (await api.get(`/api/change-requests/${id}`)).data,
    enabled: !!id,
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['change-requests', id] });
  const sendApproval = useMutation({
    mutationFn: () => api.post(`/api/change-requests/${id}/send-approval`),
    onSuccess: () => { invalidate(); toast.success('Sent to the customer admin for approval'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });

  // Open the current stage by default, and follow it when the stage advances.
  // Commercial is hidden from everyone but Admins (client request).
  const hideCab = hidesCab(user?.roles);
  const crStage = cr?.stage ? shownStage(cr.stage, hideCab) : undefined;
  useEffect(() => { if (crStage) setSelectedStage(crStage); }, [crStage]);

  useTabTitle(cr?.crNumber);

  if (isLoading || !cr) return <p className="text-muted-foreground">Loading...</p>;

  const stage = selectedStage ?? shownStage(cr.stage, hideCab);
  // Only an Admin and the functional agent handle a CR — and the FSD approval
  // agent at Submission and Planning (`handler`: may edit). Everyone sees the
  // same tabs and stage pipeline (client request); the FSD agent, the
  // functional agent and Admins get every tab, while a task or defect assignee
  // gets General (only the stages they work on), Chat, Documents and Audit history.
  const handler = handlesCr(cr, user);
  const isFsdAgent = !!user && cr.fsdAgentUserId === user.id;
  const fullTabs = !!user && (user.roles.includes('Admin') || cr.functionalAgentUserId === user.id || isFsdAgent);
  const fullStage = handler || (isFsdAgent && (stage === 'Submission' || stage === 'Planning'));

  const appr = cr.approvalStatus ?? 'NONE';
  const apprBadge = appr === 'PENDING' ? { t: 'Awaiting customer approval', c: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30' }
    : appr === 'REJECTED' ? { t: 'Rejected by customer', c: 'bg-destructive/15 text-destructive border-destructive/30' } : null;

  // An internal change has nobody outside to approve it, and one already sent or
  // approved has nothing left to ask for.
  // The old single customer approval now belongs only to an older CR already
  // past Submission without a Commercial / Free review; every other CR goes
  // through the review and the commercial approvals on the stage panel.
  const canSendForApproval = cr.changeSource !== 'INTERNAL' && appr !== 'PENDING' && appr !== 'APPROVED'
    && !cr.billing && (cr.stage ?? 'Submission') !== 'Submission';
  const sendForApproval = () => {
    // A customer can't review an empty CR — name what is missing rather than
    // sitting there disabled with no explanation.
    const missing = [
      !cr.customerCompanyId && 'a Customer name (Details)',
      !cr.description?.trim() && 'Description',
    ].filter(Boolean) as string[];
    if (missing.length) {
      toast.error(`Add ${missing.join(', ')} before sending this for approval`);
      return;
    }
    sendApproval.mutate();
  };

  return (
    // Sits closer under the work tabs than the shell's padding (client request).
    <div className="-mt-4">
      {/* The way back sits beside the CR number (client request) — no row of its own. */}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Button variant="ghost" size="icon" asChild className="-ml-2 size-8" title="Back to Change Requests">
          <Link to={listUrl('/change-requests')} aria-label="Back to Change Requests"><ArrowLeft className="size-4" /></Link>
        </Button>
        <span className="text-sm text-muted-foreground">{cr.crNumber}</span>
        <h1 className="text-xl font-bold text-foreground">{cr.title}</h1>
        <Badge variant={crStatusVariant(cr.status)}>{cr.status}</Badge>
        {/* Where the change actually is. This replaced the "Approved by customer"
            pill; the remaining approval pills only flag a state needing attention. */}
        <span className="rounded-full border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
          Stage: {shownStage(cr.stage, hideCab)}
        </span>
        {apprBadge && <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${apprBadge.c}`}>{apprBadge.t}</span>}
        {/* Who the change is for, beside its title (an internal one has nobody). */}
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Building2 className="size-4" />
          {cr.changeSource === 'INTERNAL' ? 'Internal change' : <span className="font-medium text-foreground">{cr.customer || 'No customer yet'}</span>}
        </span>
        {/* The change's own details open from here (client request). */}
        <DetailsToggle open={detailsOpen} onToggle={toggleDetails} />
        {/* The approval bar that used to carry this was removed — the badge above
            already reported the outcome. Only the action needed a home, so it
            sits beside the badge it drives. Nothing to do once sent or approved. */}
        <ScreenHelp className="ml-auto" />
        {handler && canSendForApproval && (
          <Button size="sm" variant="outline" disabled={sendApproval.isPending} onClick={sendForApproval}>
            {appr === 'REJECTED' ? 'Resend for approval' : 'Send for customer approval'}
          </Button>
        )}
      </div>
      {cr.changeSource !== 'INTERNAL' && appr === 'REJECTED' && cr.approvalReason && (
        <div className="mb-6 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm">
          <span className="text-muted-foreground">Customer's rejection reason: </span>{cr.approvalReason}
        </div>
      )}

      {/* Kept mounted while closed, so typing in it survives a toggle. */}
      <div hidden={!detailsOpen} className="mb-4">
        {handler ? <ContentPanel cr={cr} /> : (
          <DetailsPanel>
            <CrDetailsView cr={cr} extra={[{ label: 'FSD approval agent', value: cr.fsdAgentName }, { label: 'Functional agent', value: cr.functionalAgentName }]} />
          </DetailsPanel>
        )}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        {/* Section chooser: the remaining sections share the width equally.
            Development, Testing and Deployment are gone from here - they are now
            the Implementation, UAT and Release stages of the pipeline. */}
        <TabsList className="flex w-full items-center gap-1 [&>*]:flex-1">
          <TabsTrigger value="general">General</TabsTrigger>
          {fullTabs && <TabsTrigger value="business">Business Requirement</TabsTrigger>}
          {fullTabs && <TabsTrigger value="blueprint">Blue Print</TabsTrigger>}
          <TabsTrigger value="documents">Documents</TabsTrigger>
          {fullTabs && <TabsTrigger value="impact">Impact Analysis</TabsTrigger>}
          {/* The chat has its own section (client request) — an internal change has nobody to chat with. */}
          {cr.changeSource !== 'INTERNAL' && <TabsTrigger value="chat">Chat</TabsTrigger>}
          <TabsTrigger value="history">Audit history</TabsTrigger>
        </TabsList>

        {/* The pipeline spans the full width so every stage label fits. */}
        {tab === 'general' && (
          <div className="pt-4">
            <StagePipeline cr={cr} selected={stage} onSelect={setSelectedStage} hideCab={hideCab} />
          </div>
        )}

        <div className="min-w-0 pt-4">
          <TabsContent value="general"><GeneralTab cr={cr} stage={stage} full={fullStage} userId={user?.id} /></TabsContent>
          {fullTabs && <TabsContent value="business"><BusinessRequirementTab cr={cr} readOnly={!handler} /></TabsContent>}
          {fullTabs && <TabsContent value="blueprint"><BluePrintTab cr={cr} readOnly={!handler} /></TabsContent>}
          <TabsContent value="documents"><SupportiveDocumentsTab cr={cr} canEdit={handler} /></TabsContent>
          {fullTabs && <TabsContent value="impact"><ImpactAnalysisTab cr={cr} readOnly={!handler} /></TabsContent>}
          <TabsContent value="chat">
            <div className="overflow-hidden rounded-xl border">
              <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">Chat with the customer</div>
              <div className="p-4"><CrChat crId={cr.id} base={`/api/change-requests/${cr.id}`} /></div>
            </div>
          </TabsContent>
          <TabsContent value="history">
            <div className="overflow-hidden rounded-xl border">
              <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold text-foreground">Audit history</div>
              <div className="p-4"><CrHistory url={`/api/change-requests/${cr.id}/history`} /></div>
            </div>
          </TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
