import { useUnsavedTab } from '@/components/workTabsContext';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Star, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Combobox } from '@/components/ui/combobox';
import { staffLabel } from '@/lib/staffLabel';
import type { TechAssignment, TechCategory } from '@/lib/techAssistance';

interface Staff { id: string; username: string; name?: string | null; isActive?: boolean }

/**
 * Technical consultants per Technical Assistance Category, for a product or one
 * client's product. Whole-product, whatever the modules. A draft until **Save
 * technical consultants**; the starred (first) person is the category's head.
 * With `selectable`, each category also has an "applies to this product" tick.
 * With `onChange` it is controlled instead: `saved` is the live value, every edit
 * is handed up, and there is no Save button — the Assign page saves it with the
 * product.
 */
export default function TechConsultantsEditor({
  categories, saved, staff, selectable = false, readOnly = false, emptyHint, offLabel = 'Does not apply to this product', onSave, onChange,
}: {
  categories: TechCategory[];
  saved: TechAssignment[];
  staff: Staff[];
  selectable?: boolean;
  readOnly?: boolean;
  emptyHint: string;
  /** What an unticked category's row says (with `selectable`). */
  offLabel?: string;
  onSave?: (next: TechAssignment[]) => Promise<unknown>;
  /** Controlled mode: no own draft, no Save button. */
  onChange?: (next: TechAssignment[]) => void;
}) {
  // Keyed on the saved content, so a refetch never discards unsaved picks.
  const savedKey = JSON.stringify(saved);
  const [ownDraft, setOwnDraft] = useState<TechAssignment[]>(saved);
  const draft = onChange ? saved : ownDraft;
  const setDraft = (fn: TechAssignment[] | ((d: TechAssignment[]) => TechAssignment[])) => {
    const next = typeof fn === 'function' ? fn(draft) : fn;
    if (onChange) onChange(next); else setOwnDraft(next);
  };
  const [saving, setSaving] = useState(false);
  useEffect(() => { setOwnDraft(saved); }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const normal = (list: TechAssignment[]) =>
    JSON.stringify([...list].sort((a, b) => a.category.localeCompare(b.category)).map((a) => [a.category, a.userIds]));
  const dirty = !onChange && normal(draft) !== normal(saved);
  useUnsavedTab(dirty);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const usersOf = (category: string) => draft.find((a) => a.category === category)?.userIds ?? [];
  const setUsers = (category: string, userIds: string[]) =>
    setDraft((d) => (d.some((a) => a.category === category)
      ? d.map((a) => (a.category === category ? { category, userIds } : a))
      : [...d, { category, userIds }]));
  const toggle = (category: string, on: boolean) =>
    setDraft((d) => (on ? [...d, { category, userIds: [] }] : d.filter((a) => a.category !== category)));
  const nameOf = (id: string) => {
    const u = staff.find((s) => s.id === id);
    return u ? staffLabel(u) : 'Unknown user';
  };

  const save = async () => {
    setSaving(true);
    try {
      await onSave?.(draft);
      toast.success('Technical consultants saved');
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Error saving technical consultants');
    } finally {
      setSaving(false);
    }
  };

  if (categories.length === 0) return <p className="text-sm text-muted-foreground">{emptyHint}</p>;

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-lg border">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="bg-muted/50 text-left text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              <th className="w-64 border-b px-3 py-2">Category</th>
              <th className="border-b border-l px-3 py-2">Technical consultants</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => {
              const applies = !selectable || draft.some((a) => a.category === c.value);
              const users = usersOf(c.value);
              return (
                <tr key={c.value} className="align-top">
                  <td className="border-b px-3 py-2.5 font-medium text-foreground">
                    {selectable ? (
                      <label className="flex items-center gap-2">
                        <Checkbox
                          checked={applies}
                          disabled={readOnly}
                          onCheckedChange={(v) => toggle(c.value, v === true)}
                        />
                        {c.label}
                      </label>
                    ) : c.label}
                  </td>
                  <td className="border-b border-l px-3 py-2">
                    {!applies ? (
                      <span className="text-muted-foreground">{offLabel}</span>
                    ) : (
                      <div className="flex flex-wrap items-center gap-2">
                        {users.map((id, i) => (
                          <span key={id} className="flex items-center gap-1 rounded bg-muted px-1.5 py-1 text-xs">
                            {i === 0 ? (
                              <span title="Head of this category"><Star className="size-3 fill-amber-500 text-amber-500" /></span>
                            ) : (
                              <button
                                type="button" title="Make head" disabled={readOnly}
                                className="text-muted-foreground hover:text-amber-500"
                                onClick={() => setUsers(c.value, [id, ...users.filter((u) => u !== id)])}
                              >
                                <Star className="size-3" />
                              </button>
                            )}
                            <span className="text-foreground">{nameOf(id)}</span>
                            {!readOnly && (
                              <button
                                type="button" title="Remove" className="text-muted-foreground hover:text-destructive"
                                onClick={() => setUsers(c.value, users.filter((u) => u !== id))}
                              >
                                <X className="size-3" />
                              </button>
                            )}
                          </span>
                        ))}
                        {!readOnly && (
                          <div className="w-56">
                            <Combobox
                              value=""
                              options={staff
                                .filter((s) => s.isActive !== false && !users.includes(s.id))
                                .map((s) => ({ value: s.id, label: staffLabel(s) }))}
                              onChange={(v) => { if (v) setUsers(c.value, [...users, v]); }}
                              placeholder="+ type agent…"
                              emptyText="No agent matches that"
                              maxRows={5}
                            />
                          </div>
                        )}
                        {readOnly && users.length === 0 && <span className="text-muted-foreground">—</span>}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!readOnly && !onChange && (
        <div className="flex justify-end gap-2">
          {dirty && <Button variant="ghost" size="sm" disabled={saving} onClick={() => setDraft(saved)}>Discard</Button>}
          <Button size="sm" disabled={!dirty || saving} onClick={save}>
            {saving ? 'Saving…' : 'Save technical consultants'}
          </Button>
        </div>
      )}
    </div>
  );
}
