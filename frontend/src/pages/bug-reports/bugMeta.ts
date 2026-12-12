/**
 * Ticketing Bug Reporting vocabulary — mirror of
 * `backend/src/bug-reports/bug-status.ts`. Keep the two in step.
 */
export const BUG_STATUSES = ['OPEN', 'IN_PROGRESS', 'FIXED', 'CLOSED'] as const;
/** What the developer and Admins pick from; Closed is the reporter's (or an Admin's) Close button. */
export const DEVELOPER_STATUSES = ['OPEN', 'IN_PROGRESS', 'FIXED'] as const;
export const BUG_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export const BUG_STATUS_LABEL: Record<string, string> = {
  OPEN: 'Open', IN_PROGRESS: 'In Progress', FIXED: 'Fixed', CLOSED: 'Closed',
};
export const BUG_SEVERITY_LABEL: Record<string, string> = {
  LOW: 'Low', MEDIUM: 'Medium', HIGH: 'High', CRITICAL: 'Critical',
};

/** Bold colour-coded status pill, as the ticket screens'. */
export const BUG_STATUS_PILL: Record<string, string> = {
  OPEN: 'bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300',
  IN_PROGRESS: 'bg-violet-500/15 text-violet-700 border-violet-500/30 dark:text-violet-300',
  FIXED: 'bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-300',
  CLOSED: 'bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300',
};

/** Severity reads like a ticket's priority: the row's coloured bar and badge. */
export const BUG_SEVERITY_META: Record<string, { bar: string; badge: string; rank: number }> = {
  CRITICAL: { bar: 'bg-destructive', badge: 'bg-destructive/15 text-destructive border-destructive/30', rank: 0 },
  HIGH: { bar: 'bg-amber-500', badge: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30', rank: 1 },
  MEDIUM: { bar: 'bg-sky-500', badge: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30', rank: 2 },
  LOW: { bar: 'bg-slate-400', badge: 'bg-slate-400/20 text-slate-600 dark:text-slate-300 border-slate-400/40', rank: 3 },
};

export interface BugFile { fileName: string; filePath: string }

export interface BugListItem {
  id: string;
  bugNumber: string;
  subject: string;
  description: string;
  screen: string;
  severity: string;
  status: string;
  reportedById: string;
  reportedByName: string;
  reopenedCount: number;
  statusChangedAt: string;
  createdAt: string;
}

export interface BugAccess {
  isAdmin: boolean;
  isDeveloper: boolean;
  seesAll: boolean;
  developer: { id: string; name: string; isActive: boolean } | null;
}

export interface BugDetail extends BugListItem {
  attachments: BugFile[];
  reopenReason: string | null;
  resolution: string | null;
  fixedAt: string | null;
  closedAt: string | null;
  developer: BugAccess['developer'];
  mayChangeStatus: boolean;
  mayClose: boolean;
  mayReopen: boolean;
  /** Reporter side, but past the Organization's reopen window or reopen cap — report a new bug instead. */
  reopenBlocked: boolean;
  reopenDeadline: string | null;
  windowOpen: boolean;
  maxReopens: number;
  limitReached: boolean;
  /** A Fixed bug closes itself then (the Organization's auto-close days). */
  autoCloseAt: string | null;
  closedAutomatically: boolean;
  comments: {
    id: string; authorId: string; authorName: string; body: string; attachments: BugFile[]; createdAt: string;
    channel: 'CHAT' | 'EMAIL'; emailTo: string | null; emailStatus: 'SENT' | 'FAILED' | null;
  }[];
  activities: { id: string; type: string; summary: string; actorName: string | null; meta: Record<string, unknown> | null; createdAt: string }[];
}

export const isImage = (name: string) => /\.(png|jpe?g|gif|webp|bmp|svg)$/i.test(name);
