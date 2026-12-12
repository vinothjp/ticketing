/**
 * Ticketing Bug Reporting vocabulary (client request). Not option lists — the
 * flow branches on every literal. Mirrored in
 * `frontend/src/pages/bug-reports/bugMeta.ts`.
 */
export const BUG_STATUSES = ['OPEN', 'IN_PROGRESS', 'FIXED', 'CLOSED'] as const;
export type BugStatus = (typeof BUG_STATUSES)[number];

/** What the developer and Admins move a bug between. Closing is the reporter's (or an Admin's). */
export const DEVELOPER_STATUSES: BugStatus[] = ['OPEN', 'IN_PROGRESS', 'FIXED'];

export const BUG_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export const BUG_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Open', IN_PROGRESS: 'In Progress', FIXED: 'Fixed', CLOSED: 'Closed',
};
export const BUG_SEVERITY_LABEL: Record<string, string> = {
  LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical',
};
