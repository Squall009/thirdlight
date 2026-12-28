/**
 * Content files off the page's frame. The view worker's side reads a build's
 * file and digests it (a browser hands a body it reads to the thread that asked,
 * piece by piece, in tasks between that thread's frames), and reads a model file
 * into its small document and its clips' packed keys (project-model
 * `readModelFile`). The page's side asks and gets the answers in the order they
 * are done, a file's bytes handed over, never copied.
 *
 * Without a worker (none can be started, its script is not shipped, it broke)
 * the page does the work itself: the same reader, the same answer.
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

/** A build's file to be read and digested: its relative path under `root` (the folder the build's files are in). */
interface FileJob {
  readonly t: 'file';
  readonly id: number;
  readonly root: string;
  readonly path: string;
}
type FileReply = { readonly t: 'fileRead'; readonly id: number } & (DigestedFile | { readonly failed: string });

/** A file's bytes with their SHA-256 (lowercase hex). */
export interface DigestedFile {
  readonly hex: string;
  readonly bytes: ArrayBuffer;
}

/** How a worker reads a build's files: a reader of the relative paths under a folder. The worker's entry gives it. */
export type BuildFileReader = (root: string) => (path: string) => Promise<ArrayBuffer>;

/** Smaller files are digested where they are: a message costs as much. */
const DIGEST_AWAY_BYTES = 64 * 1024;

/**
 * A build's files the worker reads at once, in the order asked: enough to keep a local connection busy (browsers allow
 * 6 per HTTP/1.1 host, and digesting overlaps the transfer). They are counted here, not where they are asked for: a
 * page starts its next read only between two of its frames, and would have the worker idle through each of them.
 */
export const FILE_READS_AT_ONCE = 8;

/** Serve file reads on a worker's end of the channel (other jobs' messages are ignored). */
export function runModelFileWorker(endpoint: MeshEndpoint, readerOf: BuildFileReader): void {
  const waiting: FileJob[] = [];
  let reading = 0;
  const readNext = (): void => {
    while (reading < FILE_READS_AT_ONCE && waiting.length > 0) {
      const { id, root, path } = waiting.shift()!;
      reading += 1;
      void readerOf(root)(path)
        .then(async (bytes) => ({ hex: await sha256HexAsync(new Uint8Array(bytes)), bytes }))
        .then(
          (file) => endpoint.post({ t: 'fileRead', id, ...file } satisfies FileReply, [file.bytes]),
          (e: unknown) => endpoint.post({ t: 'fileRead', id, failed: e instanceof Error ? e.message : String(e) } satisfies FileReply),
        )
        .finally(() => ((reading -= 1), readNext()));
    }
  };
  endpoint.listen((raw) => {
    const m = raw as Partial<ModelFileJob | DigestJob | FileJob> | null;
    if (m?.t === 'file') {
      waiting.push(m as FileJob);
      readNext();
      return;
    }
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

const closed = (): Error => new Error('the page closed');

/** What reads a page's files away from its frame. */
export interface ModelFileReader {
  /**
   * A build's file read and digested by the worker, its bytes the caller's alone. Rejects as the page's own read
   * would (no such file, no connection). Null when there is no worker for it: the page reads the file itself.
   */
  file(path: string): Promise<DigestedFile | null>;
  read(bytes: Uint8Array): Promise<ModelFile | string>;
  /**
   * A file's SHA-256, off the page's frame (Web Crypto copies what it is given in the caller's task, and a page
   * without it digests there). The buffer is handed over: use the one that comes back. Null when the worker broke
   * with it: read the file again.
   */
  digest(bytes: ArrayBuffer): Promise<DigestedFile | null>;
  dispose(): void;
}

/**
 * A reader on one worker of the view's worker script, started at the first file (`make` absent, or null from it: on
 * the page). `root`: the absolute address of the folder the build's files are in (absent: `file` leaves them to the page).
 */
export function createModelFileReader(make?: MeshWorkerFactory, root?: string): ModelFileReader {
  let port: MeshWorkerPort | null | undefined;
  let next = 1;
  const digests = new Map<number, (r: DigestedFile | null) => void>();
  const files = new Map<number, { resolve: (r: DigestedFile | null) => void; reject: (e: Error) => void }>();
  let disposed = false;
  const waiting = new Map<number, { bytes: Uint8Array; resolve: (f: ModelFile | string) => void }>();
  const stop = (): void => {
    port?.terminate();
    port = null;
    for (const lost of digests.values()) lost(null);
    digests.clear();
    // A closed page reads nothing more; one whose worker broke reads what it asked for itself.
    for (const f of files.values()) disposed ? f.reject(closed()) : f.resolve(null);
    files.clear();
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
      const m = raw as Partial<ModelFileReply | DigestReply | FileReply> | null;
      if (m?.t === 'fileRead') {
        const r = m as FileReply;
        const f = files.get(r.id);
        files.delete(r.id);
        if ('failed' in r) f?.reject(new Error(r.failed));
        else f?.resolve({ hex: r.hex, bytes: r.bytes });
        return;
      }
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
    file(path) {
      if (disposed) return Promise.reject(closed());
      const to = root === undefined ? null : start();
      if (to === null) return Promise.resolve(null);
      return new Promise((resolve, reject) => {
        const id = next;
        next += 1;
        files.set(id, { resolve, reject });
        to.post({ t: 'file', id, root: root!, path } satisfies FileJob);
      });
    },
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
    dispose() {
      disposed = true;
      stop();
    },
  };
}
