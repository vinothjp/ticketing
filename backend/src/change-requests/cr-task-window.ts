import { BadRequestException } from '@nestjs/common';

/**
 * A CR task's due date falls inside the change's Implementation schedule
 * (client request): on or after the scheduled start, on or before the
 * scheduled end — whichever of the two is set. Compared by calendar day.
 */
const day = (d: Date) => d.toISOString().slice(0, 10);

export function dueOutsideWindow(due: Date | null, start: Date | null, end: Date | null) {
  if (!due) return false;
  return (!!start && day(due) < day(start)) || (!!end && day(due) > day(end));
}

export function windowText(start: Date | null, end: Date | null) {
  return start && end ? `between ${day(start)} and ${day(end)}` : start ? `on or after ${day(start)}` : `on or before ${day(end!)}`;
}

export function assertDueInWindow(due: Date | null, cr: { crStartDate: Date | null; crEndDate: Date | null }) {
  if (dueOutsideWindow(due, cr.crStartDate, cr.crEndDate)) {
    throw new BadRequestException(`A task's due date must fall within the scheduled dates — ${windowText(cr.crStartDate, cr.crEndDate)}`);
  }
}

/**
 * A sub-task falls inside its parent task too (client request): due on or
 * before the parent's due date, when the parent has one. And the other way
 * round: a parent's due date may not move before a sub-task's.
 */
export function assertWithinParent(due: Date | null, parentDue: Date | null | undefined) {
  if (due && parentDue && day(due) > day(parentDue)) {
    throw new BadRequestException(`A sub-task's due date must be on or before its main task's (${day(parentDue)})`);
  }
}

export function assertCoversChildren(due: Date | null, childDues: (Date | null)[]) {
  if (!due) return;
  const latest = childDues.filter((d): d is Date => !!d).sort((a, b) => b.getTime() - a.getTime())[0];
  if (latest && day(latest) > day(due)) {
    throw new BadRequestException(`A sub-task is due ${day(latest)} — the main task's due date can't be earlier than that`);
  }
}
