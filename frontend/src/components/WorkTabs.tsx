import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { NavigationType, UNSAFE_LocationContext, UNSAFE_RouteContext, type Location } from 'react-router-dom';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { TabContext, type TabHandle } from './workTabsContext';
import type { WorkTab, useWorkTabs } from './useWorkTabs';

type NavEntry = { to: string; label: string };

/** "Tickets", "Tickets · New", "Tickets · Detail" — from the menu entry the path sits under. */
function titleFor(pathname: string, items: NavEntry[]): string {
  const path = pathname.replace(/\/+$/, '') || '/';
  let best: NavEntry | null = null;
  for (const item of items) {
    if ((path === item.to || path.startsWith(`${item.to}/`)) && (!best || item.to.length > best.to.length)) best = item;
  }
  const segments = path.split('/').filter(Boolean);
  const humanize = (s: string) => s.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const base = best ? best.label : humanize(segments[0] === 'admin' ? segments[1] ?? 'Admin' : segments[0] ?? 'Home');
  const rest = best ? path.slice(best.to.length).split('/').filter(Boolean) : segments.slice(segments[0] === 'admin' ? 2 : 1);
  if (!rest.length) return base;
  if (rest[rest.length - 1] === 'new') return `${base} · New`;
  if (rest[rest.length - 1] === 'edit') return `${base} · Edit`;
  return `${base} · Detail`;
}

/**
 * The tab strip and the panels under it. `children` (the app's routes) is
 * rendered once per open tab, each pinned to its own location, so `useParams`
 * and `useSearchParams` inside a background tab keep seeing that tab's address.
 */
export default function WorkTabs({
  state, items, className, children,
}: {
  state: ReturnType<typeof useWorkTabs>;
  items: NavEntry[];
  /** Where the strip sticks, under the header (and the top navigation bar). */
  className?: string;
  children: ReactNode;
}) {
  const { tabs, activeId, homeId, activate, close } = state;
  // Page-supplied titles, and which tabs hold unsaved changes.
  const [titles, setTitles] = useState<Record<string, string>>({});
  const dirty = useRef(new Map<string, number>());

  const requestClose = (id: string) => {
    if (dirty.current.get(id) && !window.confirm('This tab has unsaved changes. Close it and discard them?')) return;
    close(id);
  };

  const activeEl = useRef<HTMLDivElement>(null);
  useEffect(() => { activeEl.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [activeId, tabs.length]);

  // The window scrolls, not the panel, so each tab's position is kept by hand.
  const scroll = useRef(new Map<string, number>());
  const current = useRef(activeId);
  useEffect(() => {
    const remember = () => scroll.current.set(current.current, window.scrollY);
    window.addEventListener('scroll', remember, { passive: true });
    return () => window.removeEventListener('scroll', remember);
  }, []);
  useLayoutEffect(() => {
    current.current = activeId;
    window.scrollTo(0, scroll.current.get(activeId) ?? 0);
  }, [activeId]);

  return (
    <>
      <div
        className={cn('sticky z-10 flex shrink-0 items-end gap-0.5 overflow-x-auto overflow-y-hidden border-b bg-muted px-2 pt-1.5', className)}
        role="tablist"
      >
        {tabs.map((t) => {
          const active = t.id === activeId;
          const title = titles[t.id] ?? titleFor(t.loc.pathname, items);
          return (
            <div
              key={t.id}
              ref={active ? activeEl : undefined}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              title={title}
              onClick={() => activate(t.id)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(t.id); } }}
              onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); requestClose(t.id); } }}
              className={cn(
                'flex h-8 max-w-[220px] min-w-[110px] shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-t-lg border border-b-0 pr-1.5 pl-3 text-[13px] transition-colors',
                active ? '-mb-px bg-background font-semibold text-foreground' : 'border-transparent text-muted-foreground hover:bg-accent',
              )}
            >
              <span className="flex-1 truncate">{title}</span>
              {t.id !== homeId && (
                <button
                  type="button"
                  aria-label={`Close ${title}`}
                  onClick={(e) => { e.stopPropagation(); requestClose(t.id); }}
                  className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="app-worktabs-body min-w-0 flex-1 bg-muted/30 p-8">
        {tabs.map((t) => (
          <Panel key={t.id} tab={t} active={t.id === activeId} setTitles={setTitles} dirty={dirty} onClose={() => requestClose(t.id)}>
            {children}
          </Panel>
        ))}
      </div>
    </>
  );
}

/**
 * A hidden tab does not re-render: without this every navigation re-rendered
 * every open page, which with a few lists open froze the screen for seconds.
 * It still updates from its own state and queries.
 */
const Frozen = memo(
  function Frozen({ children }: { active: boolean; children: ReactNode }) {
    return children;
  },
  (_, next) => !next.active,
);

function Panel({
  tab, active, setTitles, dirty, onClose, children,
}: {
  onClose: () => void;
  tab: WorkTab;
  active: boolean;
  setTitles: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  dirty: React.RefObject<Map<string, number>>;
  children: ReactNode;
}) {
  // A tab restored after a refresh loads nothing until it is first shown.
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);

  const id = tab.id;
  const setTitle = useCallback(
    (title: string | null) =>
      setTitles((all) => {
        if ((all[id] ?? null) === title) return all;
        const next = { ...all };
        if (title) next[id] = title;
        else delete next[id];
        return next;
      }),
    [id, setTitles],
  );
  const markDirty = useCallback(() => {
    const map = dirty.current;
    map.set(id, (map.get(id) ?? 0) + 1);
    return () => { map.set(id, Math.max(0, (map.get(id) ?? 1) - 1)); };
  }, [id, dirty]);

  // The latest close (it reads the tab list); a page calls it from its own button.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const close = useCallback(() => closeRef.current(), []);
  const handle = useMemo<TabHandle>(() => ({ active, setTitle, markDirty, close }), [active, setTitle, markDirty, close]);
  const location = useMemo(
    () => ({ location: tab.loc as Location, navigationType: NavigationType.Pop }),
    [tab.loc],
  );
  // The surrounding route match changes on every navigation too; a hidden tab
  // keeps the one it had, or the router's hooks would re-render its page.
  const route = useContext(UNSAFE_RouteContext);
  const [heldRoute, setHeldRoute] = useState(route);
  if (active && heldRoute !== route) setHeldRoute(route);

  return (
    <div className={active ? undefined : 'hidden'} aria-hidden={!active}>
      {(opened || active) && (
        <TabContext.Provider value={handle}>
          <UNSAFE_RouteContext.Provider value={active ? route : heldRoute}>
            <UNSAFE_LocationContext.Provider value={location}>
              <Frozen active={active}>{children}</Frozen>
            </UNSAFE_LocationContext.Provider>
          </UNSAFE_RouteContext.Provider>
        </TabContext.Provider>
      )}
    </div>
  );
}
