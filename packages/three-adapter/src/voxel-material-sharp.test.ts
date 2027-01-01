/**
 * How sharp the material pool keeps its slots: as far as the quarter one each stands for while what it covers is far
 * from the eye, and finer as the eye comes near enough for the pictures to show it. What is read of the files is
 * counted by their parts; the clock is the test's.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { VoxelMaterialFaces } from '@thirdlight/project-model';
import { frameArbiter } from '@thirdlight/shared';

import * as THREE from 'three';
import { VoxelMaterialMeans } from './voxel-material-means';
import { VoxelMaterialPool } from './voxel-material-pool';
import type { ResidencyUse } from './voxel-material-residency';
import { pictureSight, sightView } from './voxel-material-sight';
import { countingRenderer, rgba, testDecode, testSource } from './voxel-pool-fixture';
import { MAP_FILE_UNLISTED } from './voxel-slot-files';
import { VOXEL_SLOT_STRIDE } from './voxel-surface-sets';
import type { StreamSource } from './texture-streaming';

const EDGE = 2048;
const MIB = 1024 * 1024;
/** 1,024 texels a metre: at first the finest level within 4 m of the eye and the next within 8, in the end twice as far. */
const TILE = 2;
const SIGHT = { first: 2048, whole: 4096 };

interface Files {
  /** Whether reading a part of a texture's file fails. */
  readonly fails?: (texture: string, part: number) => boolean;
  /** A texture whose file does not come. */
  readonly missing?: string;
  /** Whether each material has a normal and an ORM map as well as its albedo. */
  readonly whole?: boolean;
}

/** Materials 1, 2 … on chunks of their own, each a block 8 m wide, `at` metres before the eye's zero along x (null: one that is nowhere). */
function stage(at: readonly (number | null)[], { fails = () => false, missing, whole = false }: Files = {}) {
  /** Every part read, in turn: `texture:part`. */
  const read: string[] = [];
  const pool = new VoxelMaterialPool(
    {
      file: (map, texture) => {
        if (texture === missing) return Promise.resolve(null);
        const file = testSource(EDGE) as StreamSource;
        return Promise.resolve({
          parts: file.parts,
          read: (part: number) => {
            read.push(`${map === 'albedo' ? '' : `${map} `}${texture}:${part}`);
            return fails(texture, part) ? Promise.reject(new Error('gone')) : file.read(part);
          },
        });
      },
      decode: testDecode,
      decodeRgba: rgba,
    },
    { slotEdge: EDGE, slotsAt: () => 128, nearMetres: 64, edgeOf: () => EDGE, remakeAfterWrite: false },
    new VoxelMaterialMeans({ file: () => Promise.resolve(MAP_FILE_UNLISTED), decodeRgba: rgba }),
  );
  pool.setFaces(new Map(at.map((_, i) => [i + 1, [{ albedo: `t${i + 1}`, ...(whole ? { normal: `t${i + 1}`, orm: `t${i + 1}` } : {}) }, null, null] as VoxelMaterialFaces])), () => TILE);
  // The eye looks along x at the lower face of each block.
  const uses: ResidencyUse[] = at.flatMap((d, i) => (d === null ? [] : [{ x: d + 8, y: 4, z: 4, radius: 8 * Math.sqrt(3), materials: [i + 1], boxes: Uint8Array.of(0, 0, 0, 0, 0, 16, 16, 16) }]));
  const { renderer, writes, gpu } = countingRenderer();
  let now = 0;
  const frame = async (x: number, speed = 0, sight: typeof SIGHT | null = SIGHT): Promise<void> => {
    now += 10;
    pool.frame(renderer, [x, 0, 0], [speed, 0, 0], uses, now, 64 * MIB, sight);
    await new Promise((r) => setTimeout(r, 0));
  };
  return {
    pool,
    read,
    /** The levels written into the full albedo slots, the finest first. */
    levels: () => writes.filter((w) => w.texture === gpu(pool.textures.albedo!)).map((w) => w.level).sort((a, b) => a - b),
    frame,
    async frames(n: number, x: number, speed = 0): Promise<void> {
      for (let i = 0; i < n; i += 1) await frame(x, speed);
    },
    /** The clock goes on by so much. */
    wait: (ms: number) => void (now += ms),
    /** What was read since the last ask. */
    took: () => read.splice(0),
    /** The finest level the table gives of a material's full albedo slot (null: it gives none). */
    limit(material: number): number | null {
      const v = pool.values(material)!.layers.albedo[0];
      return v < 0 ? null : Math.floor(v / VOXEL_SLOT_STRIDE);
    },
  };
}

describe('the material pool\'s slots by how near they are seen', () => {
  afterEach(() => frameArbiter.cover(false));

  it('are filled as far as the quarter one while nothing of theirs is near, and the start waits for no more', async () => {
    const s = stage([30]);
    await s.frames(12, 0);
    expect(s.pool.ready()).toBe(true);
    // The file's head with its tail and two parts more, for the quarter slot and for the full one: neither of its two finest.
    expect(s.took().sort()).toEqual(['t1:0', 't1:0', 't1:1', 't1:1', 't1:2', 't1:2']);
    expect(s.limit(1)).toBe(2);
    expect(s.pool.stats.levels).toEqual([0, 0, 1]);
    await s.frames(50, 0);
    expect(s.took()).toEqual([]);
  });

  it('get their finer levels as the eye comes near, each read once, and keep them', async () => {
    const s = stage([30]);
    await s.frames(12, 0);
    s.took();
    // 7 m: the next finer one at first; and once that is in, with nothing else on its way, what the pictures' corners show.
    const seen: string[] = [];
    for (let i = 0; i < 9; i += 1) {
      await s.frame(23);
      seen.push(`${s.limit(1)}${s.pool.ready() ? ' ready' : ''}`);
    }
    expect([...new Set(seen)]).toEqual(['2', '1 ready', '0 ready']);
    // (A file's head is read each time it is opened.)
    expect(s.took()).toEqual(['t1:0', 't1:3', 't1:0', 't1:4']);
    expect(s.pool.stats.sharpened).toBe(2);
    await s.frames(20, 0);
    expect(s.limit(1)).toBe(0);
    expect(s.took()).toEqual([]);
    // Every level of the slot was written once.
    expect(s.levels()).toEqual(Array.from({ length: Math.log2(EDGE) + 1 }, (_, i) => i));
  });

  it('get them the nearest first, one at a time where someone looks on, all at once where nobody does', async () => {
    const s = stage([33, 31, 32]);
    await s.frames(20, 0);
    s.took();
    await s.frames(30, 30);
    const order = s.took().filter((r) => !r.endsWith(':0'));
    expect(order).toEqual(['t2:3', 't2:4', 't3:3', 't3:4', 't1:3', 't1:4']);
    const hidden = stage([33, 31, 32]);
    await hidden.frames(20, 0);
    hidden.took();
    frameArbiter.cover(true);
    await hidden.frame(30);
    expect(hidden.took().sort()).toEqual([1, 2, 3].flatMap((t) => [0, 3, 4].map((part) => `t${t}:${part}`)));
  });

  it('get what only the corners show after all else, the maps of the nearest before those of the next', async () => {
    const s = stage([7, 5], { whole: true });
    await s.frames(80, 0);
    const finest = s.took().filter((r) => r.endsWith(':4'));
    expect(finest).toEqual(['t2:4', 'normal t2:4', 'orm t2:4', 't1:4', 'normal t1:4', 'orm t1:4']);
  });

  it('come in as sharp as they are seen while nobody looks on, in one piece', async () => {
    const s = stage([30, 5]);
    frameArbiter.cover(true);
    await s.frame(0);
    // The full slots' own reads: the far one's to its quarter's level, the near one's a level further.
    const parts = (t: string): number[] => s.read.filter((r) => r.startsWith(`${t}:`)).map((r) => Number(r.split(':')[1])).sort();
    expect(parts('t1')).toEqual([0, 0, 1, 1, 2, 2]);
    expect(parts('t2')).toEqual([0, 0, 1, 1, 2, 2, 3]);
    await s.frame(0);
    expect([s.pool.ready(), s.limit(1), s.limit(2)]).toEqual([true, 2, 1]);
  });

  it('come in behind a loading screen for what is not drawn yet too, once what is drawn is there, and stay', async () => {
    const s = stage([30, null]);
    frameArbiter.cover(true);
    await s.frame(0);
    expect(s.took().some((r) => r.startsWith('t2'))).toBe(false);
    await s.frames(4, 0);
    // As far as every slot is filled: not its two finest levels.
    expect(s.took().sort()).toEqual(['t2:0', 't2:0', 't2:1', 't2:1', 't2:2', 't2:2']);
    frameArbiter.cover(false);
    await s.frames(12, 0);
    expect([s.limit(1), s.limit(2), s.took()]).toEqual([2, 2, []]);
    // Without a loading screen nothing asks for it.
    const seen = stage([30, null]);
    await seen.frames(20, 0);
    expect(seen.limit(2)).toBeNull();
  });

  it('get them ahead of an eye on its way there, and not for one that was put somewhere else', async () => {
    const s = stage([60]);
    await s.frames(12, 0);
    s.took();
    // Three seconds on it is ten metres from them, as far as the corners show the next finer level.
    await s.frames(12, 0, 17);
    expect(s.limit(1)).toBe(1);
    await s.frames(12, 0, 19);
    expect(s.limit(1)).toBe(0);
    const put = stage([60]);
    await put.frames(12, 0);
    await put.frames(12, 0, 6000);
    expect(put.limit(1)).toBe(2);
  });

  it('stay as they are drawn when a finer level does not come, and ask for it again much later', async () => {
    let gone = true;
    const s = stage([30], { fails: (_t, part) => gone && part === 3 });
    await s.frames(12, 0);
    s.took();
    await s.frames(40, 25);
    expect(s.took()).toEqual(['t1:0', 't1:3']);
    // Nothing waits for it, and what is drawn is drawn from the slot as before.
    expect([s.pool.ready(), s.limit(1), s.pool.stats.maps.albedo.resident, s.pool.refused()]).toEqual([true, 2, 1, []]);
    gone = false;
    s.wait(31_000);
    await s.frames(12, 25);
    expect(s.limit(1)).toBe(0);
  });

  it('get all that the corners show beside one whose file does not come', async () => {
    const s = stage([30, 5], { missing: 't2' });
    await s.frames(12, 0);
    await s.frames(12, 23);
    expect([s.limit(1), s.limit(2)]).toEqual([0, null]);
  });

  it('hold no finer level than the quality level drawn shows, and get it when that changes', async () => {
    const s = stage([3]);
    s.pool.capTo(EDGE / 2);
    await s.frames(12, 0);
    expect([s.pool.ready(), s.limit(1)]).toEqual([true, 1]);
    expect(s.took().some((r) => r.endsWith(':4'))).toBe(false);
    s.pool.capTo(null);
    await s.frames(12, 0);
    expect(s.limit(1)).toBe(0);
  });

  it('are filled whole where nothing says how sharp they are seen, one that was not too', async () => {
    const s = stage([30]);
    await s.frames(12, 0);
    expect(s.limit(1)).toBe(2);
    for (let i = 0; i < 12; i += 1) await s.frame(0, 0, null);
    expect(s.limit(1)).toBe(0);
  });

  it('uses per-box frustum sight to skip sharpening far behind or center-screen ultrawide boxes', async () => {
    const camera = new THREE.PerspectiveCamera(60, 32 / 9, 0.1, 200);
    camera.position.set(0, 0, 0);
    camera.lookAt(10, 0, 0);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const lines = 1440;
    const sight = pictureSight(camera.projectionMatrix.elements, lines)!;
    const view = sightView(camera.projectionMatrix.elements, camera.matrixWorld.elements, lines, [0, 0, 0])!;
    // 4K tile over 4 m => 1024 texels/m at level 0.
    const tile = 4;
    const edge = 4096;
    const pool = new VoxelMaterialPool(
      {
        file: () => {
          const file = testSource(edge) as StreamSource;
          return Promise.resolve({ parts: file.parts, read: (part: number) => file.read(part) });
        },
        decode: testDecode,
        decodeRgba: rgba,
      },
      { slotEdge: edge, slotsAt: () => 128, nearMetres: 64, edgeOf: () => edge, remakeAfterWrite: false },
      new VoxelMaterialMeans({ file: () => Promise.resolve(MAP_FILE_UNLISTED), decodeRgba: rgba }),
    );
    pool.setFaces(new Map([1, 2, 3, 4].map((id) => [id, [{ albedo: `m${id}` }, null, null] as VoxelMaterialFaces])), () => tile);
    // Use 1: 10 m straight ahead (center-screen, stays mip 2)
    // Use 2: 10 m behind camera (outside frustum & > 4 m, stays mip 2)
    // Use 3: 2 m straight ahead (close, sharpens to mip 0)
    // Use 4: 10 m at extreme ultrawide corner (stretched, sharpens to mip 0)
    const box = Uint8Array.of(0, 0, 0, 0, 0, 2, 2, 2);
    const r = Math.sqrt(3);
    const cornerLen = Math.hypot(1, view.ty * 0.95, view.tx * 0.95);
    const uses: ResidencyUse[] = [
      { x: 10, y: 0, z: 0, radius: r, materials: [1], boxes: box },
      { x: -10, y: 0, z: 0, radius: r, materials: [2], boxes: box },
      { x: 2, y: 0, z: 0, radius: r, materials: [3], boxes: box },
      { x: 10 / cornerLen, y: (view.ty * 0.95 * 10) / cornerLen, z: (view.tx * 0.95 * 10) / cornerLen, radius: r, materials: [4], boxes: box },
    ];
    const { renderer } = countingRenderer();
    let now = 0;
    for (let i = 0; i < 40; i += 1) {
      now += 10;
      pool.frame(renderer, [0, 0, 0], [0, 0, 0], uses, now, 64 * MIB, sight, [view]);
      await new Promise((res) => setTimeout(res, 0));
    }
    const lim = (m: number): number | null => {
      const v = pool.values(m)!.layers.albedo[0];
      return v < 0 ? null : Math.floor(v / VOXEL_SLOT_STRIDE);
    };
    expect([lim(1), lim(2), lim(3), lim(4)]).toEqual([2, 2, 0, 0]);
    pool.dispose();
  });
});
