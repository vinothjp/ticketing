import { useMemo, useState, type ReactNode, type SyntheticEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlignLeft, AtSign, Bug, CalendarClock, CircleDot, Clock, Flag, Hash, ListChecks, MessageSquare, MessageSquareReply,
  Pencil, Play, Plus, Timer, Trash2, User, UserCog, type LucideIcon,
} from 'lucide-react';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { useDateFormat } from '@/lib/dateFormat';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/ui/combobox';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { OptionSelect } from '../OptionSelect';
import { crOptionsQuery } from '../changeRequestMeta';
import ReopenReasonDialog, { TimeAndReopens, type ReopenEntry } from './ReopenReasonDialog';

interface Scenario {
  id: string; seq: number; scenario: string; startAt?: string | null; endAt?: string | null;
  clientRepresentative?: string | null; status?: 'PASS' | 'FAIL' | null; clientRemarks?: string | null;
  ownership?: string | null; consultantRemarks?: string | null;
}
interface TimeLog { id: string; hours: number; note?: string | null; userName?: string | null; createdAt: string }
interface Defect {
  id: string; defectNumber: number; scenarioId?: string | null; scenarioSeq?: number | null; description: string;
  assigneeUserId?: string | null; assigneeName?: string | null; status: string; comments?: string | null;
  timeSpent: number; timeLogs: TimeLog[];
  /** Each time it was taken back out of Fixed, and why. */
  reopens?: ReopenEntry[];
}
interface UatView {
  startedAt?: string | null; startedByName?: string | null; closedAt?: string | null; closedByName?: string | null;
  editable: boolean; providerEditable: boolean; scenarios: Scenario[]; defects: Defect[];
  /** What still stands in the way of UAT closure (every scenario passed, every defect fixed). */
  closureBlockers?: string[];
}
type StaffUser = { id: string; username: string; name?: string | null; isActive?: boolean };

const defectCode = (n: number) => `D-${String(n).padStart(3, '0')}`;
/** A solved defect — matched by label, as the server does. */
const isFixed = (s?: string | null) => (s ?? '').trim().toLowerCase() === 'fixed';
// "2026-12-07T10:30" for <input type="datetime-local">, in the browser's own zone.
const toLocalInput = (v?: string | null) => {
  if (!v) return '';
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

/**
 * UAT (client request; it replaced the old UAT fields). The customer kicks it
 * off, records the scenarios they test and raises defects against them, then
 * closes it; the provider adds consultant remarks, assigns and works the
 * defects and logs time on them. Editable from Implementation until UAT
 * closure (client request), which needs every scenario passed and every defect
 * fixed, moves the change to Release and locks UAT for both sides.
 *
 * `side` picks the routes and the controls: the customer's columns are theirs,
 * consultant remarks / assignee / status / time are the provider's. The scenarios
 * themselves are written by the Admin / functional agent at Implementation
 * (client request — `mode="scenarios"`); the customer marks them Pass / Fail.
 */
export default function UatPanel({
  crId, side, handler = false, userId, mode = 'uat',
}: {
  crId: string; side: 'customer' | 'provider'; handler?: boolean; userId?: string;
  /** `scenarios`: the Scenarios grid alone — the provider writes them at Implementation (client request). */
  mode?: 'uat' | 'scenarios';
}) {
  const qc = useQueryClient();
  const { fmtDateTime } = useDateFormat();
  const { confirm, ConfirmDialog } = useConfirm();
  const customer = side === 'customer';
  const base = customer ? `/api/my-change-requests/${crId}/uat` : `/api/change-requests/${crId}/uat`;
  const key = ['cr-uat', side, crId];

  const { data: uat } = useQuery<UatView>({ queryKey: key, queryFn: async () => (await api.get(base)).data });
  // Who a defect can go to — the same people as the Implementation tasks
  // (client request): the client's consultants for the CR's product, plus the
  // functional agent; a CR with no product still offers every staff member.
  const { data: staff = [] } = useQuery<StaffUser[]>({
    queryKey: ['change-requests', crId, 'task-assignees'],
    queryFn: async () => {
      const r = (await api.get(`/api/change-requests/${crId}/task-assignees`)).data as { scoped: boolean; users: StaffUser[] };
      return r.scoped ? r.users : (await api.get('/api/users')).data;
    },
    enabled: !customer && handler,
  });

  const [scenarioEdit, setScenarioEdit] = useState<Scenario | 'new' | null>(null);
  const [defectEdit, setDefectEdit] = useState<Defect | 'new' | null>(null);
  const [timeFor, setTimeFor] = useState<Defect | null>(null);
  // Marking a defect Fixed asks for the time the fix took first (client request).
  const [fixing, setFixing] = useState<{ defect: Defect; status: string } | null>(null);
  // Fixed → back to work asks why (client request).
  const [reopening, setReopening] = useState<{ defect: Defect; status: string } | null>(null);
  const [filter, setFilter] = useState<string>('');

  const refresh = (data?: UatView) => {
    if (data) qc.setQueryData(key, data);
    qc.invalidateQueries({ queryKey: key });
    qc.invalidateQueries({ queryKey: customer ? ['my-change-requests'] : ['change-requests'] });
  };
  const err = (e: any) => toast.error(e.response?.data?.message || 'Could not save');
  const post = (path: string, body?: unknown) => api.post(`${base}${path}`, body).then((r) => r.data as UatView);
  const patch = (path: string, body: unknown) => api.patch(`${base}${path}`, body).then((r) => r.data as UatView);
  const del = (path: string) => api.delete(`${base}${path}`).then((r) => r.data as UatView);

  const kickoff = useMutation({ mutationFn: () => post('/kickoff'), onSuccess: (d) => { refresh(d); toast.success('UAT kicked off'); }, onError: err });
  const closeUat = useMutation({ mutationFn: () => post('/close'), onSuccess: (d) => { refresh(d); toast.success('UAT closed — moved to Release'); }, onError: err });
  // The customer's Pass / Not tested, picked in the grid.
  const quickScenario = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/scenarios/${id}`, { status }),
    onSuccess: (d) => { refresh(d); toast.success('Scenario updated'); }, onError: err,
  });
  const removeScenario = useMutation({ mutationFn: (id: string) => del(`/scenarios/${id}`), onSuccess: (d) => { refresh(d); toast.success('Scenario deleted'); }, onError: err });
  const removeDefect = useMutation({ mutationFn: (id: string) => del(`/defects/${id}`), onSuccess: (d) => { refresh(d); toast.success('Defect deleted'); }, onError: err });
  // Assignee and Status are picked straight in the grid (client request); each
  // pick saves just that field — the PATCH is partial.
  const quickDefect = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patch(`/defects/${id}`, body),
    onSuccess: (d) => { refresh(d); toast.success('Defect saved'); }, onError: err,
  });
  const { data: statusOpts = [] } = useQuery({ ...crOptionsQuery('defect_status'), enabled: !customer });

  const scenarios = useMemo(() => uat?.scenarios ?? [], [uat]);
  const defects = (uat?.defects ?? []).filter((d) => !filter || (filter === '__none__' ? !d.scenarioId : d.scenarioId === filter));
  const scenarioLabel = (id?: string | null) => {
    const s = scenarios.find((x) => x.id === id);
    return s ? `${s.seq}. ${s.scenario}` : '—';
  };

  if (!uat) return <p className="text-sm text-muted-foreground">Loading UAT…</p>;
  const started = !!uat.startedAt;
  // Both sides lock on UAT closure (client request).
  const open = (customer ? uat.editable : uat.providerEditable) && started;
  const blockers = uat.closureBlockers ?? [];
  const stop = { onClick: (e: SyntheticEvent) => e.stopPropagation() };

  // The scenarios are the provider's (client request): the Admin / functional
  // agent write them from Implementation until UAT closure — one the customer
  // has marked keeps its wording and can't be deleted; the customer marks them
  // Pass / Fail once they have kicked UAT off.
  const providerEdit = !customer && handler && uat.providerEditable;
  const customerMark = customer && uat.editable && started;
  // The action column only when someone can act on a row (none on a closed CR / for a reader).
  const rowActions = providerEdit || customerMark;

  const scenarioGrid = (
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Scenarios</h3>
          {providerEdit && <Button size="sm" variant="outline" onClick={() => setScenarioEdit('new')}><Plus className="size-3.5" />Add scenario</Button>}
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <Table className={mode === 'scenarios' ? '' : 'min-w-[64rem]'}>
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead className="w-px border-r"><HeadLabel icon={Hash}>S.no</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={ListChecks}>Scenario</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={CalendarClock}>Start</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={CalendarClock}>End</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={User}>Client representative</HeadLabel></TableHead>
                {/* The customer's verdict belongs to UAT — not shown at Implementation (client request). */}
                {mode === 'uat' && <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>}
                {mode === 'uat' && <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Client remarks</HeadLabel></TableHead>}
                <TableHead className="border-r"><HeadLabel icon={UserCog}>Ownership</HeadLabel></TableHead>
                <TableHead className={rowActions ? 'border-r' : ''}><HeadLabel icon={MessageSquareReply}>Consultant remarks</HeadLabel></TableHead>
                {rowActions && <TableHead className="w-px" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {scenarios.length === 0 ? (
                <TableRow className="hover:bg-transparent"><TableCell colSpan={(mode === 'uat' ? 9 : 7) + (rowActions ? 1 : 0)} className="text-center text-muted-foreground">No scenarios yet.</TableCell></TableRow>
              ) : scenarios.map((s) => (
                <TableRow key={s.id}>
                  <TableCell className="border-r font-mono text-xs text-muted-foreground">{s.seq}</TableCell>
                  <TableCell className="border-r">{clip(s.scenario)}</TableCell>
                  <TableCell className="border-r whitespace-nowrap">{s.startAt ? fmtDateTime(s.startAt) : '—'}</TableCell>
                  <TableCell className="border-r whitespace-nowrap">{s.endAt ? fmtDateTime(s.endAt) : '—'}</TableCell>
                  <TableCell className="border-r">{clip(s.clientRepresentative)}</TableCell>
                  {mode === 'uat' && (
                    <TableCell className="border-r whitespace-nowrap" {...stop}>
                      {/* The customer picks Pass / Fail straight in the grid (client request);
                          Fail asks for their remarks first. */}
                      {customerMark ? (
                        <Combobox bare size="sm" className="w-32" inputClassName="text-xs font-bold uppercase" value={s.status ?? ''}
                          options={[{ value: '', label: 'Not tested' }, { value: 'PASS', label: 'Pass' }, { value: 'FAIL', label: 'Fail' }]}
                          placeholder="Not tested" maxRows={3} disabled={quickScenario.isPending}
                          onChange={(v) => {
                            if (v === (s.status ?? '')) return;
                            if (v === 'FAIL' && !s.clientRemarks?.trim()) setScenarioEdit({ ...s, status: 'FAIL' });
                            else quickScenario.mutate({ id: s.id, status: v });
                          }} />
                      ) : s.status ? (
                        <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${s.status === 'PASS' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300' : 'bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300'}`}>{s.status}</span>
                      ) : <span className="text-muted-foreground">—</span>}
                    </TableCell>
                  )}
                  {mode === 'uat' && <TableCell className="border-r">{clip(s.clientRemarks)}</TableCell>}
                  <TableCell className="border-r">{clip(ownerLabel(s.ownership))}</TableCell>
                  <TableCell className={rowActions ? 'border-r' : ''}>{clip(s.consultantRemarks)}</TableCell>
                  {rowActions && <TableCell className="w-px whitespace-nowrap" {...stop}>
                    {(providerEdit || customerMark) && (
                      <div className="flex justify-end">
                        <Button size="icon" variant="ghost" className="size-8" title={customer ? 'Pass / Fail' : s.status ? 'Edit consultant remarks' : 'Edit'} onClick={() => setScenarioEdit(s)}><Pencil className="size-4" /></Button>
                        {providerEdit && !s.status && (
                          <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Delete"
                            onClick={async () => { if (await confirm({ title: `Delete scenario ${s.seq}?`, description: 'Its defects stay, without a scenario.', confirmText: 'Delete', destructive: true })) removeScenario.mutate(s.id); }}>
                            <Trash2 className="size-4" />
                          </Button>
                        )}
                      </div>
                    )}
                  </TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>
  );
  const dialogs = (
    <>
      {scenarioEdit && (
        <ScenarioDialog key={scenarioEdit === 'new' ? 'new' : scenarioEdit.id} row={scenarioEdit} customer={customer}
          onClose={() => setScenarioEdit(null)}
          save={(body) => (scenarioEdit === 'new' ? post('/scenarios', body) : patch(`/scenarios/${scenarioEdit.id}`, body))}
          onSaved={(d) => { refresh(d); setScenarioEdit(null); toast.success('Scenario saved'); }} onError={err} />
      )}
      {ConfirmDialog}
    </>
  );

  // ---- Implementation: the scenarios grid alone ----
  if (mode === 'scenarios') return <div className="space-y-2">{scenarioGrid}{dialogs}</div>;

  // ---- before kickoff: only the customer's kickoff — the scenarios appear in UAT
  // once UAT is kicked off (client request; the provider edits them at Implementation) ----
  if (!started) {
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed p-4">
          <p className="text-sm text-muted-foreground">
            {!uat.editable ? 'UAT opens once the change reaches Implementation.'
              : customer ? 'Kick off UAT to mark the scenarios Pass or Fail and raise any defects you find.'
                : 'Waiting for the customer to kick off UAT.'}
          </p>
          {customer && uat.editable && (
            <Button size="sm" disabled={kickoff.isPending} onClick={() => kickoff.mutate()}><Play className="size-3.5" />UAT kickoff</Button>
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  const mayEditDefect = (d: Defect) => !customer && open && (handler || (!!userId && d.assigneeUserId === userId));
  const staffOptions = [{ value: '', label: 'Unassigned' }, ...staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }))];
  // Active statuses, plus a defect's current one if it has since been retired.
  const statusChoices = (current: string) => {
    const active = statusOpts.filter((o) => o.isActive).map((o) => ({ value: o.value, label: o.label }));
    return active.some((o) => o.value === current) || !current ? active : [{ value: current, label: current }, ...active];
  };

  return (
    <div className="space-y-5">
      {/* State and the customer's closure button. */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 px-4 py-2.5">
        <div className="text-sm">
          <span className="text-muted-foreground">Kicked off {fmtDateTime(uat.startedAt)}{uat.startedByName ? ` by ${uat.startedByName}` : ''}</span>
          {uat.closedAt
            ? <span className="ml-2 rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">Closed {fmtDateTime(uat.closedAt)}{uat.closedByName ? ` by ${uat.closedByName}` : ''}</span>
            : <span className="ml-2 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-medium text-amber-700 dark:text-amber-400">In progress</span>}
        </div>
        {/* Closure waits for every scenario passed and every defect fixed (client
            request); the reason shows on hover — a span, since a disabled
            button shows no tooltip. */}
        {customer && open && !uat.closedAt && (
          <span title={blockers.length ? `UAT can't be closed yet:\n${blockers.join('\n')}` : 'Close UAT and move the change on to Release'}>
            <Button size="sm" variant="outline" disabled={closeUat.isPending || blockers.length > 0}
              onClick={async () => {
                if (await confirm({ title: 'Close UAT?', description: 'This moves the change on to Release. UAT is then locked — scenario results and defects can no longer be changed.', confirmText: 'Close UAT' })) closeUat.mutate();
              }}>
              <Flag className="size-3.5" />UAT closure
            </Button>
          </span>
        )}
      </div>

      {/* ---- Grid 1: scenarios ---- */}
      {scenarioGrid}

      {/* ---- Grid 2: defects ---- */}
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">Defects</h3>
          <div className="flex items-center gap-2">
            {/* The scenario filter (client request). */}
            <select value={filter} onChange={(e) => setFilter(e.target.value)}
              className="h-8 rounded-md border border-input bg-background px-2 text-sm">
              <option value="">All scenarios</option>
              {scenarios.map((s) => <option key={s.id} value={s.id}>{s.seq}. {s.scenario}</option>)}
              <option value="__none__">No scenario</option>
            </select>
            {customer && open && <Button size="sm" variant="outline" onClick={() => setDefectEdit('new')}><Plus className="size-3.5" />Add defect</Button>}
          </div>
        </div>
        <div className="overflow-x-auto rounded-lg border">
          <Table className="min-w-[56rem]">
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead className="w-px border-r"><HeadLabel icon={Bug}>Defect ID</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={ListChecks}>Scenario</HeadLabel></TableHead>
                <TableHead className="min-w-64 border-r"><HeadLabel icon={AlignLeft}>Description</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={AtSign}>Assignee</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Comments</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={Clock}>Time spent</HeadLabel></TableHead>
                {!customer && <TableHead className="w-px border-r"><HeadLabel icon={Timer}>Log time</HeadLabel></TableHead>}
                <TableHead className="w-px" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {defects.length === 0 ? (
                <TableRow className="hover:bg-transparent"><TableCell colSpan={customer ? 8 : 9}className="text-center text-muted-foreground">{filter ? 'No defects for this scenario.' : 'No defects raised.'}</TableCell></TableRow>
              ) : defects.map((d) => (
                <TableRow key={d.id}>
                  <TableCell className="border-r font-mono text-xs whitespace-nowrap text-muted-foreground">{defectCode(d.defectNumber)}</TableCell>
                  {/* One line: the scenario's number and its name cut short, the full
                      name on hover — wrapping it squeezed the Description to nothing. */}
                  <TableCell className="border-r">
                    {d.scenarioId
                      ? <span className="block max-w-44 truncate whitespace-nowrap" title={scenarioLabel(d.scenarioId)}>{scenarioLabel(d.scenarioId)}</span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="min-w-64 border-r">{clip2(d.description)}</TableCell>
                  <TableCell className="border-r whitespace-nowrap" {...stop}>
                    {/* A Fixed defect keeps its assignee until it is moved back (client request). */}
                    {handler && mayEditDefect(d) && !isFixed(d.status) ? (
                      <Combobox bare size="sm" className="w-44" value={d.assigneeUserId ?? ''} options={withCurrent(staffOptions, d)} placeholder="Unassigned" maxRows={5}
                        leading={d.assigneeName ? <Initials name={d.assigneeName} /> : undefined}
                        disabled={quickDefect.isPending}
                        onChange={(v) => { if (v !== (d.assigneeUserId ?? '')) quickDefect.mutate({ id: d.id, body: { assigneeUserId: v || null } }); }} />
                    ) : d.assigneeName
                      ? <span className="flex items-center gap-2" title={isFixed(d.status) && handler ? 'Fixed — move it back to In progress to reassign it' : undefined}><Initials name={d.assigneeName} /><span className="max-w-28 truncate">{d.assigneeName}</span></span>
                      : <span className="text-muted-foreground">Unassigned</span>}
                  </TableCell>
                  <TableCell className="border-r whitespace-nowrap" {...stop}>
                    {mayEditDefect(d) ? (
                      <Combobox bare size="sm" className="w-36" inputClassName="text-xs font-bold uppercase" value={d.status} options={statusChoices(d.status)} placeholder="Status" maxRows={5}
                        disabled={quickDefect.isPending}
                        onChange={(v) => {
                          if (!v || v === d.status) return;
                          // Only a defect with no time logged asks for it (client request).
                          if (isFixed(v) && !isFixed(d.status) && !d.timeSpent) setFixing({ defect: d, status: v });
                          else if (isFixed(d.status) && !isFixed(v)) setReopening({ defect: d, status: v });
                          else quickDefect.mutate({ id: d.id, body: { status: v } });
                        }} />
                    ) : <span className="rounded bg-muted px-1.5 py-0.5 text-xs font-bold uppercase">{d.status}</span>}
                  </TableCell>
                  <TableCell className="border-r">{clip2(d.comments)}</TableCell>
                  <TableCell className={`border-r tabular-nums whitespace-nowrap ${d.timeSpent ? 'font-semibold' : 'text-muted-foreground'}`}>{d.timeSpent ? `${d.timeSpent} h` : '—'}</TableCell>
                  {!customer && (
                    <TableCell className="w-px border-r whitespace-nowrap" {...stop}>
                      <Button size="icon" variant="ghost" className="size-8 disabled:opacity-40"
                        title={!mayEditDefect(d) ? 'Only the assignee, the functional agent or an Admin can log time'
                          : isFixed(d.status) ? 'Fixed — move it back to In progress to log more time' : 'Log time on this defect'}
                        disabled={!mayEditDefect(d) || isFixed(d.status)} onClick={() => setTimeFor(d)}>
                        <Clock className="size-4" />
                      </Button>
                    </TableCell>
                  )}
                  <TableCell className="w-px whitespace-nowrap" {...stop}>
                    <div className="flex justify-end">
                      {(customer ? open : mayEditDefect(d)) && (
                        <Button size="icon" variant="ghost" className="size-8" title="Edit" onClick={() => setDefectEdit(d)}><Pencil className="size-4" /></Button>
                      )}
                      {customer && open && d.timeSpent === 0 && (
                        <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Delete"
                          onClick={async () => { if (await confirm({ title: `Delete ${defectCode(d.defectNumber)}?`, description: d.description, confirmText: 'Delete', destructive: true })) removeDefect.mutate(d.id); }}>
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
      </section>

      {dialogs}
      {defectEdit && (
        <DefectDialog key={defectEdit === 'new' ? 'new' : defectEdit.id} row={defectEdit} customer={customer} handler={handler}
          scenarios={scenarios} staff={staff}
          onClose={() => setDefectEdit(null)}
          save={(body) => (defectEdit === 'new' ? post('/defects', body) : patch(`/defects/${defectEdit.id}`, body))}
          onSaved={(d) => { refresh(d); setDefectEdit(null); toast.success('Defect saved'); }} onError={err} />
      )}
      {timeFor && (
        <TimeDialog defect={(uat.defects.find((x) => x.id === timeFor.id) ?? timeFor)} onClose={() => setTimeFor(null)}
          save={(body) => post(`/defects/${timeFor.id}/time`, body)}
          onSaved={(d) => { refresh(d); toast.success('Time logged'); }} onError={err} />
      )}
      {reopening && (
        <ReopenReasonDialog title={`Reopen ${defectCode(reopening.defect.defectNumber)}`} onClose={() => setReopening(null)}
          save={(reason) => patch(`/defects/${reopening.defect.id}`, { status: reopening.status, reopenNote: reason })}
          onSaved={() => { refresh(); setReopening(null); toast.success(`${defectCode(reopening.defect.defectNumber)} reopened`); }} onError={err} />
      )}
      {fixing && (
        <TimeDialog defect={fixing.defect} fixStatus={fixing.status} onClose={() => setFixing(null)}
          save={(body) => patch(`/defects/${fixing.defect.id}`, { status: fixing.status, logHours: body.hours, logNote: body.note })}
          onSaved={(d) => { refresh(d); setFixing(null); toast.success(`${defectCode(fixing.defect.defectNumber)} marked ${fixing.status}`); }} onError={err} />
      )}
    </div>
  );
}

// The defects grid wraps its text to two lines rather than widening the row.
const clip2 = (v?: string | null) => (v?.trim()
  ? <span className="line-clamp-2 block max-w-80 whitespace-normal" title={v}>{v}</span>
  : <span className="text-muted-foreground">—</span>);
/** A scenario's owner (client request): Admin or the functional agent; older rows hold free text. */
const OWNERS: Record<string, string> = { ADMIN: 'Admin', AGENT: 'Functional agent' };
const ownerLabel = (v?: string | null) => (v ? OWNERS[v] ?? v : null);
const clip = (v?: string | null) => (v?.trim()
  ? <span className="block max-w-56 truncate" title={v}>{v}</span>
  : <span className="text-muted-foreground">—</span>);

function ScenarioDialog({ row, customer, onClose, save, onSaved, onError }: {
  row: Scenario | 'new'; customer: boolean; onClose: () => void;
  save: (body: Record<string, unknown>) => Promise<UatView>; onSaved: (d: UatView) => void; onError: (e: any) => void;
}) {
  const s = row === 'new' ? undefined : row;
  const { user } = useAuth();
  const isAdmin = !!user?.roles.includes('Admin');
  // A scenario the customer has marked keeps its wording (client request):
  // the provider may change only their consultant remarks.
  const fixed = !customer && !!s?.status;
  const [f, setF] = useState({
    scenario: s?.scenario ?? '', startAt: toLocalInput(s?.startAt), endAt: toLocalInput(s?.endAt),
    clientRepresentative: s?.clientRepresentative ?? '', status: s?.status ?? '', clientRemarks: s?.clientRemarks ?? '',
    // A new scenario is owned by whoever adds it (client request).
    ownership: s ? s.ownership ?? '' : isAdmin ? 'ADMIN' : 'AGENT', consultantRemarks: s?.consultantRemarks ?? '',
  });
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  // The provider writes the scenario (client request); the customer gives the verdict.
  const m = useMutation({
    mutationFn: () => save(customer
      ? { status: f.status, clientRemarks: f.clientRemarks }
      : fixed ? { consultantRemarks: f.consultantRemarks }
      : {
          scenario: f.scenario.trim(), startAt: fromLocalInput(f.startAt), endAt: fromLocalInput(f.endAt),
          clientRepresentative: f.clientRepresentative, consultantRemarks: f.consultantRemarks,
          // Sent only when picked, so an older row's free-text owner is kept.
          ...(f.ownership !== (s?.ownership ?? '') ? { ownership: f.ownership } : {}),
        }),
    onSuccess: onSaved, onError,
  });
  const failNeedsRemarks = customer && f.status === 'FAIL' && !f.clientRemarks.trim();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader><DialogTitle>{row === 'new' ? 'Add scenario' : `Scenario ${s!.seq}`}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {customer ? (
            <>
              <p className="text-sm text-muted-foreground">{s!.scenario}</p>
              <F label="Status">
                <select value={f.status} onChange={(e) => set({ status: e.target.value as typeof f.status })} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                  <option value="">Not tested yet</option><option value="PASS">Pass</option><option value="FAIL">Fail</option>
                </select>
              </F>
              <F label={`Your remarks${f.status === 'FAIL' ? ' *' : ''}`}><Textarea rows={3} value={f.clientRemarks} onChange={(e) => set({ clientRemarks: e.target.value })} placeholder={f.status === 'FAIL' ? 'Required for a failed scenario' : ''} /></F>
            </>
          ) : (
            <>
              {fixed && (
                <p className="rounded-md bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  The customer has marked this scenario {s!.status === 'PASS' ? 'Pass' : 'Fail'} — only your consultant remarks can change.
                </p>
              )}
              <fieldset disabled={fixed} className="space-y-3 disabled:opacity-70">
              <F label="Scenario *"><Input value={f.scenario} onChange={(e) => set({ scenario: e.target.value })} placeholder="e.g. Master screen validation" /></F>
              <div className="grid gap-3 sm:grid-cols-2">
                <F label="Start (date and time)"><Input type="datetime-local" value={f.startAt} onChange={(e) => set({ startAt: e.target.value })} /></F>
                <F label="End (date and time)"><Input type="datetime-local" value={f.endAt} min={f.startAt || undefined} onChange={(e) => set({ endAt: e.target.value })} /></F>
                <F label="Client representative"><Input value={f.clientRepresentative} onChange={(e) => set({ clientRepresentative: e.target.value })} /></F>
                {/* Admin or the functional agent; the functional agent can't hand it to Admin (client request). */}
                <F label="Ownership">
                  <select value={f.ownership} onChange={(e) => set({ ownership: e.target.value })} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                    {f.ownership && !OWNERS[f.ownership] && <option value={f.ownership}>{f.ownership}</option>}
                    {!f.ownership && <option value="">Not set</option>}
                    <option value="ADMIN" disabled={!isAdmin}>Admin{!isAdmin ? ' (an Admin sets this)' : ''}</option>
                    <option value="AGENT">Functional agent</option>
                  </select>
                </F>
              </div>
              </fieldset>
              <F label="Consultant remarks"><Textarea rows={2} value={f.consultantRemarks} onChange={(e) => set({ consultantRemarks: e.target.value })} /></F>
            </>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending || (!customer && !f.scenario.trim()) || failNeedsRemarks} onClick={() => m.mutate()}>{m.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DefectDialog({ row, customer, handler, scenarios, staff, onClose, save, onSaved, onError }: {
  row: Defect | 'new'; customer: boolean; handler: boolean; scenarios: Scenario[]; staff: StaffUser[]; onClose: () => void;
  save: (body: Record<string, unknown>) => Promise<UatView>; onSaved: (d: UatView) => void; onError: (e: any) => void;
}) {
  const d = row === 'new' ? undefined : row;
  const [f, setF] = useState({
    scenarioId: d?.scenarioId ?? '', description: d?.description ?? '', comments: d?.comments ?? '',
    assigneeUserId: d?.assigneeUserId ?? '', status: d?.status ?? '', logHours: '', reopenNote: '',
  });
  // Moving it out of Fixed here asks why, as the grid does.
  const reopeningNow = !customer && isFixed(d?.status) && !!f.status && !isFixed(f.status);
  // Moving it to Fixed here asks for the fix's hours, as the grid does.
  const fixingNow = !customer && isFixed(f.status) && !isFixed(d?.status) && !d?.timeSpent;
  const set = (p: Partial<typeof f>) => setF((x) => ({ ...x, ...p }));
  const m = useMutation({
    mutationFn: () => save(customer
      ? { scenarioId: f.scenarioId || null, description: f.description.trim(), comments: f.comments }
      : {
          ...(handler ? { assigneeUserId: f.assigneeUserId || null } : {}), status: f.status, comments: f.comments,
          ...(fixingNow ? { logHours: Number(f.logHours) } : {}),
          ...(reopeningNow ? { reopenNote: f.reopenNote.trim() } : {}),
        }),
    onSuccess: onSaved, onError,
  });
  const staffOptions = [{ value: '', label: 'Unassigned' }, ...staff.filter((u) => u.isActive !== false).map((u) => ({ value: u.id, label: u.name?.trim() || u.username }))];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{row === 'new' ? 'Add defect' : defectCode(d!.defectNumber)}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {customer ? (
            <>
              <F label="Scenario">
                <select value={f.scenarioId} onChange={(e) => set({ scenarioId: e.target.value })} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                  <option value="">No scenario</option>
                  {scenarios.map((s) => <option key={s.id} value={s.id}>{s.seq}. {s.scenario}</option>)}
                </select>
              </F>
              <F label="Defect description *"><Textarea rows={3} value={f.description} onChange={(e) => set({ description: e.target.value })} /></F>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{d!.description}</p>
              {handler && (
                <F label="Assignee">
                  <Combobox value={f.assigneeUserId} options={row === 'new' ? staffOptions : withCurrent(staffOptions, row)} onChange={(v) => set({ assigneeUserId: v })} placeholder="Unassigned" maxRows={5} className="w-full"
                    disabled={isFixed(f.status)} />
                  {isFixed(f.status) && <p className="text-xs text-muted-foreground">A Fixed defect keeps its assignee — set the status back to In progress to reassign it.</p>}
                </F>
              )}
              <F label="Status"><OptionSelect listKey="defect_status" value={f.status} onChange={(v) => { if (v) set({ status: v }); }} placeholder="Select a status" /></F>
              {reopeningNow && (
                <F label="Why is it being reopened? *">
                  <Textarea rows={2} value={f.reopenNote} onChange={(e) => set({ reopenNote: e.target.value })} placeholder="e.g. The fix failed on retest" />
                </F>
              )}
              {fixingNow && (
                <F label="Time the fix took (hours) *">
                  <Input type="number" min="0" step="0.25" value={f.logHours} onChange={(e) => set({ logHours: e.target.value })} placeholder="e.g. 1.5" />
                </F>
              )}
            </>
          )}
          <F label="Comments"><Textarea rows={2} value={f.comments} onChange={(e) => set({ comments: e.target.value })} /></F>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending || (customer && !f.description.trim()) || (fixingNow && !(Number(f.logHours) > 0)) || (reopeningNow && !f.reopenNote.trim())} onClick={() => m.mutate()}>{m.isPending ? 'Saving…' : 'Save'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function TimeDialog({ defect, fixStatus, onClose, save, onSaved, onError }: {
  defect: Defect; onClose: () => void;
  /** Set when the dialog stands between a defect and Fixed: Save books the hours and sets it. */
  fixStatus?: string;
  save: (body: { hours: number; note?: string }) => Promise<UatView>; onSaved: (d: UatView) => void; onError: (e: any) => void;
}) {
  const { fmtDateTime } = useDateFormat();
  const [hours, setHours] = useState('');
  const [note, setNote] = useState('');
  const m = useMutation({
    mutationFn: () => save({ hours: Number(hours), note: note.trim() || undefined }),
    onSuccess: (d) => { onSaved(d); setHours(''); setNote(''); },
    onError,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{fixStatus ? `Mark ${defectCode(defect.defectNumber)} ${fixStatus}` : `Log time · ${defectCode(defect.defectNumber)}`}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {fixStatus && <p className="text-sm text-muted-foreground">Log the time this fix took — the defect moves to {fixStatus} when you save. Time spent is the total of every entry.</p>}
          <TimeAndReopens logs={defect.timeLogs} reopens={defect.reopens ?? []} total={defect.timeSpent} fmtDateTime={fmtDateTime} />
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
            <F label="Hours *"><Input type="number" min="0" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} /></F>
            <F label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="What was done" /></F>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{fixStatus ? 'Cancel' : 'Close'}</Button>
          <Button disabled={!(Number(hours) > 0) || m.isPending} onClick={() => m.mutate()}>
            {m.isPending ? 'Saving…' : fixStatus ? `Save & mark ${fixStatus}` : 'Log time'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function F({ label, children }: { label: string; children: ReactNode }) {
  return <div className="space-y-1.5"><label className="text-sm font-medium">{label}</label>{children}</div>;
}

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}

/** A defect's current assignee stays pickable even when outside today's list. */
function withCurrent(options: { value: string; label: string }[], d: { assigneeUserId?: string | null; assigneeName?: string | null }) {
  return d.assigneeUserId && !options.some((o) => o.value === d.assigneeUserId)
    ? [...options, { value: d.assigneeUserId, label: d.assigneeName || 'Current assignee' }]
    : options;
}

/** The assignee's initials in a dot — as the Implementation tasks grid shows them. */
function Initials({ name }: { name: string }) {
  const ini = name.split(/\s+/).filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
  return <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">{ini}</span>;
}
