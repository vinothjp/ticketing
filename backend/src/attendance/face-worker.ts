/**
 * The face check's worker thread (client request): reads a photo and answers its
 * 128-number face print, or null when no face is found. Self-hosted — the
 * open-source face-api models (MIT) on TensorFlow.js' WebAssembly backend
 * (Apache-2.0), nothing sent anywhere. A thread of its own so a check (about a
 * second of CPU) never stalls the rest of the backend.
 *
 * The packages are loaded with require() inside a try, never imported, so a
 * missing package makes only the face check unavailable — not the backend.
 */
import { parentPort } from 'worker_threads';
import { dirname, join } from 'path';

type Job = { id: number; file: string };
type FaceApi = {
  nets: Record<'ssdMobilenetv1' | 'faceLandmark68Net' | 'faceRecognitionNet', { loadFromDisk(dir: string): Promise<void> }>;
  SsdMobilenetv1Options: new (o: { minConfidence: number }) => unknown;
  detectSingleFace(input: unknown, options: unknown): {
    withFaceLandmarks(): { withFaceDescriptor(): Promise<{ descriptor: Float32Array; detection: { score: number } } | undefined> };
  };
};
type Tf = {
  setBackend(name: string): Promise<boolean>; ready(): Promise<void>;
  tensor3d(values: Uint8Array, shape: [number, number, number], dtype: 'int32'): { dispose(): void };
};
type Sharp = (file: string) => {
  rotate(): ReturnType<Sharp>;
  resize(o: { width: number; height: number; fit: 'inside'; withoutEnlargement: boolean }): ReturnType<Sharp>;
  removeAlpha(): ReturnType<Sharp>;
  raw(): ReturnType<Sharp>;
  toBuffer(o: { resolveWithObject: true }): Promise<{ data: Buffer; info: { width: number; height: number } }>;
};

let ready: Promise<{ faceapi: FaceApi; tf: Tf; sharp: Sharp }> | null = null;

function engine() {
  ready ??= (async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const tf = require('@tensorflow/tfjs') as Tf;
    const wasm = require('@tensorflow/tfjs-backend-wasm') as { setWasmPaths(p: string): void };
    const faceapi = require('@vladmandic/face-api/dist/face-api.node-wasm.js') as FaceApi;
    const sharp = require('sharp') as Sharp;
    /* eslint-enable @typescript-eslint/no-require-imports */
    wasm.setWasmPaths(join(dirname(require.resolve('@tensorflow/tfjs-backend-wasm')), '/'));
    await tf.setBackend('wasm');
    await tf.ready();
    const models = join(dirname(require.resolve('@vladmandic/face-api/package.json')), 'model');
    await faceapi.nets.ssdMobilenetv1.loadFromDisk(models);
    await faceapi.nets.faceLandmark68Net.loadFromDisk(models);
    await faceapi.nets.faceRecognitionNet.loadFromDisk(models);
    return { faceapi, tf, sharp };
  })();
  return ready;
}

async function describe(file: string): Promise<number[] | null> {
  const { faceapi, tf, sharp } = await engine();
  // Upright (phone EXIF), at most 640 px — enough for a face, and quick.
  const { data, info } = await sharp(file).rotate()
    .resize({ width: 640, height: 640, fit: 'inside', withoutEnlargement: true })
    .removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const input = tf.tensor3d(new Uint8Array(data), [info.height, info.width, 3], 'int32');
  try {
    // The clearest face in the photo.
    const face = await faceapi.detectSingleFace(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.5 }))
      .withFaceLandmarks().withFaceDescriptor();
    return face ? Array.from(face.descriptor) : null;
  } finally {
    input.dispose();
  }
}

// One job at a time, in order.
let queue = Promise.resolve();
parentPort?.on('message', (job: Job) => {
  queue = queue.then(async () => {
    try {
      parentPort!.postMessage({ id: job.id, descriptor: await describe(job.file) });
    } catch (e) {
      parentPort!.postMessage({ id: job.id, error: e instanceof Error ? e.message : String(e) });
    }
  });
});
