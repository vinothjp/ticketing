import { isCustomerSide, type HelpEntry } from './types';

/** Help for the Knowledge Base screens. */
export const KNOWLEDGE_HELP: HelpEntry[] = [
  {
    path: '/knowledge-base/new',
    guide: {
      title: 'New Article',
      intro: 'Write a help article — a known problem and its fix, a how-to, or a reference note — for your team or your customers.',
      steps: [
        '**Basics**: give it a clear **Title** (similar existing articles are listed as you type, so you don’t write one twice), the module and a short subject.',
        '**Classification**: pick the article type, category and sub-category, so people can find it by browsing.',
        '**Ownership & visibility**: name the knowledge owner, set the published and expiry dates, choose **Visibility** (internal only, or visible to customers) and the **Status**.',
        '**Content**: describe the problem, the resolution, the cause and how to prevent it.',
        'Add **Keywords** people would search for, any **Attachments** and **URL references**, then save.',
      ],
      notes: [
        'Only **Published** articles visible to customers are shown to customers. A draft is seen by staff only.',
        'An article past its expiry date should be reviewed and updated.',
      ],
    },
  },
  {
    path: '/knowledge-base/:id/edit',
    guide: {
      title: 'Edit Article',
      intro: 'Update an existing help article.',
      steps: [
        'Change whatever needs correcting — basics, classification, ownership, content, keywords or attachments.',
        'Switch **Status** to publish or unpublish it, and **Visibility** to show or hide it from customers.',
        'Save. Use **Knowledge Base** at the top to go back to the list as you left it.',
      ],
      notes: ['Keep the resolution steps current — agents and customers follow them as written.'],
    },
  },
  {
    path: '/knowledge-base/:id',
    guide: (a) => ({
      title: 'Article',
      intro: 'A help article: the problem, how to fix it, and why it happens.',
      steps: [
        'Read the problem description and the resolution steps.',
        'Check the category, version and dates at the top to see how current it is.',
        'Open any attachments or reference links at the bottom.',
        ...(isCustomerSide(a) ? [] : ['**Edit** changes the article; the bin deletes it.']),
      ],
      notes: isCustomerSide(a)
        ? ['If the article doesn’t solve your problem, raise a ticket.']
        : ['**Internal** articles are never shown to customers; **Customer-visible** ones are, once published.'],
    }),
  },
  {
    path: '/knowledge-base',
    guide: (a) =>
      isCustomerSide(a)
        ? {
            title: 'Knowledge Base',
            intro: 'Answers to common questions and known problems, written by the support team.',
            steps: [
              'Search by keyword, or pick a category.',
              'Click an article to read the fix.',
              'Still stuck? Raise a ticket with the **+** in the top bar.',
            ],
          }
        : {
            title: 'Knowledge Base',
            intro: 'Help articles for your team and your customers — known problems with their fixes, how-tos and reference notes.',
            steps: [
              'Search by keyword, or pick a category to browse.',
              'Click an article to read it.',
              '**New article** writes one.',
            ],
            notes: [
              'Before resolving a ticket, check here — the fix may already be written up.',
              'Drafts and internal articles are seen by staff only.',
            ],
          },
  },
];
