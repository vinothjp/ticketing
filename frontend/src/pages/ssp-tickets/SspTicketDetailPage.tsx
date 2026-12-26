import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, CircleCheck, Download, Plus, Archive, XCircle } from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTabTitle } from '@/components/workTabsContext';
import { sspStatusPill, useSspDate, type SspTicket } from './sspTicketMeta';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

/**
 * One ticket closed in the previous system (SSP), laid out as a ticket's own
 * screen is — header bar, the green closed bar, the full-width tab strip, the
 * Details grid and the side column — but read-only. SSP's report carries only
 * the ticket's facts, so the tabs it has nothing for say so.
 */
export default function SspTicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const isStaff = roles.includes('Admin') || roles.includes('Viewer') || roles.includes('Manager');
  const { fmtDay, fmtDateTime } = useSspDate();
  const [tab, setTab] = useState('details');

  const { data: ticket, isLoading, isError } = useQuery<SspTicket>({
    queryKey: ['ssp-tickets', 'one', id],
    queryFn: async () => (await api.get(`/api/ssp-tickets/${id}`)).data,
    enabled: !!id,
  });
  useTabTitle(ticket?.ticketNumber);

  if (isLoading) return <p className="text-muted-foreground">Loading...</p>;
  if (isError || !ticket) {
    return (
      <div>
        <BackLink />
        <p className="text-muted-foreground">This SSP ticket could not be found.</p>
      </div>
    );
  }

  const title = ticket.description.replace(/\s+/g, ' ').trim() || `SSP ticket ${ticket.ticketNumber}`;
  const rejected = ticket.status.toLowerCase() === 'rejected';
  const notCarried = (what: string) => (
    <p className="py-6 text-center text-sm text-muted-foreground">
      No {what} — SSP's closed-ticket report carries only the ticket's details.
    </p>
  );

  return (
    <div>
      <BackLink />

      {/* The ticket screen's header bar: number · description · status. */}
      <div className="sticky top-[var(--app-top,3.5rem)] z-10 -mx-8 mb-6 border-b bg-background/95 px-8 py-3 backdrop-blur supports-[backdrop-filter]:bg-background/80 max-md:bg-background max-md:supports-[backdrop-filter]:bg-background">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-x-3">
            <span className="shrink-0 text-sm text-muted-foreground">#{ticket.ticketNumber}</span>
            <h1 className="min-w-0 truncate text-xl font-bold text-foreground" title={title}>{title}</h1>
            <span className={`shrink-0 rounded-full border px-2.5 py-0.5 text-xs font-medium ${sspStatusPill(ticket.status)}`}>
              {ticket.status}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs whitespace-nowrap text-muted-foreground">
            <Archive className="size-3.5" /> Previous system (SSP)
          </div>
        </div>
      </div>

      {/* The one bar, as on a finished ticket: green when closed, red when rejected. */}
      <div className={`mb-5 rounded-lg border px-4 py-3 ${rejected ? 'border-red-500/30 bg-red-500/10' : 'border-emerald-500/30 bg-emerald-500/10'}`}>
        <div className={`flex min-w-0 items-center gap-2 text-sm font-medium ${rejected ? 'text-red-700 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}>
          {rejected ? <XCircle className="size-4 shrink-0" /> : <CheckCircle2 className="size-4 shrink-0" />}
          <span>This ticket was {rejected ? 'rejected' : 'closed'} in the previous system (SSP).</span>
        </div>
        <div className="mt-1 pl-6 text-xs text-muted-foreground">
          {[`Raised ${fmtDay(ticket.ticketDate)}`, ticket.committedDate && `Committed ${fmtDay(ticket.committedDate)}`, 'Read-only history']
            .filter(Boolean).join(' · ')}
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="min-w-0">
        <TabsList className="h-auto w-full flex-wrap">
          <TabsTrigger className="flex-1" value="details">Details</TabsTrigger>
          <TabsTrigger className="flex-1" value="conversation">Conversation</TabsTrigger>
          <TabsTrigger className="flex-1" value="resolution">Resolution</TabsTrigger>
          {isStaff && <TabsTrigger className="flex-1" value="tasks">Tasks</TabsTrigger>}
          {isStaff && <TabsTrigger className="flex-1" value="approvals">Approvals</TabsTrigger>}
          <TabsTrigger className="flex-1" value="comments">Comments</TabsTrigger>
          <TabsTrigger className="flex-1" value="history">History</TabsTrigger>
        </TabsList>
        <div className="grid grid-cols-1 gap-6 pt-4 lg:grid-cols-[minmax(0,1fr)_18rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            <TabsContent value="details" className="space-y-3">
              <Card>
                <CardContent className="pb-4">
                  <div className="mb-2 flex items-center gap-2">
                    <div className="flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
                      {ticket.customerName.slice(0, 2).toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-foreground">{ticket.customerName}</div>
                      <div className="text-xs text-muted-foreground">{fmtDay(ticket.ticketDate)}</div>
                    </div>
                  </div>
                  <div className="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap text-foreground">
                    {ticket.description || '—'}
                  </div>
                </CardContent>
              </Card>

              <Card>
                <CardContent className="space-y-4 py-4">
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <Fact label="Product" value={ticket.productName} />
                    <Fact label="Module" value={ticket.moduleNames.join(', ')} />
                    <Fact label="Ticket date" value={fmtDay(ticket.ticketDate)} />
                    <div className="sm:col-start-1">
                      <Fact label="Assigned agent" value={ticket.employeeName} />
                    </div>
                    <Fact label="Requester" value={null} />
                    <Fact label="Company" value={ticket.customerName} />
                  </div>
                </CardContent>
              </Card>
            </TabsContent>

            <TabsContent value="conversation">{notCarried('conversation was carried over')}</TabsContent>
            <TabsContent value="resolution">{notCarried('resolution notes or logged time were carried over')}</TabsContent>
            <TabsContent value="tasks">{notCarried('tasks were carried over')}</TabsContent>
            <TabsContent value="approvals">{notCarried('approvals were carried over')}</TabsContent>
            <TabsContent value="comments">{notCarried('comments were carried over')}</TabsContent>

            <TabsContent value="history">
              {/* What is known, newest first — SSP's report has no close date. */}
              <ol className="space-y-4">
                {ticket.createdAt && (
                  <HistoryItem icon={Download} summary={`Imported from SSP's ${rejected ? 'rejected' : 'closed'}-ticket report`} meta={`System · ${fmtDateTime(ticket.createdAt)}`} />
                )}
                <HistoryItem icon={rejected ? XCircle : CircleCheck} summary={rejected ? 'Rejected in SSP' : 'Closed in SSP'} meta={`${rejected ? 'Rejection' : 'Close'} date not in SSP's report`} />
                <HistoryItem
                  icon={Plus}
                  summary={`Raised in SSP${ticket.employeeName ? ` · handled by ${ticket.employeeName}` : ''}`}
                  meta={`${ticket.customerName} · ${fmtDay(ticket.ticketDate)}`}
                />
              </ol>
            </TabsContent>
          </div>

          {/* Side column — the clock has stopped, so no SLA panel, as on any closed ticket. */}
          <div className="min-w-0 space-y-3">
            <Card>
              <CardContent className="space-y-3 py-4 text-sm">
                <div>
                  <div className="mb-1 text-xs text-muted-foreground">Status</div>
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-foreground">{ticket.status}</div>
                  <p className="mt-1 text-xs text-muted-foreground">Closed in the previous system.</p>
                </div>
                <div>
                  <div className="mb-1 text-xs text-muted-foreground">Priority</div>
                  <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-foreground">—</div>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Due</span>
                  <span className="text-foreground">{ticket.committedDate ? fmtDay(ticket.committedDate) : '—'}</span>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      </Tabs>
    </div>
  );
}

function BackLink() {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <Button variant="ghost" size="sm" asChild className="-ml-2">
        <Link to={listUrl('/ssp-closed-tickets')}><ArrowLeft className="size-4" /> SSP closed tickets</Link>
      </Button>
      <ScreenHelp />
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div>
      <div className="mb-1 text-xs text-muted-foreground">{label}</div>
      <div className="text-sm text-foreground">{value || '—'}</div>
    </div>
  );
}

function HistoryItem({ icon: Icon, summary, meta }: { icon: typeof Plus; summary: string; meta: string }) {
  return (
    <li className="flex gap-3">
      <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Icon className="size-3.5" />
      </div>
      <div className="min-w-0">
        <div className="text-sm text-foreground">{summary}</div>
        <div className="text-xs text-muted-foreground">{meta}</div>
      </div>
    </li>
  );
}
