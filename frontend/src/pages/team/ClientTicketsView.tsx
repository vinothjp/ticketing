import { useContext, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Search, Ticket as TicketIcon } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { WorkTabsContext, useIsTabActive } from '@/components/workTabsContext';
import { useDateFormat } from '@/lib/dateFormat';
import api from '@/lib/api';
import { cn } from '@/lib/utils';

/** One ticket of a client the viewer is account manager / project manager of. */
interface ClientTicket {
  id: string;
  ticketNumber: string;
  subject: string;
  status: string;
  priority: string | null;
  client: string | null;
  product: string | null;
  agent: string | null;
  createdAt: string;
  dueDate: string | null;
  overdue: boolean;
  asAccountManager: boolean;
  asProjectManager: boolean;
}

/**
 * The tickets of the clients the viewer looks after (client request): every
 * ticket of a client they are account manager of, and of each client product
 * they are project manager of — grouped by client, open ones by default.
 */
export function ClientTicketsView() {
  const tabActive = useIsTabActive();
  const { fmtDate } = useDateFormat();
  const { openTab } = useContext(WorkTabsContext);
  const navigate = useNavigate();
  const [scope, setScope] = useState<'open' | 'all'>('open');
  const [search, setSearch] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());

  const { data, isLoading } = useQuery<{ tickets: ClientTicket[] }>({
    queryKey: ['team-client-tickets', scope],
    queryFn: async () => (await api.get('/api/team/clients', { params: { scope } })).data,
    enabled: tabActive,
    refetchOnMount: 'always',
  });

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const rows = (data?.tickets ?? []).filter((t) => !q
      || [t.ticketNumber, t.subject, t.client, t.product, t.agent].some((v) => v?.toLowerCase().includes(q)));
    const byClient = new Map<string, ClientTicket[]>();
    for (const t of rows) {
      const key = t.client ?? '—';
      byClient.set(key, [...(byClient.get(key) ?? []), t]);
    }
    return [...byClient.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data, search]);

  const open = (id: string) => {
    const to = `/tickets/${id}`;
    if (openTab) openTab(to, { exact: true });
    else navigate(to);
  };
  const toggle = (key: string) =>
    setClosed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search tickets, clients, agents" className="pl-8" />
        </div>
        <div className="inline-flex rounded-md border p-0.5 text-sm">
          {(['open', 'all'] as const).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setScope(s)}
              className={cn('rounded px-3 py-1', scope === s ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-accent')}
            >
              {s === 'open' ? 'Open' : 'All'}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{scope === 'open' ? 'No open tickets for your clients.' : 'No tickets for your clients.'}</p>
      ) : (
        <div className="rounded-lg border bg-card p-2">
          {groups.map(([client, tickets]) => {
            const shut = closed.has(client);
            const overdue = tickets.filter((t) => t.overdue).length;
            const asAccount = tickets.some((t) => t.asAccountManager);
            const pmProducts = [...new Set(tickets.filter((t) => t.asProjectManager && t.product).map((t) => t.product!))];
            return (
              <div key={client}>
                <button
                  type="button"
                  onClick={() => toggle(client)}
                  aria-expanded={!shut}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent"
                >
                  {shut ? <ChevronRight className="size-4 shrink-0" /> : <ChevronDown className="size-4 shrink-0" />}
                  <span className="truncate font-medium text-foreground" title={client}>{client}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {[asAccount && 'Account manager', pmProducts.length && `Project manager · ${pmProducts.join(', ')}`].filter(Boolean).join(' · ')}
                  </span>
                  <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                    {tickets.length} ticket{tickets.length === 1 ? '' : 's'}
                    {overdue > 0 && <span className="font-semibold text-destructive"> · {overdue} overdue</span>}
                  </span>
                </button>
                {!shut && (
                  <div className="mb-1">
                    {tickets.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => open(t.id)}
                        className="ml-6 flex w-[calc(100%-1.5rem)] items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-accent"
                      >
                        <TicketIcon className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="shrink-0 text-muted-foreground">{t.ticketNumber}</span>
                        <span className="min-w-0 flex-1 truncate text-foreground" title={t.subject}>{t.subject}</span>
                        {t.product && <span className="hidden shrink-0 text-xs text-muted-foreground md:inline">{t.product}</span>}
                        <span className="shrink-0 text-xs text-muted-foreground" title="Assigned agent">{t.agent ?? 'Unassigned'}</span>
                        {t.priority && <span className="shrink-0 text-xs text-muted-foreground">{t.priority}</span>}
                        <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs font-medium">{t.status}</span>
                        {t.dueDate && (
                          <span className={cn('shrink-0 whitespace-nowrap text-xs', t.overdue ? 'font-semibold text-destructive' : 'text-muted-foreground')}>
                            Due {fmtDate(t.dueDate)}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
