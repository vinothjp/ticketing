/** One trip as the API returns it. */
export interface TravelTrip {
  id: string;
  userId: string;
  travelDate: string;
  vehicle: string;
  destinationType: DestinationType;
  customerCompanyId?: string | null;
  customerName?: string | null;
  startAt: string;
  startOdometer: number;
  startPhoto: string;
  startLat: number;
  startLng: number;
  endAt?: string | null;
  endOdometer?: number | null;
  endPhoto?: string | null;
  endLat?: number | null;
  endLng?: number | null;
  distanceKm?: number | null;
  toll: boolean;
  tollAmount?: number | null;
  tollReceipt?: string | null;
  /** A Marketing employee's first trip of the day: the face check (client request). */
  facePhoto?: string | null;
  faceStatus?: 'PASSED' | 'PENDING' | 'APPROVED' | 'REJECTED' | null;
  employeeName?: string | null;
  employeeId?: string | null;
}

export interface MyTravel {
  employee: { id: string; name: string; employeeId?: string | null; photoUrl?: string | null };
  today: string;
  open: TravelTrip | null;
  trips: TravelTrip[];
  vehicles: string[];
  /** A Marketing employee's first trip of the day needs their face photo (the face check). */
  faceRequired?: boolean;
}

export type DestinationType = 'CLIENT' | 'OFFICE' | 'HOME';
export const DESTINATIONS: { value: DestinationType; label: string }[] = [
  { value: 'CLIENT', label: 'Client' },
  { value: 'OFFICE', label: 'Office' },
  { value: 'HOME', label: 'Home' },
];

/** Where a trip went, as a person reads it: the client's name, else Office / Home. */
export const destinationText = (t: Pick<TravelTrip, 'destinationType' | 'customerName'>) =>
  t.destinationType === 'CLIENT' ? (t.customerName ?? 'Client') : t.destinationType === 'OFFICE' ? 'Office' : 'Home';

/** "1,234.5 km". */
export const kmText = (km?: number | null) =>
  km == null ? '—' : `${km.toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`;

/** An odometer reading: "45,210.4". */
export const readingText = (n?: number | null) => (n == null ? '—' : n.toLocaleString('en-IN', { maximumFractionDigits: 1 }));
