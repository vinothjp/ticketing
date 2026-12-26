import { Fragment, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CircleHelp, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { audienceOf, helpFor } from '@/lib/help';
import { cn } from '@/lib/utils';

/** Renders `**bold**` spans; everything else is plain text. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? <strong key={i} className="font-semibold text-foreground">{p}</strong> : <Fragment key={i}>{p}</Fragment>,
      )}
    </>
  );
}

/**
 * The Help button (client request): each screen places it first among the
 * buttons on the right of its heading row (on a record screen, at the right of
 * its back-link row) — no extra room is made for it. It opens a panel on the right with that screen's guide, picked
 * from `lib/help` by the screen's address and the reader's role. The panel
 * doesn't cover the page, so the reader can follow the steps while using it.
 * Renders nothing on a screen with no guide.
 */
export default function ScreenHelp({ className }: { className?: string }) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  // The panel opens just under the button (never above the app's header bar).
  const btn = useRef<HTMLButtonElement>(null);
  const [top, setTop] = useState(100);
  const toggle = () => {
    if (!open && btn.current) setTop(Math.max(64, Math.round(btn.current.getBoundingClientRect().bottom) + 8));
    setOpen((o) => !o);
  };
  const guide = helpFor(pathname, audienceOf(user?.roles));

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  if (!guide) return null;

  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={toggle}
        title="Help for this screen"
        aria-expanded={open}
        className={cn(
          className,
          'flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-blue-600 px-3 text-sm font-medium text-white shadow-xs hover:bg-blue-700',
          open && 'bg-blue-700 ring-2 ring-blue-300',
        )}
      >
        <CircleHelp className="size-4" />
        Help
      </button>

      {open && (
        <aside
          role="complementary"
          aria-label={`${guide.title} — Help`}
          style={{ top, maxHeight: `calc(100svh - ${top + 12}px)` }}
          className="fixed right-3 z-40 flex w-[min(26rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-lg border bg-background shadow-xl"
        >
          <div className="flex shrink-0 items-center gap-2 border-b px-4 py-3">
            <CircleHelp className="size-4 shrink-0 text-primary" />
            <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{guide.title} — Help</h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              title="Close"
              aria-label="Close help"
              className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="space-y-4 overflow-y-auto px-4 py-3 text-sm leading-relaxed text-muted-foreground">
            <p><Rich text={guide.intro} /></p>
            <section>
              <h3 className="mb-1.5 font-semibold text-foreground">How to use</h3>
              <ol className="list-decimal space-y-1.5 pl-5">
                {guide.steps.map((s, i) => <li key={i}><Rich text={s} /></li>)}
              </ol>
            </section>
            {guide.notes && guide.notes.length > 0 && (
              <section>
                <h3 className="mb-1.5 font-semibold text-foreground">Good to know</h3>
                <ul className="list-disc space-y-1.5 pl-5">
                  {guide.notes.map((s, i) => <li key={i}><Rich text={s} /></li>)}
                </ul>
              </section>
            )}
          </div>
        </aside>
      )}
    </>
  );
}
