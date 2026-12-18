import { dateCell, type SheetColumn } from '../lib/spreadsheet';

/** One SSP closed ticket as the sheet reads it. */
export interface SspTicketSheetRow {
  customerName: string;
  ticketNumber: string;
  ticketDate: Date;
  committedDate: Date | null;
  status: string;
  employeeName: string | null;
  productName: string | null;
  moduleNames: string[];
  description: string;
}

/**
 * SSP's own "Ticket Closed Report" columns, in its order — so the client's file
 * imports as it is, and an export of this screen imports straight back. The
 * report's two aging columns are left out (days counted to the day it was run).
 * SSP lists a ticket once per module; the import merges those rows, and the
 * export writes the modules comma-separated in one cell.
 */
export const SSP_TICKET_COLUMNS: SheetColumn<SspTicketSheetRow>[] = [
  { header: 'Customer', width: 40, value: (r) => r.customerName, note: 'Required. The client as SSP named it; linked to our client by the company code at the start of the ticket number.' },
  { header: 'Ticket No', aliases: ['Ticket Number'], width: 16, value: (r) => r.ticketNumber, note: 'Required. SSP\'s ticket number, e.g. 124-0002-2324.' },
  { header: 'Ticket Date', width: 14, value: (r) => dateCell(r.ticketDate), note: 'Required. The day the ticket was raised in SSP.' },
  { header: 'Committed Date', width: 16, value: (r) => dateCell(r.committedDate), note: 'Optional.' },
  { header: 'Ticket Status', aliases: ['Status'], width: 14, value: (r) => r.status, note: 'Required: Closed or Rejected — only finished SSP tickets belong on this screen.' },
  { header: 'Employee', width: 26, value: (r) => r.employeeName, note: 'Optional. Who handled it in SSP; linked to a staff user when the name matches.' },
  { header: 'Product', width: 18, value: (r) => r.productName, note: 'Optional. As SSP named it.' },
  { header: 'Module', width: 26, value: (r) => r.moduleNames.join(', '), note: 'Optional. One per row (SSP repeats the ticket for each module) or several comma-separated.' },
  { header: 'Ticket Description', aliases: ['Description'], width: 80, value: (r) => r.description, note: 'Optional.' },
];

export const SSP_TICKET_INSTRUCTIONS = [
  'One row per ticket — or per ticket and module, as SSP\'s Ticket Closed Report has it; rows with the same Ticket No and Ticket Date become one ticket.',
  'Importing the same report again updates those tickets instead of adding them twice, and re-links clients and employees added since.',
  'Only finished tickets — Closed or Rejected (SSP\'s Ticket Closed and Ticket Rejected reports): a row with any other status is refused.',
];
