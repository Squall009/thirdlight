import { describe, expect, it } from 'vitest';
import { frameSliceMs } from '@thirdlight/shared';

import { VolumeEdits, VolumeHistory, VolumePendingChanges, volumeWalkChange } from './voxel-light-volume-changes';
import { volumeBesideKeys, volumeBrickKept, volumeBrickKey, volumeBlockBricks, volumeMarkBoxes } from './voxel-light-volume-layout';
import { VoxelLightVolume } from './voxel-light-volume';
import { volumePredicateSource } from './voxel-light-volume-reference';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { VolumeWindows, VolumeWindowSets, type PlacedBrick } from './voxel-light-volume-windows';

/**
 * A batch's changes taken in the volume's slice of later frames: a stepping clock (each change costs `costMs` of it),
 * drained a frame at a time while the frame's time is under the slice. Returns the frames it took and every change
 * in the order taken.
 */
function sliced(n: number, costMs: number, slice: number): { frames: number; taken: string[]; perFrame: number[] } {
  const q = new VolumePendingChanges<number>();
  for (let i = 0; i < n; i++) q.add(`${i},0,0`, i);
  const taken: string[] = [];
  const perFrame: number[] = [];
  let clock = 0;
  let frames = 0;
  while (q.size > 0) {
    const t0 = clock;
    perFrame.push(q.drain(() => clock - t0 < slice, (key) => {
      taken.push(key);
      clock += costMs;
    }));
    frames++;
    clock += 33.3;
  }
  return { frames, taken, perFrame };
}

describe('the light volume changes taken in its frame slice', () => {
  const slice = frameSliceMs('surfacePrepare');

  it('spreads a batch of many blocks over frames, each frame within its slice but one change at least', () => {
    // A flight's start: the level-0 ring's blocks at once, 0.3 ms each.
    const { frames, taken, perFrame } = sliced(240, 0.3, slice);
    const each = Math.ceil(slice / 0.3);
    expect(frames).toBeGreaterThanOrEqual(Math.floor(240 / each));
    expect(Math.max(...perFrame)).toBe(each);
    expect(taken.length).toBe(240);
    // The same changes as taken all at once, in the order they came.
    expect(taken).toEqual(Array.from({ length: 240 }, (_, i) => `${i},0,0`));
    // A change dearer than the whole slice still moves one a frame.
    const slow = sliced(5, 3 * slice, slice);
    expect(slow.frames).toBe(5);
    expect(slow.perFrame.every((k) => k === 1)).toBe(true);
  });

  it('keeps the first state of a block changed again before it was looked at', () => {
    const q = new VolumePendingChanges<string>();
    q.add('1,2,3', 'before the first batch');
    q.add('1,2,3', 'between the batches');
    q.add('4,5,6', 'only');
    const got: Array<[string, string]> = [];
    q.drain(() => true, (k, v) => got.push([k, v]));
    expect(got).toEqual([['1,2,3', 'before the first batch'], ['4,5,6', 'only']]);
    expect(q.size).toBe(0);
  });
});

describe('the edits the light volume tells its bricks of', () => {
  const place = (x: number) => [[x, 0, 0], [x, 0, 0]] as const;

  it('the first at once, those after it together and each place once, a second apart', () => {
    const e = new VolumeEdits();
    expect([e.take(0), e.going]).toEqual([[], false]);
    e.add([place(1)], 1000);
    expect(e.take(1000)).toEqual([place(1)]);
    // A wall shot at ten times a second for a second and a half.
    const told: unknown[][] = [];
    for (let t = 1100; t <= 2500; t += 100) {
      e.add([place(t % 200 === 0 ? 2 : 3)], t);
      const now = e.take(t);
      if (now.length > 0) told.push([t, ...now]);
    }
    expect(told).toEqual([[2000, place(3), place(2)]]);
    expect([e.take(2900), e.take(3000)]).toEqual([[], [place(3), place(2)]]);
  });

  it('of a blast at once, with what waits', () => {
    const e = new VolumeEdits();
    const blast = [[0, 0, 0], [2, 1, 1]] as const;
    e.add([place(1)], 0);
    e.take(0);
    e.add([place(2)], 100);
    expect(e.take(100)).toEqual([]);
    e.add([blast], 200);
    expect(e.take(200)).toEqual([place(2), blast]);
    e.add([place(3)], 300);
    expect(e.take(300)).toEqual([]);
  });

  it('are over once some seconds after the last, which is said once', () => {
    const e = new VolumeEdits();
    expect(e.ended(5000)).toBe(false);
    e.add([place(1)], 5000);
    e.add([], 9000);
    expect([e.going, e.ended(6900), e.going, e.ended(7000), e.going, e.ended(9000)]).toEqual([true, false, true, true, false, false]);
  });
});

describe('the light volume history through a change of light', () => {
  const SETTLE = 8;
  const CONTINUE = 30;

  /**
   * One cell of a brick as the update blends it (the WGSL's `mix(old, estimate, 1 / (updates + 1))`, the estimate
   * alone from nothing), updated once a frame while stale, under the light `light(frame)` and the changes `changes`
   * (frames at which the light changed and the brick was marked). Returns the cell's light once it settled after the
   * last change, and the frames that took.
   */
  function model(light: (f: number) => number, changes: ReadonlySet<number>, frames: number): { value: number; settledAt: number | null } {
    const b = { updates: 0, samples: 0, target: SETTLE, value: 0 };
    let stale = true;
    const h = new VolumeHistory<typeof b>(SETTLE, CONTINUE, () => void (stale = true));
    let settledAt: number | null = null;
    for (let f = 0; f < frames; f++) {
      if (changes.has(f)) h.marked(b, h.change(f));
      h.frame(f);
      if (stale) {
        const est = light(f);
        b.value = b.updates === 0 ? est : b.value + (est - b.value) / (b.updates + 1);
        b.updates++;
        b.samples++;
        if (b.updates >= SETTLE) stale = false;
        settledAt = stale || h.waiting > 0 ? null : (settledAt ?? f);
      }
    }
    return { value: b.value, settledAt };
  }

  it('a lamp taken out: nothing of its light is left once the brick settles again', () => {
    // Lit (1) until frame 100, then out (0): one change.
    const r = model((f) => (f < 100 ? 1 : 0), new Set([100]), 200);
    expect(Math.abs(r.value)).toBeLessThan(0.01);
    expect(r.settledAt).toBe(100 + SETTLE - 1);
  });

  it('a light changing every frame for two seconds (a blend of looks): followed, and nothing of the old once it stops', () => {
    const changes = new Set(Array.from({ length: 60 }, (_, i) => 100 + i));
    const light = (f: number): number => (f < 100 ? 1 : f < 160 ? 1 - (f - 100) / 60 : 0);
    const r = model(light, changes, 400);
    expect(Math.abs(r.value)).toBeLessThan(0.01);
    // It starts again once the changes have stopped for `CONTINUE` frames, and settles from there.
    expect(r.settledAt).toBe(159 + CONTINUE + 1 + SETTLE - 1);
    // Meanwhile it follows: half its history kept a change, never from nothing.
    const mid = model(light, changes, 130);
    expect(mid.value).toBeGreaterThan(light(129));
    expect(mid.value).toBeLessThan(1);
  });
});

describe('the light volume past a changed lamp\'s reach', () => {
  const SETTLE = 8;
  const OUTER = 2;

  /**
   * Two bricks under a lamp switched off at frame 50: one in its reach (its light: the lamp's 1 and the rest's 0.2) and
   * one past it (its bounce: 0.3, the rest 0.2), each updated once a frame while stale by the WGSL's blend (its
   * weight by `volumeBlendWeight`'s rule: the estimate alone from nothing). Returns the frames each took to settle again
   * and what was left of the lamp's light in each once both settled.
   */
  function lampOff(outer: number): { settled: [number, number]; left: [number, number] } {
    const inner = { updates: SETTLE, samples: SETTLE, target: SETTLE, value: 1.2 };
    const past = { updates: SETTLE, samples: SETTLE, target: SETTLE, value: 0.5 };
    const stale = new Set<typeof inner>();
    const h = new VolumeHistory<typeof inner>(SETTLE, 30, (b) => void stale.add(b));
    const settled: [number, number] = [-1, -1];
    for (let f = 0; f < 200; f++) {
      if (f === 50) {
        const continuing = h.change(f);
        h.restart(inner);
        h.marked(past, continuing, true, outer);
      }
      h.frame(f);
      for (const [i, b] of [inner, past].entries()) {
        if (!stale.has(b)) continue;
        const est = 0.2;
        const w = 1 / (Math.ceil(b.updates / 4) + 1);
        b.value = b.updates === 0 ? est : b.value + (est - b.value) * w;
        b.updates++;
        if (b.updates >= b.target) {
          stale.delete(b);
          settled[i] = f;
        }
      }
    }
    return { settled, left: [(inner.value - 0.2) / 1, (past.value - 0.2) / 0.3] };
  }

  it('settles the bricks past the reach in fewer updates, with nothing of the lamp left in either', () => {
    const r = lampOff(OUTER);
    expect(r.settled).toEqual([50 + SETTLE - 1, 50 + OUTER - 1]);
    expect(Math.abs(r.left[0])).toBeLessThan(0.01);
    expect(Math.abs(r.left[1])).toBeLessThan(0.01);
    // The settle count for both, as every brick took before.
    expect(lampOff(SETTLE).settled).toEqual([50 + SETTLE - 1, 50 + SETTLE - 1]);
  });

  it('gives a brick past the reach its fewer updates, the settle count while changes continue, and the larger target once they stop', () => {
    const b = { updates: SETTLE, samples: SETTLE, target: SETTLE };
    const marks: number[] = [];
    const h = new VolumeHistory<typeof b>(SETTLE, 30, () => void marks.push(b.target));
    h.marked(b, h.change(0), true, OUTER);
    expect(b.target).toBe(OUTER);
    expect(b.updates).toBe(0);
    // A lamp moving: within the continue frames, half its history and the settle count; once they stop, from nothing
    // with the larger of the targets it was marked with (the nearer change's).
    b.updates = SETTLE;
    h.marked(b, h.change(10), true, OUTER);
    expect(b.updates).toBe(SETTLE >> 1);
    expect(b.target).toBe(SETTLE);
    h.marked(b, h.change(12), true, SETTLE);
    h.frame(100);
    expect(b.updates).toBe(0);
    expect(b.target).toBe(SETTLE);
  });
});


/** The windows of a volume, level 0's at a corner and so many bricks wide (half as tall), a set each. */
function windowsAt(...near: readonly (readonly [corner: readonly number[], across: number])[]): VolumeWindowSets<PlacedBrick> {
  const sets = near.map(([corner, across], n) => {
    const set = new VolumeWindows<PlacedBrick>(n, { indexTex: null as never, lampIndex: null as never });
    set.origins[0]!.splice(0, 3, ...corner);
    set.dims[0]!.splice(0, 3, across, across / 2, across);
    return set;
  });
  const windows = new VolumeWindowSets(sets[0]!, { make: () => sets[0]!, drop: () => undefined, slots: 0, across: 0, ground: () => null });
  windows.used.splice(0, 1, ...sets);
  return windows;
}

describe('the light volume under a near node that splits and merges (an orbiting eye)', () => {
  const SETTLE = 8;
  const HISTORY = 128;
  // The bench room's walk block (level-0 cells 0 … 31): as a level-0 chunk drawn, and with a hole dug in its east wall.
  const room = volumePredicateSource(benchRoomSolid, [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light');
  const dug = volumePredicateSource((x, y, z) => (x === 8 && y >= 1 && y < 3 && z >= 2 && z < 4 ? false : benchRoomSolid(x, y, z)), [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light');

  /** Refined bricks round the block (level 0, 2 m) and a history marking them as the volume does (`markBoxes`). */
  function volume(): { bricks: readonly { updates: number }[]; stale: Set<unknown>; change: (before: typeof room, after: typeof room) => void } {
    const stale = new Set<unknown>();
    const bricks: { level: number; bx: number; by: number; bz: number; updates: number; samples: number; target: number }[] = [];
    for (let x = -12; x < 20; x++) for (let y = -4; y < 12; y++) for (let z = -12; z < 20; z++) bricks.push({ level: 0, bx: x, by: y, bz: z, updates: HISTORY, samples: HISTORY, target: SETTLE });
    const h = new VolumeHistory<(typeof bricks)[number]>(SETTLE, 30, (b) => void stale.add(b));
    return {
      bricks,
      stale,
      change: (before, after) => {
        const { box } = volumeWalkChange(before, after, [0, 0, 0]);
        if (box === null) return;
        const beside = new Set(volumeBesideKeys(...box));
        for (const b of bricks) if (beside.has(volumeBrickKey(b.bx, b.by, b.bz))) h.restart(b);
        for (const b of volumeMarkBoxes(bricks, [box], [12, 6, 3, 2], SETTLE, HISTORY)) stale.add(b);
      },
    };
  }

  it('a block arriving or leaving (the node split into level-0 chunks and merged) marks nothing round it; an edit does', () => {
    expect(room).not.toBeNull();
    const arrived = volumeWalkChange(null, room, [0, 0, 0]);
    expect(arrived.changed.length).toBeGreaterThan(0);
    expect(arrived.box).toBeNull();
    expect(volumeWalkChange(room, null, [0, 0, 0]).box).toBeNull();
    const edit = volumeWalkChange(room, dug, [0, 0, 0]);
    expect(edit.box).toEqual([[2, 0, 0], [2, 0, 0]]);
    // Flips every ~10 s at 30 frames a second, as the town's orbit made them: the settled bricks round stay settled
    // (each flip made hundreds stale within the rays' reach, drained at ~100–150 a second, so the volume at times never
    // counted as settled); the block's own bricks start from nothing or go with it (the volume looks at them again).
    const v = volume();
    for (let k = 0; k < 6; k++) {
      v.change(null, room);
      v.change(room, null);
    }
    expect(v.stale.size).toBe(0);
    // A hole dug: what lies round it starts again, and what else a ray reaches from it is refined on from what it held.
    v.change(room, dug);
    expect(v.stale.size).toBe(5 * 5 * 5);
    const refined = v.bricks.filter((b) => b.updates > 0 && b.updates < HISTORY);
    expect(refined.length).toBeGreaterThan(1000);
    expect(refined.every((b) => b.updates >= SETTLE)).toBe(true);
  });

  it('numeric blockBits cache invalidates on afterWalk/walkChanged and lookBlock matches volumeBrickKept on all 6 faces', () => {
    const viewSolid = volumePredicateSource(() => true, [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light')!;
    const viewEmpty = volumePredicateSource(() => false, [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light')!;
    const views = new Map<string, ReturnType<typeof volumePredicateSource>['block'] extends (...a: never[]) => infer R ? R : never>();
    views.set('1,0,0', viewSolid);
    views.set('-1,0,0', viewSolid);
    views.set('0,1,0', viewSolid);
    views.set('0,-1,0', viewSolid);
    views.set('0,0,1', viewSolid);
    views.set('0,0,-1', viewSolid);
    views.set('0,0,0', viewEmpty);

    const kept = new Map<number, boolean>();
    const fake = Object.create(VoxelLightVolume.prototype) as {
      blocks: Map<number, ReturnType<typeof volumeBlockBricks> | null>;
      windows: VolumeWindowSets<PlacedBrick>;
      walkChanges: VolumePendingChanges<unknown>;
      deps: { walk: () => { table: { view: (_l: number, x: number, y: number, z: number) => typeof viewSolid | null } } };
      lookBrick: (_l: number, gx: number, gy: number, gz: number, keep: boolean) => void;
      lookBlock: (bx: number, by: number, bz: number) => void;
      afterWalk: (t: unknown, was: Map<string, unknown>) => void;
      blockBits: (bx: number, by: number, bz: number) => ReturnType<typeof volumeBlockBricks> | null;
    };
    fake.blocks = new Map();
    fake.windows = windowsAt([[-8, -8, -8], 32]);
    fake.walkChanges = new VolumePendingChanges();
    fake.deps = { walk: () => ({ table: { view: (_l, x, y, z) => views.get(`${x},${y},${z}`) ?? null } }) };
    fake.lookBrick = (_l, gx, gy, gz, keep) => void kept.set(volumeBrickKey(gx, gy, gz, 0), keep);

    fake.lookBlock(0, 0, 0);
    expect(fake.blocks.has(volumeBrickKey(0, 0, 0, 0))).toBe(true);
    const refLookup = (x: number, y: number, z: number) => {
      const v = views.get(`${x},${y},${z}`) ?? null;
      return v === null ? null : volumeBlockBricks(v);
    };
    for (let x = 0; x < 8; x += 1) {
      for (let y = 0; y < 8; y += 1) {
        for (let z = 0; z < 8; z += 1) {
          expect(kept.get(volumeBrickKey(x, y, z, 0)) ?? false).toBe(volumeBrickKept(refLookup, x, y, z));
        }
      }
    }

    // Invalidating via afterWalk evicts the numeric key so the next read observes the updated table view.
    views.set('0,0,0', viewSolid);
    const was = new Map<string, unknown>([['0,0,0', viewEmpty]]);
    fake.afterWalk(null, was);
    expect(fake.blocks.has(volumeBrickKey(0, 0, 0, 0))).toBe(false);
    expect(fake.blockBits(0, 0, 0)?.all.every((w) => w === 0xffffffff)).toBe(true);
  });

  it('lookBlock skips empty blocks with zero live bricks and honours partial windows and drops', () => {
    const viewSolid = volumePredicateSource(() => true, [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light')!;
    const viewEmpty = volumePredicateSource(() => false, [-2, -2, -2], [2, 2, 2]).block(0, 0, 0, 0, 'light')!;
    let solid = false;
    let calls = 0;
    const bricks = new Map<number, { level: number; bx: number; by: number; bz: number; slot: number }>();
    const fake = Object.create(VoxelLightVolume.prototype) as {
      blocks: Map<number, ReturnType<typeof volumeBlockBricks> | null>;
      windows: VolumeWindowSets<PlacedBrick>;
      deps: { walk: () => { table: { view: (_l: number, x: number, y: number, z: number) => typeof viewSolid | null } } };
      lookBrick: (_l: number, gx: number, gy: number, gz: number, keep: boolean) => void;
      lookBlock: (bx: number, by: number, bz: number) => void;
      blockBits: (bx: number, by: number, bz: number) => ReturnType<typeof volumeBlockBricks> | null;
      drop: (k: number, b: { level: number; bx: number; by: number; bz: number; slot: number }) => void;
    };
    fake.blocks = new Map();
    fake.windows = windowsAt([[0, 0, 0], 4]);
    fake.deps = { walk: () => ({ table: { view: (_l, x, y, z) => (solid && x === 0 && y === 0 && z === 0 ? viewSolid : viewEmpty) } }) };
    fake.lookBrick = (_l, gx, gy, gz, keep) => {
      calls += 1;
      const key = volumeBrickKey(gx, gy, gz, 0);
      if (keep) bricks.set(key, { level: 0, bx: gx, by: gy, bz: gz, slot: 0 });
      else bricks.delete(key);
    };

    // Empty block with no live bricks skips all 512 lookBrick calls.
    fake.lookBlock(0, 0, 0);
    expect(calls).toBe(0);

    // Partial windows (two players', at opposite corners) keep only bricks inside one of them that are next to solid cells.
    solid = true;
    fake.blocks.clear();
    fake.windows = windowsAt([[0, 0, 0], 4], [[4, 4, 4], 4]);
    const keptPartial = new Set<number>();
    const refLookup = (x: number, y: number, z: number) => (x === 0 && y === 0 && z === 0 ? volumeBlockBricks(viewSolid) : volumeBlockBricks(viewEmpty));
    fake.lookBrick = (_l, gx, gy, gz, keep) => {
      if (keep) keptPartial.add(volumeBrickKey(gx, gy, gz, 0));
      else keptPartial.delete(volumeBrickKey(gx, gy, gz, 0));
    };
    fake.lookBlock(0, 0, 0);
    for (let x = 0; x < 8; x += 1) {
      for (let y = 0; y < 8; y += 1) {
        for (let z = 0; z < 8; z += 1) {
          const inWin = (x < 4 && y < 2 && z < 4) || (x >= 4 && y >= 4 && y < 6 && z >= 4);
          expect(keptPartial.has(volumeBrickKey(x, y, z, 0))).toBe(inWin && volumeBrickKept(refLookup, x, y, z));
        }
      }
    }
  });
});
