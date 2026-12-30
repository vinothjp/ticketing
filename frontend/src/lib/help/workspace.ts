import type { HelpEntry } from './types';

/**
 * Help for the staff workspace screens: Employee Master, Assets, Leave,
 * Attendance, Travel, Resource Utilization, Client Visits, Bug Reporting,
 * Timesheet and the two team screens.
 */
export const WORKSPACE_HELP: HelpEntry[] = [
  // ---- Employee Master ----
  {
    path: '/admin/employees/:userId',
    guide: {
      title: 'Employee',
      intro: 'One employee: their details, manager, photo and the assets they hold.',
      steps: [
        'Edit the employee ID, department, designation, phone and **Manager**, then save.',
        'The **Assets** grid lists what they hold. Allocate a new one, or change a row’s status — picking **Returned** asks for the date and condition.',
        'The activity trail below records every issue and return.',
      ],
      notes: [
        'The manager list shows people with the **Manager** role — set roles on the Users screen.',
        'When an employee is deactivated, the assets they still hold show as an exit-clearance list to collect.',
      ],
    },
  },
  {
    path: '/admin/employees',
    guide: {
      title: 'Employee Master',
      intro: 'Your staff and the assets allocated to them. An employee is a staff login.',
      steps: [
        'Search, sort by any column, and click an employee to open them.',
        '**Import** adds or updates employees from a spreadsheet; **Export** downloads the list; **Download template** gives a blank sheet.',
      ],
      notes: [
        'An import gives new employees the **Viewer** role, and makes anyone named as a manager a **Manager**.',
        'Roles and passwords are managed on the **Users** screen.',
      ],
    },
  },

  // ---- Assets ----
  {
    path: '/admin/assets/new',
    guide: {
      title: 'New Asset',
      intro: 'Add one physical unit — one laptop, one phone — to the register.',
      steps: [
        'Type the **Asset ID** (e.g. LAP-0417) — unique across the register.',
        'Fill in the name, type, category, serial number and purchase details.',
        'Save. Then allocate it to an employee from the asset or the employee’s screen.',
      ],
    },
  },
  {
    path: '/admin/assets/:id/edit',
    guide: {
      title: 'Asset',
      intro: 'One physical unit: its details, who has it, and its history.',
      steps: [
        'Edit the details and save.',
        'Set **Condition** back to OK once a damaged unit is repaired, or to Retired when it is written off.',
        'The allocation grid shows who holds it — allocate, return (with date and condition) or open the employee.',
        'The activity trail records every change.',
      ],
      notes: ['A unit can be with only one person at a time.'],
    },
  },
  {
    path: '/admin/assets/types',
    guide: {
      title: 'Assets by Type',
      intro: 'Your asset register grouped by type, each split into In use, In store, In repair and Others.',
      steps: [
        'Read each card’s counts.',
        'Click any figure to open the asset list filtered to exactly those units.',
        'The list button returns to the flat register.',
      ],
    },
  },
  {
    path: '/admin/assets',
    guide: {
      title: 'Asset Master',
      intro: 'Every physical unit you own — each with its own asset ID — and who holds it.',
      steps: [
        'Search, filter by type, category and state, and sort by any column.',
        'Click an asset to open it. **Allocate** gives a free unit to an employee; **Return** takes one back.',
        '**New asset** adds one. **Import** / **Export** move the register in and out by spreadsheet.',
        '**By type** shows the register grouped by asset type.',
      ],
      notes: ['State: **In use** (with someone), **In store** (free), **In repair** (damaged), **Others** (retired).'],
    },
  },

  // ---- Leave & Permission ----
  {
    path: '/leave/new',
    guide: (a) => ({
      title: 'New Leave / Permission Request',
      intro: 'Ask for leave (days off) or permission (a few hours on one day).',
      steps: [
        'Choose **Leave** or **Permission**.',
        'Leave: pick the leave type and the dates (or a half day). Permission: pick the day and the hours.',
        'Add a reason, then **Submit**. It goes to your manager for approval.',
        ...(a === 'admin' ? ['As an Admin you can also record a request for another employee as already approved.'] : []),
      ],
      notes: [
        'Past dates are allowed, to record earlier leave.',
        'Permission hours are limited per month — the form shows how many are left.',
        'A request can’t overlap one you already have.',
      ],
    }),
  },
  {
    path: '/leave/:id',
    guide: {
      title: 'Leave / Permission Request',
      intro: 'One request: its dates, status and decision.',
      steps: [
        'Read the dates, type, reason and who decided it.',
        'Approver: **Approve**, or **Reject** with a note.',
        'Owner: **Cancel** a pending request, or **Request cancellation** of an approved one — your approver decides it.',
      ],
      notes: [
        'A cancelled permission no longer counts towards your monthly hours.',
        'An approved request past the payroll month’s paid leaves or permissions shows an **LOP** (loss of pay) pill — requests are counted in the order they were approved, and unused paid days don’t carry over.',
      ],
    },
  },
  {
    path: '/leave',
    guide: (a) => ({
      title: 'Leave & Permission',
      intro: 'Apply for leave or permission, and approve your team’s requests.',
      steps: [
        'Tabs: **My requests**, **Awaiting my approval**, **My team**' + (a === 'admin' ? ', **Everyone** and **All requests**.' : '.'),
        'Filter by status, kind, leave type, employee and dates.',
        'Click a request to open it; approve or reject from there.',
        '**New request** applies for leave or permission. **Export** downloads what the list shows' + (a === 'admin' ? '; **Import** adds past requests.' : '.'),
      ],
      notes: [
        'Your request goes to your manager (set in the Employee Master); with no manager, to the Admins.',
        'Managers see everyone beneath them; who may approve depends on the organization’s setting.',
        'The **LOP** column marks approved leave or permissions past the payroll month’s paid number (set on the Organization screen).',
      ],
    }),
  },

  // ---- Attendance ----
  {
    path: '/attendance',
    guide: (a) => ({
      title: 'Attendance / Field Visit',
      intro: 'Check in when you start work and check out when you finish — each with a live photo and your location.',
      steps: [
        '**Check in**: pick **Office** or **Customer visit** (and the customer), take the photo and allow location.',
        '**Check out** the same way at the end of the day.',
        'Your photo is matched with your **Employee Master photo** as soon as you take it — **Check in** / **Check out** opens once it shows **Face verified**. If it doesn’t match, follow the hint (better light, face the camera, glasses as in your master photo) and retake it.',
        'Still not matching after 5 tries? **Send for Admin approval** — nothing is recorded until an Admin approves, and it is then recorded at the time of your first photo.',
        '**My attendance** lists your days.',
        'Forgot to check out? Give the reason and the time you left — an Admin approves it.',
        a === 'admin'
          ? '**All employees** shows everyone; **Missed check-outs**, **Location exceptions** and **Face approvals** (the master photo beside the photo taken) are waiting for your decision. **Export** downloads the list.'
          : 'Managers see their reportees under **My team**.',
      ],
      notes: [
        'Location permission is required, and the camera needs a secure (https) connection.',
        'You check in once and out once a day.',
        'A customer-visit check-out must be at a client’s location.',
        'With no Employee Master photo you can’t check in — ask your Admin to add one.',
        'Tries within 15 minutes are one go: the time recorded is your first photo’s, even if a later try passes.',
        'A leave day past the payroll month’s paid leaves reads **LOP** (or **Half-day LOP**) instead of Leave.',
      ],
    }),
  },

  // ---- Travel ----
  {
    path: '/travel',
    guide: (a) => ({
      title: 'Travel & Client Visits',
      intro: 'Log each trip you make for work — where you went and the kilometres, from your odometer.',
      steps: [
        '**Start a trip**: pick how you travel, where you are going (a client, the office or home), and take the odometer photo with its reading.',
        '**End the trip** on arrival: the end reading and its photo. The kilometres are worked out for you.',
        'Paid a toll? Choose **Yes**, enter the amount and add the receipt photo.',
        'You can make several trips a day, one open at a time.',
        a === 'admin' ? '**All employees** shows everyone’s trips, with filters, totals and **Export**.' : 'Managers see their reportees’ trips under **My team**.',
      ],
      notes: [
        'Home is offered from your second trip of the day — everyone starts from home.',
        'Marketing staff: your first trip of the day is your check-in, so it also needs **your photo**, matched with your Employee Master photo as soon as you take it — **Start trip** opens once it shows **Face verified** (after 5 failed tries, send it for Admin approval). Later trips need no photo of you.',
      ],
    }),
  },

  // ---- Resource Utilization ----
  {
    path: '/resource-utilization',
    guide: (a) => ({
      title: 'Resource Utilization',
      intro: 'How many tickets and change requests each person had in a period, by status.',
      steps: [
        'Pick the period: a date, a month or a date range.',
        'Switch between **Tickets**, **Change requests** or **All**.',
        'Filter by department, manager, or search for a person.',
        'Click a count heading to sort by it (most first; again for least first). **Export** downloads the grid.',
      ],
      notes: [
        'A ticket counts for its assigned agent if it was open at any point in the period.',
        a === 'admin' ? 'You see everyone.' : 'You see yourself and the people who report to you.',
        'Only Admins, managers, account managers and project managers get this screen.',
      ],
    }),
  },

  // ---- Client Visits ----
  {
    path: '/client-visits/new',
    guide: {
      title: 'New Client Visit',
      intro: 'Plan or record a visit to a client.',
      steps: [
        'Pick the **Client** first — it narrows the product, consultant and ticket lists.',
        'Write the purpose and description.',
        'Set the date, product, consultant, hours and status, and link a ticket if the visit is for one.',
        'Save.',
      ],
      notes: [
        'A planned visit can’t be in the past; a **Visited** one can be back-dated.',
        'A **Visited** visit counts against the client’s monthly visits.',
      ],
    },
  },
  {
    path: '/client-visits/:id/edit',
    guide: (a) => ({
      title: 'Edit Client Visit',
      intro: 'Update a client visit.',
      steps:
        a === 'admin'
          ? [
              'Change the details and save.',
              'If the consultant asked to reschedule, set the new date — the visit goes back to **Planned**.',
            ]
          : [
              'Confirm the hours, set the status and add notes.',
              'Set **Visited** once done, or **Reschedule requested** if it can’t go ahead — an Admin sets the new date.',
            ],
      notes: ['A **Visited** visit counts against the client’s monthly visits.'],
    }),
  },
  {
    path: '/client-visits',
    guide: (a) => ({
      title: 'Client Visits',
      intro: a === 'admin' ? 'Plan and track visits to clients.' : 'The client visits assigned to you.',
      steps: [
        'Filter by client, consultant, status, product and dates.',
        a === 'admin' ? 'Click a visit to edit it. **New Visit** plans one.' : 'Open a visit to confirm the hours and report the outcome.',
        '**Export** downloads the list.',
      ],
      notes: ['Status: **Planned**, **Visited**, or **Reschedule requested** (waiting for a new date).'],
    }),
  },

  // ---- Bug reporting ----
  {
    path: '/bug-reports/new',
    guide: {
      title: 'Report a Bug',
      intro: 'Tell the developer about a problem you found in this application.',
      steps: [
        'Write a short **Subject** and pick the **Screen / page** it happened on.',
        'Choose the **Severity**.',
        'Describe what you did, what you expected and what happened.',
        'Attach up to 5 screenshots, then submit.',
      ],
      notes: ['The developer is emailed, and keeps you updated as they work on it.'],
    },
  },
  {
    path: '/bug-reports/:id',
    guide: {
      title: 'Bug Report',
      intro: 'One bug: its details, the conversation with the developer, and the fix.',
      steps: [
        '**Details** shows what was reported.',
        '**Conversation**: chat, or send an email reply to the other side.',
        'Developer: move it to In Progress, then mark it fixed on the **Resolution** tab with the fix notes.',
        'Reporter: once fixed, **Close** it — or **Reopen** it with a reason if it isn’t.',
        '**History** shows every change.',
      ],
      notes: ['A fixed bug nobody closes is closed automatically after a few days.'],
    },
  },
  {
    path: '/bug-reports',
    guide: {
      title: 'Ticketing Bug Reporting',
      intro: 'Bugs found in this application, reported to the developer.',
      steps: [
        'Search, and filter by severity and status.',
        'Click a bug to follow it.',
        '**Report a bug** reports a new one.',
      ],
      notes: ['You see the bugs you reported; the developer and Admins see all.'],
    },
  },

  // ---- Timesheet ----
  {
    path: '/timesheet',
    guide: (a) => ({
      title: 'Timesheet',
      intro: 'Your hours for the week, per project and activity.',
      steps: [
        ...(a === 'admin' ? ['Pick the consultant whose week you want to see.'] : []),
        'Move between weeks with the arrows.',
        '**Add row**: pick the project and activity, then type the hours for each day.',
        '**Save** keeps your changes; **Submit** sends the week in.',
        '**Import** fills the week from a spreadsheet.',
      ],
    }),
  },

  // ---- Teams ----
  {
    path: '/team',
    guide: {
      title: 'My Team',
      intro: 'The open work of everyone who reports to you — and the tickets of the clients you manage.',
      steps: [
        '**Tickets**: your team’s open tickets and ticket tasks.',
        '**Resource plan**, **Capacity load**, **Timeline** and **Gantt chart** show who is planned on what, and how loaded each person is.',
        '**Client tickets**: tickets of the clients you are account manager or project manager of.',
      ],
      notes: ['A person joins your team when you are picked as their manager in the Employee Master.'],
    },
  },
  {
    path: '/my-team',
    guide: {
      title: 'Team',
      intro: 'Your company’s people who can log in and raise tickets.',
      steps: [
        '**Add member** creates a login for someone in your company.',
        'The pencil edits a person’s username, name and email.',
        '**Make admin** hands your admin role to someone else; **Make employee** turns another admin back into an employee.',
        'Deactivate someone who has left.',
      ],
      notes: [
        'You see all of your company’s tickets; employees see only their own.',
        'Changing your own username signs you out.',
      ],
    },
  },
];
