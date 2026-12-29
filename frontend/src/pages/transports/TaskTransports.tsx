import { Link } from 'react-router-dom';
import { AlignLeft, CircleDot, Hash, Layers, Truck, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { useTaskTransports } from './trQueries';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AddTrForm, TrPill, TrRowActions } from './TrParts';
import { trTypeLabel, type TrTaskKind } from './transportMeta';


/**
 * A task's Transport Requests (client request — SAP S/4HANA): its TRs with their
 * status and row actions, and the add row for whoever may add one. Rendered in
 * the ticket task window and the CR task grid's TR dialog.
 */
export default function TaskTransports({ kind, taskId, ticked = false, readOnly = kind !== 'CR_TASK' }: {
  kind: TrTaskKind; taskId: string;
  /** TR required is ticked in the window but not saved yet — show the add row at once (adding a TR saves the tick). */
  ticked?: boolean;
  /**
   * No status moves here (client request): on the ticket screen TRs are only
   * created — their status is moved on TR Review. On by default for a ticket and its tasks.
   */
  readOnly?: boolean;
}) {
  const { data } = useTaskTransports(kind, taskId);
  if (!data?.applies) return null;
  if (!data.trRequired && !ticked && !data.rows.length) {
    return <p className="text-sm text-muted-foreground">{kind === 'TICKET' ? 'This ticket is not marked TR required.' : 'This task is not marked TR required.'}</p>;
  }
  return (
    // min-w-0: a dialog body is a grid, whose items otherwise grow to the table's width.
    <div className="min-w-0 space-y-2">
      {data.rows.length ? (
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead className="border-r"><HeadLabel icon={Hash}>TR no</HeadLabel></TableHead>
                <TableHead className="border-r"><HeadLabel icon={Layers}>Type</HeadLabel></TableHead>
                <TableHead className="w-full border-r"><HeadLabel icon={AlignLeft}>Description</HeadLabel></TableHead>
                <TableHead className={readOnly ? '' : 'border-r'}><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
                {!readOnly && <TableHead className="w-px" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="border-r font-mono text-xs whitespace-nowrap">{r.trNumber}</TableCell>
                  <TableCell className="border-r whitespace-nowrap">{trTypeLabel(r.trType)}</TableCell>
                  <TableCell className="w-full border-r"><span className="block max-w-72 truncate" title={r.description ?? ''}>{r.description || '—'}</span></TableCell>
                  <TableCell className={readOnly ? '' : 'border-r'}>
                    <TrPill status={r.status} />
                    {/* Why a rejected TR ended — its last history entry. */}
                    {r.status === 'REJECTED' && r.events.at(-1)?.remarks && (
                      <span className="mt-1 block max-w-60 truncate text-xs text-red-600 dark:text-red-400" title={r.events.at(-1)!.remarks!}>{r.events.at(-1)!.remarks}</span>
                    )}
                  </TableCell>
                  {!readOnly && <TableCell className="w-px whitespace-nowrap"><TrRowActions row={r} /></TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No TR yet — the {kind === 'TICKET' ? 'ticket' : 'task'} shows as TR pending on TR Review.</p>
      )}
      {data.canAdd && <AddTrForm kind={kind} taskId={taskId} />}
      <p className="text-xs text-muted-foreground">
        A new TR starts as Created (DEV){readOnly ? ' — its status is moved on TR Review' : ''}. A rejected TR is final: add a new one for the fix.{' '}
        <Link to="/transport-review" className="text-primary hover:underline">Open TR Review</Link>
      </p>
    </div>
  );
}

/** The task grids' TR cell opens this: the task's TRs on their own. */
export function TaskTransportsDialog({ kind, taskId, title, onClose }: { kind: TrTaskKind; taskId: string; title: string; onClose: () => void }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Truck className="size-4" /> Transport Requests · {title}</DialogTitle></DialogHeader>
        <TaskTransports kind={kind} taskId={taskId} />
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      {children}
    </span>
  );
}
