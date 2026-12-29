import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FileText, Mail, Plus, RotateCcw, Search, Star, Trash2, Users, X, Zap } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  DEFAULT_MAIN_RECIPIENTS, DEFAULT_RULES, EMAIL_ONLY_RECIPIENTS, NOTIFICATION_EVENTS, NOTIFICATION_RECIPIENTS,
  eventDomain, expandRows, groupRules, recipientLabel,
} from './email-config/notificationMeta';
import type { EventDomain, EventRow, EventTarget, NotificationRule } from './email-config/notificationMeta';
import ScreenHelp from '@/components/ScreenHelp';

/** A column heading: its icon, then its label (same as the other list screens). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

/** A draft row carries a local key so React keeps each row's controls while rows are added and removed. */
type DraftRow = EventRow & { key: number };
let nextKey = 1;
const toDraft = (rules: NotificationRule[]): DraftRow[] =>
  groupRules(rules).map((r) => ({ ...r, targets: r.targets.map((t) => ({ ...t })), key: nextKey++ }));
const canonical = (rows: EventRow[]) => JSON.stringify(expandRows(rows));

/** One recipient line, in both columns, so a name and its Email / Bell sit side by side. */
const LINE = 'flex h-8 items-center';

/**
 * Email Configuration — one row per ticket event; each recipient on it has its
 * own Email / Bell. This is what the ticket emails and bells follow. Stored as
 * rules per distinct mode (`expandRows`), which the backend reads unchanged.
 * The whole table is a draft until Save.
 */
export default function EmailConfigurationPage() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // Tickets and Change Requests in one table, told apart by this filter (client request).
  const [domain, setDomain] = useState<'ALL' | EventDomain | 'OTHER'>('ALL');
  const inDomain = (event: string) => domain === 'ALL' || !event || eventDomain(event) === domain;
  // Search by event name (client request); a row still being set up (no event yet) always shows.
  const [q, setQ] = useState('');
  const matches = (event: string) => {
    const needle = q.trim().toLowerCase();
    if (!needle || !event) return true;
    const label = NOTIFICATION_EVENTS.find((e) => e.value === event)?.label ?? event;
    return label.toLowerCase().includes(needle) || event.toLowerCase().includes(needle);
  };
  const shown = (event: string) => inDomain(event) && matches(event);
  // The "Other" emails — fixed recipients, only their wording is a template (client request).
  const { data: others = [] } = useQuery<{ event: string; label: string; recipient: { key: string; label: string } }[]>({
    queryKey: ['email-template-others'],
    queryFn: async () => (await api.get('/api/email-templates/other')).data,
  });
  const { data: templated = [] } = useQuery<string[]>({
    queryKey: ['email-template-events'],
    queryFn: async () => (await api.get('/api/email-templates/events')).data,
  });
  const { data: saved, isLoading } = useQuery<NotificationRule[]>({
    queryKey: ['notification-rules'],
    queryFn: async () => (await api.get('/api/notification-rules')).data,
  });

  const [rows, setRows] = useState<DraftRow[]>([]);
  // Re-hydrate when the saved *content* changes, not the object identity, so a
  // refetch on window focus doesn't wipe edits (adjusted during render).
  const savedKey = saved ? canonical(groupRules(saved)) : '';
  const [hydratedKey, setHydratedKey] = useState('');
  if (saved && savedKey !== hydratedKey) {
    setHydratedKey(savedKey);
    setRows(toDraft(saved));
  }

  // Events switched off (client request): they send nothing until switched back on.
  const { data: savedOff } = useQuery<string[]>({
    queryKey: ['notification-rules', 'disabled'],
    queryFn: async () => (await api.get('/api/notification-rules/disabled')).data,
  });
  const [off, setOff] = useState<string[]>([]);
  const savedOffKey = savedOff ? JSON.stringify([...savedOff].sort()) : '';
  const [hydratedOffKey, setHydratedOffKey] = useState('');
  if (savedOff && savedOffKey !== hydratedOffKey) {
    setHydratedOffKey(savedOffKey);
    setOff(savedOff);
  }
  const offChanged = !!savedOff && JSON.stringify([...off].sort()) !== savedOffKey;
  const toggleEvent = (event: string, on: boolean) =>
    setOff((xs) => (on ? xs.filter((e) => e !== event) : [...new Set([...xs, event])]));

  // The starred recipient per event (client request): one email, the star in To, the rest on CC.
  const { data: savedMain } = useQuery<Record<string, string>>({
    queryKey: ['notification-rules', 'main'],
    queryFn: async () => (await api.get('/api/notification-rules/main-recipients')).data,
  });
  const [main, setMain] = useState<Record<string, string>>({});
  const savedMainKey = savedMain ? JSON.stringify(Object.entries(savedMain).sort()) : '';
  const [hydratedMainKey, setHydratedMainKey] = useState('');
  if (savedMain && savedMainKey !== hydratedMainKey) {
    setHydratedMainKey(savedMainKey);
    setMain(savedMain);
  }
  // A star counts only on a recipient the event still emails.
  const liveMain = useMemo(() => Object.fromEntries(rows.flatMap((r) =>
    r.event && main[r.event] && r.targets.some((t) => t.recipient === main[r.event] && t.email) ? [[r.event, main[r.event]]] : [])), [rows, main]);
  const mainChanged = !!savedMain && JSON.stringify(Object.entries(liveMain).sort()) !== savedMainKey;
  const toggleStar = (event: string, recipient: string) =>
    setMain((m) => {
      const next = { ...m };
      if (next[event] === recipient) delete next[event];
      else next[event] = recipient;
      return next;
    });

  const dirty = useMemo(() => (!!saved && canonical(rows) !== savedKey) || offChanged || mainChanged, [rows, saved, savedKey, offChanged, mainChanged]);

  const save = useMutation({
    mutationFn: async (rules: NotificationRule[]) =>
      (await api.put('/api/notification-rules', { rules, disabledEvents: off, mainRecipients: liveMain })).data,
    onSuccess: (data: NotificationRule[]) => {
      qc.setQueryData(['notification-rules'], data);
      qc.setQueryData(['notification-rules', 'disabled'], off);
      qc.setQueryData(['notification-rules', 'main'], liveMain);
      qc.invalidateQueries({ queryKey: ['email-templates'] });
      toast.success('Email configuration saved');
    },
    onError: (e: { response?: { data?: { message?: string | string[] } } }) => {
      const m = e.response?.data?.message;
      toast.error(Array.isArray(m) ? m[0] : m || 'Could not save the email configuration');
    },
  });

  const patchRow = (key: number, change: Partial<EventRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const patchTarget = (row: DraftRow, recipient: string, change: Partial<EventTarget>) =>
    patchRow(row.key, { targets: row.targets.map((t) => (t.recipient === recipient ? { ...t, ...change } : t)) });

  const toggleRecipient = (row: DraftRow, value: string) => {
    const has = row.targets.some((t) => t.recipient === value);
    patchRow(row.key, {
      targets: has
        ? row.targets.filter((t) => t.recipient !== value)
        : [...row.targets, { recipient: value, email: true, bell: false }],
    });
  };

  const usedEvents = new Set(rows.map((r) => r.event).filter(Boolean));

  const onSave = () => {
    for (const r of rows) {
      const name = NOTIFICATION_EVENTS.find((e) => e.value === r.event)?.label;
      if (!r.event) return toast.error('Pick an event for every row');
      if (!r.targets.length) return toast.error(`${name}: add at least one recipient`);
      const idle = r.targets.find((t) => !t.email && !t.bell);
      if (idle) return toast.error(`${name}: tick Email, Bell or both for ${recipientLabel(idle.recipient)}`);
    }
    save.mutate(expandRows(rows));
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold">Email Configuration</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Who is notified on each ticket and change request event, and how. Emails and bells follow this table; each event's email wording is its template.
            Star a recipient to send that event as one email: the starred recipient in To, everyone else it emails on CC.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ScreenHelp />
          {dirty && (
            <Button variant="outline" onClick={() => { if (saved) setRows(toDraft(saved)); if (savedOff) setOff(savedOff); if (savedMain) setMain(savedMain); }} disabled={save.isPending}>
              Discard
            </Button>
          )}
          <Button onClick={onSave} disabled={!dirty || save.isPending}>
            {save.isPending ? 'Saving...' : 'Save'}
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search events…" className="h-8 pl-8" />
        </div>
        <Select value={domain} onValueChange={(v) => { if (v) setDomain(v as typeof domain); }}>
          <SelectTrigger size="sm" className="w-44"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="ALL">All events</SelectItem>
            <SelectItem value="TICKET">Tickets</SelectItem>
            <SelectItem value="CR">Change Requests</SelectItem>
            <SelectItem value="BUG">Bug Reports</SelectItem>
            <SelectItem value="LEAVE">Leave &amp; Permission</SelectItem>
            <SelectItem value="OTHER">Other emails</SelectItem>
          </SelectContent>
        </Select>
{domain !== 'OTHER' && (<>
        <Button
          variant="outline"
          size="sm"
          disabled={usedEvents.size >= NOTIFICATION_EVENTS.length}
          title={usedEvents.size >= NOTIFICATION_EVENTS.length ? 'Every event already has a row' : undefined}
          onClick={() => setRows((rs) => [...rs, { event: '', targets: [], key: nextKey++ }])}
        >
          <Plus className="size-4" /> Add row
        </Button>
        <Button variant="ghost" size="sm" onClick={() => { setRows(toDraft(DEFAULT_RULES)); setMain(DEFAULT_MAIN_RECIPIENTS); }}>
          <RotateCcw className="size-4" /> Reset to defaults
        </Button>
</>)}
      </div>

      {domain === 'OTHER' ? (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead className="w-1/2 border-r"><HeadLabel icon={Zap}>Email</HeadLabel></TableHead>
                <TableHead className="w-1/2 border-r whitespace-nowrap"><HeadLabel icon={Users}>Sent to</HeadLabel></TableHead>
                <TableHead className="w-px"><span className="text-xs font-semibold text-muted-foreground">Actions</span></TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {others.map((o) => (
                <TableRow key={o.event}>
                  <TableCell className="border-r">{o.label}</TableCell>
                  {/* Fixed by the flow that sends it — shown, not changeable. */}
                  <TableCell className="border-r text-sm text-muted-foreground">{o.recipient.label}</TableCell>
                  <TableCell>
                    <Button variant="ghost" size="icon" className="size-8 text-muted-foreground hover:text-foreground" title="Email template" aria-label="Email template"
                      onClick={() => navigate(`/admin/email-configuration/templates/${o.event}`)}>
                      <FileText className="size-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="w-1/2 border-r"><HeadLabel icon={Zap}>Event</HeadLabel></TableHead>
              <TableHead className="w-px border-r whitespace-nowrap"><HeadLabel icon={Users}>Email recipient</HeadLabel></TableHead>
              <TableHead className="w-1/2 border-r whitespace-nowrap"><HeadLabel icon={Mail}>Communication mode</HeadLabel></TableHead>
              <TableHead className="w-px"><span className="text-xs font-semibold text-muted-foreground">Actions</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.filter((r) => shown(r.event)).length === 0 ? (
              <TableRow><TableCell colSpan={4} className="py-8 text-center text-sm text-muted-foreground">{q.trim() ? 'No event matches your search.' : 'No rows — add one, or reset to the defaults.'}</TableCell></TableRow>
            ) : (
              rows.filter((r) => shown(r.event)).map((row) => (
                <TableRow key={row.key} className={row.event && off.includes(row.event) ? 'opacity-60' : undefined}>
                  {/* The on/off switch sits beside the event's name (client request) — no column of its own. */}
                  <TableCell className="border-r align-top">
                    <div className="flex items-center gap-2">
                      <Switch
                        checked={!row.event || !off.includes(row.event)}
                        disabled={!row.event}
                        onCheckedChange={(v) => row.event && toggleEvent(row.event, v)}
                        title={row.event && off.includes(row.event) ? 'Off — this event sends nothing' : 'On'}
                        aria-label="Event enabled"
                      />
                    <Select value={row.event || undefined} onValueChange={(v) => { if (v) patchRow(row.key, { event: v }); }}>
                      <SelectTrigger className="h-8 w-full min-w-0 border-0 bg-transparent px-1 shadow-none dark:bg-transparent"><SelectValue placeholder="Pick an event" /></SelectTrigger>
                      <SelectContent>
                        {/* Each event has one row, so an event another row holds is not offered. */}
                        {NOTIFICATION_EVENTS.filter((e) => (e.value === row.event || !usedEvents.has(e.value)) && inDomain(e.value)).map((e) => (
                          <SelectItem key={e.value} value={e.value}>{e.label}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    </div>
                  </TableCell>
                  <TableCell className="border-r align-top whitespace-nowrap">
                    <div className="flex flex-col gap-1">
                      {row.targets.map((t) => {
                        const starred = !!row.event && liveMain[row.event] === t.recipient;
                        return (
                        <div key={t.recipient} className={`${LINE} gap-1`}>
                          {/* The star (client request): this recipient in To, everyone else emailed on CC — one email. */}
                          <button
                            type="button"
                            disabled={!row.event || !t.email}
                            onClick={() => row.event && toggleStar(row.event, t.recipient)}
                            className={`rounded p-0.5 ${t.email && row.event ? 'hover:bg-amber-100' : 'invisible'}`}
                            title={starred
                              ? 'Main recipient: one email to them, everyone else emailed on CC. Click to send separate emails again.'
                              : 'Make the main recipient: send one email to them, with everyone else emailed on CC'}
                            aria-label={starred ? `Unstar ${recipientLabel(t.recipient)}` : `Star ${recipientLabel(t.recipient)}`}
                          >
                            <Star className={`size-4 ${starred ? 'fill-amber-400 text-amber-500' : 'text-muted-foreground'}`} />
                          </button>
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary">
                            {recipientLabel(t.recipient)}
                            <button
                              type="button"
                              onClick={() => toggleRecipient(row, t.recipient)}
                              className="rounded-full hover:bg-primary/20"
                              aria-label={`Remove ${recipientLabel(t.recipient)}`}
                            >
                              <X className="size-3" />
                            </button>
                          </span>
                          {starred && <span className="text-[11px] font-medium text-amber-600">To</span>}
                        </div>
                        );
                      })}
                      <div className={LINE}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button variant="outline" size="sm" className="h-7 px-2 text-xs">
                              <Plus className="size-3.5" /> {row.targets.length ? 'Edit' : 'Add recipient'}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="start" className="w-52">
                            {NOTIFICATION_RECIPIENTS.map((r) => (
                              <DropdownMenuCheckboxItem
                                key={r.value}
                                checked={row.targets.some((t) => t.recipient === r.value)}
                                onSelect={(e) => e.preventDefault()}
                                onCheckedChange={() => toggleRecipient(row, r.value)}
                              >
                                {r.label}
                              </DropdownMenuCheckboxItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="border-r align-top">
                    <div className="flex flex-col gap-1">
                      {row.targets.map((t) => {
                        const emailOnly = EMAIL_ONLY_RECIPIENTS.includes(t.recipient);
                        return (
                          <div key={t.recipient} className={`${LINE} gap-4 whitespace-nowrap`}>
                            <label className="flex cursor-pointer items-center gap-1.5 text-sm">
                              <Checkbox checked={t.email} onCheckedChange={(v) => patchTarget(row, t.recipient, { email: v === true })} />
                              Email
                            </label>
                            <label
                              className={`flex items-center gap-1.5 text-sm ${emailOnly ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
                              title={emailOnly ? 'The helpdesk email is an address, not a user — it gets the email only' : undefined}
                            >
                              <Checkbox
                                checked={t.bell}
                                disabled={emailOnly}
                                onCheckedChange={(v) => patchTarget(row, t.recipient, { bell: v === true })}
                              />
                              Bell
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </TableCell>
                  <TableCell className="align-top whitespace-nowrap">
                    {row.event && templated.includes(row.event) && (
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground hover:text-foreground"
                        title="Email template"
                        aria-label="Email template"
                        onClick={() => {
                          // The template page reads the saved recipients — save first.
                          if (dirty) return toast.error('Save your changes first, then open the email template');
                          navigate(`/admin/email-configuration/templates/${row.event}`);
                        }}
                      >
                        <FileText className="size-4" />
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground hover:text-destructive"
                      onClick={() => setRows((rs) => rs.filter((r) => r.key !== row.key))}
                      title="Delete row"
                      aria-label="Delete row"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      )}
    </div>
  );
}
