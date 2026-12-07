/**
 * The shape of an editable email (client request: every system email is a
 * template an Admin can edit on the Email Configuration screen). It fills the
 * one letter layout every email has (`lib/letter-email.ts` `renderLetter`) —
 * the layout itself is fixed; only these words and the details rows change.
 *
 * Text fields may hold `{{placeholders}}` (`fillPlaceholders`): a placeholder
 * the sender does not supply renders empty, and a section whose body comes out
 * empty is left out of the email, as before.
 */
export interface EmailFieldRef {
  /** A key of the domain's field catalog (e.g. `crNumber`), or `text` for a row of its own words. */
  key: string;
  /** The row's label in the details table. */
  label: string;
  /** A `text` row's value — words and `{{placeholders}}`; a row that comes out empty is left out. */
  value?: string;
}

/** A row that carries its own text rather than one of the catalog's facts. */
export const TEXT_ROW = 'text';

export interface EmailSection {
  title: string;
  body: string;
}

export interface EmailTemplateContent {
  subject: string;
  intro: string;
  /** The details table's heading ("Change Request Details"); none = no table. */
  tableHeading?: string | null;
  fields: EmailFieldRef[];
  sections: EmailSection[];
  outro?: string | null;
  thanks?: string | null;
  /** Default "Best Regards". */
  signOff?: string | null;
  /** "View Change Request: <url>"; none = no link line. */
  linkLabel?: string | null;
}

/** Wording per audience — who reads it decides which one applies. */
export type Audience = 'client' | 'agent' | 'staff';
export type AudienceDefaults = Partial<Record<Audience, EmailTemplateContent>>;

/** A row a domain can show in the details table. */
export interface EmailFieldDef {
  key: string;
  label: string;
}

/** A `{{placeholder}}` a domain's emails can use, with what it holds. */
export interface PlaceholderDef {
  key: string;
  hint: string;
}

/**
 * Fill a template's text:
 *  - `{{name}}` → its value; anything the sender did not supply renders empty;
 *  - `{{name|words}}` → its value, or `words` when it has none;
 *  - `{{#name}}…{{/name}}` → the inside only when `name` has a value;
 *    `{{^name}}…{{/name}}` → the inside only when it has none.
 */
export function fillPlaceholders(text: string | null | undefined, vars: Record<string, string | null | undefined>) {
  const has = (k: string) => !!vars[k]?.toString().trim();
  let out = text ?? '';
  // Sections first (innermost wins on repeat), so their insides fill below.
  for (let i = 0; i < 5; i++) {
    const next = out.replace(/\{\{([#^])\s*([a-zA-Z]\w*)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/g,
      (_m, kind: string, k: string, inner: string) => ((kind === '#') === has(k) ? inner : ''));
    if (next === out) break;
    out = next;
  }
  return out.replace(/\{\{\s*([a-zA-Z]\w*)\s*(?:\|([^}]*))?\}\}/g,
    (_m, k: string, fallback?: string) => (has(k) ? String(vars[k]) : fallback ?? ''));
}
