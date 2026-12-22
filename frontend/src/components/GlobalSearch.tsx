import { useEffect, useMemo, useRef, useState, useContext } from 'react';
import { WorkTabsContext } from './workTabsContext';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Search, Ticket, Building2, Boxes, ListTree, Loader2, IdCard, FolderKanban, BookOpen, Menu, Archive } from 'lucide-react';
import api from '../lib/api';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

type HitType = 'ticket' | 'sspTicket' | 'client' | 'product' | 'module' | 'employee' | 'project' | 'kb' | 'menu';
interface SearchHit {
  type: HitType;
  id: string;
  title: string;
  subtitle: string | null;
  to: string;
}

const GROUPS: { type: HitType; label: string; icon: typeof Ticket }[] = [
  { type: 'menu', label: 'Pages', icon: Menu },
  { type: 'ticket', label: 'Tickets', icon: Ticket },
  { type: 'sspTicket', label: 'SSP closed tickets', icon: Archive },
  { type: 'client', label: 'Clients', icon: Building2 },
  { type: 'employee', label: 'Employees', icon: IdCard },
  { type: 'project', label: 'Projects', icon: FolderKanban },
  { type: 'kb', label: 'Knowledge Base', icon: BookOpen },
  { type: 'product', label: 'Products', icon: Boxes },
  { type: 'module', label: 'Modules', icon: ListTree },
];

const NAV_ITEMS: { label: string; to: string }[] = [
  { label: 'Dashboard', to: '/dashboard' },
  { label: 'Tickets', to: '/tickets' },
  { label: 'SSP Closed Tickets', to: '/ssp-closed-tickets' },
  { label: 'Knowledge Base', to: '/knowledge-base' },
  { label: 'Projects', to: '/projects' },
  { label: 'Change Request', to: '/change-requests' },
  { label: 'Timesheet', to: '/timesheet' },
  { label: 'Client Visits', to: '/client-visits' },
  { label: 'Users', to: '/users' },
  { label: 'Roles', to: '/roles' },
  { label: 'Clients', to: '/admin/customer-companies' },
  { label: 'Products', to: '/admin/products' },
  { label: 'Templates', to: '/admin/templates' },
  { label: 'Option List', to: '/admin/options' },
  { label: 'SLA Policies', to: '/admin/sla' },
  { label: 'Employee Master', to: '/admin/employees' },
  { label: 'Asset Master', to: '/admin/assets' },
  { label: 'Organization', to: '/organization' },
];

/**
 * The header search box. Types at least two characters, waits out a 250ms
 * debounce, then lists tickets (by number or subject), clients, products and
 * modules; picking one navigates to its screen.
 */
export default function GlobalSearch() {
  const navigate = useNavigate();
  const { openTab } = useContext(WorkTabsContext);
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(id);
  }, [term]);

  const enabled = debounced.length >= 2;
  const { data: apiHits = [], isFetching } = useQuery<SearchHit[]>({
    queryKey: ['global-search', debounced],
    queryFn: async () => (await api.get('/api/search', { params: { q: debounced } })).data,
    enabled,
    staleTime: 30_000,
  });

  const hits = useMemo(() => {
    if (!enabled) return [];
    const lc = debounced.toLowerCase();
    const menuHits: SearchHit[] = NAV_ITEMS
      .filter((n) => n.label.toLowerCase().includes(lc))
      .slice(0, 5)
      .map((n) => ({ type: 'menu' as const, id: n.to, title: n.label, subtitle: null, to: n.to }));
    return [...menuHits, ...apiHits];
  }, [apiHits, debounced, enabled]);

  // Flat, group-ordered list — what the arrow keys walk and Enter picks.
  const ordered = useMemo(
    () => GROUPS.flatMap((g) => hits.filter((h) => h.type === g.type)),
    [hits],
  );
  // Held rather than derived, so it survives a refetch; clamped here because a
  // narrower result set can leave it past the end.
  const activeIndex = ordered.length ? Math.min(active, ordered.length - 1) : 0;

  // Click outside closes the panel.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  function go(hit: SearchHit) {
    setOpen(false);
    setTerm('');
    setDebounced('');
    if (openTab) openTab(hit.to, { exact: true });
    else navigate(hit.to);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (!ordered.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (Math.min(i, ordered.length - 1) + 1) % ordered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => (Math.min(i, ordered.length - 1) - 1 + ordered.length) % ordered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(ordered[activeIndex] ?? ordered[0]);
    }
  }

  const showPanel = open && enabled;

  return (
    <div ref={boxRef} className="relative w-full max-w-xs">
      <Search className="absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={term}
        onChange={(e) => {
          setTerm(e.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
        placeholder="Search..."
        className="pl-8"
      />
      {isFetching && (
        <Loader2 className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
      )}

      {showPanel && (
        <div className="absolute top-full left-0 z-50 mt-1 max-h-96 w-[22rem] overflow-y-auto rounded-lg border bg-popover p-1 shadow-lg max-md:fixed max-md:inset-x-2 max-md:top-14 max-md:w-auto">
          {ordered.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              {isFetching ? 'Searching…' : `No matches for “${debounced}”`}
            </div>
          ) : (
            GROUPS.map((group) => {
              const rows = hits.filter((h) => h.type === group.type);
              if (!rows.length) return null;
              const Icon = group.icon;
              return (
                <div key={group.type}>
                  <div className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
                    {group.label}
                  </div>
                  {rows.map((hit) => {
                    // Position in the flat, group-ordered list — what the arrows track.
                    const i = ordered.indexOf(hit);
                    return (
                      <button
                        key={`${hit.type}-${hit.id}`}
                        type="button"
                        onMouseEnter={() => setActive(i)}
                        onClick={() => go(hit)}
                        className={cn(
                          'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left',
                          i === activeIndex && 'bg-accent',
                        )}
                      >
                        <Icon className="size-4 shrink-0 text-muted-foreground" />
                        <span className="min-w-0">
                          <span className="block truncate text-sm text-foreground" title={hit.title}>
                            {hit.title}
                          </span>
                          {hit.subtitle && (
                            <span className="block truncate text-xs text-muted-foreground">
                              {hit.subtitle}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}
