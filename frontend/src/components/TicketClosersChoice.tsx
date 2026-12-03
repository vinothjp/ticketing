import { Checkbox } from '@/components/ui/checkbox';

/** Mirrors backend `tickets/ticket-closers.ts` `TICKET_CLOSERS`. */
export const TICKET_CLOSER_OPTIONS = [
  { value: 'FUNCTIONAL_LEAD', label: 'Functional lead', hint: 'The primary functional consultant of the ticket' },
  { value: 'TECH_LEAD', label: 'Tech lead', hint: 'The primary technical assistance consultant of the ticket' },
  { value: 'ADMIN', label: 'Admin', hint: 'Any tenant Admin' },
] as const;

/**
 * Who may finish this client's tickets — move one to Resolved, Rejected,
 * Duplicate or Closed (client request). Client-level, so it writes on each
 * click, like the auto-assignment switch. Nothing ticked = not configured:
 * anyone who may work the ticket can, as before. Ticket status only — task
 * statuses keep their own rules.
 */
export default function TicketClosersChoice({
  value,
  onChange,
  disabled,
}: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const toggle = (v: string, on: boolean) =>
    onChange(on ? [...value.filter((x) => x !== v), v] : value.filter((x) => x !== v));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {TICKET_CLOSER_OPTIONS.map((o) => (
          <label key={o.value} className="flex items-center gap-2 text-sm" title={o.hint}>
            <Checkbox
              checked={value.includes(o.value)}
              disabled={disabled}
              onCheckedChange={(c) => toggle(o.value, c === true)}
            />
            {o.label}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {value.length
          ? 'Only the ticked people can move this client’s tickets to Resolved, Rejected, Duplicate or Closed.'
          : 'Not set — anyone working the ticket can resolve, reject or close it.'}
      </p>
    </div>
  );
}
