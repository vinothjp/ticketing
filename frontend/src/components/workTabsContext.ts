import { createContext, useContext, useEffect } from 'react';

export interface OpenTabOptions {
  /** Only reuse a tab already showing exactly this page (header links, search, notifications). */
  exact?: boolean;
}

export const WorkTabsContext = createContext<{ openTab: ((to: string, options?: OpenTabOptions) => void) | null }>({
  openTab: null,
});

/** What a page tells the tab it lives in. */
export interface TabHandle {
  /** Whether this tab is the one on screen — background tabs stay mounted, hidden. */
  active: boolean;
  setTitle: (title: string | null) => void;
  /** Registers unsaved changes, so closing the tab asks first. Returns the undo. */
  markDirty: () => () => void;
  /** Closes this tab (asking first when it has unsaved changes). */
  close: () => void;
}

export const TabContext = createContext<TabHandle>({
  active: true,
  setTitle: () => undefined,
  markDirty: () => () => undefined,
  close: () => undefined,
});

export const useIsTabActive = () => useContext(TabContext).active;
export const useCloseTab = () => useContext(TabContext).close;

/** Names the tab after the record on it (a ticket number, a project name). */
export function useTabTitle(title: string | null | undefined) {
  const { setTitle } = useContext(TabContext);
  useEffect(() => {
    if (title) setTitle(title);
    return () => setTitle(null);
  }, [title, setTitle]);
}

/** While `dirty`, closing this tab asks before throwing the changes away. */
export function useUnsavedTab(dirty: boolean) {
  const { markDirty } = useContext(TabContext);
  useEffect(() => (dirty ? markDirty() : undefined), [dirty, markDirty]);
}
