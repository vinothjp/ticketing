import { useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Calendar, Clock, Images, MapPin, ScanFace, User, type LucideIcon } from 'lucide-react';
import api from '../../lib/api';
import { useDateFormat } from '@/lib/dateFormat';
import { assetUrl } from '@/lib/assetUrl';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { FACE_KIND_LABEL, LOCATION_LABEL, dayDate, mapUrl, type FaceRequestRow } from './attendanceMeta';

/**
 * The Admin's Face approvals tab (client request): check-ins, check-outs and a
 * Marketing employee's first trip whose face didn't match after 5 tries. The
 * Employee Master photo and the photo taken sit side by side; approving records
 * the punch at the time of the first photo, rejecting records nothing.
 */
export default function FaceApprovals({ rows }: { rows: FaceRequestRow[] }) {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const [deciding, setDeciding] = useState<{ row: FaceRequestRow; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const close = () => { setDeciding(null); setNote(''); };
  const decide = useMutation({
    mutationFn: () => api.post(`/api/attendance/face-requests/${deciding!.row.id}/decision`, { approve: deciding!.approve, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(deciding!.approve ? 'Approved — recorded at the time of the first photo' : 'Rejected — nothing recorded');
      close();
      qc.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (e: unknown) => toast.error((e as { response?: { data?: { message?: string } } }).response?.data?.message || 'Could not save'),
  });

  return (
    <div className="overflow-hidden rounded-lg border">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="bg-muted/50 hover:bg-muted/50">
            <TableHead className="w-[17%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>
            <TableHead className="w-[12%] border-r"><HeadLabel icon={Calendar}>Date</HeadLabel></TableHead>
            <TableHead className="w-[20%] border-r"><HeadLabel icon={Images}>Master · taken</HeadLabel></TableHead>
            <TableHead className="w-[10%] border-r"><HeadLabel icon={ScanFace}>Match</HeadLabel></TableHead>
            <TableHead className="w-[14%] border-r"><HeadLabel icon={Clock}>First photo</HeadLabel></TableHead>
            <TableHead className="border-r"><HeadLabel icon={MapPin}>Location</HeadLabel></TableHead>
            <TableHead className="w-px" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent"><TableCell colSpan={7} className="text-center text-muted-foreground">Nothing waiting for approval.</TableCell></TableRow>
          ) : rows.map((r) => {
            const map = r.lat != null && r.lng != null ? mapUrl(r.lat, r.lng) : null;
            return (
              <TableRow key={r.id}>
                <TableCell className="overflow-hidden border-r">
                  <span className="block truncate font-medium">{r.employeeName ?? '—'}</span>
                  {r.employeeId && <span className="block truncate text-xs text-muted-foreground">{r.employeeId}</span>}
                </TableCell>
                <TableCell className="overflow-hidden border-r">
                  <span className="block whitespace-nowrap">{fmtDate(dayDate(r.attendanceDate))}</span>
                  <span className="block truncate text-xs text-muted-foreground">{FACE_KIND_LABEL[r.kind]}</span>
                </TableCell>
                <TableCell className="border-r">
                  <div className="flex items-center gap-2">
                    <Thumb src={r.masterPhoto} alt="Employee Master photo" />
                    <Thumb src={r.photo} alt="Photo taken" />
                  </div>
                </TableCell>
                <TableCell className="overflow-hidden border-r text-sm">
                  {r.engineFailed && r.lastDistance == null
                    ? <span className="text-muted-foreground" title="The face check could not run">Not checked</span>
                    : <span title="Distance from the master photo — 0.50 or less passes">{r.lastDistance == null ? 'No face' : r.lastDistance.toFixed(2)}</span>}
                  <span className="block text-xs text-muted-foreground">{r.failedTries} tries</span>
                </TableCell>
                <TableCell className="border-r whitespace-nowrap text-sm">{fmtDateTime(r.startedAt)}</TableCell>
                <TableCell className="overflow-hidden border-r text-sm">
                  <span className="block truncate">{r.locationType ? LOCATION_LABEL[r.locationType] ?? r.locationType : '—'}{r.customerName ? ` · ${r.customerName}` : ''}</span>
                  {map && <a href={map} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">View on map</a>}
                </TableCell>
                <TableCell className="w-px whitespace-nowrap">
                  <div className="flex gap-1">
                    <Button size="sm" onClick={() => setDeciding({ row: r, approve: true })}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => setDeciding({ row: r, approve: false })}>Reject</Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Dialog open={!!deciding} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{deciding?.approve ? 'Approve' : 'Reject'} {deciding ? FACE_KIND_LABEL[deciding.row.kind].toLowerCase() : ''}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            {deciding?.approve
              ? `It will be recorded at ${fmtDateTime(deciding.row.startedAt)}, when the first photo was taken.`
              : deciding?.row.kind === 'TRIP_START'
                ? 'The trip stays on their travel log, but the day gets no attendance.'
                : 'Nothing is recorded — they can try again.'}
          </p>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to the employee (optional)" />
          <DialogFooter>
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button variant={deciding?.approve ? 'default' : 'destructive'} disabled={decide.isPending} onClick={() => decide.mutate()}>
              {deciding?.approve ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Thumb({ src, alt }: { src: string | null; alt: string }) {
  const url = src ? assetUrl(src) ?? undefined : undefined;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" title={alt}>
      <img src={url} alt={alt} className="size-12 rounded border object-cover" />
    </a>
  ) : <span className="flex size-12 items-center justify-center rounded border text-xs text-muted-foreground" title={alt}>—</span>;
}

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
