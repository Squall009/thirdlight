/**
 * The material pool's residency over the chunks' material lists: a world of
 * 512 materials crossed by a moving eye keeps the wanted sets resident within
 * the slots, evicts the least recently wanted, fetches ahead of the travel,
 * retries a missing file after a back-off and counts a full near field.
 * Counts only: the clock is the test's.
 */
import { describe, expect, it } from 'vitest';

import { VOXEL_MATERIAL_POOL_BYTES_BY_TIER, VOXEL_TEXEL_DENSITY_BY_TIER, voxelPoolSlotEdge, voxelPoolSlots } from '@thirdlight/project-model';


import { DRAWN_NO_MORE_METRES, materialDistances, MaterialResidency, MaterialsDrawn, RESIDENCY_DEFAULTS, type ResidencyUse } from './voxel-material-residency';

const CHUNK_M = 16;
const MATERIALS = 512;

/**
 * A strip of chunks 16 m wide along x, 4 chunks across z: chunk column i holds materials 4i … 4i + 3 (one a chunk
 * across), wrapping through the 512, so a walk along x crosses every material and the near rings hold many at once.
 */
function stripUses(eyeX: number, ringM: number): ResidencyUse[] {
  const out: ResidencyUse[] = [];
  const first = Math.floor((eyeX - ringM) / CHUNK_M);
  const last = Math.floor((eyeX + ringM) / CHUNK_M);
  for (let i = first; i <= last; i++) {
    for (let k = 0; k < 4; k++) {
      const m = 1 + ((((i * 4 + k) % MATERIALS) + MATERIALS) % MATERIALS);
      out.push({ x: (i + 0.5) * CHUNK_M, y: 0, z: (k - 1.5) * CHUNK_M, radius: CHUNK_M * 0.87, materials: [m] });
    }
  }
  return out;
}

/** Material m's one set (id m − 1); every eighth material also names a floor and a ceiling set of its own. */
const setsOf = (m: number): readonly number[] => (m % 8 === 0 ? [m - 1, 1000 + m, 2000 + m] : [m - 1]);

function pool(slots: number, more: Partial<typeof RESIDENCY_DEFAULTS> = {}): MaterialResidency {
  return new MaterialResidency({ ...RESIDENCY_DEFAULTS, ...more, slots, nearMetres: 48 });
}

/** Every load of a plan finished at once. */
function finish(r: MaterialResidency, plan: ReturnType<MaterialResidency['update']>): void {
  for (const l of plan.load) expect(r.loaded(l.set, l.slot)).toBe(true);
}

describe('voxel material residency', () => {
  it('a moving eye over 512 materials keeps the wanted sets resident within the pool', () => {
    const slots = 64;
    const r = pool(slots, { inFlight: 1000 });
    const seen = new Set<number>();
    let loads = 0;
    let evictions = 0;
    // 150 m/s at 30 updates a second, across the whole strip and back to where it started.
    const step = 150 / 30;
    const span = (MATERIALS / 4) * CHUNK_M;
    for (let x = 0, n = 0; x <= span; x += step, n++) {
      const uses = stripUses(x, 96);
      const plan = r.update([x, 0, 0], [150, 0, 0], uses, setsOf, n * 33);
      loads += plan.load.length;
      evictions += plan.evicted.length;
      finish(r, plan);
      // Settled (every load finished): the wanted sets are all resident, and never more than the slots.
      r.update([x, 0, 0], [150, 0, 0], uses, setsOf, n * 33);
      const s = r.stats;
      expect(s.wanted).toBe(Math.min(slots, s.used));
      expect(s.misses).toBe(0);
      expect(s.resident).toBeLessThanOrEqual(slots);
      for (const [set] of r.resident()) seen.add(set);
    }
    // Every material's wall set was resident at some point of the crossing.
    for (let m = 1; m <= MATERIALS; m++) expect(seen.has(m - 1)).toBe(true);
    expect(loads).toBe(r.stats.loads);
    expect(evictions).toBe(r.stats.evictions);
    // Each set is loaded about once on a one-way crossing: what leaves behind is not asked again.
    expect(loads).toBeLessThan(MATERIALS * 1.25 + slots);
  });

  it('evicts the set least recently wanted, never one wanted now', () => {
    const r = pool(3, { inFlight: 10 });
    const at = (x: number, m: number): ResidencyUse => ({ x, y: 0, z: 0, radius: 1, materials: [m] });
    const one = (m: number) => [m];
    // Sets 1, 2, 3 wanted in that order of last want: 1 alone first, then 2 and 3 together, then 3 alone.
    finish(r, r.update([0, 0, 0], [0, 0, 0], [at(0, 1)], one, 0));
    finish(r, r.update([0, 0, 0], [0, 0, 0], [at(0, 2), at(0, 3)], one, 0));
    finish(r, r.update([0, 0, 0], [0, 0, 0], [at(0, 3)], one, 0));
    expect([...r.resident().keys()].sort()).toEqual([1, 2, 3]);
    // Set 4 and 3 wanted: 1 (last wanted first) goes, 2 stays.
    const p = r.update([0, 0, 0], [0, 0, 0], [at(0, 4), at(0, 3)], one, 0);
    expect(p.evicted.map((e) => e.set)).toEqual([1]);
    expect(p.load.map((l) => l.set)).toEqual([4]);
    finish(r, p);
    // Sets 3 to 6 at rising distances: the nearest three are wanted (6 does not fit), 2 alone may go, for 5.
    const q = r.update([0, 0, 0], [0, 0, 0], [at(0, 3), at(1, 4), at(2, 5), at(3, 6)], one, 0);
    expect(q.evicted.map((e) => e.set)).toEqual([2]);
    expect(q.load.map((l) => l.set)).toEqual([5]);
    expect(r.stats.wanted).toBe(3);
  });

  it('fetches what lies ahead of the travel first', () => {
    // Two sets at the same distance, one ahead and one behind: the lower id is behind, so only the look-ahead picks.
    const uses: ResidencyUse[] = [
      { x: -60, y: 0, z: 0, radius: 8, materials: [1] },
      { x: 60, y: 0, z: 0, radius: 8, materials: [2] },
    ];
    const one = (m: number) => [m];
    const still = pool(1).update([0, 0, 0], [0, 0, 0], uses, one, 0);
    expect(still.load.map((l) => l.set)).toEqual([1]);
    const moving = pool(1).update([0, 0, 0], [150, 0, 0], uses, one, 0);
    expect(moving.load.map((l) => l.set)).toEqual([2]);
    // A set used only 150 m ahead (past the near distance) is loaded before one 40 m behind.
    const far = pool(1).update([0, 0, 0], [150, 0, 0], [{ x: -40, y: 0, z: 0, radius: 0, materials: [1] }, { x: 150, y: 0, z: 0, radius: 0, materials: [2] }], one, 0);
    expect(far.load.map((l) => l.set)).toEqual([2]);
  });

  it('asks a missing file again after a back-off that doubles, through the same requests', () => {
    const r = pool(4, { retryMs: 1000, retryMaxMs: 4000 });
    const uses: ResidencyUse[] = [{ x: 0, y: 0, z: 0, radius: 8, materials: [7] }];
    const one = (m: number) => [m];
    const asked: number[] = [];
    for (let now = 0; now <= 12_000; now += 250) {
      const p = r.update([0, 0, 0], [0, 0, 0], uses, one, now);
      for (const l of p.load) {
        asked.push(now);
        // Missing until 9 s: then the file is there.
        if (now < 9000) r.failed(l.set, l.slot, now);
        else r.loaded(l.set, l.slot);
      }
    }
    expect(asked).toEqual([0, 1000, 3000, 7000, 11_000]);
    expect(r.residentSlot(7)).not.toBeNull();
    expect(r.stats.failures).toBe(4);
    expect(r.stats.misses).toBe(0);
  });

  it('a near field holding more sets than slots is counted full, the nearest kept', () => {
    const r = pool(8, { inFlight: 100 });
    const uses = stripUses(0, 64);
    const p = r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0);
    finish(r, p);
    r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0);
    const s = r.stats;
    expect(s.resident).toBe(8);
    expect(s.misses).toBe(0);
    expect(s.overflow).toBeGreaterThan(0);
    // The kept ones are the nearest: every resident set's use is no farther than any set left out.
    const d = new Map<number, number>();
    for (const u of uses) for (const m of Array.from(u.materials)) for (const set of setsOf(m)) d.set(set, Math.min(d.get(set) ?? Infinity, Math.max(0, Math.hypot(u.x, u.z) - u.radius)));
    const kept = [...r.resident().keys()].map((set) => d.get(set)!);
    const left = [...d].filter(([set]) => r.residentSlot(set) === null).map(([, v]) => v);
    expect(Math.max(...kept)).toBeLessThanOrEqual(Math.min(...left));
  });

  it('keeps to its pace of loads in flight', () => {
    const r = pool(64, { inFlight: 4 });
    const uses = stripUses(0, 96);
    const p = r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0);
    expect(p.load.length).toBe(4);
    expect(r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0).load.length).toBe(0);
    finish(r, p);
    expect(r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0).load.length).toBe(4);
    // An update may say another pace: up to it with those on their way, and from the next one on its own again.
    expect(r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0, Infinity, false, 20).load.length).toBe(16);
    expect(r.update([0, 0, 0], [0, 0, 0], uses, setsOf, 0).load.length).toBe(0);
  });

  it("sizes the pool from the tier's budget and slot edge, at most the device's layers, never from a material count", () => {
    const slots = (t: 'low' | 'medium' | 'high', bytesPerTexel = 1, layers = 256) => voxelPoolSlots(VOXEL_MATERIAL_POOL_BYTES_BY_TIER[t], voxelPoolSlotEdge(VOXEL_TEXEL_DENSITY_BY_TIER[t]), bytesPerTexel, layers);
    // BC7 / ASTC 4×4: a byte a texel.
    expect([slots('low'), slots('medium'), slots('high')]).toEqual([64, 64, 32]);
    expect([voxelPoolSlotEdge(VOXEL_TEXEL_DENSITY_BY_TIER.low), voxelPoolSlotEdge(VOXEL_TEXEL_DENSITY_BY_TIER.high)]).toEqual([2048, 4096]);
    // Uncompressed RGBA holds a quarter; a device with fewer layers bounds it; a quarter of the edge would be 16 times.
    expect(slots('low', 4)).toBe(16);
    expect(slots('low', 1, 40)).toBe(40);
    expect(voxelPoolSlots(VOXEL_MATERIAL_POOL_BYTES_BY_TIER.low, 512, 1, 256)).toBe(256);
  });

  it('produces identical rankings, places and plans when sharing material distances across residencies', () => {
    const uses = stripUses(32, 96);
    const eye = [32, 4, -8];
    const velocity = [150, 0, 12];
    const direct = pool(32, { inFlight: 8 });
    const shared = pool(32, { inFlight: 8 });
    const mats = materialDistances(eye, velocity, RESIDENCY_DEFAULTS.lookAheadSeconds, uses);
    const directRank = direct.ranking(eye, velocity, uses, setsOf);
    const sharedRank = shared.rankFromMaterials(mats, setsOf);
    expect([...sharedRank.entries()].sort((a, b) => a[0] - b[0])).toEqual([...directRank.entries()].sort((a, b) => a[0] - b[0]));
    for (const set of directRank.keys()) expect(shared.placeOf(set)).toEqual(direct.placeOf(set));
    const pDirect = direct.update(eye, velocity, uses, setsOf, 0);
    const pShared = shared.updateFromMaterials(mats, setsOf, 0);
    expect(pShared).toEqual(pDirect);
    expect(shared.stats).toEqual(direct.stats);
    const ranked = pool(32, { inFlight: 8 });
    expect(ranked.updateRanked(ranked.rankFromMaterials(mats, setsOf), 0)).toEqual(pDirect);
    expect(ranked.stats).toEqual(direct.stats);
  });

  it('measures each material by the nearest of its uses, however many there are and whatever was measured before', () => {
    const uses: ResidencyUse[] = [];
    // (A material's number may be any of 16 bits.)
    for (let i = 0; i < 400; i += 1) uses.push({ x: (i * 37) % 211, y: i % 7, z: (i * 53) % 97, radius: 1 + (i % 3), materials: [i % 11, 900 + (i % 5), 40_000 + (i % 3)] });
    for (const eye of [[0, 0, 0], [100, 3, 50], [211, 0, 97]]) {
      const got = materialDistances(eye, [0, 0, 0], 1, uses);
      const want = new Map<number, number>();
      for (const u of uses) for (const m of Array.from(u.materials)) want.set(m, Math.min(want.get(m) ?? Infinity, Math.max(0, Math.hypot(u.x - eye[0]!, u.y - eye[1]!, u.z - eye[2]!) - u.radius)));
      expect([...got.distances.keys()]).toEqual([...want.keys()]);
      for (const [m, d] of want) {
        expect(got.distances.get(m)).toBeCloseTo(d, 9);
        const u = got.uses.get(m)!;
        expect(u.materials).toContain(m);
        expect(Math.max(0, Math.hypot(u.x - eye[0]!, u.y - eye[1]!, u.z - eye[2]!) - u.radius)).toBeCloseTo(d, 9);
      }
    }
    // What is not in the list is not of the pass before.
    expect([...materialDistances([0, 0, 0], [0, 0, 0], 1, uses.slice(0, 1)).distances.keys()]).toEqual([0, 900, 40_000]);
    expect(materialDistances([0, 0, 0], [0, 0, 0], 1, []).distances.size).toBe(0);
  });

  it('keeps residentCount exact across loads, evictions, failures, releaseUnwanted and clear', () => {
    const r = pool(3, { inFlight: 4 });
    const at = (x: number, m: number): ResidencyUse => ({ x, y: 0, z: 0, radius: 1, materials: [m] });
    const one = (m: number) => [m];
    const check = (): void => {
      expect(r.stats.resident).toBe(r.resident().size);
    };
    check();
    const p1 = r.update([0, 0, 0], [0, 0, 0], [at(0, 1), at(1, 2), at(2, 3)], one, 0);
    check();
    r.loaded(p1.load[0]!.set, p1.load[0]!.slot);
    r.loaded(p1.load[1]!.set, p1.load[1]!.slot);
    r.failed(p1.load[2]!.set, p1.load[2]!.slot, 0);
    check();
    // Re-fail a resident slot (defensive check) and verify releaseUnwanted decrements residentCount.
    r.failed(p1.load[0]!.set, p1.load[0]!.slot, 0);
    check();
    const p2 = r.update([0, 0, 0], [0, 0, 0], [at(0, 4)], one, 10, 1, true);
    check();
    expect(p2.evicted.length).toBe(1);
    r.loaded(p2.load[0]!.set, p2.load[0]!.slot);
    check();
    r.clear();
    check();
    expect(r.stats.resident).toBe(0);
  });
});

describe('how near a material is, close by', () => {
  const [EARTH, BRICK, STONE] = [1, 2, 3];
  const ALL = [0, 0, 0, 32, 32, 32];
  /** A chunk 16 m wide with its middle at `x`, 0, 0: earth all through it, a wall of brick a cell thick in one eighth, stone in two. */
  const chunk = (x: number, more: Partial<ResidencyUse> = {}): ResidencyUse => ({
    x, y: 0, z: 0, radius: 8 * Math.sqrt(3), materials: [EARTH, BRICK, STONE],
    boxes: Uint8Array.of(0, 0, ...ALL, 1, 0, 20, 0, 0, 21, 16, 16, 2, 0, 0, 16, 0, 16, 32, 16, 2, 0, 0, 16, 16, 16, 32, 32), ...more,
  });
  const close = (eye: readonly number[], velocity: readonly number[], uses: readonly ResidencyUse[], metres = 40, seconds = 0): number[][] =>
    [...materialDistances(eye, velocity, 1, uses, { metres, seconds }).close].sort((a, b) => a[0] - b[0]).map(([m, d]) => [m, Math.round(d * 1000) / 1000]);

  it('is how far the nearest of its surfaces lies; which goes first still goes by the chunk', () => {
    const uses = [chunk(0)];
    // 12 m before the chunk's lower side, in the middle of its lower front quarter.
    const eye = [-20, -4, -4];
    expect(close(eye, [0, 0, 0], uses)).toEqual([[EARTH, 12], [BRICK, 22], [STONE, Math.round(Math.hypot(12, 4) * 1000) / 1000]]);
    const { distances } = materialDistances(eye, [0, 0, 0], 1, uses, { metres: 40, seconds: 0 });
    expect(new Set(distances.values()).size).toBe(1);
    // In the chunk, a metre and a half behind the wall.
    expect(close([4, -4, -4], [0, 0, 0], uses)).toEqual([[EARTH, 0], [BRICK, 1.5], [STONE, 4 * Math.SQRT2]].map(([m, d]) => [m, Math.round(d! * 1000) / 1000]));
    // The nearest of all chunks, whichever comes first.
    expect([[0, -16], [-16, 0]].map((at) => close(eye, [0, 0, 0], at.map((x) => chunk(x)))[1])).toEqual([[BRICK, 6], [BRICK, 6]]);
  });

  it('is measured from the way the eye goes, to the place of it that is nearest', () => {
    const uses = [chunk(0)];
    // Past the chunk's upper back edge, a metre above it and a metre behind.
    const from = [-40, 9, 9];
    expect(close(from, [20, 0, 0], uses, 60, 3).map(([, d]) => d)).toEqual([1, 9, 1].map((off) => Math.round(Math.hypot(off, off) * 1000) / 1000));
    // Half that way it has not come so far; and the other way it only leaves.
    expect(close(from, [20, 0, 0], uses, 60, 1)[0]![1]).toBeCloseTo(Math.hypot(12, 1, 1), 3);
    expect(close(from, [-20, 0, 0], uses, 60, 3)).toEqual(close(from, [0, 0, 0], uses, 60, 3));
    // One that crosses it aslant meets it.
    expect(close([-20, 20, 0], [20, -20, 0], uses, 60, 2)[0]).toEqual([EARTH, 0]);
  });

  it('is asked for within so many metres, and is the ball\'s of what does not say where its surfaces lie', () => {
    const uses = [chunk(0), chunk(64, { materials: [9], boxes: Uint8Array.of(0, 0, ...ALL) }), chunk(-40, { materials: [7], boxes: undefined })];
    const near = close([-20, 0, 0], [0, 0, 0], uses, 20);
    expect(near.map(([m]) => m)).toEqual([EARTH, BRICK, STONE, 7]);
    expect(near[3]![1]).toBeCloseTo(20 - 8 * Math.sqrt(3), 3);
    expect(materialDistances([-20, 0, 0], [0, 0, 0], 1, uses).close.size).toBe(0);
  });

  it('is no nearer than it is drawn from where a coarser node only stands in for what is on its way', () => {
    const node = (x: number): ResidencyUse => ({ x, y: 0, z: 0, radius: 16 * Math.sqrt(3), materials: [EARTH, 5], from: 16 });
    // Round the eye, and where it is drawn for good.
    expect(close([0, 0, 0], [0, 0, 0], [node(0)])).toEqual([[EARTH, 16], [5, 16]]);
    expect(close([0, 0, 0], [0, 0, 0], [node(60)])[0]![1]).toBeCloseTo(60 - 16 * Math.sqrt(3), 3);
    // What is there already says how near it is.
    expect(close([-20, -4, -4], [0, 0, 0], [node(0), chunk(0)])).toEqual([[EARTH, 12], [BRICK, 22], [STONE, 12.649], [5, 16]]);
  });

  it('tracks overlapping surface boxes, moving eyes, and material ids past 1024 accurately', () => {
    const FAR_ID = 2048;
    const FAR_ID_2 = 4096;
    const uses: ResidencyUse[] = [
      {
        x: 0, y: 0, z: 0, radius: 8 * Math.sqrt(3), materials: [FAR_ID, FAR_ID_2],
        boxes: Uint8Array.of(
          0, 0, 16, 0, 0, 32, 32, 32,
          0, 0, 0, 0, 0, 16, 32, 32,
          1, 0, 20, 0, 0, 24, 16, 16,
          1, 0, 8, 0, 0, 12, 16, 16,
        ),
      },
      {
        x: 16, y: 0, z: 0, radius: 8 * Math.sqrt(3), materials: [FAR_ID, FAR_ID_2],
        boxes: Uint8Array.of(
          0, 0, 0, 0, 0, 8, 32, 32,
          1, 0, 2, 0, 0, 6, 16, 16,
        ),
      },
    ];
    expect(close([-20, 0, 0], [10, 0, 0], uses, 60, 1)).toEqual([[FAR_ID, 2], [FAR_ID_2, 6]]);
    expect(close([-20, 0, 0], [10, 0, 0], uses, 60, 2)).toEqual([[FAR_ID, 0], [FAR_ID_2, 0]]);
    // Confirm the next call clears the previous pass's entries.
    expect(close([-20, 0, 0], [0, 0, 0], uses.slice(1), 60, 0)).toEqual([[FAR_ID, 28], [FAR_ID_2, 29]]);
  });

  it('prunes distant boxes, handles intersecting segments, and separates lookAheadSeconds from closeBy.seconds', () => {
    const [A, B, C] = [10, 11, 12];
    const uses: ResidencyUse[] = [
      {
        x: 0, y: 0, z: 0, radius: 8 * Math.sqrt(3), materials: [A, B, C],
        boxes: Uint8Array.of(
          // Material A: close box intersected by path at x in [0, 2], far box well past `was`.
          0, 0, 16, 0, 0, 20, 16, 16,
          0, 0, 28, 28, 28, 32, 32, 32,
          // Material B: farther box first, nearer box second along moving path.
          1, 0, 24, 24, 24, 32, 32, 32,
          1, 0, 0, 0, 0, 8, 8, 8,
          // Material C: far away so closeBy path misses it while lookAhead path reaches closer.
          2, 0, 28, 28, 0, 32, 32, 4,
        ),
      },
    ];
    const eye = [-12, -4, -4];
    const vel = [20, 0, 0];
    // lookAheadSeconds = 1 (reaches x = 8), closeBy.seconds = 0.5 (reaches x = -2).
    const res = materialDistances(eye, vel, 1, uses, { metres: 50, seconds: 0.5 });
    const half = 8;
    // Material A's first box spans x in [0, 2], y in [-8, 0], z in [-8, 0]; closeBy ends at (-2, -4, -4) -> 2 m away.
    expect(res.close.get(A)).toBeCloseTo(2, 6);
    // LookAhead ends at x = 8, so its distance to the chunk sphere is 0 (intersects).
    expect(res.distances.get(A)).toBe(0);
    // Material B's nearer box spans [-8, -4] x [-8, -4] x [-8, -4], crossed by closeBy segment (-12..-2, -4, -4).
    expect(res.close.get(B)).toBe(0);
    // Material C spans x in [6, 8], y in [6, 8], z in [-8, -6] -> distance from (-2, -4, -4) is hypot(8, 10, 2).
    expect(res.close.get(C)).toBeCloseTo(Math.hypot(8, 10, 2), 6);
    // Full crossing with longer closeBy.seconds intersects A's box (d === 0).
    const crossed = materialDistances(eye, vel, 0.2, uses, { metres: 50, seconds: 1 });
    expect(crossed.close.get(A)).toBe(0);
    expect(crossed.distances.get(A)).toBeCloseTo(Math.max(0, Math.hypot(0 - (-8), 0 - (-4), 0 - (-4)) - half * Math.sqrt(3)), 6);
  });
});

describe('the materials of everything drawn so far', () => {
  /** What is drawn: material and distance. */
  const at = (...of: [number, number][]) => ({ distances: new Map(of), uses: new Map(of.map(([m]) => [m, { x: 0, y: 0, z: 0, radius: 1, materials: [m] }])), close: new Map<number, number>() });
  const inOrder = (d: ReadonlyMap<number, number>): number[] => [...d].sort((a, b) => a[1] - b[1]).map(([m]) => m);

  it('come after all that is drawn now, the one that went last before those that went earlier', () => {
    const drawn = new MaterialsDrawn();
    const first = at([1, 5], [2, 9]);
    expect(drawn.after(first)).toBe(first);
    drawn.after(at([2, 8], [3, 4]));
    const now = drawn.after(at([3, 70_000]));
    expect(inOrder(now.distances)).toEqual([3, 2, 1]);
    expect([now.distances.get(2)! >= DRAWN_NO_MORE_METRES, now.distances.get(1)! >= DRAWN_NO_MORE_METRES, now.uses.has(2)]).toEqual([true, true, false]);
    // One that is drawn again is where it is drawn.
    expect([...drawn.after(at([1, 3], [3, 1])).distances].filter(([, d]) => d < DRAWN_NO_MORE_METRES)).toEqual([[1, 3], [3, 1]]);
  });

  it('come, with those that were never drawn, at the end of what is asked for where they are to be there ahead', () => {
    const drawn = new MaterialsDrawn();
    drawn.after(at([1, 5]));
    drawn.after(at([2, 9]));
    const now = drawn.after(at([3, 70_000]), [4, 1, 3]);
    expect(inOrder(now.distances)).toEqual([3, 2, 1, 4]);
    expect([...now.distances.values()].every((d) => d < DRAWN_NO_MORE_METRES)).toBe(true);
    // Later nothing asks for them, and they count among those that were drawn, the longest ago.
    const later = drawn.after(at([3, 4]));
    expect(inOrder(later.distances)).toEqual([3, 2, 1, 4]);
    expect([2, 1, 4].every((m) => later.distances.get(m)! >= DRAWN_NO_MORE_METRES)).toBe(true);
  });
});
