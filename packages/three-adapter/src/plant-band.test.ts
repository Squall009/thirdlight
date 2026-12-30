/**
 * A voxel world's large plants past the detail ring: model, impostor, far voxels. Through the real plants, stored
 * scatter and copies sets, then the selection pass's CPU reference over each set's own rows (what the compute pass
 * reads: its copies' floats, its levels' switches, its end by size):
 *
 * - copies listed by level and impostor against distance, for a tree the Basic Kit tree's size and a 20 m tree,
 *   each model's cull level left out (its last level kept) and each ending by its size or at the band's end;
 * - a plant whose chunk's level flips (its cells take over or give way) carries a presence word for the fade time,
 *   its share gone running down (or up) over it, and none after; one on its way out is listed nowhere once it is gone;
 * - none listed past its end;
 * - a world opened before its first mask: what the first mask finds drawn carries no presence word (no fade in).
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COPY_LEVEL_FADE_S, DEFAULT_QUALITY_LEVELS, lodDistanceForSize, objectDrawEndM, resolveVoxelWorld, type DressingSpecies, type ResolvedVoxelDraw, type ShippedPlant, type VoxelCoverTable } from '@thirdlight/project-model';

import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import type { CopyRowsSource } from './copy-rows';
import { COPY_GONE_FULL, COPY_ROW_FLOATS, selectCopy, type CopySelection } from './copy-rows-rule';
import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import { StoredScatter } from './stored-scatter';
import { VoxelPlants, type PlantLevelMask } from './voxel-plants-draw';
import type { ModelInstance } from './visual';
import { eyeAt } from './view-eyes';

beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
afterEach(() => vi.restoreAllMocks());

const LOW: ResolvedVoxelDraw = resolveVoxelWorld({ world: 'w' }, DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!).draw;

/**
 * A tree `w` across and `h` tall: three levels at the default screen sizes (0.08, 0.03) and a cull level at
 * {@link CULL_SIZE} (inside the band for the small tree), so a set that kept the model's own cull would drop it there.
 */
function tree(w: number, h: number): ModelInstance {
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  const radius = Math.hypot(w / 2, h / 2, w / 2);
  const cullAt = lodDistanceForSize(radius, CULL_SIZE);
  // As a model's import makes them (pieces.ts): a level that would take over past the cull is never drawn, so left out.
  [1, 0.8, 0.6].forEach((k, i) => {
    const at = i === 0 ? 0 : lodDistanceForSize(radius, [0.08, 0.03][i - 1]!);
    if (at < cullAt) lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(w * k, h, w * k).translate(0, h / 2, 0), new THREE.MeshBasicMaterial()), at);
  });
  const none = new THREE.Group();
  none.userData[LOD_CULL_LEVEL_KEY] = true;
  lod.addLevel(none, cullAt);
  root.add(lod);
  return { glbRoot: root } as unknown as ModelInstance;
}

const CULL_SIZE = 0.045;

/** The Basic Kit tree's size (3.7 × 5.1 m) and the bench's tall tree's (6 × 20 m). */
const TREES = { kit: { w: 3.7, h: 5.1 }, tall: { w: 6, h: 20 } } as const;

/** A low world's levels along +x from the camera at x 0: level 0 to its detail ring, 1 to 128 m, 2 to the load ring, then the far field's. */
function ringMask(edges: () => readonly number[], version: () => number): PlantLevelMask {
  return {
    levels: {
      at: (_w, x) => {
        const l = edges().findIndex((e) => x < e);
        return l < 0 ? null : l;
      },
      version,
    },
    draw: () => LOW,
  };
}

const plant = (x: number): ShippedPlant => ({ dressing: 'woods', species: 0, at: [x, 0, 0], yaw: 0, scale: 1 });

/** Plants every 5 m along +x from 5 m to 250 m. */
const LINE = Array.from({ length: 50 }, (_, i) => plant(5 + 5 * i));

function drawn(model: ModelInstance, species: DressingSpecies, quad: THREE.Mesh | null) {
  const stored = new StoredScatter({ template: () => model, place: () => undefined, shapeChanged: () => undefined, ...(quad !== null ? { impostors: { get: () => quad, update: () => false, hold: () => () => undefined } } : {}) });
  const plants = new VoxelPlants(stored);
  const table: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [species] }], materials: [[3, 0]] };
  plants.setTable(table);
  plants.setWorld('w', LINE);
  return { stored, plants };
}

/** The set's rows as the culled table reads them (copies-gpu.ts's source). */
function rowsOf(stored: StoredScatter): CopyRowsSource {
  const sets = new Set(stored.meshes().map((m) => (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set));
  expect(sets.size).toBe(1);
  return (([...sets][0]! as unknown) as { rowsSource: CopyRowsSource }).rowsSource;
}

/** Each copy's place along x and where the selection lists it for an eye 1.7 m over (0, 0) at `nowS` (level, or null: nowhere), with its share gone. */
function listing(src: CopyRowsSource, nowS: number): { x: number; level: number | null; gone: number; word: number }[] {
  const f = new Float32Array(src.count * COPY_ROW_FLOATS);
  src.writeCopies(f, 0);
  const g = src.groups[0]!;
  const sel: CopySelection = { switches: g.distances, culls: g.culls, toDistance: 1, hysteresis: 0, worldScale: 1, density: null, nearReach: null, ungrouped: false, levels: g.distances.map(() => true), end: src.end ?? null };
  const out: { x: number; level: number | null; gone: number; word: number }[] = [];
  for (let i = 0; i < src.count; i++) {
    const o = i * COPY_ROW_FLOATS;
    // (A place of the set that nobody has.)
    if (f[o + 12] === 0) continue;
    const [x, y, z] = [f[o]!, f[o + 1]!, f[o + 2]!];
    const r = selectCopy(sel, Math.hypot(x, y - 1.7, z), f[o + 12]!, 0, true, 0, 0, Math.hypot(x, z), f[o + 14]!, nowS);
    out.push({ x, level: r.levels[0]?.[0] ?? null, gone: r.gone, word: f[o + 14]! });
  }
  return out.sort((a, b) => a.x - b.x);
}

/** Copies listed per level (the last: the impostor where there is one), and the farthest listed. */
function byLevel(rows: ReturnType<typeof listing>, levels: number): { counts: number[]; farthest: number } {
  const counts = new Array<number>(levels).fill(0);
  let farthest = 0;
  for (const r of rows) {
    if (r.level === null) continue;
    counts[r.level]! += 1;
    farthest = Math.max(farthest, r.x);
  }
  return { counts, farthest };
}

describe('plants past the detail ring: model, impostor, far voxels', () => {
  const edges = [LOW.detailM, 128, LOW.meshRingsEndM];

  for (const [name, size] of Object.entries(TREES)) {
    it(`${name} tree (${size.h} m): listed by level, the impostor last, its cull level left out, none past the band's end`, () => {
      const model = tree(size.w, size.h);
      const radius = Math.hypot(size.w / 2, size.h / 2, size.w / 2);
      // An impostor size whose switch lies at 120 m (inside the band, past level 0), and the same species without one.
      const impostorSize = radius / (Math.tan((25 * Math.PI) / 180) * 120);
      const species: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [1, 1] };
      const mask = ringMask(() => edges, () => 1);
      const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicMaterial());
      const imp = drawn(model, { ...species, impostorSize }, quad);
      imp.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, mask);
      imp.stored.update();
      const plain = drawn(model, species, null);
      plain.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, mask);
      plain.stored.update();
      // The CPU cut: every plant on a level below the prop cells' level (3) out to the band's end is a copy.
      const inBand = LINE.filter((p) => p.at[0] < LOW.meshRingsEndM).length;
      expect(imp.plants.stats()).toMatchObject({ drawn: inBand, cut: LINE.length - inBand });
      const withImp = byLevel(listing(rowsOf(imp.stored), 0), 3);
      const without = byLevel(listing(rowsOf(plain.stored), 0), 3);
      // The end: by its size, clamped to the band's end (both trees reach it at low: 5.1 m × 77.9 m a metre is past 192 m).
      const end = objectDrawEndM(size.h, LOW);
      expect(end).toBe(LOW.bandEndM);
      // Levels by screen size: level 0 near, the impostor (level 1 of its set: the model's levels past 120 m replaced) from 120 m.
      const switchAt = (l: number): number => lodDistanceForSize(radius, [0.08, 0.03][l - 1]!);
      const near = LINE.filter((p) => p.at[0] < Math.min(120, switchAt(1))).length;
      expect(withImp.counts[0]).toBe(near);
      // The mask's far field takes them at the load ring here, short of their end (nodes may stand past it).
      const drawnTo = Math.min(end, LOW.meshRingsEndM);
      expect(withImp.counts.reduce((a, b) => a + b, 0)).toBe(LINE.filter((p) => p.at[0] < drawnTo).length);
      expect(withImp.farthest).toBeLessThan(drawnTo);
      // Without an impostor: the model's levels by screen size and its last kept to the end, never culled at its cull size.
      expect(without.counts.reduce((a, b) => a + b, 0)).toBe(withImp.counts.reduce((a, b) => a + b, 0));
      expect(rowsOf(plain.stored).groups[0]!.culls).toBe(false);
      const cullAt = lodDistanceForSize(radius, CULL_SIZE);
      if (cullAt < end) expect(without.farthest).toBeGreaterThan(cullAt);
      // The record (counts per level against distance, the switches).
      console.log(`${name} ${size.h} m: switches ${[1, 2].map((l) => switchAt(l).toFixed(0)).join(', ')} m, cull ${lodDistanceForSize(radius, CULL_SIZE).toFixed(0)} m; impostor from 120 m: [${withImp.counts.join(', ')}], none: [${without.counts.join(', ')}], end ${end} m`);
      imp.stored.dispose();
      plain.stored.dispose();
    });
  }

  it('a 1.5 m plant ends by its size: none listed past it, the last share of it dithered', () => {
    const model = tree(1.2, 1.5);
    const species: DressingSpecies = { model: 'bush', class: 'large', density: 0.02, spacing: 6, scale: [1, 1] };
    const d = drawn(model, species, null);
    d.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, ringMask(() => edges, () => 1));
    d.stored.update();
    const end = objectDrawEndM(1.5, LOW);
    expect(end).toBeCloseTo(116.9, 1);
    const rows = listing(rowsOf(d.stored), 0);
    for (const r of rows) {
      if (r.x >= end) expect(r.level, `${r.x} m`).toBeNull();
      else expect(r.level, `${r.x} m`).not.toBeNull();
      // Whole to the band's start, then thinning to its end.
      if (r.x <= end * (1 - LOW.fadeBandShare)) expect(r.gone).toBe(0);
      else if (r.x < end) expect(r.gone).toBeGreaterThan(0);
    }
    expect(rows.filter((r) => r.x < end && r.gone > 0).length).toBeGreaterThan(0);
    d.stored.dispose();
  });

  it('a world opened before its first mask: the plants the first mask finds drawn carry no presence word and none is coming in', () => {
    const model = tree(TREES.tall.w, TREES.tall.h);
    const species: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [1, 1] };
    const opened = (before: PlantLevelMask): { coming: number; words: number; drawn: number; pastReach: number } => {
      const d = drawn(model, species, null);
      // Frames before the first near cover: the plants as the mask before it answers.
      d.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, before, 1);
      d.stored.update();
      d.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, ringMask(() => [LOW.detailM, 128, LOW.meshRingsEndM], () => 1), 2);
      d.stored.update();
      const rows = listing(rowsOf(d.stored), 2);
      const out = { coming: d.plants.stats().coming, words: rows.filter((r) => r.word !== 0).length, drawn: d.plants.stats().drawn, pastReach: rows.filter((r) => r.x > LOW.detailM).length };
      d.stored.dispose();
      return out;
    };
    // No mask yet (the page's mask before its cover is sent): cut by the detail reach round the camera, no fades.
    const fixed = opened({ levels: { at: () => undefined, version: () => undefined }, draw: () => null });
    expect(fixed.pastReach).toBeGreaterThan(3);
    expect([fixed.coming, fixed.words]).toEqual([0, 0]);
    // A mask that answered "nothing drawn here" before the cover came: every plant the first mask finds fades in.
    const unsent = opened(ringMask(() => [], () => 0));
    expect(unsent.coming).toBe(fixed.drawn);
    expect(unsent.words).toBe(fixed.drawn);
  });

  it('a plant whose cells take over fades out over the fade time, then is listed nowhere and leaves the copies; one whose cells give way fades in, and carries no fade after', () => {
    const model = tree(TREES.tall.w, TREES.tall.h);
    const species: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [1, 1] };
    const d = drawn(model, species, null);
    let version = 1;
    let at = [LOW.detailM, 128, LOW.meshRingsEndM];
    const mask = ringMask(() => at, () => version);
    const step = (nowS: number): ReturnType<typeof listing> => {
      d.plants.update(eyeAt(0, 0, 0), () => LOW.detailM, mask, nowS);
      d.stored.update();
      return listing(rowsOf(d.stored), nowS);
    };
    const first = step(10);
    // Looked at for the first time: no fade, every plant in the band whole.
    expect(first.every((r) => r.word === 0 && (r.gone === 0 || r.x > LOW.bandEndM * (1 - LOW.fadeBandShare)))).toBe(true);
    // The nodes from 150 m on go to the far field (its cells draw them), as the load ring's edge moving in would.
    at = [LOW.detailM, 128, 150];
    version++;
    const t0 = 20;
    // The plants that flip, short of the band's own dither (its last share).
    const bandFrom = LOW.bandEndM * (1 - LOW.fadeBandShare);
    const going = (rows: ReturnType<typeof listing>) => rows.filter((r) => r.x >= 150 && r.x < bandFrom);
    const flipped = step(t0);
    const n = going(first).length;
    expect(n).toBeGreaterThan(3);
    const flips = LINE.filter((p) => p.at[0] >= 150 && p.at[0] < LOW.meshRingsEndM).length;
    expect(d.plants.stats()).toMatchObject({ leaving: flips });
    // Still copies, each with a presence word, its share gone 0 at the flip …
    expect(going(flipped).length).toBe(n);
    expect(going(flipped).every((r) => r.word < 0 && r.gone === 0)).toBe(true);
    // … rising over the fade time (half-way about half gone) …
    const mid = listing(rowsOf(d.stored), t0 + COPY_LEVEL_FADE_S / 2);
    for (const r of going(mid)) expect(r.gone).toBeGreaterThan(COPY_GONE_FULL * 0.4);
    for (const r of going(mid)) expect(r.gone).toBeLessThan(COPY_GONE_FULL * 0.6);
    // … and gone at its end: listed nowhere; the next update after it takes them out of the copies.
    for (const r of going(listing(rowsOf(d.stored), t0 + COPY_LEVEL_FADE_S))) expect(r.level).toBeNull();
    const after = step(t0 + COPY_LEVEL_FADE_S + 0.01);
    expect(going(after).length).toBe(0);
    expect(d.plants.stats()).toMatchObject({ leaving: 0 });
    // The plants nearer than 150 m never fade.
    expect(after.filter((r) => r.x < 150).every((r) => r.word === 0 && r.gone === 0)).toBe(true);
    // Back: the cells give way, the plants come in from nothing over the fade time.
    at = [LOW.detailM, 128, LOW.meshRingsEndM];
    version++;
    const t1 = 30;
    const back = step(t1);
    expect(going(back).length).toBe(n);
    expect(d.plants.stats()).toMatchObject({ coming: flips });
    // At the flip all gone (listed nowhere yet), whole by the fade's end.
    for (const r of going(back)) expect([r.word > 0, r.gone, r.level]).toEqual([true, COPY_GONE_FULL, null]);
    const mid2 = listing(rowsOf(d.stored), t1 + COPY_LEVEL_FADE_S / 2);
    for (const r of going(mid2)) expect(Math.abs(r.gone - COPY_GONE_FULL / 2)).toBeLessThan(COPY_GONE_FULL * 0.1);
    // Done: whole (the word stays in the rows until they are made again, its fade run out), and the plants hold none.
    const done = listing(rowsOf(d.stored), t1 + COPY_LEVEL_FADE_S);
    for (const r of going(done)) expect([r.gone, r.level]).toEqual([0, 0]);
    step(t1 + COPY_LEVEL_FADE_S + 0.01);
    expect(d.plants.stats()).toMatchObject({ coming: 0, leaving: 0 });
    d.stored.dispose();
  });
});
