import type { ReactNode } from 'react';
import { BANDS, CR_COLOR, TICKET_COLOR, bandOf, h1, type UtilGroup, type UtilKind, type UtilReport } from './utilizationMeta';

const Card = ({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) => (
  <div className="rounded-lg border bg-card p-4">
    <div className="mb-3">
      <div className="text-sm font-semibold">{title}</div>
      {sub && <div className="text-xs text-muted-foreground">{sub}</div>}
    </div>
    {children}
  </div>
);
const Empty = () => <p className="py-8 text-center text-sm text-muted-foreground">No hours booked in this period.</p>;

/** Who booked the most: stacked ticket / change-request hours against a tick for what they could have booked. */
function PeopleChart({ people }: { people: UtilReport['chartPeople'] }) {
  const max = Math.max(1, ...people.map((p) => Math.max(p.ticketHours + p.crHours, p.available)));
  return (
    <Card title="Hours by person" sub="Top 12 by hours booked · the black tick is what each could have booked">
      {people.length === 0 || people.every((p) => p.ticketHours + p.crHours === 0) ? <Empty /> : (
        <div className="space-y-1.5">
          {people.map((p) => (
            <div key={p.name} className="flex items-center gap-2 text-xs">
              <span className="w-28 shrink-0 truncate text-right" title={p.name}>{p.name}</span>
              <div className="relative h-4 flex-1 rounded bg-muted/50">
                <div className="absolute inset-y-0 left-0 flex overflow-hidden rounded" style={{ width: `${((p.ticketHours + p.crHours) / max) * 100}%` }}>
                  <div title={`Tickets ${h1(p.ticketHours)} h`} style={{ width: `${(p.ticketHours / Math.max(0.0001, p.ticketHours + p.crHours)) * 100}%`, background: TICKET_COLOR }} />
                  <div title={`Change requests ${h1(p.crHours)} h`} className="flex-1" style={{ background: CR_COLOR }} />
                </div>
                <div className="absolute inset-y-[-2px] w-0.5 bg-foreground/70" style={{ left: `${(p.available / max) * 100}%` }} title={`Available ${h1(p.available)} h`} />
              </div>
              <span className={`w-14 shrink-0 text-right font-medium ${p.available > 0 ? bandOf(p.utilization).text : 'text-muted-foreground'}`}>{p.available > 0 ? `${h1(p.utilization)}%` : 'Day off'}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Ticket against change-request share of all hours. */
function Donut({ ticket, cr }: { ticket: number; cr: number }) {
  const total = ticket + cr;
  const r = 52, c = 2 * Math.PI * r;
  const t = total ? (ticket / total) * c : 0;
  return (
    <Card title="Where the time went" sub="Tickets against change requests">
      {total === 0 ? <Empty /> : (
        <div className="flex items-center justify-center gap-6">
          <svg viewBox="0 0 140 140" className="size-36 -rotate-90">
            <circle cx="70" cy="70" r={r} fill="none" stroke={CR_COLOR} strokeWidth="22" />
            <circle cx="70" cy="70" r={r} fill="none" stroke={TICKET_COLOR} strokeWidth="22" strokeDasharray={`${t} ${c - t}`} />
          </svg>
          <div className="space-y-2 text-sm">
            <Legend color={TICKET_COLOR} label="Tickets" value={`${h1(ticket)} h · ${Math.round((ticket / total) * 100)}%`} />
            <Legend color={CR_COLOR} label="Change requests" value={`${h1(cr)} h · ${Math.round((cr / total) * 100)}%`} />
            <div className="border-t pt-2 text-xs text-muted-foreground">Total {h1(total)} h</div>
          </div>
        </div>
      )}
    </Card>
  );
}
const Legend = ({ color, label, value }: { color: string; label: string; value: string }) => (
  <div className="flex items-center gap-2"><span className="size-3 rounded-sm" style={{ background: color }} /><span className="font-medium">{label}</span><span className="text-muted-foreground">{value}</span></div>
);

/** Hours over the period, a column a day (or a month for a long period). */
function Trend({ trend, unit, sub }: { trend: UtilReport['trend']; unit: 'day' | 'month'; sub: string }) {
  const W = 600, H = 170, padL = 30, padB = 22, padT = 8;
  const max = Math.max(1, ...trend.map((d) => d.ticket + d.cr));
  const bw = trend.length ? Math.min(28, (W - padL) / trend.length - 3) : 0;
  const step = trend.length ? (W - padL) / trend.length : 0;
  const y = (v: number) => padT + (H - padT - padB) * (1 - v / max);
  const every = Math.max(1, Math.ceil(trend.length / 12));
  return (
    <Card title={unit === 'day' ? 'Hours by day' : 'Hours by month'} sub={sub}>
      {trend.length === 0 ? <Empty /> : (
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full">
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line x1={padL} x2={W} y1={y(max * f)} y2={y(max * f)} stroke="currentColor" className="text-border" strokeDasharray="3 3" />
              <text x={padL - 4} y={y(max * f) + 3} textAnchor="end" className="fill-muted-foreground text-[9px]">{h1(max * f)}</text>
            </g>
          ))}
          {trend.map((d, i) => {
            const x = padL + i * step + (step - bw) / 2;
            return (
              <g key={d.label}>
                <title>{`${d.label}: tickets ${h1(d.ticket)} h, change requests ${h1(d.cr)} h`}</title>
                <rect x={x} y={y(d.ticket)} width={bw} height={Math.max(0, y(0) - y(d.ticket))} fill={TICKET_COLOR} rx="1" />
                <rect x={x} y={y(d.ticket + d.cr)} width={bw} height={Math.max(0, y(d.ticket) - y(d.ticket + d.cr))} fill={CR_COLOR} rx="1" />
                {i % every === 0 && <text x={x + bw / 2} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[9px]">{unit === 'day' ? d.label.slice(8) : d.label.slice(2)}</text>}
              </g>
            );
          })}
        </svg>
      )}
    </Card>
  );
}

/** Utilization % of each department / manager group, coloured by band, with the 100% line. */
function GroupChart({ groups, by }: { groups: UtilGroup[]; by: string }) {
  const max = Math.max(110, ...groups.map((g) => g.utilization));
  return (
    <Card title={`Utilization by ${by}`} sub="Booked ÷ available hours · the line is 100%">
      <div className="space-y-1.5">
        {groups.map((g) => (
          <div key={g.label} className="flex items-center gap-2 text-xs">
            <span className="w-28 shrink-0 truncate text-right" title={g.label}>{g.label}</span>
            <div className="relative h-4 flex-1 rounded bg-muted/50">
              <div className={`h-full rounded ${bandOf(g.utilization).bar}`} style={{ width: `${(g.utilization / max) * 100}%` }} title={`${h1(g.booked)} of ${h1(g.available)} h`} />
              <div className="absolute inset-y-[-2px] w-0.5 bg-foreground/60" style={{ left: `${(100 / max) * 100}%` }} />
            </div>
            <span className={`w-14 shrink-0 text-right font-medium ${g.available > 0 ? bandOf(g.utilization).text : 'text-muted-foreground'}`}>{g.available > 0 ? `${h1(g.utilization)}%` : '—'}</span>
          </div>
        ))}
      </div>
    </Card>
  );
}

/** The report's chart set: team makeup, time split, trend and — when grouped — the group comparison. */
export default function UtilizationCharts({ report, kind }: { report: UtilReport; kind: UtilKind }) {
  // One kind picked (client request): its hours only, so the tickets-vs-CR donut has nothing to compare.
  const trendSub = kind === 'ticket' ? 'Ticket hours' : kind === 'cr' ? 'Change request hours' : 'Tickets and change requests, stacked';
  const trend = <Trend trend={report.trend} unit={report.trendUnit} sub={trendSub} />;
  const groups = report.groups.length > 0 && <GroupChart groups={report.groups} by={report.groupBy} />;
  return (
    <div className="space-y-4">
      {kind === 'all' ? (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <PeopleChart people={report.chartPeople} />
            <div className="grid gap-4">
              <Donut ticket={report.summary.ticketHours} cr={report.summary.crHours} />
            </div>
          </div>
          <div className={`grid gap-4 ${report.groups.length ? 'lg:grid-cols-2' : ''}`}>{trend}{groups}</div>
        </>
      ) : (
        <>
          <div className="grid gap-4 lg:grid-cols-2"><PeopleChart people={report.chartPeople} />{trend}</div>
          {groups}
        </>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="font-medium">Utilization:</span>
        {BANDS.map((b, i) => (
          <span key={b.label} className="flex items-center gap-1"><span className={`size-2.5 rounded-sm ${b.bar}`} />{b.label} ({i === 0 ? '<50' : i === BANDS.length - 1 ? '≥110' : `${BANDS[i - 1].max}–${b.max}`}%)</span>
        ))}
      </div>
    </div>
  );
}
