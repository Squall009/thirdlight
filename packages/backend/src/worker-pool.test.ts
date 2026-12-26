/** The thread pool with a real worker script: order, side-by-side jobs, the groups' shares, the memory budget, a stopped thread. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createWorkerPool, type WorkerPool } from './worker-pool';

type Answer = { name: string; thread: number } | { lost: string | null };

let dir: string;
let url: URL;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tl-pool-'));
  const file = join(dir, 'worker.mjs');
  // Holds a job until its gate file's word is set, so a test decides which jobs run together.
  writeFileSync(
    file,
    `import { parentPort, threadId } from 'node:worker_threads';
parentPort.on('message', (m) => {
  if (m.crash) throw new Error('crashed on purpose');
  if (m.spin) for (const n = new Int32Array(m.spin); ; ) Atomics.add(n, 0, 1);
  if (m.gate) Atomics.wait(new Int32Array(m.gate), 0, 0);
  parentPort.postMessage({ id: m.id, result: { name: m.name, thread: threadId } });
});
`,
  );
  url = new URL(`file://${file}`);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const lost = (reason?: string): Answer => ({ lost: reason ?? null });
const nameOf = (a: Answer): string => ('name' in a ? a.name : 'lost');

/** Jobs held at a gate, their answers in the order they came. */
function held(pool: WorkerPool<Answer>): { add: (name: string, o?: { cost?: number; urgent?: boolean; group?: string }) => Promise<Answer>; open: () => void; came: string[] } {
  const gate = new SharedArrayBuffer(4);
  const came: string[] = [];
  return {
    came,
    add: (name, o = {}) =>
      pool.run({ name, gate }, o).then((a) => {
        came.push(nameOf(a));
        return a;
      }),
    open: () => {
      Atomics.store(new Int32Array(gate), 0, 1);
      Atomics.notify(new Int32Array(gate), 0);
    },
  };
}

describe('the worker pool', () => {
  it('runs as many jobs side by side as it has threads, the rest in order; an urgent one goes first on a thread the others leave free', async () => {
    const pool = createWorkerPool<Answer>(url, { threads: 2, idleMs: 50, lost });
    try {
      const jobs = held(pool);
      const all = ['a', 'b', 'c', 'd'].map((n) => jobs.add(n));
      expect(pool.running).toBe(2);
      // Both threads are held: no urgent job waits for them, and a waiting job does not take the thread between two.
      for (const name of ['view', 'the next view']) expect(nameOf(await pool.run({ name }, { urgent: true }))).toBe(name);
      expect(jobs.came).toEqual([]);
      jobs.open();
      await Promise.all(all);
      expect([...jobs.came].sort()).toEqual(['a', 'b', 'c', 'd']);
      expect(jobs.came.indexOf('d')).toBeGreaterThan(1);
      await expect.poll(() => pool.running, { timeout: 5_000 }).toBe(0);
    } finally {
      pool.dispose();
    }
  }, 20_000);

  it('shares the threads between groups: one asking for many never keeps the next one waiting for them all, urgent or not', async () => {
    const pool = createWorkerPool<Answer>(url, { threads: 1, idleMs: 10_000, lost });
    try {
      const plain = held(pool);
      const files = [...['a0', 'a1', 'a2', 'a3'].map((n) => plain.add(n, { group: 'a' })), plain.add('b0', { group: 'b' })];
      // The files' one thread is held, so the views go one after another on the thread beside it.
      const views = held(pool);
      const seen = [...['a0', 'a1', 'a2'].map((n) => views.add(n, { group: 'a', urgent: true })), views.add('b0', { group: 'b', urgent: true })];
      views.open();
      await Promise.all(seen);
      expect(views.came).toEqual(['a0', 'b0', 'a1', 'a2']);
      expect(plain.came).toEqual([]);
      plain.open();
      await Promise.all(files);
      expect(plain.came).toEqual(['a0', 'b0', 'a1', 'a2', 'a3']);
    } finally {
      pool.dispose();
    }
  }, 20_000);

  it('starts only the jobs whose memory fits together; one larger than the budget runs alone', async () => {
    const pool = createWorkerPool<Answer>(url, { threads: 8, idleMs: 10_000, budget: 10, lost });
    try {
      const small = held(pool);
      const five = [0, 1, 2, 3, 4].map((n) => small.add(`s${n}`, { cost: 3 }));
      expect(pool.running).toBe(3);
      small.open();
      await Promise.all(five);
      // The idle threads give their memory back before the large job starts, and nothing starts beside it.
      const large = held(pool);
      const one = large.add('large', { cost: 40 });
      const after = large.add('after', { cost: 1 });
      expect(pool.running).toBe(1);
      large.open();
      await Promise.all([one, after]);
      expect(large.came).toEqual(['large', 'after']);
    } finally {
      pool.dispose();
    }
  }, 20_000);

  it('a thread that stops fails only its own job; ending the pool answers the waiting ones', async () => {
    const pool = createWorkerPool<Answer>(url, { threads: 1, idleMs: 10_000, lost });
    const [bad, good] = await Promise.all([pool.run({ crash: true }), pool.run({ name: 'next' })]);
    expect(bad).toEqual({ lost: 'crashed on purpose' });
    expect(nameOf(good)).toBe('next');
    const jobs = held(pool);
    const cut = Promise.all([jobs.add('x'), jobs.add('y')]);
    pool.dispose();
    expect((await cut).map((a) => 'lost' in a)).toEqual([true, true]);
    expect(pool.running).toBe(0);
  }, 20_000);

  it('a job cut off is answered once nothing of it runs any more', async () => {
    const pool = createWorkerPool<Answer>(url, { threads: 1, idleMs: 10_000, lost });
    const work = new Int32Array(new SharedArrayBuffer(4));
    const job = pool.run({ spin: work.buffer });
    await expect.poll(() => Atomics.load(work, 0), { timeout: 5_000 }).toBeGreaterThan(0);
    pool.dispose();
    expect(await job).toEqual({ lost: null });
    const left = Atomics.load(work, 0);
    for (let i = 0; i < 5; i++) await new Promise((next) => setTimeout(next, 2));
    expect(Atomics.load(work, 0)).toBe(left);
  }, 20_000);
});
