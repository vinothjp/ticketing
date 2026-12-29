import type { HelpEntry } from './types';

/** Help for TR Review — the provider's and the customer admin's. */
export const TRANSPORT_HELP: HelpEntry[] = [
  {
    path: '/transport-review',
    guide: {
      title: 'TR Review',
      intro: 'Every SAP transport request (TR) raised on tickets, ticket tasks and change request tasks, and how far each has moved towards production. This is the only place a TR’s status is moved.',
      steps: [
        'The tiles count TRs by status along the path **Created (DEV) → Released → Imported to QA → QA passed → Imported to PRD** — click one to filter.',
        'Filter by client, source (tickets, ticket tasks or implementation tasks) and deployment model.',
        'Move a TR with its **➜** button. **⊕** adds another TR to the same task or ticket — a task or ticket can have several.',
        'TRs are created on the ticket (Details tab → **TR required**) or in a task window; their status is moved only here.',
        '**Export** downloads what the list shows, TR pending rows included.',
      ],
      notes: [
        'Where the client’s product needs it, the customer admin approves a TR before it goes to QA and again before PRD.',
        'A ticket task marked TR required completes only once its TRs are in PRD; a ticket marked TR required resolves only once its own TRs are in PRD.',
        '**QA failed** and a customer rejection end the TR as **Rejected** — final, like Cancelled. Raise a new TR for the fix; a rejected TR no longer counts.',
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
        'A TR you reject is final — the provider raises a new TR for the fix.',
      ],
    },
  },
];
