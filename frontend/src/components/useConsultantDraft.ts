import { useUnsavedTab } from '@/components/workTabsContext';
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import api from '@/lib/api';
import type { GridConsultant } from './ConsultantGrid';

interface StaffUser { id: string; username: string; name?: string | null }

/** Rows added in the draft carry this id prefix until Save gives them a real one. */
const NEW = 'new:';
let seq = 0;

/**
 * A client's consultant grid as a **draft** (client request — no auto-save):
 * add, remove and make-primary change only the screen until **Save**, which
 * replays the difference against the existing routes — removals, then
 * additions, then primaries, one call at a time — and refetches.
 *
 * The draft mirrors the server's own rules so what Save writes is what the
 * screen showed: one primary per cell (module × exact track), the first agent
 * in an empty cell is primary, and removing the primary promotes the next one
 * in the cell, oldest first.
 *
 * `saved` is the list the grid shows (already filtered to its product, or to
 * the client's default row); `addBody` carries what an addition needs beyond
 * the cell, e.g. `{ productId }`.
 */
export function useConsultantDraft<T extends GridConsultant>({ companyId, saved, staff, addBody = {} }: {
  companyId: string;
  saved: T[];
  staff: StaffUser[];
  addBody?: Record<string, unknown>;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<GridConsultant[] | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = draft !== null;
  const rows: GridConsultant[] = draft ?? saved;

  useUnsavedTab(dirty);
  // Leaving the page with unsaved routing asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const inCell = (a: GridConsultant, moduleId: string | null, track: string | null) =>
    a.moduleId === moduleId && a.track === track;

  const onAdd = (moduleId: string | null, col: string, userId: string) => {
    const track = col === 'OTHERS' ? null : col;
    const cur = draft ?? saved;
    if (cur.some((r) => inCell(r, moduleId, track) && r.userId === userId)) return;
    const user = staff.find((u) => u.id === userId);
    const first = !cur.some((r) => inCell(r, moduleId, track));
    setDraft([...cur, {
      id: `${NEW}${++seq}`, userId, username: user?.username ?? null, name: user?.name ?? null,
      moduleId, track, isPrimary: first,
    }]);
  };

  const onRemove = (id: string) => {
    const cur = draft ?? saved;
    const gone = cur.find((r) => r.id === id);
    if (!gone) return;
    let next = cur.filter((r) => r.id !== id);
    if (gone.isPrimary) {
      const heir = next.find((r) => inCell(r, gone.moduleId, gone.track));
      if (heir) next = next.map((r) => (r.id === heir.id ? { ...r, isPrimary: true } : r));
    }
    setDraft(next);
  };

  const onPrimary = (id: string) => {
    const cur = draft ?? saved;
    const pick = cur.find((r) => r.id === id);
    if (!pick) return;
    setDraft(cur.map((r) => (inCell(r, pick.moduleId, pick.track) ? { ...r, isPrimary: r.id === id } : r)));
  };

  const discard = () => setDraft(null);

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    try {
      const kept = new Set(draft.map((r) => r.id));
      for (const r of saved) {
        if (!kept.has(r.id)) await api.delete(`/api/customer-companies/consultants/${r.id}`);
      }
      for (const r of draft) {
        if (!r.id.startsWith(NEW)) continue;
        await api.post(`/api/customer-companies/${companyId}/consultants`, {
          ...addBody, userId: r.userId, moduleId: r.moduleId ?? undefined, track: r.track ?? undefined, isPrimary: !!r.isPrimary,
        });
      }
      // An existing row the draft made primary. (A deleted primary's server-side
      // heir, or a new row posted as primary, is already right.)
      const wasPrimary = new Set(saved.filter((r) => r.isPrimary).map((r) => r.id));
      for (const r of draft) {
        if (!r.id.startsWith(NEW) && r.isPrimary && !wasPrimary.has(r.id)) {
          await api.put(`/api/customer-companies/consultants/${r.id}/primary`, {});
        }
      }
      toast.success('Consultants saved');
    } catch (e: any) { // eslint-disable-line @typescript-eslint/no-explicit-any
      toast.error(e.response?.data?.message || 'Could not save the consultants');
    } finally {
      // Either way the screen shows what the server now holds.
      await qc.invalidateQueries({ queryKey: ['client-consultants', companyId] });
      setDraft(null);
      setSaving(false);
    }
  };

  return { consultants: rows, onAdd, onRemove, onPrimary, dirty, saving, save, discard };
}
