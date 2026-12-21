import { hoursText, type PermissionBalance } from './leaveMeta';

/**
 * The permission hours of one employee's month: the limit, what is approved,
 * what waits, and what is left — the "how many hours are pending" answer the
 * form and the details both give.
 */
export function BalancePanel({ balance, title, bare }: { balance: PermissionBalance; title: string; bare?: boolean }) {
  const unlimited = balance.limitHours == null;
  const used = balance.approvedHours + balance.pendingHours;
  const pct = unlimited ? 0 : Math.min(100, (used / (balance.limitHours || 1)) * 100);
  return (
    // `bare`: no box of its own, for a page that already sits in one.
    <div className={bare ? 'text-sm' : 'rounded-md border bg-muted/30 p-3 text-sm'}>
      <div className="mb-2 font-medium">{title}</div>
      {unlimited ? (
        <p className="text-muted-foreground">No monthly limit is set. Approved {hoursText(balance.approvedHours)} · waiting {hoursText(balance.pendingHours)}.</p>
      ) : (
        <>
          <div className="mb-2 h-2 overflow-hidden rounded-full bg-muted">
            <div className={`h-full ${balance.remainingHours === 0 ? 'bg-red-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Allowed" value={hoursText(balance.limitHours!)} />
            <Stat label="Approved" value={hoursText(balance.approvedHours)} />
            <Stat label="Waiting approval" value={hoursText(balance.pendingHours)} />
            <Stat label="Hours pending (left)" value={hoursText(balance.remainingHours ?? 0)} strong />
          </div>
        </>
      )}
    </div>
  );
}
const Stat = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
  <div>
    <div className="text-xs text-muted-foreground">{label}</div>
    <div className={strong ? 'text-base font-bold' : 'font-medium'}>{value}</div>
  </div>
);

