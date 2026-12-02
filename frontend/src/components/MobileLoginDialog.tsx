import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { toast } from 'sonner';
import { RefreshCw, Smartphone } from 'lucide-react';
import api from '../lib/api';
import API_BASE from '../config';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

interface QrCode { id: string; token: string; expiresAt: string; ttlSeconds: number }

/**
 * What the QR carries: the server the code belongs to and its one-time secret.
 * The mobile app reads `type` to know it is a sign-in code, posts `token` to
 * `<server>/api/auth/qr-login/redeem`, and receives the same tokens a password
 * login gives. With no API base configured the site is served from the same
 * origin as the API (production behind Caddy), so the page's own origin is it.
 */
const qrPayload = (token: string) =>
  JSON.stringify({ type: 'kt-ticketing-login', v: 1, server: API_BASE || window.location.origin, token });

/**
 * "Sign in on mobile" (client request): a QR code the mobile app scans to sign
 * this user in on their phone. Works once, for two minutes; the dialog watches
 * for the scan and closes itself when it lands.
 */
export default function MobileLoginDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const [code, setCode] = useState<QrCode | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const create = useMutation({
    mutationFn: async () => (await api.post<QrCode>('/api/auth/qr-login')).data,
    onSuccess: (c) => { setCode(c); setNow(Date.now()); },
    onError: (e: any) => toast.error(e.response?.data?.message || 'Could not create a sign-in code'),
  });

  // A fresh code every time the dialog opens; none kept once it closes.
  useEffect(() => {
    if (open) create.mutate();
    else setCode(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const secondsLeft = code ? Math.max(0, Math.ceil((new Date(code.expiresAt).getTime() - now) / 1000)) : 0;
  const live = !!code && secondsLeft > 0;

  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [live]);

  // Has the phone used it yet?
  const { data: status } = useQuery({
    queryKey: ['qr-login-status', code?.id],
    queryFn: async () => (await api.get<{ status: 'pending' | 'used' | 'expired' }>(`/api/auth/qr-login/${code!.id}`)).data,
    enabled: open && live,
    refetchInterval: 2000,
  });
  useEffect(() => {
    if (status?.status === 'used') {
      toast.success('Signed in on your phone');
      onOpenChange(false);
    }
  }, [status?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  const mmss = `${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, '0')}`;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Smartphone className="size-5" /> Sign in on mobile</DialogTitle>
        </DialogHeader>
        <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Open the ticketing app on your phone.</li>
          <li>On the sign-in screen, tap <span className="font-medium text-foreground">Scan QR code</span>.</li>
          <li>Point the camera at this code — you're signed in as yourself.</li>
        </ol>

        <div className="flex flex-col items-center gap-3 py-2">
          <div className="relative rounded-lg border bg-white p-3">
            {code ? (
              <QRCodeSVG value={qrPayload(code.token)} size={220} level="M" className={live ? '' : 'opacity-15 blur-[2px]'} />
            ) : (
              <div className="flex size-[220px] items-center justify-center text-sm text-muted-foreground">
                {create.isPending ? 'Creating code…' : 'No code'}
              </div>
            )}
            {code && !live && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2">
                <span className="text-sm font-medium text-foreground">Code expired</span>
                <Button size="sm" onClick={() => create.mutate()} disabled={create.isPending}>
                  <RefreshCw className="size-4" /> Show a new code
                </Button>
              </div>
            )}
          </div>
          {live && (
            <p className="text-xs text-muted-foreground">
              Works once · expires in <span className="font-medium text-foreground tabular-nums">{mmss}</span>
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Anyone who scans this code signs in as you — don't share it or leave it on screen.
        </p>
      </DialogContent>
    </Dialog>
  );
}
