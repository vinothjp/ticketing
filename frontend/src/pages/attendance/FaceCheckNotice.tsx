import { ScanFace, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { FaceRefusal } from './attendanceMeta';

/**
 * A face-check try that was refused (client request): what went wrong and what
 * to try next, how many tries so far, and — after 5 — Send for Admin approval.
 * With no Employee Master photo there is nothing to try: the message alone.
 */
export default function FaceCheckNotice({ refusal, onRequestApproval, sending }: {
  refusal: FaceRefusal; onRequestApproval: () => void; sending?: boolean;
}) {
  if (refusal.code === 'FACE_NO_PHOTO') {
    return (
      <div className="flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
        <ScanFace className="mt-0.5 size-4 shrink-0" /> <span>{refusal.message}</span>
      </div>
    );
  }
  const tries = refusal.failedTries ?? 0;
  const of = refusal.triesBeforeApproval ?? 5;
  return (
    <div className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
      <p className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
        <ScanFace className="mt-0.5 size-4 shrink-0" /> <span>{refusal.message}</span>
      </p>
      {refusal.canRequestApproval ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">Still not matching? An Admin can approve it — nothing is recorded until they do.</span>
          <Button size="sm" variant="outline" disabled={sending} onClick={onRequestApproval}>
            <Send className="size-3.5" /> {sending ? 'Sending…' : 'Send for Admin approval'}
          </Button>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">Try {tries} of {of} — retake your photo and try again.{tries < of ? ` After ${of} tries you can send it for Admin approval.` : ''}</p>
      )}
    </div>
  );
}
