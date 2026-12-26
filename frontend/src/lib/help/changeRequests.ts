import type { HelpEntry } from './types';

/**
 * Help for the Change Request screens, both sides. The provider's stage pipeline
 * reads differently for an Admin (who sees the Commercial stage) and other staff.
 */
export const CHANGE_REQUEST_HELP: HelpEntry[] = [
  // ---- Provider side ----
  {
    path: '/change-requests/new',
    guide: {
      title: 'New Change Request',
      intro: 'Raise a change request on a customer’s behalf — a change to how their product works, beyond fixing a fault.',
      steps: [
        'Pick the **Customer name**, then the **Product** the change is on and its **Priority**.',
        'Write a clear **Title** and **Description** of what the customer wants changed.',
        'Attach any requirement documents, then create it.',
        'Open it and review it at **Submission** to start it moving.',
      ],
      notes: [
        'The customer’s contract must cover change requests, and the monthly limit must not be used up — otherwise it is refused.',
        'The product can’t be changed after the change request is created.',
      ],
    },
  },
  {
    path: '/change-requests/:id',
    guide: (a) =>
      a === 'admin'
        ? {
            title: 'Change Request',
            intro: 'Run a change request through its stages, from the customer’s request to closing it.',
            steps: [
              '**Submission**: choose **Commercial** or **Free**. For Commercial, send the charge to the customer; once they accept, name the **FSD approval agent** — the change request then moves to Planning.',
              '**Planning**: the FSD agent uploads the FSD (functional spec) and sends it to the customer; their approval moves it on.',
              '**Commercial** (Commercial only): send the amount and the agreed delivery date; once the customer approves, pick the **functional agent** and click **Save**.',
              '**Implementation**: set the schedule and estimated hours, add tasks (each completed with time booked) and write the UAT **Scenarios**, then **Save** to move on.',
              '**UAT**: the customer tests each scenario, raises defects, and clicks **UAT closure** once everything passes and every defect is fixed.',
              '**Release** (deployment date), **Review** (the customer writes their review — click **Acknowledge** to close).',
            ],
            notes: [
              '**Details ▾** in the header opens the change request’s own fields.',
              'Every approval keeps its full history: who sent it, the comments and the customer’s decision.',
              'Money and the Commercial stage are shown to Admins only; other staff see the change request at Planning.',
              'A stage locks once the change request moves past it.',
            ],
          }
        : {
            title: 'Change Request',
            intro: 'Work your part of a change request. What you can do depends on your role on it.',
            steps: [
              '**FSD approval agent**: at Planning, upload the FSD with an optional comment and send it to the customer for approval.',
              '**Functional agent**: from Implementation on, set the schedule and estimated hours, add tasks and UAT scenarios, assign defects, and **Save** each stage to move it on.',
              '**Task or defect assignee**: open your stage, move your task or defect on and log the time you spent.',
              'Use **Chat** to talk to the customer, **Documents** for the files and **Audit history** for everything that happened.',
            ],
            notes: [
              'A task can’t be Completed, and a defect can’t be Fixed, without time logged against it.',
              'Moving a completed task or a fixed defect back needs a reason.',
              'Implementation can’t be left while a task is still open.',
            ],
          },
  },
  {
    path: '/change-requests',
    guide: (a) => ({
      title: 'Change Request',
      intro: 'Every change request you can see — customer requests for changes to their product — and the stage each one is at.',
      steps: [
        'The tiles at the top count **Total**, **Open**, **Awaiting**, **Completed** and **Rejected / Cancelled** — click one to filter.',
        'Search, or filter by **Stage** and the month it was created.',
        'Click a change request to open it. Your filters are kept when you come back.',
        ...(a === 'admin' ? ['**New Change Request** raises one for a customer. **Export** downloads what the list shows.'] : ['**Export** downloads what the list shows.']),
      ],
      notes: [
        a === 'admin'
          ? 'You see every change request.'
          : 'You see a change request once it has been reviewed and you are one of its agents, or you hold a task or defect on it.',
      ],
    }),
  },

  // ---- Customer side ----
  {
    path: '/my-change-requests/new',
    guide: {
      title: 'New Change Request',
      intro: 'Ask your provider to change how your product works — a new report, a new field, a new process.',
      steps: [
        'Pick the **Product**, its **Priority** and, if you need it by a date, the **Required by date**.',
        'Write a clear **Title** and a **Description** of what you want and why.',
        'Attach a requirement document if you have one, then submit.',
        'The provider reviews it and tells you whether it is chargeable — you’ll be asked to accept the charge.',
      ],
      notes: ['Your contract must cover change requests, and there may be a monthly limit.'],
    },
  },
  {
    path: '/my-change-requests/:id',
    guide: {
      title: 'Change Request',
      intro: 'Follow your change request through its stages and give your decisions when asked.',
      steps: [
        'The stage pipeline at the top shows where it is. The open stage shows what is happening and anything waiting for you.',
        '**Submission**: accept or reject the charge (if it is chargeable).',
        '**Planning**: read the FSD (functional spec) and approve it, or reject it with a comment.',
        '**Commercial**: approve the amount and delivery date, or reject it.',
        '**UAT**: click **UAT kickoff**, mark each scenario **Pass** or **Fail**, raise defects for anything wrong, then click **UAT closure** once all pass.',
        '**Review**: write your review of the change — the provider acknowledges it and the change request closes.',
      ],
      notes: [
        'You can add a comment to every approval or rejection.',
        'Use **Chat** to talk to the team, **Documents** for the files and **Audit history** for everything that happened.',
      ],
    },
  },
  {
    path: '/my-change-requests',
    guide: {
      title: 'Change Request',
      intro: 'Raise a change request, and review and approve the ones in progress.',
      steps: [
        'The tiles at the top count your change requests by state — click one to filter.',
        'Search, or filter by stage and month.',
        'Click a change request to open it and see what is waiting for you.',
        '**New change request** raises one.',
      ],
      notes: ['A change request you raise shows as **With provider** until they review it.'],
    },
  },
];
