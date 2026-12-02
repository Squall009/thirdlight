/**
 * The Play start's progress as the editor shows it: read every interval while the start is open, the stage on the Play
 * button, the stage a refused start was in, nothing after it is stopped (vitest's fake timers drive the interval).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlayStartProgress } from '@thirdlight/protocol';
import { PLAY_START_PRESSED, PLAY_START_WATCH_MS, playRefusedNotice, playStartingOf, startPlayOnce, watchPlayStart, type PlayStarting } from './play-start-watch';

const under = (stage: string, what: string, elapsedMs: number): PlayStartProgress => ({ ok: true, starting: true, stage, what, elapsedMs, stageMs: 0, done: {} });

afterEach(() => vi.useRealTimers());

describe('play start watch', () => {
  it('shows the stage under way in whole seconds, nothing when none is', () => {
    expect(playStartingOf(under('closure.assets', 'preparing assets and texture arrays', 12_400))).toEqual({ stage: 'closure.assets', what: 'preparing assets and texture arrays', seconds: 12 });
    expect(playStartingOf({ ok: true, starting: false })).toBeNull();
  });

  it('names the stage a refused start was in (a timeout too), or the refusal alone', () => {
    expect(playRefusedNotice('504 Gateway Timeout', { stage: 'check', what: "checking the project's files (imports missing from the cache are made again)", seconds: 120 })).toBe("Play refused while checking the project's files (imports missing from the cache are made again) (120 s in): 504 Gateway Timeout");
    expect(playRefusedNotice('a script does not compile', null)).toBe('Play refused: a script does not compile');
  });

  it('reads the progress each interval until stopped, telling each start under way and skipping failed reads', async () => {
    vi.useFakeTimers();
    const answers: Array<PlayStartProgress | Error> = [under('check', 'checking', 300), new Error('network'), { ok: true, starting: false }, under('closure.assets', 'preparing', 1300)];
    let reads = 0;
    const seen: string[] = [];
    const stop = watchPlayStart(
      () => {
        const a = answers[Math.min(reads++, answers.length - 1)]!;
        return a instanceof Error ? Promise.reject(a) : Promise.resolve(a);
      },
      (s) => seen.push(`${s.stage}@${s.seconds}`),
    );
    expect(reads).toBe(0);
    for (let i = 0; i < 4; i++) await vi.advanceTimersByTimeAsync(PLAY_START_WATCH_MS);
    expect(reads).toBe(4);
    expect(seen).toEqual(['check@0', 'closure.assets@1']);
    stop();
    await vi.advanceTimersByTimeAsync(PLAY_START_WATCH_MS * 4);
    expect(reads).toBe(4);
  });

  it('shows the press at once and sends one start while it is open: a second press sends nothing, a press after it ends starts again', async () => {
    const open = { current: false };
    const shown: Array<PlayStarting | null> = [];
    const sent: Array<(v: string) => void> = [];
    const start = (): Promise<string> => new Promise<string>((resolve) => void sent.push(resolve));
    const first = startPlayOnce(open, (s) => shown.push(s), start);
    // Before any await: the button already shows the press (disabled), and the start is sent.
    expect(shown).toEqual([PLAY_START_PRESSED]);
    expect(sent).toHaveLength(1);
    expect(await startPlayOnce(open, (s) => shown.push(s), start)).toBeNull();
    expect(sent).toHaveLength(1);
    sent[0]!('play-1');
    expect(await first).toBe('play-1');
    expect(shown).toEqual([PLAY_START_PRESSED, null]);
    const again = startPlayOnce(open, (s) => shown.push(s), start);
    expect(sent).toHaveLength(2);
    sent[1]!('play-2');
    expect(await again).toBe('play-2');
  });
});
