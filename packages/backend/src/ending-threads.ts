/**
 * Threads that may be ended at any moment without taking the process along.
 *
 * Node aborts the whole process when a thread is ended while it is making a
 * zlib or zstd stream (`node_zlib.cc`: "close before init"), so a backend
 * stopped in the middle of an import would die before the world's files are
 * put back. Threads started here share a gate with whoever ends them: the
 * thread counts itself in for each call into zlib, and is ended only while
 * no such call runs; one that arrives at a closed gate stays there until it
 * is ended. A thread ends its own threads with it, so those count themselves
 * in at every gate above them too.
 *
 * A thread's script calls {@link guardCompression} once, first.
 */
import { syncBuiltinESMExports } from 'node:module';
import { isMainThread, Worker, workerData, type WorkerOptions } from 'node:worker_threads';
import zlib from 'node:zlib';

/** A gate's words: whether it is closed, and the calls inside. */
const CLOSED = 0;
const INSIDE = 1;
/** How often a thread about to be ended is looked at while it is inside a call. */
const LOOK_MS = 1;

/** The gates this thread stands behind (none on the main thread, or for a script started without them). */
const above: readonly Int32Array[] = isMainThread ? [] : ((workerData as { zlibGates?: readonly Int32Array[] } | null)?.zlibGates ?? []);
const gates = new WeakMap<Worker, Int32Array>();
const ending = new Set<Promise<unknown>>();

/** Starts a thread of the script at `url` that {@link endThread} ends safely. */
export function startThread(url: URL, options: WorkerOptions & { readonly workerData?: object } = {}): Worker {
  const gate = new Int32Array(new SharedArrayBuffer(8));
  const worker = new Worker(url, { ...options, workerData: { ...options.workerData, zlibGates: [gate, ...above] } });
  gates.set(worker, gate);
  // One that stopped by itself inside a call (out of memory) never left it.
  worker.once('exit', () => Atomics.store(gate, INSIDE, 0));
  return worker;
}

/** Ends a thread once it is outside every call into zlib (at once where it is now). */
export function endThread(worker: Worker): Promise<unknown> {
  const gate = gates.get(worker);
  const ended = gate === undefined ? worker.terminate() : endBehind(worker, gate);
  ending.add(ended);
  return ended.finally(() => ending.delete(ended));
}

/** Resolves once every thread being ended has: the process may exit then. */
export async function threadsEnded(): Promise<void> {
  while (ending.size > 0) await Promise.allSettled(ending);
}

function endBehind(worker: Worker, gate: Int32Array): Promise<unknown> {
  Atomics.store(gate, CLOSED, 1);
  if (Atomics.load(gate, INSIDE) === 0) return worker.terminate();
  return new Promise((resolve, reject) => {
    const look = (): void => {
      if (Atomics.load(gate, INSIDE) === 0) worker.terminate().then(resolve, reject);
      else setTimeout(look, LOOK_MS);
    };
    look();
  });
}

/** Counts this thread in at every gate; at a closed one it goes no further. */
function enter(): void {
  for (const g of above) Atomics.add(g, INSIDE, 1);
  if (above.every((g) => Atomics.load(g, CLOSED) === 0)) return;
  leave();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

function leave(): void {
  for (const g of above) Atomics.sub(g, INSIDE, 1);
}

/** Makes every call of this thread into `node:zlib` count at its gates, whichever module makes it. */
export function guardCompression(): void {
  if (above.length === 0) return;
  const exports = zlib as unknown as Record<string, unknown>;
  for (const [name, f] of Object.entries(exports)) {
    // The calls that make a stream: `gzip`, `gzipSync`, `createGzip` and their like (the classes are not called).
    if (typeof f !== 'function' || !/^[a-z]/.test(name) || name === 'crc32') continue;
    const guarded = (...args: unknown[]): unknown => {
      enter();
      try {
        return (f as (...a: unknown[]) => unknown)(...args);
      } finally {
        leave();
      }
    };
    Object.defineProperty(exports, name, { value: guarded, configurable: true, enumerable: true, writable: true });
  }
  syncBuiltinESMExports();
}
