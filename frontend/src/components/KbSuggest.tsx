import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, FileText, Search, ArrowRight, X } from 'lucide-react';
import api from '@/lib/api';
import type { KbArticle } from '@/pages/KnowledgeBasePage';
import { cn } from '@/lib/utils';
import { WorkTabsContext } from './workTabsContext';

/** What the box knows about the ticket it sits on (none on the ticket list). */
export interface KbTicketContext {
  subject?: string | null;
  description?: string | null;
  productName?: string | null;
  moduleName?: string | null;
}

// Words too common to say anything about which article fits.
const STOP = new Set(('the and for are but not you all any can had her was one our out has have this that with from they will '
  + 'been were when what your into than then them there their which while would could should about after before only also '
  + 'does done each just more most some such very itself please since today still able need needs want using used user users '
  + 'ticket tickets issue issues problem error errors working work works not').split(' '));

const tokens = (text: string) =>
  Array.from(new Set((text.toLowerCase().match(/[a-z0-9][a-z0-9/-]{2,}/g) ?? []).filter((w) => !STOP.has(w))));

/** How well an article matches a set of words: title and keywords count most, the body least. */
function score(a: KbArticle, words: string[]) {
  if (!words.length) return 0;
  const title = a.title.toLowerCase();
  const keys = a.keywords.join(' ').toLowerCase();
  const tags = [a.category, a.subCategory, a.module, a.subject].filter(Boolean).join(' ').toLowerCase();
  const body = [a.body, a.problemDescription, a.resolution, a.cause].filter(Boolean).join(' ').toLowerCase();
  let s = 0;
  for (const w of words) {
    if (title.includes(w)) s += 4;
    if (keys.includes(w)) s += 4;
    if (tags.includes(w)) s += 2;
    if (body.includes(w)) s += 1;
  }
  return s;
}

const isGuide = (a: KbArticle) => (a.category ?? '').trim().toLowerCase() === 'help guide';

/**
 * The Knowledge Base search on the ticket screens (client request) — staff only;
 * callers render it for internal staff alone. Clicking it opens a panel with the
 * Tickets service provider guide and the published articles that fit the ticket
 * (on the list, the latest ones); typing searches every published article.
 * Scoring is client-side over the one list query: the knowledge base is small.
 */
export default function KbSuggest({ ticket, className }: { ticket?: KbTicketContext; className?: string }) {
  const navigate = useNavigate();
  const { openTab } = useContext(WorkTabsContext);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const { data = [], isLoading } = useQuery<KbArticle[]>({
    queryKey: ['kb-articles', 'suggest'],
    queryFn: () => api.get('/api/kb-articles').then((r) => r.data),
    enabled: open,
    staleTime: 60_000,
  });
  const published = useMemo(() => data.filter((a) => a.status === 'PUBLISHED'), [data]);

  // The guide for staff: an internal Help Guide about tickets.
  const guide = useMemo(
    () => published.find((a) => isGuide(a) && a.audience === 'INTERNAL' && /ticket/i.test(a.title)),
    [published],
  );

  const ticketWords = useMemo(
    () => (ticket ? tokens([ticket.subject, ticket.description, ticket.moduleName].filter(Boolean).join(' ')).slice(0, 30) : []),
    [ticket],
  );

  const query = q.trim();
  const results = useMemo(() => {
    if (query) {
      const words = tokens(query);
      const phrase = query.toLowerCase();
      return published
        .map((a) => ({ a, s: score(a, words.length ? words : [phrase]) + (a.title.toLowerCase().includes(phrase) ? 6 : 0) }))
        .filter((x) => x.s > 0)
        .sort((x, y) => y.s - x.s)
        .slice(0, 8)
        .map((x) => x.a);
    }
    const others = published.filter((a) => !isGuide(a));
    if (ticket) {
      return others
        .map((a) => ({ a, s: score(a, ticketWords) }))
        .filter((x) => x.s >= 2)
        .sort((x, y) => y.s - x.s)
        .slice(0, 5)
        .map((x) => x.a);
    }
    return [...others].sort((x, y) => y.updatedAt.localeCompare(x.updatedAt)).slice(0, 5);
  }, [query, published, ticket, ticketWords]);

  const place = () => {
    const r = box.current?.getBoundingClientRect();
    if (r) setPos({ top: r.bottom + 6, left: r.left, width: Math.max(r.width, 360) });
  };

  useEffect(() => {
    if (!open) return;
    place();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !panel.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  // An article opens in an app tab of its own, so the ticket stays where it was (client request).
  const go = (path: string) => {
    setOpen(false);
    if (openTab) openTab(path, { exact: true });
    else navigate(path);
  };

  const Item = ({ a, guideItem }: { a: KbArticle; guideItem?: boolean }) => (
    <button
      type="button"
      onClick={() => go(`/knowledge-base/${a.id}`)}
      className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-muted"
    >
      {guideItem
        ? <BookOpen className="mt-0.5 size-4 shrink-0 text-primary" />
        : <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-foreground" title={a.title}>{a.title}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {[a.documentNumber, a.category, a.module].filter(Boolean).join(' · ') || 'Article'}
        </span>
      </span>
    </button>
  );

  const heading = (t: string) => <div className="px-2.5 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">{t}</div>;

  return (
    <div ref={box} className={cn('relative w-full max-w-md', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <input
        value={q}
        onChange={(e) => { setQ(e.target.value); if (!open) setOpen(true); }}
        onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)}
        placeholder="Search knowledge base…"
        className="h-9 w-full rounded-md border border-input bg-background pl-9 pr-8 text-sm shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
        aria-label="Search knowledge base"
      />
      {q && (
        <button type="button" onClick={() => setQ('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label="Clear">
          <X className="size-4" />
        </button>
      )}
      {open && pos && createPortal(
        <div
          ref={panel}
          data-floating-panel
          style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, pointerEvents: 'auto' }}
          className="z-50 max-h-[70vh] overflow-y-auto rounded-lg border bg-popover p-1.5 text-popover-foreground shadow-lg"
        >
          {isLoading ? (
            <div className="px-2.5 py-3 text-sm text-muted-foreground">Loading…</div>
          ) : (
            <>
              {!query && guide && (<>{heading('Consultant guide')}<Item a={guide} guideItem /></>)}
              {heading(query ? 'Results' : ticket ? 'Suggested for this ticket' : 'Latest articles')}
              {results.length
                ? results.map((a) => <Item key={a.id} a={a} guideItem={isGuide(a)} />)
                : <div className="px-2.5 py-2 text-sm text-muted-foreground">
                    {query ? 'No articles match.' : ticket ? 'No articles match this ticket yet — try a search.' : 'No articles yet.'}
                  </div>}
              <button
                type="button"
                onClick={() => go(query ? `/knowledge-base?q=${encodeURIComponent(query)}` : '/knowledge-base')}
                className="mt-1 flex w-full items-center justify-between rounded-md border-t px-2.5 py-2 text-sm font-medium text-primary hover:bg-muted"
              >
                Open Knowledge Base <ArrowRight className="size-4" />
              </button>
            </>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
