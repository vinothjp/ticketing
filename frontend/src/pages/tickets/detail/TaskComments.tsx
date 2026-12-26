import { useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Trash2, Paperclip, X } from 'lucide-react';
import { assetUrl } from '@/lib/assetUrl';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

import { useTicketComments } from './ticketQueries';
import { useDateFormat } from '@/lib/dateFormat';

/**
 * One comment thread: the list, and the box to add to it.
 *
 * `taskId` picks which thread — omitted, this is the ticket's own. The same
 * component serves the task detail dialog and every group on the Comments tab,
 * so a comment reads and posts identically wherever it is written.
 */
export default function TaskComments({
  ticketId,
  taskId,
  placeholder = 'Add a comment…',
  emptyLabel = 'No comments yet.',
  readOnly = false,
}: {
  ticketId: string;
  taskId?: string;
  placeholder?: string;
  emptyLabel?: string;
  /** Read the thread only — no box to post (a client's account manager). */
  readOnly?: boolean;
}) {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { fmtDateTime } = useDateFormat();
  const isAdmin = !!user?.roles.includes('Admin');
  const [draft, setDraft] = useState('');
  // Files to post with the comment — task threads only (client request).
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const canAttach = !!taskId;

  const { data: all = [] } = useTicketComments(ticketId);
  const comments = all.filter((c) => (taskId ? c.taskId === taskId : !c.taskId));

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['ticket-comments', ticketId] });
    // The task row carries a comment count, and History gains an entry.
    qc.invalidateQueries({ queryKey: ['ticket-tasks', ticketId] });
    qc.invalidateQueries({ queryKey: ['ticket-task'] });
    qc.invalidateQueries({ queryKey: ['ticket-activity', ticketId] });
  };
  const post = useMutation({
    mutationFn: () => {
      if (!files.length) return api.post(`/api/tickets/${ticketId}/comments`, { body: draft.trim(), taskId });
      const form = new FormData();
      if (draft.trim()) form.append('body', draft.trim());
      if (taskId) form.append('taskId', taskId);
      files.forEach((f) => form.append('files', f));
      return api.post(`/api/tickets/${ticketId}/comments`, form);
    },
    onSuccess: () => { invalidate(); setDraft(''); setFiles([]); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error posting comment'),
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.delete(`/api/tickets/${ticketId}/comments/${id}`),
    onSuccess: invalidate,
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error deleting comment'),
  });

  const ready = !!draft.trim() || files.length > 0;
  const submit = () => { if (ready && !post.isPending) post.mutate(); };
  const addFiles = (list: FileList | null) => {
    const picked = Array.from(list ?? []);
    const tooBig = picked.find((f) => f.size > 10 * 1024 * 1024);
    if (tooBig) toast.error(`${tooBig.name} is larger than 10 MB`);
    setFiles((cur) => [...cur, ...picked.filter((f) => f.size <= 10 * 1024 * 1024)].slice(0, 5));
    if (fileInput.current) fileInput.current.value = '';
  };

  return (
    <div className="space-y-3">
      {comments.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyLabel}</p>
      ) : (
        comments.map((c) => (
          <div key={c.id} className="rounded-lg bg-muted/50 p-2.5">
            <div className="mb-0.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">{c.authorName || 'Someone'}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {fmtDateTime(c.createdAt)}
                {(isAdmin || c.authorUserId === user?.id) && (
                  <button type="button" title="Delete comment" onClick={() => remove.mutate(c.id)}>
                    <Trash2 className="size-3.5 hover:text-destructive" />
                  </button>
                )}
              </span>
            </div>
            {c.body && <p className="text-sm whitespace-pre-wrap text-foreground">{c.body}</p>}
            {!!c.attachments?.length && (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {c.attachments.map((a) => (
                  <a
                    key={a.filePath}
                    href={assetUrl(a.filePath)!}
                    target="_blank"
                    rel="noreferrer"
                    className="flex max-w-64 items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs text-foreground hover:bg-accent"
                    title={a.fileName}
                  >
                    <Paperclip className="size-3 shrink-0" /> <span className="truncate">{a.fileName}</span>
                  </a>
                ))}
              </div>
            )}
          </div>
        ))
      )}
      {!readOnly && files.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <span key={`${f.name}-${i}`} className="flex max-w-64 items-center gap-1 rounded-full border bg-background px-2.5 py-1 text-xs" title={f.name}>
              <Paperclip className="size-3 shrink-0" /> <span className="truncate">{f.name}</span>
              <button type="button" title="Remove" onClick={() => setFiles((cur) => cur.filter((_, j) => j !== i))}>
                <X className="size-3 hover:text-destructive" />
              </button>
            </span>
          ))}
        </div>
      )}
      {!readOnly && <div className="flex gap-2">
        {canAttach && (
          <>
            <input ref={fileInput} type="file" multiple className="hidden" onChange={(e) => addFiles(e.target.files)} />
            <Button
              type="button" size="icon" variant="outline" className="size-9 shrink-0"
              title="Attach files (up to 5, 10 MB each)"
              disabled={files.length >= 5}
              onClick={() => fileInput.current?.click()}
            >
              <Paperclip className="size-4" />
            </Button>
          </>
        )}
        <Input
          className="h-9"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
          placeholder={placeholder}
        />
        <Button size="sm" onClick={submit} disabled={!ready || post.isPending}>Post</Button>
      </div>}
    </div>
  );
}
