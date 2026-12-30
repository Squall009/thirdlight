/**
 * The one wiring a running game's world and the editor's Scene view share for
 * their open regions, walk graph and stamp channel: which event reaches
 * which, what is left alone (shader data and relief alone, other events),
 * an absent follower skipped, and a stamp's chunks stitched and walked again.
 * The followers here record their calls; the classes they stand for keep
 * their own tests.
 */
import { describe, expect, it } from 'vitest';
import type { OpenRegionStitch } from './open-region-stitch';
import type { PropLightChannel } from './prop-channel';
import { ALL_DERIVED_PARTS, DERIVED_PART } from './record';
import { followStamps, followStream } from './stream-followers';
import type { StreamEvent } from './voxel-streamer';
import type { WalkGraph } from './walk-graph';

function recorders(): { calls: string[]; channel: PropLightChannel; regions: OpenRegionStitch; walk: WalkGraph; stamp: (classes: boolean) => void } {
  const calls: string[] = [];
  const rec = (name: string) => (...a: unknown[]) => void calls.push(`${name}(${a.map((x) => JSON.stringify(x)).join(',')})`);
  let listener: ((cx: number, cy: number, cz: number, classes: boolean, mips: boolean) => void) | null = null;
  const channel = { loaded: rec('channel.loaded'), unloaded: rec('channel.unloaded'), listen: (fn: typeof listener) => void (listener = fn) } as unknown as PropLightChannel;
  const regions = { touch: rec('regions.touch') } as unknown as OpenRegionStitch;
  const walk = { touch: rec('walk.touch'), touchStamp: rec('walk.touchStamp'), editSwapped: rec('walk.editSwapped') } as unknown as WalkGraph;
  return { calls, channel, regions, walk, stamp: (classes) => listener!(1, 2, 3, classes, false) };
}

describe('a world stream followed by its regions, walk graph and stamps', () => {
  it('passes each event to the followers that read it, and says whether it touched them', () => {
    const r = recorders();
    const at = { cx: 1, cy: 2, cz: 3 };
    const chunk = (changed: number): StreamEvent => ({ type: 'chunk', ...at, changed }) as unknown as StreamEvent;
    expect(followStream({ type: 'loaded', ...at }, r.channel, r.regions, r.walk)).toBe(true);
    expect(followStream({ type: 'unloaded', ...at }, r.channel, r.regions, r.walk)).toBe(true);
    expect(followStream(chunk(ALL_DERIVED_PARTS), r.channel, r.regions, r.walk)).toBe(true);
    expect(followStream({ type: 'swap', report: { groups: ['g'] } } as unknown as StreamEvent, r.channel, r.regions, r.walk)).toBe(true);
    expect(r.calls).toEqual(['channel.loaded(1,2,3)', 'regions.touch(1,2,3)', 'walk.touch(1,2,3)', 'channel.unloaded(1,2,3)', 'regions.touch(1,2,3)', 'walk.touch(1,2,3)', 'walk.editSwapped(["g"])']);
    // Everything but what one walks in and is enclosed by (derived again and as it was, or shader data or relief alone), and events these do not read: nothing touched.
    r.calls.length = 0;
    expect(followStream(chunk(ALL_DERIVED_PARTS & ~DERIVED_PART.nav), r.channel, r.regions, r.walk)).toBe(false);
    expect(followStream(chunk(0), r.channel, r.regions, r.walk)).toBe(false);
    expect(followStream({ type: 'mismatch', ...at, applied: true }, r.channel, r.regions, r.walk)).toBe(false);
    expect(r.calls).toEqual([]);
    // An absent follower is skipped (a world with no walk graph yet, a game with no stamp channel).
    expect(followStream({ type: 'unloaded', ...at }, null, r.regions, null)).toBe(true);
    expect(r.calls).toEqual(['regions.touch(1,2,3)']);
  });

  it('stitches and walks again the chunks under a stamp that changed classes, the walk graph as it is then', () => {
    const r = recorders();
    let walk: WalkGraph | null = null;
    followStamps(r.channel, r.regions, () => walk);
    r.stamp(false);
    expect(r.calls).toEqual([]);
    r.stamp(true);
    walk = r.walk;
    r.stamp(true);
    expect(r.calls).toEqual(['regions.touch(1,2,3)', 'regions.touch(1,2,3)', 'walk.touchStamp(1,2,3)']);
  });
});
