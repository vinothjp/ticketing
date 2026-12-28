import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarClock, ChevronLeft, TriangleAlert } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/ui/combobox';
import { DateField } from '@/components/ui/date-field';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useOptionValues } from '@/lib/optionLists';
import { DAY_PARTS, LEAVE_TYPES, hoursText, minutesText, monthName, type LeaveDetail, type PermissionBalance } from './leaveMeta';
import { BalancePanel } from './BalancePanel';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

interface Person { id: string; name: string; employeeId?: string | null; isActive: boolean }

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * New leave / permission request (client request). Any date is accepted — a
 * past one records an earlier leave. An Admin may also pick the employee and
 * record the request as already approved. A permission shows the employee's
 * hours for its month as they are filled in, and the server refuses a request
 * past the monthly limit.
 */
export default function LeaveFormPage() {
  const { user } = useAuth();
  const isAdmin = !!user?.roles?.includes('Admin');
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [kind, setKind] = useState<'LEAVE' | 'PERMISSION'>('LEAVE');
  const [userId, setUserId] = useState('');
  // The tenant's `leaveType` option list (Option List screen); blank = its first value.
  const leaveTypes = useOptionValues('leaveType', LEAVE_TYPES);
  const [pickedType, setLeaveType] = useState('');
  const leaveType = pickedType && leaveTypes.includes(pickedType) ? pickedType : leaveTypes[0] ?? '';
  const [fromDate, setFromDate] = useState(todayKey());
  const [toDate, setToDate] = useState('');
  const [dayPart, setDayPart] = useState('FULL');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [reason, setReason] = useState('');
  const [recordApproved, setRecordApproved] = useState(false);

  const { data: people = [] } = useQuery<Person[]>({
    queryKey: ['leave', 'people'],
    queryFn: async () => (await api.get('/api/leave-requests/people')).data,
    enabled: isAdmin,
  });

  const month = fromDate.slice(0, 7);
  const target = isAdmin && userId ? userId : undefined;
  const { data: balance } = useQuery<PermissionBalance>({
    queryKey: ['leave', 'balance', target ?? 'me', month],
    queryFn: async () => (await api.get('/api/leave-requests/balance', { params: { month, ...(target ? { userId: target } : {}) } })).data,
    enabled: kind === 'PERMISSION' && /^\d{4}-\d{2}$/.test(month),
  });

  const to = toDate || fromDate;
  const asked = kind === 'PERMISSION' && startTime && endTime && toMin(endTime) > toMin(startTime) ? toMin(endTime) - toMin(startTime) : 0;
  const over = kind === 'PERMISSION' && !!balance && balance.remainingHours != null && asked / 60 > balance.remainingHours + 1e-9;
  const leaveDays = kind === 'LEAVE' && to >= fromDate ? (dayPart === 'FULL' ? days(fromDate, to) : 0.5) : 0;

  const problem = useMemo(() => {
    if (!fromDate) return 'Pick the date';
    if (kind === 'LEAVE' && to < fromDate) return 'To date cannot be before From date';
    if (kind === 'PERMISSION') {
      if (!startTime || !endTime) return 'Enter the start and end time';
      if (toMin(endTime) <= toMin(startTime)) return 'End time must be after start time';
    }
    if (reason.trim().length < 3) return 'Give a reason';
    return null;
  }, [kind, fromDate, to, startTime, endTime, reason]);

  const save = useMutation({
    mutationFn: async () => (await api.post('/api/leave-requests', {
      kind, fromDate, reason: reason.trim(),
      ...(isAdmin && userId ? { userId } : {}),
      ...(isAdmin && recordApproved ? { recordApproved: true } : {}),
      ...(kind === 'LEAVE'
        ? { leaveType, ...(toDate && toDate !== fromDate ? { toDate } : {}), dayPart: toDate && toDate !== fromDate ? 'FULL' : dayPart }
        : { startTime, endTime }),
    })).data as LeaveDetail,
    onSuccess: (r) => {
      toast.success(`${r.requestNumber} ${r.status === 'APPROVED' ? 'recorded as approved' : 'sent for approval'}`);
      void qc.invalidateQueries({ queryKey: ['leave'] });
      navigate(`/leave/${r.id}`);
    },
    onError: (e: { response?: { data?: { message?: string | string[] } } }) => {
      const m = e.response?.data?.message;
      toast.error(Array.isArray(m) ? m.join(', ') : m ?? 'Could not save the request');
    },
  });

  const isPast = fromDate < todayKey();

  return (
    <div className="space-y-3">
      {/* One row: back, heading, actions — full width, no side gaps (client request). */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <Button asChild variant="ghost" size="icon" className="-ml-2 shrink-0" title="Back to Leave & Permission">
            <Link to={listUrl('/leave')}><ChevronLeft className="size-5" /></Link>
          </Button>
          <h1 className="flex items-center gap-2 truncate text-2xl font-bold tracking-tight">
            <CalendarClock className="size-6 shrink-0 text-muted-foreground" /> New {kind === 'LEAVE' ? 'leave' : 'permission'} request
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <ScreenHelp />
          <Button variant="outline" onClick={() => navigate(listUrl('/leave'))}>Cancel</Button>
          <Button disabled={!!problem || save.isPending || over} title={problem ?? undefined} onClick={() => save.mutate()}>
            {isAdmin && recordApproved ? 'Record' : 'Submit request'}
          </Button>
        </div>
      </div>

      <div className="space-y-5 rounded-lg border bg-card p-4">
        <div className="space-y-2">
          <Label>Request type</Label>
          <RadioGroup value={kind} onValueChange={(v) => { if (v === 'LEAVE' || v === 'PERMISSION') setKind(v); }} className="flex gap-6">
            <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="LEAVE" /> Leave</label>
            <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="PERMISSION" /> Permission (a few hours)</label>
          </RadioGroup>
        </div>

        {isAdmin && (
          <div className="space-y-1.5">
            <Label>Employee</Label>
            <Combobox
              value={userId}
              options={[{ value: '', label: 'Myself' }, ...people.map((m) => ({ value: m.id, label: `${m.name}${m.employeeId ? ` · ${m.employeeId}` : ''}${m.isActive ? '' : ' (inactive)'}` }))]}
              onChange={(v) => setUserId(v)} placeholder="Myself" maxRows={6} className="w-full"
            />
            <p className="text-xs text-muted-foreground">As an Admin you can record a request for any employee.</p>
          </div>
        )}

        {kind === 'LEAVE' ? (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Leave type</Label>
                <select value={leaveType} onChange={(e) => setLeaveType(e.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                  {leaveTypes.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label>From date</Label>
                <DateField value={fromDate} onChange={(v) => { setFromDate(v); if (toDate && toDate < v) setToDate(v); }} />
              </div>
              <div className="space-y-1.5">
                <Label>To date</Label>
                <DateField value={toDate || fromDate} min={fromDate} onChange={(v) => setToDate(v)} />
              </div>
            </div>
            {(!toDate || toDate === fromDate) && (
              <div className="space-y-1.5">
                <Label>Day</Label>
                <div className="flex gap-2">
                  {DAY_PARTS.map((p) => (
                    <Button key={p.value} type="button" size="sm" variant={dayPart === p.value ? 'default' : 'outline'} onClick={() => setDayPart(p.value)}>{p.label}{p.hours ? ` (${p.hours})` : ''}</Button>
                  ))}
                </div>
              </div>
            )}
            {leaveDays > 0 && <p className="text-sm text-muted-foreground">This is <b>{leaveDays}</b> day{leaveDays === 1 ? '' : 's'} of leave.</p>}
          </>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label>Date</Label>
                <DateField value={fromDate} onChange={setFromDate} />
              </div>
              <div className="space-y-1.5">
                <Label>From time</Label>
                <Input type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label>To time</Label>
                <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
              </div>
            </div>
            {asked > 0 && <p className="text-sm text-muted-foreground">This permission is <b>{minutesText(asked)}</b>.</p>}
            {balance && <BalancePanel balance={balance} title={`Permission hours — ${monthName(balance.month)}`} />}
            {over && balance && (
              <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                Only {hoursText(balance.remainingHours ?? 0)} left in {monthName(balance.month)} — this permission is {hoursText(asked / 60)}. Shorten it, or pick another month.
              </p>
            )}
          </>
        )}

        <div className="space-y-1.5">
          <Label>Reason</Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={1000} placeholder="Why is it needed?" />
        </div>

        {isAdmin && (
          <label className="flex items-start gap-2 rounded-md border bg-muted/30 p-3 text-sm">
            <input type="checkbox" className="mt-0.5" checked={recordApproved} onChange={(e) => setRecordApproved(e.target.checked)} />
            <span>
              <b>Record as already approved</b>
              <span className="block text-muted-foreground">For earlier records — it skips the manager's approval and the employee is told it was recorded.</span>
            </span>
          </label>
        )}
        {isPast && !recordApproved && (
          <p className="text-xs text-muted-foreground">This is a past date — it still goes for approval{isAdmin ? ', unless you record it as approved' : ''}.</p>
        )}
      </div>
    </div>
  );
}
