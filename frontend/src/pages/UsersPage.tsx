import { useEffect, useMemo, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Plus, Pencil, Search, ArrowUp, ArrowDown, ArrowUpDown, ChevronLeft, ChevronRight,
  AtSign, Mail, Shield, CircleDot } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import api from '../lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form';
import ImportExportBar from '@/components/ImportExportBar';
import ScreenHelp from '@/components/ScreenHelp';

interface Role { id: string; name: string; }
interface User {
  id: string;
  username: string;
  name?: string | null;
  email: string;
  isActive: boolean;
  createdAt: string;
  userRoles: { role: Role }[];
  // Set only for a customer admin linked to a client — the client they act for.
  customerCompany?: { id: string; name: string } | null;
}

const createUserSchema = z.object({
  username: z.string().min(1, 'Username is required'),
  name: z.string().optional(),
  email: z.string().email('Enter a valid email'),
  password: z.string().min(8, 'Min 8 characters'),
  roleIds: z.array(z.string()),
});
type CreateUserValues = z.infer<typeof createUserSchema>;

const editUserSchema = z.object({
  username: z.string().min(1, 'Username is required'),
  name: z.string().optional(),
  email: z.string().email('Enter a valid email'),
  password: z.string().optional(),
  isActive: z.boolean(),
  roleIds: z.array(z.string()),
}).refine((v) => !v.password || v.password.length >= 8, {
  message: 'Min 8 characters',
  path: ['password'],
});
type EditUserValues = z.infer<typeof editUserSchema>;

type StatusFilter = 'all' | 'active' | 'inactive';
type SortField = 'username' | 'email' | 'role' | 'status';

/** A user's roles as one sortable string — names sorted, so the row's badge order doesn't matter. */
const roleKey = (u: { userRoles: { role: { name: string } }[] }) =>
  u.userRoles.map((r) => r.role.name).sort().join(', ');
type SortDir = 'asc' | 'desc';

const PAGE_SIZES = [5, 10, 25, 50, 100];

/** Role-filter sentinel for users holding no role at all (Radix can't hold an empty value). */
const NO_ROLE = '__none__';

/**
 * A sortable heading. The column's own icon leads, the sort indicator trails —
 * so it reads as the same kind of heading as its unsortable neighbours while
 * still saying which way the table is ordered.
 */
function SortableHead({
  label, field, sortField, sortDir, onSort, icon: Icon,
}: {
  label: string; field: SortField; sortField: SortField; sortDir: SortDir;
  onSort: (field: SortField) => void; icon: LucideIcon;
}) {
  const active = sortField === field;
  return (
    <TableHead className="border-r">
      <button
        type="button"
        onClick={() => onSort(field)}
        className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
      >
        <Icon className="size-3.5 shrink-0" />
        {label}
        {active ? (
          sortDir === 'asc' ? <ArrowUp className="size-3.5" /> : <ArrowDown className="size-3.5" />
        ) : (
          <ArrowUpDown className="size-3.5 opacity-40" />
        )}
      </button>
    </TableHead>
  );
}

/**
 * The role checklist both the Create and Edit dialogs carry. `Customer` is left
 * out — an employee login only exists inside a client, so it is added by that
 * client's admin. `CustomerAdmin` is offered: such a user is then linked to a
 * client from the client's own dialog.
 */
function RoleChecklist({ roles, value, onChange }: {
  roles: Role[]; value: string[]; onChange: (ids: string[]) => void;
}) {
  const offered = roles.filter((role) => role.name !== 'Customer');
  const customerAdmin = offered.find((r) => r.name === 'CustomerAdmin');
  return (
    <div className="space-y-2 rounded-lg border p-3">
      {offered.length === 0 && <p className="text-sm text-muted-foreground">No roles available yet.</p>}
      {offered.map((role) => (
        <div key={role.id} className="flex items-center gap-2">
          <Checkbox
            checked={value.includes(role.id)}
            onCheckedChange={(checked) =>
              onChange(checked ? [...value, role.id] : value.filter((id) => id !== role.id))
            }
          />
          <span className="text-sm text-foreground">{role.name}</span>
        </div>
      ))}
      {customerAdmin && value.includes(customerAdmin.id) && (
        <p className="text-xs text-muted-foreground">
          A client login — it can’t be combined with a staff role. Link it to a client from Clients → New / Edit Client.
        </p>
      )}
    </div>
  );
}

export default function UsersPage() {
  const qc = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [editingUser, setEditingUser] = useState<User | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  // 'all', NO_ROLE, or a role id — a user with several roles matches any of them.
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [sortField, setSortField] = useState<SortField>('username');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const createForm = useForm<CreateUserValues>({
    resolver: zodResolver(createUserSchema),
    defaultValues: { username: '', name: '', email: '', password: '', roleIds: [] },
  });

  const editForm = useForm<EditUserValues>({
    resolver: zodResolver(editUserSchema),
    defaultValues: { username: '', name: '', email: '', password: '', isActive: true, roleIds: [] },
  });

  const { data: users = [], isLoading } = useQuery<User[]>({
    queryKey: ['users', 'all'],
    // Staff plus every client's admin; a client's employees live in their own My Team.
    queryFn: async () => (await api.get('/api/users', { params: { includeCustomerAdmins: true } })).data,
  });
  const { data: roles = [] } = useQuery<Role[]>({
    queryKey: ['roles'],
    queryFn: async () => (await api.get('/api/roles')).data,
  });

  useEffect(() => {
    if (!editingUser) return;
    editForm.reset({
      username: editingUser.username,
      name: editingUser.name ?? '',
      email: editingUser.email,
      password: '',
      isActive: editingUser.isActive,
      roleIds: editingUser.userRoles.map((ur) => ur.role.id),
    });
  }, [editingUser, editForm]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, roleFilter, pageSize]);

  const createMutation = useMutation({
    mutationFn: (data: CreateUserValues) => api.post('/api/users', data),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      setCreateOpen(false);
      createForm.reset();
      toast.success('User created');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error creating user'),
  });

  const updateMutation = useMutation({
    mutationFn: async (values: EditUserValues) => {
      if (!editingUser) return;
      await api.put(`/api/users/${editingUser.id}`, {
        username: values.username,
        name: values.name ?? '',
        email: values.email,
        isActive: values.isActive,
        password: values.password || undefined,
      });
      // A linked customer admin's role is fixed while linked — the server refuses any change.
      if (!editingUser.customerCompany) {
        await api.post(`/api/users/${editingUser.id}/roles`, { roleIds: values.roleIds });
      }
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['users'] });
      // Renaming yourself updates the header's profile chip at once.
      qc.invalidateQueries({ queryKey: ['my-profile'] });
      setEditingUser(null);
      toast.success('User updated');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error updating user'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/api/users/${id}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['users'] }); toast.success('User deleted'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error deleting user'),
  });

  const toggleActive = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.put(`/api/users/${id}`, { isActive }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['users'] }),
  });

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const filteredUsers = useMemo(() => {
    const term = search.trim().toLowerCase();
    return users.filter((u) => {
      const matchesSearch = !term || u.username.toLowerCase().includes(term) || (u.name?.toLowerCase().includes(term) ?? false) || u.email.toLowerCase().includes(term);
      const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? u.isActive : !u.isActive);
      const matchesRole = roleFilter === 'all'
        || (roleFilter === NO_ROLE ? u.userRoles.length === 0 : u.userRoles.some((r) => r.role.id === roleFilter));
      return matchesSearch && matchesStatus && matchesRole;
    });
  }, [users, search, statusFilter, roleFilter]);

  const sortedUsers = useMemo(() => {
    const sorted = [...filteredUsers].sort((a, b) => {
      let cmp = 0;
      // The Name column sorts by the name it shows — full name, else username —
      // A–Z ignoring case (client request); it used to sort by username.
      if (sortField === 'username') cmp = (a.name?.trim() || a.username).localeCompare(b.name?.trim() || b.username, undefined, { sensitivity: 'base', numeric: true });
      else if (sortField === 'email') cmp = a.email.localeCompare(b.email);
      // By role set, then name, so each role reads as one alphabetised group.
      else if (sortField === 'role') cmp = roleKey(a).localeCompare(roleKey(b)) || a.username.localeCompare(b.username);
      else cmp = Number(a.isActive) - Number(b.isActive);
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [filteredUsers, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(sortedUsers.length / pageSize));
  const currentPage = Math.min(page, totalPages);
  const pagedUsers = sortedUsers.slice((currentPage - 1) * pageSize, currentPage * pageSize);

  return (
    <div>
      <div className="mb-6 flex items-center justify-between max-md:flex-wrap max-md:gap-3">
        <h1 className="text-2xl font-bold text-foreground">Users</h1>
        <div className="flex flex-wrap items-center gap-2">
          <ScreenHelp />
          {/* The Users screen's own sheet: login fields + Roles. Employee details import on Employee Master. */}
          <ImportExportBar
            noun="users"
            templateName="user-import-template.xlsx"
            templateUrl="/api/users/import-template"
            importUrl="/api/users/import"
            onImported={() => {
              qc.invalidateQueries({ queryKey: ['users'] });
              qc.invalidateQueries({ queryKey: ['employees'] });
            }}
          />
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="size-4" /> New User
          </Button>
        </div>
      </div>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create User</DialogTitle>
          </DialogHeader>
          <Form {...createForm}>
            <form
              onSubmit={createForm.handleSubmit((values) => createMutation.mutate(values))}
              className="space-y-4"
            >
              <FormField
                control={createForm.control}
                name="username"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>User name</FormLabel>
                    <FormControl><Input {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Full name</FormLabel>
                    <FormControl><Input placeholder="e.g. John Rivera" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl><Input type="email" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createForm.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Password</FormLabel>
                    <FormControl><Input type="password" placeholder="Min 8 characters" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={createForm.control}
                name="roleIds"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Roles</FormLabel>
                    <RoleChecklist roles={roles} value={field.value} onChange={field.onChange} />
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="submit" disabled={createMutation.isPending}>
                  {createMutation.isPending ? 'Creating...' : 'Create'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <Dialog open={!!editingUser} onOpenChange={(open) => !open && setEditingUser(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit User</DialogTitle>
          </DialogHeader>
          <Form {...editForm}>
            <form
              onSubmit={editForm.handleSubmit((values) => updateMutation.mutate(values))}
              className="space-y-4"
            >
              <FormField
                control={editForm.control}
                name="username"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>User name</FormLabel>
                    <FormControl><Input {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="name"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Full name</FormLabel>
                    <FormControl><Input placeholder="e.g. John Rivera" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Email</FormLabel>
                    <FormControl><Input type="email" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Password</FormLabel>
                    <FormControl><Input type="password" placeholder="Leave blank to keep current password" {...field} /></FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="isActive"
                render={({ field }) => (
                  <FormItem className="flex flex-row items-center justify-between rounded-lg border p-3">
                    <FormLabel>Active</FormLabel>
                    <FormControl>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </FormControl>
                  </FormItem>
                )}
              />
              <FormField
                control={editForm.control}
                name="roleIds"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Roles</FormLabel>
                    {editingUser?.customerCompany ? (
                      <p className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
                        CustomerAdmin of <span className="font-medium text-foreground">{editingUser.customerCompany.name}</span>.
                        The role is fixed while linked — unlink them from Clients → Edit Client to change it.
                      </p>
                    ) : (
                      <RoleChecklist roles={roles} value={field.value} onChange={field.onChange} />
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
              <DialogFooter>
                <Button type="submit" disabled={updateMutation.isPending}>
                  {updateMutation.isPending ? 'Saving...' : 'Save'}
                </Button>
              </DialogFooter>
            </form>
          </Form>
        </DialogContent>
      </Dialog>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-xs">
          <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by username or email..."
            className="pl-8"
          />
        </div>
        <Select value={statusFilter} onValueChange={(v) => setStatusFilter(v as StatusFilter)}>
          <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
          </SelectContent>
        </Select>
        {/* `Customer` is left out: a client's employees are never listed on this screen. */}
        <Select value={roleFilter} onValueChange={(v) => { if (v) setRoleFilter(v); }}>
          <SelectTrigger className="w-44"><SelectValue placeholder="All Roles" /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Roles</SelectItem>
            {roles.filter((r) => r.name !== 'Customer').map((r) => (
              <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>
            ))}
            <SelectItem value={NO_ROLE}>No role</SelectItem>
          </SelectContent>
        </Select>
        <span className="text-sm text-muted-foreground">
          {sortedUsers.length} user{sortedUsers.length === 1 ? '' : 's'}
        </span>
      </div>

      {isLoading ? (
        <p className="text-muted-foreground">Loading...</p>
      ) : (
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <SortableHead icon={AtSign} label="Name" field="username" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                <SortableHead icon={Mail} label="Email" field="email" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                <SortableHead icon={Shield} label="Roles" field="role" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                <SortableHead icon={CircleDot} label="Status" field="status" sortField={sortField} sortDir={sortDir} onSort={handleSort} />
                <TableHead className="text-right text-xs font-semibold text-muted-foreground">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pagedUsers.length === 0 && (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    No users match your filters.
                  </TableCell>
                </TableRow>
              )}
              {pagedUsers.map((u) => (
                <TableRow key={u.id}>
                  <TableCell className="border-r font-medium">
                    <span className="flex items-center gap-2">
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary text-[10px] font-semibold text-primary-foreground">
                        {(u.name?.trim() || u.username).slice(0, 2).toUpperCase()}
                      </span>
                      <span className="flex flex-col">
                        <span className="text-foreground">{u.name?.trim() || u.username}</span>
                        {u.name?.trim() && <span className="text-xs text-muted-foreground">@{u.username}</span>}
                      </span>
                    </span>
                  </TableCell>
                  <TableCell className="border-r">
                    {u.email || <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  {/* One badge per role rather than a comma-joined string: roles are
                      discrete values, and a row with several reads as several. */}
                  <TableCell className="border-r">
                    {u.userRoles.length === 0 ? (
                      <span className="text-muted-foreground">—</span>
                    ) : (
                      <span className="flex flex-wrap items-center gap-1">
                        {u.userRoles.map((r) => (
                          <Badge key={r.role.name} variant="secondary">{r.role.name}</Badge>
                        ))}
                        {/* A customer admin names the client they act for; an unlinked one says so. */}
                        {u.userRoles.some((r) => r.role.name === 'CustomerAdmin') && (
                          <span className="truncate text-xs text-muted-foreground" title={u.customerCompany?.name}>
                            {u.customerCompany ? `· ${u.customerCompany.name}` : '· not linked'}
                          </span>
                        )}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="border-r">
                    <span className={`rounded px-1.5 py-0.5 text-xs font-bold uppercase ${
                      u.isActive
                        ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'bg-muted text-muted-foreground'
                    }`}>
                      {u.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="outline" onClick={() => setEditingUser(u)}>
                        <Pencil className="size-4" /> Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => toggleActive.mutate({ id: u.id, isActive: !u.isActive })}
                      >
                        {u.isActive ? 'Deactivate' : 'Activate'}
                      </Button>
                      <Button
                        size="sm"
                        variant="destructive"
                        onClick={() => { if (confirm('Delete user?')) deleteMutation.mutate(u.id); }}
                      >
                        Delete
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
            <span className="text-sm text-muted-foreground">
              Page {currentPage} of {totalPages}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm text-muted-foreground">Rows per page</span>
              <Select value={String(pageSize)} onValueChange={(v) => v && setPageSize(Number(v))}>
                <SelectTrigger className="h-8 w-20"><SelectValue placeholder="10" /></SelectTrigger>
                <SelectContent>
                  {PAGE_SIZES.map((n) => <SelectItem key={n} value={String(n)}>{n}</SelectItem>)}
                </SelectContent>
              </Select>
              <Button
                size="sm"
                variant="outline"
                disabled={currentPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft className="size-4" /> Prev
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={currentPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                Next <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
