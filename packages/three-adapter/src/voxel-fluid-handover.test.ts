/**
 * The near water's hand-over to the far water, before each frame: how far from the eye the near water ends (inside the
 * detail ring, short of any edge it is cut at, in at once and out again slowly), which of its vertices give way (those
 * of water the far field holds, looked up again as the far field changes, a few chunks a frame), which meshes rest, and
 * the levels the far water learns. Real liquid parts and far rectangles, no GPU.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { chunkGrid, createNeighbourhood, FAR_LIQUID_DEPTH_STEP_M, FAR_LIQUID_HEIGHT_STEPS, FloatingOrigin, liquidOfNeighbourhood, NEAR_LEVEL_NONE, recordValue, valueDensity, VOXEL_ROLE, VOXEL_SIZE_M, type FarNodeDraw } from '@thirdlight/voxel';
import { FLUID_HELD_ATTRIBUTE, NO_FLUID_BAND_M } from './fluid-band';
import { EVERY_VIEW, seesAsView, viewsLeftOut } from './view-hidden';
import { FarCover } from './voxel-far-common';
import { FarLiquidView } from './voxel-far-liquid';
import { FluidHandover } from './voxel-fluid-handover';
import { LIQUID_TOPS_KEY, VoxelFluidLooks, VoxelLiquidDraws, type LiquidHolder, type LiquidTops } from './voxel-liquid-draw';

const EDGE = 32;
const grid = chunkGrid(EDGE);
const CHUNK_M = EDGE * VOXEL_SIZE_M;
const WATER = 5;
/** The water's surface in every fixture: the top of cell row 5 (metres). */
const LEVEL_M = 6 * VOXEL_SIZE_M;

type Column = (x: number, z: number) => boolean;

/** A chunk's liquid part: stone to row 3, water in rows 4 and 5 where `wet` says (cells of the chunk, its pad's too), stone beside it. */
function part(wet: Column) {
  const P = 3;
  const n = createNeighbourhood(EDGE, P);
  const stone = recordValue(23, VOXEL_ROLE.terrain, 15, 0);
  for (let x = -P; x < EDGE + P; x++) for (let z = -P; z < EDGE + P; z++) for (let y = -P; y < EDGE + P; y++) {
    const v = y < 4 ? stone : y > 5 ? 0 : wet(x, z) ? recordValue(WATER, VOXEL_ROLE.liquid, 15, 0) : stone;
    const i = ((x + P) * n.side + (z + P)) * n.side + (y + P);
    n.values[i] = v;
    n.shapes[i] = valueDensity(v);
  }
  return liquidOfNeighbourhood(n)!;
}

/** A far node (level 2: cells of 2 m) over chunk (0, 0)–(3, 3) with one rectangle of `id`, corners in metres, at `y`. */
function farWater(x0: number, z0: number, x1: number, z1: number, y = LEVEL_M, id = WATER): FarNodeDraw {
  const cell = 4 * VOXEL_SIZE_M;
  const deep = Math.round(1 / FAR_LIQUID_DEPTH_STEP_M) * 0x101;
  return { level: 2, nx: 0, ny: 0, nz: 0, liquid: Uint16Array.of(x0 / cell, z0 / cell, x1 / cell, z1 / cell, (y / cell) * FAR_LIQUID_HEIGHT_STEPS, id, deep, deep) };
}

/** A view's near and far water over the chunks (x, z) that `chunks` names, each with its water. */
function world(chunks: Record<string, Column>, zero: readonly string[] = Object.keys(chunks)) {
  const origin = new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } });
  const looks = new VoxelFluidLooks(null, () => 0x2a5fc0, false);
  const cover = new FarCover(grid, origin);
  /** The near field draws these chunks (x, z) of row 0 at level 0. */
  const coverZero = (at: readonly string[]): void => {
    const levels = new Uint8Array(64).fill(NEAR_LEVEL_NONE);
    for (const k of at) {
      const [x, z] = k.split(',').map(Number) as [number, number];
      levels[x + 8 * z] = 0;
    }
    cover.set({ min: [0, 0, 0], size: [8, 1, 8], cells: new Uint8Array(64), levels });
  };
  const far = new FarLiquidView({ grid, origin, cover, looks, shadows: false });
  const holders = new Map<string, LiquidHolder>();
  /** The pictures there are (bits by their numbers). */
  let pictures = 0b1;
  const near = new VoxelLiquidDraws(looks, false, true, (x, _y, z) => holders.get(`${x},${z}`), undefined, () => EVERY_VIEW & ~pictures);
  const draw = (key: string, wet: Column): THREE.Mesh => {
    const [x, z] = key.split(',').map(Number) as [number, number];
    const group = new THREE.Group();
    group.position.set(x * CHUNK_M, 0, z * CHUNK_M);
    holders.set(key, { group, liquid: null, liquidPart: null, bytes: 0, leftOut: 0 });
    near.set(x, 0, z, part(wet));
    return holders.get(key)!.liquid!;
  };
  const meshes = Object.fromEntries(Object.entries(chunks).map(([k, wet]) => [k, draw(k, wet)]));
  coverZero(zero);
  const handover = new FluidHandover({ grid, origin, cover, far, near: { drawn: near.drawnMeshes, band: near.band, rest: (m, r) => near.rest(m, r) } });
  handover.ringM = 45;
  /** Other pictures show the world from now on, each all of it. */
  const seat = (bits: number): void => {
    pictures = bits;
    for (const m of near.drawnMeshes) near.leave(m, 0);
  };
  return { origin, far, near, handover, meshes, draw, coverZero, cover, seat, dispose: () => { far.dispose(); near.dispose(); looks.dispose(); cover.dispose(); } };
}

/** The share of a mesh's top vertices that give way. */
const held = (m: THREE.Mesh): number => {
  const a = m.geometry.getAttribute(FLUID_HELD_ATTRIBUTE);
  let n = 0;
  let of = 0;
  for (const t of (m.userData[LIQUID_TOPS_KEY] as LiquidTops).tops) for (let i = 0; i < (t.x1 - t.x0 + 1) * (t.z1 - t.z0 + 1); i++, of++) n += a.getX(t.first + i);
  return n / of;
};
/** The one picture's eye. */
const eyeAt = (...at: readonly number[]) => [{ slot: 0, at }];
const everywhere: Column = () => true;
const ALL = Array.from({ length: 64 }, (_, i) => `${i % 8},${i >> 3}`);

describe("the near water's hand-over", () => {
  it('ends the near water a little inside the detail ring, and short of the side it is cut at, whichever is nearer', () => {
    const w = world({ '1,1': everywhere, '2,1': everywhere }, ALL);
    const eye = [24, 3, 24] as const;
    // No far water: the near one is drawn to its chunks' edges.
    expect(w.handover.frame(eyeAt(...eye), 0)).toBe(false);
    expect([w.handover.endIn(0), w.near.band.endM[0]]).toEqual([null, NO_FLUID_BAND_M]);
    w.far.apply([farWater(0, 0, 64, 64)], []);
    expect(w.handover.frame(eyeAt(...eye), 16)).toBe(true);
    expect(w.handover.endIn(0)).toBeCloseTo(45 * 0.96, 6);
    expect(w.near.band.endM[0]).toBe(w.handover.endIn(0));
    expect(w.far.ends.endM[0]).toBe(w.handover.endIn(0));
    expect(w.handover.frame(eyeAt(...eye), 32), 'the same place, the same picture').toBe(false);
    // The chunks beyond are not drawn at level 0 yet: the water ends a metre short of the nearest open side (x 48, 24 m off).
    w.coverZero(['1,1', '2,1', '1,0', '2,0', '1,2', '2,2', '0,1']);
    expect(w.handover.frame(eyeAt(...eye), 48)).toBe(true);
    expect(w.handover.endIn(0)).toBeCloseTo(48 - 24 - 1, 6);
    // They are in: it goes out again, 25 m a second, and no farther than the ring's.
    w.coverZero(ALL);
    w.handover.frame(eyeAt(...eye), 148);
    expect(w.handover.endIn(0)).toBeCloseTo(23 + 2.5, 6);
    // A long frame is no leap (a tenth of a second at most).
    w.handover.frame(eyeAt(...eye), 5148);
    expect(w.handover.endIn(0)).toBeCloseTo(23 + 5, 6);
    for (let t = 1; t <= 20; t++) w.handover.frame(eyeAt(...eye), 5148 + t * 100);
    expect(w.handover.endIn(0)).toBeCloseTo(45 * 0.96, 6);
    // No eye, or no far water left: none of it gives way.
    expect(w.handover.frame([], 9000)).toBe(true);
    expect([w.handover.endIn(0), w.near.band.endM[0], w.far.ends.endM[0]]).toEqual([null, NO_FLUID_BAND_M, NO_FLUID_BAND_M]);
    w.dispose();
  });

  it('leaves out of account a side the water does not reach', () => {
    // A pool in the chunk's middle, no other chunk drawn: nothing cuts it.
    const w = world({ '1,1': (x, z) => x >= 8 && x < 24 && z >= 8 && z < 24 });
    w.far.apply([farWater(16, 16, 32, 32)], []);
    w.handover.ringM = 64;
    w.handover.frame(eyeAt(20, 3, 20), 0);
    expect(w.handover.endIn(0)).toBeCloseTo(64 * 0.96, 6);
    w.dispose();
  });

  it('gives way with the vertices of water the far field holds, whole cells of it only, and with no other', () => {
    // A lake over the chunk's west half, a brook two cells wide east of it, dry between them.
    const lake: Column = (x) => x < 16;
    const w = world({ '1,1': (x, z) => lake(x, z) || (x >= 24 && x < 26) });
    const [mesh] = Object.values(w.meshes);
    w.handover.frame(eyeAt(24, 3, 24), 0);
    expect(held(mesh!), 'no far water: all of it stays').toBe(0);
    // Its rectangles run on under a bank, as the near water's top does (half a metre).
    w.far.apply([farWater(16, 16, 26, 32)], []);
    w.handover.frame(eyeAt(24, 3, 24), 16);
    const a = mesh!.geometry.getAttribute(FLUID_HELD_ATTRIBUTE);
    const p = mesh!.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect(a.getX(i), `vertex at ${p.getX(i)}, ${p.getZ(i)}`).toBe(p.getX(i) <= 8.5 ? 1 : 0);
    // Only half the lake held: the cells across its edge stay whole, and the vertices they share.
    w.far.apply([farWater(16, 16, 20, 32)], [{ level: 2, nx: 0, ny: 0, nz: 0 }]);
    w.handover.frame(eyeAt(24, 3, 24), 32);
    for (let i = 0; i < p.count; i++) expect(a.getX(i)).toBe(p.getX(i) < 4 - 1e-6 ? 1 : 0);
    // Another liquid there, or water at another height: not this water.
    for (const other of [farWater(16, 16, 32, 32, LEVEL_M, WATER + 1), farWater(16, 16, 32, 32, LEVEL_M + 2)]) {
      w.far.apply([other], []);
      w.handover.frame(eyeAt(24, 3, 24), 48);
      expect(held(mesh!)).toBe(0);
    }
    w.dispose();
  });

  it('looks four chunks up again in a frame after a far change, and a new one at once', () => {
    const keys = ALL.slice(0, 7);
    const w = world(Object.fromEntries(keys.map((k) => [k, everywhere])), ALL);
    const all = (): number[] => keys.map((k) => held(w.meshes[k]!));
    w.far.apply([farWater(0, 0, 64, 64)], []);
    w.handover.frame(eyeAt(8, 3, 8), 0);
    // The chunks the far node reaches (four a side) give way; those past it stay.
    const whole = keys.map((k) => (Number(k.split(',')[0]) < 4 ? 1 : 0));
    expect(all()).toEqual(whole);
    // The far water goes from under them: four meshes a frame.
    w.far.apply([farWater(0, 0, 64, 64, LEVEL_M, WATER + 1)], []);
    w.handover.frame(eyeAt(8, 3, 8), 16);
    w.handover.frame(eyeAt(8, 3, 8), 32);
    expect(all()).toEqual(keys.map(() => 0));
    const later = w.draw('0,1', everywhere);
    w.far.apply([farWater(0, 0, 64, 64)], []);
    const version = (): number => (later.geometry.getAttribute(FLUID_HELD_ATTRIBUTE) as THREE.BufferAttribute).version;
    const before = version();
    w.handover.frame(eyeAt(8, 3, 8), 48);
    expect(held(later), 'never looked up before').toBe(1);
    expect(keys.filter((k) => held(w.meshes[k]!) === 1).length).toBe(4);
    expect(version(), 'handed to the GPU').toBeGreaterThan(before);
    w.dispose();
  });

  it('leaves out of the frame what lies wholly past its end, unless some of it stays', () => {
    const w = world({ '1,1': everywhere, '3,1': everywhere, '3,2': everywhere }, ALL);
    w.far.apply([farWater(0, 0, 64, 32)], []);
    const seen = (): boolean[] => ['1,1', '3,1', '3,2'].map((k) => w.meshes[k]!.visible);
    const eye = [18, 3, 24] as const;
    w.handover.ringM = 30;
    w.handover.frame(eyeAt(...eye), 0);
    // The end lies 28.8 m off, at x 46.8: short of the second chunk (from x 48), and of the third, whose water the far field does not hold.
    expect(w.handover.endIn(0)).toBeCloseTo(28.8, 6);
    expect(seen()).toEqual([true, false, true]);
    // Hidden for a measurement and shown again: it rests still.
    w.near.setHidden(true);
    expect(seen()).toEqual([false, false, false]);
    w.near.setHidden(false);
    expect(seen()).toEqual([true, false, true]);
    w.handover.frame(eyeAt(20, 3, 24), 100);
    expect(seen(), 'the eye came nearer').toEqual([true, true, true]);
    w.handover.frame(eyeAt(...eye), 200);
    expect(seen()).toEqual([true, false, true]);
    w.handover.frame([], 300);
    expect(seen()).toEqual([true, true, true]);
    w.dispose();
  });

  it('ends the near water of each picture round its own eye, and leaves a chunk out of the pictures it lies past the end of', () => {
    const w = world({ '1,1': everywhere, '3,1': everywhere }, ALL);
    w.far.apply([farWater(0, 0, 64, 64)], []);
    w.handover.ringM = 30;
    const here = { slot: 0, at: [18, 3, 24] };
    const there = { slot: 2, at: [56, 3, 24] };
    const out = (): number[] => ['1,1', '3,1'].map((k) => (w.meshes[k]!.visible ? viewsLeftOut(w.meshes[k]!) : -1));
    w.seat(0b101);
    w.handover.frame([here, there], 0);
    // The first's end lies 28.8 m off, at x 46.8, short of the second chunk (from x 48); the other's at x 27.2, inside the first chunk (16 to 32 m).
    expect([w.handover.endIn(0), w.handover.endIn(2), w.handover.endIn(1)]).toEqual([expect.closeTo(28.8, 6), expect.closeTo(28.8, 6), null]);
    expect(out()).toEqual([0, 0b001]);
    // Each program reads its own picture's (a camera is told by its number).
    const seen = (slot: number): number => {
      const camera = new THREE.PerspectiveCamera();
      seesAsView(camera, slot);
      return w.near.band.of(camera);
    };
    expect([seen(0), seen(2), seen(1)]).toEqual([w.handover.endIn(0), w.handover.endIn(2), NO_FLUID_BAND_M]);
    // It walks away: past the first chunk's far side too.
    w.handover.frame([here, { slot: 2, at: [64, 3, 24] }], 16);
    expect(out()).toEqual([0b100, 0b001]);
    // Only the first is left: what it does not show is drawn for nobody.
    w.seat(0b001);
    w.handover.frame([here], 32);
    expect([out(), w.handover.endIn(2), w.near.band.endM[2]]).toEqual([[0, -1], null, NO_FLUID_BAND_M]);
    w.dispose();
  });

  it('teaches the far water the level a chunk of water lies at, and follows a re-based origin', () => {
    const w = world({ '1,1': everywhere }, ALL);
    // Stored a sixteenth of a cell under it (the channel keeps an eighth).
    w.far.apply([farWater(0, 0, 64, 64, LEVEL_M - 0.25)], []);
    const lie = (): Float32Array => (w.far.root.children[0] as THREE.Mesh).geometry.getAttribute('farLiquidLie').array as Float32Array;
    expect(lie()[0]).toBeCloseTo(LEVEL_M - 0.25, 6);
    w.handover.frame(eyeAt(24, 3, 24), 0);
    w.handover.frame(eyeAt(24, 3, 24), 16);
    expect(lie()[0]).toBeCloseTo(LEVEL_M, 6);
    expect(held(w.meshes['1,1']!)).toBe(1);
    // The page's frame moves with the eye: the same place in the world, the same end.
    w.coverZero(['1,1', '0,1', '1,0', '1,2']);
    w.handover.frame(eyeAt(24, 3, 24), 32);
    const end = w.handover.endIn(0);
    expect(end).toBeCloseTo(32 - 24 - 1, 6);
    const { shiftM } = w.origin.update(600, 0, 0)!;
    expect(shiftM.x).toBeGreaterThan(500);
    w.meshes['1,1']!.parent!.position.x -= shiftM.x;
    w.cover.place();
    w.handover.frame(eyeAt(24 - shiftM.x, 3, 24), 48);
    expect(w.handover.endIn(0)).toBe(end);
    w.dispose();
  });
});
