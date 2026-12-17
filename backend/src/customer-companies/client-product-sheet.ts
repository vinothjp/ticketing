import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The Clients screen's "Client products" sheet — one row per client × product,
 * for every client at once. Template and import only: there is no export of it.
 * Terms are deliberately absent (client request): a new product takes the same
 * default terms the Assign a product page saves when nothing is typed.
 */
export const CLIENT_PRODUCT_COLUMNS: SheetColumn[] = [
  {
    header: 'Client', aliases: ['company code', 'client name'], width: 16,
    note: 'Required. The client\'s Company code (surest) or its exact name. A name two clients share is refused — use the code.',
  },
  { header: 'Product', width: 26, note: 'Required. The product\'s name or code, as on the Products screen.' },
  {
    header: 'Deployment model', aliases: ['type'], width: 18,
    note: 'S/4HANA only: Private Cloud, Public Cloud, On-Premises or ECC. Required while Technical Assistance is off, optional while it is on. Ignored for any other product.',
  },
  { header: 'Project manager', width: 22, note: 'Optional. An active staff member\'s full name, employee ID, username or email.' },
];

export const CLIENT_PRODUCT_IMPORT_NOTES = [
  'Fill one row per client and product. The first row must stay as the headers.',
  'A product the client does not have yet is assigned with the default terms — what the Assign a product page saves when nothing is typed: Warranty from today for 12 months, unlimited support hours, no visits. A shared-contract or Implementation client gets the product only. Enter real terms on the client\'s product screen.',
  'A newly assigned product gets the product\'s technical assistance categories, and the client\'s Auto-assign tickets is switched on.',
  'A product the client already has keeps its terms — only its deployment model and project manager are updated.',
  'An inactive client is refused. Assign products after making it active.',
  'A project manager that can\'t be matched (unknown, inactive or a shared name) is left blank and listed; the rest of the row still saves.',
];
