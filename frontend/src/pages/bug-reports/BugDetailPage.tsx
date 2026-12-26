import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { cn } from '@/lib/utils';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft, CheckCircle2, CircleDot, Mail, MessageSquare, Paperclip, RotateCcw, Save, Send, Wrench, Bug as BugIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { assetUrl } from '@/lib/assetUrl';
import { useDateFormat } from '@/lib/dateFormat';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  BUG_SEVERITY_LABEL, BUG_SEVERITY_META, BUG_STATUS_LABEL, BUG_STATUS_PILL, DEVELOPER_STATUSES, isImage,
  type BugDetail, type BugFile,
} from './bugMeta';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

const HISTORY_ICON: Record<string, typeof CircleDot> = {
  REPORTED: BugIcon, STATUS_CHANGED: CircleDot, FIXED: Wrench, CLOSED: CheckCircle2, REOPENED: RotateCcw, COMMENT_ADDED: MessageSquare,
};

/**
 * One bug report, laid out like the ticket screen: a sticky header bar, one
 * bar above the tabs for the fixed / closed state and its actions, the tabs on
 * the left and the live controls on the right. Tabs: Details · Conversation ·
 * Resolution · History.
 *  - The developer and Admins pick Open / In Progress — a draft until the header
 *    Save. Fixed is reached only from the Resolution tab, with the fix notes.
 *  - The reporter or an Admin closes a Fixed bug, or reopens a Fixed / Closed one with a reason.
 */
export default function BugDetailPage() {
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const { fmtDateTime } = useDateFormat();
  const [tab, setTab] = useState('details');
  const [draftStatus, setDraftStatus] = useState<string | null>(null);
  const [reopenOpen, setReopenOpen] = useState(false);
  const [reason, setReason] = useState('');

  const { data: bug, isLoading } = useQuery<BugDetail>({
    queryKey: ['bug-reports', id],
    queryFn: async () => (await api.get(`/api/bug-reports/${id}`)).data,
    enabled: !!id,
  });

  const dirty = !!bug && draftStatus !== null && draftStatus !== bug.status;
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const refresh = (data: BugDetail) => {
    qc.setQueryData(['bug-reports', id], data);
    qc.invalidateQueries({ queryKey: ['bug-reports'], exact: true });
  };
  const fail = (fallback: string) => (e: any) => toast.error(e.response?.data?.message || fallback);

  const saveStatus = useMutation({
    mutationFn: async () => (await api.patch(`/api/bug-reports/${id}/status`, { status: draftStatus })).data as BugDetail,
    onSuccess: (data) => { refresh(data); setDraftStatus(null); toast.success(`Status set to ${BUG_STATUS_LABEL[data.status]}`); },
    onError: fail('Could not change the status'),
  });
  const close = useMutation({
    mutationFn: async () => (await api.post(`/api/bug-reports/${id}/close`)).data as BugDetail,
    onSuccess: (data) => { refresh(data); toast.success('Bug closed'); },
    onError: fail('Could not close the bug'),
  });
  const markFixed = useMutation({
    mutationFn: async (resolution: string) =>
      (await api.patch(`/api/bug-reports/${id}/status`, { status: 'FIXED', resolution })).data as BugDetail,
    onSuccess: (data) => { refresh(data); setDraftStatus(null); toast.success('Marked as fixed — the reporter has been asked to close it'); },
    onError: fail('Could not mark the bug fixed'),
  });
  const reopen = useMutation({
    mutationFn: async () => (await api.post(`/api/bug-reports/${id}/reopen`, { reason: reason.trim() })).data as BugDetail,
    onSuccess: (data) => { refresh(data); setReopenOpen(false); setReason(''); toast.success('Bug reopened — the developer has been told'); },
    onError: fail('Could not reopen the bug'),
  });

  if (isLoading) return <p className="text-muted-foreground">Loading...</p>;
  if (!bug) return <p className="text-muted-foreground">Bug report not found.</p>;

  const sev = BUG_SEVERITY_META[bug.severity] ?? BUG_SEVERITY_META.LOW;
  const status = draftStatus ?? bug.status;
  const showBar = bug.status === 'FIXED' || bug.status === 'CLOSED';

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to={listUrl('/bug-reports')}><ArrowLeft className="size-4" /> All bug reports</Link>
        </Button>
        <ScreenHelp />
      </div>

      {/* One row: identity on the left, Save on the right. */}
      <div className="sticky top-[var(--app-top,3.5rem)] z-10 -mx-8 mb-6 border-b bg-background/95 px-8 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 max-md:bg-background max-md:supports-[backdrop-filter]:bg-background">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-x-3">
            <span className="shrink-0 text-sm text-muted-foreground">#{bug.bugNumber}</span>
            <h1 className="min-w-0 truncate text-xl font-bold text-foreground" title={bug.subject}>{bug.subject}</h1>
            <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${sev.badge}`}>{BUG_SEVERITY_LABEL[bug.severity]}</span>
            <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${BUG_STATUS_PILL[bug.status] ?? ''}`}>
              {BUG_STATUS_LABEL[bug.status] ?? bug.status}
            </span>
          </div>
          {bug.mayChangeStatus && (
            <div className="flex shrink-0 items-center gap-2">
              {dirty && (
                <Button variant="ghost" onClick={() => setDraftStatus(null)} disabled={saveStatus.isPending}>Discard</Button>
              )}
              <Button
                variant={dirty ? 'default' : 'outline'}
                disabled={!dirty || saveStatus.isPending}
                title={dirty ? 'Save the status change' : 'No unsaved changes'}
                onClick={() => saveStatus.mutate()}
              >
                <Save className="size-4" /> {saveStatus.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* The fixed / closed state and its actions, above the tabs so it reads the same on every tab. */}
      {showBar && (
        <div className="mb-4 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-sm font-medium text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="size-4" />
              {bug.status === 'FIXED'
                ? (bug.mayClose ? 'The developer has fixed this bug. Kindly check it and close the bug — or reopen it if the problem is still there.' : 'The developer has fixed this bug. It closes once the reporter confirms it.')
                : bug.closedAutomatically ? 'This bug was closed automatically — nobody closed it within the auto-close days after the fix.' : 'This bug is closed.'}
            </div>
            <div className="flex items-center gap-2">
              {bug.mayClose && (
                <Button size="sm" onClick={() => close.mutate()} disabled={close.isPending}>
                  <CheckCircle2 className="size-4" /> {close.isPending ? 'Closing…' : 'Close bug'}
                </Button>
              )}
              {bug.mayReopen && (
                <Button size="sm" variant="outline" onClick={() => setReopenOpen(true)}>
                  <RotateCcw className="size-4" /> Reopen
                </Button>
              )}
              {/* Past the reopen window or the reopen cap (Organization screen) — a new bug instead, as tickets. */}
              {bug.reopenBlocked && (
                <Button
                  size="sm" variant="outline" asChild
                  title={bug.limitReached
                    ? `Already reopened the maximum of ${bug.maxReopens} time${bug.maxReopens === 1 ? '' : 's'}`
                    : 'The reopen window has passed'}
                >
                  <Link to="/bug-reports/new"><BugIcon className="size-4" /> Report a new bug</Link>
                </Button>
              )}
            </div>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {bug.fixedAt && <span title={fmtDateTime(bug.fixedAt)}>Fixed {fmtDateTime(bug.fixedAt)}</span>}
            {bug.closedAt && <span title={fmtDateTime(bug.closedAt)}>{bug.fixedAt ? ' · ' : ''}Closed {fmtDateTime(bug.closedAt)}</span>}
            {bug.reopenedCount > 0 && <span> · Reopened {bug.reopenedCount}×</span>}
            {bug.autoCloseAt && <span title={fmtDateTime(bug.autoCloseAt)}> · Closes automatically {fmtDateTime(bug.autoCloseAt)} unless closed or reopened</span>}
            {bug.mayReopen && bug.reopenDeadline && <span title={fmtDateTime(bug.reopenDeadline)}> · Reopenable until {fmtDateTime(bug.reopenDeadline)}</span>}
          </div>
          {bug.resolution && (
            <div className="mt-2 text-sm text-foreground">
              <span className="font-medium">Resolution: </span>
              <span className="whitespace-pre-wrap">{bug.resolution}</span>
            </div>
          )}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full">
          <TabsTrigger className="flex-1" value="details">Details</TabsTrigger>
          <TabsTrigger className="flex-1" value="conversation">Conversation</TabsTrigger>
          <TabsTrigger className="flex-1" value="resolution">Resolution</TabsTrigger>
          <TabsTrigger className="flex-1" value="history">History</TabsTrigger>
        </TabsList>
        <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            <TabsContent value="details" className="mt-0 space-y-4">
              {bug.status === 'OPEN' && bug.reopenedCount > 0 && bug.reopenReason && (
                <div className="rounded-lg border border-orange-500/30 bg-orange-500/10 px-4 py-3 text-sm">
                  <div className="font-medium text-orange-800 dark:text-orange-200">Reopened {bug.reopenedCount}× — the problem came back</div>
                  <div className="mt-1 whitespace-pre-wrap text-foreground">{bug.reopenReason}</div>
                </div>
              )}
              <Card>
                <CardContent className="py-4">
                  <div className="mb-3 flex items-center gap-3">
                    <div className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                      {bug.reportedByName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground">{bug.reportedByName}</div>
                      <div className="text-xs text-muted-foreground" title={fmtDateTime(bug.createdAt)}>{fmtDateTime(bug.createdAt)}</div>
                    </div>
                  </div>
                  <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap text-foreground">{bug.description}</div>
                  <Files files={bug.attachments} />
                </CardContent>
              </Card>
              <Card>
                <CardContent className="grid grid-cols-1 gap-4 py-4 sm:grid-cols-3">
                  <Fact label="Screen / page" value={bug.screen} />
                  <Fact label="Severity" value={BUG_SEVERITY_LABEL[bug.severity] ?? bug.severity} />
                  <Fact label="Developer" value={bug.developer?.name ?? 'Not set'} />
                  <Fact label="Reported by" value={bug.reportedByName} className="sm:col-start-1" />
                  <Fact label="Reported on" value={fmtDateTime(bug.createdAt)} />
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="conversation" className="mt-0">
              <Conversation bug={bug} fmt={fmtDateTime} onPosted={() => qc.invalidateQueries({ queryKey: ['bug-reports', id] })} />
            </TabsContent>

            <TabsContent value="resolution" className="mt-0">
              <Resolution
                bug={bug}
                fmt={fmtDateTime}
                saving={markFixed.isPending}
                onMarkFixed={(notes) => markFixed.mutate(notes)}
              />
            </TabsContent>

            <TabsContent value="history" className="mt-0">
              <Card>
                <CardContent className="py-4">
                  {bug.activities.length === 0 && <p className="text-sm text-muted-foreground">No history yet.</p>}
                  <ol className="space-y-3">
                    {bug.activities.map((a) => {
                      const Icon = HISTORY_ICON[a.type] ?? CircleDot;
                      const why = typeof a.meta?.reason === 'string' ? a.meta.reason : null;
                      return (
                        <li key={a.id} className="flex gap-3">
                          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted">
                            <Icon className="size-3.5 text-muted-foreground" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm text-foreground">{a.summary}</div>
                            {why && <div className="mt-0.5 text-sm whitespace-pre-wrap text-muted-foreground">Reason: {why}</div>}
                            {typeof a.meta?.resolution === 'string' && (
                              <div className="mt-0.5 text-sm whitespace-pre-wrap text-muted-foreground">Resolution: {a.meta.resolution}</div>
                            )}
                            <div className="text-xs text-muted-foreground" title={fmtDateTime(a.createdAt)}>{fmtDateTime(a.createdAt)}</div>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                </CardContent>
              </Card>
            </TabsContent>
          </div>

          {/* The live controls — status for the developer and Admins, the facts for everyone. */}
          <div className="min-w-0 space-y-3">
            <Card>
              <CardContent className="space-y-3 py-4 text-sm">
                <div>
                  <div className="mb-1 text-xs text-muted-foreground">Status</div>
                  {bug.mayChangeStatus ? (
                    <Select
                      value={status}
                      onValueChange={(v) => {
                        if (!v) return; // Radix's empty re-emit, never a real pick
                        // Fixed needs the fix notes — sent from the Resolution tab, as a ticket's Resolve.
                        if (v === 'FIXED' && bug.status !== 'FIXED') {
                          toast.error('Write the resolution notes and click Mark as fixed on the Resolution tab');
                          setTab('resolution');
                          return;
                        }
                        setDraftStatus(v);
                      }}
                    >
                      <SelectTrigger className="w-full"><SelectValue placeholder="Pick a status" /></SelectTrigger>
                      <SelectContent>
                        {DEVELOPER_STATUSES.map((s) => <SelectItem key={s} value={s}>{BUG_STATUS_LABEL[s]}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : (
                    <div className="font-medium text-foreground">{BUG_STATUS_LABEL[bug.status] ?? bug.status}</div>
                  )}
                  <div className="mt-1 text-xs text-muted-foreground" title={fmtDateTime(bug.statusChangedAt)}>
                    In this status since {fmtDateTime(bug.statusChangedAt)}
                  </div>
                  {bug.mayChangeStatus && bug.status !== 'FIXED' && (
                    <div className="mt-1 text-xs text-muted-foreground">Closing is the reporter's, once it is Fixed.</div>
                  )}
                </div>
                <Fact label="Severity" value={BUG_SEVERITY_LABEL[bug.severity] ?? bug.severity} />
                <Fact label="Developer" value={bug.developer?.name ?? 'Not set'} />
                <Fact label="Reported by" value={bug.reportedByName} />
              </CardContent>
            </Card>
          </div>
        </div>
      </Tabs>

      <Dialog open={reopenOpen} onOpenChange={(o) => { if (!reopen.isPending) setReopenOpen(o); }}>
        <DialogContent>
          <DialogHeader><DialogTitle>Reopen {bug.bugNumber}</DialogTitle></DialogHeader>
          <div className="space-y-1.5">
            <div className="text-sm text-muted-foreground">Why is it being reopened? The developer is told.</div>
            <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. The dropdown is still empty after the update." />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReopenOpen(false)} disabled={reopen.isPending}>Cancel</Button>
            <Button
              onClick={() => (reason.trim() ? reopen.mutate() : toast.error('Give the reason for reopening'))}
              disabled={reopen.isPending}
            >
              {reopen.isPending ? 'Reopening…' : 'Reopen'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Fact({ label, value, className }: { label: string; value: string; className?: string }) {
  return (
    <div className={className}>
      <div className="mb-1 text-xs text-muted-foreground">{label}</div>
      <div className="truncate text-sm text-foreground" title={value}>{value}</div>
    </div>
  );
}

function Files({ files }: { files: BugFile[] }) {
  if (!files?.length) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {files.map((f) => (
        <a key={f.filePath} href={assetUrl(f.filePath)!} target="_blank" rel="noreferrer" title={f.fileName}
          className="group overflow-hidden rounded-md border bg-background text-xs text-foreground hover:bg-accent">
          {isImage(f.fileName) ? (
            <img src={assetUrl(f.filePath)!} alt={f.fileName} className="h-24 w-36 object-cover" />
          ) : (
            <span className="flex items-center gap-1 px-2.5 py-1"><Paperclip className="size-3" /> {f.fileName}</span>
          )}
        </a>
      ))}
    </div>
  );
}

/** The fix notes: the developer / an Admin writes them and marks the bug fixed; everyone else reads them. */
function Resolution({ bug, fmt, saving, onMarkFixed }: {
  bug: BugDetail; fmt: (v: string) => string; saving: boolean; onMarkFixed: (notes: string) => void;
}) {
  // A reopen brings the box back with the last notes, to be revised.
  const [notes, setNotes] = useState(bug.resolution ?? '');
  const editable = bug.mayChangeStatus && bug.status !== 'FIXED';
  const earlier = bug.activities
    .filter((a) => a.type === 'FIXED' && typeof a.meta?.resolution === 'string')
    .map((a) => ({ id: a.id, by: a.actorName, at: a.createdAt, notes: a.meta!.resolution as string }));
  const current = bug.status === 'FIXED' || bug.status === 'CLOSED';
  const past = current ? earlier.slice(1) : earlier;

  return (
    <div className="space-y-4">
      {editable ? (
        <Card>
          <CardContent className="space-y-3 py-4">
            <div className="text-sm font-medium text-foreground">Resolution notes <span className="text-destructive">*</span></div>
            <Textarea rows={6} value={notes} onChange={(e) => setNotes(e.target.value)}
              placeholder="What was wrong and what was changed — the reporter checks this before closing the bug." />
            <div className="flex justify-end">
              <Button
                disabled={saving}
                onClick={() => (notes.trim() ? onMarkFixed(notes.trim()) : toast.error('Write the resolution notes first'))}
              >
                <Wrench className="size-4" /> {saving ? 'Saving…' : 'Mark as fixed'}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : current && bug.resolution ? (
        <Card>
          <CardContent className="py-4">
            <div className="mb-1 text-xs text-muted-foreground">
              Resolution{earlier[0] ? ` · ${earlier[0].by ?? ''} · ${fmt(earlier[0].at)}` : ''}
            </div>
            <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap text-foreground">{bug.resolution}</div>
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">Not fixed yet — the developer writes the resolution when the bug is fixed.</p>
      )}

      {past.length > 0 && (
        <Card>
          <CardContent className="space-y-3 py-4">
            <div className="text-sm font-medium text-foreground">Earlier fixes (reopened)</div>
            {past.map((r) => (
              <div key={r.id}>
                <div className="text-xs text-muted-foreground" title={fmt(r.at)}>{r.by ?? '—'} · {fmt(r.at)}</div>
                <div className="mt-0.5 text-sm whitespace-pre-wrap text-foreground">{r.notes}</div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/** The reporter, the developer and Admins chat here — the ticket Conversation's layout. */
function Conversation({ bug, fmt, onPosted }: { bug: BugDetail; fmt: (v: string) => string; onPosted: () => void }) {
  const { user } = useAuth();
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [channel, setChannel] = useState<'CHAT' | 'EMAIL'>('CHAT');
  // An email reply goes to the other side: the reporter writes to the developer, anyone else to the reporter.
  const iAmReporter = bug.reportedById === user?.id;
  const emailTarget = iAmReporter ? (bug.developer ? `${bug.developer.name}, the developer` : null) : `${bug.reportedByName}, who reported it`;
  const post = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append('body', body.trim());
      fd.append('channel', channel);
      files.forEach((f) => fd.append('files', f));
      return (await api.post(`/api/bug-reports/${bug.id}/comments`, fd)).data as { emailStatus?: string | null };
    },
    onSuccess: (c) => {
      setBody(''); setFiles([]); onPosted();
      if (c.emailStatus === 'FAILED') toast.error('Saved, but the email could not be sent');
      else if (c.emailStatus === 'SENT') toast.success('Email sent');
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not send the message'),
  });
  // Newest first, under the composer — as the ticket's Conversation.
  const messages = [...bug.comments].reverse();

  return (
    <div className="space-y-4">
      <div className="rounded-lg border p-3">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <Select value={channel} onValueChange={(v) => { if (v) setChannel(v as 'CHAT' | 'EMAIL'); }}>
            <SelectTrigger className="h-8 w-44"><SelectValue placeholder="Chat" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="CHAT">Chat</SelectItem>
              <SelectItem value="EMAIL">Email reply</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-xs text-muted-foreground">
            {channel === 'CHAT'
              ? 'Posted in the thread — the reporter, the developer and Admins see it here'
              : emailTarget ? `Posted in the thread and emailed to ${emailTarget}` : 'No developer is set on the Organization screen — send it as chat'}
          </span>
        </div>
        <Textarea
          rows={3} value={body} onChange={(e) => setBody(e.target.value)}
          placeholder={channel === 'EMAIL' ? 'Write the email…' : 'Chat about this bug…'}
          className={channel === 'CHAT' ? 'bg-sky-50 dark:bg-sky-950/20' : undefined}
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <Paperclip className="size-4" />
            {files.length ? `${files.length} file(s)` : 'Attach'}
            <input type="file" multiple className="hidden" onChange={(e) => setFiles(Array.from(e.target.files ?? []).slice(0, 5))} />
          </label>
          <Button
            size="sm"
            disabled={post.isPending || (channel === 'EMAIL' ? !body.trim() || !emailTarget : !body.trim() && !files.length)}
            onClick={() => post.mutate()}
          >
            <Send className="size-4" /> {post.isPending ? 'Sending…' : channel === 'EMAIL' ? 'Send email' : 'Send chat'}
          </Button>
        </div>
      </div>

      {messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">No messages yet.</p>
      ) : (
        <div className="space-y-3">
          {messages.map((c) => {
            const mine = c.authorId === user?.id;
            const email = c.channel === 'EMAIL';
            return (
              <div key={c.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                <div className={cn(
                  'max-w-[85%] rounded-lg border px-3 py-2 text-sm',
                  // Chat tinted, as on the ticket's Conversation; emails plain.
                  email ? (mine ? 'bg-primary/5' : 'bg-muted') : 'border-sky-300 bg-sky-50 dark:border-sky-900 dark:bg-sky-950/20',
                )}>
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    {email ? <Mail className="size-3" /> : <MessageSquare className="size-3" />}
                    <span className="font-medium text-foreground">{c.authorName}</span>
                    <span title={fmt(c.createdAt)}>· {fmt(c.createdAt)}</span>
                    {email ? (
                      <span title={c.emailTo ?? undefined} className={c.emailStatus === 'FAILED' ? 'font-medium text-destructive' : undefined}>
                        · email {c.emailStatus === 'FAILED' ? 'failed' : 'sent'}
                      </span>
                    ) : <span>· chat</span>}
                  </div>
                  {c.body && <div className="whitespace-pre-wrap text-foreground">{c.body}</div>}
                  <Files files={c.attachments} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
