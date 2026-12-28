import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ShieldCheck, Wrench, Clock, MapPin, RefreshCw, Trash2, Users, Info } from 'lucide-react';
import { isServicesOnly, clientTypeLabel } from '@/lib/clientType';
import api from '../../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import ProductIcon from '@/components/ProductIcon';
import { Switch } from '@/components/ui/switch';
import ConsultantGrid from '@/components/ConsultantGrid';
import ConsultantSaveBar from '@/components/ConsultantSaveBar';
import TechConsultantsEditor from '@/components/TechConsultantsEditor';
import { useTechAssistanceEnabled, useTechCategories, type TechAssignment } from '@/lib/techAssistance';
import { useConsultantDraft } from '@/components/useConsultantDraft';
import ManagerSelect from '@/components/ManagerSelect';
import DeploymentModelChoice, { hasDeploymentModel } from '@/components/DeploymentModelChoice';
import TrApprovalChoice from '@/components/TrApprovalChoice';
import SupportHoursChoice from '@/components/SupportHoursChoice';
import AutoAssignChoice from '@/components/AutoAssignChoice';
import PurchaseOrderFields from '@/components/PurchaseOrderFields';
import SupportHoursConfig from '@/components/SupportHoursConfig';
import ContractServicesConfig from '@/components/ContractServicesConfig';
import { servicesForm, servicesPayload, type ContractServicesValue } from '@/components/contractServices';
import CoverageMeter, { wholeHrs } from '@/components/CoverageMeter';
import { useAuth } from '../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import ScreenHelp from '@/components/ScreenHelp';

interface Pool { allocated: number | null; used: number; left: number | null; unlimited?: boolean }
interface Cov { end: string | null; label: string; pct: number; active: boolean }
interface Support {
  period: 'FULL_AMC' | 'MONTHLY'; carryForward: boolean; allowTicketsAfterHours: boolean; allowExcess: boolean;
  // Per excess hour; null for non-Admins (withheld server-side) or when unset.
  excessRate: number | null;
  toleranceHours?: number | null;
  currentAllocated: number | null; carriedIn: number; currentUsed: number; available: number | null;
}
interface Purchased {
  id: string; productId: string; productName: string; productCode: string; status: string; purchaseDate: string | null; agents: string[];
  warranty: Cov & { months: number }; amc: Cov & { start: string | null; type: 'FREE' | 'PAID'; freeMonths: number; daysLeft: number | null };
  hours: Pool; visits: Pool;
  paidTerms: { months: number | null; monthlyCost: number | null; hoursUnlimited?: boolean; hours: number | null; visits: number | null };
  support?: Support;
  services?: { thirdPartyIntegration: boolean; planRollout: boolean; crApplicable: boolean; crMaxPerMonth: number | null; crMaxHours: number | null };
  // This product's own PO, used on PRODUCT scope where each product carries one.
  poNumber: string | null; poFileUrl: string | null; poFileName: string | null;
  // Modules switched off for this client (the switch in the consultant grid);
  // with every one off the product itself is inactive for them.
  inactiveModuleIds: string[]; activeForClient: boolean;
  /** The whole product switched off for this client (the switch beside its name). */
  switchedOff?: boolean;
  /** Technical assistance categories ticked for this client — only these reach its tickets. */
  techCategories?: string[];
  // The one project manager for this product at this client (stored as productManagerId).
  productManagerId: string | null; productManagerName: string | null;
  // How the client runs the product — offered for S/4HANA only.
  deploymentModel: string | null;
  /** S/4HANA: TRs to production need the client's approval (TR Review). */
  trQaApproval?: boolean;
  trPrdApproval?: boolean;
}
interface Consultant { id: string; userId: string; username: string | null; name?: string | null; productId: string | null; moduleId: string | null; track: string | null; isPrimary?: boolean }
interface CatAgent { user: { id: string; username: string; name?: string | null } }
interface CatModule { id: string; name: string; tracks: string[]; consultants: CatAgent[] }
interface CatProduct { techCategories?: string[]; id: string; name: string; imageUrl?: string | null; consultantMode?: 'PRODUCT' | 'MODULES'; modules: CatModule[]; consultants: CatAgent[] }
interface StaffUser { id: string; username: string; name?: string | null; isActive?: boolean }

const statusCls = (s: string) =>
  s === 'ACTIVE' ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
  : s === 'EXPIRED' ? 'bg-destructive/15 text-destructive border-destructive/30'
  : 'bg-muted text-muted-foreground border-border';

function Num({ label, value, onChange, type = 'number', min, disabled }: { label: string; value: string | number; onChange: (v: string) => void; type?: string; min?: string | number; disabled?: boolean }) {
  return (
    <div className="space-y-1">
      <label className="text-xs text-muted-foreground">{label}</label>
      <Input type={type} min={min ?? (type === 'number' ? 0 : undefined)} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className="h-8" />
    </div>
  );
}

export default function ClientProductPage() {
  const { fmtDate } = useDateFormat();
  const fmt = (d: string | null) => (d ? fmtDate(d) : '—');
  const { companyId, cpId } = useParams<{ companyId: string; cpId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [searchParams] = useSearchParams();

  const { data: company } = useQuery<{ name: string; clientType?: string; contractScope?: 'PRODUCT' | 'CUSTOMER'; autoAssignTickets?: boolean; rights?: { client: boolean; assignProducts: boolean; products: 'all' | string[] } | null }>({ queryKey: ['client', companyId], queryFn: async () => (await api.get(`/api/customer-companies/${companyId}`)).data });
  const { data: products = [] } = useQuery<Purchased[]>({ queryKey: ['client-products', companyId], queryFn: async () => (await api.get(`/api/customer-companies/${companyId}/purchased-products`)).data });
  const { data: consultants = [] } = useQuery<Consultant[]>({ queryKey: ['client-consultants', companyId], queryFn: async () => (await api.get(`/api/customer-companies/${companyId}/consultants`)).data });
  const { data: catalog = [] } = useQuery<CatProduct[]>({ queryKey: ['products'], queryFn: async () => (await api.get('/api/products')).data });
  const { data: staff = [] } = useQuery<StaffUser[]>({ queryKey: ['users'], queryFn: async () => (await api.get('/api/users')).data });

  // This client's technical consultants per Technical Assistance Category.
  const techOn = useTechAssistanceEnabled();
  const techCategories = useTechCategories(techOn);
  const { data: techRows = [] } = useQuery<{ productId: string; category: string; userId: string }[]>({
    queryKey: ['client-tech-consultants', companyId],
    queryFn: async () => (await api.get(`/api/customer-companies/${companyId}/tech-consultants`)).data,
    enabled: techOn,
  });

  const cp = products.find((p) => p.id === cpId);
  const cat = catalog.find((c) => c.id === cp?.productId);
  const productConsultants = consultants.filter((c) => c.productId === cp?.productId);
  // The agent dropdown only offers agents assigned to this product in the Products screen.
  const productAgents = (() => {
    const byId = new Map<string, StaffUser>();
    for (const m of cat?.modules ?? []) for (const a of m.consultants ?? []) byId.set(a.user.id, a.user);
    for (const a of cat?.consultants ?? []) byId.set(a.user.id, a.user);
    return [...byId.values()];
  })();
  // This product's consultants are a draft until their own Save (client request — no auto-save).
  const team = useConsultantDraft({ companyId: companyId!, saved: productConsultants, staff: productAgents, addBody: { productId: cp?.productId } });

  // Warranty is free support, so a new/unsaved coverage starts Unlimited.
  const [terms, setTerms] = useState({ coverageType: 'WARRANTY' as 'WARRANTY' | 'AMC', startDate: '', endDate: '', supportHoursUnlimited: true, supportHours: 0, visits: 0, contractAmount: 0,
    hoursPeriod: 'FULL_AMC' as 'FULL_AMC' | 'MONTHLY', carryForward: false, allowTicketsAfterHours: true, allowExcess: false, excessRate: '' as number | '', toleranceHours: '' as number | '' });
  // Hydrate from the saved coverage once the products query lands. Guarded on a
  // real row, so an in-flight refetch never blanks an already-hydrated form, and
  // keyed on the saved terms rather than the row object: a consultant or module
  // switch click refetches the row, which used to wipe unsaved term edits.
  const termsKey = cp && JSON.stringify([cp.id, cp.amc, cp.hours, cp.visits, cp.paidTerms.monthlyCost, cp.support, cp.services]);
  // Third-party integration, plant roll-out and CR terms — saved with Save terms.
  const [services, setServices] = useState<ContractServicesValue>(servicesForm(null));
  useEffect(() => { if (cp) setServices(servicesForm(cp.services)); }, [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (cp) setTerms({
      coverageType: cp.amc.type === 'FREE' ? 'WARRANTY' : 'AMC',
      startDate: cp.amc.start ? cp.amc.start.slice(0, 10) : '',
      endDate: cp.amc.end ? cp.amc.end.slice(0, 10) : '',
      supportHoursUnlimited: cp.hours.unlimited ?? cp.hours.allocated == null,
      supportHours: cp.hours.allocated ?? 0,
      visits: cp.visits.allocated ?? 0,
      contractAmount: cp.paidTerms.monthlyCost ?? 0,
      hoursPeriod: cp.support?.period ?? 'FULL_AMC',
      carryForward: cp.support?.carryForward ?? false,
      allowTicketsAfterHours: cp.support?.allowTicketsAfterHours ?? true,
      allowExcess: cp.support?.allowExcess ?? false,
      excessRate: cp.support?.excessRate ?? '',
      toleranceHours: cp.support?.toleranceHours ?? '',
    });
  }, [termsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // Switching to warranty preselects Unlimited (free support); AMC keeps the
  // current choice.
  const onCoverage = (v: string) => {
    if (!v) return;
    const coverageType = v as 'WARRANTY' | 'AMC';
    setTerms((t) => ({ ...t, coverageType, supportHoursUnlimited: coverageType === 'WARRANTY' ? true : t.supportHoursUnlimited }));
  };

  const invalidate = () => { qc.invalidateQueries({ queryKey: ['client-products', companyId] }); qc.invalidateQueries({ queryKey: ['client-consultants', companyId] }); };
  const run = async (p: Promise<unknown>, ok?: string) => { try { await p; invalidate(); if (ok) toast.success(ok); } catch (e: any) { toast.error(e.response?.data?.message || 'Error'); } };

  // Auto-assignment belongs to the CLIENT, not this product — it gates routing
  // whatever the contractScope is. So it writes through PATCH :id rather than
  // this page's Save terms (which writes a CustomerCompanyProduct row and has
  // nowhere to put it), and invalidates the shared ['client', id] key the client
  // page reads too.
  const setAutoAssign = (autoAssignTickets: boolean) => {
    if (!company) return;
    run(
      api.patch(`/api/customer-companies/${companyId}`, { autoAssignTickets })
        .then(() => qc.invalidateQueries({ queryKey: ['client', companyId] })),
      autoAssignTickets ? 'Tickets will be auto-assigned' : 'Tickets will be assigned manually',
    );
  };

  const saveTerms = () => {
    if (terms.startDate && terms.endDate && terms.endDate <= terms.startDate) { toast.error('End date must be after the start date'); return; }
    if (!terms.supportHoursUnlimited && Number(terms.supportHours) <= 0) { toast.error('Enter support hours greater than 0, or choose Unlimited'); return; }
    run(api.patch(`/api/customer-companies/purchased-products/${cpId}`, {
      coverageType: terms.coverageType,
      startDate: terms.startDate || undefined,
      endDate: terms.endDate || undefined,
      // Unlimited carries no allocation at all.
      supportHoursUnlimited: terms.supportHoursUnlimited,
      ...(terms.supportHoursUnlimited ? {} : { supportHours: Number(terms.supportHours) }),
      visits: Number(terms.visits),
      ...(terms.coverageType === 'AMC' ? { contractAmount: Number(terms.contractAmount) } : {}),
      // Support-hours config; a cleared rate goes as an explicit null.
      hoursPeriod: terms.hoursPeriod,
      carryForward: terms.hoursPeriod === 'MONTHLY' && terms.carryForward,
      allowTicketsAfterHours: terms.allowTicketsAfterHours,
      allowExcess: terms.allowExcess,
      excessRate: terms.excessRate === '' ? null : Number(terms.excessRate),
      toleranceHours: terms.toleranceHours === '' ? null : Number(terms.toleranceHours),
      ...servicesPayload(services),
    }), 'Terms saved');
  };

  // Consultants reach this screen read-only. An Admin, the client's account
  // manager and this product's project manager edit it (client request; the API
  // enforces the same rule, client-rights.ts).
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const rights = company?.rights;
  const canEdit = isAdmin || rights?.products === 'all' || (!!cpId && Array.isArray(rights?.products) && rights.products.includes(cpId));
  // Removing the product — the Admin's and the account manager's.
  const mayRemove = isAdmin || !!rights?.assignProducts;
  // A Manager assigns this product's consultants and technical assistance too (client request).
  const assigns = canEdit || !!user?.roles.includes('Manager');
  const [renewOpen, setRenewOpen] = useState(false);
  const [confirmOff, setConfirmOff] = useState(false);
  const [renew, setRenew] = useState({ months: 12, amcMonthlyCost: 0 });
  const doRenew = useMutation({
    mutationFn: () => api.post(`/api/customer-companies/purchased-products/${cpId}/renew`, { months: renew.months, amcMonthlyCost: renew.amcMonthlyCost }),
    onSuccess: () => { invalidate(); setRenewOpen(false); toast.success('AMC renewed'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error'),
  });
  const doRemove = () => run(api.delete(`/api/customer-companies/purchased-products/${cpId}`), 'Product removed').then(() => navigate(`/admin/clients/${companyId}`));


  const setProductManager = (userId: string | null) =>
    run(api.patch(`/api/customer-companies/purchased-products/${cpId}/manager`, { userId }),
      userId ? 'Project manager assigned' : 'Project manager removed');
  const setDeploymentModel = (model: string) =>
    run(api.patch(`/api/customer-companies/purchased-products/${cpId}/deployment-model`, { model }), 'Deployment model saved');
  const setTrApproval = (stage: 'QA' | 'PRD', required: boolean) => {
    const step = stage === 'QA' ? 'QA' : 'production';
    return run(api.patch(`/api/customer-companies/purchased-products/${cpId}/tr-approval`, { stage, required }),
      required ? `TRs now need customer approval before ${step}` : `TRs go to ${step} without customer approval`);
  };
  const setModuleActive = (moduleId: string, isActive: boolean) =>
    run(api.patch(`/api/customer-companies/purchased-products/${cpId}/modules/${moduleId}`, { isActive }),
      isActive ? 'Module activated for this client' : 'Module deactivated for this client');
  // The whole product on or off for this client (client request). Off keeps the
  // module choices underneath, so on restores exactly the modules that were on.
  const setProductActive = (isActive: boolean) =>
    run(api.patch(`/api/customer-companies/purchased-products/${cpId}/active`, { isActive }),
      isActive ? 'Product switched on for this client' : 'Product switched off for this client');

  if (!cp) return <p className="text-muted-foreground">Loading…</p>;
  // On a shared customer contract, per-product coverage/terms don't apply — the
  // product page is only for its consultants. Driven by the saved scope, or by
  // navigating here from the customer-contract view (?view=consultants).
  // An Implementation client has no AMC at all, so it gets the same consultants-only page.
  const impl = isServicesOnly(company?.clientType);
  const showDeployment = hasDeploymentModel(cp.productName);
  const customerScoped = impl || company?.contractScope === 'CUSTOMER' || searchParams.get('view') === 'consultants';
  // Support-hours meter figures: MONTHLY reads this month's ledger, else the whole-term pool.
  const monthlyHrs = cp.support?.period === 'MONTHLY' && !cp.hours.unlimited;
  const hAlloc = monthlyHrs ? (cp.support!.currentAllocated ?? 0) + cp.support!.carriedIn : cp.hours.allocated;
  const hUsed = monthlyHrs ? cp.support!.currentUsed : cp.hours.used;
  const hLeft = monthlyHrs ? cp.support!.available : cp.hours.left;
  const hUnlimited = monthlyHrs ? false : !!cp.hours.unlimited;
  // Every module switched off for this client while the contract is live.
  const productOff = cp.status === 'ACTIVE' && !cp.activeForClient;

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" onClick={() => navigate(`/admin/clients/${companyId}`)} className="mb-3 -ml-2">
          <ArrowLeft className="size-4" /> {company?.name ?? 'Client'} — products
        </Button>
        <ScreenHelp />
      </div>

      {/* Header */}
      <div className="mb-6 flex flex-wrap items-center gap-4">
        <ProductIcon imageUrl={cat?.imageUrl} className="size-14" />
        <div className="flex-1">
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-foreground">{cp.productName}</h1>
            {/* The product's on/off for this client (client request). Its coverage
                status keeps a pill of its own only once it is no longer active
                (expired / terminated). */}
            <label className={`flex shrink-0 items-center gap-2 rounded-full border bg-card px-3 py-1 text-sm ${canEdit ? 'cursor-pointer' : ''}`}
              title={!cp.activeForClient
                ? cp.switchedOff
                  ? 'Inactive — switch on to let this client raise tickets on it again (the modules that were on come back on)'
                  : 'Inactive — every module is switched off; switch on to turn them all back on'
                : 'Active — switch off to stop this client raising new tickets and change requests on it'}>
              <Switch checked={cp.activeForClient} disabled={!canEdit}
                onCheckedChange={(on) => { if (on) setProductActive(true); else setConfirmOff(true); }} />
              <span className={cp.activeForClient ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'font-medium text-muted-foreground'}>
                {cp.activeForClient ? 'Active' : 'Inactive'}
              </span>
            </label>
            {cp.status !== 'ACTIVE' && (
              <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${statusCls(cp.status)}`}>{cp.status.toLowerCase()}</span>
            )}
            {impl && <span title={`${clientTypeLabel(company?.clientType)} client — no AMC`} className="rounded-full border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-xs font-semibold text-violet-700 dark:text-violet-300">{clientTypeLabel(company?.clientType)}</span>}
          </div>
          {productOff && <div className="text-sm text-muted-foreground">
            {cp.switchedOff
              ? "This product is switched off for this client, so they can't raise new tickets or change requests on it."
              : "Every module is switched off for this client, so they can't raise tickets on this product. Switch a module back on below to make it active again."}
          </div>}
          {!impl && <div className="text-sm text-muted-foreground">Purchased {fmt(cp.purchaseDate)}</div>}
          <div className="mt-2">
            <ManagerSelect label="Project manager" value={cp.productManagerId} valueName={cp.productManagerName}
              staff={staff} readOnly={!isAdmin} onChange={setProductManager} />
          </div>
          {/* Without a Terms card (shared contract / services-only client) the
              deployment model sits up here instead. */}
          {showDeployment && customerScoped && (
            <DeploymentModelChoice className="mt-2" required value={cp.deploymentModel} disabled={!canEdit} onChange={setDeploymentModel} />
          )}
          {showDeployment && customerScoped && (
            <TrApprovalChoice className="mt-2" qa={cp.trQaApproval ?? true} prd={cp.trPrdApproval ?? true} disabled={!canEdit} onChange={setTrApproval} />
          )}
        </div>
        <div className="flex gap-2">
          {!customerScoped && canEdit && (
            <Button variant="outline" disabled={cp.amc.active && (cp.amc.daysLeft ?? 0) > 30}
              title={cp.amc.active && (cp.amc.daysLeft ?? 0) > 30 ? 'Available within 30 days of expiry' : undefined}
              onClick={() => { setRenew({ months: cp.paidTerms.months ?? 12, amcMonthlyCost: cp.paidTerms.monthlyCost ?? 0 }); setRenewOpen(true); }}>
              <RefreshCw className="size-4" /> Renew AMC
            </Button>
          )}
          {mayRemove && (
            <Button variant="outline" className="text-destructive hover:text-destructive" onClick={doRemove}><Trash2 className="size-4" /> Remove</Button>
          )}
        </div>
      </div>

      {!customerScoped && (
      <div className="space-y-6">
        {/* Coverage — one timeline: Warranty (free) → AMC (paid). The three meters
            run across the top so the terms and their settings can sit side by
            side beneath them. */}
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-foreground">Coverage</h2>
          <div className="grid gap-3 md:grid-cols-3">
            <CoverageMeter
              icon={cp.amc.type === 'FREE' ? <ShieldCheck className="size-4" /> : <Wrench className="size-4" />}
              title={cp.amc.type === 'FREE' ? 'Warranty (free)' : 'AMC (paid)'}
              subtitle={`ends ${fmt(cp.amc.end)}`} pct={cp.amc.pct} active={cp.amc.active}
              right={cp.amc.active ? cp.amc.label + ' left' : 'Ended'} />
            <CoverageMeter icon={<Clock className="size-4" />} title={monthlyHrs ? 'Support hours (this month)' : 'Support hours'}
              subtitle={hUnlimited ? `Unlimited — ${wholeHrs(hUsed)} spent` : hAlloc == null ? 'Not included' : `${wholeHrs(hLeft)} of ${wholeHrs(hAlloc)} left${monthlyHrs ? ' this month' : ''}`}
              pct={hAlloc ? Math.round((hUsed / hAlloc) * 100) : 0}
              active={hUnlimited || (hLeft ?? 0) > 0} right={hUnlimited ? 'Unlimited' : ''} />
            <CoverageMeter icon={<MapPin className="size-4" />} title="Site visits (this month)" subtitle={cp.visits.allocated == null ? 'Not included' : `${cp.visits.left} of ${cp.visits.allocated} left this month`} pct={cp.visits.allocated ? Math.round((cp.visits.used / cp.visits.allocated) * 100) : 0} active={(cp.visits.left ?? 0) > 0} right="" />
          </div>
        </section>

        {/* What was agreed (left) and how the hours are governed (right), as two
            cards of equal height — `items-stretch` + `h-full`, with Save terms
            pinned to the left card's floor by `mt-auto` so both columns end on
            the same line instead of leaving a band under the shorter one.
            Every staff member reads this; only an Admin writes it. */}
        <div className="grid items-stretch gap-4 lg:grid-cols-2">
          <section className="flex h-full flex-col gap-3 rounded-lg border bg-card p-4">
            <h2 className="text-base font-semibold text-foreground">Terms</h2>
            <RadioGroup value={terms.coverageType} onValueChange={onCoverage} disabled={!canEdit} className="flex gap-5">
              <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="WARRANTY" /> Under warranty <span className="text-xs text-muted-foreground">(free)</span></label>
              <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="AMC" /> Under AMC <span className="text-xs text-muted-foreground">(paid)</span></label>
            </RadioGroup>
            {/* Not a term: saves on pick, like Ticket auto assignment below.
                Sits above Support hours (client request). */}
            {showDeployment && (
              <DeploymentModelChoice required value={cp.deploymentModel} disabled={!canEdit} onChange={setDeploymentModel} />
            )}
            {showDeployment && (
              <TrApprovalChoice qa={cp.trQaApproval ?? true} prd={cp.trPrdApproval ?? true} disabled={!canEdit} onChange={setTrApproval} />
            )}
            <SupportHoursChoice unlimited={terms.supportHoursUnlimited} disabled={!canEdit} onChange={(u) => setTerms({ ...terms, supportHoursUnlimited: u })} />
            <div className="grid grid-cols-2 gap-2">
              <Num label="Start date" type="date" disabled={!canEdit} value={terms.startDate} onChange={(v) => setTerms({ ...terms, startDate: v })} />
              <Num label="End date" type="date" min={terms.startDate || undefined} disabled={!canEdit} value={terms.endDate} onChange={(v) => setTerms({ ...terms, endDate: v })} />
              {!terms.supportHoursUnlimited && (
                <Num label={terms.hoursPeriod === 'MONTHLY' ? 'Support hours / month' : 'Support hours (for the term)'} min={1} disabled={!canEdit} value={terms.supportHours} onChange={(v) => setTerms({ ...terms, supportHours: Number(v) })} />
              )}
              <Num label="No. of visits / month" disabled={!canEdit} value={terms.visits} onChange={(v) => setTerms({ ...terms, visits: Number(v) })} />
              {/* What the client pays is withheld from non-Admins server-side — it
                  arrives null, so don't render an empty box for it. */}
              {canEdit && terms.coverageType === 'AMC' && (
                <Num label="Contract amount" value={terms.contractAmount} onChange={(v) => setTerms({ ...terms, contractAmount: Number(v) })} />
              )}
            </div>
            {/* This product's own purchase order. The client is on PRODUCT scope
                here, so each product carries its own PO and invoice; a shared
                customer contract keeps one pair on the client screen instead. */}
            <PurchaseOrderFields
              baseUrl={`/api/customer-companies/purchased-products/${cpId}`}
              poNumber={cp.poNumber}
              fileUrl={cp.poFileUrl}
              fileName={cp.poFileName}
              readOnly={!canEdit}
              invalidate={[['client-products', companyId!]]}
            />
            {/* A client-level switch, so it saves on click rather than with the
                terms below — see setAutoAssign. */}
            <AutoAssignChoice
              value={company?.autoAssignTickets ?? false}
              disabled={!canEdit || !company}
              onChange={setAutoAssign} />
            {canEdit && (
              <div className="mt-auto flex justify-end pt-2">
                <Button size="sm" onClick={saveTerms}>Save terms</Button>
              </div>
            )}
          </section>

          <section className="flex h-full flex-col gap-3 rounded-lg border bg-card p-4">
            <h2 className="text-base font-semibold text-foreground">Support hours settings</h2>
            {terms.supportHoursUnlimited ? (
              <p className="rounded-lg border bg-muted/20 p-3 text-sm text-muted-foreground">
                Support hours are Unlimited — there is no allowance to count, cap or carry forward.
              </p>
            ) : (
              <SupportHoursConfig
                value={{ hoursPeriod: terms.hoursPeriod, carryForward: terms.carryForward, allowTicketsAfterHours: terms.allowTicketsAfterHours, allowExcess: terms.allowExcess, excessRate: terms.excessRate, toleranceHours: terms.toleranceHours }}
                // Saved with the rest of the terms by Save terms.
                onChange={(patch) => setTerms((t) => ({ ...t, ...patch }))}
                live={cp.support ?? null}
                readOnly={!canEdit}
                showRate={canEdit} />
            )}
            {/* What else the contract covers. Outside the Unlimited branch above on
                purpose: it has nothing to do with how hours are counted. */}
            <div className="mt-1 border-t pt-3">
              <h3 className="text-sm font-semibold text-foreground">Contract services</h3>
              <ContractServicesConfig value={services} readOnly={!canEdit}
                onChange={(patch) => setServices((s) => ({ ...s, ...patch }))} />
            </div>
            {/* The same Save as the Terms card (client request) — this card saves with it. */}
            {canEdit && (
              <div className="mt-auto flex justify-end pt-2">
                <Button size="sm" onClick={saveTerms}>Save terms</Button>
              </div>
            )}
          </section>
        </div>
      </div>
      )}

      {/* Consultants — full-width grid of Module × Technical / Functional / Others */}
      <section className={customerScoped ? 'space-y-3' : 'mt-8 space-y-3'}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-1.5 text-base font-semibold text-foreground">
            <Users className="size-4" /> Consultants for this product
            {/* The how-to lives in a hover hint beside the title (client request). */}
            <span className="cursor-help text-muted-foreground" title="Route this client's tickets per module and track. Type a name to assign. Empty cells fall back to the module's default routing. The switch beside a module makes it active or inactive for this client — an inactive module can't be picked on their new tickets.">
              <Info className="size-4" />
            </span>
          </h2>
          {assigns && <ConsultantSaveBar draft={team} />}
        </div>
        {/* Rows follow the product's "Assign consultants" mode: one per module, or a
            single whole-product row (client request — never both). */}
        <ConsultantGrid modules={cat?.consultantMode === 'PRODUCT' ? [] : cat?.modules ?? []} consultants={team.consultants} staff={productAgents} onAdd={team.onAdd} onRemove={team.onRemove} onPrimary={team.onPrimary} readOnly={!assigns} toggleReadOnly={!canEdit}
          inactiveModuleIds={cp.inactiveModuleIds} onToggleModule={setModuleActive} productSwitchedOff={!!cp.switchedOff}
          // The row's primary Functional consultant takes its tickets — say so on hover.
          headOf={techOn ? (moduleName) => `Functional head of ${[cat?.name, moduleName].filter(Boolean).join(' ')}` : undefined} />
      </section>

      {techOn && (
        <section className="mt-8 space-y-3">
          <h2 className="flex items-center gap-1.5 text-base font-semibold text-foreground">
            Technical assistance categories
            <span className="cursor-help text-muted-foreground" title="Tick the categories this client gets — only those are offered on their tickets. For the whole product, whatever its modules. A ticked category left empty uses the product’s own technical consultants.">
              <Info className="size-4" />
            </span>
          </h2>
          <TechConsultantsEditor
            selectable
            offLabel="Not offered to this client"
            categories={techCategories.filter((c) => cat?.techCategories?.includes(c.value))}
            saved={(cp.techCategories ?? [])
              .filter((category) => cat?.techCategories?.includes(category))
              .map<TechAssignment>((category) => ({
                category,
                userIds: techRows.filter((r) => r.productId === cp.productId && r.category === category).map((r) => r.userId),
              }))}
            staff={staff}
            readOnly={!assigns}
            emptyHint="No technical assistance category applies to this product — set them on the product screen."
            onSave={async (next) => {
              await api.put(`/api/customer-companies/${companyId}/tech-consultants`, { productId: cp.productId, categories: next });
              await Promise.all([
                qc.invalidateQueries({ queryKey: ['client-tech-consultants', companyId] }),
                qc.invalidateQueries({ queryKey: ['client-products', companyId] }),
              ]);
            }}
          />
        </section>
      )}

      <Dialog open={confirmOff} onOpenChange={setConfirmOff}>
        <DialogContent>
          <DialogHeader><DialogTitle>Switch {cp.productName} off for {company?.name ?? 'this client'}?</DialogTitle></DialogHeader>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>The client <strong className="text-foreground">can't raise new tickets or change requests</strong> on this
              product, and every one of its modules reads as off. Tickets and change requests already raised carry on.</p>
            <p>Switching it back on restores exactly the modules that are on now.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOff(false)}>Cancel</Button>
            <Button variant="destructive" onClick={() => { setConfirmOff(false); setProductActive(false); }}>Switch off</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={renewOpen} onOpenChange={setRenewOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>Renew AMC — {cp.productName}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">Starts a paid AMC period from today and refreshes the hours/visits pool.</p>
          <div className="grid grid-cols-2 gap-3">
            <Num label="Months" value={renew.months} onChange={(v) => setRenew({ ...renew, months: Number(v) })} />
            <Num label="₹/month" value={renew.amcMonthlyCost} onChange={(v) => setRenew({ ...renew, amcMonthlyCost: Number(v) })} />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenewOpen(false)}>Cancel</Button>
            <Button disabled={doRenew.isPending} onClick={() => doRenew.mutate()}>Renew</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
