import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import FreshOnNavigate from '@/lib/FreshOnNavigate';
import { listUrl, useOnChange, useSyncListParams } from '@/lib/listState';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Plus, Pencil, Trash2, Building2, Boxes, Search, Upload, ShieldCheck, Unlink,
  FileText, MessageSquare, CircleDot, ChevronLeft, ChevronRight,
  Layers, UserRound, Users, ArrowRight, MapPin, ChevronDown } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { CLIENT_TYPE_OPTIONS, clientTypeLabel, isServicesOnly, type ClientType } from '@/lib/clientType';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import CompanyLogo from '@/components/CompanyLogo';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useAuth } from '../context/AuthContext';
import ImportExportBar from '@/components/ImportExportBar';
import { Combobox } from '@/components/ui/combobox';
import WelcomeEmailsButton from './clients/WelcomeEmailsButton';
import ClientLocationsEditor from './clients/ClientLocationsEditor';
import { InfoTip } from './change-requests/detail/section';
import { locationsKey, locationsProblem, toPayload, toRows, type LocationRow, type SavedLocation } from './clients/clientLocations';
import type { ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import ScreenHelp from '@/components/ScreenHelp';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuCheckboxItem } from '@/components/ui/dropdown-menu';

/**
 * A column heading: its icon, then its label. Muted and small, so the headings
 * read as chrome and the values below them carry the weight. Mirrors the task
 * grid on the ticket detail screen.
 */
function HeadLabel({ icon: Icon, children, className = '' }: {
  icon: LucideIcon; children: ReactNode; className?: string;
}) {
  return (
    <span className={`flex items-center gap-1.5 text-xs font-semibold text-muted-foreground ${className}`}>
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

/**
 * The client list's columns and their starting widths (px). Every data column
 * can be widened or narrowed by dragging its right border (client request);
 * Actions takes whatever is left. Widths are kept per browser.
 */
const COLUMNS = ['client', 'type', 'tickets', 'status'] as const;
type ColumnKey = (typeof COLUMNS)[number];
/**
 * The starting widths, as shares of the table (client's chosen layout): a
 * column takes a px width only once it has been dragged.
 */
const DEFAULT_SHARES: Record<ColumnKey, string> = { client: '49.5%', type: '16.8%', tickets: '9.4%', status: '10.3%' };
const MIN_WIDTH = 80;
const ACTIONS_WIDTH = 130;
const WIDTHS_KEY = 'clients-list-column-widths';

function useColumnWidths() {
  const [widths, setWidths] = useState<Partial<Record<ColumnKey, number>>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? '{}') as Partial<Record<ColumnKey, unknown>>;
      const out: Partial<Record<ColumnKey, number>> = {};
      for (const k of COLUMNS) if (typeof saved[k] === 'number' && saved[k] >= MIN_WIDTH) out[k] = saved[k] as number;
      return out;
    } catch { return {}; }
  });
  useEffect(() => { localStorage.setItem(WIDTHS_KEY, JSON.stringify(widths)); }, [widths]);

  /** Drag from a heading's right border: the column follows the pointer. */
  const startResize = (key: ColumnKey) => (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    // A column still on its default share starts from the width it is drawn at.
    const startWidth = widths[key] ?? (e.currentTarget.parentElement?.getBoundingClientRect().width ?? MIN_WIDTH);
    const move = (ev: PointerEvent) => {
      const next = Math.max(MIN_WIDTH, Math.round(startWidth + ev.clientX - startX));
      setWidths((w) => (w[key] === next ? w : { ...w, [key]: next }));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  /** Double-click a border to put that column back to its starting width. */
  const resetWidth = (key: ColumnKey) => setWidths((w) => { const next = { ...w }; delete next[key]; return next; });
  /** The heading's width: the dragged px, else the default share. */
  const widthOf = (key: ColumnKey) => widths[key] ?? DEFAULT_SHARES[key];
  /** Past the screen only once dragged wider than it. */
  const minTableWidth = COLUMNS.reduce((n, k) => n + (widths[k] ?? MIN_WIDTH), ACTIONS_WIDTH);
  return { widthOf, minTableWidth, startResize, resetWidth };
}

/** The grab strip over a heading's right border. */
function ResizeHandle({ onPointerDown, onReset }: {
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void; onReset: () => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      title="Drag to resize · double-click to reset"
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onClick={(e) => e.stopPropagation()}
      className="absolute -right-1 top-0 z-10 h-full w-2 cursor-col-resize select-none hover:bg-primary/30 active:bg-primary/50"
    />
  );
}

interface Company {
  id: string;
  name: string;
  code?: string | null;
  /** Auto-generated client id (CC-000001); set by the server on create, never edited. */
  companyCode?: string | null;
  contactEmail?: string | null;
  contactPerson?: string | null;
  contactNumber?: string | null;
  region?: string | null;
  accountManagerName?: string | null;
  accountManagerId?: string | null;
  /** The viewer may edit it — an Admin, its account manager, or a project manager of one of its products. */
  canEdit?: boolean;
  /** The client's products — the list's Product filter reads them. */
  products?: { id: string; name: string }[];
  logoUrl?: string | null;
  status: string;
  maxContacts: number;
  ticketCount: number;
  contractScope?: 'PRODUCT' | 'CUSTOMER';
  clientType?: ClientType;
}
interface Contact { id: string; username: string; name?: string | null; email: string; isActive: boolean; isAdmin: boolean; }
interface AdminUser { id: string; username: string; name?: string | null; email: string; }

/**
 * The client's one customer admin, as the form holds it: a new login to create,
 * or an existing unlinked CustomerAdmin to link. Required on New Client.
 */
interface AdminInput { mode: 'new' | 'link'; username: string; email: string; password: string; userId: string; }
const emptyAdmin: AdminInput = { mode: 'new', username: '', email: '', password: '', userId: '' };

const adminValid = (a: AdminInput) =>
  a.password.length >= 6 && (a.mode === 'link' ? !!a.userId : !!(a.username.trim() && a.email.trim()));

const displayName = (u: { name?: string | null; username: string }) => u.name?.trim() || u.username;

const MAX_LOGO_BYTES = 2 * 1024 * 1024;

const empty = {
  name: '', code: '', companyCode: '', contactEmail: '', contactPerson: '', contactNumber: '', region: '', maxContacts: 5,
  // Required on New Client and deliberately not preselected: what the client
  // bought decides which screens they get, so the admin has to say.
  clientType: '' as ClientType | '',
};

/** The list's Type pill: what the client bought and, for AMC, which coverage model. */
// The Region filter's entry for clients with no region.
const NO_REGION = '__none__';

/**
 * The Region filter: a checkbox per region, several at once, nothing ticked =
 * all — the Tickets list's filter, copied (per-page widgets stay per page).
 */
function RegionFilter({ options, selected, onChange }: {
  options: { value: string; label: string }[];
  selected: string[];
  onChange: (value: string[]) => void;
}) {
  const label = selected.length === 0 ? 'All regions'
    : selected.length === 1 ? (options.find((o) => o.value === selected[0])?.label ?? selected[0])
      : `${selected.length} regions`;
  const toggle = (v: string) => onChange(selected.includes(v) ? selected.filter((x) => x !== v) : [...selected, v]);
  const keepOpen = (e: Event) => e.preventDefault();
  const [query, setQuery] = useState('');
  const shown = query.trim() ? options.filter((o) => o.label.toLowerCase().includes(query.trim().toLowerCase())) : options;
  return (
    <DropdownMenu onOpenChange={(open) => { if (!open) setQuery(''); }}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Filter by region"
          title={selected.length > 1 ? selected.map((v) => options.find((o) => o.value === v)?.label ?? v).join(', ') : undefined}
          className="flex h-9 w-44 items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-sm shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-(--radix-dropdown-menu-trigger-width)">
        <div className="p-1">
          {/* Keys stay in the box — the menu's own typeahead would take them. */}
          <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()} placeholder="Search regions…" className="h-8" />
        </div>
        <DropdownMenuCheckboxItem boxed checked={selected.length === 0} onSelect={keepOpen} onCheckedChange={() => onChange([])}>
          All regions
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        {/* Six rows, then it scrolls. */}
        <div className="max-h-48 overflow-y-auto">
          {shown.map((o) => (
            <DropdownMenuCheckboxItem key={o.value} boxed checked={selected.includes(o.value)} onSelect={keepOpen} onCheckedChange={() => toggle(o.value)}>
              {o.label}
            </DropdownMenuCheckboxItem>
          ))}
        </div>
        {shown.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">No regions match</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function typePill(c: Company) {
  if (isServicesOnly(c.clientType)) {
    const label = clientTypeLabel(c.clientType);
    return { label, title: `${label} — services only, no AMC`, cls: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300' };
  }
  return c.contractScope === 'CUSTOMER'
    ? { label: 'AMC · One contract', title: 'AMC — one shared contract covering every product', cls: 'border-primary/30 bg-primary/10 text-primary' }
    : { label: 'AMC · Per product', title: 'AMC — each product carries its own warranty/AMC coverage', cls: 'border-primary/30 bg-primary/10 text-primary' };
}

/**
 * A titled card on the New / Edit Client page: icon, heading and a one-line
 * description in a tinted header, the fields below it.
 */
function FormSection({ icon: Icon, title, description, children }: {
  icon: LucideIcon; title: ReactNode; description?: ReactNode; children: ReactNode;
}) {
  return (
    <section className="overflow-hidden rounded-xl border bg-card shadow-xs">
      <header className="flex items-center gap-3 border-b bg-muted/30 px-5 py-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-foreground">{title}</h2>
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
        </div>
      </header>
      <div className="space-y-4 p-5">{children}</div>
    </section>
  );
}

/**
 * A group heading inside a FormSection: small icon and label, an optional
 * one-line description. Spacing alone separates the groups — no divider lines
 * (client request).
 */
function SubHeading({ icon: Icon, required, description, hint, children }: {
  icon: LucideIcon; required?: boolean; description?: ReactNode; hint?: string; children: ReactNode;
}) {
  return (
    <div className="pt-2 first:pt-0">
      <div className="flex items-center gap-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        <Icon className="size-3.5" />
        {children}{required && <span className="-ml-1.5 text-destructive">*</span>}
        {hint && <InfoTip hint={hint} />}
      </div>
      {description && <p className="mt-1 text-xs text-muted-foreground">{description}</p>}
    </div>
  );
}

/** A labelled form field: label (with a required star), control, optional hint. */
function Field({ label, required, hint, children, className = '' }: {
  label: ReactNode; required?: boolean; hint?: ReactNode; children: ReactNode; className?: string;
}) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <label className="text-sm font-medium text-foreground">
        {label}{required && <span className="ml-0.5 text-destructive">*</span>}
      </label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * `createPage` renders the New Client full page (/admin/customer-companies/new),
 * `editPage` the Edit Client page (/admin/customer-companies/:companyId/edit);
 * neither renders the list. Both share one form, so they can never drift apart.
 */
// The list's search, filters and page live in the address (useSyncListParams),
// so coming back from a client restores them; the menu item starts afresh.
export default function CustomerCompaniesPage(props: { createPage?: boolean; editPage?: boolean }) {
  return <FreshOnNavigate><CustomerCompanies {...props} /></FreshOnNavigate>;
}

function CustomerCompanies({ createPage = false, editPage = false }: { createPage?: boolean; editPage?: boolean }) {
  const [searchParams] = useSearchParams();
  const param = (k: string, fallback: string) => searchParams.get(k) || fallback;
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  const { widthOf, minTableWidth, startResize, resetWidth } = useColumnWidths();
  const qc = useQueryClient();
  const { companyId: editId } = useParams<{ companyId?: string }>();
  const formPage = createPage || editPage;
  const [form, setForm] = useState<typeof empty>(empty);
  // The client's locations (client request) — a draft saved with the page's Save.
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const savedLocations = useRef('[]');
  const [admin, setAdmin] = useState<AdminInput>(emptyAdmin);
  const [q, setQ] = useState(() => param('q', ''));
  const [typeFilter, setTypeFilter] = useState<'all' | ClientType>(() => param('type', 'all') as 'all' | ClientType);
  // The list's other filters (client request): account manager (Admins only),
  // status and product. 'none' = clients with no account manager / no product.
  const [managerFilter, setManagerFilter] = useState(() => param('manager', 'all'));
  const [statusFilter, setStatusFilter] = useState<'all' | 'ACTIVE' | 'INACTIVE'>(() => {
    const v = param('status', 'all');
    return v === 'ACTIVE' || v === 'INACTIVE' ? v : 'all';
  });
  const [productFilter, setProductFilter] = useState(() => param('product', 'all'));
  // Region, as on the Tickets list: the client's free-text region, offered
  // exactly as typed, several at once; empty = all.
  const [regionFilter, setRegionFilter] = useState<string[]>(() => searchParams.getAll('region').filter(Boolean));
  // A client-type change on Edit waits here for its confirmation: going to
  // Implementation clears every AMC term, so it is never applied on Save alone.
  const [confirmType, setConfirmType] = useState<ClientType | null>(null);
  // A new client has no id yet, so its logo is held here and uploaded once the
  // company exists. `pendingPreview` is an object URL we must revoke.
  const [pendingLogo, setPendingLogo] = useState<File | null>(null);
  const [pendingPreview, setPendingPreview] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();

  const { data: companies = [], isLoading, isSuccess: companiesLoaded } = useQuery<Company[]>({
    queryKey: ['customer-companies'],
    queryFn: async () => (await api.get('/api/customer-companies')).data,
  });
  const invalidate = () => qc.invalidateQueries({ queryKey: ['customer-companies'] });

  // Each filter offers only what the list holds, A–Z.
  const managerOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of companies) if (c.accountManagerId) seen.set(c.accountManagerId, c.accountManagerName ?? '');
    return [
      { value: 'all', label: 'Account managers' },
      { value: 'none', label: 'No account manager' },
      ...[...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label)),
    ];
  }, [companies]);
  const productOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of companies) for (const p of c.products ?? []) seen.set(p.id, p.name);
    return [...seen].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
  }, [companies]);

  // Every region the clients carry, A–Z, then "No region" for clients with none.
  const regionOptions = useMemo(() => {
    const found = Array.from(new Set(companies.map((c) => c.region?.trim()).filter((r): r is string => !!r)))
      .sort((a, b) => a.localeCompare(b));
    const opts = found.map((r) => ({ value: r, label: r }));
    return companies.some((c) => !c.region?.trim()) ? [...opts, { value: NO_REGION, label: 'No region' }] : opts;
  }, [companies]);

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase();
    const managerOn = isAdmin && managerFilter !== 'all';
    return companies.filter((c) =>
      (typeFilter === 'all' || (c.clientType ?? 'AMC') === typeFilter)
      && (!managerOn || (managerFilter === 'none' ? !c.accountManagerId : c.accountManagerId === managerFilter))
      && (statusFilter === 'all' || c.status === statusFilter)
      && (!regionFilter.length || regionFilter.includes(c.region?.trim() || NO_REGION))
      && (productFilter === 'all'
        || (productFilter === 'none' ? !(c.products ?? []).length : (c.products ?? []).some((p) => p.id === productFilter)))
      && (!term || c.name.toLowerCase().includes(term) || (c.code ?? '').toLowerCase().includes(term) || (c.companyCode ?? '').toLowerCase().includes(term)))
      // A–Z ignoring case (client request) — the server's order put every
      // capitalised name ahead of a lowercase one.
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  }, [companies, q, typeFilter, isAdmin, managerFilter, statusFilter, productFilter, regionFilter]);

  // Client-side paging (the whole list is one query). The page in play is clamped,
  // since narrowing the filters can leave it past the end, and every filter or
  // page-size change returns to the first page.
  const [page, setPage] = useState(() => Math.max(1, Number(param('page', '1')) || 1));
  const [pageSize, setPageSize] = useState(() => {
    const n = Number(param('size', '5'));
    return [5, 10, 25, 50, 100].includes(n) ? n : 5;
  });
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pageNow = Math.min(page, pageCount);
  const pageStart = (pageNow - 1) * pageSize;
  const paged = filtered.slice(pageStart, pageStart + pageSize);
  useOnChange(JSON.stringify([q, typeFilter, managerFilter, statusFilter, productFilter, regionFilter, pageSize]), () => setPage(1));
  useSyncListParams(
    { q: q.trim() ? q : '', type: typeFilter, manager: managerFilter, status: statusFilter, product: productFilter, region: regionFilter, page: pageNow, size: pageSize },
    { type: 'all', manager: 'all', status: 'all', product: 'all', page: 1, size: 5 },
    !formPage,
  );

  // The edited client, read from the list query so the logo refreshes after upload.
  const editing = editPage ? companies.find((c) => c.id === editId) ?? null : null;
  const current = editing;

  // Hydrate the Edit form once per client — never again on a refetch, which
  // would throw away whatever the admin has typed.
  const hydratedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!editing || hydratedFor.current === editing.id) return;
    hydratedFor.current = editing.id;
    setForm({
      ...empty, name: editing.name, code: editing.code ?? '', companyCode: editing.companyCode ?? '', contactEmail: editing.contactEmail ?? '',
      contactPerson: editing.contactPerson ?? '', contactNumber: editing.contactNumber ?? '', region: editing.region ?? '', maxContacts: editing.maxContacts,
      clientType: editing.clientType ?? 'AMC',
    });
  }, [editing]);

  // The edited client's locations, hydrated once per client like the form.
  const { data: storedLocations, isSuccess: locationsLoaded } = useQuery<SavedLocation[]>({
    queryKey: ['client-locations', editId],
    queryFn: async () => (await api.get(`/api/customer-companies/${editId}/locations`)).data,
    enabled: !!editPage && !!editId,
  });
  const locationsFor = useRef<string | null>(null);
  useEffect(() => {
    if (!editId || !locationsLoaded || locationsFor.current === editId) return;
    locationsFor.current = editId;
    const rows = toRows(storedLocations ?? []);
    savedLocations.current = locationsKey(rows);
    // A one-time seed per client, guarded by the ref above.
    setLocations(rows);
  }, [editId, locationsLoaded, storedLocations]);

  // Regions already in use, offered as suggestions while typing (still free text).
  const regionSuggestions = useMemo(
    () => Array.from(new Set(companies.map((c) => c.region?.trim()).filter((r): r is string => !!r)))
      .sort((a, b) => a.localeCompare(b)),
    [companies],
  );

  // New Client prefills the company code with the next number after the highest
  // numeric one (client request) — a suggestion the admin may change or clear;
  // the server still refuses a code already taken. Once, when the list arrives.
  const codePrefilled = useRef(false);
  useEffect(() => {
    if (!createPage || !companiesLoaded || codePrefilled.current) return;
    codePrefilled.current = true;
    const highest = companies.reduce((max, c) => {
      const code = c.companyCode?.trim() ?? '';
      return /^\d+$/.test(code) ? Math.max(max, Number(code)) : max;
    }, 0);
    // A one-time seed once the list has loaded, guarded by the ref above.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (highest > 0) setForm((f) => (f.companyCode ? f : { ...f, companyCode: String(highest + 1) }));
  }, [createPage, companiesLoaded, companies]);

  useEffect(() => () => { if (pendingPreview) URL.revokeObjectURL(pendingPreview); }, [pendingPreview]);

  // The effect above revokes whatever URL we drop here.
  const clearPending = () => { setPendingLogo(null); setPendingPreview(null); };

  const uploadLogo = (companyId: string, file: File) => {
    const formData = new FormData();
    formData.append('logo', file);
    return api.post(`/api/customer-companies/${companyId}/logo`, formData);
  };

  const saveMutation = useMutation({
    mutationFn: async (c: typeof form) => {
      const body: Record<string, unknown> = {
        name: c.name, code: c.code || undefined,
        // Optional; sent as null when emptied on Edit, so clearing it sticks.
        companyCode: c.companyCode.trim() || (editing ? null : undefined),
        contactEmail: c.contactEmail || undefined,
        contactPerson: c.contactPerson || undefined, contactNumber: c.contactNumber || undefined,
        // Sent as null when emptied, so clearing it on Edit sticks.
        region: c.region.trim() || (editing ? null : undefined),
        maxContacts: Number(c.maxContacts),
      };
      if (editing) {
        // A confirmed type change goes first, on its own route — it is the half
        // that clears terms, so the rest of the save never runs without it.
        if (c.clientType && c.clientType !== (editing.clientType ?? 'AMC')) {
          await api.put(`/api/customer-companies/${editing.id}/client-type`, { type: c.clientType });
          for (const key of ['client', 'client-contract', 'client-products']) qc.invalidateQueries({ queryKey: [key, editing.id] });
        }
        const saved = await api.patch(`/api/customer-companies/${editing.id}`, body);
        if (locationsKey(locations) !== savedLocations.current) {
          await api.put(`/api/customer-companies/${editing.id}/locations`, { locations: toPayload(locations) });
        }
        return saved;
      }
      body.clientType = c.clientType;
      // The customer admin rides on the create — linked or new, never neither.
      if (admin.mode === 'link') Object.assign(body, { adminUserId: admin.userId, adminPassword: admin.password });
      else Object.assign(body, { adminUsername: admin.username.trim(), adminEmail: admin.email.trim(), adminPassword: admin.password });
      const created = await api.post('/api/customer-companies', body);
      // The logo needs the new id, so it goes up right after the company lands.
      if (pendingLogo) await uploadLogo(created.data.id, pendingLogo);
      if (locations.length) await api.put(`/api/customer-companies/${created.data.id}/locations`, { locations: toPayload(locations) });
      return created;
    },
    onSuccess: () => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['client-locations'] });
      if (!editing) qc.invalidateQueries({ queryKey: ['available-admins'] });
      closeForm();
      toast.success(editing ? 'Company updated' : 'Company created');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error saving company'),
  });

  const logoMutation = useMutation({
    mutationFn: ({ id, file }: { id: string; file: File | null }) =>
      file ? uploadLogo(id, file) : api.delete(`/api/customer-companies/${id}/logo`),
    onSuccess: (_d, v) => { invalidate(); toast.success(v.file ? 'Logo updated' : 'Logo removed'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error saving logo'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/customer-companies/${id}`),
    onSuccess: () => { invalidate(); toast.success('Company deleted'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error deleting company'),
  });

  // Active / Inactive, saved on its own (not with Save changes). Deactivating is
  // confirmed first; the server refuses while the client has open tickets or CRs.
  const [confirmInactive, setConfirmInactive] = useState(false);
  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'ACTIVE' | 'INACTIVE' }) =>
      api.patch(`/api/customer-companies/${id}`, { status }),
    onSuccess: (_r, v) => {
      invalidate();
      qc.invalidateQueries({ queryKey: ['client', v.id] });
      toast.success(v.status === 'ACTIVE' ? 'Client is active again' : 'Client made inactive');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error changing the status'),
  });

  const onPickLogo = (file?: File) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Choose an image file'); return; }
    if (file.size > MAX_LOGO_BYTES) { toast.error('Logo must be under 2 MB'); return; }
    if (editing) { logoMutation.mutate({ id: editing.id, file }); return; }
    clearPending();
    setPendingLogo(file);
    setPendingPreview(URL.createObjectURL(file));
  };

  const removeLogo = () => {
    if (editing) logoMutation.mutate({ id: editing.id, file: null });
    else clearPending();
  };

  const closeForm = () => {
    clearPending();
    navigate(listUrl('/admin/customer-companies'));
  };
  const openCreate = () => navigate('/admin/customer-companies/new');
  const openEdit = (c: Company) => navigate(`/admin/customer-companies/${c.id}/edit`);

  const hasLogo = editing ? !!current?.logoUrl : !!pendingPreview;

  // Save on Edit asks first when the client type is being changed.
  const typeChanged = !!editing && !!form.clientType && form.clientType !== (editing.clientType ?? 'AMC');
  const onSave = () => {
    // Checked before anything is written, so a bad location never leaves a half-saved client.
    const locProblem = locationsProblem(locations);
    if (locProblem) { toast.error(locProblem); return; }
    if (typeChanged) { setConfirmType(form.clientType as ClientType); return; }
    saveMutation.mutate(form);
  };

  const saveDisabled = !form.name.trim() || !form.clientType || (!editing && !adminValid(admin)) || saveMutation.isPending;

  // Changing what a client bought, confirmed before anything is written.
  const confirmDialog = (
    <Dialog open={!!confirmType} onOpenChange={(o) => { if (!o) setConfirmType(null); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Switch {editing?.name ?? 'this client'} to {clientTypeLabel(confirmType)}?</DialogTitle>
        </DialogHeader>
        {isServicesOnly(confirmType) && isServicesOnly(editing?.clientType) ? (
          <p className="text-sm text-muted-foreground">
            Neither type carries an AMC, so nothing is cleared — products, consultants, contract services and tickets are kept.
          </p>
        ) : isServicesOnly(confirmType) ? (
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>{clientTypeLabel(confirmType)} clients have no AMC. Once you switch:</p>
            <ul className="list-disc space-y-1 pl-5">
              <li>The AMC terms, support-hours pool, visits allowance, contract services and purchase order are <strong className="text-foreground">cleared</strong> — on this client and on each of its products.</li>
              <li>Tickets are no longer counted against support hours, and no expiry or hours-low reminders go out.</li>
              <li>Products, consultants and existing tickets are <strong className="text-foreground">kept</strong>.</li>
            </ul>
            <p>Switching back to AMC later starts with blank terms to fill in.</p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            The client gets a support contract. It starts as <strong className="text-foreground">Per product</strong> with
            blank terms — choose the contract type on the client screen, then enter and save the terms. Products,
            consultants and tickets are kept.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmType(null)}>Cancel</Button>
          <Button disabled={saveMutation.isPending} onClick={() => { setConfirmType(null); saveMutation.mutate(form); }}>Switch</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  const inactiveDialog = (
    <Dialog open={confirmInactive} onOpenChange={setConfirmInactive}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Make {editing?.name ?? 'this client'} inactive?</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm text-muted-foreground">
          <p>While inactive, the client's people can still sign in and read their tickets and change requests, but
            they <strong className="text-foreground">can't raise new tickets or change requests</strong>, and the
            client drops out of the staff New Ticket picker.</p>
          <p>Nothing is deleted — switch it back on at any time.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setConfirmInactive(false)}>Cancel</Button>
          <Button variant="destructive" disabled={statusMutation.isPending}
            onClick={() => { setConfirmInactive(false); if (editing) statusMutation.mutate({ id: editing.id, status: 'INACTIVE' }); }}>
            Make inactive
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  // New Client and Edit Client are full pages sharing this one form.
  if (formPage) {
    // Only those who may edit it (Admin, account manager, project manager) reach the Edit page.
    if (editPage && editing && !editing.canEdit) return <Navigate to={`/admin/clients/${editing.id}`} replace />;
    if (editPage && !editing) {
      return (
        <div className="mx-auto w-full max-w-6xl">
          <Button variant="ghost" size="sm" onClick={closeForm} className="mb-2 -ml-2">
            <ArrowLeft className="size-4" /> All clients
          </Button>
          <p className="text-sm text-muted-foreground">{isLoading ? 'Loading…' : 'Client not found.'}</p>
        </div>
      );
    }
    const actions = (
      <div className="flex gap-2">
        <Button variant="outline" onClick={closeForm}>Cancel</Button>
        <Button onClick={onSave} disabled={saveDisabled}>
          {saveMutation.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create client'}
        </Button>
      </div>
    );
    return (
      <div className="mx-auto w-full max-w-6xl">
        {/* Top row: back link on the left; on Edit, Cancel / Save on the right
            (New puts them in the heading row, where Edit has its products card). */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" size="sm" onClick={closeForm} className="-ml-2 text-muted-foreground">
            <ArrowLeft className="size-4" /> All clients
          </Button>
          <div className="flex items-center gap-2">
            <ScreenHelp />
            {editing && actions}
          </div>
        </div>

        {/* Heading: the client as it will read in the list; on Edit, the way out
            to its products and consultants sits on the right. */}
        {/* One 2/3 + 1/3 grid for the heading and the panels, so both panels start
            on one line. Over the right column sits the Products & consultants card
            on Edit, and Cancel / Create on New (which has no card to show). */}
        <div className="grid items-start gap-5 lg:grid-cols-3">
          <div className="flex min-w-0 items-center gap-4 self-center lg:col-span-2">
            {editing && <CompanyLogo logoUrl={current?.logoUrl} className="size-14 shrink-0 rounded-xl border" />}
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-4">
                <h1 className="truncate text-2xl font-bold tracking-tight" title={editing?.name}>
                  {editing ? form.name.trim() || editing.name : 'New Client'}
                </h1>
                {editing && (
                  <label className="flex shrink-0 cursor-pointer items-center gap-2 rounded-full border bg-card px-3 py-1 text-sm"
                    title={editing.status === 'ACTIVE'
                      ? 'Active — switch off to stop this client raising tickets and change requests'
                      : 'Inactive — switch on to let this client raise tickets and change requests again'}>
                    <Switch checked={editing.status === 'ACTIVE'} disabled={statusMutation.isPending}
                      onCheckedChange={(on) => {
                        if (on) statusMutation.mutate({ id: editing.id, status: 'ACTIVE' });
                        else setConfirmInactive(true);
                      }} />
                    <span className={editing.status === 'ACTIVE' ? 'font-medium text-emerald-700 dark:text-emerald-400' : 'font-medium text-muted-foreground'}>
                      {editing.status === 'ACTIVE' ? 'Active' : 'Inactive'}
                    </span>
                  </label>
                )}
              </div>
              {editing ? (
                <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                  {editing.companyCode && <code className="rounded bg-muted px-1.5 py-0.5 text-xs">{editing.companyCode}</code>}
                  <span className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-semibold ${typePill(editing).cls}`}>
                    {typePill(editing).label}
                  </span>
                  <span>Edit client details</span>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Fields marked <span className="text-destructive">*</span> are required.</p>
              )}
            </div>
          </div>
          {editing && (
            <button type="button"
              onClick={() => navigate(`/admin/clients/${editing.id}`)}
              className="group flex w-full items-center gap-3 self-center rounded-xl border bg-card p-4 text-left shadow-xs transition-colors hover:border-primary/40 hover:bg-primary/5">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Boxes className="size-4" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-foreground">Products &amp; consultants</span>
                <span className="block text-xs text-muted-foreground">Products, warranty, AMC and default consultants.</span>
              </span>
              <ArrowRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </button>
          )}
          {!editing && <div className="flex justify-end self-center">{actions}</div>}

          {/* The client's own details in one card, split into Company · Client
              type · Contact by dividers rather than three separate cards. */}
          <div className="lg:col-span-2">
            <FormSection icon={Building2} title="Client details" description="Who the client is, what they bought and how to reach them.">
              <div className="flex items-center gap-4 rounded-lg border border-dashed p-3">
                <CompanyLogo logoUrl={pendingPreview ?? current?.logoUrl} className="size-14 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-medium">Logo <span className="font-normal text-muted-foreground">(optional)</span></div>
                  <p className="text-xs text-muted-foreground">PNG, JPG or SVG, up to 2 MB.</p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-background px-3 text-sm hover:bg-muted">
                    <Upload className="size-3.5" /> {hasLogo ? 'Change' : 'Upload'}
                    <input ref={fileRef} type="file" accept="image/*" className="hidden"
                      onChange={(e) => onPickLogo(e.target.files?.[0])} />
                  </label>
                  {hasLogo && (
                    <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={removeLogo}>Remove</Button>
                  )}
                </div>
              </div>

              <Field label="Company name" required>
                <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Globex Ltd" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-3">
                {/* Typed (client request): optional, any letters or digits, unique —
                    the server refuses a code another client already has. */}
                <Field label="Company code">
                  <Input value={form.companyCode} onChange={(e) => setForm({ ...form, companyCode: e.target.value })} placeholder="e.g. 360" />
                </Field>
                <Field label="Short name">
                  <Input value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} placeholder="GLX" />
                </Field>
                <Field label="Max contacts">
                  <Input type="number" min={1} max={50} value={form.maxContacts} onChange={(e) => setForm({ ...form, maxContacts: Number(e.target.value) })} />
                </Field>
              </div>

              <SubHeading icon={Layers} required>Client type</SubHeading>
              <ClientTypeChoice value={form.clientType} onChange={(t) => setForm({ ...form, clientType: t })} />

              <SubHeading icon={UserRound}>Contact</SubHeading>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Contact person">
                  <Input value={form.contactPerson} onChange={(e) => setForm({ ...form, contactPerson: e.target.value })} placeholder="e.g. Priya Nair" />
                </Field>
                <Field label="Contact number">
                  <Input value={form.contactNumber} onChange={(e) => setForm({ ...form, contactNumber: e.target.value })} placeholder="e.g. +91 98765 43210" />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Contact email">
                  <Input type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} placeholder="ops@globex.example" />
                </Field>
                <Field label="Region">
                  {/* Free text; the regions already in use are offered as suggestions. */}
                  <Input value={form.region} list="client-region-suggestions"
                    onChange={(e) => setForm({ ...form, region: e.target.value })} placeholder="e.g. Coimbatore" />
                  <datalist id="client-region-suggestions">
                    {regionSuggestions.map((r) => <option key={r} value={r} />)}
                  </datalist>
                </Field>
              </div>

              <SubHeading icon={MapPin} hint="Optional — add the client’s sites so a customer-visit check-in can be checked against them.">Locations</SubHeading>
              <ClientLocationsEditor value={locations} onChange={setLocations} />
            </FormSection>
          </div>

          <div className="space-y-5">
            {/* Login and people in one card, like the left side. */}
            <FormSection icon={ShieldCheck} title="Client access" description="Who logs in for the client, and their team.">
              {/* The client's one customer admin: required on create; on edit, shown
                  with Unlink, or set here once if the client has none. */}
              <SubHeading icon={ShieldCheck} required={!editing}
                description="The client’s login. They manage their own team after this.">
                Customer admin
              </SubHeading>
              {editing
                ? <CustomerAdminSection companyId={editing.id} />
                : <CustomerAdminFields value={admin} onChange={setAdmin} />}

              {editing && (
                <>
                  <SubHeading icon={Users} description="Managed by the client’s admin in My Team.">People</SubHeading>
                  <ContactsSection companyId={editing.id} maxContacts={form.maxContacts} />
                </>
              )}
              {/* The page's own Save, repeated at the foot of this card (client request). */}
              <div className="flex justify-end border-t pt-4">
                <Button onClick={onSave} disabled={saveDisabled}>
                  {saveMutation.isPending ? 'Saving…' : editing ? 'Save changes' : 'Create client'}
                </Button>
              </div>
            </FormSection>
          </div>
        </div>

        <div className="mt-6 flex justify-end border-t pt-4">{actions}</div>
        {confirmDialog}
        {inactiveDialog}
      </div>
    );
  }

  return (
    <div>
      {/* New Client sits on the heading's right, so it never wraps under the
          search/filter/import row on a narrower window. */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-foreground">Clients</h1>
          <p className="text-sm text-muted-foreground">External clients whose contacts can log in and raise tickets.</p>
        </div>
        <div className="flex items-center gap-2">
          <ScreenHelp />
          {isAdmin && <Button onClick={openCreate}><Plus className="size-4" /> New Client</Button>}
        </div>
      </div>

      {/* Search and every action on one row, the shape both masters use. The
          import/export trio is Admin-only: the sheet carries contact detail, and
          posting one back adds and edits clients. */}
      {/* Two rows (client request): search and the filters, then the actions. */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-64">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search clients…" className="pl-8" />
        </div>
        <Select value={typeFilter} onValueChange={(v) => { if (v) setTypeFilter(v as typeof typeFilter); }}>
          <SelectTrigger className="w-36" aria-label="Filter by client type"><SelectValue placeholder="Types" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Types</SelectItem>
            {CLIENT_TYPE_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
        {/* Account manager: Admins only (client request) — typeable, it is a list of people. */}
        {isAdmin && (
          <div className="w-48">
            <Combobox
              value={managerFilter}
              options={managerOptions}
              onChange={(v) => setManagerFilter(v || 'all')}
              placeholder="Account managers"
              emptyText="No account manager matches"
              maxRows={8}
            />
          </div>
        )}
        <Select value={statusFilter} onValueChange={(v) => { if (v) setStatusFilter(v as typeof statusFilter); }}>
          <SelectTrigger className="w-32" aria-label="Filter by status"><SelectValue placeholder="Statuses" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Statuses</SelectItem>
            <SelectItem value="ACTIVE">Active</SelectItem>
            <SelectItem value="INACTIVE">Inactive</SelectItem>
          </SelectContent>
        </Select>
        <Select value={productFilter} onValueChange={(v) => { if (v) setProductFilter(v); }}>
          <SelectTrigger className="w-40" aria-label="Filter by product"><SelectValue placeholder="Products" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">Products</SelectItem>
            <SelectItem value="none">No product</SelectItem>
            {productOptions.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-2">
        {isAdmin && (
          <>
            <ImportExportBar
              noun="clients"
              exportUrl="/api/customer-companies/export"
              sheets={[
                {
                  label: 'Clients', noun: 'clients',
                  templateName: 'client-import-template.xlsx',
                  templateUrl: '/api/customer-companies/import-template',
                  importUrl: '/api/customer-companies/import',
                  onImported: () => qc.invalidateQueries({ queryKey: ['customer-companies'] }),
                },
                {
                  // Every client at once (it replaced the import on each client's screen).
                  label: 'Client products', noun: 'client products',
                  templateName: 'client-products-import-template.xlsx',
                  templateUrl: '/api/customer-companies/products/import-template',
                  importUrl: '/api/customer-companies/products/import',
                  onImported: () => {
                    for (const key of ['customer-companies', 'client-products', 'client-contract', 'client']) qc.invalidateQueries({ queryKey: [key] });
                  },
                },
                {
                  label: 'Client consultants', noun: 'client consultants',
                  templateName: 'client-consultants-import-template.xlsx',
                  templateUrl: '/api/customer-companies/consultants/import-template',
                  importUrl: '/api/customer-companies/consultants/import',
                  onImported: () => qc.invalidateQueries({ queryKey: ['client-consultants'] }),
                },
                {
                  // Client sites with coordinates (client request), every client at once.
                  label: 'Client locations', noun: 'client locations',
                  templateName: 'client-locations-import-template.xlsx',
                  templateUrl: '/api/customer-companies/locations/import-template',
                  importUrl: '/api/customer-companies/locations/import',
                  onImported: () => qc.invalidateQueries({ queryKey: ['client-locations'] }),
                },
              ]}
            />
          </>
        )}
        {/* Admins see every client; an account manager only their own (hidden when none). */}
        <WelcomeEmailsButton isAdmin={isAdmin} />
        {regionOptions.length > 0 && (
          <RegionFilter options={regionOptions} selected={regionFilter} onChange={setRegionFilter} />
        )}
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : filtered.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed py-12 text-center">
          <Building2 className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{companies.length === 0 ? 'No clients yet.' : 'No clients match your search.'}</p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          {/* Fixed layout, so a dragged width is the width; Actions takes the rest,
              and the table scrolls sideways only once the columns are dragged
              wider than the screen. */}
          <Table className="table-fixed" style={{ minWidth: minTableWidth }}>
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                {([
                  ['client', Building2, 'Client', ''],
                  ['type', FileText, 'Type', ''],
                  ['tickets', MessageSquare, 'Tickets', 'justify-end'],
                  ['status', CircleDot, 'Status', ''],
                ] as const).map(([key, icon, label, align]) => (
                  <TableHead key={key} className="relative overflow-hidden border-r" style={{ width: widthOf(key) }}>
                    <HeadLabel icon={icon} className={`min-w-0 ${align}`}><span className="truncate">{label}</span></HeadLabel>
                    <ResizeHandle onPointerDown={startResize(key)} onReset={() => resetWidth(key)} />
                  </TableHead>
                ))}
                <TableHead className="text-right text-xs font-semibold text-muted-foreground" style={{ minWidth: ACTIONS_WIDTH }}>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paged.map((c) => (
                <TableRow
                  key={c.id}
                  // Clicking a row opens the Edit Client page (client request). Edit
                  // is Admin-only, so other staff land on the client workspace —
                  // the one place they can go from here.
                  className="cursor-pointer"
                  title={c.canEdit ? `Edit ${c.name}` : `Open ${c.name}`}
                  onClick={() => (c.canEdit ? openEdit(c) : navigate(`/admin/clients/${c.id}`))}
                >
                  {/* The wide text columns cap their own width and ellipsize, so a long
                      name or address can't push the table into a horizontal scroll. */}
                  <TableCell className="overflow-hidden border-r font-medium">
                    <span className="flex min-w-0 items-center gap-2">
                      <CompanyLogo logoUrl={c.logoUrl} className="size-7 shrink-0" />
                      <span className="block min-w-0 truncate text-foreground" title={c.name}>{c.name}</span>
                    </span>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {/* What the client bought and, for AMC, which coverage model it is on. */}
                    <span title={typePill(c).title}
                      className={`inline-block max-w-full truncate whitespace-nowrap align-middle rounded-full border px-2 py-0.5 text-xs font-semibold ${typePill(c).cls}`}>
                      {typePill(c).label}
                    </span>
                  </TableCell>
                  <TableCell className="overflow-hidden border-r text-right tabular-nums text-muted-foreground">{c.ticketCount}</TableCell>
                  <TableCell className="overflow-hidden border-r">
                    {/* The same bold uppercase pill the task grid uses, so a column
                        of statuses reads at a glance across both screens. */}
                    <span className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${
                      c.status === 'ACTIVE'
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'bg-muted text-muted-foreground'
                    }`}>
                      {c.status}
                    </span>
                  </TableCell>
                  <TableCell className="w-px text-right" onClick={(e) => e.stopPropagation()}>
                    {/* The buttons do their own thing — a click here must not also open the row. */}
                    <div className="flex items-center justify-end gap-1">
                      {/* A consultant only reads a client, so the client workspace
                          is the one action they get. */}
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8"
                        title="Products & consultants"
                        onClick={() => navigate(`/admin/clients/${c.id}`)}
                      >
                        <Boxes className="size-4" />
                      </Button>
                      {c.canEdit && (
                        <Button variant="ghost" size="icon" className="size-8" title={`Edit ${c.name}`} onClick={() => openEdit(c)}>
                          <Pencil className="size-4" />
                        </Button>
                      )}
                      {isAdmin && (
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-8 text-muted-foreground hover:text-destructive"
                          title={`Delete ${c.name}`}
                          onClick={() => { if (confirm(`Delete ${c.name}?`)) deleteMutation.mutate(c.id); }}
                        >
                          <Trash2 className="size-4" />
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {!isLoading && filtered.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-sm">
          <p className="text-muted-foreground">
            Showing <span className="tabular-nums text-foreground">{pageStart + 1}–{pageStart + paged.length}</span> of{' '}
            <span className="tabular-nums text-foreground">{filtered.length}</span>
          </p>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground">Rows per page</span>
              <Select value={String(pageSize)} onValueChange={(v) => v && setPageSize(Number(v))}>
                <SelectTrigger className="h-8 w-20"><SelectValue placeholder="5" /></SelectTrigger>
                <SelectContent>
                  {[5, 10, 25, 50, 100].map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center gap-1">
              <Button
                variant="outline" size="icon" className="size-8" title="Previous page"
                disabled={pageNow <= 1} onClick={() => setPage(pageNow - 1)}
              >
                <ChevronLeft className="size-4" />
              </Button>
              <span className="px-1 tabular-nums text-muted-foreground">Page {pageNow} of {pageCount}</span>
              <Button
                variant="outline" size="icon" className="size-8" title="Next page"
                disabled={pageNow >= pageCount} onClick={() => setPage(pageNow + 1)}
              >
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function ContactsSection({ companyId, maxContacts }: { companyId: string; maxContacts: number }) {
  // Read-only for staff: a customer company's people are managed by that
  // company's own admin (self-service), not from this admin console.
  const { data: contacts = [] } = useQuery<Contact[]>({
    queryKey: ['company-contacts', companyId],
    queryFn: async () => (await api.get(`/api/customer-companies/${companyId}/contacts`)).data,
  });

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>Seats used</span>
        <span className="tabular-nums font-medium text-foreground">{contacts.length} / {maxContacts}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (contacts.length / Math.max(1, maxContacts)) * 100)}%` }} />
      </div>
      {contacts.length === 0 ? (
        <p className="pt-1 text-xs text-muted-foreground">No people yet. Once the client has a customer admin, they add the rest.</p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {contacts.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold uppercase text-muted-foreground">
                {displayName(c).slice(0, 1)}
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <span className="truncate" title={displayName(c)}>{displayName(c)}</span>
                  {c.isAdmin && <Badge variant="secondary" className="shrink-0 gap-1"><ShieldCheck className="size-3" /> Admin</Badge>}
                </div>
                <div className="truncate text-xs text-muted-foreground" title={c.email}>{c.email}</div>
              </div>
              {!c.isActive && <span className="shrink-0 text-xs text-muted-foreground">Inactive</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Create-a-new-login or link-an-existing-one, the two ways a client gets its
 * admin. The link list is only CustomerAdmins no client holds yet — one already
 * linked elsewhere is never moved, since that would strip the other client.
 */
function CustomerAdminFields({ value, onChange }: { value: AdminInput; onChange: (v: AdminInput) => void }) {
  const { data: available = [], isSuccess } = useQuery<AdminUser[]>({
    queryKey: ['available-admins'],
    queryFn: async () => (await api.get('/api/customer-companies/available-admins')).data,
  });
  const set = (patch: Partial<AdminInput>) => onChange({ ...value, ...patch });

  return (
    <div className="space-y-3">
      {/* A two-way segmented switch. The hand-rolled RadioGroup re-emits the
          current value on every click — harmless here. */}
      <RadioGroup value={value.mode} onValueChange={(m) => set({ mode: m as AdminInput['mode'] })}
        className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
        {([['new', 'Create new'], ['link', 'Link existing']] as const).map(([m, label]) => (
          <label key={m}
            className={`flex cursor-pointer items-center justify-center gap-2 rounded-md px-2 py-1.5 text-sm transition-colors ${
              value.mode === m ? 'bg-background font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>
            <span className="sr-only"><RadioGroupItem value={m} /></span>{label}
          </label>
        ))}
      </RadioGroup>
      {value.mode === 'new' ? (
        <div className="space-y-3">
          <Field label="Username">
            <Input placeholder="e.g. globex.admin" value={value.username} onChange={(e) => set({ username: e.target.value })} />
          </Field>
          <Field label="Email">
            <Input type="email" placeholder="admin@globex.example" value={value.email} onChange={(e) => set({ email: e.target.value })} />
          </Field>
          <Field label="Temporary password" hint="At least 6 characters.">
            <Input type="text" value={value.password} onChange={(e) => set({ password: e.target.value })} />
          </Field>
        </div>
      ) : isSuccess && available.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No unlinked customer admins. Create one on the Users screen with the CustomerAdmin role, or create a new admin here.
        </p>
      ) : (
        <div className="space-y-3">
          {/* Radix emits '' when the value isn't among the loaded items — never a real pick, so it is ignored. */}
          <Select value={value.userId} onValueChange={(v) => { if (v) set({ userId: v }); }}>
            <SelectTrigger className="w-full"><SelectValue placeholder="Pick a customer admin" /></SelectTrigger>
            <SelectContent>
              {available.map((u) => (
                <SelectItem key={u.id} value={u.id}>{displayName(u)} · {u.email}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* Linking sets this as the user's new password — it is what the welcome email carries. */}
          <Field label="Temporary password" hint="Becomes this user's new password and is emailed to them. At least 6 characters.">
            <Input type="text" value={value.password} onChange={(e) => set({ password: e.target.value })} />
          </Field>
        </div>
      )}
    </div>
  );
}

/**
 * The Edit dialog's admin slot. A client with an admin shows them, with Unlink
 * to free the seat for another; one without (created by import, or before the
 * admin was required) gets the same create/link fields, saved by their own
 * button rather than the dialog's Save.
 */
function CustomerAdminSection({ companyId }: { companyId: string }) {
  const qc = useQueryClient();
  const [admin, setAdmin] = useState<AdminInput>(emptyAdmin);
  const { data: contacts = [], isSuccess } = useQuery<Contact[]>({
    queryKey: ['company-contacts', companyId],
    queryFn: async () => (await api.get(`/api/customer-companies/${companyId}/contacts`)).data,
  });
  const current = contacts.find((c) => c.isAdmin);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['company-contacts', companyId] });
    qc.invalidateQueries({ queryKey: ['available-admins'] });
    qc.invalidateQueries({ queryKey: ['customer-companies'] });
    qc.invalidateQueries({ queryKey: ['users'] });
  };
  const setMut = useMutation({
    mutationFn: () => api.post(`/api/customer-companies/${companyId}/admin`, admin.mode === 'link'
      ? { userId: admin.userId, password: admin.password }
      : { username: admin.username.trim(), email: admin.email.trim(), password: admin.password }),
    onSuccess: () => { refresh(); setAdmin(emptyAdmin); toast.success('Customer admin set'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not set the customer admin'),
  });
  const unlinkMut = useMutation({
    mutationFn: () => api.delete(`/api/customer-companies/${companyId}/admin`),
    onSuccess: () => { refresh(); toast.success('Customer admin unlinked'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not unlink the customer admin'),
  });

  return (
    <div className="space-y-3">
      {!isSuccess ? (
        <p className="text-xs text-muted-foreground">Loading…</p>
      ) : current ? (
        <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/30 px-3 py-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-foreground">{displayName(current)}</div>
            <div className="truncate text-xs text-muted-foreground">{current.email}</div>
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="shrink-0 text-muted-foreground hover:text-destructive"
            disabled={unlinkMut.isPending}
            onClick={() => {
              if (confirm(`Unlink ${displayName(current)}? They keep their account but can no longer act for this client until linked again.`)) unlinkMut.mutate();
            }}
          >
            <Unlink className="size-4" /> Unlink
          </Button>
        </div>
      ) : (
        <>
          <p className="text-xs text-amber-700 dark:text-amber-400">This client has no admin yet — nobody can log in for them.</p>
          <CustomerAdminFields value={admin} onChange={setAdmin} />
          <div className="flex justify-end">
            <Button size="sm" disabled={!adminValid(admin) || setMut.isPending} onClick={() => setMut.mutate()}>
              {setMut.isPending ? 'Saving…' : admin.mode === 'link' ? 'Link admin' : 'Create admin'}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * What the client bought, as plain radio options. Set here and only here — the
 * client screen carries just the AMC contract type. Changing it on Edit is
 * confirmed before it is written (see `onSave`).
 */
function ClientTypeChoice({ value, onChange }: { value: ClientType | ''; onChange: (t: ClientType) => void }) {
  return (
    // Plain radios, no hints (client request) — laid out as even tiles so the
    // picked one stands out. Hand-rolled RadioGroup fires on every click — ignore a re-pick.
    <RadioGroup value={value} onValueChange={(v) => { if (v && v !== value) onChange(v as ClientType); }}
      className="grid grid-cols-2 gap-2">
      {CLIENT_TYPE_OPTIONS.map((o) => (
        <label key={o.value}
          className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm transition-colors ${
            value === o.value ? 'border-primary bg-primary/5 font-medium text-foreground' : 'hover:bg-muted/50'}`}>
          <RadioGroupItem value={o.value} /> {o.label}
        </label>
      ))}
    </RadioGroup>
  );
}
