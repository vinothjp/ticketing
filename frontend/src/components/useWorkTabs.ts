import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, type Location } from 'react-router-dom';
import type { OpenTabOptions } from './workTabsContext';

/**
 * Browser-style workspace tabs, as in the SAPExt project. Each menu item opens
 * its own tab and every opened tab stays mounted (hidden), so coming back finds
 * the page as it was left. Navigation inside a page stays in its tab.
 *
 * Which tab is showing travels **with the navigation** (`location.state.__tab`),
 * so the address and the active tab always change together — changing them
 * separately would render one tab's page inside another for a moment and throw
 * its form away.
 */

export interface WorkTab {
  id: string;
  loc: Location;
}

interface State {
  tabs: WorkTab[];
  activeId: string;
  /** The last `location.key` folded into `tabs`. */
  seen: string;
}

const HOME_ID = 'home';
let seq = 0;
const newId = () => `tab-${Date.now().toString(36)}-${seq++}`;

const clean = (path: string) => path.replace(/\/+$/, '') || '/';

const stub = (pathname: string, key: string, search = '', hash = ''): Location =>
  ({ pathname, search, hash, state: null, key }) as Location;

const tabOf = (loc: Location): string | undefined => (loc.state as { __tab?: string } | null)?.__tab;

/** Folds a new location into the tabs. Pure, so it is safe to run during render. */
function reduce(state: State, location: Location, home: string): State {
  const isHome = clean(location.pathname) === home;
  const wanted = tabOf(location);
  const put = (id: string): State => ({
    tabs: state.tabs.some((t) => t.id === id)
      ? state.tabs.map((t) => (t.id === id ? { id, loc: location } : t))
      : [...state.tabs, { id, loc: location }],
    activeId: id,
    seen: location.key,
  });
  // The home tab is pinned: it only ever shows the home page.
  if (isHome) return put(HOME_ID);
  if (wanted && wanted !== HOME_ID) return put(wanted);
  const samePage = () => state.tabs.find((t) => clean(t.loc.pathname) === clean(location.pathname));
  if (state.activeId === HOME_ID || !state.tabs.some((t) => t.id === state.activeId)) {
    return put(samePage()?.id ?? newId());
  }
  return put(state.activeId);
}

function restore(location: Location, home: string, key: string | null): State {
  let tabs: WorkTab[] = [{ id: HOME_ID, loc: stub(home, 'home') }];
  try {
    const saved = key ? (JSON.parse(sessionStorage.getItem(key) ?? 'null') as { id: string; pathname: string; search: string; hash: string }[] | null) : null;
    for (const t of saved ?? []) {
      if (t.id !== HOME_ID) tabs.push({ id: t.id, loc: stub(t.pathname, `restored-${t.id}`, t.search, t.hash) });
    }
  } catch {
    tabs = [tabs[0]];
  }
  // The address decides which tab is showing after a reload.
  const match =
    tabs.find((t) => t.loc.pathname === location.pathname && t.loc.search === location.search) ??
    tabs.find((t) => t.loc.pathname === location.pathname);
  return reduce({ tabs, activeId: match?.id ?? HOME_ID, seen: '' }, match ? { ...location, state: { __tab: match.id } } : location, home);
}

export function useWorkTabs(home: string, storageKey: string | null) {
  const location = useLocation();
  const navigate = useNavigate();
  const [state, setState] = useState<State>(() => restore(location, home, storageKey));
  if (state.seen !== location.key) setState(reduce(state, location, home));

  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);

  // Open tabs (addresses only, never page contents) survive a refresh.
  useEffect(() => {
    if (!storageKey) return;
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify(state.tabs.map((t) => ({ id: t.id, pathname: t.loc.pathname, search: t.loc.search, hash: t.loc.hash }))),
      );
    } catch { /* storage unavailable — tabs just won't survive a refresh */ }
  }, [state.tabs, storageKey]);

  const show = useCallback(
    (tab: WorkTab, replace = false) =>
      navigate(
        { pathname: tab.loc.pathname, search: tab.loc.search, hash: tab.loc.hash },
        { state: { ...(tab.loc.state as object | null), __tab: tab.id }, replace },
      ),
    [navigate],
  );

  const openTab = useCallback(
    (to: string, options?: OpenTabOptions) => {
      const [beforeHash, hash = ''] = to.split('#');
      const [path, query = ''] = beforeHash.split('?');
      const pathname = clean(path);
      const { tabs } = stateRef.current;
      const existing =
        pathname === home
          ? tabs.find((t) => t.id === HOME_ID)
          : tabs.find((t) => clean(t.loc.pathname) === pathname) ??
            // A menu item goes back to the tab already working in that module.
            (options?.exact ? undefined : tabs.find((t) => t.id !== HOME_ID && t.loc.pathname.startsWith(`${pathname}/`)));
      const search = query ? `?${query}` : '';
      if (existing) {
        // A link carrying a query (a filter, a record's sub-tab) is honoured.
        show(search || hash ? { id: existing.id, loc: stub(pathname, '', search, hash && `#${hash}`) } : existing);
        return;
      }
      const id = pathname === home ? HOME_ID : newId();
      const tab = { id, loc: stub(pathname, `pending-${id}`, search, hash && `#${hash}`) };
      if (id !== HOME_ID) {
        // The tab joins the strip at once. The page itself arrives with the
        // navigation, which React may take a while over: a second click in that
        // gap must find this tab, not lose it or open it twice.
        stateRef.current = { ...stateRef.current, tabs: [...stateRef.current.tabs, tab] };
        setState((s) => ({ ...s, tabs: [...s.tabs, tab] }));
      }
      show(tab);
    },
    [home, show],
  );

  const activate = useCallback(
    (id: string) => {
      const { tabs, activeId } = stateRef.current;
      const tab = tabs.find((t) => t.id === id);
      if (tab && id !== activeId) show(tab);
    },
    [show],
  );

  const close = useCallback(
    (id: string) => {
      if (id === HOME_ID) return;
      const { tabs, activeId } = stateRef.current;
      const index = tabs.findIndex((t) => t.id === id);
      if (index < 0) return;
      const next = tabs.filter((t) => t.id !== id);
      setState((s) => ({ ...s, tabs: s.tabs.filter((t) => t.id !== id) }));
      // Replace, so the browser's Back button doesn't bring the closed tab back.
      if (id === activeId) show(next[Math.min(index, next.length - 1)], true);
    },
    [show],
  );

  return { tabs: state.tabs, activeId: state.activeId, homeId: HOME_ID, openTab, activate, close };
}
