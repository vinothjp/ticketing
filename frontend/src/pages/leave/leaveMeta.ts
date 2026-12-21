/** Leave & Permission vocabularies — mirrors `backend/src/leave/leave-meta.ts`. */
export const LEAVE_TYPES = ['Casual', 'Sick', 'Earned', 'Loss of pay', 'Other'] as const;
export const DAY_PARTS: { value: string; label: string }[] = [
  { value: 'FULL', label: 'Full day' }, { value: 'FIRST_HALF', label: 'First half' }, { value: 'SECOND_HALF', label: 'Second half' },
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
}

export interface PermissionBalance {
  month: string; limitHours: number | null; approvedHours: number; pendingHours: number; remainingHours: number | null;
}

export interface LeaveDetail extends LeaveRow {
  approvalScope: string; approvers: string[]; approverNote: string; balance: PermissionBalance | null;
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
