import { SheetColumn, dateTimeCell } from '../lib/spreadsheet';

/** One row of the customer's TR Review export, as their screen shows it. */
export interface TrSheetRow {
  trNumber: string | null;
  source: string;
  sourceNumber: string;
  taskCode: string;
  task: string;
  description: string | null;
  agent: string | null;
  product: string | null;
  deployment: string | null;
  trType: string | null;
  status: string;
  statusChangedAt: Date | string | null;
  createdAt: Date | string | null;
}

const DEPLOYMENT_LABELS: Record<string, string> = {
  PRIVATE_CLOUD: 'Private Cloud', PUBLIC_CLOUD: 'Public Cloud', ON_PREMISES: 'On-Premises', ECC: 'ECC',
};
const TR_TYPE_LABELS: Record<string, string> = { WORKBENCH: 'Workbench', CUSTOMIZING: 'Customizing' };

/** The TR Review export's columns (export only — TRs are added on their task). */
export const TR_SHEET_COLUMNS: SheetColumn<TrSheetRow>[] = [
  { header: 'TR No', width: 16, value: (r) => r.trNumber ?? '' },
  { header: 'Source', width: 16, value: (r) => r.source },
  { header: 'Ticket / CR No', width: 18, value: (r) => r.sourceNumber },
  { header: 'Task No', width: 10, value: (r) => r.taskCode },
  { header: 'Task', width: 40, value: (r) => r.task },
  { header: 'TR Description', width: 40, value: (r) => r.description ?? '' },
  { header: 'Agent', width: 24, value: (r) => r.agent ?? '' },
  { header: 'Product', width: 18, value: (r) => r.product ?? '' },
  { header: 'Deployment', width: 16, value: (r) => (r.deployment ? DEPLOYMENT_LABELS[r.deployment] ?? r.deployment : '') },
  { header: 'Type', width: 14, value: (r) => (r.trType ? TR_TYPE_LABELS[r.trType] ?? r.trType : '') },
  { header: 'Status', width: 30, value: (r) => r.status },
  { header: 'Status Changed', width: 18, value: (r) => dateTimeCell(r.statusChangedAt) },
  { header: 'Created', width: 18, value: (r) => dateTimeCell(r.createdAt) },
];

/** One row of the provider's TR Review export — the screen's own columns, "TR pending" rows included. */
export interface TrStaffSheetRow extends TrSheetRow {
  client: string | null;
  consultant: string | null;
  basis: string | null;
}

/** The provider's TR Review export (client request): what their grid shows. */
export const TR_STAFF_SHEET_COLUMNS: SheetColumn<TrStaffSheetRow>[] = [
  { header: 'TR No', width: 16, value: (r) => r.trNumber ?? '' },
  { header: 'Source', width: 16, value: (r) => r.source },
  { header: 'Ticket / CR No', width: 18, value: (r) => r.sourceNumber },
  { header: 'Task No', width: 10, value: (r) => r.taskCode },
  { header: 'Task', width: 40, value: (r) => r.task },
  { header: 'TR Description', width: 40, value: (r) => r.description ?? '' },
  { header: 'Client', width: 28, value: (r) => r.client ?? '' },
  { header: 'Product', width: 18, value: (r) => r.product ?? '' },
  { header: 'Deployment', width: 16, value: (r) => (r.deployment ? DEPLOYMENT_LABELS[r.deployment] ?? r.deployment : '') },
  { header: 'Consultant', width: 24, value: (r) => r.consultant ?? '' },
  { header: 'Basis', width: 24, value: (r) => r.basis ?? '' },
  { header: 'Type', width: 14, value: (r) => (r.trType ? TR_TYPE_LABELS[r.trType] ?? r.trType : '') },
  { header: 'Status', width: 30, value: (r) => r.status },
  { header: 'Status Changed', width: 18, value: (r) => dateTimeCell(r.statusChangedAt) },
  { header: 'Created', width: 18, value: (r) => dateTimeCell(r.createdAt) },
];
