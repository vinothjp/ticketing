import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { MessagesSquare, Paperclip, Send } from 'lucide-react';
import api from '../../../lib/api';
import { useAuth } from '../../../context/AuthContext';
import { assetUrl } from '@/lib/assetUrl';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useDateFormat } from '@/lib/dateFormat';

interface CrMessage {
  id: string;
  authorUserId?: string | null;
  authorName?: string | null;
  fromCustomer: boolean;
  body: string;
  createdAt: string;
  attachments?: { fileName: string; filePath: string }[] | null;
}

/**
 * A change request's chat — the ticket Conversation's design, chat only. One
 * thread shared by the customer and everyone on the provider's side who can
 * see the CR (Admins, both agents, task and defect assignees); `base` is
 * the staff (`/api/change-requests/:id`) or customer (`/api/my-change-requests/:id`) route.
 */
export default function CrChat({ crId, base }: { crId: string; base: string }) {
  const { fmtDateTime } = useDateFormat();
  const qc = useQueryClient();
  const { user } = useAuth();
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const key = ['cr-messages', crId];

  const { data: messages = [] } = useQuery<CrMessage[]>({
    queryKey: key,
    queryFn: async () => (await api.get(`${base}/messages`)).data,
    refetchInterval: 10000,
  });

  const send = useMutation({
    mutationFn: async () => {
      const fd = new FormData();
      fd.append('body', body);
      files.forEach((f) => fd.append('attachments', f));
      return api.post(`${base}/messages`, fd, { headers: { 'Content-Type': 'multipart/form-data' } });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: key });
      setBody('');
      setFiles([]);
    },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Error sending message'),
  });

  // The thread first, oldest at the top, and the box to reply under it (client request).
  return (
    <div className="space-y-4">
      {messages.length === 0 ? (
        <p className="text-sm text-muted-foreground">No messages yet.</p>
      ) : (
        <div className="space-y-3">
          {messages.map((m) => {
            const mine = !!m.authorUserId && m.authorUserId === user?.id;
            return (
              <div key={m.id} className={cn('flex', mine ? 'justify-end' : 'justify-start')}>
                <div className="max-w-[85%] rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm dark:border-sky-900 dark:bg-sky-950/20">
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <MessagesSquare className="size-3" />
                    <span className="font-medium text-foreground">{m.authorName ?? 'Unknown'}</span>
                    <span>· {fmtDateTime(m.createdAt)}</span>
                    <span>· {m.fromCustomer ? 'customer' : 'support team'}</span>
                  </div>
                  <div className="whitespace-pre-wrap text-foreground">{m.body}</div>
                  {!!m.attachments?.length && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      {m.attachments.map((a) => (
                        <a
                          key={a.filePath}
                          href={assetUrl(a.filePath)!}
                          target="_blank"
                          rel="noreferrer"
                          className="flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-xs hover:bg-accent"
                        >
                          <Paperclip className="size-3" /> {a.fileName}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="rounded-lg border p-3">
        <p className="mb-2 text-xs text-muted-foreground">Shared thread — the customer and everyone working on this change see it and can reply here.</p>
        <Textarea
          rows={3}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          placeholder="Chat about this change request…"
          className="bg-sky-50 dark:bg-sky-950/20"
        />
        <div className="mt-2 flex items-center justify-between gap-2">
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground">
            <Paperclip className="size-4" />
            {files.length ? `${files.length} file(s)` : 'Attach'}
            <input type="file" multiple className="hidden" onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
          </label>
          <Button size="sm" onClick={() => send.mutate()} disabled={!body.trim() || send.isPending}>
            <Send className="size-4" /> {send.isPending ? 'Sending…' : 'Send chat'}
          </Button>
        </div>
      </div>
    </div>
  );
}
