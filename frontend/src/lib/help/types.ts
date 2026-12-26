/**
 * Screen help (client request): one Help icon in the top bar opens a guide for
 * whichever screen is showing. The guides are hard-coded text, one per route,
 * and may differ by who is signed in.
 *
 * Text may mark words **bold**; nothing else is parsed.
 */

/** Who is reading — the guide may say different things to each. */
export type HelpAudience = 'admin' | 'staff' | 'customerAdmin' | 'customer';

export interface HelpGuide {
  title: string;
  /** One or two sentences: what this screen is for. */
  intro: string;
  /** "How to use" — numbered steps. */
  steps: string[];
  /** "Good to know" — rules that catch people out. */
  notes?: string[];
}

export interface HelpEntry {
  /** A React Router path pattern, e.g. `/tickets/:id`. */
  path: string;
  /** A fixed guide, or one chosen by audience (null = no help for that reader). */
  guide: HelpGuide | ((audience: HelpAudience) => HelpGuide | null);
}

export const isCustomerSide = (a: HelpAudience) => a === 'customer' || a === 'customerAdmin';
