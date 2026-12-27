import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowLeft, ArrowUp, Eye, Plus, RotateCcw, Trash2 } from 'lucide-react';
import api from '../../lib/api';
import { useConfirm } from '@/hooks/useConfirm';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Combobox } from '@/components/ui/combobox';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NOTIFICATION_EVENTS, recipientLabel } from './notificationMeta';
import ScreenHelp from '@/components/ScreenHelp';

interface FieldRef { key: string; label: string; value?: string }
interface Section { title: string; body: string }
interface Template {
  subject: string; intro: string; tableHeading?: string | null; fields: FieldRef[]; sections: Section[];
  outro?: string | null; thanks?: string | null; signOff?: string | null; linkLabel?: string | null; custom?: boolean;
}
interface EventTemplates {
  event: string;
  /** An "Other" email's name and its fixed recipient's. */
  label?: string | null;
  recipientLabels?: Record<string, string>;
  domain: string;
  fields: { key: string; label: string }[];
  placeholders: { key: string; hint: string }[];
  recipients: { recipient: string; variants: { variant: string; label: string | null; template: Template }[] }[];
}

const blankToNull = (s?: string | null) => (s?.trim() ? s : null);
const strip = (t: Template) => ({
  subject: t.subject, intro: t.intro, tableHeading: blankToNull(t.tableHeading), fields: t.fields, sections: t.sections,
  outro: blankToNull(t.outro), thanks: blankToNull(t.thanks), signOff: blankToNull(t.signOff), linkLabel: blankToNull(t.linkLabel),
});

/**
 * One event's email templates (client request): the recipients the event emails
 * on Email Configuration down the left, the email the picked one receives on the
 * right — subject, opening, details rows, sections, closing — with placeholders
 * and a preview. Nothing is hard-coded: an unedited template is the built-in
 * wording the app always sent; Reset puts it back.
 */
export default function EmailTemplatePage() {
  const { event = '' } = useParams<{ event: string }>();
  const qc = useQueryClient();
  const { confirm, ConfirmDialog } = useConfirm();
  const key = ['email-templates', event];
  const { data, isLoading, error } = useQuery<EventTemplates>({
    queryKey: key, queryFn: async () => (await api.get(`/api/email-templates/${event}`)).data,
  });

  const [recipient, setRecipient] = useState<string | null>(null);
  const [variant, setVariant] = useState('');
  const [draft, setDraft] = useState<Template | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);

  const currentRecipient = data?.recipients.find((r) => r.recipient === recipient);
  // A recipient whose email depends on the situation has one template per variant.
  const current = currentRecipient?.variants.find((v) => v.variant === variant) ?? currentRecipient?.variants[0];
  useEffect(() => {
    if (!data || recipient) return;
    if (data.recipients[0]) { setRecipient(data.recipients[0].recipient); setVariant(data.recipients[0].variants[0]?.variant ?? ''); }
  }, [data, recipient]);
  // Load the picked recipient's saved template into the draft.
  const savedKey = current ? JSON.stringify(strip(current.template)) : '';
  useEffect(() => {
    if (current) { setDraft(structuredClone(current.template)); setPreview(null); }
  }, [recipient, current?.variant, savedKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const q = current?.variant ? `?variant=${encodeURIComponent(current.variant)}` : '';
  const dirty = !!draft && !!current && JSON.stringify(strip(draft)) !== savedKey;

  const err = (e: any) => toast.error(e.response?.data?.message || 'Could not save the template');
  const save = useMutation({
    mutationFn: () => api.put(`/api/email-templates/${event}/${recipient}${q}`, strip(draft!)),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); toast.success('Template saved'); },
    onError: err,
  });
  const reset = useMutation({
    mutationFn: () => api.delete(`/api/email-templates/${event}/${recipient}${q}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: key }); toast.success('Template reset to the default wording'); },
    onError: err,
  });
  const showPreview = useMutation({
    mutationFn: async () => (await api.post(`/api/email-templates/${event}/preview`, { recipient, variant: current?.variant || undefined, ...strip(draft!) })).data,
    onSuccess: (d: { subject: string; html: string }) => setPreview(d),
    onError: err,
  });

  const leave = async () => !dirty || confirm({ title: 'Discard changes?', description: 'This template has unsaved changes.', confirmText: 'Discard', destructive: true });
  const pick = async (r: string) => {
    if (r === recipient || !(await leave())) return;
    setRecipient(r);
    setVariant(data?.recipients.find((x) => x.recipient === r)?.variants[0]?.variant ?? '');
  };
  const pickVariant = async (v: string) => {
    if (v === current?.variant || !(await leave())) return;
    setVariant(v);
  };
  const set = (p: Partial<Template>) => setDraft((d) => (d ? { ...d, ...p } : d));
  const unusedFields = useMemo(() => (data?.fields ?? []).filter((f) => !draft?.fields.some((x) => x.key === f.key)), [data, draft]);
  const label = data?.label ?? NOTIFICATION_EVENTS.find((e) => e.value === event)?.label ?? event;
  const nameOf = (r: string) => data?.recipientLabels?.[r] ?? recipientLabel(r);

  const moveField = (i: number, by: -1 | 1) => setDraft((d) => {
    if (!d) return d;
    const f = [...d.fields]; const j = i + by;
    if (j < 0 || j >= f.length) return d;
    [f[i], f[j]] = [f[j], f[i]];
    return { ...d, fields: f };
  });

  return (
    <div className="space-y-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <Link to="/admin/email-configuration" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" /> Email Configuration
        </Link>
        <ScreenHelp />
      </div>
      <div>
        <h1 className="text-2xl font-bold">{label}</h1>
        <p className="mt-1 text-sm text-muted-foreground">The email each recipient of this event receives. Pick a recipient to see and edit theirs.</p>
      </div>

      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p>
        : error ? <p className="text-sm text-destructive">This event has no email template.</p>
        : !data?.recipients.length ? (
          <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
            Nobody is emailed on this event. Add a recipient with Email ticked on Email Configuration first.
          </p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[16rem_minmax(0,1fr)]">
            {/* Recipients, then the placeholders to type into the email (client request: left panel). */}
            <div className="h-fit space-y-4 lg:sticky lg:top-4">
            <div className="overflow-hidden rounded-xl border">
              <div className="border-b bg-muted/40 px-4 py-2 text-sm font-semibold">Recipients</div>
              <ul className="p-1">
                {data.recipients.map((r) => (
                  <li key={r.recipient}>
                    <button type="button" onClick={() => pick(r.recipient)}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-sm ${r.recipient === recipient ? 'bg-primary/10 font-medium text-primary' : 'hover:bg-muted'}`}>
                      {nameOf(r.recipient)}
                      {r.variants.some((v) => v.template.custom) && <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-400">Edited</span>}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            {/* Placeholders */}
            <div className="rounded-xl border p-3">
              <div className="mb-2 text-sm font-semibold">Placeholders</div>
              <p className="mb-2 text-xs text-muted-foreground">
                Type these into any text above; click one to copy it. A value an event doesn't have comes out empty.
                {' '}<code>{'{{name|words}}'}</code> uses the words when there is no value; <code>{'{{#name}}…{{/name}}'}</code> shows the inside only when there is one.
              </p>
              <div className="flex flex-wrap gap-1.5">
                {data.placeholders.map((p) => (
                  <button key={p.key} type="button" title={p.hint}
                    onClick={() => { void navigator.clipboard?.writeText(`{{${p.key}}}`); toast.success(`Copied {{${p.key}}}`); }}
                    className="rounded-full border bg-background px-2.5 py-1 font-mono text-xs hover:bg-muted">{`{{${p.key}}}`}</button>
                ))}
              </div>
            </div>

            </div>

            {/* Editor */}
            {draft && (
              <div className="space-y-4">
                {/* The situations this recipient's email differs in. */}
                {(currentRecipient?.variants.length ?? 0) > 1 && (
                  <div className="flex flex-wrap gap-1 rounded-lg border bg-muted/30 p-1">
                    {currentRecipient!.variants.map((v) => (
                      <button key={v.variant} type="button" onClick={() => pickVariant(v.variant)}
                        className={`rounded-md px-3 py-1.5 text-sm ${v.variant === current?.variant ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                        {v.label}{v.template.custom ? ' •' : ''}
                      </button>
                    ))}
                  </div>
                )}
                <div className="overflow-hidden rounded-xl border">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-4 py-2">
                    <span className="text-sm font-semibold">Email to {nameOf(recipient!)}{current?.label ? ` · ${current.label}` : ''}</span>
                    <div className="flex items-center gap-2">
                      {current?.template.custom && (
                        <Button size="sm" variant="ghost" disabled={reset.isPending}
                          onClick={async () => { if (await confirm({ title: 'Reset to the default wording?', description: 'Your edits to this email are discarded.', confirmText: 'Reset', destructive: true })) reset.mutate(); }}>
                          <RotateCcw className="size-3.5" /> Reset to default
                        </Button>
                      )}
                      <Button size="sm" variant="outline" disabled={showPreview.isPending} onClick={() => showPreview.mutate()}><Eye className="size-3.5" /> Preview</Button>
                      <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? 'Saving…' : 'Save'}</Button>
                    </div>
                  </div>
                  <div className="space-y-4 p-4">
                    <F label="Subject"><Input value={draft.subject} onChange={(e) => set({ subject: e.target.value })} /></F>
                    <F label="Opening text" hint="Starts after “Dear <name>,”. A blank line starts a new paragraph.">
                      <Textarea rows={4} value={draft.intro} onChange={(e) => set({ intro: e.target.value })} />
                    </F>

                    {/* Details table */}
                    <div className="space-y-2 rounded-lg border p-3">
                      <F label="Details table heading" hint="Leave empty for no table.">
                        <Input value={draft.tableHeading ?? ''} onChange={(e) => set({ tableHeading: e.target.value })} />
                      </F>
                      <div className="space-y-1.5">
                        {draft.fields.map((f, i) => (
                          <div key={`${f.key}-${i}`} className="flex items-center gap-2">
                            <Input className="h-8" value={f.label} placeholder="Row label" onChange={(e) => set({ fields: draft.fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                            {f.key === 'text' ? (
                              <Input className="h-8" value={f.value ?? ''} placeholder="Text, e.g. {{reason}}" onChange={(e) => set({ fields: draft.fields.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                            ) : (
                              <span className="w-28 shrink-0 truncate text-xs text-muted-foreground" title={f.key}>{data.fields.find((x) => x.key === f.key)?.label ?? f.key}</span>
                            )}
                            <Button size="icon" variant="ghost" className="size-8" disabled={i === 0} onClick={() => moveField(i, -1)} title="Move up"><ArrowUp className="size-4" /></Button>
                            <Button size="icon" variant="ghost" className="size-8" disabled={i === draft.fields.length - 1} onClick={() => moveField(i, 1)} title="Move down"><ArrowDown className="size-4" /></Button>
                            <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Remove row"
                              onClick={() => set({ fields: draft.fields.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
                          </div>
                        ))}
                        {/* Typeable, at most 5 rows then it scrolls (client request) — a native
                            select can't cap its list. Stays on its placeholder: a pick adds a row. */}
                        <Combobox
                          value=""
                          options={[{ value: '__text', label: 'A row of your own text' }, ...unusedFields.map((f) => ({ value: f.key, label: f.label }))]}
                          onChange={(v) => {
                            if (v === '__text') return set({ fields: [...draft.fields, { key: 'text', label: '', value: '' }] });
                            const f = data.fields.find((x) => x.key === v);
                            if (f) set({ fields: [...draft.fields, { key: f.key, label: f.label }] });
                          }}
                          placeholder="+ Add a row…"
                          maxRows={5}
                          className="w-64"
                        />
                      </div>
                    </div>

                    {/* Sections */}
                    <div className="space-y-2 rounded-lg border p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">Sections</span>
                        <Button size="sm" variant="outline" onClick={() => set({ sections: [...draft.sections, { title: '', body: '' }] })}><Plus className="size-3.5" /> Add section</Button>
                      </div>
                      <p className="text-xs text-muted-foreground">Titled blocks under the table. A section whose text comes out empty is left out of the email.</p>
                      {draft.sections.map((s, i) => (
                        <div key={i} className="space-y-1.5 rounded-md bg-muted/30 p-2">
                          <div className="flex items-center gap-2">
                            <Input className="h-8" placeholder="Title" value={s.title} onChange={(e) => set({ sections: draft.sections.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
                            <Button size="icon" variant="ghost" className="size-8 text-destructive hover:text-destructive" title="Remove section"
                              onClick={() => set({ sections: draft.sections.filter((_, j) => j !== i) })}><Trash2 className="size-4" /></Button>
                          </div>
                          <Textarea rows={2} placeholder="Text, e.g. {{comment}}" value={s.body} onChange={(e) => set({ sections: draft.sections.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)) })} />
                        </div>
                      ))}
                    </div>

                    <F label="Closing text"><Textarea rows={2} value={draft.outro ?? ''} onChange={(e) => set({ outro: e.target.value })} /></F>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <F label="Link label" hint="“<label>: <link>”; empty = no link."><Input value={draft.linkLabel ?? ''} onChange={(e) => set({ linkLabel: e.target.value })} /></F>
                      <F label="Thank-you line"><Input value={draft.thanks ?? ''} onChange={(e) => set({ thanks: e.target.value })} /></F>
                      <F label="Sign-off" hint="Default “Best Regards”."><Input value={draft.signOff ?? ''} onChange={(e) => set({ signOff: e.target.value })} /></F>
                    </div>
                  </div>
                </div>

              </div>
            )}
          </div>
        )}
      {/* The preview opens over the editor (client request), not below it. */}
      <Dialog open={!!preview} onOpenChange={(o) => !o && setPreview(null)}>
        <DialogContent className="flex max-w-3xl flex-col overflow-hidden p-0 sm:max-w-3xl">
          <DialogHeader className="border-b px-4 py-3">
            <DialogTitle className="text-base">Preview</DialogTitle>
            <p className="text-sm"><span className="text-muted-foreground">Subject:</span> {preview?.subject}</p>
          </DialogHeader>
          <iframe title="Email preview" sandbox="" srcDoc={preview?.html ?? ''} className="h-[60vh] w-full bg-white" />
        </DialogContent>
      </Dialog>
      {ConfirmDialog}
    </div>
  );
}

function F({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <label className="text-sm font-medium">{label}</label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
