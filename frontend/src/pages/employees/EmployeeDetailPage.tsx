import { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { listUrl } from '@/lib/listState';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, UserRound, PackageX, Upload } from 'lucide-react';
import api from '../../lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Combobox } from '@/components/ui/combobox';
import PicklistSelect from '@/components/PicklistSelect';
import AssetAllocationGrid from '@/components/AssetAllocationGrid';
import AssetActivityTimeline from '@/components/AssetActivityTimeline';
import { personName, isManager, retentionLabel } from './employeeMeta';
import type { Employee, AssetAllocation } from './employeeMeta';
import ScreenHelp from '@/components/ScreenHelp';

/** No manager. Radix cannot hold an empty SelectItem value, so it needs a sentinel. */
const NO_MANAGER = '__none__';

/**
 * One employee: the header of employee facts, and the assets allocated to them.
 *
 * The employee *is* the staff user — these fields live on the `User` row — so
 * this screen saves through `PUT /api/users/:id` rather than a table of its
 * own. Username, email and roles stay on the Users screen; this one owns the
 * employee record.
 */
export default function EmployeeDetailPage() {
  const { userId = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [employeeId, setEmployeeId] = useState('');
  const [name, setName] = useState('');
  const [department, setDepartment] = useState('');
  const [designation, setDesignation] = useState('');
  const [phone, setPhone] = useState('');
  const [managerId, setManagerId] = useState(NO_MANAGER);

  const { data: employee, isLoading } = useQuery<Employee>({
    queryKey: ['employee', userId],
    queryFn: async () => (await api.get(`/api/users/${userId}`)).data,
    enabled: !!userId,
  });

  // A manager is a staff user carrying the Admin role — the same rule the server
  // enforces on save, so the dropdown never offers something it would reject.
  const { data: staff = [] } = useQuery<Employee[]>({
    queryKey: ['employees'],
    queryFn: async () => (await api.get('/api/users')).data,
  });
  const managers = staff.filter((u) => u.id !== userId && isManager(u));

  // What this person is still holding. Read here rather than inside the grid so
  // the exit banner can sit *above* it — an offboarding admin needs the list
  // before they start working through the rows.
  const { data: allocations = [] } = useQuery<AssetAllocation[]>({
    queryKey: ['asset-allocations', 'employee', userId],
    queryFn: async () =>
      (await api.get('/api/asset-allocations', { params: { employeeUserId: userId } })).data,
    enabled: !!userId,
  });
  const outstanding = allocations.filter((a) => a.status === 'ISSUED');

  // Keyed on the saved *content*, not the record object: TanStack refetches on
  // window focus and hands back a new object each time, which would otherwise
  // re-hydrate the form and discard whatever the admin had typed.
  const saved = JSON.stringify({
    employeeId: employee?.employeeId ?? '',
    name: employee?.name ?? '',
    department: employee?.department ?? '',
    designation: employee?.designation ?? '',
    phone: employee?.phone ?? '',
    managerId: employee?.managerId ?? '',
  });
  useEffect(() => {
    if (!employee) return;
    setEmployeeId(employee.employeeId ?? '');
    setName(employee.name ?? '');
    setDepartment(employee.department ?? '');
    setDesignation(employee.designation ?? '');
    setPhone(employee.phone ?? '');
    setManagerId(employee.managerId ?? NO_MANAGER);
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () =>
      // null, never undefined, for a box the admin emptied — undefined would be
      // dropped from the payload and the clear silently lost.
      api.put(`/api/users/${userId}`, {
        employeeId: employeeId.trim() || null,
        name: name.trim() || null,
        department: department.trim() || null,
        designation: designation.trim() || null,
        phone: phone.trim() || null,
        managerId: managerId === NO_MANAGER ? null : managerId,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['employee', userId] });
      qc.invalidateQueries({ queryKey: ['employees'] });
      qc.invalidateQueries({ queryKey: ['users'] });
      toast.success('Employee saved');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error saving employee'),
  });

  // The photo saves on its own, like a client logo — not with Save employee.
  const photo = useMutation({
    mutationFn: (file: File | null) => {
      if (!file) return api.delete(`/api/users/${userId}/photo`);
      const fd = new FormData();
      fd.append('photo', file);
      return api.post(`/api/users/${userId}/photo`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    },
    onSuccess: (_r, file) => {
      qc.invalidateQueries({ queryKey: ['employee', userId] });
      qc.invalidateQueries({ queryKey: ['my-profile'] }); // the header's photo, when it is your own
      toast.success(file ? 'Photo saved' : 'Photo removed');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save the photo'),
  });
  const pickPhoto = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Choose an image file'); return; }
    if (file.size > 5 * 1024 * 1024) { toast.error('The photo must be under 5 MB'); return; }
    photo.mutate(file);
  };

  if (isLoading) return <p className="text-sm text-muted-foreground">Loading…</p>;
  if (!employee) return <p className="text-sm text-muted-foreground">Employee not found.</p>;

  const Req = () => <span className="text-destructive">*</span>;

  return (
    <div className="w-full">
      <div className="mb-2 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" className="-ml-2" onClick={() => navigate(listUrl('/admin/employees'))}>
          <ArrowLeft className="size-4" /> All employees
        </Button>
        <ScreenHelp />
      </div>

      <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-4">
          {/* Employee photo (client request) — Marketing staff's trip-made attendance shows it. */}
          <div className="flex shrink-0 flex-col items-center gap-1">
            {employee.photoUrl
              ? <a href={assetUrl(employee.photoUrl) ?? undefined} target="_blank" rel="noreferrer">
                  <img src={assetUrl(employee.photoUrl) ?? undefined} alt={personName(employee)} className="size-16 rounded-full border object-cover" />
                </a>
              : <span className="flex size-16 items-center justify-center rounded-full border bg-muted"><UserRound className="size-7 text-muted-foreground" /></span>}
            <div className="flex items-center gap-2 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1 text-primary hover:underline">
                <Upload className="size-3" /> {photo.isPending ? 'Saving…' : employee.photoUrl ? 'Change' : 'Add photo'}
                <input type="file" accept="image/*" className="hidden" disabled={photo.isPending}
                  onChange={(e) => { pickPhoto(e.target.files?.[0]); e.target.value = ''; }} />
              </label>
              {employee.photoUrl && (
                <button type="button" className="text-destructive hover:underline" disabled={photo.isPending} onClick={() => photo.mutate(null)}>Remove</button>
              )}
            </div>
          </div>
          <div className="min-w-0">
            <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
              <span className="truncate" title={personName(employee)}>{personName(employee)}</span>
            </h1>
            <p className="text-sm text-muted-foreground">
              {[employee.employeeId, employee.designation, employee.email].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>
          {save.isPending ? 'Saving…' : 'Save employee'}
        </Button>
      </div>

      <form
        className="mb-6 space-y-4 rounded-lg border p-4"
        onSubmit={(e) => { e.preventDefault(); save.mutate(); }}
      >
        {/* Row one: who they are. Row two: where they sit. Weighted so the name
            takes the slack rather than the grid spreading a gap through every
            field. */}
        <div className="grid gap-4 sm:grid-cols-[8fr_12fr_8fr]">
          <div className="space-y-1.5">
            <Label htmlFor="employeeId">Employee ID</Label>
            <Input
              id="employeeId"
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              placeholder="EMP-0142"
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="name">Employee name <Req /></Label>
            <Input id="name" value={name} onChange={(e) => setName(e.target.value)} placeholder={employee.username} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="manager">Manager</Label>
            {/* Typeable: the staff list is long, so a query narrows it (name,
                username or employee ID). A re-pick of the current value is harmless. */}
            <Combobox
              value={managerId}
              onChange={(v) => { if (v) setManagerId(v); }}
              placeholder="Select a manager..."
              maxRows={7}
              options={[
                { value: NO_MANAGER, label: 'No manager' },
                ...managers.map((m) => ({
                  value: m.id,
                  label: personName(m),
                  hint: [m.employeeId, m.username].filter(Boolean).join(' · ') || null,
                })),
              ]}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          {/* Department and Designation are option lists — managed on
              /admin/options so the whole company shares one vocabulary. The
              identity fields either side of them stay free text. */}
          <div className="space-y-1.5">
            <Label htmlFor="department">Department</Label>
            <PicklistSelect
              id="department" listKey="employeeDepartment"
              value={department} onChange={setDepartment}
              placeholder="Select a department..."
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="designation">Designation</Label>
            <PicklistSelect
              id="designation" listKey="designation"
              value={designation} onChange={setDesignation}
              placeholder="Select a designation..."
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="phone">Phone</Label>
            <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
          </div>
        </div>

        {managers.length === 0 && (
          <p className="text-xs text-muted-foreground">
            No managers to pick from yet — a manager is a staff user carrying the Admin role, created
            on the Users screen.
          </p>
        )}
      </form>

      {/* An employee on their way out still holds everything issued to them —
          the until-exit units especially, since those were never going to come
          back before now. The grid below is where they are handed in; the bulk
          Return control settles them in one pass. */}
      {!employee.isActive && outstanding.length > 0 && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/30">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200">
            <PackageX className="size-4 shrink-0" />
            {outstanding.length} {outstanding.length === 1 ? 'asset' : 'assets'} to collect before exit
          </h3>
          <ul className="mt-2 space-y-1 text-sm text-amber-900/90 dark:text-amber-200/90">
            {outstanding.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-2">
                <code className="rounded bg-amber-100 px-1.5 py-0.5 text-xs dark:bg-amber-900/40">
                  {a.assetCode ?? '—'}
                </code>
                <span>{a.assetName ?? '—'}</span>
                {a.retention === 'UNTIL_EXIT' && (
                  <span className="text-xs font-medium uppercase">· {retentionLabel(a.retention)}</span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-amber-800/80 dark:text-amber-200/70">
            This account is deactivated. Mark each row Returned below once the unit is back.
          </p>
        </div>
      )}

      <div className="space-y-8">
        <AssetAllocationGrid employeeUserId={userId} />
        <AssetActivityTimeline employeeUserId={userId} />
      </div>
    </div>
  );
}
