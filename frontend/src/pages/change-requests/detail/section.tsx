import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useState } from 'react';
import { ChevronDown, Info } from 'lucide-react';
import api from '../../../lib/api';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';

/**
 * An ⓘ that explains something on hover. A span, not a button: a locked stage
 * wraps its fields in `<fieldset disabled>`, which would disable a button and
 * with it the tooltip — the hint must still read on a stage you can only view.
 */
export function InfoTip({ hint, label = 'What this means' }: { hint: string; label?: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <span role="img" tabIndex={0} aria-label={label} className="inline-flex shrink-0 cursor-help text-muted-foreground hover:text-foreground">
            <Info className="size-3.5" />
          </span>
        </TooltipTrigger>
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

// What each person named on a change does — the ⓘ beside the field's label.
export const ROLE_HINTS: Record<string, string> = {
  requestedBy: 'The person who asked for the change and speaks for the business need.',
  changeCoordinator: 'Keeps the change moving — schedules the work, chases each stage and keeps everyone informed.',
  changeOwner: 'Accountable for the change from start to finish and for the outcome it delivers.',
  implementor: 'Carries out the change — builds, configures and deploys it.',
  lineManager: "The implementor's manager, who frees up their time and signs off on the plan.",
  reviewer: 'Checks the plan and the finished work before the change moves on.',
  developer: 'Builds the change — writes the code or configuration and records the transport.',
  testingPerson: 'Tests the change against its test cases and records the result and any defects.',
  uatPerformedBy: 'The business user who runs user acceptance testing and confirms the change works for them.',
  blueprintPreparedBy: 'Wrote the blueprint — the design of how the change will be built.',
  blueprintReviewedBy: 'Checked the blueprint for gaps and risks before approval.',
  blueprintApprovedBy: 'Signed the blueprint off so the build can follow it.',
};

// Module-scope helpers keep a stable identity so inputs don't remount (focus loss).
export function Field({ label, hint, children, className = '' }: { label: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`space-y-1.5 ${className}`}>
      <div className="flex items-center gap-1.5">
        <label className="text-sm font-medium">{label}</label>
        {hint && <InfoTip hint={hint} label={`What the ${label} does`} />}
      </div>
      {children}
    </div>
  );
}

// `action` (the section's Save) sits at the right of the heading, so it is
// reachable without scrolling past every field.
export function Section({ title, children, cols = 2, action }: { title: string; children: React.ReactNode; cols?: 1 | 2; action?: React.ReactNode }) {
  return (
    <section className="rounded-lg border p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {action}
      </div>
      <div className={cols === 1 ? 'space-y-3' : 'grid grid-cols-1 gap-3 sm:grid-cols-2'}>{children}</div>
    </section>
  );
}

// Shared PATCH mutation for a CR detail section (invalidates the CR tree + toasts).
export function useCrSaver(crId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Record<string, unknown>) => api.patch(`/api/change-requests/${crId}`, patch),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['change-requests'] }); toast.success('Change request saved'); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error saving change request'),
  });
}

/**
 * A saved value, read-only: the label above, the value in a quiet box the
 * height of an input — so a record reads like the form it was written on
 * rather than as "label: value" prose (client request).
 */
export function ReadField({ label, children, className = '' }: { label: string; children?: React.ReactNode; className?: string }) {
  const empty = children == null || children === '' || children === false;
  return (
    <div className={`min-w-0 space-y-1.5 ${className}`}>
      <div className="text-sm font-medium text-foreground">{label}</div>
      <div className="min-h-9 whitespace-pre-wrap break-words rounded-md border bg-muted/30 px-3 py-2 text-sm text-foreground">
        {empty ? <span className="text-muted-foreground">—</span> : children}
      </div>
    </div>
  );
}

const DETAILS_OPEN_KEY = 'cr-details-open';

/**
 * Whether the CR's Details panel is open — toggled from the page header
 * (client request: the Details card moved up there), remembered per browser.
 */
export function useDetailsOpen() {
  const [open, setOpen] = useState(() => {
    try { return localStorage.getItem(DETAILS_OPEN_KEY) === '1'; } catch { return false; }
  });
  const toggle = () => setOpen((o) => {
    try { localStorage.setItem(DETAILS_OPEN_KEY, o ? '0' : '1'); } catch { /* storage disabled */ }
    return !o;
  });
  return [open, toggle] as const;
}

/** The header's Details button — a chevron that opens the panel under the header. */
export function DetailsToggle({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button" onClick={onToggle} aria-expanded={open}
      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-background px-3 text-sm font-medium shadow-sm hover:bg-accent hover:text-accent-foreground"
    >
      Details
      <ChevronDown className={`size-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />
    </button>
  );
}

/** The Details panel itself — opened from the header; `action` is its Save. */
export function DetailsPanel({ action, children }: { action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border">
      <div className="flex items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2">
        <span className="text-sm font-semibold text-foreground">Details</span>
        {action}
      </div>
      <div className="p-4">{children}</div>
    </div>
  );
}
