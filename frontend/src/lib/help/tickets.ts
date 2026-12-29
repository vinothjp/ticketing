import { isCustomerSide, type HelpEntry } from './types';

/** Help for the ticket screens: list, new ticket, ticket detail, SSP closed tickets. */
export const TICKET_HELP: HelpEntry[] = [
  {
    path: '/tickets/new',
    guide: (a) =>
      isCustomerSide(a)
        ? {
            title: 'New Ticket',
            intro:
              'Raise a support request with the support team. Each ticket is for one problem on one product.',
            steps: [
              'Pick the **Product** and **Module** the problem is in. If you have only one, it is filled in for you.',
              'Choose the **Issue type** and **Priority** when the form asks for them.',
              'Write a short **Subject** and a clear **Description** — what you were doing, what happened, and any error message.',
              'Fill in any other fields the form shows and attach screenshots or files.',
              'Click **Create**. You get an email with the ticket number, and again as it moves along.',
            ],
            notes: [
              'The chip in the top bar shows your company’s support hours left for the chosen product.',
              'If your company’s support hours are used up, raising a new ticket may be blocked — speak to your account manager.',
              ...(a === 'customer'
                ? ['A **Change Request** ticket first goes to your company admin for approval, then to the support team.']
                : ['A **Change Request** ticket waits for the support team’s approval before work starts.']),
            ],
          }
        : {
            title: 'New Ticket',
            intro:
              'Raise a ticket for a client, or an internal ticket for your own organization.',
            steps: [
              'Pick the **Client**, or leave it on **Internal ticket**.',
              'Pick the **Product** and **Module**. A field with only one possible value is filled in for you.',
              'Choose the **Issue type** and **Priority** when the template carries them.',
              'Write the **Subject** and **Description**, fill in the template’s other fields and attach any files.',
              'Optionally name the **requester** and an **agent**, then click **Create**.',
            ],
            notes: [
              'No agent picked: if the client’s auto-assignment is on, the ticket is routed to the least-busy consultant; if it is off, it is assigned to you. Internal tickets stay unassigned for an Admin.',
              'No requester named: you are recorded as the requester.',
              'The chip in the top bar shows the client’s support hours left for the chosen product.',
              'A ticket on the **Change Request** template is held for an Admin’s approval and registers a change request automatically.',
            ],
          },
  },
  {
    path: '/tickets/:id',
    guide: (a) =>
      isCustomerSide(a)
        ? {
            title: 'Ticket',
            intro:
              'Follow your ticket from the moment it is raised until it is closed, and talk to the support team about it.',
            steps: [
              '**Details** shows what was raised, who is working on it and the current status.',
              '**Conversation** is where you talk to the support team — use **Chat**, or **Email reply** to send it as an email. Attach files there too.',
              'When the status is **Awaiting End-user Response**, the team needs information from you — reply in the Conversation and the ticket goes back to them.',
              'When the ticket is resolved, read the fix on the **Resolution** tab.',
              'If it is fixed, click **Acknowledge & close** in the green bar. If not, click **Request reopen** and say why.',
              '**Comments** and **History** show the full story of the ticket.',
            ],
            notes: [
              'A resolved ticket you don’t acknowledge closes on its own after a few days.',
              'Reopening is allowed only within the reopen window and up to a set number of times. After that, raise a new ticket.',
              'Picked the wrong module? Click **Change module** under Module on the Details tab, choose the right one and say why. Your account manager or project manager approves it. This is possible only until a task on the ticket has been assigned.',
            ],
          }
        : {
            title: 'Ticket',
            intro:
              'Work a ticket from start to close: update its status, talk to the client, split the work into tasks, log time and resolve it.',
            steps: [
              '**Details** holds every fact about the ticket — product, module, template fields, agent, requester and client. The right column shows the SLA, Status, Priority and Due date.',
              'Status, Priority, Assigned agent and Project are a draft until you click **Save** in the header. **Discard** undoes your changes.',
              '**Conversation**: **Chat** is shared with the client, **Email reply** is emailed to them, and **Internal chat** is seen only by your own team.',
              '**Tasks**: **Add task** asks for a description (a task has no separate title) and an assignee; **Create** opens the Resource planner — drop the task on a free slot and stretch it to the time it needs (that length is its estimate). A task with a block books its block\'s hours when it is resolved. The assignee works it to **Resolved**; whoever reviews it marks it **Completed**. Tick finished tasks and click **Acknowledge**.',
              '**Resource planner** (button beside the requester) shows who is busy when. Drag the ticket number onto a free slot to plan a task; drag a block to move it (onto another row to reassign it) or drag its right edge to make it longer or shorter. If the slot you need is taken, move that block along its row first.',
              '**Assign to Technical team** (Details tab) opens the planner with the technical team as rows — each department\'s lead first, then its consultants, the product\'s Technical consultants and the client\'s Technical defaults. Drop the ticket on someone to raise a technical task under their department. **Manage categories** withdraws a department that has no tasks.',
              '**Resolution**: write the resolution notes and the hours spent, then click **Resolve**. The client acknowledges it, or it closes itself after a few days.',
              '**Approvals** asks a colleague to sign off (or requests an asset); **Comments** holds discussion on the ticket and its tasks; **History** is the full audit trail.',
            ],
            notes: [
              '**Resolve** needs every task settled and acknowledged, time logged (or an estimate set), and resolution notes.',
              '**Awaiting End-user Response** asks the requester for information and pauses the SLA; their reply moves the ticket back to In Progress.',
              '**Rejected** and **Duplicate** are final. A **Resolved** ticket goes back to work only as a reopen, with a reason.',
              'Only an Admin, the functional lead and the assigned agent can change Status, Priority or resolve.',
              'On the planner, blocks are rearranged by Admins, the ticket\'s agent, functional lead, project manager and account manager, and a technical task\'s lead for that task. An assignee can\'t move their own block.',
              '**Estimated hours** can be set only once, and are charged to the client’s support hours.',
              '**Change module** (under Module on the Details tab) moves the ticket to another module and hands it to that module\'s functional head. Admins, the project manager and the account manager change it at once. The agent, the functional head and the client send it for approval with a reason. The account manager or project manager (an Admin when neither is set) approves or rejects it from the bar above the tabs. It waits in their **Awaiting approval** tab. The client can ask only until a task on the ticket has been assigned.',
            ],
          },
  },
  {
    path: '/tickets',
    guide: (a) =>
      isCustomerSide(a)
        ? {
            title: 'Tickets',
            intro: 'All the support tickets you can see, with their status, priority and due date.',
            steps: [
              'Use the tabs along the top: **All tickets**, **Created today**, **Overdue**' +
                (a === 'customerAdmin' ? ', and **Awaiting approval** for requests from your people waiting on you.' : '.'),
              'Search, or narrow the list with the filters and the **Created** date range.',
              'Click a ticket to open it. Your filters are kept when you come back.',
              'Click **+** in the top bar to raise a new ticket.',
            ],
            notes: [
              'The SLA pill is green while on time, amber when close to the due date, red when overdue, and **Paused** while the team waits for your reply.',
            ],
          }
        : {
            title: 'Tickets',
            intro: 'Every ticket you can see — raised by clients or by staff — with its status, priority, agent and SLA.',
            steps: [
              'Pick a tab: **All tickets**, **Assigned tickets** (yours), **Assigned tasks** (tickets where you hold a task), **Created today**, **Overdue**, **Unassigned**, and **Awaiting approval** when something waits on you.',
              'Search, or narrow the list by status, priority, client, region, aging (days since raised) and the **Created** From–To range — picking a month fills the range.',
              'Click a ticket to open it. Your search and filters are kept: Back or **All tickets** returns you to the list as you left it.',
              a === 'admin'
                ? 'Assign or reassign a ticket from the agent menu on its row. **Import** brings in tickets from a spreadsheet.'
                : 'Click **+** in the top bar to raise a new ticket.',
              '**Export** downloads exactly what the list is showing as an Excel sheet.',
              '**Resource planner** opens the planner full screen: pick a customer (and module) on the right, drag one of its open tickets onto a consultant\'s free slot, stretch it to the time needed and fill in the task to create it. You see the open tickets you plan — yours, your clients\' as account or project manager, your team\'s as a manager.',
              '**All managers** in the planner narrows the rows to a manager and everyone under them — a manager sees themselves and their sub-managers there.',
              '**Assign to technical team** in the planner (with a customer picked, or opened from a ticket\'s **Assign to Technical team** box) shows the technical people instead — every department\'s lead first, then each department\'s consultants, the product\'s Technical consultants and the client\'s Technical defaults. A ticket dropped on one of them becomes a technical assistance task under that department (pick it when the person isn\'t in one).',
            ],
            notes: [
              'The SLA pill is green while on time, amber in the last quarter of the time allowed, red when overdue, and **Paused** while waiting for the client.',
              '**Awaiting approval** holds change request tickets waiting for an Admin and reopen requests put to you.',
              'A ticket has one agent at a time — assigning a new one replaces the old.',
            ],
          },
  },
  {
    path: '/ssp-closed-tickets/:id',
    guide: {
      title: 'SSP Closed Ticket',
      intro: 'A ticket that was closed or rejected in the previous system (SSP). It is a read-only record.',
      steps: [
        'Read the ticket’s details, dates, client, employee and modules.',
        'Tabs that had no data in SSP say so.',
        'Use Back or **SSP closed tickets** to return to the list as you left it.',
      ],
      notes: ['Nothing here can be edited or reopened. If the problem is back, raise a new ticket.'],
    },
  },
  {
    path: '/ssp-closed-tickets',
    guide: (a) => ({
      title: 'SSP Closed Tickets',
      intro:
        'Tickets that were closed or rejected in the previous system (SSP), kept here for reference. They are separate from the live Tickets screen.',
      steps: [
        'Search by ticket number or text, or filter by date, month, customer, product, employee and status.',
        'Click a ticket to read it.',
        ...(a === 'admin'
          ? ['**Import** loads SSP’s Ticket Closed (or Rejected) Report exactly as SSP exports it. Importing again updates the tickets already there.']
          : []),
      ],
      notes: [
        a === 'customerAdmin'
          ? 'You see your own company’s tickets only.'
          : 'These tickets don’t count in dashboards, SLA or support hours.',
      ],
    }),
  },
];
