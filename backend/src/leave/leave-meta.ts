/** Leave & Permission vocabularies. Fixed — code branches on them. Mirrored in the screens' `leaveMeta.ts`. */
export const LEAVE_KINDS = ['LEAVE', 'PERMISSION'] as const;
/**
 * Leave types are the `leaveType` option list (Option List screen, Leave & Permission
 * module); this array is only what seeds it, and what applies while it has no values.
 */
export const DEFAULT_LEAVE_TYPES = ['Casual', 'Sick', 'Earned', 'Loss of pay', 'Other'];
export const DAY_PARTS = ['FULL', 'FIRST_HALF', 'SECOND_HALF'] as const;
export const LEAVE_STATUSES = ['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED'] as const;
/** Who may approve: the direct manager only, or any manager above the employee. */
export const APPROVAL_SCOPES = ['IMMEDIATE', 'ALL_LEVELS'] as const;

export const DAY_PART_LABELS: Record<string, string> = { FULL: 'Full day', FIRST_HALF: 'First half', SECOND_HALF: 'Second half' };
export const STATUS_LABELS: Record<string, string> = { PENDING: 'Pending', APPROVED: 'Approved', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };
export const KIND_LABELS: Record<string, string> = { LEAVE: 'Leave', PERMISSION: 'Permission' };

export const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
