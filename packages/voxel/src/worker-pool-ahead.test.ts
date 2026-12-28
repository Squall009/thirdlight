/**
 * The work a pool gives its workers ahead of their answers: as many jobs as fill the time asked for by what such jobs
 * took so far, an edit's at once and next in line, the background's share kept, and one job for a worker that has
 * answered nothing. Workers here are stand-ins that keep what they are given until the test answers it. And the
 * worker's side: which of the jobs that wait runs next, over a real message port.
 */
import { describe, expect, it } from 'vitest';
import { serveJobs, type JobEndpoint } from './job-worker';
import { STREAM_JOB_VERSION, type JobLane, type JobReply, type JobRequest } from './stream-job';
import { WorkerPool, type PoolJob, type PoolWorker } from './worker-pool';

interface Held {
  readonly job: JobRequest;
  /** Answers it as having taken `us` microseconds. */
  answer(us: number): void;
}

/** A pool of `size` stand-in workers, and what each holds unanswered. */
function poolOf(size: number, aheadMs: number): { pool: WorkerPool; held: Held[][]; submit(kind: string, lane?: JobLane, background?: boolean): void } {
  const held: Held[][] = Array.from({ length: size }, () => []);
  const create = (index: number): PoolWorker => {
    let on: (data: unknown) => void = () => undefined;
    return {
      post: (job) => {
        const mine: Held = {
          job,
          answer: (us) => {
            held[index]!.splice(held[index]!.indexOf(mine), 1);
            on({ v: STREAM_JOB_VERSION, id: job.id, ok: true, output: null, workerUs: us } satisfies JobReply);
          },
        };
        held[index]!.push(mine);
      },
      listen: (onMessage) => {
        on = onMessage;
      },
      terminate: () => undefined,
    };
  };
  const pool = new WorkerPool({ size, create, timeoutMs: 60_000, maxQueued: 512, aheadMs });
  const submit = (kind: string, lane: JobLane = 'near', background = false): void => {
    const job: PoolJob = { id: pool.nextJobId(), kind, lane, distance: 0, input: null, transfer: [], ...(background ? { background } : {}) };
    void pool.submit(job);
  };
  return { pool, held, submit };
}

const counts = (held: readonly Held[][]): number[] => held.map((h) => h.length);

describe('the work ahead of a worker', () => {
  it('is one job until the worker has answered, then as many as fill the time, by what such jobs took', () => {
    const { pool, held, submit } = poolOf(2, 30);
    for (let i = 0; i < 100; i++) submit('derive');
    expect(counts(held)).toEqual([1, 1]);
    // The first worker answers: 2 ms a job. It gets 30 ms of them, the other still one.
    held[0]![0]!.answer(2000);
    expect(counts(held)).toEqual([15, 1]);
    held[1]![0]!.answer(2000);
    expect(counts(held)).toEqual([15, 15]);
    // Each answer is made up for.
    held[0]![0]!.answer(2000);
    expect(counts(held)).toEqual([15, 15]);
    // Jobs that turn out to take longer than all of it go one by one.
    const slow = poolOf(1, 30);
    for (let i = 0; i < 20; i++) slow.submit('cover');
    slow.held[0]![0]!.answer(100_000);
    expect(counts(slow.held)).toEqual([1]);
    pool.close();
    slow.pool.close();
  });

  it('is none where it is not asked for: one job at a time, an edit\'s as well', () => {
    const { pool, held, submit } = poolOf(2, 0);
    for (let i = 0; i < 10; i++) submit('derive');
    held[0]![0]!.answer(500);
    submit('derive', 'edit');
    expect(counts(held)).toEqual([1, 1]);
    held[1]![0]!.answer(500);
    expect(held[1]![0]!.job.next).toBe(true);
    pool.close();
  });

  it('does not stand before an edit: its jobs go out at once, marked as next, spread over the workers', () => {
    const { pool, held, submit } = poolOf(3, 30);
    for (let i = 0; i < 100; i++) submit('derive');
    for (const h of held) h[0]!.answer(3000);
    expect(counts(held)).toEqual([10, 10, 10]);
    expect(pool.queued).toBe(100 - 33);
    for (let i = 0; i < 3; i++) submit('derive', 'edit');
    expect(pool.queued).toBe(100 - 33);
    for (const h of held) {
      expect(h).toHaveLength(11);
      expect(h.filter((x) => x.job.next === true)).toHaveLength(1);
      expect(h.at(-1)!.job.next).toBe(true);
    }
    pool.close();
  });

  it('is shared with the background: a quarter while other jobs wait, all of it when none does', () => {
    const { pool, held, submit } = poolOf(1, 40);
    submit('derive');
    submit('far', 'mip', true);
    held[0]![0]!.answer(1000);
    held[0]![0]!.answer(1000);
    for (let i = 0; i < 100; i++) submit('far', 'mip', true);
    expect(counts(held)).toEqual([40]);
    for (let i = 0; i < 100; i++) submit('derive');
    // As the answers come in, the near field's jobs take the place of all but its share.
    for (let i = 0; i < 80; i++) held[0]![0]!.answer(1000);
    expect(held[0]!.filter((h) => h.job.kind === 'far')).toHaveLength(10);
    expect(held[0]!.filter((h) => h.job.kind === 'derive')).toHaveLength(30);
    pool.close();
  });
});

describe('the jobs waiting at a worker', () => {
  /** A worker served over a message port; `ran` the kinds in the order they ran. */
  function worker(handlers: Record<string, (say: (m: Omit<JobRequest, 'v' | 'input'>) => void) => void | Promise<void>>): { say(m: Omit<JobRequest, 'v' | 'input'>): void; done(n: number): Promise<number[]>; end(): void } {
    const { port1, port2 } = new MessageChannel();
    const say = (m: Omit<JobRequest, 'v' | 'input'>): void => port1.postMessage({ v: STREAM_JOB_VERSION, input: null, ...m });
    const answered: number[] = [];
    let heard: () => void = () => undefined;
    port1.onmessage = (ev: MessageEvent) => {
      answered.push((ev.data as JobReply).id);
      heard();
    };
    port2.start();
    serveJobs(
      port2 as unknown as JobEndpoint,
      Object.fromEntries(
        Object.entries(handlers).map(([kind, run]) => [
          kind,
          async () => {
            await run(say);
            return { output: null, transfer: [] };
          },
        ]),
      ),
    );
    return {
      say,
      done: async (n) => {
        while (answered.length < n) await new Promise<void>((resolve) => (heard = resolve));
        return answered;
      },
      end: () => {
        port1.close();
        port2.close();
      },
    };
  }

  it('run as they came, those marked as next before the others', async () => {
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const w = worker({ first: () => gate, job: () => undefined, last: () => undefined });
    w.say({ id: 1, kind: 'first' });
    w.say({ id: 2, kind: 'job' });
    w.say({ id: 3, kind: 'job' });
    w.say({ id: 4, kind: 'job', next: true });
    w.say({ id: 5, kind: 'job' });
    w.say({ id: 6, kind: 'job', next: true });
    setTimeout(open, 20);
    expect(await w.done(6)).toEqual([1, 4, 6, 2, 3, 5]);
    w.end();
  });

  it('one marked as next that comes while a job runs is heard before the next is taken', async () => {
    // The job itself sends for another: it has come by the time the job is over.
    const w = worker({ job: () => undefined, asks: (say) => say({ id: 9, kind: 'job', next: true }) });
    w.say({ id: 1, kind: 'asks' });
    w.say({ id: 2, kind: 'job' });
    w.say({ id: 3, kind: 'job' });
    expect(await w.done(4)).toEqual([1, 9, 2, 3]);
    w.end();
  });
});
