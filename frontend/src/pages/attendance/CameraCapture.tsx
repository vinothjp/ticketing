import { useEffect, useRef, useState } from 'react';
import { Camera, RotateCcw, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { assetUrl } from '@/lib/assetUrl';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

/**
 * A live photo from the device camera (client request: no upload, no gallery).
 * The front camera opens in the dialog (`facing="environment"` asks for the
 * back one — an odometer photo); Capture freezes a frame, Retake goes back to
 * the live view, Use photo hands the JPEG over.
 */
export default function CameraCapture({ open, title, onClose, onCaptured, facing = 'user', reference }: {
  open: boolean; title: string; onClose: () => void; onCaptured: (photo: Blob) => void; facing?: 'user' | 'environment';
  /** The Employee Master photo, shown beside the camera so the shot can match it (face check). */
  reference?: string | null;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shot, setShot] = useState<{ blob: Blob; url: string } | null>(null);
  const [ready, setReady] = useState(false);

  const stop = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setReady(false);
  };

  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('The camera needs a secure (https) connection and a browser that allows camera access.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 960 } }, audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      setReady(true);
    } catch (e: any) {
      setError(e?.name === 'NotAllowedError'
        ? 'Camera access is blocked. Allow the camera for this site in your browser settings, then try again.'
        : 'The camera could not be opened. Check no other app is using it and try again.');
    }
  };

  useEffect(() => {
    if (!open) return;
    setShot(null);
    void start();
    return () => stop();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const capture = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    // At most 1024 px wide — enough to recognise a face, small enough to send.
    const scale = Math.min(1, 1024 / v.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    canvas.getContext('2d')?.drawImage(v, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (!blob) return;
      setShot({ blob, url: URL.createObjectURL(blob) });
      stop();
    }, 'image/jpeg', 0.85);
  };

  const retake = () => { setShot(null); void start(); };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) { stop(); onClose(); } }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
        <div className="relative aspect-[4/3] overflow-hidden rounded-lg bg-black">
          {shot
            ? <img src={shot.url} alt="Your photo" className="size-full object-cover" />
            : <video ref={videoRef} playsInline muted className={`size-full object-cover ${facing === 'user' ? '-scale-x-100' : ''}`} />}
          {reference && (
            <figure className="absolute left-2 top-2 w-20 overflow-hidden rounded-md border-2 border-white bg-black shadow-lg sm:w-24">
              <img src={assetUrl(reference) ?? undefined} alt="Employee Master photo" className="aspect-square w-full object-cover" />
              <figcaption className="bg-black/70 px-1 py-0.5 text-center text-[10px] leading-tight text-white">Your master photo</figcaption>
            </figure>
          )}
          {error && (
            <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white">{error}</div>
          )}
        </div>
        <DialogFooter className="gap-2">
          {error && <Button variant="outline" onClick={() => void start()}>Try again</Button>}
          {shot ? (
            <>
              <Button variant="outline" onClick={retake}><RotateCcw className="size-4" /> Retake</Button>
              <Button onClick={() => { onCaptured(shot.blob); onClose(); }}><Check className="size-4" /> Use photo</Button>
            </>
          ) : (
            <Button disabled={!ready} onClick={capture}><Camera className="size-4" /> Capture</Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
