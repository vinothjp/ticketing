/**
 * Marketing staff (client request) don't check in: their attendance is written
 * by their Travel & Client Visits trips — the day's first trip start is the
 * check-in, its last trip end the check-out — with their Employee Master photo.
 * "Marketing" is a value of the employeeDepartment option list, matched ignoring
 * case and surrounding spaces. Own file so Attendance and Travel share it
 * without importing each other.
 */
export const MARKETING_DEPARTMENT = 'Marketing';
export const isMarketingDepartment = (department?: string | null) =>
  (department ?? '').trim().toLowerCase() === MARKETING_DEPARTMENT.toLowerCase();

/** `Attendance.source` for a day written by trips. */
export const TRIP_SOURCE = 'TRIP';
