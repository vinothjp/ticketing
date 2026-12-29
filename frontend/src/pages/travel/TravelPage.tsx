import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Building2, Calendar, Camera, Car, Download, Flag, MapPin, Play, Receipt, RefreshCw, Route, ScanFace, User, type LucideIcon,
} from 'lucide-react';
import api from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { useDateFormat, formatWithPattern } from '@/lib/dateFormat';
import { formatMoney } from '@/lib/currencies';
import { assetUrl } from '@/lib/assetUrl';
import { downloadFile } from '@/lib/download';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import CameraCapture from '../attendance/CameraCapture';
import { coordsText, dayDate, mapUrl, readPosition, faceRefusal, type FaceRefusal, type Position } from '../attendance/attendanceMeta';
import FaceCheckNotice from '../attendance/FaceCheckNotice';
import {
  DESTINATIONS, destinationText, kmText, readingText,
  type DestinationType, type MyTravel, type TravelTrip,
} from './travelMeta';
import ScreenHelp from '@/components/ScreenHelp';

/**
 * Travel & Client Visits (client request): staff log their travel as trips —
 * start with the vehicle, where they are going, the odometer reading, its photo
 * and the GPS; end with the end reading, its photo, the GPS and the toll.
 * Distance is the odometer difference; GPS is captured, never checked. Several
 * trips a day, one open at a time. Separate from Client Visits (client decision).
 * Managers see their reportees' trips, Admins everyone's.
 */
export default function TravelPage() {
  const { user } = useAuth();
  const isAdmin = !!user?.roles?.includes('Admin');
  const [params, setParams] = useSearchParams();
  const { data: team = [] } = useQuery<{ id: string; name: string; employeeId?: string | null }[]>({
    queryKey: ['travel', 'team-members'],
    queryFn: async () => (await api.get('/api/travel/team-members')).data,
  });
  const hasTeam = isAdmin || team.length > 0;
  const tab = params.get('tab') ?? 'mine';

  return (
    <div className="w-full space-y-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <Car className="size-6 text-muted-foreground" /> Travel &amp; Client Visits
        </h1>
        <p className="text-sm text-muted-foreground">
          Start a trip when you set off and end it when you arrive — with the odometer reading, its photo and your location.
        </p>
      </div>
        <ScreenHelp />
      </div>

      <TripCard />

      <Tabs value={tab} onValueChange={(v) => setParams((p) => { p.set('tab', v); return p; }, { replace: true })}>
        <TabsList>
          <TabsTrigger value="mine">My trips</TabsTrigger>
          {hasTeam && <TabsTrigger value="team">{isAdmin ? 'All employees' : 'My team'}</TabsTrigger>}
        </TabsList>
        <TabsContent value="mine" className="mt-4"><TripTable scope="mine" /></TabsContent>
        {hasTeam && <TabsContent value="team" className="mt-4"><TripTable scope="team" members={team} /></TabsContent>}
      </Tabs>
    </div>
  );
}

// ---- start / end ---------------------------------------------------------------------

function TripCard() {
  const qc = useQueryClient();
  const { fmtDate, fmtDateTime, currency } = useDateFormat();
  const { data: me, isLoading } = useQuery<MyTravel>({
    queryKey: ['travel', 'me'],
    queryFn: async () => (await api.get('/api/travel/me')).data,
  });
  const open = me?.open ?? null;

  const [picked, setVehicle] = useState('');
  // The vehicle defaults to the first on the list.
  const vehicle = picked || me?.vehicles[0] || '';
  const [destination, setDestination] = useState<DestinationType>('CLIENT');
  const [customerId, setCustomerId] = useState('');
  const [odometer, setOdometer] = useState('');
  const [toll, setToll] = useState<'no' | 'yes'>('no');
  const [tollAmount, setTollAmount] = useState('');
  const [receipt, setReceipt] = useState<File | null>(null);
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  // A Marketing employee's first trip of the day: their own photo, face-checked (client request).
  const [facePhoto, setFacePhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [faceCameraOpen, setFaceCameraOpen] = useState(false);
  const [face, setFace] = useState<{ refusal: FaceRefusal; photoUrl: string | null } | null>(null);
  // Checked as soon as it is taken; Start trip opens only once it matched (client request).
  const [verified, setVerified] = useState<{ roundId: string; photoUrl: string } | null>(null);
  const [pos, setPos] = useState<Position | null>(null);
  const [posError, setPosError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);

  const { data: customers = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['travel', 'customers'],
    queryFn: async () => (await api.get('/api/travel/customers')).data,
    enabled: !open && destination === 'CLIENT',
  });

  const locate = async () => {
    setLocating(true);
    setPosError(null);
    try { setPos(await readPosition()); } catch (e) { setPos(null); setPosError((e as Error).message); } finally { setLocating(false); }
  };
  // The location is read as the card opens (and again whenever the trip starts or ends), and on Refresh.
  useEffect(() => { if (me) void locate(); }, [me?.today, open?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  useEffect(() => () => { if (facePhoto) URL.revokeObjectURL(facePhoto.url); }, [facePhoto]);

  const reset = () => { setPhoto(null); setOdometer(''); setCustomerId(''); setToll('no'); setTollAmount(''); setReceipt(null); setFacePhoto(null); setFace(null); setVerified(null); };
  const needsFace = !open && !!me?.faceRequired;
  const verifyFace = useMutation({
    mutationFn: async ({ blob }: { blob: Blob; url: string }) => {
      const fd = new FormData();
      fd.append('photo', blob, 'face.jpg');
      fd.append('kind', 'TRIP_START');
      return (await api.post('/api/attendance/face-verify', fd, { headers: { 'Content-Type': 'multipart/form-data' } })).data as { roundId: string };
    },
    onSuccess: (data, { url }) => setVerified({ roundId: data.roundId, photoUrl: url }),
    onError: (e: unknown, { url }) => {
      const refusal = faceRefusal(e);
      if (refusal) { setFace({ refusal, photoUrl: url }); return; }
      const err = e as { response?: { data?: { message?: string } }; message?: string };
      toast.error(err.response?.data?.message || err.message || 'Could not check your face');
    },
  });
  const onFacePhoto = (blob: Blob) => {
    const url = URL.createObjectURL(blob);
    setFacePhoto({ blob, url });
    setVerified(null);
    setFace(null);
    verifyFace.mutate({ blob, url });
  };
  const faceOk = !!verified && !!facePhoto && verified.photoUrl === facePhoto.url;
  const submit = useMutation({
    mutationFn: async ({ faceApproval }: { faceApproval?: boolean } = {}) => {
      if (!photo) throw new Error('Take the odometer photo first');
      if (!pos) throw new Error(posError || 'Allow location access first');
      const fd = new FormData();
      fd.append('photo', photo.blob, 'odometer.jpg');
      fd.append('odometer', odometer.trim());
      fd.append('latitude', String(pos.latitude));
      fd.append('longitude', String(pos.longitude));
      fd.append('accuracy', String(Math.round(pos.accuracy)));
      if (open) {
        fd.append('toll', toll === 'yes' ? 'true' : 'false');
        if (toll === 'yes') {
          fd.append('tollAmount', tollAmount.trim());
          if (receipt) fd.append('receipt', receipt);
        }
        return api.post(`/api/travel/${open.id}/end`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      }
      fd.append('vehicle', vehicle);
      fd.append('destinationType', destination);
      if (destination === 'CLIENT') fd.append('customerCompanyId', customerId);
      // The verified face rides as its check; a request for Admin approval sends the photo itself.
      if (needsFace && faceOk && !faceApproval) fd.append('faceRoundId', verified!.roundId);
      else if (needsFace && facePhoto) fd.append('face', facePhoto.blob, 'face.jpg');
      if (faceApproval) fd.append('faceApproval', 'true');
      return api.post('/api/travel/start', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    },
    onSuccess: (_r, vars) => {
      toast.success(open ? 'Trip ended' : vars?.faceApproval ? 'Trip started — your attendance is recorded once an Admin approves your photo' : 'Trip started');
      reset();
      qc.invalidateQueries({ queryKey: ['travel'] });
      qc.invalidateQueries({ queryKey: ['attendance'] });
    },
    onError: (e: unknown) => {
      // The face check expired (over 15 minutes): take the photo again.
      if ((e as { response?: { data?: { code?: string } } }).response?.data?.code === 'FACE_NOT_VERIFIED') setVerified(null);
      const refusal = faceRefusal(e);
      if (refusal) { setFace({ refusal, photoUrl: facePhoto?.url ?? null }); return; }
      const err = e as { response?: { data?: { message?: string | string[] } }; message?: string };
      const msg = err.response?.data?.message;
      toast.error((Array.isArray(msg) ? msg[0] : msg) || err.message || 'Could not save');
    },
  });

  if (isLoading || !me) return <div className="rounded-xl border p-5 text-sm text-muted-foreground">Loading…</div>;

  const reading = Number(odometer);
  const readingOk = odometer.trim() !== '' && Number.isFinite(reading) && reading >= 0;
  const belowStart = !!open && readingOk && reading < open.startOdometer;
  const tollOk = toll === 'no' || (tollAmount.trim() !== '' && Number(tollAmount) > 0);
  const needsClient = !open && destination === 'CLIENT' && !customerId;
  const why = !pos ? (posError ?? 'Finding your location…')
    : needsFace && !facePhoto ? 'Take your photo'
    : needsFace && verifyFace.isPending ? 'Verifying your face…'
    : needsFace && face?.refusal.code === 'FACE_NO_PHOTO' ? 'Your Employee Master photo is missing'
    : needsFace && !faceOk ? 'Your face must match your Employee Master photo first — retake your photo'
    : !open && !vehicle ? 'Choose the vehicle'
      : needsClient ? 'Choose the client'
        : !readingOk ? 'Enter the odometer reading'
          : belowStart ? 'The end reading is less than the start reading'
            : !photo ? 'Take the odometer photo'
              : !tollOk ? 'Enter the toll amount' : undefined;
  const totalKm = me.trips.reduce((s, t) => s + (t.distanceKm ?? 0), 0);

  return (
    <div className="space-y-3">
      <div className="overflow-hidden rounded-xl border">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 border-b bg-muted/40 px-4 py-2.5 text-sm">
          <span><span className="text-muted-foreground">Employee ID </span><b>{me.employee.employeeId || '—'}</b></span>
          <span><span className="text-muted-foreground">Name </span><b>{me.employee.name}</b></span>
          <span><span className="text-muted-foreground">Travel date </span><b>{fmtDate(dayDate(me.today))}</b></span>
          <span className="ml-auto text-muted-foreground">
            Today: <b className="text-foreground">{me.trips.length}</b> trip{me.trips.length === 1 ? '' : 's'} · <b className="text-foreground">{kmText(totalKm)}</b>
          </span>
        </div>

        <div className="grid gap-4 p-4 md:grid-cols-2">
          {open && (
            <div className="space-y-3">
              <div className="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
                Trip in progress{open.travelDate !== me.today && <> — started on <b>{fmtDate(dayDate(open.travelDate))}</b></>}. End it when you arrive.
              </div>
              <FaceStatusNote trip={me.trips[0]} />
              <Point label="Started" at={open.startAt} reading={open.startOdometer} photo={open.startPhoto} lat={open.startLat} lng={open.startLng} fmt={fmtDateTime} />
              <p className="text-sm">
                <span className="text-muted-foreground">Travel by </span><b>{open.vehicle}</b>
                <span className="text-muted-foreground"> · To </span><b>{destinationText(open)}</b>
              </p>
            </div>
          )}

          <div className="space-y-4">
            {!open && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Travel by <span className="text-destructive">*</span></label>
                    <select value={vehicle} onChange={(e) => setVehicle(e.target.value)}
                      className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm">
                      {me.vehicles.map((v) => <option key={v} value={v}>{v}</option>)}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Going to</label>
                    <RadioGroup value={destination} onValueChange={(v) => { if (v !== destination) { setDestination(v as DestinationType); setCustomerId(''); } }}>
                      <div className="flex h-9 items-center gap-5">
                        {DESTINATIONS.filter((d) => d.value !== 'HOME' || me.trips.length > 0).map((d) => (
                          <label key={d.value} className="flex items-center gap-2 text-sm"><RadioGroupItem value={d.value} /> {d.label}</label>
                        ))}
                      </div>
                    </RadioGroup>
                  </div>
                </div>
                {destination === 'CLIENT' && (
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Client name <span className="text-destructive">*</span></label>
                    <Combobox value={customerId} options={customers.map((c) => ({ value: c.id, label: c.name }))}
                      onChange={(v) => setCustomerId(v)} placeholder="Choose the client" emptyText="No client matches that" maxRows={6} className="w-full" />
                  </div>
                )}
              </>
            )}

            {!open && <FaceStatusNote trip={me.trips[0]} />}
            {needsFace && (
              <div className="space-y-1.5">
                <label className="text-sm font-medium">Your photo <span className="text-destructive">*</span></label>
                <p className="text-xs text-muted-foreground">Your first trip of the day is your check-in, so it needs your photo — it is matched with your Employee Master photo.</p>
                <div className="flex flex-wrap items-center gap-3">
                  {facePhoto && <img src={facePhoto.url} alt="Your photo" className="size-16 rounded-md border object-cover" />}
                  <Button type="button" variant="outline" disabled={verifyFace.isPending} onClick={() => setFaceCameraOpen(true)}>
                    <Camera className="size-4" /> {facePhoto ? 'Retake photo' : 'Take photo'}
                  </Button>
                  {verifyFace.isPending && <span className="flex items-center gap-1.5 text-sm text-muted-foreground"><RefreshCw className="size-3.5 animate-spin" /> Verifying your face…</span>}
                  {faceOk && <span className="flex items-center gap-1.5 text-sm font-medium text-emerald-700 dark:text-emerald-400"><ScanFace className="size-4" /> Face verified ✓</span>}
                </div>
                {face && !verifyFace.isPending && facePhoto && face.photoUrl === facePhoto.url && (
                  <FaceCheckNotice refusal={face.refusal} sending={submit.isPending} onRequestApproval={() => submit.mutate({ faceApproval: true })} />
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">{open ? 'End odometer (km)' : 'Start odometer (km)'} <span className="text-destructive">*</span></label>
              <Input value={odometer} inputMode="decimal" onChange={(e) => setOdometer(e.target.value)}
                placeholder={open ? `At least ${readingText(open.startOdometer)}` : 'e.g. 45210'} className="max-w-48" />
              {open && readingOk && !belowStart && (
                <p className="text-xs text-muted-foreground">Total: <b className="text-foreground">{kmText(Math.round((reading - open.startOdometer) * 10) / 10)}</b></p>
              )}
              {belowStart && <p className="text-xs text-destructive">Less than the start reading ({readingText(open!.startOdometer)} km).</p>}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Odometer photo <span className="text-destructive">*</span></label>
              <div className="flex items-center gap-3">
                {photo && <img src={photo.url} alt="Odometer" className="size-16 rounded-md border object-cover" />}
                <Button type="button" variant="outline" onClick={() => setCameraOpen(true)}>
                  <Camera className="size-4" /> {photo ? 'Retake photo' : 'Take photo'}
                </Button>
              </div>
            </div>

            {open && (
              <div className="space-y-2">
                <label className="text-sm font-medium">Toll charges?</label>
                <RadioGroup value={toll} onValueChange={(v) => { if (v !== toll) setToll(v as 'no' | 'yes'); }}>
                  <div className="flex gap-6">
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="no" /> No</label>
                    <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="yes" /> Yes</label>
                  </div>
                </RadioGroup>
                {toll === 'yes' && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-1">
                      <span className="text-xs text-muted-foreground">Toll amount ({currency}) <span className="text-destructive">*</span></span>
                      <Input value={tollAmount} inputMode="decimal" onChange={(e) => setTollAmount(e.target.value)} placeholder="e.g. 85" className="w-32" />
                    </div>
                    <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-md border bg-background px-3 text-sm hover:bg-muted">
                      <Receipt className="size-4" /> {receipt ? 'Change receipt' : 'Receipt photo (optional)'}
                      <input type="file" accept="image/*" capture="environment" className="hidden"
                        onChange={(e) => { setReceipt(e.target.files?.[0] ?? null); e.target.value = ''; }} />
                    </label>
                    {receipt && <span className="max-w-40 truncate text-xs text-muted-foreground" title={receipt.name}>{receipt.name}</span>}
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <label className="text-sm font-medium">GPS location</label>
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

            <span title={why}>
              <Button disabled={!!why || submit.isPending} onClick={() => submit.mutate({})}>
                {open ? <Flag className="size-4" /> : <Play className="size-4" />}
                {submit.isPending ? 'Saving…' : open ? 'End trip' : 'Start trip'}
              </Button>
            </span>
          </div>
        </div>
      </div>

      <CameraCapture open={cameraOpen} facing="environment" title="Odometer photo"
        onClose={() => setCameraOpen(false)}
        onCaptured={(blob) => setPhoto({ blob, url: URL.createObjectURL(blob) })} />
      <CameraCapture open={faceCameraOpen} title="Your photo"
        onClose={() => setFaceCameraOpen(false)}
        reference={me.employee.photoUrl}
        onCaptured={onFacePhoto} />
    </div>
  );
}

/** Where the first trip's face check stands, when it waits for an Admin or was rejected. */
function FaceStatusNote({ trip }: { trip?: TravelTrip }) {
  if (trip?.faceStatus === 'PENDING') {
    return (
      <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
        Your photo on today’s first trip didn’t match your Employee Master photo and is waiting for Admin approval — your attendance is recorded once they approve.
      </p>
    );
  }
  if (trip?.faceStatus === 'REJECTED') {
    return (
      <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-900 dark:bg-red-950/40 dark:text-red-200">
        An Admin rejected the photo on today’s first trip — today has no attendance. Your trips are still logged.
      </p>
    );
  }
  return null;
}

function Point({ label, at, reading, photo, lat, lng, fmt }: {
  label: string; at: string; reading: number; photo?: string | null; lat?: number | null; lng?: number | null; fmt: (v: string) => string;
}) {
  const map = mapUrl(lat, lng);
  return (
    <div className="flex items-center gap-3">
      {photo && <a href={assetUrl(photo) ?? undefined} target="_blank" rel="noreferrer"><img src={assetUrl(photo) ?? undefined} alt={label} className="size-14 rounded-md border object-cover" /></a>}
      <div className="text-sm">
        <div><span className="text-muted-foreground">{label} </span><b>{fmt(at)}</b> · <b>{readingText(reading)} km</b></div>
        <div className="flex items-center gap-1 text-xs text-muted-foreground">
          <MapPin className="size-3" /> {coordsText(lat, lng)}
          {map && <a href={map} target="_blank" rel="noreferrer" className="ml-1 text-primary underline-offset-2 hover:underline">View on map</a>}
        </div>
      </div>
    </div>
  );
}

// ---- lists ---------------------------------------------------------------------------

function TripTable({ scope, members = [] }: { scope: 'mine' | 'team'; members?: { id: string; name: string; employeeId?: string | null }[] }) {
  const { fmtDate, fmtDateTime, timePattern, currency } = useDateFormat();
  const fmtTime = (v: string) => formatWithPattern(v, timePattern);
  const team = scope === 'team';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [userId, setUserId] = useState('');
  const [vehicle, setVehicle] = useState('');
  const { data: me } = useQuery<MyTravel>({ queryKey: ['travel', 'me'], queryFn: async () => (await api.get('/api/travel/me')).data });
  const params = useMemo(() => ({
    scope, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(userId ? { userId } : {}), ...(vehicle ? { vehicle } : {}),
  }), [scope, from, to, userId, vehicle]);
  const { data: rows = [], isLoading } = useQuery<TravelTrip[]>({
    queryKey: ['travel', 'list', params],
    queryFn: async () => (await api.get('/api/travel', { params })).data,
  });
  const totals = rows.reduce((s, r) => ({ km: s.km + (r.distanceKm ?? 0), toll: s.toll + (r.toll ? r.tollAmount ?? 0 : 0) }), { km: 0, toll: 0 });
  const exportSheet = async () => {
    try {
      await downloadFile(`/api/travel/export?${new URLSearchParams(params as Record<string, string>).toString()}`, 'travel.xlsx');
    } catch { toast.error('Could not export'); }
  };
  const cols = team ? 8 : 7;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        {team && (
          <Combobox value={userId} options={[{ value: '', label: 'All employees' }, ...members.map((m) => ({ value: m.id, label: m.employeeId ? `${m.name} · ${m.employeeId}` : m.name }))]}
            onChange={(v) => setUserId(v)} placeholder="All employees" maxRows={6} className="w-56" />
        )}
        <select value={vehicle} onChange={(e) => setVehicle(e.target.value)} className="h-9 rounded-md border border-input bg-background px-2 text-sm">
          <option value="">All vehicles</option>
          {(me?.vehicles ?? []).map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
        <div className="flex items-center gap-1 text-sm max-md:w-full">
          <Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" />
          <span className="text-muted-foreground">to</span>
          <Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="w-40 max-md:w-auto max-md:min-w-0 max-md:flex-1" />
        </div>
        <span className="text-sm text-muted-foreground">
          {rows.length} trip{rows.length === 1 ? '' : 's'} · <b className="text-foreground">{kmText(totals.km)}</b>
          {totals.toll > 0 && <> · toll <b className="text-foreground">{formatMoney(totals.toll, currency)}</b></>}
        </span>
        <Button variant="outline" className="ml-auto" onClick={() => void exportSheet()}><Download className="size-4" /> Export</Button>
      </div>

      <div className="overflow-hidden rounded-lg border">
        <Table className="table-fixed">
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              {team && <TableHead className="w-[13%] border-r"><HeadLabel icon={User}>Employee</HeadLabel></TableHead>}
              <TableHead className="w-[9%] border-r"><HeadLabel icon={Calendar}>Date</HeadLabel></TableHead>
              <TableHead className="w-[9%] border-r"><HeadLabel icon={Car}>Travel by</HeadLabel></TableHead>
              <TableHead className="w-[14%] border-r"><HeadLabel icon={Building2}>To</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Play}>Start</HeadLabel></TableHead>
              <TableHead className="border-r"><HeadLabel icon={Flag}>End</HeadLabel></TableHead>
              <TableHead className="w-[9%] border-r"><HeadLabel icon={Route}>Total km</HeadLabel></TableHead>
              <TableHead className="w-[9%]"><HeadLabel icon={Receipt}>Toll</HeadLabel></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={cols} className="text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : rows.length === 0 ? (
              <TableRow className="hover:bg-transparent"><TableCell colSpan={cols} className="text-center text-muted-foreground">No trips for these filters.</TableCell></TableRow>
            ) : rows.map((r) => (
              <TableRow key={r.id}>
                {team && (
                  <TableCell className="overflow-hidden border-r">
                    <span className="block truncate font-medium" title={r.employeeName ?? ''}>{r.employeeName ?? '—'}</span>
                    {r.employeeId && <span className="block truncate text-xs text-muted-foreground">{r.employeeId}</span>}
                  </TableCell>
                )}
                <TableCell className="border-r whitespace-nowrap">{fmtDate(dayDate(r.travelDate))}</TableCell>
                <TableCell className="overflow-hidden border-r"><span className="block truncate">{r.vehicle}</span></TableCell>
                <TableCell className="overflow-hidden border-r"><span className="block truncate" title={destinationText(r)}>{destinationText(r)}</span></TableCell>
                <TableCell className="overflow-hidden border-r">
                  <PointCell at={r.startAt} reading={r.startOdometer} photo={r.startPhoto} lat={r.startLat} lng={r.startLng} fmt={fmtDateTime} time={fmtTime} />
                </TableCell>
                <TableCell className="overflow-hidden border-r">
                  {r.endAt
                    ? <PointCell at={r.endAt} reading={r.endOdometer ?? 0} photo={r.endPhoto} lat={r.endLat} lng={r.endLng} fmt={fmtDateTime} time={fmtTime} />
                    : <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs font-bold text-sky-800 dark:bg-sky-950/40 dark:text-sky-300">IN PROGRESS</span>}
                </TableCell>
                <TableCell className="border-r font-semibold tabular-nums whitespace-nowrap">{r.endAt ? kmText(r.distanceKm) : '—'}</TableCell>
                <TableCell className="overflow-hidden">
                  {!r.endAt ? '—' : r.toll ? (
                    <span className="block whitespace-nowrap">
                      <b className="block truncate tabular-nums">{formatMoney(r.tollAmount ?? 0, currency)}</b>
                      {r.tollReceipt && <a href={assetUrl(r.tollReceipt) ?? undefined} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline">Receipt</a>}
                    </span>
                  ) : <span className="text-muted-foreground">No</span>}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

/** A start or end in a grid cell: photo, time, reading and a map link. */
function PointCell({ at, reading, photo, lat, lng, fmt, time }: {
  at: string; reading: number; photo?: string | null; lat?: number | null; lng?: number | null; fmt: (v: string) => string; time: (v: string) => string;
}) {
  const map = mapUrl(lat, lng);
  return (
    <div className="flex min-w-0 items-center gap-2">
      {photo
        ? <a href={assetUrl(photo) ?? undefined} target="_blank" rel="noreferrer" className="shrink-0"><img src={assetUrl(photo) ?? undefined} alt="Odometer" className="size-9 rounded border object-cover" /></a>
        : <span className="size-9 shrink-0" />}
      <div className="min-w-0 text-sm" title={fmt(at)}>
        <span className="block whitespace-nowrap"><b className="tabular-nums">{time(at)}</b> · <span className="tabular-nums">{readingText(reading)}</span></span>
        {map && <a href={map} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-primary hover:underline"><MapPin className="size-3" /> Map</a>}
      </div>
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
