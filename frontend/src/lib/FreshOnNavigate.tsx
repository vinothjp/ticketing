import { Fragment, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { written } from './listState';

/**
 * Re-mounts the list when the address changes from outside while it is open —
 * the menu item clicked again, or a link with its own filters — so it starts
 * from that address rather than keeping the filters already on screen. The
 * list's own rewrites (`useSyncListParams`) don't count.
 */
export default function FreshOnNavigate({ children }: { children: ReactNode }) {
  const { pathname, search, key } = useLocation();
  const now = `${key}|${search}`;
  const [seen, setSeen] = useState(now);
  const [gen, setGen] = useState(0);
  if (now !== seen) {
    // Adjusting state while rendering (React's documented pattern for state
    // that follows a changing input) — no effect, so no frame of stale filters.
    setSeen(now);
    if (search.replace(/^\?/, '') !== (written.get(pathname) ?? '')) setGen((g) => g + 1);
  }
  return <Fragment key={gen}>{children}</Fragment>;
}
