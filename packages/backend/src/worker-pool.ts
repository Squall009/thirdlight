/**
 * A pool of threads running one worker script. Each thread takes one job at a
 * time, so independent jobs run side by side; the others wait in one line, in
 * order within their group (a project), the groups sharing the threads: one
 * project's thousand jobs never keep another's one waiting for them all. A
 * thread is started when a job finds none free and ended once idle; a thread
 * that stops fails only the job it had, once it has ended (nothing of a lost
 * job runs any more), and the next job starts a fresh one.
 *
 * What the threads hold together can be bounded (`budget`): a job says what
 * it may hold (`cost`), and a thread counts as the most expensive job it has
 * run, because WebAssembly memory never shrinks before its thread ends. A job
 * that does not fit beside the others waits (idle threads are ended to make
 * room first); one larger than the budget runs alone.
 *
 * The script gets `{id, …message}` and answers `{id, result}`.
 */
import type { ResourceLimits, Worker } from 'node:worker_threads';

import { FairLine } from '@thirdlight/shared';

import { endThread, startThread } from './ending-threads';

export interface WorkerPoolOptions<A> {
  /** Threads at most at once. An urgent job that finds none free may start one more; that one waits for the next urgent job, the others never use it beside all of them. */
  readonly threads: number;
  /** How long a thread is kept after its last job. */
  readonly idleMs: number;
  readonly limits?: ResourceLimits;
  /** What the threads may hold together, in the unit of the jobs' `cost` (absent: not bounded). */
  readonly budget?: number;
  /** The answer of a job whose thread stopped before answering (`reason`: the thread's error, if it had one). */
  readonly lost: (reason?: string) => A;
}

export interface WorkerJobOptions {
  /** Buffers of the message moved to the thread. */
  readonly transfer?: ArrayBuffer[];
  /** Ahead of every job not urgent, behind the urgent ones already waiting: a view waits on it. */
  readonly urgent?: boolean;
  /** What the job may hold while it runs (absent: nothing worth counting). */
  readonly cost?: number;
  /** Whose job it is (a project's id): of the jobs waiting, the group with the fewest running goes next (absent: one group of their own). */
  readonly group?: string;
}

export interface WorkerPool<A> {
  readonly threads: number;
  /** Threads alive now. */
  readonly running: number;
  run(message: Record<string, unknown>, options?: WorkerJobOptions): Promise<A>;
  /** Ends every thread; the jobs waiting are answered as lost, and each running one once its thread has ended. */
  dispose(): void;
}

interface Job<A> {
  readonly message: { id: number };
  readonly transfer: ArrayBuffer[];
  readonly urgent: boolean;
  readonly cost: number;
  readonly group: string;
  readonly done: (answer: A) => void;
}

interface Thread<A> {
  readonly worker: Worker;
  job: Job<A> | null;
  /** The most any of its jobs may have held. */
  held: number;
  idle: ReturnType<typeof setTimeout> | null;
}

export function createWorkerPool<A>(url: URL, options: WorkerPoolOptions<A>): WorkerPool<A> {
  const { threads, idleMs, budget = Infinity, lost } = options;
  const pool: Thread<A>[] = [];
  /** The jobs waiting: the urgent ones, which go first, and the others. Each line counts every job a group has running. */
  const urgent = new FairLine<Job<A>>();
  const others = new FairLine<Job<A>>();
  const ended = (job: Job<A>): void => {
    urgent.ended(job.group);
    others.ended(job.group);
  };
  let next = 1;

  /** Ends a thread; the job it had (if any) is answered as lost once it has. */
  const end = (t: Thread<A>, reason?: string): void => {
    if (t.idle !== null) clearTimeout(t.idle);
    t.idle = null;
    const i = pool.indexOf(t);
    if (i >= 0) pool.splice(i, 1);
    const job = t.job;
    t.job = null;
    if (job !== null) ended(job);
    void endThread(t.worker).then(() => job?.done(lost(reason)));
  };
  const start = (): Thread<A> => {
    const worker = startThread(url, options.limits !== undefined ? { resourceLimits: options.limits } : {});
    worker.unref();
    const t: Thread<A> = { worker, job: null, held: 0, idle: null };
    worker.on('message', (m: { id: number; result: A }) => {
      const job = t.job;
      if (job === null || job.message.id !== m.id) return;
      t.job = null;
      ended(job);
      job.done(m.result);
      pump();
      if (t.job === null && pool.includes(t)) {
        t.idle = setTimeout(() => end(t), idleMs);
        t.idle.unref();
      }
    });
    // Only a thread still in the pool fails its job: one ended for idleness has none, and may exit after a successor took new jobs.
    const stopped = (reason?: string): void => {
      if (!pool.includes(t)) return;
      end(t, reason);
      pump();
    };
    worker.on('error', (e) => stopped(e.message));
    worker.on('exit', () => stopped());
    pool.push(t);
    return t;
  };
  /** Whether a job fits beside what the threads hold (on `t`: in the place of what it holds). */
  const fits = (job: Job<A>, t?: Thread<A>): boolean => pool.reduce((sum, x) => sum + (x === t ? Math.max(x.held, job.cost) : x.held), t === undefined ? job.cost : 0) <= budget;
  /** The thread a job runs on now, or null: it waits for one to end its job. */
  const threadFor = (job: Job<A>): Thread<A> | null => {
    // Of the free threads, the one the job makes grow least.
    const free = pool.filter((t) => t.job === null).sort((a, b) => Math.max(0, job.cost - a.held) - Math.max(0, job.cost - b.held));
    // The thread an urgent job started is kept for the next one: with a long job on it, a second view would wait.
    if (!job.urgent && pool.length - free.length >= threads) return null;
    if (free.length > 0 && fits(job, free[0])) return free[0]!;
    if (pool.length < threads && fits(job)) return start();
    if (job.urgent && pool.length <= threads) return free[0] ?? start();
    for (const t of free) {
      end(t);
      if (fits(job)) return start();
    }
    return pool.length === 0 ? start() : null;
  };
  const pump = (): void => {
    for (;;) {
      const [from, other] = urgent.size > 0 ? [urgent, others] : [others, urgent];
      const first = from.peek();
      const t = first === undefined ? null : threadFor(first);
      if (t === null) return;
      const job = from.take()!;
      other.started(job.group);
      if (t.idle !== null) clearTimeout(t.idle);
      t.idle = null;
      t.job = job;
      t.held = Math.max(t.held, job.cost);
      t.worker.postMessage(job.message, job.transfer);
    }
  };

  return {
    threads,
    get running() {
      return pool.length;
    },
    run: (message, o = {}) =>
      new Promise((done) => {
        const job: Job<A> = { message: { ...message, id: next++ }, transfer: o.transfer ?? [], urgent: o.urgent === true, cost: o.cost ?? 0, group: o.group ?? '', done };
        (job.urgent ? urgent : others).add(job.group, job);
        pump();
      }),
    dispose() {
      const waiting = [...urgent.clear(), ...others.clear()];
      for (const t of [...pool]) end(t);
      for (const job of waiting) job.done(lost());
    },
  };
}
