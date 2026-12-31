/**
 * How the material pool reads a slot's file: a part at a time, each decoded as it comes, where someone sees the slot
 * sharpen; in one piece and many slots' at once while a scene comes in that nobody sees (`FrameArbiter.unseen`). And
 * which loads count as stuck when many wait their turn behind one another. What is asked for before anything of it is
 * answered is counted, and the decodes; the clock is the test's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { VoxelMaterialFaces } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';

import { VoxelMaterialMeans } from './voxel-material-means';
import { UNSEEN_LOADS, VOXEL_LOAD_STALL_MS, VoxelMaterialPool } from './voxel-material-pool';
import { countingRenderer, rgba, testDecode, testSource } from './voxel-pool-fixture';
import { MAP_FILE_UNLISTED } from './voxel-slot-files';
import type { StreamSource } from './texture-streaming';

const EDGE = 2048;
/** The parts of a test file of {@link EDGE}: its tail (128 texels and less), then a level each. A full slot takes them all, a quarter one those of 512 texels and less. */
const FULL_PARTS = 5;
const QUARTER_PARTS = 3;
const MIB = 1024 * 1024;

interface Asked {
  readonly texture: string;
  readonly part: number;
  give(): void;
}

/** A pool of `count` near textures whose files' parts come when they are told to, its means known without a read. */
function heldPool(count: number, tile?: (material: number) => number): { pool: VoxelMaterialPool; asked: Asked[]; decodes: () => number; frame(now: number, renderer?: Parameters<VoxelMaterialPool['frame']>[0]): Promise<void>; give(which?: (a: Asked) => boolean): Promise<number> } {
  const asked: Asked[] = [];
  let decodes = 0;
  const pool = new VoxelMaterialPool(
    {
      file: (_map, texture) => {
        const whole = testSource(EDGE) as StreamSource;
        return Promise.resolve({ parts: whole.parts, read: (part: number) => new Promise<Uint8Array>((ok, no) => asked.push({ texture, part, give: () => void whole.read(part).then(ok, no) })) });
      },
      decode: (b) => ((decodes += 1), testDecode(b)),
      decodeRgba: rgba,
    },
    { slotEdge: EDGE, slotsAt: () => 128, nearMetres: 64, edgeOf: () => EDGE, remakeAfterWrite: false },
    new VoxelMaterialMeans({ file: () => Promise.resolve(MAP_FILE_UNLISTED), decodeRgba: rgba }),
  );
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  pool.setFaces(new Map(ids.map((m) => [m, [{ albedo: `t${m}` }, null, null] as VoxelMaterialFaces])), tile);
  const uses = ids.map((m) => ({ x: m, y: 0, z: 0, radius: 0.1, materials: [m] }));
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
  return {
    pool,
    asked,
    decodes: () => decodes,
    async frame(now, renderer = null) {
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 64 * MIB);
      await settle();
    },
    async give(which = () => true) {
      const now = asked.filter(which);
      for (const a of now) asked.splice(asked.indexOf(a), 1);
      for (const a of now) a.give();
      await settle();
      return now.length;
    },
  };
}

describe('the material pool reads its files', () => {
  afterEach(() => frameArbiter.cover(false));

  it('a few slots at a time and a part after the other where they are seen to sharpen', async () => {
    const p = heldPool(40);
    await p.frame(0);
    // Four slots of each class, each file's head alone.
    expect(p.asked.map((a) => a.part)).toEqual(Array(8).fill(0));
    await p.give();
    expect(p.asked).toHaveLength(8);
    expect(p.asked.every((a) => a.part > 0)).toBe(true);
    expect(p.decodes()).toBe(8);
    let turns = 1;
    while ((await p.give()) > 0) turns += 1;
    // A turn a part, a decode a part.
    expect(turns).toBe(FULL_PARTS);
    expect(p.decodes()).toBe(4 * FULL_PARTS + 4 * QUARTER_PARTS);
  });

  it('whole and many at once while nobody sees the scene they are for, a file never past what its slot takes', async () => {
    frameArbiter.cover(true);
    const p = heldPool(40);
    await p.frame(0);
    expect(p.asked).toHaveLength(UNSEEN_LOADS * (FULL_PARTS + QUARTER_PARTS));
    // The nearest slots' first.
    expect(new Set(p.asked.map((a) => Number(a.texture.slice(1))))).toEqual(new Set(Array.from({ length: UNSEEN_LOADS }, (_, i) => i + 1)));
    // Everything in one turn, a decode a file; the levels are written in the frame after it.
    await p.give();
    expect(p.asked).toHaveLength(0);
    expect(p.decodes()).toBe(2 * UNSEEN_LOADS);
    const { renderer } = countingRenderer();
    let frames = 0;
    for (; !p.pool.ready() && frames < 20; frames++) {
      await p.frame(33 * (frames + 1), renderer);
      await p.give();
    }
    expect(p.pool.ready()).toBe(true);
    expect(p.pool.stats.maps.albedo.resident).toBe(40);
    expect(p.pool.stats.quarter.resident).toBe(40);
    expect(p.decodes()).toBe(80);
    // Written, taken note of, and once more for the slots that had to wait for the first ones.
    expect(frames).toBeLessThanOrEqual(6);
  });

  it('goes back to a few at a time once it is seen; what is on its way comes in as it was asked for', async () => {
    frameArbiter.cover(true);
    const p = heldPool(60);
    await p.frame(0);
    const first = p.asked.length;
    frameArbiter.cover(false);
    await p.frame(33);
    expect(p.asked).toHaveLength(first);
    await p.give();
    expect(p.decodes()).toBe(2 * UNSEEN_LOADS);
    const { renderer } = countingRenderer();
    let most = 0;
    for (let i = 2; i < 6; i++) {
      await p.frame(33 * i, renderer);
      most = Math.max(most, p.asked.length);
    }
    expect(most).toBe(8);
    expect(p.asked.every((a) => a.part === 0)).toBe(true);
  });

  it('lets a load go that is stuck, not one that waits its turn behind those before it', async () => {
    frameArbiter.cover(true);
    const p = heldPool(3);
    const at = (s: number): Promise<void> => p.frame(1000 * s);
    await at(0);
    const stall = VOXEL_LOAD_STALL_MS / 1000;
    // The first file comes just in time: the others are behind it.
    await at(stall - 5);
    expect(await p.give((a) => a.texture === 't1')).toBe(FULL_PARTS + QUARTER_PARTS);
    await at(stall + 5);
    expect(p.pool.stats.stalls).toBe(0);
    // None comes any more: they are let go a while after the last one that did.
    await at(2 * stall - 6);
    expect(p.pool.stats.stalls).toBe(0);
    await at(2 * stall);
    expect(p.pool.stats.stalls).toBe(4);
  });

  it('lets a load go that never answers while those asked after it come in', async () => {
    frameArbiter.cover(true);
    const p = heldPool(3);
    await p.frame(0);
    const later = VOXEL_LOAD_STALL_MS - 5000;
    await p.frame(later);
    await p.give((a) => a.texture !== 't1');
    // Its full slot's was asked first of all; its quarter's stands behind the full slots' that came.
    await p.frame(VOXEL_LOAD_STALL_MS + 1);
    expect(p.pool.stats.stalls).toBe(1);
    await p.frame(later + VOXEL_LOAD_STALL_MS + 1);
    expect(p.pool.stats.stalls).toBe(2);
  });

  it('behind a loading screen sharpens every remaining slot four at a time once near and quarter levels are in, and reports aheadIn only at the end', async () => {
    frameArbiter.cover(true);
    const p = heldPool(10, () => 2);
    const { renderer } = countingRenderer();
    const sight = { first: 2048, whole: 4096 };
    const uses = Array.from({ length: 10 }, (_, i) => ({ x: 30 + i, y: 0, z: 0, radius: 0.1, materials: [i + 1], boxes: Uint8Array.of(0, 0, 0, 0, 0, 16, 16, 16) }));
    const step = async (now: number): Promise<void> => {
      p.pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 64 * MIB, sight);
      await new Promise((r) => setTimeout(r, 0));
    };
    let t = 0;
    for (let i = 0; i < 8 && !p.pool.ready(); i++) {
      await step((t += 33));
      await p.give();
    }
    expect(p.pool.ready()).toBe(true);
    expect(p.pool.aheadIn()).toBe(false);
    // Once near + quarter levels are in, one frame asks for the remaining finest parts of at most 4 slots at once.
    let peakSlots = 0;
    for (let i = 0; i < 20 && !p.pool.aheadIn(); i++) {
      await step((t += 33));
      const slots = new Set(p.asked.filter((a) => a.part >= QUARTER_PARTS).map((a) => a.texture));
      peakSlots = Math.max(peakSlots, slots.size);
      expect(slots.size).toBeLessThanOrEqual(4);
      await p.give();
    }
    expect(p.pool.aheadIn()).toBe(true);
    expect(peakSlots).toBe(4);
  });
});
