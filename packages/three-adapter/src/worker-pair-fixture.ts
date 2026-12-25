/**
 * A worker of the view's worker script as a page holds it, over a real channel: messages are cloned and buffers handed
 * over as between two threads. Its end is served on this thread.
 */
import type { MeshEndpoint, MeshWorkerPort } from './worker-port';

export interface WorkerPair {
  /** The page's side. */
  readonly port: MeshWorkerPort;
  /** What went over, in order: the page's messages and the worker's. */
  readonly sent: { readonly from: 'page' | 'worker'; readonly message: unknown }[];
  readonly ended: boolean;
  /** The worker stops with an error; what it still had to say is lost. */
  fail(message: string): void;
}

export function workerPair(serve: (endpoint: MeshEndpoint) => void): WorkerPair {
  const { port1, port2 } = new MessageChannel();
  const sent: { from: 'page' | 'worker'; message: unknown }[] = [];
  let ended = false;
  let failed: (message: string) => void = () => undefined;
  const end = (): void => {
    ended = true;
    port1.close();
    port2.close();
  };
  serve({
    post: (message, transfer) => {
      if (ended) return;
      sent.push({ from: 'worker', message });
      port2.postMessage(message, [...(transfer ?? [])]);
    },
    listen: (on) => void (port2.onmessage = (e) => on(e.data)),
  });
  return {
    port: {
      post: (message, transfer) => {
        sent.push({ from: 'page', message });
        port1.postMessage(message, [...(transfer ?? [])]);
      },
      listen: (on) => void (port1.onmessage = (e) => (ended ? undefined : on(e.data))),
      onError: (on) => void (failed = on),
      terminate: end,
    },
    sent,
    get ended() {
      return ended;
    },
    fail(message) {
      end();
      failed(message);
    },
  };
}
