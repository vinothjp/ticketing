import { existsSync } from 'fs';
import { join } from 'path';

/**
 * The client help guides (Word documents, the same ones published in the
 * Knowledge Base), attached to every welcome email a client admin is sent
 * (client request). They live in `backend/assets/help-guides`, which the
 * production image copies in (`Dockerfile.prod`). A guide missing from disk is
 * left off rather than failing the send — the email itself names them.
 */
const GUIDES = ['Tickets - Client Guide.docx', 'Change Requests - Client Guide.docx'];

export function clientHelpGuides(): { filename: string; path: string }[] {
  const dir = join(process.cwd(), 'assets', 'help-guides');
  return GUIDES
    .map((filename) => ({ filename, path: join(dir, filename) }))
    .filter((g) => existsSync(g.path));
}
