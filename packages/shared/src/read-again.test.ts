/**
 * Which failed reads are asked again and which are answers, over real `Response`s, and when the tries come.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reach, READ_AGAIN_WAITS_MS, readAgain, UnreachableError } from './read-again';

/** What a request comes to: its bytes as text, or whether it is asked again, with the words. */
const outcome = (send: () => Promise<Response>): Promise<string> =>
  reach('a.bin', send).then(
    (r) => `${r.status} ${new TextDecoder().decode(r.bytes)}`,
    (e: Error) => `${e instanceof UnreachableError ? 'again' : 'refused'}: ${e.message}`,
  );
const answer = (status: number, body = '') => (): Promise<Response> => Promise.resolve(new Response(body, { status }));

describe('reach', () => {
  it('hands over what the server gave, an empty range past the end of a file included', async () => {
    expect(await outcome(answer(200, 'all'))).toBe('200 all');
    expect(await outcome(answer(206, 'part'))).toBe('206 part');
    expect(await outcome(answer(416))).toBe('416 ');
  });

  it('asks again where nothing answered for the file, and takes a refusal for an answer', async () => {
    expect(await outcome(() => Promise.reject(new TypeError('Failed to fetch')))).toBe('again: no answer for a.bin (Failed to fetch)');
    for (const status of [408, 429, 500, 502, 503, 504]) expect(await outcome(answer(status, '<html>busy</html>'))).toBe(`again: no answer for a.bin (HTTP ${status})`);
    for (const status of [400, 401, 403, 404, 410]) expect(await outcome(answer(status, 'Not Found'))).toBe(`refused: read failed for a.bin (HTTP ${status})`);
    // The same status in the server's own words says why, and will say it again.
    expect(await outcome(answer(503, JSON.stringify({ ok: false, error: { message: 'this play has ended' } })))).toBe('refused: this play has ended');
  });

  it('asks again for an answer that broke off', async () => {
    let sent = 0;
    const broken = (): Promise<Response> =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            pull: (c) => {
              if (sent++ === 0) c.enqueue(new Uint8Array(4));
              else c.error(new TypeError('network error'));
            },
          }),
        ),
      );
    expect(await outcome(broken)).toBe('again: the answer for a.bin broke off (network error)');
  });
});

describe('readAgain', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Runs `readAgain` over a read that fails `fails` times: when each try came (ms) and what came of it. */
  async function run(fails: number, error: Error, waits?: Parameters<typeof readAgain>[1]): Promise<{ tries: number[]; end: string }> {
    const t0 = Date.now();
    const tries: number[] = [];
    const read = async (): Promise<string> => {
      tries.push(Date.now() - t0);
      if (tries.length <= fails) throw error;
      return 'read';
    };
    const end = (waits === undefined ? readAgain(read) : readAgain(read, waits)).then((r) => r, (e: Error) => e.message);
    await vi.runAllTimersAsync();
    return { tries, end: await end };
  }

  it('comes through a drop, asking less and less often', async () => {
    expect(await run(3, new UnreachableError('no line'))).toEqual({ tries: [0, 250, 750, 1750], end: 'read' });
  });

  it('gives up with the last error once its waits are used up, about half a minute on', async () => {
    const r = await run(Infinity, new UnreachableError('no line'));
    expect(r.end).toBe('no line');
    expect(r.tries).toHaveLength(READ_AGAIN_WAITS_MS.length + 1);
    expect(r.tries.at(-1)).toBe(READ_AGAIN_WAITS_MS.reduce((a, b) => a + b, 0));
  });

  it('never repeats a read that was answered', async () => {
    expect(await run(Infinity, new Error('read failed for a.bin (HTTP 404)'))).toEqual({ tries: [0], end: 'read failed for a.bin (HTTP 404)' });
  });

  it('goes on for as long as its reader wants it', async () => {
    let asked = 0;
    expect(await run(Infinity, new UnreachableError('no line'), () => (++asked < 20 ? 2000 : null))).toMatchObject({ end: 'no line', tries: { length: 20 } });
  });
});
