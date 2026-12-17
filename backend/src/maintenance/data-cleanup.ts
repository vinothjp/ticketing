/**
 * The things a data cleanup can remove, in the order they are offered. Each is
 * selected and confirmed on its own (client request). Employees, users and
 * clients are never removed unless chosen; products, templates, option lists and
 * every other setting are always kept.
 */
export const CLEANUP_KEYS = [
  'TICKETS',
  'SSP_TICKETS',
  'PROJECTS',
  'CHANGE_REQUESTS',
  'TR_REVIEW',
  'KNOWLEDGE_BASE',
  'BUG_REPORTS',
  'VISITS_TIMESHEETS',
  'NOTIFICATIONS',
  'COMMUNICATIONS_GALLERY',
  'ASSETS',
  'CLIENTS',
  'USERS',
] as const;

export type CleanupKey = (typeof CLEANUP_KEYS)[number];

export interface CleanupDef {
  label: string;
  /** What goes with it, said before it is confirmed. */
  detail: string;
  /** Typed to confirm this one item. */
  phrase: string;
  /** Items that must be cleared in the same run (or already be empty). */
  requires: CleanupKey[];
}

export const CLEANUP_DEFS: Record<CleanupKey, CleanupDef> = {
  TICKETS: {
    label: 'Tickets',
    detail: 'Every ticket with its tasks, chat, comments, approvals, logged time and files. Ticket numbering restarts and support hours used return to zero.',
    phrase: 'DELETE TICKETS',
    requires: [],
  },
  SSP_TICKETS: {
    label: 'SSP closed tickets',
    detail: 'Every ticket imported from SSP\'s closed-ticket report (the SSP Closed Tickets screen). Tickets raised in this app are not touched.',
    phrase: 'DELETE SSP TICKETS',
    requires: [],
  },
  PROJECTS: {
    label: 'Projects',
    detail: 'Every project with its tasks, sprints, milestones, registers, resources, financials, project timesheets and files. Project templates are kept.',
    phrase: 'DELETE PROJECTS',
    requires: [],
  },
  CHANGE_REQUESTS: {
    label: 'Change requests',
    detail: 'Every change request with its tasks, chat, approvals, history and files.',
    phrase: 'DELETE CHANGE REQUESTS',
    requires: [],
  },
  TR_REVIEW: {
    label: 'TR Review',
    detail: 'Every transport request (TR) with its status history. Clearing tickets or change requests also removes the TRs on their tasks.',
    phrase: 'DELETE TRS',
    requires: [],
  },
  KNOWLEDGE_BASE: {
    label: 'Knowledge base',
    detail: 'Every knowledge base article with its attachments. Article numbering restarts.',
    phrase: 'DELETE KNOWLEDGE BASE',
    requires: [],
  },
  BUG_REPORTS: {
    label: 'Ticketing bug reports',
    detail: 'Every bug report with its conversation, history and screenshots. Bug numbering restarts.',
    phrase: 'DELETE BUG REPORTS',
    requires: [],
  },
  VISITS_TIMESHEETS: {
    label: 'Client visits & timesheets',
    detail: 'Visit logs and timesheet rows. Visits and visit hours counted against client contracts return to zero.',
    phrase: 'DELETE VISITS',
    requires: [],
  },
  NOTIFICATIONS: {
    label: 'Notifications',
    detail: 'Every bell notification.',
    phrase: 'DELETE NOTIFICATIONS',
    requires: [],
  },
  COMMUNICATIONS_GALLERY: {
    label: 'Communications & gallery',
    detail: 'Announcements, newsletters, suggestions, albums and photos.',
    phrase: 'DELETE COMMUNICATIONS',
    requires: [],
  },
  ASSETS: {
    label: 'Asset records',
    detail: 'The asset register, every allocation and its history.',
    phrase: 'DELETE ASSETS',
    requires: [],
  },
  CLIENTS: {
    label: 'Clients',
    detail: 'Every client company with its contracts, purchased products, consultant assignments and contact logins.',
    phrase: 'DELETE CLIENTS',
    requires: ['TICKETS', 'PROJECTS', 'CHANGE_REQUESTS', 'VISITS_TIMESHEETS'],
  },
  USERS: {
    label: 'Users and employees',
    detail: 'Every login except Admins: employees, agents and client contacts. They are also removed from consultant lists and technical lead posts.',
    phrase: 'DELETE USERS',
    requires: ['TICKETS', 'PROJECTS', 'CHANGE_REQUESTS', 'VISITS_TIMESHEETS', 'ASSETS'],
  },
};
