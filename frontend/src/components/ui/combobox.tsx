import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

// `maxRows` rows (32px each) plus the list's padding and border: a long list
// scrolls rather than running the full height of the screen.
const listMaxH = (rows: number) => rows * 32 + 10;
const LIST_MIN_W = 288;

export interface ComboboxOption {
  value: string;
  label: string;
  /** Secondary text — searched like the label, shown muted beside it. */
  hint?: string | null;
  /** Listed but greyed and not pickable; `disabledReason` is its hover text. */
  disabled?: boolean;
  disabledReason?: string;
}

/**
 * A dropdown you can also type into. It behaves as a plain select — click it and
 * the whole list drops — but a query narrows the list as you go, which is what a
 * register of hundreds of assets needs and what a Radix `Select` cannot do.
 *
 * Not built on Radix: its `Select` has no filter, and its portalled content does
 * not surface to the automation tooling in this environment. The list is
 * portalled to <body> with fixed positioning (the same trick `ConsultantGrid`'s
 * type-ahead uses) so a dialog's `overflow-y-auto` cannot clip it, and it flips
 * up when there is no room below.
 */
export function Combobox({
  value,
  options,
  onChange,
  placeholder = 'Select…',
  emptyText = 'No matches',
  disabled = false,
  size = 'default',
  maxRows = 6,
  placement = 'auto',
  hintInline = false,
  className = '',
  bare = false,
  leading,
  inputClassName = '',
}: {
  value: string;
  options: ComboboxOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  emptyText?: string;
  disabled?: boolean;
  /** `sm` matches a `size="sm"` Select, for grid cells. */
  size?: 'sm' | 'default';
  /** How many rows show before the list scrolls. */
  maxRows?: number;
  /** `below` always drops the list under the field; `auto` flips it up when there is no room below. */
  placement?: 'auto' | 'below';
  /** Put the hint straight after the label (`TCK-000227 - subject`) instead of at the row's far end. */
  hintInline?: boolean;
  className?: string;
  /**
   * Reads as the cell's plain value, not as a field: no border or fill, the
   * chevron only on hover — for a value picked straight in a grid row.
   */
  bare?: boolean;
  /** Shown before the selected value while closed (e.g. the assignee's avatar). */
  leading?: ReactNode;
  /** Extra classes on the box itself (e.g. a status's bold capitals). */
  inputClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null);

  const selected = options.find((o) => o.value === value) ?? null;
  const q = query.trim().toLowerCase();
  // An empty query lists everything: opening the box has to feel like opening a
  // dropdown, not like an empty search.
  const matches = q
    ? options.filter((o) => `${o.label} ${o.hint ?? ''}`.toLowerCase().includes(q))
    : options;

  const reposition = () => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const DROP_H = listMaxH(maxRows);
    const below = window.innerHeight - r.bottom;
    const openUp = placement === 'auto' && below < DROP_H + 8 && r.top > below;
    // A narrow field still gets a list wide enough to read, kept on-screen.
    const width = Math.min(Math.max(r.width, LIST_MIN_W), window.innerWidth - 16);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos(openUp
      ? { left, width, bottom: window.innerHeight - r.top + 4 }
      : { left, width, top: r.bottom + 4 });
  };
  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const h = () => reposition();
    window.addEventListener('scroll', h, true);
    window.addEventListener('resize', h);
    return () => { window.removeEventListener('scroll', h, true); window.removeEventListener('resize', h); };
  }, [open, query, matches.length]);

  // Arrowing past the fold has to bring the row with it.
  useLayoutEffect(() => {
    if (open) activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const show = () => { if (disabled) return; setQuery(''); setActive(0); setOpen(true); };
  const close = () => { setOpen(false); setQuery(''); };
  const pick = (v: string) => { onChange(v); close(); inputRef.current?.blur(); };

  return (
    <div className={`group relative ${className}`}>
      {leading && !open && selected && (
        <span className="pointer-events-none absolute top-1/2 left-1 z-10 -translate-y-1/2">{leading}</span>
      )}
      <input
        ref={inputRef}
        // Closed, it reads as the current selection; open, it is the search box.
        value={open ? query : selected?.label ?? ''}
        placeholder={selected ? selected.label : placeholder}
        // A long label is clipped in the box, so the whole of it is a hover away.
        title={selected?.label}
        disabled={disabled}
        onChange={(e) => { setQuery(e.target.value); setActive(0); setOpen(true); }}
        onFocus={show}
        onMouseDown={() => { if (!open) show(); }}
        // A click on an option is a mousedown on the list, which blurs first —
        // hence the delay, the same one the consultant type-ahead uses.
        onBlur={() => setTimeout(close, 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (!open) { show(); return; }
            setActive((i) => {
              const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
              return Math.min(Math.max(next, 0), Math.max(matches.length - 1, 0));
            });
          } else if (e.key === 'Enter') {
            if (open && matches[active]) { e.preventDefault(); if (!matches[active].disabled) pick(matches[active].value); }
          } else if (e.key === 'Escape') {
            if (open) { e.preventDefault(); close(); }
          }
        }}
        className={bare
          ? `${size === 'sm' ? 'h-8' : 'h-9'} w-full cursor-pointer truncate rounded-md border border-transparent bg-transparent py-1 pr-6 ${leading && !open && selected ? 'pl-8' : 'pl-1'} text-sm shadow-none outline-none transition-colors placeholder:text-muted-foreground hover:bg-muted/60 focus-visible:cursor-text focus-visible:border-input focus-visible:bg-background disabled:cursor-not-allowed disabled:opacity-50 ${inputClassName}`
          : `${size === 'sm' ? 'h-8' : 'h-9'} w-full truncate rounded-md border border-input bg-transparent px-3 py-1 pr-8 text-sm shadow-xs outline-none transition-[color,box-shadow] placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 ${inputClassName}`}
      />
      <ChevronDown
        className={`pointer-events-none absolute top-1/2 ${bare ? 'right-1 opacity-0 group-hover:opacity-100' : 'right-3'} ${open ? 'opacity-100' : ''} size-4 -translate-y-1/2 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`}
      />

      {open && pos && createPortal(
        <div
          // Two things a body-level portal has to undo to work inside a Radix
          // dialog. `pointerEvents: 'auto'` — an open modal sets
          // `pointer-events: none` on <body> and hands them back only to its own
          // layer, so a list portalled beside it is inert (it renders, hovers
          // nothing, clicks nothing). And the pointerdown is stopped here so it
          // never reaches the document listener that reads a click outside the
          // dialog as "dismiss" and closes the whole thing under the cursor.
          style={{
            position: 'fixed', left: pos.left, top: pos.top, bottom: pos.bottom,
            width: pos.width, maxHeight: listMaxH(maxRows), zIndex: 60, pointerEvents: 'auto',
          }}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()}
          // And the dialog's scroll lock cancels any wheel whose target is
          // outside its layer, which would leave this list unable to scroll.
          // Both its listener and the dismiss one sit on `document` in the
          // bubble phase, so stopping the event at the list is enough — React
          // delegates portal events on <body>, one hop below.
          onWheel={(e) => e.stopPropagation()}
          onTouchMove={(e) => e.stopPropagation()}
          className="overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
        >
          {matches.length === 0 ? (
            <div className="px-2 py-1.5 text-sm text-muted-foreground">{emptyText}</div>
          ) : matches.map((o, i) => (
            <button
              key={o.value}
              title={o.disabled && o.disabledReason ? o.disabledReason : o.hint ? `${o.label} · ${o.hint}` : o.label}
              type="button"
              aria-disabled={o.disabled || undefined}
              ref={i === active ? activeRef : undefined}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => { e.preventDefault(); if (!o.disabled) pick(o.value); }}
              className={`flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm ${
                o.disabled ? 'cursor-not-allowed opacity-50' : i === active ? 'bg-accent text-accent-foreground' : ''
              } ${o.value === value ? 'font-medium' : ''}`}
            >
              {hintInline ? (
                // A short code then its description, read as one line; the
                // description is the part that shortens.
                <>
                  <span className="shrink-0">{o.label}</span>
                  {o.hint && <span className="min-w-0 flex-1 truncate text-muted-foreground">- {o.hint}</span>}
                </>
              ) : (
                <>
                  {/* The label keeps the room; a long hint is the part that shortens. */}
                  <span className="min-w-0 flex-1 truncate">{o.label}</span>
                  {o.hint && <span className="max-w-[40%] shrink-0 truncate text-xs text-muted-foreground">{o.hint}</span>}
                </>
              )}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

export default Combobox;
