import { useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Building2, Info, X } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import type { Control } from 'react-hook-form';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Combobox } from '@/components/ui/combobox';
import type { ComboboxOption } from '@/components/ui/combobox';
import PlannerTemplateButton from '@/components/resource-planner/PlannerTemplateDialog';
import { DEFAULT_DATE_FORMAT, DEFAULT_TIME_FORMAT, formatWithPattern, useDateFormat } from '@/lib/dateFormat';
import ScreenHelp from '@/components/ScreenHelp';

/** The four technical-lead pickers, one per product line (backend `tickets/technical-lead.ts`). */
const TECHNICAL_LEAD_FIELDS = [
  { name: 'technicalLeadB1Id', label: 'Technical lead – SAP Business One' },
  { name: 'technicalLeadS4PrivateId', label: 'Technical lead – S/4HANA Private Cloud' },
  { name: 'technicalLeadS4PublicId', label: 'Technical lead – S/4HANA Public Cloud' },
  { name: 'technicalLeadS4OnPremId', label: 'Technical lead – S/4HANA On-Premises' },
] as const;
const NO_LEAD = '__none__';

/** The tenant's default zone, as the server's `Client.timeZone` default. */
const DEFAULT_TIME_ZONE = 'Asia/Kolkata';

/** "GMT+05:30" for a zone, read now (so daylight saving shows as it stands today). */
const zoneOffset = (tz: string) => {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
      .formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? '';
  } catch {
    return '';
  }
};

let zoneCache: ComboboxOption[] | null = null;
/** Every IANA zone the browser knows, typeable; a stored zone outside the list is still offered. */
function timeZoneOptions(current?: string): ComboboxOption[] {
  if (!zoneCache) {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] };
    const zones = intl.supportedValuesOf?.('timeZone') ?? [DEFAULT_TIME_ZONE, 'UTC'];
    zoneCache = zones.map((z) => ({ value: z, label: z.replace(/_/g, ' '), hint: zoneOffset(z) }));
  }
  return current && !zoneCache.some((o) => o.value === current)
    ? [{ value: current, label: current, hint: zoneOffset(current) }, ...zoneCache]
    : zoneCache;
}

interface License {
  plan: string; maxUsers: number; expiryDate: string;
  status: 'ACTIVE' | 'EXPIRED' | 'CANCELLED';
}
interface MyClientDetail {
  id: string; name: string; code: string; status: 'ACTIVE' | 'SUSPENDED' | 'TRIAL';
  contactEmail?: string | null; contactPhone?: string | null; logoUrl?: string | null;
  ticketReopenWindowDays: number;
  ticketAutoCloseDays: number;
  ticketMaxReopens: number;
  dateFormat?: string | null;
  timeFormat?: string | null;
  timeZone?: string | null;
  currency?: string | null;
  criticalTicketEmail?: string | null;
  criticalTicketAlerts?: boolean;
  helpdeskEmail?: string | null;
  ticketMaxOpenPerAgent?: number | null;
  permissionHoursPerMonth?: number | null;
  leaveApprovalScope?: string;
  paidLeavesPerMonth?: number | null;
  paidPermissionsPerMonth?: number | null;
  payrollStartDay?: number | null;
  defaultIssueType?: string | null;
  techAssistanceEnabled?: boolean;
  welcomeEmailsOnImport?: boolean;
  technicalLeadB1Id?: string | null;
  technicalLeadS4PrivateId?: string | null;
  technicalLeadS4PublicId?: string | null;
  technicalLeadS4OnPremId?: string | null;
  developerUserId?: string | null;
  license: License | null; _count: { users: number };
}

/** A row of the Option List registry — only the fields this screen needs. */
interface OptionListRow { id: string; code: string; }
/** One value of a list, in the Option List screen's vocabulary. */
interface OptionValue { id: string; code: string; description: string; isActive: boolean; seq: number; }

const orgSchema = z.object({
  name: z.string().min(1, 'Name is required'),
  contactEmail: z.string().email('Enter a valid email').optional().or(z.literal('')),
  contactPhone: z.string().optional(),
  // Days a resolved ticket stays reopenable. Kept as a string so the input can be
  // cleared while typing; coerced on submit.
  ticketReopenWindowDays: z
    .string()
    .refine((v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 3650, 'Enter 1 to 3650 days'),
  // Days a resolved ticket waits for the client's acknowledgement before it
  // closes itself. Same string-then-coerce treatment as the reopen window.
  ticketAutoCloseDays: z
    .string()
    .refine((v) => Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 365, 'Enter 1 to 365 days'),
  // How many times one ticket may be reopened. 0 = never.
  ticketMaxReopens: z
    .string()
    .refine((v) => v.trim() !== '' && Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 100, 'Enter 0 to 100'),
  // The token pattern every date on the ticket screens is rendered with. Free
  // text rather than an enum — the choices come from the DATE_FORMAT option
  // list, which an admin may add to.
  dateFormat: z.string().min(1, 'Pick a date format'),
  timeFormat: z.string().min(1, 'Pick a time format'),
  // IANA zone ticket emails print their times in (the server runs on UTC).
  timeZone: z.string().min(1, 'Pick a time zone'),
  currency: z.string().min(1, 'Pick a currency'),
  // Critical ticket admin: CC'd on every email about a Critical ticket, and the switch.
  criticalTicketEmail: z.string().email('Enter a valid email').optional().or(z.literal('')),
  criticalTicketAlerts: z.boolean(),
  // CC'd on every ticket email.
  helpdeskEmail: z.string().email('Enter a valid email').optional().or(z.literal('')),
  // Ticket auto-assignment: open tickets an agent may hold before they count as
  // busy. Blank = no limit.
  ticketMaxOpenPerAgent: z
    .string()
    .refine((v) => v.trim() === '' || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 1000), 'Enter 1 to 1000, or leave blank for no limit'),
  // Leave & Permission: permission hours per employee a month (blank = no limit)
  // and how far up the manager line an approval may be given.
  permissionHoursPerMonth: z
    .string()
    .refine((v) => v.trim() === '' || (Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 744), 'Enter hours from 0 to 744, or leave blank for no limit'),
  leaveApprovalScope: z.enum(['IMMEDIATE', 'ALL_LEVELS']),
  // Paid leave (client request): paid leave days and permissions per payroll
  // month — the rest is LOP — and the day the payroll month starts. Blank = no paid limit.
  paidLeavesPerMonth: z
    .string()
    .refine((v) => v.trim() === '' || (Number(v) >= 0 && Number(v) <= 31 && Number.isInteger(Number(v) * 2)), 'Enter days from 0 to 31 (halves allowed), or leave blank'),
  paidPermissionsPerMonth: z
    .string()
    .refine((v) => v.trim() === '' || (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 100), 'Enter a whole number from 0 to 100, or leave blank'),
  payrollStartDay: z
    .string()
    .refine((v) => v.trim() === '' || (Number.isInteger(Number(v)) && Number(v) >= 1 && Number(v) <= 28), 'Enter a day from 1 to 28'),
  // The issue type a ticket with none is routed on.
  defaultIssueType: z.enum(['TECHNICAL', 'FUNCTIONAL', 'OTHERS']),
  // Technical Assistance Categories on or off.
  techAssistanceEnabled: z.boolean(),
  welcomeEmailsOnImport: z.boolean(),
  // Technical leads per product line ('' = none).
  technicalLeadB1Id: z.string(),
  technicalLeadS4PrivateId: z.string(),
  technicalLeadS4PublicId: z.string(),
  technicalLeadS4OnPremId: z.string(),
  // Who every bug report goes to ('' = nobody).
  developerUserId: z.string(),
}).refine((v) => !v.criticalTicketAlerts || !!v.criticalTicketEmail?.trim(), {
  message: 'Enter the email that critical tickets go to',
  path: ['criticalTicketEmail'],
});
type OrgValues = z.infer<typeof orgSchema>;

const statusVariant: Record<MyClientDetail['status'], 'success' | 'destructive' | 'secondary'> = {
  ACTIVE: 'success',
  SUSPENDED: 'destructive',
  TRIAL: 'secondary',
};

export default function OrganizationPage() {
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The saved format, so the licence expiry reads the same as every other date
  // in the tenant. It follows the dropdown one save behind, not while typing.
  const { fmtDate } = useDateFormat();

  const { data: client, isLoading } = useQuery<MyClientDetail>({
    queryKey: ['my-client-detail'],
    queryFn: async () => (await api.get('/api/my-client')).data,
  });

  // Technical leads: any active internal staff (`GET /api/users` is staff only),
  // full name first with the username as a hint, so typing either finds them.
  const { data: staff = [] } = useQuery<{ id: string; username: string; name?: string | null; isActive?: boolean }[]>({
    queryKey: ['users'],
    queryFn: async () => (await api.get('/api/users')).data,
  });
  const leadOptions = (current: string): ComboboxOption[] => {
    const active = staff
      .filter((u) => u.isActive !== false)
      .map((u) => ({ value: u.id, label: u.name?.trim() || u.username, hint: u.name?.trim() ? u.username : null }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));
    return [
      { value: NO_LEAD, label: 'Not assigned' },
      // A saved lead since deactivated is still shown, not silently dropped.
      ...(current && !active.some((o) => o.value === current) ? [{ value: current, label: 'Inactive user', hint: 'inactive' }] : []),
      ...active,
    ];
  };

  const form = useForm<OrgValues>({
    resolver: zodResolver(orgSchema),
    defaultValues: {
      name: '', contactEmail: '', contactPhone: '',
      ticketReopenWindowDays: '30', ticketAutoCloseDays: '3', ticketMaxReopens: '3',
      dateFormat: DEFAULT_DATE_FORMAT, timeFormat: DEFAULT_TIME_FORMAT, timeZone: DEFAULT_TIME_ZONE, currency: 'USD',
      criticalTicketEmail: '', criticalTicketAlerts: false, helpdeskEmail: '',
      ticketMaxOpenPerAgent: '10', permissionHoursPerMonth: '', leaveApprovalScope: 'IMMEDIATE', paidLeavesPerMonth: '', paidPermissionsPerMonth: '', payrollStartDay: '1', defaultIssueType: 'TECHNICAL', techAssistanceEnabled: false, welcomeEmailsOnImport: false,
      technicalLeadB1Id: '', technicalLeadS4PrivateId: '', technicalLeadS4PublicId: '', technicalLeadS4OnPremId: '',
      developerUserId: '',
    },
  });

  useEffect(() => {
    if (!client) return;
    form.reset({
      name: client.name,
      contactEmail: client.contactEmail ?? '',
      contactPhone: client.contactPhone ?? '',
      ticketReopenWindowDays: String(client.ticketReopenWindowDays ?? 30),
      ticketAutoCloseDays: String(client.ticketAutoCloseDays ?? 3),
      ticketMaxReopens: String(client.ticketMaxReopens ?? 3),
      dateFormat: client.dateFormat || DEFAULT_DATE_FORMAT,
      timeFormat: client.timeFormat || DEFAULT_TIME_FORMAT,
      timeZone: client.timeZone || DEFAULT_TIME_ZONE,
      currency: client.currency || 'USD',
      criticalTicketEmail: client.criticalTicketEmail ?? '',
      criticalTicketAlerts: !!client.criticalTicketAlerts,
      helpdeskEmail: client.helpdeskEmail ?? '',
      ticketMaxOpenPerAgent: client.ticketMaxOpenPerAgent == null ? '' : String(client.ticketMaxOpenPerAgent),
      permissionHoursPerMonth: client.permissionHoursPerMonth == null ? '' : String(client.permissionHoursPerMonth),
      leaveApprovalScope: client.leaveApprovalScope === 'ALL_LEVELS' ? 'ALL_LEVELS' : 'IMMEDIATE',
      paidLeavesPerMonth: client.paidLeavesPerMonth == null ? '' : String(client.paidLeavesPerMonth),
      paidPermissionsPerMonth: client.paidPermissionsPerMonth == null ? '' : String(client.paidPermissionsPerMonth),
      payrollStartDay: String(client.payrollStartDay ?? 1),
      defaultIssueType: (['TECHNICAL', 'FUNCTIONAL', 'OTHERS'] as const).find((t) => t === client.defaultIssueType) ?? 'TECHNICAL',
      techAssistanceEnabled: !!client.techAssistanceEnabled,
      welcomeEmailsOnImport: !!client.welcomeEmailsOnImport,
      technicalLeadB1Id: client.technicalLeadB1Id ?? '',
      technicalLeadS4PrivateId: client.technicalLeadS4PrivateId ?? '',
      technicalLeadS4PublicId: client.technicalLeadS4PublicId ?? '',
      technicalLeadS4OnPremId: client.technicalLeadS4OnPremId ?? '',
      developerUserId: client.developerUserId ?? '',
    });
  }, [client, form]);

  // Every dropdown on this screen is an Organization-module option list, so the
  // choices come from the registry rather than a constant here: an admin adds a
  // value on the Option List screen and it is offered immediately. Read through
  // `GET /api/option-lists` because that is what lazily seeds a tenant's system
  // lists — a tenant that has never opened that screen still finds the values.
  const { data: lists = [] } = useQuery<OptionListRow[]>({
    queryKey: ['option-lists'],
    queryFn: async () => (await api.get('/api/option-lists')).data,
  });
  const listId = (code: string) => lists.find((l) => l.code === code)?.id;

  const updateMutation = useMutation({
    mutationFn: (values: OrgValues) =>
      api.put('/api/my-client', {
        ...values,
        contactEmail: values.contactEmail || undefined,
        contactPhone: values.contactPhone || undefined,
        ticketReopenWindowDays: Number(values.ticketReopenWindowDays),
        ticketAutoCloseDays: Number(values.ticketAutoCloseDays),
        ticketMaxReopens: Number(values.ticketMaxReopens),
        // Empty clears it on the server.
        criticalTicketEmail: values.criticalTicketEmail?.trim() ?? '',
        helpdeskEmail: values.helpdeskEmail?.trim() ?? '',
        // Blank = no limit.
        ticketMaxOpenPerAgent: values.ticketMaxOpenPerAgent.trim() === '' ? null : Number(values.ticketMaxOpenPerAgent),
        // Blank = no monthly limit on permission hours.
        permissionHoursPerMonth: values.permissionHoursPerMonth.trim() === '' ? null : Number(values.permissionHoursPerMonth),
        // Blank = no paid limit (nothing is LOP); a blank start day is the calendar month.
        paidLeavesPerMonth: values.paidLeavesPerMonth.trim() === '' ? null : Number(values.paidLeavesPerMonth),
        paidPermissionsPerMonth: values.paidPermissionsPerMonth.trim() === '' ? null : Number(values.paidPermissionsPerMonth),
        payrollStartDay: values.payrollStartDay.trim() === '' ? null : Number(values.payrollStartDay),
        // Empty = no technical lead for that line.
        technicalLeadB1Id: values.technicalLeadB1Id || null,
        technicalLeadS4PrivateId: values.technicalLeadS4PrivateId || null,
        technicalLeadS4PublicId: values.technicalLeadS4PublicId || null,
        technicalLeadS4OnPremId: values.technicalLeadS4OnPremId || null,
        // Empty = nobody receives bug reports.
        developerUserId: values.developerUserId || null,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-client-detail'] });
      qc.invalidateQueries({ queryKey: ['my-client'] });
      toast.success('Organization details updated');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error updating organization'),
  });

  const uploadLogoMutation = useMutation({
    mutationFn: (file: File) => {
      const formData = new FormData();
      formData.append('logo', file);
      return api.post('/api/my-client/logo', formData);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-client-detail'] });
      qc.invalidateQueries({ queryKey: ['my-client'] });
      toast.success('Logo updated');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error uploading logo'),
  });

  const removeLogoMutation = useMutation({
    mutationFn: () => api.delete('/api/my-client/logo'),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['my-client-detail'] });
      qc.invalidateQueries({ queryKey: ['my-client'] });
      toast.success('Logo removed');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error removing logo'),
  });

  if (isLoading || !client) return <p className="text-muted-foreground">Loading...</p>;

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">Organization</h1>
        <ScreenHelp className="ml-auto" />
        {/* The Resource planner's working day, slot length and breaks (client request). */}
        <PlannerTemplateButton />
      </div>

      <Card>
        <CardHeader><CardTitle>Organization Information</CardTitle></CardHeader>
        <CardContent>
          {/* License is four read-only rows, so it is *floated* rather than given
              a column of its own: the fields beside it are narrowed to fit, and
              everything past its bottom edge reclaims the full width instead of
              running down a half-page with dead space to its right.

              This works without measuring anything because every row below is a
              grid or flex container, and those establish an independent
              formatting context — a float cannot intrude into one, so each row
              either sits beside the panel or clears it, on its own. Full width
              and unfloated below `sm`, where there is no room to sit beside. */}
          <aside className="mb-6 rounded-lg border bg-muted/20 p-4 sm:float-right sm:ml-6 sm:w-72">
            <h2 className="mb-3 flex items-center gap-1.5 text-sm font-semibold text-foreground">
              License <InfoTip hint="Managed by your platform administrator." />
            </h2>
            {client.license ? (
              <dl className="space-y-3 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Plan</dt>
                  <dd className="font-medium text-foreground">{client.license.plan}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Seats</dt>
                  <dd className="font-medium text-foreground">{client._count.users} / {client.license.maxUsers}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">Expiry</dt>
                  <dd className="font-medium text-foreground">{fmtDate(client.license.expiryDate)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">License status</dt>
                  <dd>
                    <Badge variant={client.license.status === 'ACTIVE' ? 'success' : 'destructive'}>
                      {client.license.status}
                    </Badge>
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="text-sm text-muted-foreground">
                No license on file. Contact your platform administrator.
              </p>
            )}
          </aside>

          <div className="mb-6 flex items-center gap-4">
            {client.logoUrl ? (
              <img src={assetUrl(client.logoUrl)!} alt={client.name} className="size-16 rounded-lg border object-cover" />
            ) : (
              <div className="flex size-16 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Building2 className="size-7" />
              </div>
            )}
            <div className="flex flex-col gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) uploadLogoMutation.mutate(file);
                  e.target.value = '';
                }}
              />
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploadLogoMutation.isPending}
                >
                  {uploadLogoMutation.isPending ? 'Uploading...' : 'Change Logo'}
                </Button>
                {client.logoUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => removeLogoMutation.mutate()}
                    disabled={removeLogoMutation.isPending}
                  >
                    <X className="size-4" /> Remove
                  </Button>
                )}
                <InfoTip hint="PNG or JPG, up to 2MB." />
              </div>

            </div>
          </div>

          <Form {...form}>
            <form onSubmit={form.handleSubmit((v) => updateMutation.mutate(v))} className="space-y-4">
              {/* Identity full-width, contacts in a pair, then the ticket
                  settings and the three option lists three to a row. `sm:` so
                  it collapses to a single column on a narrow screen. */}
              <FormField
                control={form.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Name</FormLabel>
                    <FormControl><Input {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <FormLabel className="mb-2 block">Code</FormLabel>
                  <Input value={client.code} disabled />
                </div>
                <div>
                  {/* A badge, not an input — the status is set by the platform
                      admin, so it sits on the label's own line. */}
                  <div className="flex items-center gap-2">
                    <FormLabel>Organization status</FormLabel>
                    <Badge variant={statusVariant[client.status]}>{client.status}</Badge>
                  </div>
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="contactEmail"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Contact Email</FormLabel>
                      <FormControl><Input type="email" {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="contactPhone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Contact Phone</FormLabel>
                      <FormControl><Input {...field} /></FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* The ticket reopen/close settings, three to a row. Their inputs
                  fill the cell rather than carrying a max-width of their own, or
                  the row reads as ragged against every other one. */}
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="ticketReopenWindowDays"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Days after it is resolved that a ticket can still be reopened. After that, the user raises a new ticket. Bug reports follow it too, counted from the fix.">Ticket reopen window (days)</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={1} max={3650} step={1} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="ticketAutoCloseDays"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Days a resolved client ticket waits for acknowledgement before closing itself. Internal tickets are closed by staff. A fixed bug report the reporter does not close closes itself after this too.">Auto-close after (days)</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={1} max={365} step={1} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="ticketMaxReopens"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="How many times one ticket can be reopened. Once used up, the user raises a new ticket. Bug reports follow the same limit.">No. of Reopens allowed</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={0} max={100} step={1} {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* The three Organization-module option lists. Same control
                  throughout — only the list and the preview differ. */}
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <OptionListField
                  control={form.control}
                  name="dateFormat"
                  label="Date format"
                  listId={listId('DATE_FORMAT')}
                  preview={(code) => formatWithPattern(new Date(), code)}
                />
                <OptionListField
                  control={form.control}
                  name="timeFormat"
                  label="Time format"
                  listId={listId('TIME_FORMAT')}
                  preview={(code) => formatWithPattern(new Date(), code)}
                />
                <OptionListField
                  control={form.control}
                  name="currency"
                  label="Currency"
                  listId={listId('CURRENCY')}
                />
                <FormField
                  control={form.control}
                  name="timeZone"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Times in ticket emails are shown in this zone.">Time zone</LabelWithHint>
                      <Combobox
                        value={field.value}
                        options={timeZoneOptions(field.value)}
                        onChange={(v) => { if (v) field.onChange(v); }}
                        placeholder="Pick a time zone"
                        emptyText="No matching time zone"
                        maxRows={8}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Critical ticket admin: the address, with the switch that turns
                  the emails on sitting beside its label. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="criticalTicketEmail"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center gap-3">
                        <LabelWithHint hint="This address is CC'd on every email about a Critical ticket — a copy of the ticket email itself, not a separate alert.">Critical ticket admin</LabelWithHint>
                        <FormField
                          control={form.control}
                          name="criticalTicketAlerts"
                          render={({ field: alerts }) => (
                            <div className="flex items-center gap-1.5">
                              <Switch checked={alerts.value} onCheckedChange={alerts.onChange} aria-label="CC critical ticket emails" />
                              <span className="text-xs text-muted-foreground">{alerts.value ? 'On' : 'Off'}</span>
                            </div>
                          )}
                        />
                      </div>
                      <FormControl>
                        <Input type="email" placeholder="e.g. support-lead@yourcompany.com" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="helpdeskEmail"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="CC'd on every ticket email — creation, assignment, approvals, resolution, closing and reopening. Leave blank for none.">Helpdesk email</LabelWithHint>
                      <FormControl>
                        <Input type="email" placeholder="e.g. helpdesk@yourcompany.com" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Whether a Clients import welcomes the customer admins it creates (client request). */}
              <FormField
                control={form.control}
                name="welcomeEmailsOnImport"
                render={({ field }) => (
                  <FormItem className="flex items-center gap-3 space-y-0">
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                    <LabelWithHint hint="On: importing clients emails each new customer admin their welcome email, with a temporary password, straight after the import. Off: nothing is emailed on import — send them from Send welcome emails on the Clients screen, which is there either way. Clients added with New Client are always emailed.">Send welcome emails on client import</LabelWithHint>
                  </FormItem>
                )}
              />

              {/* Leave & Permission (client request). */}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="permissionHoursPerMonth"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Permission hours one employee may take in a calendar month (approved and waiting requests both count). A permission request that would go past it is refused, and the form shows the hours left. Leave blank for no limit.">Permission hours allowed per month</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={0} max={744} step={0.25} placeholder="No limit" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="leaveApprovalScope"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Who may approve an employee's leave or permission. Immediate manager: only the manager set on the Employee Master. All levels: any manager above the employee. Managers always see everyone beneath them at every level, and Admins may approve any request.">Leave / permission approval by</LabelWithHint>
                      <Select value={field.value} onValueChange={(v) => { if (v) field.onChange(v); }}>
                        <FormControl>
                          <SelectTrigger className="w-full"><SelectValue placeholder="Pick who approves" /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="IMMEDIATE">Immediate manager only</SelectItem>
                          <SelectItem value="ALL_LEVELS">Immediate manager and managers above</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Paid leave & LOP (client request). */}
              <div className="grid gap-4 sm:grid-cols-3">
                <FormField
                  control={form.control}
                  name="paidLeavesPerMonth"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Leave days paid in one payroll month, any leave type (a half day counts 0.5). Approved leave past it is LOP — shown on the request, in the leave list and export, and as LOP on the attendance day. Requests are counted in the order they were approved; unused days do not carry over. Leave blank for no limit (nothing is LOP).">Paid leaves per month</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={0} max={31} step={0.5} placeholder="No limit" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="paidPermissionsPerMonth"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Permissions paid in one payroll month, counted per permission. Approved permissions past it are LOP. Unused ones do not carry over. Separate from the permission hours limit above. Leave blank for no limit.">Paid permissions per month</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={0} max={100} step={1} placeholder="No limit" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="payrollStartDay"
                  render={({ field }) => {
                    const start = Number(field.value);
                    const valid = Number.isInteger(start) && start >= 1 && start <= 28;
                    const to = !valid || start === 1 ? 'the last day of the month' : `day ${start - 1} of the next month`;
                    return (
                      <FormItem>
                        <LabelWithHint hint="The payroll month the paid leaves and permissions are counted in. It starts on this day and ends the day before it in the next month — e.g. from day 26 to day 25. Day 1 is the calendar month.">Monthly payroll date</LabelWithHint>
                        <div className="flex items-center gap-2 text-sm">
                          <span className="text-muted-foreground">From day</span>
                          <FormControl>
                            <Input type="number" min={1} max={28} step={1} className="w-20" {...field} />
                          </FormControl>
                          <span className="whitespace-nowrap text-muted-foreground">to {to}</span>
                        </div>
                        <FormMessage />
                      </FormItem>
                    );
                  }}
                />
              </div>

              {/* Ticket auto-assignment, for clients that have it switched on. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="ticketMaxOpenPerAgent"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="Auto-assignment skips an agent holding this many open tickets (On Hold, Awaiting and Approval Pending don't count) and gives the ticket to the agent with the fewest. Leave blank for no limit. Manual assignment is never limited.">Max open tickets per agent</LabelWithHint>
                      <FormControl>
                        <Input type="number" min={1} max={1000} step={1} placeholder="No limit" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={form.control}
                  name="defaultIssueType"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="A ticket is auto-assigned on this issue type when its template has no Issue type field, or the field was left blank.">Default issue type</LabelWithHint>
                      <Select value={field.value} onValueChange={(v) => { if (v) field.onChange(v); }}>
                        <FormControl>
                          <SelectTrigger className="w-full"><SelectValue placeholder="Pick an issue type" /></SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="TECHNICAL">Technical</SelectItem>
                          <SelectItem value="FUNCTIONAL">Functional</SelectItem>
                          <SelectItem value="OTHERS">Other</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              <FormField
                control={form.control}
                name="techAssistanceEnabled"
                render={({ field }) => (
                  <FormItem className="flex items-center gap-3 space-y-0">
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                    <LabelWithHint hint="On: tickets go to the product's head functional consultant and move to another one only with a module change; technical help is requested per category on the ticket; the technical leads below are not used. Set the categories on the Option List screen and their consultants on each product.">Technical assistance categories</LabelWithHint>
                  </FormItem>
                )}
              />

              {/* Technical leads (client request): a ticket task ticked "Technical
                  assistance" goes to the lead for the ticket's product line. */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 pt-1 text-base font-semibold text-foreground">
                  Technical leads
                  <InfoTip hint="A task raised for technical assistance on a ticket is assigned to the lead for that ticket's product — SAP Business One, or S/4HANA by the client's deployment model. Leave blank for none." />
                </div>
                <div className="grid gap-4 sm:grid-cols-2">
                  {TECHNICAL_LEAD_FIELDS.map((f) => (
                    <FormField
                      key={f.name}
                      control={form.control}
                      name={f.name}
                      render={({ field }) => (
                        <FormItem>
                          <FormLabel>{f.label}</FormLabel>
                          <Combobox
                            value={field.value || NO_LEAD}
                            options={leadOptions(field.value)}
                            placeholder="Type a name…"
                            emptyText="No staff member matches that"
                            maxRows={5}
                            onChange={(v) => field.onChange(v === NO_LEAD ? '' : v)}
                          />
                          <FormMessage />
                        </FormItem>
                      )}
                    />
                  ))}
                </div>
              </div>

              {/* Ticketing Bug Reporting (client request): every bug report goes to this person. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField
                  control={form.control}
                  name="developerUserId"
                  render={({ field }) => (
                    <FormItem>
                      <LabelWithHint hint="All bugs reported in the ticketing system will go to this person.">Developer</LabelWithHint>
                      <Combobox
                        value={field.value || NO_LEAD}
                        options={leadOptions(field.value)}
                        placeholder="Type a name…"
                        emptyText="No staff member matches that"
                        maxRows={5}
                        onChange={(v) => field.onChange(v === NO_LEAD ? '' : v)}
                      />
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </div>

              {/* Right-aligned, so the eye lands on it after reading down the
                  right-hand column rather than jumping back to the margin. */}
              <div className="flex justify-end pt-2">
                <Button type="submit" disabled={updateMutation.isPending}>
                  {updateMutation.isPending ? 'Saving...' : 'Save'}
                </Button>
              </div>
            </form>
          </Form>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * One Organization setting whose choices are an option list.
 *
 * The list is fetched by id rather than passed in, so each field owns its own
 * query and a slow one never holds up the others. The saved value is always
 * offered even when it is no longer in the list: a Radix Select silently resets
 * a value it cannot match and fires an empty change, which would overwrite the
 * tenant's setting with a blank while the list is still in flight.
 */
function OptionListField({
  control,
  name,
  label,
  listId,
  preview,
  hint,
}: {
  control: Control<OrgValues>;
  name: 'dateFormat' | 'timeFormat' | 'currency';
  label: string;
  listId?: string;
  /** Renders the value as it will actually be seen, beside the code. */
  preview?: (code: string) => string;
  hint?: string;
}) {
  const { data: values = [] } = useQuery<OptionValue[]>({
    queryKey: ['option-list-values', listId],
    queryFn: async () => (await api.get(`/api/option-lists/${listId}/values`)).data,
    enabled: !!listId,
  });

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const options = [
          ...values.filter((v) => v.isActive).sort((a, b) => a.seq - b.seq),
          ...(field.value && !values.some((v) => v.code === field.value)
            ? [{ id: field.value, code: field.value, description: field.value, isActive: true, seq: 999 }]
            : []),
        ];
        return (
          <FormItem>
            {hint ? <LabelWithHint hint={hint}>{label}</LabelWithHint> : <FormLabel>{label}</FormLabel>}
            {/* A real pick is never empty — ignore the empty change Radix fires
                when it resets a value it cannot yet match. */}
            <Select
              value={field.value || undefined}
              onValueChange={(v) => { if (v) field.onChange(v); }}
            >
              <FormControl>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder={`Pick a ${label.toLowerCase()}`} />
                </SelectTrigger>
              </FormControl>
              <SelectContent>
                {options.map((v) => (
                  <SelectItem key={v.id} value={v.code}>
                    <span className="tabular-nums">{v.code}</span>
                    {preview && <span className="ml-2 text-muted-foreground">{preview(v.code)}</span>}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FormMessage />
          </FormItem>
        );
      }}
    />
  );
}

/** A field label with its explanation behind an info icon, shown on hover. */
function LabelWithHint({ children, hint }: { children: React.ReactNode; hint: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <FormLabel>{children}</FormLabel>
      <InfoTip hint={hint} />
    </div>
  );
}

/** The screen's one way of explaining something: an info icon, the text on hover (client request — no hint lines). */
function InfoTip({ hint }: { hint: string }) {
  return (
    <span className="inline-flex">
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <button type="button" aria-label="What this means" className="text-muted-foreground hover:text-foreground">
              <Info className="size-3.5" />
            </button>
          </TooltipTrigger>
          <TooltipContent>{hint}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    </span>
  );
}
