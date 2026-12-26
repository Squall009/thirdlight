/**
 * A worker of the page that outlives a script the network lost. The browser asks for a worker's script once: when the
 * line drops in that moment, the worker says so with a bare `error` event and never runs. It is started again then,
 * after longer and longer waits, and told all that the lost one was told.
 */
import { againInMs } from '@thirdlight/shared';

export interface WorkerStartedAgain {
  postMessage(message: unknown): void;
  terminate(): void;
}

/** Starts what `create` makes, and another while its script does not arrive; `received` gets what it answers. */
export function workerStartedAgain<Out>(create: () => Worker, received: (answer: Out) => void): WorkerStartedAgain {
  /** What it was told, while it may still have to be told again (null: its script runs). */
  let told: unknown[] | null = [];
  let worker: Worker | null = null;
  let failed = 0;
  let again: ReturnType<typeof setTimeout> | null = null;
  const start = (): void => {
    const w = (worker = create());
    w.onmessage = (e: MessageEvent<Out>) => {
      told = null;
      received(e.data);
    };
    w.onerror = (e: Event | string) => {
      // An exception thrown in it comes with its message: that script is there, and started again it would throw again.
      if (typeof e === 'string' || 'message' in e) told = null;
      if (told === null || worker !== w) return;
      w.terminate();
      worker = null;
      again = setTimeout(start, againInMs(++failed));
    };
    for (const m of told ?? []) w.postMessage(m);
  };
  start();
  return {
    postMessage: (m) => {
      told?.push(m);
      worker?.postMessage(m);
    },
    terminate: () => {
      if (again !== null) clearTimeout(again);
      worker?.terminate();
      worker = null;
    },
  };
}
