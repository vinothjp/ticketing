import { useQuery } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { Download, Smartphone } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * Where the Android app is published. The APK is not in git: the deploy copies
 * the signed build into `frontend/public/downloads/` before the web image is
 * built, so Vite ships it beside the site and Caddy serves it from `/srv`.
 */
export const APK_PATH = '/downloads/kt-tickets.apk';

/**
 * "Download mobile app" (team lead's request): on a phone the button downloads
 * the APK straight away; on a computer the QR carries the same link to the phone.
 * Android only — an iPhone cannot install an APK.
 */
export default function MobileAppDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const url = `${window.location.origin}${APK_PATH}`;
  // A build without the APK must not hand out a link: the SPA fallback would
  // answer it with index.html, which the phone would save as a broken app.
  const check = useQuery({
    queryKey: ['mobile-app-apk'],
    enabled: open,
    staleTime: 0,
    retry: false,
    queryFn: async () => {
      // One byte, not HEAD: Vite's dev server stalls on a HEAD of a large file.
      const r = await fetch(APK_PATH, { headers: { Range: 'bytes=0-0' }, cache: 'no-store' });
      await r.body?.cancel();
      return r.ok && !(r.headers.get('content-type') ?? '').includes('text/html');
    },
  });
  const state = check.isPending ? 'checking' : check.data ? 'ready' : 'missing';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Smartphone className="size-5" /> Download the mobile app
          </DialogTitle>
        </DialogHeader>

        {state === 'checking' && <p className="py-6 text-center text-sm text-muted-foreground">Checking…</p>}

        {state === 'missing' && (
          <p className="py-6 text-center text-sm text-muted-foreground">
            The mobile app isn’t available for download yet. Please ask your administrator.
          </p>
        )}

        {state === 'ready' && (
          <div className="space-y-4">
            <div className="flex flex-col items-center gap-2">
              <div className="rounded-lg border bg-white p-3">
                <QRCodeSVG value={url} size={180} />
              </div>
              <p className="text-center text-xs text-muted-foreground">
                On a computer? Scan this with your phone’s camera to download the app there.
              </p>
            </div>

            <Button asChild className="w-full">
              <a href={APK_PATH} download="kt-tickets.apk">
                <Download className="size-4" /> Download for Android
              </a>
            </Button>

            <ol className="list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
              <li>Open the downloaded file on your phone.</li>
              <li>If Android asks, allow installing apps from your browser (asked once).</li>
              <li>Install, open the app and sign in — or use <span className="font-medium text-foreground">Sign in on mobile</span> in this menu.</li>
            </ol>
            <p className="text-xs text-muted-foreground">Android phones only — iPhones cannot install this app.</p>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
