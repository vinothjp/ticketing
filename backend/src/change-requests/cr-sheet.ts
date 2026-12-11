import { SheetColumn, dateCell } from '../lib/spreadsheet';

/**
 * One change request as the list export writes it (client request). Assembled
 * in `ChangeRequestsService.exportSheet`: status and priority are the tenant's
 * own labels, the stage is the one the viewer sees (Commercial reads Planning
 * to non-Admins), and the amount is blank for anyone but an Admin.
 */
export interface CrSheetRow {
  crNumber: string;
  title: string;
  client: string;
  productName?: string | null;
  priority: string;
  billing: string;
  stage: string;
  status: string;
  fsdAgentName?: string | null;
  functionalAgentName?: string | null;
  requiredByDate?: Date | string | null;
  agreedDeliveryDate?: Date | string | null;
  amount?: number | null;
  createdByName?: string | null;
  createdAt: Date | string;
}

const text = (key: keyof CrSheetRow) => (r: CrSheetRow) => (r[key] as string | null) ?? '';

/** Export only — a CR is raised on its own form, never from a sheet row. */
export const CR_COLUMNS: SheetColumn<CrSheetRow>[] = [
  { header: 'CR no', value: text('crNumber'), width: 14 },
  { header: 'Title', value: text('title'), width: 40 },
  { header: 'Client', value: text('client'), width: 24 },
  { header: 'Product', value: text('productName'), width: 22 },
  { header: 'Priority', value: text('priority'), width: 12 },
  { header: 'Type', value: text('billing'), width: 12 },
  { header: 'Stage', value: text('stage'), width: 16 },
  { header: 'Status', value: text('status'), width: 16 },
  { header: 'FSD approval agent', value: text('fsdAgentName'), width: 22 },
  { header: 'Functional agent', value: text('functionalAgentName'), width: 22 },
  { header: 'Required by', value: (r) => dateCell(r.requiredByDate), width: 14 },
  { header: 'Agreed delivery date', value: (r) => dateCell(r.agreedDeliveryDate), width: 18 },
  { header: 'Commercial amount', value: (r) => (r.amount == null ? '' : Number(r.amount.toFixed(2))), width: 18 },
  { header: 'Created by', value: text('createdByName'), width: 20 },
  { header: 'Created on', value: (r) => dateCell(r.createdAt), width: 14 },
];
