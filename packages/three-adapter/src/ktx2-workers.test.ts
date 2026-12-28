/**
 * The page's texture transcoder: how many workers it runs (on the threads the machine has, fewer while frames are
 * drawn), the pool it runs them in, which three's own loader takes in place of its own, and the context it asks the GPU
 * for its formats with.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { frameArbiter } from '@thirdlight/shared';

import { ktx2FrameDrawn, ktx2WorkerCount, sharedKtx2Loader } from './ktx2';
import { TRANSCODER_REST_MS, TranscoderWorkers, type TranscoderWorker } from './transcoder-workers';

describe('ktx2WorkerCount', () => {
  it('leaves the page its thread, between the loader\'s default and the most a page asks for', () => {
    expect([1, 2, 4, 5, 6, 8, 9, 16, 64].map((n) => ktx2WorkerCount(n))).toEqual([4, 4, 4, 4, 5, 7, 8, 8, 8]);
  });

  it('takes a quarter of the threads while frames are drawn', () => {
    expect([1, 2, 4, 6, 8, 12, 16, 64].map((n) => ktx2WorkerCount(n, true))).toEqual([1, 1, 1, 2, 2, 3, 4, 4]);
  });

  it('keeps the loader\'s default where the browser does not say, half of it while frames are drawn', () => {
    expect([undefined, Number.NaN].map((n) => [ktx2WorkerCount(n), ktx2WorkerCount(n, true)])).toEqual([[4, 2], [4, 2]]);
  });
});

describe('the formats the page\'s textures are written in', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('are asked of a context of their own, let go as soon as it said them all', () => {
    const asked: string[] = [];
    const gl = {
      getExtension: (name: string) => {
        asked.push(name);
        if (name === 'WEBGL_lose_context') return { loseContext: () => void asked.push('let go') };
        return name === 'EXT_texture_compression_bptc' ? {} : null;
      },
    };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => gl }) });
    const loader = sharedKtx2Loader('/formats-test/') as unknown as { workerConfig: Record<string, boolean> };
    expect(loader.workerConfig).toMatchObject({ bptcSupported: true, astcSupported: false });
    expect(asked.filter((name) => name === 'let go')).toHaveLength(1);
    expect(asked.at(-1)).toBe('let go');
    // The same page's next textures ask nothing.
    asked.length = 0;
    expect(sharedKtx2Loader('/formats-test/')).toBe(loader);
    expect(asked).toEqual([]);
  });
});

/** Workers that answer when told to. */
class FakeWorker implements TranscoderWorker {
  readonly got: unknown[] = [];
  ended = false;
  private readonly heard: Record<string, (e: MessageEvent & ErrorEvent) => void> = {};
  postMessage(message: unknown): void {
    if (this.ended) throw new Error('given work after its end');
    this.got.push(message);
  }
  addEventListener(type: 'message' | 'error', listener: (e: MessageEvent & ErrorEvent) => void): void {
    this.heard[type] = listener;
  }
  terminate(): void {
    this.ended = true;
  }
  answer(data: unknown = { type: 'transcode' }): void {
    this.heard['message']!({ data } as MessageEvent & ErrorEvent);
  }
  die(message: string): void {
    this.heard['error']!({ message } as MessageEvent & ErrorEvent);
  }
}

function pool(count: { most: number }): { workers: TranscoderWorkers; made: FakeWorker[]; texture: (name: string) => Promise<string> } {
  const made: FakeWorker[] = [];
  const workers = new TranscoderWorkers(() => count.most);
  workers.setWorkerCreator(() => {
    const w = new FakeWorker();
    made.push(w);
    return w;
  });
  const texture = (name: string): Promise<string> => workers.postMessage(name, []).then(() => `${name} done`, (e: Error) => `${name}: ${e.message}`);
  return { workers, made, texture };
}

describe('the page\'s transcoder', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    ktx2FrameDrawn({ live: false });
    frameArbiter.cover(false);
  });

  it('has the threads the frames were to have while nobody sees them', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    vi.stubGlobal('navigator', { hardwareConcurrency: 16 });
    const { workerPool } = sharedKtx2Loader('/unseen-test/') as unknown as { workerPool: TranscoderWorkers };
    const made: FakeWorker[] = [];
    workerPool.setWorkerCreator(() => {
      made.push(new FakeWorker());
      return made.at(-1)!;
    });
    ktx2FrameDrawn({ live: true });
    for (let i = 0; i < 20; i++) void workerPool.postMessage(i, []).catch(() => undefined);
    expect(workerPool.size).toBe(ktx2WorkerCount(16, true));
    frameArbiter.cover(true);
    made[0]!.answer();
    expect(workerPool.size).toBe(ktx2WorkerCount(16));
    // Seen again: those past the count end with the texture they are at.
    frameArbiter.cover(false);
    for (const w of [...made]) if (!w.ended) w.answer();
    ktx2FrameDrawn({ live: true });
    expect(workerPool.size).toBe(ktx2WorkerCount(16, true));
    workerPool.dispose();
  });
});

describe('the transcoder\'s workers', () => {
  afterEach(() => void vi.useRealTimers());

  it('comes down to a smaller count without losing a texture: busy workers past it are ended with their texture done', async () => {
    const count = { most: 3 };
    const { workers, made, texture } = pool(count);
    const all = ['a', 'b', 'c', 'd', 'e'].map(texture);
    expect(made.map((w) => w.got)).toEqual([['a'], ['b'], ['c']]);
    count.most = 1;
    workers.trim();
    expect(workers.size).toBe(3);
    made[0]!.answer();
    made[2]!.answer();
    // Two ended; what waits waits for the one that stays.
    expect(made.map((w) => [w.ended, w.got.length])).toEqual([[true, 1], [false, 1], [true, 1]]);
    made[1]!.answer();
    made[1]!.answer();
    made[1]!.answer();
    expect(await Promise.all(all)).toEqual(['a done', 'b done', 'c done', 'd done', 'e done']);
    expect([made.length, workers.size]).toEqual([3, 1]);
    workers.dispose();
  });

  it('ends idle workers past the count when asked, and all of them once they had nothing to do for a while', () => {
    vi.useFakeTimers();
    const count = { most: 4 };
    const { workers, made, texture } = pool(count);
    for (const name of ['a', 'b', 'c', 'd']) void texture(name);
    for (const w of made) w.answer();
    expect(workers.size).toBe(4);
    count.most = 2;
    workers.trim();
    expect(workers.size).toBe(2);
    vi.advanceTimersByTime(TRANSCODER_REST_MS - 1);
    void texture('e');
    vi.advanceTimersByTime(TRANSCODER_REST_MS);
    expect([made.length, workers.size]).toEqual([4, 2]);
    made.find((w) => w.got.includes('e'))!.answer();
    vi.advanceTimersByTime(TRANSCODER_REST_MS);
    expect([workers.size, made.every((w) => w.ended)]).toEqual([0, true]);
    // The next texture starts one again.
    void texture('f');
    expect([made.length, workers.size, made[4]!.got]).toEqual([5, 1, ['f']]);
    workers.dispose();
    expect(made[4]!.ended).toBe(true);
  });

  it('fails the texture a worker died at, and gives none to a worker whose transcoder failed', async () => {
    const { workers, made, texture } = pool({ most: 1 });
    const all = ['a', 'b', 'c'].map(texture);
    made[0]!.die('out of memory');
    expect([made[0]!.ended, made[1]!.got]).toEqual([true, ['b']]);
    // The loader reads the failure out of the answer.
    made[1]!.answer({ type: 'error', error: 'broken file' });
    expect([made[1]!.ended, made[2]!.got]).toEqual([true, ['c']]);
    made[2]!.answer();
    expect(await Promise.all(all)).toEqual(['a: the texture transcoder stopped: out of memory', 'b done', 'c done']);
    workers.dispose();
  });
});
