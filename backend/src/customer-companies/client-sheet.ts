import { SheetColumn, dateCell } from '../lib/spreadsheet';
import { CLIENT_TYPE_LABELS, type ClientType } from './client-type';

/** One client as the export writes it — the row `list()` already builds. */
export interface ClientSheetRow {
  name: string;
  companyCode?: string | null;
  code?: string | null;
  contactPerson?: string | null;
  contactEmail?: string | null;
  contactNumber?: string | null;
  region?: string | null;
  accountManagerName?: string | null;
  /** The client's current customer admin's email — export only fills it. */
  customerAdminEmail?: string | null;
  maxContacts: number;
  status: string;
  clientType?: string | null;
  contractScope?: string | null;
  contactCount?: number;
  ticketCount?: number;
}

/** The two states the list screen colour-codes. */
export const CLIENT_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export const CLIENT_STATUS_LABELS: Record<string, string> = {
  ACTIVE: 'Active',
  INACTIVE: 'Inactive',
};

/**
 * The client list's columns — the export, the template and the import's header
 * matching, from one list.
 *
 * The only match key is `Company code` (typed, unique per tenant). Client names
 * and Short names may repeat across clients, so neither decides which client a
 * row updates; a row with a blank or new company code adds a client.
 *
 * The contract deliberately is not here. Its scope decides which support-hours
 * pool governs a client — switching it blanks the terms being entered and
 * moves what every ticket is charged against, which is why the client screen
 * guards it behind a confirmation. That is not a thing to change by pasting a
 * column, so scope is read-back only and the terms, PO and consultants stay on
 * the client's own screen.
 */
export const CLIENT_COLUMNS: SheetColumn<ClientSheetRow>[] = [
  {
    header: 'Client name', aliases: ['name', 'company', 'company name', 'customer list'], width: 28,
    value: (r) => r.name,
    note: 'Required. Names may repeat — the company code decides which client a row updates.',
  },
  {
    header: 'Company code', width: 16,
    value: (r) => r.companyCode ?? '',
    note: 'Optional, any letters or digits, unique within your organization. The match key: a company code already in use updates that client; a blank or new one adds a client.',
  },
  {
    header: 'Code', aliases: ['short name', 'client code'], width: 14,
    value: (r) => r.code ?? '',
    note: 'The client\'s Short name. Optional, and may repeat across clients — it never decides which client a row updates.',
  },
  {
    header: 'Contact person', aliases: ['contact', 'customeradmin name', 'customer admin name'], width: 22,
    value: (r) => r.contactPerson ?? '',
    note: 'Free text — the client\'s main contact. When Customer admin email is filled, this is also that admin\'s full name.',
  },
  {
    header: 'Contact email', aliases: ['email'], width: 26,
    value: (r) => r.contactEmail ?? '',
    note: 'Must be a valid email address.',
  },
  {
    header: 'Contact number', aliases: ['phone', 'contact phone', 'customeradmin mobilenumber', 'customer admin mobile'], width: 18,
    value: (r) => r.contactNumber ?? '',
    note: 'Free text.',
  },
  {
    // The export writes the current admin's email; posting it back is a no-op,
    // since the import leaves a client whose admin already has this email alone.
    header: 'Customer admin email', aliases: ['customeradmin email', 'admin email'], width: 28,
    value: (r) => r.customerAdminEmail ?? '',
    note: 'Optional. The client\'s customer admin: username and email this address, full name the Contact person, a temporary password generated. A client whose admin has a different email gets this one instead (the old admin is unlinked). The welcome email goes on import only when the Organization screen says so; otherwise send it from Send welcome emails on the Clients screen. A blank Contact email is filled with it.',
  },
  {
    header: 'Region', width: 18,
    value: (r) => r.region ?? '',
    note: 'Free text, e.g. Coimbatore. Blank keeps the current region.',
  },
  {
    header: 'Account manager', aliases: ['responsible', 'responsible person'], width: 22,
    value: (r) => r.accountManagerName ?? '',
    note: 'An active staff member\'s full name, employee ID, username or email; "none" clears it. Blank keeps the current one. One that can\'t be matched (unknown, inactive or a shared name) is left blank and listed — the rest of the row still saves.',
  },
  {
    header: 'Max contacts', aliases: ['contact limit'], width: 14,
    value: (r) => r.maxContacts,
    note: 'How many login users the client may create, 1 to 50. Blank keeps the current limit (5 on a new client).',
  },
  {
    header: 'Status', width: 12,
    value: (r) => CLIENT_STATUS_LABELS[r.status] ?? r.status,
    note: 'Active or Inactive. Blank keeps the current status (Active on a new client).',
  },

  // Importable for a NEW client only. An existing client's type changes on its
  // own screen (PUT :id/client-type, with its guards), so the importer refuses a
  // row that would change it rather than quietly ignoring the cell.
  {
    header: 'Client type', aliases: ['AMC or Implementation'], width: 16,
    value: (r) => CLIENT_TYPE_LABELS[(r.clientType ?? 'AMC') as ClientType] ?? 'AMC',
    note: 'AMC, Implementation, Integration or Job Work, for a new client — blank adds it as AMC. An existing client\'s type is changed on its own screen; a row that would change it is refused.',
  },

  // Read-back context — see the note above on why scope is not importable.
  {
    header: 'Contract scope', width: 22, exportOnly: true,
    value: (r) => ((r.clientType ?? 'AMC') !== 'AMC' ? '—' : r.contractScope === 'CUSTOMER' ? 'One customer contract' : 'Per product'),
  },
  { header: 'Contacts', width: 10, exportOnly: true, value: (r) => r.contactCount ?? 0 },
  { header: 'Tickets', width: 10, exportOnly: true, value: (r) => r.ticketCount ?? 0 },
];

export const CLIENT_IMPORT_NOTES = [
  'Fill one row per client. The first row must stay as the headers.',
  'A row whose Company code already exists updates that client; a row with a blank or new Company code adds a client.',
  'On an update, a blank cell leaves the stored value alone — clear a field on the client screen instead.',
  'Client type (AMC, Implementation, Integration or Job Work) is set when a client is added; blank adds it as AMC. To change an existing client\'s type, use its own screen.',
  'Contract terms and the purchase order are set on the client\'s own screen, not here — switching a client\'s contract scope moves which support-hours pool governs them. Products and consultants have their own imports (Client products, Client consultants).',
  'Customer admin email creates the client\'s customer admin, or replaces one with a different email. Their welcome email goes out on import only if the Organization screen\'s Send welcome emails on client import is on; otherwise use Send welcome emails on the Clients screen. Every other login is created by that admin.',
];

// ---- the export's other sheets ------------------------------------------------
//
// The client export carries two more sheets after Clients. The Clients import
// reads the first sheet only, which is why Clients stays first and keeps that
// round trip a no-op. Contracts is read-back only; Consultants is also what the
// Client consultants import reads (by its sheet name), so it can go back too.

/** One contract: a per-product AMC client has one per product, a shared contract one in all. */
export interface ContractSheetRow {
  clientName: string;
  product: string;
  coverage: string | null;        // 'WARRANTY' | 'AMC'
  hoursUnlimited: boolean;
  hours: number | null;
  hoursPeriod: string;             // 'FULL_AMC' | 'MONTHLY'
  visits: number | null;
  start: Date | null;
  end: Date | null;
  amount: number | null;
}

/** No dates = terms never entered (a product just assigned, or a scope switch that blanked them). */
const noTerms = (r: ContractSheetRow) => !r.start && !r.end;

/**
 * "Unlimited", "120 h / month", "40 h for the term" — or blank when none was set.
 * Blank, too, for a contract with no terms yet: its stored default reads as
 * Unlimited, which nobody agreed.
 */
const supportHoursText = (r: ContractSheetRow) =>
  noTerms(r) ? ''
    : r.hoursUnlimited ? 'Unlimited'
    : r.hours == null ? ''
      : r.hoursPeriod === 'MONTHLY' ? `${r.hours} h / month` : `${r.hours} h for the term`;

export const CONTRACT_COLUMNS: SheetColumn<ContractSheetRow>[] = [
  { header: 'Client name', width: 28, value: (r) => r.clientName },
  { header: 'Product', width: 30, value: (r) => r.product },
  {
    header: 'Terms', width: 16,
    value: (r) => (noTerms(r) ? '' : r.coverage === 'WARRANTY' ? 'Warranty (free)' : 'AMC (paid)'),
  },
  { header: 'Support hours', width: 20, value: supportHoursText },
  { header: 'Visits / month', width: 13, value: (r) => r.visits ?? '' },
  { header: 'Contract start', width: 14, value: (r) => dateCell(r.start) },
  { header: 'Contract end', width: 14, value: (r) => dateCell(r.end) },
  { header: 'Contract amount', width: 16, value: (r) => r.amount ?? '' },
];

/** One client × product × module, with its consultants per track. */
export interface ConsultantSheetRow {
  /** Company code, else the name — what the import matches the client on. */
  client: string;
  clientName: string;
  product: string;
  module: string;
  technical: string;
  functional: string;
  others: string;
  /**
   * Export only: technical assistance per category (value → cell), on the first
   * row of each client product — it is set per product, not per module.
   */
  ta?: Record<string, string>;
}

/** The export's technical-assistance columns, one per category (export only — the import ignores them). */
export const techAssistanceColumns = (categories: { value: string; label: string }[]): SheetColumn<ConsultantSheetRow>[] =>
  categories.map((c) => ({ header: `TA: ${c.label}`, width: 26, exportOnly: true, value: (r) => r.ta?.[c.value] ?? '' }));

/** The Product cell that means the client's Default consultants. */
export const DEFAULT_CONSULTANTS_PRODUCT = 'All products (default)';
/** What a module cell reads on a whole-product row and on a default row; both mean "no module". */
export const NO_MODULE_CELLS = ['all modules', '—', '-'];
/** The marker the export puts after a cell's primary; the import strips it. */
export const PRIMARY_MARK = /\s*\(primary\)\s*$/i;

/**
 * The export's Consultants sheet and the Clients screen's "Client consultants"
 * import, from one list — so the sheet exported can be edited and posted back
 * (the import reads a sheet named Consultants when the workbook has one).
 */
export const CONSULTANT_COLUMNS: SheetColumn<ConsultantSheetRow>[] = [
  {
    header: 'Client', aliases: ['company code'], width: 14, value: (r) => r.client,
    note: 'Required. The client\'s Company code (surest) or its exact name.',
  },
  { header: 'Client name', width: 28, exportOnly: true, value: (r) => r.clientName },
  {
    header: 'Product', width: 24, value: (r) => r.product,
    note: `Required. The product\'s name or code, already assigned to the client — or "${DEFAULT_CONSULTANTS_PRODUCT}" for the client\'s Default consultants.`,
  },
  {
    header: 'Module', width: 20, value: (r) => r.module,
    note: 'The module, for a product that assigns consultants per module. Blank (or "All modules") for a whole-product product and for the default row.',
  },
  {
    header: 'Technical', width: 28, value: (r) => r.technical,
    note: 'Names separated by commas — full name, employee ID or username. The first is the primary.',
  },
  {
    // A sheet that lists consultants without a type (one "Consultants" column)
    // reads them as Functional (client request).
    header: 'Functional', aliases: ['consultants', 'consultant', 'consultant name', 'consultant names'], width: 28,
    value: (r) => r.functional, note: 'As Technical. Names in a column with no type ("Consultants") are read as Functional.',
  },
  { header: 'Others', width: 28, value: (r) => r.others, note: 'As Technical.' },
];

export const CONSULTANT_IMPORT_NOTES = [
  'Fill one row per client, product and module. The first row must stay as the headers.',
  'Run the Client products import first: a product must already be on the client.',
  'A filled Technical / Functional / Others cell replaces that list with exactly the names given, in that order — the first is the primary (or the one marked "(primary)"). A blank cell leaves the list as it is.',
  'Any active staff member can be named. On a product row, someone not yet on that product\'s module / type on the Products screen is added there too.',
  'A name that can\'t be matched (unknown, inactive or a shared name) is skipped and listed; the rest of the cell still saves. If no name in a cell matches, that cell is left as it was.',
  'The client export\'s Consultants sheet is in this shape — edit it and import the whole file back.',
];
