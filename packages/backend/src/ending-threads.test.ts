/** Threads ended while they compress: Node would abort this whole process at one ended as it makes a zlib stream. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Worker } from 'node:worker_threads';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { endThread, startThread, threadsEnded } from './ending-threads';

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'tl-ending-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A thread's script that says it started, then runs `body` for ever. */
function script(name: string, body: string): URL {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(
    file,
    `import { parentPort } from 'node:worker_threads';
import { deflateRaw, gunzipSync, gzipSync, zstdCompressSync } from 'node:zlib';
import { guardCompression, startThread } from ${JSON.stringify(new URL('./ending-threads.ts', import.meta.url).href)};
guardCompression();
const bytes = Buffer.alloc(2000, 7);
${body}
`,
  );
  return new URL(`file://${file}`);
}
const said = (w: Worker): Promise<unknown> => new Promise((ok, no) => void w.once('message', ok).once('error', no));
const LOOP = `parentPort.postMessage('on'); for (;;) { zstdCompressSync(bytes); gunzipSync(gzipSync(bytes)); }`;

/** Starts and ends `rounds` × 3 threads of a script, each at another moment of its work. */
async function endMany(url: URL, rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    const threads = [startThread(url), startThread(url), startThread(url)];
    await Promise.all(threads.map(said));
    await new Promise((ok) => setTimeout(ok, i % 4));
    await Promise.all(threads.map(endThread));
  }
}

describe('threads ended at any moment', () => {
  it('while they compress and read compressed bytes: every one ends, and the process goes on', async () => {
    await endMany(script('sync', LOOP), 60);
  }, 120_000);

  it('while they compress beside their own work', async () => {
    await endMany(script('async', `const go = () => deflateRaw(bytes, go); for (let k = 0; k < 4; k++) go(); parentPort.postMessage('on');`), 30);
  }, 120_000);

  it('with threads of their own that compress', async () => {
    const inner = script('inner', LOOP);
    await endMany(script('outer', `const t = startThread(new URL(${JSON.stringify(inner.href)})); t.once('message', (m) => parentPort.postMessage(m));`), 30);
  }, 120_000);

  it('gives the work as before, and hands a thread its own data', async () => {
    const w = startThread(
      script('once', `const { workerData } = await import('node:worker_threads'); parentPort.postMessage([workerData.name, gunzipSync(gzipSync(bytes)).equals(bytes), zstdCompressSync(bytes).length < 100]);`),
      { workerData: { name: 'a' } },
    );
    expect(await said(w)).toEqual(['a', true, true]);
    void endThread(w);
    await threadsEnded();
    expect(w.threadId).toBe(-1);
  });
});
