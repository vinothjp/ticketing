import { useEffect, useState, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, Plus, Trash2, X, Upload, Star, Pencil } from 'lucide-react';
import api from '../lib/api';
import { useAuth } from '../context/AuthContext';
import ProductIcon from '@/components/ProductIcon';
import TechConsultantsEditor from '@/components/TechConsultantsEditor';
import { useTechAssistanceEnabled, useTechCategories } from '@/lib/techAssistance';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { staffLabel, staffMatches } from '@/lib/staffLabel';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

type Track = 'TECHNICAL' | 'FUNCTIONAL' | 'OTHERS';
const COLS: { key: Track; label: string }[] = [
  { key: 'TECHNICAL', label: 'Technical' },
  { key: 'FUNCTIONAL', label: 'Functional' },
  { key: 'OTHERS', label: 'Others' },
];
const inCol = (agents: Agent[], col: Track) =>
  col === 'OTHERS' ? agents.filter((a) => a.track !== 'TECHNICAL' && a.track !== 'FUNCTIONAL') : agents.filter((a) => a.track === col);

interface StaffUser { id: string; username: string; name?: string | null }
interface Agent { id: string; track: string; isPrimary: boolean; user: { id: string; username: string; name?: string | null } }
interface Module { id: string; name: string; consultants: Agent[] }
interface Product { techCategories?: string[]; techConsultants?: { category: string; userId: string }[]; id: string; name: string; code: string; description?: string | null; imageUrl?: string | null; consultantMode?: 'PRODUCT' | 'MODULES'; consultants: Agent[]; modules: Module[] }

interface DraftLink { track: string; userId: string }
interface DraftModule { key: string; name: string; agents: DraftLink[] }
const CID = '::';
const addLink = (list: DraftLink[], t: string, userId: string) => (list.some((a) => a.track === t && a.userId === userId) ? list : [...list, { track: t, userId }]);
const removeLink = (list: DraftLink[], cid: string) => { const [track, userId] = cid.split(CID); return list.filter((a) => !(a.track === track && a.userId === userId)); };
const primaryLink = (list: DraftLink[], cid: string) => {
  const [track, userId] = cid.split(CID);
  const target = list.find((a) => a.track === track && a.userId === userId);
  if (!target) return list;
  const rest = list.filter((a) => !(a.track === track && a.userId === userId));
  const at = rest.findIndex((a) => a.track === track);
  return [...rest.slice(0, at === -1 ? rest.length : at), target, ...rest.slice(at === -1 ? rest.length : at)];
};
function draftAgents(list: DraftLink[], staff: StaffUser[]): Agent[] {
  const seen = new Set<string>();
  return list.map((a) => {
    const isPrimary = !seen.has(a.track); seen.add(a.track);
    const u = staff.find((s) => s.id === a.userId);
    return { id: `${a.track}${CID}${a.userId}`, track: a.track, isPrimary, user: { id: a.userId, username: u?.username ?? a.userId, name: u?.name ?? null } };
  });
}

export default function ProductEditorPage() {
  const { id } = useParams<{ id: string }>();
  const isNew = !id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  // A Manager assigns the consultants and technical assistance here (client request);
  // the product itself — name, code, logo, modules, consultant mode — stays the Admins'.
  const isAdmin = !!useAuth().user?.roles.includes('Admin');
  const [details, setDetails] = useState({ name: '', code: '', description: '' });
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [newModule, setNewModule] = useState('');
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<'PRODUCT' | 'MODULES'>('PRODUCT');
  // A switch on a saved product waits here for the admin to confirm it.
  const [pendingMode, setPendingMode] = useState<'PRODUCT' | 'MODULES' | null>(null);
  const [switching, setSwitching] = useState(false);
  const [dAgents, setDAgents] = useState<DraftLink[]>([]);
  const [dModules, setDModules] = useState<DraftModule[]>([]);

  const { data: product } = useQuery<Product>({ queryKey: ['product', id], queryFn: async () => (await api.get(`/api/products/${id}`)).data, enabled: !isNew });
  const { data: staff = [] } = useQuery<StaffUser[]>({ queryKey: ['users'], queryFn: async () => (await api.get('/api/users')).data });
  const techOn = useTechAssistanceEnabled();
  const techCategories = useTechCategories(techOn);

  // Hydrate from the saved product. Keyed on its saved *content*, not the query
  // object: every agent add/remove refetches the product (and so does window
  // focus), which used to re-run this, wiping unsaved name/code edits.
  const detailsKey = product && JSON.stringify([product.id, product.name, product.code, product.description, product.imageUrl]);
  useEffect(() => {
    if (product) {
      setDetails({ name: product.name, code: product.code, description: product.description ?? '' });
      setImageUrl(product.imageUrl ?? null);
    }
  }, [detailsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The Whole product / Modules choice is stored on the product
  // (`consultantMode`). Only that mode's consultants exist — switching a saved
  // product clears the other mode's, here and on every client's product page
  // (client request), so it is confirmed first (`pendingMode`).
  useEffect(() => {
    if (product) setMode(product.consultantMode ?? (product.modules.length > 0 ? 'MODULES' : 'PRODUCT'));
  }, [product?.id, product?.consultantMode]); // eslint-disable-line react-hooks/exhaustive-deps
  const pickMode = (v: string) => {
    const next = v as 'PRODUCT' | 'MODULES';
    if (next === mode) return; // the radio re-emits the current pick
    if (isNew) { setMode(next); return; }
    setPendingMode(next);
  };
  const confirmMode = async () => {
    if (!pendingMode) return;
    setSwitching(true);
    try {
      await api.put(`/api/products/${id}/consultant-mode`, { mode: pendingMode });
      setMode(pendingMode);
      refetch();
      qc.invalidateQueries({ queryKey: ['products'] });
      toast.success(pendingMode === 'MODULES' ? 'Now assigning consultants per module' : 'Now assigning consultants to the whole product');
      setPendingMode(null);
    } catch (e: any) {
      toast.error(e.response?.data?.message || 'Error');
    } finally {
      setSwitching(false);
    }
  };
  // Who the switch removes from this screen — named in the confirmation.
  const leaving = pendingMode === 'MODULES'
    ? (product?.consultants ?? []).map((a) => staffLabel(a.user))
    : (product?.modules ?? []).flatMap((m) => m.consultants.map((a) => staffLabel(a.user)));
  const leavingNames = [...new Set(leaving)];

  const refetch = () => qc.invalidateQueries({ queryKey: ['product', id] });
  const call = async (p: Promise<unknown>, ok?: string) => { try { await p; if (!isNew) refetch(); if (ok) toast.success(ok); } catch (e: any) { toast.error(e.response?.data?.message || 'Error'); } };

  const saveDetails = () => call(api.patch(`/api/products/${id}`, { name: details.name.trim(), code: details.code.trim(), description: details.description.trim() }), 'Saved');
  const onPickImage = (file?: File) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast.error('Choose an image file'); return; }
    if (file.size > 512 * 1024) { toast.error('Image must be under 500 KB'); return; }
    const reader = new FileReader();
    reader.onload = () => { const url = reader.result as string; setImageUrl(url); if (!isNew) call(api.patch(`/api/products/${id}`, { imageUrl: url }), 'Logo updated'); };
    reader.readAsDataURL(file);
  };
  const removeImage = () => { setImageUrl(null); if (!isNew) call(api.patch(`/api/products/${id}`, { imageUrl: null })); };

  const createProduct = async () => {
    if (!details.name.trim() || !details.code.trim()) return;
    setSaving(true);
    try {
      const res = await api.post('/api/products', { name: details.name.trim(), code: details.code.trim(), description: details.description.trim() || undefined, imageUrl: imageUrl || undefined, consultantMode: mode });
      const pid = res.data.id as string;
      if (mode === 'PRODUCT') {
        for (const a of dAgents) await api.post(`/api/products/${pid}/consultants`, { track: a.track, userId: a.userId });
      } else {
        for (const m of dModules) {
          const mid = (await api.post(`/api/products/${pid}/modules`, { name: m.name, tracks: [] })).data.id;
          for (const a of m.agents) await api.post(`/api/products/modules/${mid}/consultants`, { track: a.track, userId: a.userId });
        }
      }
      qc.invalidateQueries({ queryKey: ['products'] });
      toast.success('Product created');
      navigate(listUrl('/admin/products'));
    } catch (e: any) { toast.error(e.response?.data?.message || 'Error'); setSaving(false); }
  };

  // Grid data + handlers
  const productAgents = isNew ? draftAgents(dAgents, staff) : product?.consultants ?? [];
  const modules: Module[] = isNew ? dModules.map((m) => ({ id: m.key, name: m.name, consultants: draftAgents(m.agents, staff) })) : product?.modules ?? [];
  const patchDMod = (key: string, fn: (m: DraftModule) => DraftModule) => setDModules((ms) => ms.map((m) => (m.key === key ? fn(m) : m)));

  const addProductAgent = (track: Track, uid: string) => (isNew ? setDAgents(addLink(dAgents, track, uid)) : call(api.post(`/api/products/${id}/consultants`, { track, userId: uid })));
  const removeProductAgent = (cid: string) => (isNew ? setDAgents(removeLink(dAgents, cid)) : call(api.delete(`/api/products/${id}/consultants/${cid}`)));
  const productPrimary = (cid: string) => (isNew ? setDAgents(primaryLink(dAgents, cid)) : call(api.put(`/api/products/${id}/consultants/${cid}/primary`)));
  const addModuleAgent = (mid: string, track: Track, uid: string) => (isNew ? patchDMod(mid, (m) => ({ ...m, agents: addLink(m.agents, track, uid) })) : call(api.post(`/api/products/modules/${mid}/consultants`, { track, userId: uid })));
  const removeModuleAgent = (mid: string, cid: string) => (isNew ? patchDMod(mid, (m) => ({ ...m, agents: removeLink(m.agents, cid) })) : call(api.delete(`/api/products/modules/${mid}/consultants/${cid}`)));
  const modulePrimary = (mid: string, cid: string) => (isNew ? patchDMod(mid, (m) => ({ ...m, agents: primaryLink(m.agents, cid) })) : call(api.put(`/api/products/modules/${mid}/consultants/${cid}/primary`)));
  const removeModule = (mid: string) => (isNew ? setDModules(dModules.filter((m) => m.key !== mid)) : call(api.delete(`/api/products/modules/${mid}`)));
  const renameModule = (mid: string, name: string) => (isNew ? patchDMod(mid, (m) => ({ ...m, name })) : call(api.patch(`/api/products/modules/${mid}`, { name }), 'Module renamed'));
  const addModule = () => {
    const name = newModule.trim(); if (!name) return;
    if (isNew) { setDModules([...dModules, { key: `d${Date.now()}`, name, agents: [] }]); setNewModule(''); }
    else call(api.post(`/api/products/${id}/modules`, { name, tracks: [] })).then(() => setNewModule(''));
  };

  const canSave = isNew ? !!(details.name.trim() && details.code.trim()) : true;
  const showStructure = isNew || !!product;

  return (
    <div>
      <div className="sticky top-[var(--app-top,3.5rem)] z-10 -mx-8 -mt-8 mb-5 flex items-center justify-between border-b bg-background/95 px-8 py-3 backdrop-blur">
        <Button variant="ghost" size="sm" onClick={() => navigate(listUrl('/admin/products'))} className="-ml-2"><ArrowLeft className="size-4" /> All products</Button>
        <ScreenHelp className="ml-auto" />
        {isAdmin && <Button disabled={!canSave || saving} onClick={isNew ? createProduct : saveDetails}>{isNew ? (saving ? 'Creating…' : 'Create') : 'Save'}</Button>}
      </div>

      <h1 className="mb-5 text-2xl font-bold text-foreground">{isNew ? 'New product' : product?.name ?? 'Product'}</h1>

      <div className="space-y-6">
        <fieldset disabled={!isAdmin} className="space-y-4">
          <div className="flex items-center gap-4">
            <ProductIcon imageUrl={imageUrl} className="size-16" />
            {isAdmin && <div className="space-y-1.5">
              <label className="text-sm font-medium">Logo <span className="font-normal text-muted-foreground">(optional)</span></label>
              <div className="flex items-center gap-2">
                <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border px-3 text-sm hover:bg-muted">
                  <Upload className="size-3.5" /> {imageUrl ? 'Change image' : 'Upload image'}
                  <input type="file" accept="image/*" className="hidden" onChange={(e) => onPickImage(e.target.files?.[0])} />
                </label>
                {imageUrl && <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={removeImage}>Remove</Button>}
              </div>
            </div>}
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div className="col-span-2 space-y-1.5">
              <label className="text-sm font-medium">Product name</label>
              <Input value={details.name} onChange={(e) => setDetails({ ...details, name: e.target.value })} placeholder="e.g. SAP Business One" />
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Code</label>
              <Input value={details.code} onChange={(e) => setDetails({ ...details, code: e.target.value })} placeholder="B1" />
            </div>
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium">Description <span className="font-normal text-muted-foreground">(optional)</span></label>
            <Textarea rows={2} value={details.description} onChange={(e) => setDetails({ ...details, description: e.target.value })} />
          </div>
        </fieldset>

        {showStructure && (
          <>
            <div className="space-y-2">
              <label className="text-sm font-medium">Assign consultants</label>
              <RadioGroup value={mode} onValueChange={pickMode} disabled={!isAdmin} className="flex flex-wrap gap-6">
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="PRODUCT" /> Whole product</label>
                <label className="flex items-center gap-2 text-sm"><RadioGroupItem value="MODULES" /> Modules</label>
              </RadioGroup>
            </div>

            {mode === 'PRODUCT' ? (
              <section className="space-y-3">
                <h2 className="text-base font-semibold text-foreground">Agents</h2>
                <p className="text-sm text-muted-foreground">Type an agent's name in a cell to assign them.</p>
                <AgentGrid
                  rows={[{ key: '__p', name: null, agents: productAgents }]}
                  staff={staff}
                  onAdd={(_, t, uid) => addProductAgent(t, uid)}
                  onRemove={(_, cid) => removeProductAgent(cid)}
                  onPrimary={(_, cid) => productPrimary(cid)}
                />
              </section>
            ) : (
              <section className="space-y-3">
                <h2 className="text-base font-semibold text-foreground">Modules</h2>
                <p className="text-sm text-muted-foreground">Each module row has its own agents per track. Type a name to assign.{!isAdmin && ' Modules themselves are added and renamed by an Admin.'}</p>
                <AgentGrid
                  showModuleCol
                  rows={modules.map((m) => ({ key: m.id, name: m.name, agents: m.consultants, removable: true }))}
                  staff={staff}
                  onAdd={(mid, t, uid) => addModuleAgent(mid, t, uid)}
                  onRemove={(mid, cid) => removeModuleAgent(mid, cid)}
                  onPrimary={(mid, cid) => modulePrimary(mid, cid)}
                  onRemoveRow={isAdmin ? removeModule : undefined}
                  onRenameRow={isAdmin ? renameModule : undefined}
                  addRow={isAdmin ? { value: newModule, onChange: setNewModule, onAdd: addModule } : undefined}
                />
              </section>
            )}
          </>
        )}

        {techOn && (
          <section className="space-y-3">
            <h2 className="text-base font-semibold text-foreground">Technical assistance categories</h2>
            {product ? (
              <>
                <p className="text-sm text-muted-foreground">
                  Tick the categories that apply and add their technical consultants — for the whole product, whatever its modules. The starred one is the head.
                </p>
                <TechConsultantsEditor
                  selectable
                  categories={techCategories}
                  saved={(product.techCategories ?? []).map((category) => ({
                    category,
                    userIds: (product.techConsultants ?? []).filter((r) => r.category === category).map((r) => r.userId),
                  }))}
                  staff={staff}
                  emptyHint="No categories yet — add them under Technical Assistance Category on the Option List screen."
                  onSave={async (next) => {
                    await api.put(`/api/products/${id}/tech-assistance`, { categories: next });
                    await refetch();
                    qc.invalidateQueries({ queryKey: ['products'] });
                  }}
                />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Create the product first, then set its categories here.</p>
            )}
          </section>
        )}
      </div>

      <Dialog open={!!pendingMode} onOpenChange={(o) => { if (!o && !switching) setPendingMode(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{pendingMode === 'MODULES' ? 'Assign consultants per module?' : 'Assign consultants to the whole product?'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm text-muted-foreground">
            <p>
              {pendingMode === 'MODULES'
                ? 'The whole-product consultants are removed'
                : "Every module's consultants are removed"}
              {leavingNames.length > 0 ? <> ({leavingNames.join(', ')})</> : ' (there are none)'}, and so are the
              consultants each client set for this product the {pendingMode === 'MODULES' ? 'whole-product' : 'per-module'} way
              on their product page.
            </p>
            <p>
              You then assign consultants {pendingMode === 'MODULES' ? 'module by module' : 'for the whole product'} — the
              same people can be picked again. Tickets already assigned keep their agent.
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={switching} onClick={() => setPendingMode(null)}>Cancel</Button>
            <Button disabled={switching} onClick={confirmMode}>{switching ? 'Switching…' : 'Switch'}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---- grid ----
function AgentGrid({
  rows, staff, showModuleCol, onAdd, onRemove, onPrimary, onRemoveRow, onRenameRow, addRow,
}: {
  rows: { key: string; name: string | null; agents: Agent[]; removable?: boolean }[];
  staff: StaffUser[]; showModuleCol?: boolean;
  onAdd: (rowKey: string, track: Track, userId: string) => void;
  onRemove: (rowKey: string, cid: string) => void;
  onPrimary: (rowKey: string, cid: string) => void;
  onRemoveRow?: (rowKey: string) => void;
  onRenameRow?: (rowKey: string, name: string) => void;
  addRow?: { value: string; onChange: (v: string) => void; onAdd: () => void };
}) {
  const colCount = (showModuleCol ? 1 : 0) + COLS.length;
  // Inline rename of a module: Enter or leaving the box saves, Escape cancels.
  // An empty or unchanged name is simply dropped.
  const [renaming, setRenaming] = useState<{ key: string; value: string } | null>(null);
  const commitRename = () => {
    if (!renaming) return;
    const name = renaming.value.trim();
    const current = rows.find((r) => r.key === renaming.key)?.name ?? '';
    setRenaming(null);
    if (name && name !== current) onRenameRow?.(renaming.key, name);
  };
  return (
    <div className="overflow-hidden rounded-lg border">
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr className="bg-muted/50 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {showModuleCol && <th className="w-44 border-b px-3 py-2">Module</th>}
            {COLS.map((c) => <th key={c.key} className="border-b border-l px-3 py-2">{c.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="align-top">
              {showModuleCol && (
                <td className="border-b px-3 py-2">
                  {renaming?.key === row.key ? (
                    <input
                      autoFocus
                      value={renaming.value}
                      onChange={(e) => setRenaming({ key: row.key, value: e.target.value })}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); commitRename(); }
                        if (e.key === 'Escape') { e.preventDefault(); setRenaming(null); }
                      }}
                      className="h-7 w-full rounded border border-input bg-background px-2 text-sm font-medium outline-none focus:border-primary"
                    />
                  ) : (
                    <div className="flex items-center justify-between gap-1">
                      <span className="truncate font-medium text-foreground" title={row.name ?? undefined}>{row.name}</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {onRenameRow && (
                          <button title="Rename module" className="text-muted-foreground hover:text-foreground" onClick={() => setRenaming({ key: row.key, value: row.name ?? '' })}><Pencil className="size-3.5" /></button>
                        )}
                        {row.removable && onRemoveRow && (
                          <button title="Delete module" className="text-muted-foreground hover:text-destructive" onClick={() => onRemoveRow(row.key)}><Trash2 className="size-3.5" /></button>
                        )}
                      </div>
                    </div>
                  )}
                </td>
              )}
              {COLS.map((c) => {
                const list = inCol(row.agents, c.key).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
                const taken = new Set(list.map((a) => a.user.id));
                return (
                  <td key={c.key} className="border-b border-l px-2 py-2 align-top">
                    <div className="space-y-1">
                      {/* At most 5 agents tall (5 × 24px rows + 4 × 4px gaps),
                          then the list scrolls; the type-ahead below stays
                          visible outside the scroll box. */}
                      {list.length > 0 && <div className="max-h-[8.5rem] space-y-1 overflow-y-auto pr-0.5">{list.map((a) => (
                        <div key={a.id} className="group flex items-center gap-1 rounded bg-muted px-1.5 py-1 text-xs">
                          {a.isPrimary
                            ? <Star className="size-3 shrink-0 fill-amber-500 text-amber-500" />
                            : <button title="Make primary" className="shrink-0 text-muted-foreground hover:text-amber-500" onClick={() => onPrimary(row.key, a.id)}><Star className="size-3" /></button>}
                          <span className="flex-1 truncate text-foreground" title={staffLabel(a.user)}>{staffLabel(a.user)}</span>
                          <button className="shrink-0 text-muted-foreground hover:text-destructive" onClick={() => onRemove(row.key, a.id)}><X className="size-3" /></button>
                        </div>
                      ))}</div>}
                      <AgentTypeahead staff={staff} exclude={taken} onPick={(uid) => onAdd(row.key, c.key, uid)} />
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
          {addRow && (
            <tr>
              <td className="px-3 py-2" colSpan={colCount}>
                <div className="flex items-center gap-2">
                  <Input className="h-8 max-w-xs" placeholder="New module (e.g. FI, MM, SD)" value={addRow.value}
                    onChange={(e) => addRow.onChange(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addRow.onAdd(); } }} />
                  <Button size="sm" variant="outline" disabled={!addRow.value.trim()} onClick={addRow.onAdd}><Plus className="size-3.5" /> Add module</Button>
                </div>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// Type-to-search agent picker. The dropdown is portalled to <body> with fixed
// positioning so it isn't clipped by the table's overflow (flips up near the edge).
function AgentTypeahead({ staff, exclude, onPick }: { staff: StaffUser[]; exclude: Set<string>; onPick: (userId: string) => void }) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null);
  const matches = staff.filter((u) => !exclude.has(u.id) && staffMatches(u, q)).slice(0, 8);

  const reposition = () => {
    const el = inputRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const DROP_H = 200;
    const below = window.innerHeight - r.bottom;
    const openUp = below < DROP_H + 8 && r.top > below;
    setPos(openUp
      ? { left: r.left, width: r.width, bottom: window.innerHeight - r.top + 4 }
      : { left: r.left, width: r.width, top: r.bottom + 4 });
  };
  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const h = () => reposition();
    window.addEventListener('scroll', h, true);
    window.addEventListener('resize', h);
    return () => { window.removeEventListener('scroll', h, true); window.removeEventListener('resize', h); };
  }, [open, q]);

  return (
    <div className="relative">
      <input
        ref={inputRef}
        value={q}
        onChange={(e) => { setQ(e.target.value); setOpen(true); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        placeholder="+ type agent…"
        className="h-7 w-full rounded border border-input bg-background px-2 text-xs outline-none focus:border-primary"
      />
      {open && matches.length > 0 && pos && createPortal(
        <div
          style={{ position: 'fixed', left: pos.left, top: pos.top, bottom: pos.bottom, width: pos.width, zIndex: 50 }}
          className="max-h-48 min-w-36 overflow-y-auto rounded-md border bg-popover shadow-md">
          {matches.map((u) => (
            <button key={u.id} title={staffLabel(u)} className="block w-full truncate px-2 py-1.5 text-left text-xs hover:bg-muted" onMouseDown={(e) => { e.preventDefault(); onPick(u.id); setQ(''); }}>
              {staffLabel(u)}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}
