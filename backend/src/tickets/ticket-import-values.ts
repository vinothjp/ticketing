import { BadRequestException } from '@nestjs/common';
import { asText } from '../lib/spreadsheet';

/**
 * Reading the old-system cells of the ticket import (`importSheet`): its date
 * and its status. Kept apart from the service so the rules sit in one place.
 */

/** The old system's status words, read as this system's status labels. */
const STATUS_SYNONYMS: Record<string, string> = {
  wip: 'in progress',
  hold: 'on hold',
  reopen: 'reopened',
  'solution provided': 'resolved',
};

/**
 * A Ticket date cell → that day's midnight on the organization's clock. Read
 * day first (dd-mm-yyyy, dd/mm/yyyy), as an Excel date, or as yyyy-mm-dd.
 * A day still to come is refused.
 */
export function importTicketDate(v: unknown, timeZone: string): Date | null {
  const text = asText(v);
  if (!text) return null;
  let y: number, m: number, d: number;
  let hit: RegExpMatchArray | null;
  if (v instanceof Date) {
    // The reader builds an Excel date at local midnight: read its local day.
    [y, m, d] = [v.getFullYear(), v.getMonth() + 1, v.getDate()];
  } else if ((hit = text.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) {
    [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  } else if ((hit = text.match(/^(\d{4})-(\d{2})-(\d{2})/))) {
    [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  } else {
    throw new BadRequestException(`Ticket date: "${text}" is not a date — use dd-mm-yyyy`);
  }
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    throw new BadRequestException(`Ticket date: "${text}" is not a date — use dd-mm-yyyy`);
  }
  const at = zonedMidnight(y, m, d, timeZone);
  if (at.getTime() > Date.now()) throw new BadRequestException(`Ticket date: ${text} is in the future`);
  return at;
}

/** Midnight of a calendar day in an IANA time zone, as an instant. */
function zonedMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(guess));
  const part = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const seen = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'), part('second'));
  return new Date(guess - (seen - guess));
}

/** A Status cell's text, lower-cased, with the old system's words translated. */
export function importStatusLabel(text: string): string {
  const want = text.trim().toLowerCase();
  return STATUS_SYNONYMS[want] ?? want;
}
