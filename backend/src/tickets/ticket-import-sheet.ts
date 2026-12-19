import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The ticket list's import sheet — SSP's own "Ticket Pending Report" columns,
 * in its order (client request), so the open tickets of the old system import
 * as SSP exports them. Each ticket is still added through the ordinary create,
 * as the importing Admin. The report's two aging columns are ignored. Template
 * and import only (the list's Export writes its own sheet).
 */
export const TICKET_IMPORT_COLUMNS: SheetColumn[] = [
  { header: 'Customer', aliases: ['Client'], width: 40, note: 'Required. The client as SSP names it — matched by the company code at the start of the ticket number when the names agree, else by name.' },
  { header: 'Ticket No', aliases: ['Ticket number'], width: 16, note: 'Required. SSP\'s ticket number, kept as the ticket\'s number here. Numbers starting TCK- are kept for this system\'s own tickets.' },
  { header: 'Ticket Date', aliases: ['Ticket date'], width: 14, note: 'Required. The day it was raised (dd-mm-yyyy). Not in the future.' },
  { header: 'Committed Date', width: 16, note: 'Optional. Becomes the ticket\'s due date (end of that day).' },
  { header: 'Ticket Status', aliases: ['Status'], width: 16, note: 'Required. A ticket status, e.g. Assigned, In Progress, On Hold (SSP\'s WIP, Hold and ReOpen are read too). Resolved (SSP\'s Solution Provided) comes in resolved from the day of import; Closed, Rejected and Duplicate can\'t be imported.' },
  { header: 'Employee', aliases: ['Assigned agent'], width: 26, note: 'Optional. The assigned agent — an active staff member\'s full name, employee ID or username. One that matches nobody is left unassigned (noted).' },
  { header: 'Product', width: 18, note: 'Required. The product\'s name or code (case, spaces and punctuation ignored).' },
  { header: 'Module', width: 26, note: 'Optional. A module of that product. One that matches none is left blank (noted). SSP repeats a ticket once per module; a ticket here holds the first that matches.' },
  { header: 'Ticket Description', aliases: ['Description'], width: 80, note: 'The ticket\'s description; its first line is also the subject.' },
];

export const TICKET_IMPORT_NOTES = [
  'One row per ticket — or per ticket and module, as SSP\'s Ticket Pending Report has it: rows with the same Ticket No become one ticket.',
  'Every ticket is added exactly as the New Ticket form does when an Admin raises it, on the default ticket template.',
  'A Ticket No already used here is refused, so importing the same file again adds nothing twice.',
  'Imported tickets are announced to nobody: no email and no bell goes out for them.',
];
