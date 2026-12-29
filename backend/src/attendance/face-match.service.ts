import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { existsSync } from 'fs';
import { join } from 'path';
import { Worker } from 'worker_threads';

/**
 * The face check's rules (client request). Distance is between two face prints
 * (0 = identical); at or under the threshold is the same person. face-api's own
 * guide is 0.6 — 0.5 is a little stricter, since a pass lets the check-in through.
 * Tune it here after real use: every try stores its distance.
 */
export const FACE_MATCH_MAX_DISTANCE = 0.5;
/** Tries within this long of the first photo are one round, stamped at that first photo. */
export const FACE_ROUND_MS = 15 * 60 * 1000;
/** Failed tries before the employee may send it for Admin approval. */
export const FACE_TRIES_BEFORE_APPROVAL = 5;
/** What to try next — shown in turn on each failed try. */
export const FACE_HINTS = [
  'Turn up your screen brightness or move to better light, then retake your photo.',
  'Hold the phone at face level and look straight at the camera.',
  'Remove sunglasses, a mask or a cap, and keep your whole face in the frame.',
  'Wear (or remove) glasses to match your Employee Master photo.',
  'Avoid a bright window or light behind you — face the light instead.',
];

export class FaceEngineError extends Error {}

/**
 * Runs the face worker (`face-worker.ts`) — one thread, started on first use,
 * restarted if it dies. `describe` answers a photo's face print, null for no face,
 * and throws FaceEngineError when the check itself cannot run.
 */
@Injectable()
export class FaceMatchService implements OnModuleDestroy {
  private readonly logger = new Logger(FaceMatchService.name);
  private worker: Worker | null = null;
  private seq = 0;
  private pending = new Map<number, { resolve: (d: number[] | null) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  private start() {
    if (this.worker) return this.worker;
    const file = join(__dirname, 'face-worker.js');
    if (!existsSync(file)) throw new FaceEngineError('The face check is not installed');
    const w = new Worker(file);
    w.on('message', (m: { id: number; descriptor?: number[] | null; error?: string }) => {
      const job = this.pending.get(m.id);
      if (!job) return;
      this.pending.delete(m.id);
      clearTimeout(job.timer);
      if (m.error) {
        this.logger.warn(`Face check failed: ${m.error}`);
        job.reject(new FaceEngineError(m.error));
      } else job.resolve(m.descriptor ?? null);
    });
    const down = (why: string) => {
      this.logger.error(`Face worker stopped: ${why}`);
      this.worker = null;
      for (const [id, job] of this.pending) { clearTimeout(job.timer); job.reject(new FaceEngineError(why)); this.pending.delete(id); }
    };
    w.on('error', (e) => down(e.message));
    w.on('exit', (code) => { if (this.worker === w) down(`exit ${code}`); });
    w.unref();
    this.worker = w;
    return w;
  }

  /** The face print of the photo at this path; null when no face is found. */
  describe(file: string): Promise<number[] | null> {
    let w: Worker;
    try { w = this.start(); } catch (e) { return Promise.reject(e instanceof FaceEngineError ? e : new FaceEngineError(String(e))); }
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      // The first job also loads the models; a queue of check-ins waits its turn.
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new FaceEngineError('The face check took too long'));
      }, 60_000);
      this.pending.set(id, { resolve, reject, timer });
      w.postMessage({ id, file });
    });
  }

  static distance(a: number[], b: number[]) {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += (a[i] - (b[i] ?? 0)) ** 2;
    return Math.sqrt(s);
  }

  async onModuleDestroy() {
    await this.worker?.terminate();
  }
}
