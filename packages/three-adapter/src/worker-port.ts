/**
 * The page's worker ports and a worker's own end of the channel: the view's
 * worker script (`mesh-worker-script.ts`) runs every off-page job of the
 * views (ground cover, scatter sets, and the level geometry's meshing), and
 * each view starts its own dedicated worker of it through these.
 *
 * This module imports no three.js: the worker bundle stays small.
 */

/** Either end of the channel (a dedicated worker's global, or a worker on the page). */
export interface MeshEndpoint {
  post(message: unknown, transfer?: readonly ArrayBuffer[]): void;
  listen(onMessage: (message: unknown) => void): void;
}

/** Inside a dedicated worker: its global scope as the endpoint. */
export function meshWorkerGlobalEndpoint(): MeshEndpoint {
  const self = globalThis as unknown as { postMessage(m: unknown, t?: unknown[]): void; addEventListener(type: string, l: (e: { data: unknown }) => void): void };
  return {
    post: (message, transfer) => self.postMessage(message, transfer === undefined ? undefined : [...transfer]),
    listen: (onMessage) => self.addEventListener('message', (e) => onMessage(e.data)),
  };
}

/** A worker as the pool uses it. */
export interface MeshWorkerPort extends MeshEndpoint {
  /** Called once if the worker cannot load or run (its script missing, an exception). */
  onError(handler: (message: string) => void): void;
  terminate(): void;
}

/** Makes one mesh worker (null: none can be made here). */
export type MeshWorkerFactory = () => MeshWorkerPort | null;

interface WorkerLike {
  postMessage(message: unknown, transfer?: unknown[]): void;
  addEventListener(type: string, listener: (event: { data?: unknown; message?: string; preventDefault?: () => void }) => void): void;
  terminate(): void;
}

/** A dedicated browser worker running the view's worker script at `url` (null: no workers on this page); `name` shows in the browser's tools. */
export function createBrowserMeshWorker(url: string, name = 'thirdlight-block-mesher'): MeshWorkerPort | null {
  const Ctor = (globalThis as { Worker?: new (url: string, options?: { name?: string }) => WorkerLike }).Worker;
  if (typeof Ctor !== 'function') return null;
  let w: WorkerLike;
  try {
    w = new Ctor(url, { name });
  } catch {
    return null;
  }
  return {
    post: (message, transfer) => w.postMessage(message, transfer === undefined ? undefined : [...transfer]),
    listen: (onMessage) => w.addEventListener('message', (e) => onMessage(e.data)),
    onError: (handler) => {
      w.addEventListener('error', (e) => {
        e.preventDefault?.();
        handler(typeof e.message === 'string' && e.message.length > 0 ? e.message : 'the mesh worker script could not be loaded');
      });
      w.addEventListener('messageerror', () => handler('a mesh worker message could not be read'));
    },
    terminate: () => w.terminate(),
  };
}
