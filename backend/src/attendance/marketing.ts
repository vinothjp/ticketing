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

type SyncPrisma = {
  user: { findUnique(a: unknown): Promise<{ department: string | null; photoUrl: string | null } | null> };
  travelTrip: { findMany(a: unknown): Promise<TripForDay[]> };
  attendance: {
    findUnique(a: unknown): Promise<{ id: string; source: string | null; checkInAt: Date; checkOutAt: Date | null } | null>;
    create(a: unknown): Promise<{ id: string; checkInAt: Date; checkOutAt: Date | null }>;
    update(a: unknown): Promise<unknown>;
  };
};
type TripForDay = {
  startAt: Date; startPhoto: string; startLat: number; startLng: number; startAccuracy: number | null;
  endAt: Date | null; endPhoto: string | null; endLat: number | null; endLng: number | null; endAccuracy: number | null;
  facePhoto: string | null; faceDistance: number | null; faceStatus: string | null;
};

/**
 * A Marketing employee's day of attendance, from that day's trips (client
 * request): the first trip's start is the check-in, the latest trip end the
 * check-out. The first trip of the day carries the face check — while it waits
 * for an Admin (PENDING) or was rejected, the day has no attendance. A day they
 * checked in to by hand is left alone. Shared by Travel (on each trip) and
 * Attendance (when an Admin approves the face check).
 */
export async function syncMarketingDay(prisma: SyncPrisma, clientId: string, userId: string, day: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { department: true, photoUrl: true } });
  if (!isMarketingDepartment(user?.department)) return;
  const trips = await prisma.travelTrip.findMany({ where: { clientId, userId, travelDate: day }, orderBy: { startAt: 'asc' } });
  const first = trips[0];
  if (!first || first.faceStatus === 'PENDING' || first.faceStatus === 'REJECTED') return;
  const existing = await prisma.attendance.findUnique({ where: { userId_attendanceDate: { userId, attendanceDate: day } } });
  if (existing && existing.source !== TRIP_SOURCE) return;
  const record = existing ?? await prisma.attendance.create({
    data: {
      clientId, userId, attendanceDate: day, locationType: 'MARKETING', source: TRIP_SOURCE,
      checkInAt: first.startAt, checkInPhoto: first.facePhoto ?? user!.photoUrl ?? first.startPhoto,
      checkInLat: first.startLat, checkInLng: first.startLng, checkInAccuracy: first.startAccuracy,
      checkInFaceStatus: first.faceStatus, checkInFaceDistance: first.faceDistance,
    },
  });
  const last = trips.filter((t) => t.endAt).sort((a, b) => b.endAt!.getTime() - a.endAt!.getTime())[0];
  if (last && (!record.checkOutAt || last.endAt! > record.checkOutAt)) {
    await prisma.attendance.update({
      where: { id: record.id },
      data: {
        checkOutAt: last.endAt, checkOutPhoto: user!.photoUrl ?? last.endPhoto,
        checkOutLat: last.endLat, checkOutLng: last.endLng, checkOutAccuracy: last.endAccuracy,
        durationMinutes: Math.max(0, Math.round((last.endAt!.getTime() - record.checkInAt.getTime()) / 60000)),
      },
    });
  }
}
