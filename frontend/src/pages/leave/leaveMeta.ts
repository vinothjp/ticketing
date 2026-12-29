/** Leave & Permission vocabularies — mirrors `backend/src/leave/leave-meta.ts`. */
/** Only the fallback: leave types are the tenant's `leaveType` option list (Option List screen). */
export const LEAVE_TYPES = ['Casual', 'Sick', 'Earned', 'Loss of pay', 'Other'];
/** Half-day timings are HR's (fixed, like `attendance-rules.ts` on the backend). */
export const DAY_PARTS: { value: string; label: string; hours?: string }[] = [
  { value: 'FULL', label: 'Full day' },
  { value: 'FIRST_HALF', label: 'First half', hours: '9:30 AM – 1:30 PM' },
  { value: 'SECOND_HALF', label: 'Second half', hours: '1:30 PM – 6:30 PM' },
];
export const STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
export const STATUS_LABEL: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };
export const KIND_LABEL: Record<string, string> = { LEAVE: 'Leave', PERMISSION: 'Permission' };

/** Bold colour-coded status pills, like the other list screens. */
export const STATUS_PILL: Record<string, string> = {
  PENDING: 'bg-amber-100 text-amber-800',
  APPROVED: 'bg-emerald-100 text-emerald-800',
  REJECTED: 'bg-red-100 text-red-800',
  CANCELLED: 'bg-slate-100 text-slate-600',
};

export interface LeaveRow {
  id: string; requestNumber: string; kind: 'LEAVE' | 'PERMISSION'; leaveType: string | null;
  fromDate: string; toDate: string; dayPart: string; days: number;
  startTime: string | null; endTime: string | null; minutes: number; hours: number;
  reason: string; status: string; decisionNote: string | null; decidedAt: string | null; createdAt: string;
  userId: string; employeeName: string; employeeId: string | null; managerName: string;
  createdByName: string; decidedByName: string | null; canDecide: boolean; canCancel: boolean;
  /** Who decides it — the manager line, else "An Admin". */
  approverNote: string;
  /** Cancelling an approved request: the employee asks, the approver decides. */
  cancelRequestStatus: 'NONE' | 'PENDING' | 'APPROVED' | 'REJECTED';
  cancelRequestNote: string | null; cancelRequestedAt: string | null;
  cancelDecidedByName: string | null; cancelDecidedAt: string | null; cancelDecisionNote: string | null;
  canRequestCancel: boolean; canDecideCancel: boolean;
  /** Past the payroll month's paid leave / permissions (Organization screen): LOP days of a leave, 1 for a permission. Approved only, else null. */
  lop: number | null;
}

/** "LOP 1.5 days" / "LOP", or null when nothing of it is LOP. */
export const lopText = (r: Pick<LeaveRow, 'kind' | 'lop'>) =>
  !r.lop ? null : r.kind === 'LEAVE' ? `LOP ${r.lop} day${r.lop === 1 ? '' : 's'}` : 'LOP';
export const LOP_HINT = 'Past the paid leaves / permissions of this payroll month (Organization screen), counted in the order requests were approved — loss of pay.';
export const LOP_PILL = 'bg-red-100 text-red-800';

export interface PermissionBalance {
  month: string; limitHours: number | null; approvedHours: number; pendingHours: number; remainingHours: number | null;
}

export interface LeaveDetail extends LeaveRow {
  approvalScope: string; approvers: string[]; balance: PermissionBalance | null;
}

export interface LeaveSummary {
  awaitingMe: number; teamSize: number; isAdmin: boolean; approvalScope: string; permissionLimitHours: number | null;
}

export const dayDate = (key: string) => new Date(`${key}T00:00:00`);

/** 90 → "1h 30m"; 120 → "2h". */
export const minutesText = (m: number) => {
  const h = Math.floor(m / 60), r = m % 60;
  return h && r ? `${h}h ${String(r).padStart(2, '0')}m` : h ? `${h}h` : `${r}m`;
};
/** Hours as the balance panel shows them: at most two decimals, no trailing zeros. */
export const hoursText = (h: number) => `${Math.round(h * 100) / 100} h`;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** "2026-11" -> "November 2026". */
export const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m} ${m.slice(0, 4)}`;
