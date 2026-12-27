import { matchPath } from 'react-router-dom';
import type { HelpAudience, HelpEntry, HelpGuide } from './types';
import { TICKET_HELP } from './tickets';
import { KNOWLEDGE_HELP } from './knowledge';
import { CHANGE_REQUEST_HELP } from './changeRequests';
import { TRANSPORT_HELP } from './transports';
import { CLIENT_HELP } from './clients';
import { WORKSPACE_HELP } from './workspace';
import { PROJECT_HELP } from './projects';
import { ADMIN_HELP } from './admin';

export type { HelpAudience, HelpGuide } from './types';

/**
 * Every screen's help, in match order: a more specific path must come before a
 * looser one (`/tickets/new` before `/tickets/:id`). Add a screen's guide to its
 * area's file and list that file here.
 */
const ENTRIES: HelpEntry[] = [
  ...TICKET_HELP,
  ...KNOWLEDGE_HELP,
  ...CHANGE_REQUEST_HELP,
  ...TRANSPORT_HELP,
  ...CLIENT_HELP,
  ...WORKSPACE_HELP,
  ...PROJECT_HELP,
  ...ADMIN_HELP,
];

export function audienceOf(roles: string[] = []): HelpAudience {
  if (roles.includes('Admin')) return 'admin';
  if (roles.includes('Viewer') || roles.includes('Manager')) return 'staff';
  if (roles.includes('CustomerAdmin')) return 'customerAdmin';
  return 'customer';
}

/** The guide for this address and reader, or null when the screen has none. */
export function helpFor(pathname: string, audience: HelpAudience): HelpGuide | null {
  for (const e of ENTRIES) {
    if (!matchPath({ path: e.path, end: true }, pathname)) continue;
    return typeof e.guide === 'function' ? e.guide(audience) : e.guide;
  }
  return null;
}
