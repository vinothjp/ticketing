import type { HelpEntry } from './types';

/** Help for Projects, Communications, Gallery and the dashboards. */
export const PROJECT_HELP: HelpEntry[] = [
  // ---- Dashboards ----
  {
    path: '/dashboard',
    guide: (a) => ({
      title: 'Dashboard',
      intro: 'Your tickets, tasks, change requests and projects at a glance.',
      steps: [
        'Use the filters at the top — ' + (a === 'admin' ? 'agent, ' : '') + 'customer, period and product — to narrow every tile.',
        'Tiles are grouped into **Tickets**, **Tasks**, **Change Requests** and **Projects**. Click a tile to open that list, already filtered.',
        'The ticket queue and task lists show the first few — **Show all** expands them.',
      ],
      notes: ['The period filter applies to tickets and ticket tasks; project tiles always show the current state.'],
    }),
  },
  {
    path: '/dashboard/itsm-1',
    guide: {
      title: 'IT Service Management Dashboard',
      intro: 'Performance across tickets, changes and projects, for managers.',
      steps: [
        'Pick the date range and department at the top.',
        'Switch between the tabs to see each area’s figures and charts.',
      ],
    },
  },
  {
    path: '/dashboard/itsm-2',
    guide: {
      title: 'IT Service Management Dashboard',
      intro: 'Performance across tickets, changes and projects, for managers.',
      steps: [
        'Pick the date range, customer and department at the top.',
        'Switch between the tabs to see each area’s figures and charts.',
      ],
    },
  },

  // ---- Projects ----
  {
    path: '/projects/new',
    guide: {
      title: 'New Project',
      intro: 'Set up a project. Only the name is required.',
      steps: [
        'Give it a name, key and priority.',
        'Pick the client, project manager, dates and budget if you know them.',
        'Choose a **project template** to start with its milestones and tasks already laid out.',
        'Create it, then plan the work on its **Tasks** tab.',
      ],
    },
  },
  {
    path: '/projects/analytics',
    guide: {
      title: 'Project Health',
      intro: 'Revenue, cost, profit and health across all projects.',
      steps: [
        'The cards at the top total the portfolio.',
        'Each project is rated **On track**, **At risk** or **Off track** by its overdue tasks.',
        'Click a project to open it.',
      ],
      notes: ['Any overdue open task makes a project At risk; three or more make it Off track.'],
    },
  },
  {
    path: '/projects/:id',
    guide: {
      title: 'Project',
      intro: 'Everything about one project, tab by tab.',
      steps: [
        '**Overview**: progress, health and key dates.',
        '**Tasks**: the work breakdown (WBS) — phases, milestones and tasks, as a list, board or Gantt chart. Click a task to open it.',
        '**Sprints**: plan work items into sprints.',
        '**Resources** and **Timesheet**: who works on the project and the hours they logged.',
        '**Financials**: budget, invoices and expenses.',
        '**Calendar**, **Register** (risks and issues), **Meetings**, **Documents** and **Tickets** linked to the project; **Settings** for its details.',
      ],
      notes: [
        'A summary item’s status comes from its children — it can’t be set by hand.',
        'The task window is a draft: changes save only on **Save & close**.',
        'Projects are never deleted — an Admin deactivates one instead.',
      ],
    },
  },
  {
    path: '/projects',
    guide: {
      title: 'Projects',
      intro: 'Every project, with its status, health and progress.',
      steps: [
        'Search, and filter by status, active and health.',
        'Click a project to open it. **New Project** creates one; **Analytics** shows portfolio health.',
      ],
      notes: [
        'Health: **On track**, **At risk** (an overdue task), **Off track** (three or more overdue).',
        'An Admin can deactivate a project from its status pill.',
      ],
    },
  },
  {
    path: '/admin/project-templates/new',
    guide: {
      title: 'New Project Template',
      intro: 'A reusable outline of milestones and tasks, for starting projects quickly.',
      steps: [
        'Name the template and describe it.',
        'Add the milestones, then the tasks under each, in order.',
        'Save. It is offered when creating a project.',
      ],
      notes: ['Milestone names must be unique within a template.'],
    },
  },
  {
    path: '/admin/project-templates/:id',
    guide: {
      title: 'Edit Project Template',
      intro: 'Change a reusable outline of milestones and tasks.',
      steps: ['Edit the name, milestones and tasks, then save.'],
      notes: ['Projects already created from it are not changed.'],
    },
  },
  {
    path: '/admin/project-templates',
    guide: {
      title: 'Project Templates',
      intro: 'Reusable outlines (WBS) of milestones and tasks for new projects.',
      steps: ['Click a template to edit it.', '**New template** creates one.'],
    },
  },

  // ---- Communications ----
  {
    path: '/communications/new',
    guide: {
      title: 'New Communication',
      intro: 'Write an announcement or newsletter for every employee.',
      steps: [
        'Pick the kind, write the subject and the message (a blank line starts a new paragraph).',
        'Attach gallery albums to include their photos.',
        '**Send now**, **Schedule** it for later, or save it as a draft.',
      ],
      notes: ['It goes to every active employee, by email and as a bell in the app.'],
    },
  },
  {
    path: '/communications/:id/edit',
    guide: {
      title: 'Edit Communication',
      intro: 'Change a draft or scheduled communication before it goes out.',
      steps: ['Edit the subject, message and albums.', 'Send now, reschedule, or save.'],
      notes: ['A sent communication can’t be edited.'],
    },
  },
  {
    path: '/communications/:id',
    guide: (a) => ({
      title: 'Communication',
      intro: 'An announcement or newsletter sent to employees.',
      steps: [
        'Read the message and its photos.',
        ...(a === 'admin' ? ['See who it was delivered to, and **Retry failed** for any email that didn’t go.'] : []),
      ],
    }),
  },
  {
    path: '/communications',
    guide: (a) => ({
      title: 'Communications',
      intro: 'Announcements and the monthly newsletter, sent to every employee.',
      steps: [
        'Search, and filter by kind or status.',
        'Click one to read it.',
        ...(a === 'admin' ? ['**New communication** writes one. **Suggested** lists announcements prompted by project events (a project created, a milestone approved, a project completed).'] : []),
      ],
    }),
  },

  // ---- Gallery ----
  {
    path: '/gallery/:id',
    guide: (a) => ({
      title: 'Album',
      intro: 'Photos from one event.',
      steps: [
        'Click a photo to view it large; use the arrows to move between photos.',
        ...(a === 'admin' ? ['**Add photos** uploads up to 10 at a time. Edit captions or delete photos from each one.'] : []),
      ],
      notes: a === 'admin' ? ['Photos are shrunk to 1 MB or less and their location data is removed.'] : [],
    }),
  },
  {
    path: '/gallery',
    guide: (a) => ({
      title: 'Gallery',
      intro: 'Photos of project initiatives, client achievements, UAT sign-offs and awards.',
      steps: [
        'Search, or filter by category.',
        'Click an album to see its photos.',
        ...(a === 'admin' ? ['**New album** creates one.'] : []),
      ],
    }),
  },
];
