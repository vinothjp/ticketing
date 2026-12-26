import { useEffect, useRef } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/**
 * List screens keep their search, filters, tab, sort and page in the address
 * (client request), so coming back from a record restores the list as it was:
 * the browser's Back returns to that address, and a screen's own "All …" link
 * goes to `listUrl()`. Opening the screen from the menu (a bare path) or a
 * dashboard tile (its own query) starts from that link instead.
 */

type ParamValue = string | number | boolean | string[] | null | undefined;

const STORE = 'list-return:';
// What each list last wrote into the address, so `FreshOnNavigate` can tell its
// own rewrites from a navigation that arrived from outside.
export const written = new Map<string, string>();

function serialize(values: Record<string, ParamValue>, defaults: Record<string, ParamValue>): string {
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) {
    if (v == null || v === '' || v === false) continue;
    if (Array.isArray(v)) {
      v.filter(Boolean).forEach((x) => next.append(k, x));
      continue;
    }
    if (k in defaults && String(defaults[k]) === String(v)) continue;
    next.append(k, String(v));
  }
  return next.toString();
}

/**
 * Mirror a list's state into the address (replacing the history entry, so
 * filtering never piles up Back steps). Values equal to their default, empty
 * strings and empty arrays are left out, so an untouched list stays a bare path.
 */
export function useSyncListParams(
  values: Record<string, ParamValue>,
  defaults: Record<string, ParamValue> = {},
  enabled = true,
) {
  const [params, setParams] = useSearchParams();
  const { pathname } = useLocation();
  const qs = serialize(values, defaults);
  const current = params.toString();
  useEffect(() => {
    if (!enabled) return;
    written.set(pathname, qs);
    try { sessionStorage.setItem(STORE + pathname, qs); } catch { /* storage full or blocked */ }
    if (qs !== current) setParams(new URLSearchParams(qs), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a change of the list's own state writes
  }, [qs, pathname, enabled]);
}

/**
 * Runs `reset` when `key` changes after the screen opened — e.g. back to page 1
 * when a filter changes — but not on the first render, so a page restored from
 * the address is kept.
 */
export function useOnChange(key: string, reset: () => void) {
  const last = useRef(key);
  useEffect(() => {
    if (last.current === key) return;
    last.current = key;
    reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on `key` alone
  }, [key]);
}

/** The list's address as it was last left in this tab — for a record's "All …" link. */
export function listUrl(path: string): string {
  let qs = '';
  try { qs = sessionStorage.getItem(STORE + path) ?? ''; } catch { /* blocked */ }
  return qs ? `${path}?${qs}` : path;
}

/** Forget every remembered list (on logout, so the next user starts clean). */
export function clearListState() {
  written.clear();
  try {
    Object.keys(sessionStorage).filter((k) => k.startsWith(STORE)).forEach((k) => sessionStorage.removeItem(k));
  } catch { /* blocked */ }
}
