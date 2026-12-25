import { useState } from 'react';
import { Crosshair, ExternalLink, MapPin, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { readPosition } from '../attendance/attendanceMeta';
import { newLocationRow, pickUrl, splitPair, type LocationRow } from './clientLocations';

/**
 * The client's locations on the Edit Client page (client request): its sites
 * with coordinates, for the attendance check on customer visits to come.
 * Several, none required. A draft: it saves with the page's Save.
 */
export default function ClientLocationsEditor({ value, onChange }: {
  value: LocationRow[];
  onChange: (rows: LocationRow[]) => void;
}) {
  const [locating, setLocating] = useState<string | null>(null);
  const patch = (key: string, p: Partial<LocationRow>) => onChange(value.map((r) => (r.key === key ? { ...r, ...p } : r)));

  // "Use my current location" while standing at the site — the most accurate way in.
  const captureHere = async (key: string) => {
    setLocating(key);
    try {
      const p = await readPosition();
      patch(key, { latitude: p.latitude.toFixed(6), longitude: p.longitude.toFixed(6) });
      toast.success(`Location captured (accurate to about ${Math.round(p.accuracy)} m)`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setLocating(null);
    }
  };

  // Pasting Google Maps' "11.0168, 76.9558" into Latitude fills both boxes.
  const onPasteLat = (key: string, e: React.ClipboardEvent<HTMLInputElement>) => {
    const pair = splitPair(e.clipboardData.getData('text'));
    if (!pair) return;
    e.preventDefault();
    patch(key, { latitude: pair[0], longitude: pair[1] });
  };

  return (
    <div className="space-y-3">
      {value.map((r, i) => {
        return (
          <div key={r.key} className="space-y-3 rounded-lg border p-3">
            <div className="flex items-center gap-2">
              <MapPin className="size-4 shrink-0 text-muted-foreground" />
              <Input value={r.name} onChange={(e) => patch(r.key, { name: e.target.value })}
                placeholder={i === 0 ? 'Location name, e.g. Head office' : 'Location name, e.g. Unit 2'} className="h-8" />
              <Button type="button" variant="ghost" size="icon" className="size-8 shrink-0 text-destructive hover:text-destructive"
                title="Remove this location" onClick={() => onChange(value.filter((x) => x.key !== r.key))}>
                <Trash2 className="size-4" />
              </Button>
            </div>
            <Input value={r.address} onChange={(e) => patch(r.key, { address: e.target.value })} placeholder="Address (optional)" className="h-8" />
            <div className="grid gap-2 sm:grid-cols-[1fr_1fr_7rem]">
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Latitude</span>
                <Input value={r.latitude} inputMode="decimal" onChange={(e) => patch(r.key, { latitude: e.target.value })}
                  onPaste={(e) => onPasteLat(r.key, e)} placeholder="e.g. 11.016845" className="h-8" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Longitude</span>
                <Input value={r.longitude} inputMode="decimal" onChange={(e) => patch(r.key, { longitude: e.target.value })}
                  placeholder="e.g. 76.955833" className="h-8" />
              </label>
              <label className="space-y-1">
                <span className="text-xs text-muted-foreground">Radius (m)</span>
                <Input value={r.radius} inputMode="numeric" onChange={(e) => patch(r.key, { radius: e.target.value })} className="h-8" />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" disabled={locating === r.key} onClick={() => captureHere(r.key)}>
                <Crosshair className="size-3.5" /> {locating === r.key ? 'Finding you…' : 'Use my current location'}
              </Button>
              {/* Free, no key (client choice): opens Google Maps at the point, else the
                  typed address; the admin copies the spot's coordinates back. */}
              <Button type="button" variant="outline" size="sm" asChild>
                <a href={pickUrl(r)} target="_blank" rel="noreferrer">
                  <ExternalLink className="size-3.5" /> Pick on Google Maps
                </a>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              On Google Maps, right-click the exact spot and click the numbers at the top of the menu to copy them,
              then paste into Latitude — both boxes fill.
            </p>
          </div>
        );
      })}
      <Button type="button" variant="outline" size="sm" onClick={() => onChange([...value, newLocationRow()])}>
        <Plus className="size-3.5" /> Add location
      </Button>
    </div>
  );
}
