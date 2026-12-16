import { useDateFormat } from '@/lib/dateFormat';

/** A ticket closed in the previous system (SSP), as the API returns it. */
export interface SspTicket {
  id: string;
  ticketNumber: string;
  ticketDate: string;
  committedDate: string | null;
  status: string;
  customerName: string;
  customerCompanyId: string | null;
  employeeName: string | null;
  employeeUserId: string | null;
  productName: string | null;
  moduleNames: string[];
  description: string;
  createdAt?: string;
  updatedAt?: string;
}

/**
 * SSP's dates are calendar days (a `date` column, sent as `…T00:00:00Z`).
 * Read the day off the string and build it locally, so no time zone moves it
 * to the day before — then format it in the tenant's date format.
 */
export function useSspDate() {
  const { fmtDate, fmtDateTime } = useDateFormat();
  const fmtDay = (iso: string | null | undefined) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? '');
    return m ? fmtDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : '—';
  };
  return { fmtDay, fmtDateTime };
}
