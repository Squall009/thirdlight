/**
 * Reading model files off the page's frame: the view worker's side (the file
 * read into its small document and its clips' packed keys, project-model
 * `readModelFile`) and the page's side, which hands files over and gets them
 * back in the order they are done.
 *
 * Without a worker (none can be started, its script is not shipped, it broke)
 * the page reads the file itself: the same reader, the same answer.
 *
 * This module imports no three.js: the worker bundle stays small.
 */
import { modelFileBuffers, readModelFile, type ModelFile } from '@thirdlight/project-model/model-file';
import { sha256HexAsync } from '@thirdlight/shared';
import type { MeshEndpoint, MeshWorkerFactory, MeshWorkerPort } from './worker-port';

interface ModelFileJob {
  readonly t: 'modelFile';
  readonly id: number;
  readonly bytes: Uint8Array;
}
interface ModelFileReply {
  readonly t: 'modelFileRead';
  readonly id: number;
  readonly file: ModelFile | string;
}

/** A file's bytes to be digested, handed over and handed back. */
interface DigestJob {
  readonly t: 'digest';
  readonly id: number;
  readonly bytes: ArrayBuffer;
}
interface DigestReply {
  readonly t: 'digested';
  readonly id: number;
  readonly hex: string;
  readonly bytes: ArrayBuffer;
}

/** Smaller files are digested where they are: a message costs as much. */
const DIGEST_AWAY_BYTES = 64 * 1024;

/** Serve model file reads on a worker's end of the channel (other jobs' messages are ignored). */
export function runModelFileWorker(endpoint: MeshEndpoint): void {
  endpoint.listen((raw) => {
    const m = raw as Partial<ModelFileJob | DigestJob> | null;
    if (m?.t === 'digest') {
      const { id, bytes } = m as DigestJob;
      void sha256HexAsync(new Uint8Array(bytes)).then((hex) => endpoint.post({ t: 'digested', id, hex, bytes } satisfies DigestReply, [bytes]));
      return;
    }
    if (m?.t !== 'modelFile') return;
    const job = m as ModelFileJob;
    const file = readModelFile(job.bytes);
    endpoint.post({ t: 'modelFileRead', id: job.id, file } satisfies ModelFileReply, typeof file === 'string' ? undefined : modelFileBuffers(file));
  });
}

/** What reads a model file for a loader. */
export interface ModelFileReader {
  read(bytes: Uint8Array): Promise<ModelFile | string>;
  /**
   * A file's SHA-256, off the page's frame (Web Crypto copies what it is given in the caller's task, and a page
   * without it digests there). The buffer is handed over: use the one that comes back. Null when the worker broke
   * with it: read the file again.
   */
  digest(bytes: ArrayBuffer): Promise<{ readonly hex: string; readonly bytes: ArrayBuffer } | null>;
  dispose(): void;
}

/** A reader on one worker of the view's worker script, started at the first file (`make` absent, or null from it: on the page). */
export function createModelFileReader(make?: MeshWorkerFactory): ModelFileReader {
  let port: MeshWorkerPort | null | undefined;
  let next = 1;
  const digests = new Map<number, (r: { hex: string; bytes: ArrayBuffer } | null) => void>();
  const waiting = new Map<number, { bytes: Uint8Array; resolve: (f: ModelFile | string) => void }>();
  const stop = (): void => {
    port?.terminate();
    port = null;
    for (const lost of digests.values()) lost(null);
    digests.clear();
    // What it never answered is read here.
    const left = [...waiting.values()];
    waiting.clear();
    for (const w of left) w.resolve(readModelFile(w.bytes));
  };
  const start = (): MeshWorkerPort | null => {
    if (port !== undefined) return port;
    const made = make?.() ?? null;
    port = made;
    made?.listen((raw) => {
      const m = raw as Partial<ModelFileReply | DigestReply> | null;
      if (m?.t === 'digested') {
        const { id, hex, bytes } = m as DigestReply;
        digests.get(id)?.({ hex, bytes });
        digests.delete(id);
        return;
      }
      if (m?.t !== 'modelFileRead') return;
      const w = waiting.get(m.id!);
      waiting.delete(m.id!);
      w?.resolve(m.file!);
    });
    made?.onError(stop);
    return made;
  };
  return {
    read(bytes) {
      const to = start();
      if (to === null) return Promise.resolve(readModelFile(bytes));
      return new Promise((resolve) => {
        const id = next;
        next += 1;
        waiting.set(id, { bytes, resolve });
        // Copied, not handed over: the page's resource manager may still hold the file's bytes.
        to.post({ t: 'modelFile', id, bytes } satisfies ModelFileJob);
      });
    },
    digest(bytes) {
      const to = bytes.byteLength < DIGEST_AWAY_BYTES ? null : start();
      if (to === null) return sha256HexAsync(new Uint8Array(bytes)).then((hex) => ({ hex, bytes }));
      return new Promise((resolve) => {
        const id = next;
        next += 1;
        digests.set(id, resolve);
        to.post({ t: 'digest', id, bytes } satisfies DigestJob, [bytes]);
      });
    },
    dispose: stop,
  };
}
