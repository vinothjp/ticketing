import type { HelpEntry } from './types';

/** Help for TR Review — the provider's and the customer admin's. */
export const TRANSPORT_HELP: HelpEntry[] = [
  {
    path: '/transport-review',
    guide: {
      title: 'TR Review',
      intro: 'Every SAP transport request (TR) raised on ticket tasks and change request tasks, and how far each has moved towards production.',
      steps: [
        'The tiles count TRs by status along the path **Created (DEV) → Released → Imported to QA → QA passed → Imported to PRD** — click one to filter.',
        'Filter by client, source (ticket tasks or implementation tasks) and deployment model.',
        'Click a TR’s ticket or change request to open it — a TR is updated from its task’s **Transports** section.',
      ],
      notes: [
        'Where the client’s product needs it, the customer admin approves a TR before it goes to QA and again before PRD.',
        'A ticket task marked TR required completes only once its TRs are in PRD.',
      ],
    },
  },
  {
    path: '/my-transports',
    guide: {
      title: 'TR Review',
      intro: 'The SAP transport requests (TRs) for your company’s changes, and the ones waiting for your approval.',
      steps: [
        'The tiles count TRs by status — click one to filter, e.g. those awaiting your approval.',
        'Tick the TRs awaiting your approval and **Approve** or **Reject** them.',
        '**Export** downloads what the list shows.',
      ],
      notes: [
        'You approve twice: before a TR is imported to QA, and before it goes to production (PRD).',
        'A rejected TR goes back to the provider’s development system.',
      ],
    },
  },
];
