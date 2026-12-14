import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The ticket list's import sheet — the New Ticket form's fields, one row per
 * ticket. Template and import only (the list's Export writes its own sheet).
 */
export const TICKET_IMPORT_COLUMNS: SheetColumn[] = [
  { header: 'Template', width: 22, note: 'Optional. The ticket template\'s name. Blank = the default template.' },
  { header: 'Client', width: 28, note: 'The client\'s company code or name. Blank = an internal ticket.' },
  { header: 'Product', width: 22, note: 'Required. The product\'s name or code — for a client, one of their products.' },
  { header: 'Module', width: 20, note: 'Optional. A module of that product.' },
  { header: 'Issue type', width: 14, note: 'Technical, Functional or Other — only when the template carries Issue type.' },
  { header: 'Priority', width: 12, note: 'A value of the Priority list, e.g. High.' },
  { header: 'Subject', width: 36, note: 'Required when the template makes it required.' },
  { header: 'Description', width: 50, note: 'Required when the template makes it required.' },
  { header: 'Category', width: 18, note: 'A value of the Ticket Category list.' },
  { header: 'Sub category', width: 18, note: 'A value of the Ticket Sub Category list.' },
  { header: 'Department', width: 18, note: 'A value of the Department list.' },
  { header: 'Requester name', width: 22, note: 'Blank on a staff ticket = you, the importer.' },
  { header: 'Requester email', width: 26, note: 'Optional.' },
  { header: 'Requester contact', width: 18, note: 'Optional.' },
  { header: 'Assigned agent', width: 22, note: 'Optional. An active staff member\'s full name, employee ID or username.' },
];

export const TICKET_IMPORT_NOTES = [
  'Fill one row per ticket. The first row must stay as the headers.',
  'Every row adds a new ticket, exactly as the New Ticket form does when an Admin raises it — the next ticket number, the template\'s required fields and the client\'s products all apply.',
  'Template fields not listed here (custom fields) can\'t be imported; a template that requires one refuses the row.',
];
