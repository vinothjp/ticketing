import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The client screen's "Import products" sheet — the Assign a product page's
 * fields, one row per product, for the one client the import is run on.
 * Template and import only: there is no export of it.
 */
export const CLIENT_PRODUCT_COLUMNS: SheetColumn[] = [
  { header: 'Product', width: 26, note: 'Required. The product\'s name or code, as on the Products screen.' },
  {
    header: 'Deployment model', width: 18,
    note: 'S/4HANA only, and required for it: Private Cloud, Public Cloud or On-Premises. Ignored for any other product.',
  },
  { header: 'Project manager', width: 22, note: 'Optional. An active staff member\'s full name, employee ID or username.' },
  {
    header: 'Coverage', width: 12,
    note: 'Warranty or AMC (blank = Warranty). Per-product AMC clients only; a shared contract or an Implementation client ignores the terms columns.',
  },
  { header: 'Start date', width: 14, note: 'Coverage start. Blank = today.' },
  { header: 'End date', width: 14, note: 'Coverage end. Blank = 12 months after the start.' },
  { header: 'Support hours', width: 14, note: 'A whole number of hours. Blank = Unlimited.' },
  { header: 'Visits / month', width: 14, note: 'A whole number. Blank = none set.' },
  { header: 'Contract amount', width: 16, note: 'AMC only. A number.' },
];

export const CLIENT_PRODUCT_IMPORT_NOTES = [
  'Fill one row per product. The first row must stay as the headers.',
  'A product the client does not have yet is assigned, exactly as on the Assign a product page.',
  'A product the client already has keeps its coverage terms — only its deployment model and project manager are updated. Change terms on the product\'s own screen.',
  'A project manager that can\'t be matched (unknown, inactive or a shared name) is left blank and listed; the rest of the row still saves.',
];
