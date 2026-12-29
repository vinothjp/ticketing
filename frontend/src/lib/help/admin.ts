import type { HelpEntry } from './types';

/** Help for the Admin setup screens. */
export const ADMIN_HELP: HelpEntry[] = [
  {
    path: '/users',
    guide: {
      title: 'Users',
      intro: 'Every staff login, plus each client’s customer admin.',
      steps: [
        'Search, and click a user to edit their name, email, roles and status.',
        '**New User** creates a login. **Import** adds several from a spreadsheet (it never changes existing users).',
        'Roles: **Admin** (runs the organization), **Viewer** (an agent), **Manager** (a lead — has everything a Viewer has, and appears as a manager in the Employee Master), **CustomerAdmin** (a client’s admin).',
      ],
      notes: [
        'A user still named on live work (assigned tickets, tasks, projects…) can’t be deleted — reassign the work or deactivate them.',
        'A client’s own employees are managed by their customer admin, not here.',
      ],
    },
  },
  {
    path: '/roles',
    guide: {
      title: 'Roles',
      intro: 'What each role may see and do, screen by screen.',
      steps: [
        'The permission table shows, for each role, the screens it may view, create, edit and delete — tick or untick the boxes.',
        '**New Role** creates a role of your own; **Edit** renames one.',
      ],
      notes: ['A box you untick stays unticked — defaults are never put back over your choice.'],
    },
  },
  {
    path: '/organization',
    guide: {
      title: 'Organization',
      intro: 'Your organization’s own details and the settings that apply across the app.',
      steps: [
        '**Organization information**: name, logo, helpdesk email, time zone, date and time formats, currency.',
        '**Tickets**: the reopen window, how many times a ticket may be reopened, the auto-close days, the most open tickets per agent and the default issue type.',
        'The technical leads, the critical-ticket admin, the bug-report developer, leave approval and permission hours.',
        '**Paid leaves / paid permissions per month** and the **monthly payroll date** (from day, to the day before it next month): within one payroll month, approved leave and permissions up to those numbers are paid; anything past them is marked **LOP**. Leave them blank for no limit.',
        '**Resource planner settings**: the working day, slot length and breaks the planner uses.',
        'Save each section.',
      ],
      notes: ['Dates and times everywhere follow these formats and the time zone, not each user’s computer.'],
    },
  },
  {
    path: '/admin/email-configuration/templates/:event',
    guide: {
      title: 'Email Template',
      intro: 'The wording of one event’s email, for each person who receives it.',
      steps: [
        'Pick a recipient on the left.',
        'Edit the subject, opening, details table, sections, closing and sign-off. Use the **placeholders** listed on the left, e.g. {{ticketNumber}}.',
        '**Preview** shows it with sample values. **Save** keeps it; **Reset** goes back to the built-in wording.',
      ],
      notes: [
        'A placeholder with no value prints nothing, and an empty section is left out.',
        'A starred event (one email, To + CC) has a single template, **Everyone — one email**, used for everyone on it.',
      ],
    },
  },
  {
    path: '/admin/email-configuration',
    guide: {
      title: 'Email Configuration',
      intro: 'Who is told about each event — tickets, change requests, tasks, leave, bugs — and whether by email, bell or both.',
      steps: [
        'Filter by area: Tickets, Change Requests, Leave & Permission, Bug Reports or Other emails.',
        'For each event, tick **Email** and/or **Bell** for each recipient. Add or remove recipients.',
        'To send an event as **one email**, click the **star** beside a recipient ticked for Email: they go in **To**, everyone else ticked for Email goes on **CC**. Click the star again to go back to separate emails.',
        'The **Enabled** switch turns an event off entirely.',
        'The template button opens the event’s email wording.',
        'Click **Save** (or **Discard** to undo).',
      ],
      notes: [
        'Staff are never notified of their own action.',
        'A starred event sends one standard letter that reads the same for everyone on it, so the client sees the staff addresses on CC (and the reverse).',
        'When the starred person isn’t on the ticket yet (e.g. no agent assigned), the next recipient down the row ticked for Email goes in To.',
        'A Change Request email about money (the charge or the amount) still leaves out staff who aren’t Admins.',
      ],
    },
  },
  {
    path: '/admin/templates/new',
    guide: {
      title: 'New Template',
      intro: 'Design a ticket form.',
      steps: [
        'Name it and pick its category.',
        'Add fields — system fields (subject, priority, issue type…) or your own — and order them with the arrows. Mark each required or optional.',
        'Switch on **Default** to open the New Ticket form on it, and **Needs admin approval** to hold its tickets for an Admin.',
        'The preview updates as you go. **Save** when done.',
      ],
    },
  },
  {
    path: '/admin/templates/:id',
    guide: {
      title: 'Edit Template',
      intro: 'Change a ticket form.',
      steps: [
        'Add, remove, reorder or rename fields; change required / optional.',
        'Switch **Active**, **Default** or **Needs admin approval** as needed.',
        'Check the preview, then **Save**.',
      ],
      notes: ['Only one template can be the default.'],
    },
  },
  {
    path: '/admin/templates',
    guide: {
      title: 'Templates',
      intro: 'The ticket forms your team and clients fill in.',
      steps: ['Click a template to edit it.', '**New template** designs one.'],
      notes: ['Every active template appears on the New Ticket form.'],
    },
  },
  {
    path: '/admin/options',
    guide: {
      title: 'Option List',
      intro: 'Every dropdown list in the app — ticket statuses, priorities, categories, change request lists, leave types and more.',
      steps: [
        'Filter by code, name, module or status.',
        'Click **Values** on a list to add, edit, reorder or deactivate its values.',
        '**New Option** creates a list of your own.',
      ],
      notes: [
        'System lists can be renamed and their values edited, but not deleted — the app relies on them.',
        'Renaming a value some feature depends on (e.g. the “Resolved” status) can stop that feature working.',
      ],
    },
  },
  {
    path: '/admin/sla',
    guide: {
      title: 'SLA Policies',
      intro: 'How quickly tickets of each priority must be resolved.',
      steps: [
        '**New policy**: pick a priority and set its resolution hours.',
        'Switch **Escalation** on to escalate a breached ticket to the product’s project manager.',
      ],
      notes: ['A new ticket’s due date is worked out from its priority’s resolution hours.'],
    },
  },
  {
    path: '/admin/channels',
    guide: {
      title: 'Inbound Email (IMAP)',
      intro: 'Connect a support mailbox so email replies from requesters land back on their tickets.',
      steps: ['Enter the mailbox’s IMAP server, port, username and password.', 'Save.'],
      notes: ['Outgoing email uses the SMTP settings, not this.'],
    },
  },
  {
    path: '/admin/resource-costs',
    guide: {
      title: 'Resource Costs',
      intro: 'Cost categories for project resources — what a person of each kind costs and is billed at.',
      steps: ['**New Category** adds one with its cost and rate.', 'Edit or delete a category from its row.'],
      notes: ['Projects pick a category for each team member on their Resources tab.'],
    },
  },
  {
    path: '/admin/smtp-config',
    guide: {
      title: 'SMTP Configuration',
      intro: 'The mail server your organization’s emails are sent through.',
      steps: [
        'Enter the host, port, username, password and the From address.',
        'Switch it on, save, then **Test Connection** — a test email is sent to the From address.',
      ],
      notes: ['Switched off, emails go through the platform’s own mail server.'],
    },
  },
  {
    path: '/admin/backup',
    guide: {
      title: 'Database Backup',
      intro: 'Save a copy of the whole database on the server.',
      steps: ['**Back up now** makes a copy.', 'The list shows every backup taken, newest first.'],
      notes: ['Uploaded files (logos, attachments, photos) are not included.'],
    },
  },
];
