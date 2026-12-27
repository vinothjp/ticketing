import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ImagePlus, Info, X } from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BUG_SEVERITIES, BUG_SEVERITY_LABEL, type BugAccess } from './bugMeta';
import { listUrl } from '@/lib/listState';
import ScreenHelp from '@/components/ScreenHelp';

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;

/** Report a bug — a full page, like New Ticket. It goes to the Organization screen's developer. */
export default function BugCreatePage() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [subject, setSubject] = useState('');
  const [screen, setScreen] = useState('');
  const [severity, setSeverity] = useState('');
  const [description, setDescription] = useState('');
  const [files, setFiles] = useState<File[]>([]);

  const { data: access } = useQuery<BugAccess>({
    queryKey: ['bug-reports', 'access'],
    queryFn: async () => (await api.get('/api/bug-reports/access')).data,
  });

  const create = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append('subject', subject.trim());
      fd.append('screen', screen.trim());
      fd.append('severity', severity);
      fd.append('description', description.trim());
      files.forEach((f) => fd.append('files', f));
      return (await api.post('/api/bug-reports', fd)).data as { id: string; bugNumber: string };
    },
    onSuccess: (bug) => {
      qc.invalidateQueries({ queryKey: ['bug-reports'] });
      toast.success(`Bug ${bug.bugNumber} reported`);
      navigate(`/bug-reports/${bug.id}`);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not report the bug'),
  });

  const addFiles = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    const images = picked.filter((f) => f.type.startsWith('image/'));
    if (images.length < picked.length) toast.error('Screenshots must be images');
    const small = images.filter((f) => f.size <= MAX_BYTES);
    if (small.length < images.length) toast.error('Each screenshot can be up to 10 MB');
    const next = [...files, ...small].slice(0, MAX_FILES);
    if (files.length + small.length > MAX_FILES) toast.error(`Up to ${MAX_FILES} screenshots`);
    setFiles(next);
    if (fileRef.current) fileRef.current.value = '';
  };

  const submit = () => {
    if (!subject.trim()) return toast.error('Enter a subject');
    if (!screen.trim()) return toast.error('Say which screen or page the bug is on');
    if (!severity) return toast.error('Pick a severity');
    if (!description.trim()) return toast.error('Describe the bug');
    create.mutate();
  };

  return (
    <div>
      <div className="mb-3 flex items-center justify-between gap-3">
        <Button variant="ghost" size="sm" asChild className="-ml-2">
          <Link to={listUrl('/bug-reports')}><ArrowLeft className="size-4" /> All bug reports</Link>
        </Button>
        <ScreenHelp />
      </div>
      <h1 className="mb-1 text-2xl font-bold text-foreground">Report a bug</h1>
      <p className="mb-5 flex items-center gap-1.5 text-sm text-muted-foreground">
        <Info className="size-4" />
        {access?.developer
          ? <>It goes to <span className="font-medium text-foreground">{access.developer.name}</span>, the developer, who updates you as it is fixed.</>
          : 'No developer is set on the Organization screen yet — the Admins are told of it.'}
      </p>

      <Card>
        <CardContent className="space-y-4 py-5">
          <div className="space-y-1.5">
            <Label htmlFor="bug-subject">Subject <span className="text-destructive">*</span></Label>
            <Input id="bug-subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} placeholder="e.g. Status dropdown is empty" />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="bug-screen">Screen / page <span className="text-destructive">*</span></Label>
              <Input id="bug-screen" value={screen} maxLength={200} onChange={(e) => setScreen(e.target.value)} placeholder="e.g. Tickets › Ticket detail" />
            </div>
            <div className="space-y-1.5">
              <Label>Severity <span className="text-destructive">*</span></Label>
              <Select value={severity} onValueChange={(v) => { if (v) setSeverity(v); }}>
                <SelectTrigger className="w-full"><SelectValue placeholder="Pick a severity" /></SelectTrigger>
                <SelectContent>
                  {BUG_SEVERITIES.map((s) => <SelectItem key={s} value={s}>{BUG_SEVERITY_LABEL[s]}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bug-description">Description <span className="text-destructive">*</span></Label>
            <Textarea
              id="bug-description" rows={7} value={description} onChange={(e) => setDescription(e.target.value)}
              placeholder="What did you do, what did you expect, and what happened instead?"
            />
          </div>
          <div className="space-y-1.5">
            <Label>Screenshots</Label>
            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => addFiles(e.target.files)} />
            <div className="flex flex-wrap items-center gap-2">
              {files.map((f, i) => (
                <span key={`${f.name}-${i}`} className="flex items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs text-foreground">
                  {f.name}
                  <button type="button" className="text-muted-foreground hover:text-foreground" title="Remove"
                    onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                    <X className="size-3" />
                  </button>
                </span>
              ))}
              {files.length < MAX_FILES && (
                <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                  <ImagePlus className="size-4" /> Add screenshot
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">Images only, up to {MAX_FILES}, 10 MB each.</p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" asChild><Link to={listUrl('/bug-reports')}>Cancel</Link></Button>
            <Button onClick={submit} disabled={create.isPending}>{create.isPending ? 'Reporting…' : 'Report bug'}</Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
