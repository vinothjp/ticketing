import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The Change Request list's import sheet — the New Change Request form's
 * fields, one row per CR. Template and import only (the list's Export writes
 * its own, wider sheet).
 */
export const CR_IMPORT_COLUMNS: SheetColumn[] = [
  { header: 'Customer name', aliases: ['client'], width: 28, note: 'Required. The client\'s company code or name.' },
  { header: 'Product', width: 24, note: 'Required. One of that client\'s products with CR applicable.' },
  { header: 'Priority', width: 12, note: 'Optional. A value of the ticket Priority list, e.g. High.' },
  { header: 'Title', width: 36, note: 'Required.' },
  { header: 'Description', width: 50, note: 'Required.' },
];

export const CR_IMPORT_NOTES = [
  'Fill one row per change request. The first row must stay as the headers.',
  'Every row adds a new change request, exactly as the New Change Request form does — it starts at Submission with the next CR number.',
  'The client\'s contract rules apply as on the form: CR applicable must be on for that product and the month\'s CR limit not used up.',
];
