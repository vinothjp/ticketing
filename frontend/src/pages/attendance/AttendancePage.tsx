import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Building2, Calendar, Camera, Car, CircleDot, Clock, Download, LogIn, LogOut, MapPin, MapPinCheckInside, MessageSquare,
  RefreshCw, ScanFace, Timer, User, UserCheck, type LucideIcon,
} from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useDateFormat, formatWithPattern } from '@/lib/dateFormat';
import { assetUrl } from '@/lib/assetUrl';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Combobox } from '@/components/ui/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import CameraCapture from './CameraCapture';
import {
  LOCATION_LABEL, coordsText, dayDate, distanceText, durationText, mapUrl, readPosition, statusTone, DURATION_BANDS, durationBandMeta, DAY_STATUSES, DAY_STATUS_RULE, dayStatusMeta,
  type AttendanceRow, type LocationType, type MyAttendance, type Position, type FaceRefusal, type FaceRequestRow, faceRefusal,
} from './attendanceMeta';
import FaceCheckNotice from './FaceCheckNotice';
import FaceApprovals from './FaceApprovals';
import ScreenHelp from '@/components/ScreenHelp';

/**
 * Attendance / Field Visit (client request). Every internal staff member checks
 * in once and out once a day, each time with a live photo and their GPS
 * position; the location is Office, Customer visit (then the customer is
 * required) or Marketing. A customer visit is checked against the client's
 * locations: outside them check-in needs an Admin-approved exception and
 * check-out is refused; Office and Marketing are recorded only. A day not checked out is still
 * attendance: the employee gives the reason and the time they left, an Admin
 * approves. Admins see everyone, Managers their reportees; the duration is never
 * shown to the employee on their own days.
 */
export default function AttendancePage() {
  const { user } = useAuth();
  const isAdmin = !!user?.roles?.includes('Admin');
  const [params, setParams] = useSearchParams();

  const { data: team = [] } = useQuery<{ id: string; name: string; employeeId?: string | null }[]>({
    queryKey: ['attendance', 'team-members'],
    queryFn: async () => (await api.get('/api/attendance/team-members')).data,
  });
  const hasTeam = isAdmin || team.length > 0;
  const { data: pending = [] } = useQuery<AttendanceRow[]>({
    queryKey: ['attendance', 'missed'],
    queryFn: async () => (await api.get('/api/attendance/missed')).data,
    enabled: isAdmin,
  });
  const { data: exceptions = [] } = useQuery<AttendanceRow[]>({
    queryKey: ['attendance', 'exceptions'],
    queryFn: async () => (await api.get('/api/attendance/exceptions')).data,
    enabled: isAdmin,
  });
  const { data: faceRequests = [] } = useQuery<FaceRequestRow[]>({
    queryKey: ['attendance', 'face-requests'],
    queryFn: async () => (await api.get('/api/attendance/face-requests')).data,
    enabled: isAdmin,
  });

  const tab = params.get('tab') ?? 'mine';

  return (
    <div className="w-full space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <MapPinCheckInside className="size-6 text-muted-foreground" /> Attendance / Field Visit
        </h1>
        <p className="text-sm text-muted-foreground">Check in when you start work and check out when you finish — with a live photo and your location.</p>
      </div>
        <ScreenHelp />
      </div>

      <TodayCard />

      <Tabs value={tab} onValueChange={(v) => setParams((p) => { p.set('tab', v); return p; }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="mine">My attendance</TabsTrigger>
          {hasTeam && <TabsTrigger value="team">{isAdmin ? 'All employees' : 'My team'}</TabsTrigger>}
          {isAdmin && (
            <TabsTrigger value="missed">
              Missed check-outs{pending.length ? <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white">{pending.length}</span> : null}
            </TabsTrigger>
          )}
          {isAdmin && (
            <TabsTrigger value="exceptions">
              Location exceptions{exceptions.length ? <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white">{exceptions.length}</span> : null}
            </TabsTrigger>
          )}
          {isAdmin && (
            <TabsTrigger value="face">
              Face approvals{faceRequests.length ? <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white">{faceRequests.length}</span> : null}
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="mine" className="mt-4"><AttendanceTable scope="mine" /></TabsContent>
        {hasTeam && <TabsContent value="team" className="mt-4"><AttendanceTable scope="team" members={team} isAdmin={isAdmin} /></TabsContent>}
        {isAdmin && <TabsContent value="missed" className="mt-4"><MissedApprovals rows={pending} /></TabsContent>}
        {isAdmin && <TabsContent value="exceptions" className="mt-4"><ExceptionApprovals rows={exceptions} /></TabsContent>}
        {isAdmin && <TabsContent value="face" className="mt-4"><FaceApprovals rows={faceRequests} /></TabsContent>}
      </Tabs>
    </div>
  );
}

// ---- today ------------------------------------------------------------------------

function TodayCard() {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const { data: me, isLoading } = useQuery<MyAttendance>({
    queryKey: ['attendance', 'me'],
    queryFn: async () => (await api.get('/api/attendance/me')).data,
  });
  const record = me?.record ?? null;
  // A check-in an Admin rejected may be made again the same day.
  const rejected = record?.exceptionStatus === 'REJECTED';
  const step: 'in' | 'out' | 'done' = !record || rejected ? 'in' : record.checkOutAt ? 'done' : 'out';

  const [locationType, setLocationType] = useState<LocationType>('OFFICE');
  // The face check (client request): the last refused try, and the photo it was refused on —
  // the next try needs a new photo; Send for Admin approval sends that one.
  const [face, setFace] = useState<{ refusal: FaceRefusal; photoUrl: string | null } | null>(null);
  // The face is checked as soon as the photo is taken (client request); Check in / Check out
  // open only once it matched. The passed check, for the photo it was made on.
  const [verified, setVerified] = useState<{ roundId: string; photoUrl: string } | null>(null);
  // Refused for being outside the customer's locations: the message, and the reason typed for an exception.
  const [outside, setOutside] = useState<string | null>(null);
  const [exceptionReason, setExceptionReason] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [pos, setPos] = useState<Position | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const { data: customers = [] } = useQuery<{ id: string; name: string; locationCount: number }[]>({
    queryKey: ['attendance', 'customers'],
    queryFn: async () => (await api.get('/api/attendance/customers')).data,
    enabled: step === 'in' && locationType === 'CUSTOMER_VISIT',
  });

  const locate = async () => {
    setLocating(true);
    setPosError(null);
    try { setPos(await readPosition()); } catch (e: any) { setPos(null); setPosError(e.message); } finally { setLocating(false); }
  };
  // The location is read as the card opens for a check-in or check-out, and again on Refresh.
  useEffect(() => { if (me && step !== 'done') void locate(); }, [me?.today, step]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);

  const reset = () => { setPhoto(null); setCustomerId(''); setLocationType('OFFICE'); setOutside(null); setExceptionReason(''); setFace(null); setVerified(null); };
  const verifyFace = useMutation({
    mutationFn: async ({ blob }: { blob: Blob; url: string }) => {
      const fd = new FormData();
      fd.append('photo', blob, 'photo.jpg');
      fd.append('kind', step === 'in' ? 'CHECK_IN' : 'CHECK_OUT');
      return (await api.post('/api/attendance/face-verify', fd, { headers: { 'Content-Type': 'multipart/form-data' } })).data as { roundId: string };
    },
    onSuccess: (data, { url }) => setVerified({ roundId: data.roundId, photoUrl: url }),
    onError: (e: any, { url }) => {
      const refusal = faceRefusal(e);
      if (refusal) { setFace({ refusal, photoUrl: url }); return; }
      toast.error(e.response?.data?.message || e.message || 'Could not check your face');
    },
  });
  const onPhoto = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    setPhoto({ blob, url });
    setVerified(null);
    setFace(null);
    verifyFace.mutate({ blob, url });
  };
  const verifiedOk = !!verified && !!photo && verified.photoUrl === photo.url;
  const submit = useMutation({
    mutationFn: async ({ asException, faceApproval }: { asException?: boolean; faceApproval?: boolean }) => {
      if (!photo) throw new Error('Take your photo first');
      if (!pos) throw new Error(posError || 'Allow location access first');
      const fd = new FormData();
      // The verified face rides as its check; a request for Admin approval sends the photo itself.
      if (verifiedOk && !faceApproval) fd.append('faceRoundId', verified!.roundId);
      else fd.append('photo', photo.blob, 'photo.jpg');
      fd.append('latitude', String(pos.latitude));
      fd.append('longitude', String(pos.longitude));
      fd.append('accuracy', String(Math.round(pos.accuracy)));
      if (step === 'in') {
        fd.append('locationType', locationType);
        if (locationType === 'CUSTOMER_VISIT') fd.append('customerCompanyId', customerId);
        if (asException) fd.append('exceptionReason', exceptionReason.trim());
      }
      if (faceApproval) fd.append('faceApproval', 'true');
      return api.post(`/api/attendance/${step === 'in' ? 'check-in' : 'check-out'}`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    },
    onSuccess: (_r, { asException, faceApproval }) => {
      toast.success(faceApproval ? `Sent to an Admin for approval — your ${step === 'in' ? 'check-in' : 'check-out'} is recorded once they approve`
        : asException ? 'Checked in — sent to an Admin for approval' : step === 'in' ? 'Checked in' : 'Checked out');
      reset();
      qc.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (e: any) => {
      // Outside the customer's locations: offer the exception request instead of a toast.
      if (e.response?.data?.code === 'OUTSIDE_LOCATION') { setOutside(e.response.data.message); return; }
      // The face check expired (over 15 minutes): take the photo again.
      if (e.response?.data?.code === 'FACE_NOT_VERIFIED') setVerified(null);
      const refusal = faceRefusal(e);
      if (refusal) { setFace({ refusal, photoUrl: photo?.url ?? null }); return; }
      toast.error(e.response?.data?.message || e.message || 'Could not save');
    },
  });
  const pickedCustomer = customers.find((c) => c.id === customerId);
  const noLocation = step === 'in' && locationType === 'CUSTOMER_VISIT' && !!pickedCustomer && pickedCustomer.locationCount === 0;

  if (isLoading || !me) return <div className="rounded-xl border p-5 text-sm text-muted-foreground">Loading…</div>;

  const needsCustomer = step === 'in' && locationType === 'CUSTOMER_VISIT' && !customerId;
  // Check in / Check out open only once the face matched (client request).
  const noMaster = face?.refusal.code === 'FACE_NO_PHOTO';
  const verifying = verifyFace.isPending;
  const canSendForApproval = !!face?.refusal.canRequestApproval && !!photo && face.photoUrl === photo.url;
  const blocked = !photo || !pos || needsCustomer || noLocation || !verifiedOk || submit.isPending;
  const why = !pos ? (posError ?? 'Finding your location…') : !photo ? 'Take your photo' : needsCustomer ? 'Choose the customer'
    : noLocation ? 'This customer has no location yet' : verifying ? 'Verifying your face…'
      : noMaster ? 'Your Employee Master photo is missing' : !verifiedOk ? 'Your face must match your Employee Master photo first — retake your photo' : undefined;
  // Sent for Admin approval after the face check failed: nothing to do until they decide.
  const waiting = me.faceRequests?.find((r) => r.kind === (step === 'in' ? 'CHECK_IN' : 'CHECK_OUT'));

  return (
    <div className="space-y-3">
      {me.missed.map((r) => <MissedCard key={r.id} row={r} />)}

      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b bg-muted/40 px-4 py-2.5 text-sm">
          <span><span className="text-muted-foreground">Employee ID </span><b>{me.employee.employeeId || '—'}</b></span>
          <span><span className="text-muted-foreground">Name </span><b>{me.employee.name}</b></span>
          <span><span className="text-muted-foreground">Attendance date </span><b>{fmtDate(dayDate(me.today))}</b></span>
          {record && <span className={`ml-auto rounded px-2 py-0.5 text-xs font-bold ${statusTone(record.status)}`}>{record.status}</span>}
          {/* HR's rule, once the day has an outcome (5 hours to be present). */}
          {record?.dayStatus && record.dayStatus !== 'OPEN' && <DayStatusPill status={record.dayStatus} />}
        </div>

        <div className="grid gap-4 p-4 md:grid-cols-2">
          {/* What has happened today. */}
          {record && !rejected && (
            <div className="space-y-3">
              <Stamp label="Check-in" at={record.checkInAt} photo={record.checkInPhoto} lat={record.checkInLat} lng={record.checkInLng} fmt={fmtDateTime} />
              <p className="text-sm">
                <span className="text-muted-foreground">Location </span><b>{LOCATION_LABEL[record.locationType]}</b>
                {record.customerName && <> · <b>{record.customerName}</b></>}
                {record.customerLocationName && record.checkInDistanceM != null && (
                  <span className="text-muted-foreground"> · {record.customerLocationName}, {distanceText(record.checkInDistanceM)} away</span>
                )}
              </p>
              {record.exceptionStatus === 'PENDING' && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  You checked in outside the customer’s location. An Admin will approve or reject it. Reason: {record.exceptionReason}
                </p>
              )}
              {record.checkOutAt && (
                <Stamp label="Check-out" at={record.checkOutAt} photo={record.checkOutPhoto} lat={record.checkOutLat} lng={record.checkOutLng} fmt={fmtDateTime} />
              )}
              {checkOutElsewhere(record) && (
                <p className="text-sm">
                  <span className="text-muted-foreground">Checked out at </span><b>{record.checkOutCustomerName}</b>
                  <span className="text-muted-foreground"> · {record.checkOutLocationName}</span>
                </p>
              )}
            </div>
          )}

          {rejected && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-900 md:col-span-2 dark:bg-red-950/40 dark:text-red-200">
              Your check-in at {record?.customerName} was rejected{record?.exceptionDecisionNote ? ` — ${record.exceptionDecisionNote}` : ''}. Check in again from the customer’s location.
            </p>
          )}
          {me.fromTrips ? (
            <div className="self-center space-y-2 text-sm">
              <p>
                Your attendance comes from your trips: the first trip you start each day is your check-in, and the last trip you end is your check-out.
              </p>
              <Link to="/travel" className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                <Car className="size-4" /> Go to Travel &amp; Client Visits
              </Link>
            </div>
          ) : step === 'done' ? (
            <p className="self-center text-sm text-muted-foreground">You have checked out for today.</p>
          ) : waiting ? (
            <p className="self-center rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              Your {step === 'in' ? 'check-in' : 'check-out'} is waiting for Admin approval — your face didn’t match your Employee Master photo.
              It will be recorded at {fmtDateTime(waiting.startedAt)}, when your first photo was taken, once an Admin approves it.
            </p>
          ) : (
            <div className="space-y-4">
              {step === 'in' && (
                <>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Check-in location</label>
                    <RadioGroup value={locationType} onValueChange={(v) => { if (v !== locationType) { setLocationType(v as typeof locationType); setCustomerId(''); setOutside(null); } }}>
                      <div className="flex flex-wrap gap-x-6 gap-y-2">
                        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="OFFICE" /> Office</label>
                        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="CUSTOMER_VISIT" /> Customer visit</label>
                        <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="MARKETING" /> Marketing</label>
                      </div>
                    </RadioGroup>
                  </div>
                  {/* Hidden for Office; required for a customer visit (client request). */}
                  {locationType === 'CUSTOMER_VISIT' && (
                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Customer name <span className="text-destructive">*</span></label>
                      <Combobox value={customerId} options={customers.map((c) => ({ value: c.id, label: c.name }))}
                        onChange={(v) => { setCustomerId(v); setOutside(null); }} placeholder="Choose the customer" emptyText="No customer matches that" maxRows={6} className="w-full" />
                      {noLocation && (
                        <p className="text-sm text-destructive">This client does not have any location yet — ask an Admin to add one on the client’s Edit page.</p>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="space-y-1.5">
                <label className="text-sm font-medium">{step === 'in' ? 'Check-in photo' : 'Check-out photo'} <span className="text-destructive">*</span></label>
                <div className="flex items-center gap-3">
                  {photo && <img src={photo.url} alt="Your photo" className="size-16 rounded-md border object-cover" />}
                  <Button type="button" variant="outline" disabled={verifying} onClick={() => setCameraOpen(true)}>
                    <Camera className="size-4" /> {photo ? 'Retake photo' : 'Take photo'}
                  </Button>
                  {verifying && <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><RefreshCw className="size-3.5 animate-spin" /> Verifying your face…</span>}
                  {verifiedOk && <span className="flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400"><ScanFace className="size-4" /> Face verified ✓</span>}
                </div>
                {face && !verifying && photo && face.photoUrl === photo.url && (
                  <FaceCheckNotice refusal={face.refusal} sending={submit.isPending}
                    onRequestApproval={() => submit.mutate({ asException: !!outside && !!exceptionReason.trim(), faceApproval: true })} />
                )}
              </div>

              <div className="space-y-1.5">
                <label className="text-sm font-medium">{step === 'in' ? 'Check-in GPS location' : 'Check-out GPS location'}</label>
                <div className="flex items-center gap-2 text-sm">
                  <MapPin className="size-4 shrink-0 text-muted-foreground" />
                  {pos
                    ? <span>{coordsText(pos.latitude, pos.longitude)} <span className="text-muted-foreground">(±{Math.round(pos.accuracy)} m)</span></span>
                    : <span className={posError ? 'text-destructive' : 'text-muted-foreground'}>{posError ?? 'Finding your location…'}</span>}
                  <Button type="button" size="sm" variant="ghost" disabled={locating} onClick={() => void locate()} title="Read the location again">
                    <RefreshCw className={`size-3.5 ${locating ? 'animate-spin' : ''}`} />
                  </Button>
                </div>
              </div>

              {outside && step === 'in' && (
                <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/40">
                  <p className="text-sm text-amber-900 dark:text-amber-200">{outside}</p>
                  <Textarea rows={2} value={exceptionReason} onChange={(e) => setExceptionReason(e.target.value)}
                    placeholder="If you are at the customer, say why the location doesn't match — an Admin approves or rejects it" />
                  <Button variant="outline" disabled={!exceptionReason.trim() || !photo || !pos || !(verifiedOk || canSendForApproval) || submit.isPending}
                    onClick={() => submit.mutate({ asException: true, faceApproval: !verifiedOk && canSendForApproval })}>
                    Request exception
                  </Button>
                </div>
              )}

              <span title={why}>
                <Button disabled={blocked} onClick={() => submit.mutate({})}>
                  {step === 'in' ? <LogIn className="size-4" /> : <LogOut className="size-4" />}
                  {submit.isPending ? 'Saving…' : step === 'in' ? 'Check in' : 'Check out'}
                </Button>
              </span>
            </div>
          )}
        </div>
      </div>

      <CameraCapture open={cameraOpen} title={step === 'in' ? 'Check-in photo' : 'Check-out photo'}
        onClose={() => setCameraOpen(false)}
        reference={me.employee.photoUrl}
        onCaptured={onPhoto} />
    </div>
  );
}

function Stamp({ label, at, photo, lat, lng, fmt }: {
  label: string; at: string; photo?: string | null; lat?: number | null; lng?: number | null; fmt: (v: string) => string;
}) {
  const map = mapUrl(lat, lng);
  return (
    <div className="flex items-center gap-3">
      {photo && <a href={assetUrl(photo) ?? undefined} target="_blank" rel="noreferrer"><img src={assetUrl(photo) ?? undefined} alt={label} className="size-14 rounded-md border object-cover" /></a>}
      <div className="text-sm">
        <div><span className="text-muted-foreground">{label} </span><b>{fmt(at)}</b></div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <MapPin className="size-3" /> {coordsText(lat, lng)}
          {map && <a href={map} target="_blank" rel="noreferrer" className="ml-1 text-primary underline-offset-2 hover:underline">View on map</a>}
        </div>
      </div>
    </div>
  );
}

// ---- a day not checked out -------------------------------------------------------

/** `datetime-local` value for an instant, in the browser's clock. */
const localInput = (v: string | Date) => {
  const d = new Date(v);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

function MissedCard({ row }: { row: AttendanceRow }) {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const [reason, setReason] = useState('');
  const [leftAt, setLeftAt] = useState('');
  const send = useMutation({
    mutationFn: () => api.post(`/api/attendance/${row.id}/missed-reason`, { reason: reason.trim(), leftAt: new Date(leftAt).toISOString() }),
    onSuccess: () => { toast.success('Sent to the Admin for approval'); qc.invalidateQueries({ queryKey: ['attendance'] }); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not send'),
  });
  if (row.missedStatus === 'PENDING') {
    return (
      <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm dark:border-amber-900 dark:bg-amber-950/30">
        You did not check out on <b>{fmtDate(dayDate(row.attendanceDate))}</b>. Your reason has been sent — waiting for the Admin's approval.
      </div>
    );
  }
  return (
    <div className="space-y-3 rounded-lg border border-amber-300 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/30">
      <p className="text-sm">
        You did not check out on <b>{fmtDate(dayDate(row.attendanceDate))}</b> (checked in {fmtDateTime(row.checkInAt)}).
        Your attendance is recorded — tell us why, and when you left.
      </p>
      <div className="grid gap-3 sm:grid-cols-[1fr_14rem]">
        <Textarea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why didn't you check out?" className="bg-background" />
        <div className="space-y-1">
          <label className="text-xs font-medium">Time you left</label>
          <Input type="datetime-local" value={leftAt} min={localInput(row.checkInAt)} max={localInput(new Date())}
            onChange={(e) => setLeftAt(e.target.value)} className="bg-background" />
        </div>
      </div>
      <div className="flex justify-end">
        <Button size="sm" disabled={!reason.trim() || !leftAt || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? 'Sending…' : 'Send for approval'}
        </Button>
      </div>
    </div>
  );
}

// ---- lists -------------------------------------------------------------------------

/**
 * A day's duration coloured by hours worked (client request). Where the figure
 * is withheld — the employee's own days — the band alone shows.
 */
function DurationPill({ minutes, band }: { minutes?: number | null; band?: string | null }) {
  const meta = durationBandMeta(band);
  if (!meta) return <span className="text-muted-foreground">—</span>;
  const text = minutes != null ? durationText(minutes) : meta.label;
  return (
    <span className={`inline-block max-w-full truncate whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums ${meta.cls}`} title={meta.label}>
      {text}
    </span>
  );
}

/** HR's day status (5 hours to be present, half-day leave), the rule on hover. */
function DayStatusPill({ status }: { status: string }) {
  const meta = dayStatusMeta(status);
  if (!meta) return null;
  return (
    <span className={`inline-block max-w-full truncate whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-bold ${meta.cls}`} title={DAY_STATUS_RULE}>
      {meta.label}
    </span>
  );
}

function AttendanceTable({ scope, members = [], isAdmin = false }: { scope: 'mine' | 'team'; members?: { id: string; name: string; employeeId?: string | null }[]; isAdmin?: boolean }) {
  const { fmtDate, fmtDateTime, timePattern } = useDateFormat();
  const fmtTime = (v: string) => formatWithPattern(v, timePattern);
  const team = scope === 'team';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [userId, setUserId] = useState('');
  const [locationType, setLocationType] = useState('');
  // Hours-worked band filter — the Admins' alone (client request).
  const [durationBand, setDurationBand] = useState('');
  const bandFilter = team && isAdmin;
  // HR's day status (Present / Absent / …) — on the team views.
  const [dayStatus, setDayStatus] = useState('');
  const params = useMemo(() => ({
    scope, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(userId ? { userId } : {}), ...(locationType ? { locationType } : {}),
    ...(bandFilter && durationBand ? { durationBand } : {}),
    ...(team && dayStatus ? { dayStatus } : {}),
  }), [scope, from, to, userId, locationType, bandFilter, durationBand, team, dayStatus]);
  const { data: rows = [], isLoading } = useQuery<AttendanceRow[]>({
    queryKey: ['attendance', 'list', params],
    queryFn: async () => (await api.get('/api/attendance', { params })).data,
  });
  const exportSheet = async () => {
    try {
      await downloadFile(`/api/attendance/export?${new URLSearchParams(params as Record<string, string>).toString()}`, 'attendance.xlsx');
    } catch { toast.error('Could not export'); }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {team && (
          <Combobox value={userId} options={[{ value: '', label: 'All employees' }, ...members.map((m) => ({ value: m.id, label: m.employeeId ? `${m.name} · ${m.employeeId}` : m.name }))]}
            onChange={(v) => setUserId(v)} placeholder="All employees" maxRows={6} className="w-56" />
        )}
        {bandFilter && (
          <select value={durationBand} onChange={(e) => setDurationBand(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-sm" title="Hours worked">
            <option value="">All durations</option>
            {DURATION_BANDS.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </select>
        )}
        {team && (
          <select value={dayStatus} onChange={(e) => setDayStatus(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-sm" title={DAY_STATUS_RULE}>
            <option value="">All attendance</option>
            {DAY_STATUSES.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
          </select>
        )}
        <select value={locationType} onChange={(e) => setLocationType(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-sm">
          <option value="">All locations</option><option value="OFFICE">Office</option><option value="CUSTOMER_VISIT">Customer visit</option><option value="MARKETING">Marketing</option>
        </select>
        <div className="flex items-center gap-1 text-sm max-md:w-full">
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" />
          <span className="text-muted-foreground">to</span>
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" />
        </div>
        {team && <Button variant="outline" className="ml-auto" onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>}
      </div>

      <div className="overflow-hidden rounded-lg border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              {team && <TableHead className="w-[16%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>}
              <TableHead className="w-[11%] border-r"><HeadLabel icon={Calendar}>Date</HeadLabel></TableHead>
              <TableHead className="w-[15%] border-r"><HeadLabel icon={Building2}>Location</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={LogIn}>Check-in</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={LogOut}>Check-out</HeadLabel></TableHead>
              {/* Total duration — the figure is never on the employee's own days, only
                  its colour band (client request). */}
              <TableHead className="w-[10%] border-r"><HeadLabel icon={Timer}>{team ? 'Duration' : 'Hours'}</HeadLabel></TableHead>
              <TableHead className="w-[11%] border-r"><HeadLabel icon={UserCheck}>Attendance</HeadLabel></TableHead>
              <TableHead className="w-[17%]"><HeadLabel icon={CircleDot}>Status</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={team ? 8 : 7} className="text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={team ? 8 : 7} className="text-center text-muted-foreground">No attendance for these filters.</TableCell></TableRow>
            ) : rows.map((r) => (
              <TableRow key={r.id}>
                {team && (
                  <TableCell className="overflow-hidden border-r">
                    <span className="block truncate font-medium" title={r.employeeName ?? ''}>{r.employeeName ?? '—'}</span>
                    {r.employeeId && <span className="block truncate text-xs text-muted-foreground">{r.employeeId}</span>}
                  </TableCell>
                )}
                <TableCell className="border-r whitespace-nowrap">{fmtDate(dayDate(r.attendanceDate))}</TableCell>
                <TableCell className="overflow-hidden border-r">
                  <span className="block truncate">{LOCATION_LABEL[r.locationType]}</span>
                  {r.customerName && <span className="block truncate text-xs text-muted-foreground" title={r.customerName}>{r.customerName}</span>}
                  {r.customerLocationName && r.checkInDistanceM != null && (
                    <span className="block truncate text-xs text-muted-foreground" title={`${r.customerLocationName} — check-in ${distanceText(r.checkInDistanceM)} away`}>
                      {r.customerLocationName} · {distanceText(r.checkInDistanceM)}
                    </span>
                  )}
                </TableCell>
                <TableCell className="overflow-hidden border-r"><Cell at={r.checkInAt} photo={r.checkInPhoto} lat={r.checkInLat} lng={r.checkInLng} fmt={fmtDateTime} time={fmtTime} sameDay={fmtDate(r.checkInAt) === fmtDate(dayDate(r.attendanceDate))} /></TableCell>
                <TableCell className="overflow-hidden border-r">
                  {r.checkOutAt
                    ? <>
                        <Cell at={r.checkOutAt} photo={r.checkOutPhoto} lat={r.checkOutLat} lng={r.checkOutLng} fmt={fmtDateTime} time={fmtTime} sameDay={fmtDate(r.checkOutAt) === fmtDate(dayDate(r.attendanceDate))} />
                        {checkOutElsewhere(r) && (
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={`Checked out at ${r.checkOutCustomerName} — ${r.checkOutLocationName}`}>
                            at {r.checkOutCustomerName === r.customerName ? r.checkOutLocationName : `${r.checkOutCustomerName} · ${r.checkOutLocationName}`}
                          </span>
                        )}
                      </>
                    : <span className="text-muted-foreground">—</span>}
                </TableCell>
                <TableCell className="overflow-hidden border-r"><DurationPill minutes={r.durationMinutes} band={r.durationBand} /></TableCell>
                <TableCell className="overflow-hidden border-r">{r.dayStatus ? <DayStatusPill status={r.dayStatus} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="overflow-hidden">
                  <span className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 text-xs font-bold ${statusTone(r.status)}`} title={r.status}>{r.status}</span>
                  {r.missedReason && <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={r.missedReason}>{r.missedReason}</span>}
                  {r.exceptionReason && <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={r.exceptionReason}>{r.exceptionReason}</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** A customer-visit check-out at another client, or another branch of the check-in client. */
const checkOutElsewhere = (r: AttendanceRow) =>
  !!r.checkOutLocationName && (r.checkOutCustomerName !== r.customerName || r.checkOutLocationName !== r.customerLocationName);

/** A check-in or check-out in a grid cell: time, photo and a map link. */
function Cell({ at, photo, lat, lng, fmt, time, sameDay }: {
  at: string; photo?: string | null; lat?: number | null; lng?: number | null; fmt: (v: string) => string; time: (v: string) => string;
  /** On the row's own date — then the time alone; otherwise the date too (an approved missed check-out). */
  sameDay: boolean;
}) {
  const map = mapUrl(lat, lng);
  return (
    <div className="flex items-center gap-2">
      {photo
        ? <a href={assetUrl(photo) ?? undefined} target="_blank" rel="noreferrer" className="shrink-0"><img src={assetUrl(photo) ?? undefined} alt="" className="size-9 rounded border object-cover" /></a>
        : <span className="size-9 shrink-0" />}
      {/* The day is the Date column's; the cell carries the time beside Map
          (client request — the full stamp on hover). */}
      <div className="flex min-w-0 items-center gap-2 text-sm" title={fmt(at)}>
        {map && <a href={map} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"><MapPin className="size-3" /> Map</a>}
        <span className="whitespace-nowrap font-semibold tabular-nums text-foreground">{sameDay ? time(at) : fmt(at)}</span>
      </div>
    </div>
  );
}

// ---- the Admin's approvals ---------------------------------------------------------

function MissedApprovals({ rows }: { rows: AttendanceRow[] }) {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const [deciding, setDeciding] = useState<{ row: AttendanceRow; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const decide = useMutation({
    mutationFn: () => api.post(`/api/attendance/${deciding!.row.id}/missed-decision`, { approve: deciding!.approve, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(deciding!.approve ? 'Approved — the check-out time is set' : 'Rejected');
      setDeciding(null); setNote('');
      qc.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save'),
  });

  return (
    <div className="overflow-hidden rounded-lg border">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="bg-muted/50 hover:bg-muted/50">
            <TableHead className="w-[18%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>
            <TableHead className="w-[11%] border-r"><HeadLabel icon={Calendar}>Date</HeadLabel></TableHead>
            <TableHead className="w-[16%] border-r"><HeadLabel icon={LogIn}>Checked in</HeadLabel></TableHead>
            <TableHead className="w-[16%] border-r"><HeadLabel icon={Clock}>Left at</HeadLabel></TableHead>
            <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Reason</HeadLabel></TableHead>
            <TableHead className="w-px" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent"><TableCell colSpan={6} className="text-center text-muted-foreground">Nothing waiting for approval.</TableCell></TableRow>
          ) : rows.map((r) => (
            <TableRow key={r.id}>
              <TableCell className="overflow-hidden border-r">
                <span className="block truncate font-medium">{r.employeeName ?? '—'}</span>
                {r.employeeId && <span className="block truncate text-xs text-muted-foreground">{r.employeeId}</span>}
              </TableCell>
              <TableCell className="border-r whitespace-nowrap">{fmtDate(dayDate(r.attendanceDate))}</TableCell>
              <TableCell className="border-r whitespace-nowrap">{fmtDateTime(r.checkInAt)}</TableCell>
              <TableCell className="border-r whitespace-nowrap">{r.missedLeftAt ? fmtDateTime(r.missedLeftAt) : '—'}</TableCell>
              <TableCell className="overflow-hidden border-r"><span className="line-clamp-2 whitespace-normal" title={r.missedReason ?? ''}>{r.missedReason}</span></TableCell>
              <TableCell className="w-px whitespace-nowrap">
                <div className="flex gap-1">
                  <Button size="sm" onClick={() => setDeciding({ row: r, approve: true })}>Approve</Button>
                  <Button size="sm" variant="outline" onClick={() => setDeciding({ row: r, approve: false })}>Reject</Button>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <Dialog open={!!deciding} onOpenChange={(o) => { if (!o) { setDeciding(null); setNote(''); } }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{deciding?.approve ? 'Approve missed check-out' : 'Reject missed check-out'}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            {deciding?.approve
              ? `The check-out will be set to ${deciding.row.missedLeftAt ? fmtDateTime(deciding.row.missedLeftAt) : ''}.`
              : 'The day stays recorded as attendance, without a check-out time.'}
          </p>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to the employee (optional)" />
          <DialogFooter>
            <Button variant="outline" onClick={() => { setDeciding(null); setNote(''); }}>Cancel</Button>
            <Button variant={deciding?.approve ? 'default' : 'destructive'} disabled={decide.isPending} onClick={() => decide.mutate()}>
              {deciding?.approve ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---- the Admin's location exceptions -----------------------------------------------

function ExceptionApprovals({ rows }: { rows: AttendanceRow[] }) {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime } = useDateFormat();
  const [deciding, setDeciding] = useState<{ row: AttendanceRow; approve: boolean } | null>(null);
  const [note, setNote] = useState('');
  const close = () => { setDeciding(null); setNote(''); };
  const decide = useMutation({
    mutationFn: () => api.post(`/api/attendance/${deciding!.row.id}/exception-decision`, { approve: deciding!.approve, note: note.trim() || undefined }),
    onSuccess: () => {
      toast.success(deciding!.approve ? 'Approved — the check-in stands' : 'Rejected — no attendance for that check-in');
      close();
      qc.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not save'),
  });

  return (
    <div className="overflow-hidden rounded-lg border">
      <Table className="table-fixed">
        <TableHeader>
          <TableRow className="bg-muted/50 hover:bg-muted/50">
            <TableHead className="w-[16%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>
            <TableHead className="w-[10%] border-r"><HeadLabel icon={Calendar}>Date</HeadLabel></TableHead>
            <TableHead className="w-[18%] border-r"><HeadLabel icon={Building2}>Customer</HeadLabel></TableHead>
            <TableHead className="w-[17%] border-r"><HeadLabel icon={LogIn}>Check-in</HeadLabel></TableHead>
            <TableHead className="border-r"><HeadLabel icon={MessageSquare}>Reason</HeadLabel></TableHead>
            <TableHead className="w-px" />
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow className="hover:bg-transparent"><TableCell colSpan={6} className="text-center text-muted-foreground">Nothing waiting for approval.</TableCell></TableRow>
          ) : rows.map((r) => {
            const map = mapUrl(r.checkInLat, r.checkInLng);
            return (
              <TableRow key={r.id}>
                <TableCell className="overflow-hidden border-r">
                  <span className="block truncate font-medium">{r.employeeName ?? '—'}</span>
                  {r.employeeId && <span className="block truncate text-xs text-muted-foreground">{r.employeeId}</span>}
                </TableCell>
                <TableCell className="border-r whitespace-nowrap">{fmtDate(dayDate(r.attendanceDate))}</TableCell>
                <TableCell className="overflow-hidden border-r">
                  <span className="block truncate" title={r.customerName ?? ''}>{r.customerName}</span>
                  {r.checkInDistanceM != null && (
                    <span className="block truncate text-xs font-semibold text-amber-700 dark:text-amber-300">
                      {distanceText(r.checkInDistanceM)} from {r.customerLocationName}
                    </span>
                  )}
                </TableCell>
                <TableCell className="overflow-hidden border-r">
                  <div className="flex items-center gap-2">
                    {r.checkInPhoto && (
                      <a href={assetUrl(r.checkInPhoto) ?? undefined} target="_blank" rel="noreferrer">
                        <img src={assetUrl(r.checkInPhoto) ?? undefined} alt="Check-in" className="size-9 rounded border object-cover" />
                      </a>
                    )}
                    <div className="min-w-0 text-sm">
                      <span className="block whitespace-nowrap">{fmtDateTime(r.checkInAt)}</span>
                      {map && <a href={map} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">View on map</a>}
                    </div>
                  </div>
                </TableCell>
                <TableCell className="overflow-hidden border-r"><span className="line-clamp-2 whitespace-normal" title={r.exceptionReason ?? ''}>{r.exceptionReason}</span></TableCell>
                <TableCell className="w-px whitespace-nowrap">
                  <div className="flex gap-1">
                    <Button size="sm" onClick={() => setDeciding({ row: r, approve: true })}>Approve</Button>
                    <Button size="sm" variant="outline" onClick={() => setDeciding({ row: r, approve: false })}>Reject</Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>

      <Dialog open={!!deciding} onOpenChange={(o) => { if (!o) close(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{deciding?.approve ? 'Approve check-in' : 'Reject check-in'}</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">
            {deciding?.approve
              ? 'The check-in stands as a normal day.'
              : 'The check-in is not counted as attendance. The employee can check in again today from the customer’s location.'}
          </p>
          <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note to the employee (optional)" />
          <DialogFooter>
            <Button variant="outline" onClick={close}>Cancel</Button>
            <Button variant={deciding?.approve ? 'default' : 'destructive'} disabled={decide.isPending} onClick={() => decide.mutate()}>
              {deciding?.approve ? 'Approve' : 'Reject'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** A column heading: its icon, then its label (copied per page, as the list screens do). */
function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold text-muted-foreground">
      <Icon className="size-3.5 shrink-0" />
      <span className="truncate">{children}</span>
    </span>
  );
}
