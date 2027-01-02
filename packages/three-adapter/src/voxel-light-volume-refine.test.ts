/** The light volume's refining order (voxel-light-volume-refine.ts). */
import { describe, expect, it } from 'vitest';
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';

import { frameTurns } from '@thirdlight/shared';

import { VolumeRefiner } from './voxel-light-volume-refine';

/** Updates a brick is refined to (the low tier's). */
const VOLUME_HISTORY_UPDATES = LIGHTING_TIER_SETTINGS.low.voxelLightVolume.historyUpdates;

interface B {
  level: number;
  bx: number;
  by: number;
  bz: number;
  slot: number;
  updates: number;
}

const brick = (bx: number, bz: number, updates = 8): B => ({ level: 0, bx, by: 0, bz, slot: bx * 100 + bz + 1, updates });

describe('the refining', () => {
  it('takes the bricks in front of the eye before those behind, the near before the far, each to its history, then stops until a change', () => {
    // A row of bricks along z through the eye at brick 0, the camera looking along −z.
    const bricks = Array.from({ length: 101 }, (_, i) => brick(0, i - 50));
    const r = new VolumeRefiner<B>();
    const idle = (b: B): boolean => b.updates < VOLUME_HISTORY_UPDATES;
    const firstTaken: B[] = [];
    r.take(() => bricks, idle, [0.5, 0.5, 0.5], [0, 0, -1], 4, firstTaken, VOLUME_HISTORY_UPDATES);
    // Nearest first: the brick holding the eye, the two beside it, then the next in front.
    expect(firstTaken.map((b) => b.bz)).toEqual([0, -1, 1, -2]);
    let frames = 0;
    let order: number[] = [];
    while (!r.refined && frames < 100_000) {
      const list: B[] = [];
      r.take(() => bricks, idle, [0.5, 0.5, 0.5], [0, 0, -1], 4, list, VOLUME_HISTORY_UPDATES);
      for (const b of list) b.updates++;
      if (frames === 400) order = bricks.map((b) => b.updates);
      frames++;
    }
    expect(r.refined).toBe(true);
    expect(bricks.every((b) => b.updates === VOLUME_HISTORY_UPDATES)).toBe(true);
    // Partway, the bricks round the eye are ahead of the far ones (40 bricks off) and of those behind it.
    expect(order[50]! - order[10]!).toBeGreaterThanOrEqual(40);
    expect(order[49]! - order[60]!).toBeGreaterThanOrEqual(10);
    const none: B[] = [];
    r.take(() => bricks, idle, [0.5, 0.5, 0.5], [0, 0, -1], 4, none, VOLUME_HISTORY_UPDATES);
    expect(none).toEqual([]);
    // A change: refining again (here a brick restarted below its history).
    bricks[3]!.updates = 8;
    r.changed();
    expect(r.refined).toBe(false);
    const again: B[] = [];
    r.take(() => bricks, idle, [0.5, 0.5, 0.5], [0, 0, -1], 4, again, VOLUME_HISTORY_UPDATES);
    expect(again).toEqual([bricks[3]]);
    // Taken once a call however the order is made again within it.
    expect(new Set(again).size).toBe(again.length);
  });

  it('of several eyes takes the nearest one to each brick, and in front of whom it lies', () => {
    const bricks = Array.from({ length: 101 }, (_, i) => brick(0, i));
    const taken: B[] = [];
    // One at brick 10 looking along −z, another at brick 90 looking along +z.
    new VolumeRefiner<B>().take(() => bricks, () => true, [0.5, 0.5, 21, 0.5, 0.5, 181], [0, 0, -1, 0, 0, 1], 6, taken, VOLUME_HISTORY_UPDATES);
    expect(taken.map((b) => b.bz).sort((a, b) => a - b)).toEqual([9, 10, 11, 89, 90, 91]);
    const next: B[] = [];
    new VolumeRefiner<B>().take(() => bricks, (b) => !taken.includes(b), [0.5, 0.5, 21, 0.5, 0.5, 181], [0, 0, -1, 0, 0, 1], 2, next, VOLUME_HISTORY_UPDATES);
    expect(next.map((b) => b.bz).sort((a, b) => a - b)).toEqual([8, 92]);
  });

  /** The bricks of refining in each of some frames that have `listed` others and take at most 100. */
  const rooms = (listed: readonly number[], own: number | null, beside = Infinity): number[] => {
    const r = new VolumeRefiner<B>();
    return listed.map((n) => r.room(n, 100, own, beside, 0.5));
  };

  it('fills a share of its own in every frame, whatever else the frame updates', () => {
    expect(rooms([0, 0, 0, 0], 40)).toEqual([40, 40, 40, 40]);
    expect(rooms([10, 40, 70, 100], 40)).toEqual([30, 0, 0, 0]);
    // Never more than a frame takes at all.
    expect(rooms([0], 140)).toEqual([100]);
  });

  it('goes with what a dispatch is made for anyway where a small one is hardly worth its fixed time', () => {
    expect(rooms([10, 70, 100], null)).toEqual([90, 30, 0]);
    // As many as its own share holds once the others pay that time: a few new bricks a frame never bring it the live light's.
    expect(rooms([1, 10, 70, 100], null, 35)).toEqual([35, 35, 30, 0]);
    // Alone: a full one on the half of the frames its share comes to.
    expect(rooms([0, 0, 0, 0, 0, 0], null)).toEqual([0, 100, 0, 100, 0, 100]);
  });

  it('takes less of its share the more light the bricks next in turn have had', () => {
    const r = new VolumeRefiner<B>();
    const near = brick(0, 0);
    const far = brick(0, -12);
    /** The share once `near` and `far` have had these updates. */
    const worth = (a: number, b: number): number => {
      near.updates = a;
      far.updates = b;
      r.changed();
      // (So many calls: an order of all there are, one a call here, is gone through four times, and the next is made meanwhile.)
      for (let k = 0; k < 17; k++) r.take(() => [near, far], (x) => x.updates < 128, [0.5, 0.5, 0.5], [0, 0, -1], 1, [], 128);
      return r.worth;
    };
    expect(r.worth).toBe(1);
    expect([worth(8, 8), worth(32, 32), worth(64, 64), worth(127, 127)]).toEqual([1, 1, 0.5, 32 / 127]);
    // By the order: a brick 24 m off that has had none to speak of hurries nobody; one beside the eye does.
    expect([worth(128, 40), worth(64, 8), worth(8, 64)]).toEqual([0.5, 1, 1]);
  });

  it('looks through all the bricks once in four frames, a quarter in each, while the frame has room for more than there are', () => {
    const bricks = Array.from({ length: 40 }, (_, i) => brick(0, i));
    const r = new VolumeRefiner<B>();
    let looked = 0;
    const all = function* (): Generator<B> {
      for (const b of bricks) {
        looked++;
        yield b;
      }
    };
    const each: number[] = [];
    for (let frame = 0; frame < 40; frame++) {
      const list: B[] = [];
      looked = 0;
      r.take(all, (b) => b.updates < 128, [0.5, 0.5, 0.5], [0, 0, -1], 100, list, 128);
      each.push(looked);
      expect(new Set(list).size).toBe(40);
      expect(list.length).toBe(40);
      for (const b of list) b.updates++;
    }
    // (The first order is made at once, and the second begun with it.)
    expect(each).toEqual([50, ...Array<number>(39).fill(10)]);
  });

  it('makes an order in the frames the last one holds for, by where the eye is then, and holds it longer where a frame is short', () => {
    const bricks = Array.from({ length: 80 }, (_, i) => brick(0, i));
    const r = new VolumeRefiner<B>();
    let looked = 0;
    const all = function* (): Generator<B> {
      for (const b of bricks) {
        looked++;
        yield b;
      }
    };
    const take = (z: number): number[] => {
      const list: B[] = [];
      looked = 0;
      r.take(all, (b) => b.updates < 128, [0.5, 0.5, 2 * z + 0.5], [0, 0, 1], 5, list, 128);
      for (const b of list) b.updates++;
      return list.map((b) => b.bz);
    };
    const each: number[] = [];
    const run = (z: number, frames: number): number[] => Array.from({ length: frames }, () => (take(z), each.push(looked), looked));
    expect(take(0)).toEqual([0, 1, 2, 3, 4]);
    run(0, 7);
    expect(each).toEqual(Array<number>(7).fill(20));
    // The eye goes to the row's end: what it is to have is the next order's.
    run(79, 8);
    expect(Math.min(...take(79))).toBeGreaterThan(60);
    frameTurns.fixed = 3;
    each.length = 0;
    try {
      run(79, 40);
    } finally {
      frameTurns.fixed = null;
    }
    // (One order in twelve frames instead of four.)
    expect(Math.max(...each.slice(-24))).toBeLessThanOrEqual(7);
    expect(each.slice(-24).reduce((a, b) => a + b, 0)).toBe(160);
  });

  it('of an order made ahead that found none looks at all of them again: a change may have come after its look', () => {
    const bricks = [brick(0, 0, 127), brick(0, 1, 128)];
    const r = new VolumeRefiner<B>();
    const take = (): number[] => {
      const list: B[] = [];
      r.take(() => bricks, (x) => x.updates < 128, [0.5, 0.5, 0.5], [0, 0, -1], 4, list, 128);
      for (const x of list) x.updates++;
      return list.map((x) => x.bz);
    };
    expect(take()).toEqual([0]);
    // Both have their history. The order made ahead in the first call still has the first; the one after it finds none.
    for (let k = 0; k < 5; k++) expect(take()).toEqual([]);
    expect(r.refined).toBe(false);
    bricks[1]!.updates = 100;
    r.changed();
    expect([take(), take(), take()]).toEqual([[], [], [1]]);
    expect(r.refined).toBe(false);
  });

  it('adds nothing once every brick has had its history', () => {
    const r = new VolumeRefiner<B>();
    r.take(() => [], () => true, [0.5, 0.5, 0.5], [0, 0, -1], 4, [], VOLUME_HISTORY_UPDATES);
    expect(r.refined).toBe(true);
    expect([r.room(0, 100, 40, 35, 0.5), r.room(10, 100, null, 35, 0.5)]).toEqual([0, 0]);
    r.changed();
    expect(r.room(0, 100, 40, 35, 0.5)).toBe(40);
  });
});
