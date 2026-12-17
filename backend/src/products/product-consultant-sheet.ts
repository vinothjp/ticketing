import type { SheetColumn } from '../lib/spreadsheet';

/**
 * The Products screen's consultants as a sheet: one row per product, or per
 * module for a product that assigns consultants per module. The Client
 * consultants import also adds the people it names to these lists.
 */
export interface ProductConsultantSheetRow {
  product: string;
  module: string;
  technical: string;
  functional: string;
  others: string;
}

export const PRODUCT_CONSULTANT_COLUMNS: SheetColumn<ProductConsultantSheetRow>[] = [
  { header: 'Product', width: 24, value: (r) => r.product, note: 'Required. The product\'s name or code, as on the Products screen.' },
  {
    header: 'Module', width: 22, value: (r) => r.module,
    note: 'The module, for a product that assigns consultants per module. Blank for a whole product.',
  },
  {
    header: 'Technical', width: 34, value: (r) => r.technical,
    note: 'Names separated by commas — full name, employee ID or username. The first is the primary.',
  },
  {
    // A sheet that lists consultants without a type reads them as Functional (client request).
    header: 'Functional', aliases: ['consultants', 'consultant', 'consultant name', 'consultant names'], width: 34,
    value: (r) => r.functional, note: 'As Technical. Names in a column with no type ("Consultants") are read as Functional.',
  },
  { header: 'Others', width: 34, value: (r) => r.others, note: 'As Technical.' },
];

export const PRODUCT_CONSULTANT_IMPORT_NOTES = [
  'Fill one row per product, or per module for a product that assigns consultants per module. The first row must stay as the headers.',
  'The Client consultants import adds anyone it names to these lists too, so this sheet is for setting a product\'s own list directly.',
  'A filled Technical / Functional / Others cell replaces that list with exactly the names given, in that order — the first is the primary (or the one marked "(primary)"). A blank cell leaves the list as it is.',
  'A name that can\'t be matched (unknown, inactive or a shared name) is skipped and listed; the rest of the cell still saves. If no name in a cell matches, that cell is left as it was.',
  'The Export is in this shape — edit it and import it back.',
];
