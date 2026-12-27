import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, DatabaseBackup, FileArchive, HardDrive } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import api from '@/lib/api';
import { useAuth } from '@/context/AuthContext';
import { formatDateTimeWithPattern, useDateFormat } from '@/lib/dateFormat';
import ScreenHelp from '@/components/ScreenHelp';

interface Backup { name: string; size: number; createdAt: string }

const sizeLabel = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

/** Triggers a database backup on the server and lists the ones there. */
export default function BackupPage() {
  const { user } = useAuth();
  // The platform admin has no organization, so no date format of its own.
  return user?.roles.includes('SuperAdmin')
    ? <Backups fmt={(v) => formatDateTimeWithPattern(v, 'dd/MM/yyyy', 'HH:mm')} />
    : <TenantBackups />;
}

function TenantBackups() {
  const { fmtDateTime } = useDateFormat();
  return <Backups fmt={fmtDateTime} />;
}

function Backups({ fmt }: { fmt: (v: string) => string }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<{ directory: string; backups: Backup[] }>({
    queryKey: ['db-backups'],
    queryFn: async () => (await api.get('/api/backups')).data,
  });
  const create = useMutation({
    mutationFn: async () => (await api.post('/api/backups')).data as Backup,
    onSuccess: (b) => {
      toast.success(`Backup saved: ${b.name}`);
      qc.invalidateQueries({ queryKey: ['db-backups'] });
    },
    onError: (e: { response?: { data?: { message?: string } } }) => toast.error(e.response?.data?.message || 'Backup failed'),
  });
  const backups = data?.backups ?? [];

  return (
    <div>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">Database Backup</h1>
        <ScreenHelp />
      </div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-2xl text-sm text-muted-foreground">
          Saves a copy of the whole database on the server{data ? <> in <code>{data.directory}</code></> : null}. Uploaded
          files (logos, attachments, photos) are not part of it.
        </p>
        <Button onClick={() => create.mutate()} disabled={create.isPending}>
          <DatabaseBackup className="size-4" /> {create.isPending ? 'Backing up…' : 'Back up now'}
        </Button>
      </div>
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50">
              <TableHead className="border-r"><HeadLabel icon={FileArchive}>File</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={CalendarClock}>Taken</HeadLabel></TableHead>
              <TableHead><HeadLabel icon={HardDrive}>Size</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {backups.map((b) => (
              <TableRow key={b.name}>
                <TableCell className="border-r font-semibold text-foreground">{b.name}</TableCell>
                <TableCell className="border-r whitespace-nowrap">{fmt(b.createdAt)}</TableCell>
                <TableCell className="whitespace-nowrap tabular-nums">{sizeLabel(b.size)}</TableCell>
              </TableRow>
            ))}
            {!backups.length && (
              <TableRow>
                <TableCell colSpan={3} className="py-8 text-center text-muted-foreground">
                  {isLoading ? 'Loading…' : 'No backups yet.'}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function HeadLabel({ icon: Icon, children }: { icon: typeof FileArchive; children: React.ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}
