/**
 * Stored copies as rows of the culled-instance table: the selection rule's CPU reference (levels with
 * hysteresis and a cross-fade, thinning, the cull size, the near-shadow list), the rows and selection data the
 * table builds from a set, and the compute passes' WGSL.
 */
import * as THREE from 'three';
import { StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';

import { CPU_SCALAR_OPS } from '@thirdlight/shared';

import { computeTestRenderer, settled } from './compute-device-fixture';
import { COPY_FADE_FULL, COPY_GONE_FULL, COPY_THIN_FADE_BAND, COPY_LEVEL_FADE_S, COPY_STATE_LEVELS, copyFadeStep, copySphereCentre, modelSphereOf, nextCopyState, packCopyState, selectCopy, unpackCopyState, type CopySelection } from './copy-rows-rule';
import { CopyRowsTable, tallyCopyCounts, type CopyRow, type CopyRowsHost, type CopyRowsShare, type CopyRowsSource } from './copy-rows';
import { NO_OUTPUT, SELECT_COVER, SELECTION_F32, SELECTION_U32 } from './copy-rows-select';
import { LodTuning } from './lod-switch';
import { RangeAllocator } from './range-allocator';
import { COPY_ROWS_LAYOUT as LAYOUT } from './occlusion-dispatches';
import { InstanceOcclusion } from './occlusion-instances';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { kernelsOf as cullKernelsOf } from './two-pass-fixture';
import { reachNews } from './vertex-reach';
import { CullView } from './view-cull';

const SEL: CopySelection = { switches: [0, 30, 80, 200], culls: true, toDistance: 1, hysteresis: 0.1, worldScale: 1, density: null, nearReach: null, ungrouped: false, levels: [true, true, true, true] };

describe('a copy picked for the view (the selection pass, on the CPU)', () => {
  it('takes its level at once the first time, and from then on cross-fades a switch over the fade time', () => {
    const first = selectCopy(SEL, 50, 1, 0, true, 0, 1 / 30);
    expect(first.levels).toEqual([[1, true]]);
    expect(first.fade).toBe(1);
    // Walking out past 80 m: level 2, and level 1 still listed for the view while the fade runs.
    let s = selectCopy(SEL, 81, 1, 0, true, first.state, 1 / 30);
    expect(s.levels).toEqual([
      [2, true],
      [1, true],
    ]);
    expect(s.fade).toBe(0);
    let t = 0;
    while (s.levels.length > 1) {
      s = selectCopy(SEL, 81, 1, 0, true, s.state, 1 / 30);
      t += 1 / 30;
    }
    expect(t).toBeGreaterThan(COPY_LEVEL_FADE_S - 2 / 30);
    expect(t).toBeLessThan(COPY_LEVEL_FADE_S + 2 / 30);
    expect(s.fade).toBe(1);
    // Out of view: only its own level, from the back of the list (a shadow camera's), never the level it left.
    const out = selectCopy(SEL, 120, 1, 0, false, first.state, 1 / 30);
    expect(out.levels).toEqual([[2, false]]);
  });

  it('keeps a shown level at the switch (hysteresis): no flicker for a view rocking across it', () => {
    let s = selectCopy(SEL, 81, 1, 0, true, 0, 1 / 30);
    expect(unpackCopyState(s.state).level).toBe(2);
    for (const d of [79, 81, 78.5, 80.5, 74]) {
      s = selectCopy(SEL, d, 1, 0, true, s.state, 1 / 30);
      expect(unpackCopyState(s.state).level).toBe(2);
    }
    s = selectCopy(SEL, 71.9, 1, 0, true, s.state, 1 / 30);
    expect(unpackCopyState(s.state).level).toBe(1);
  });

  it('draws nothing past the cull size (and fades out of the level before it), thins by rank, lists the near shadows', () => {
    let s = selectCopy(SEL, 190, 1, 0, true, 0, 1 / 30);
    s = selectCopy(SEL, 210, 1, 0, true, s.state, 1 / 30);
    expect(s.levels).toEqual([[2, true]]);
    const thin: CopySelection = { ...SEL, density: { from: 10, to: 50, min: 0.2 } };
    expect(selectCopy(thin, 30, 1, 0.59, true, 0, 0).levels).toEqual([[1, true]]);
    expect(selectCopy(thin, 30, 1, 0.61, true, 0, 0).levels).toEqual([]);
    const near: CopySelection = { ...SEL, nearReach: 40, ungrouped: true };
    const n = selectCopy(near, 35, 1, 0, false, 0, 0);
    expect([n.near, n.ungrouped]).toEqual([true, false]);
    expect(selectCopy(near, 45, 1, 0, true, 0, 0).near).toBe(false);
    // A copy shrunk to nothing (hidden) is listed nowhere.
    expect(selectCopy(near, 35, 0, 0, true, 0, 0)).toMatchObject({ levels: [], near: false, ungrouped: null });
  });

  it('dithers a copy away before the share kept comes down to its rank, wherever that is, and leaves none half there at either end', () => {
    const thin: CopySelection = { ...SEL, density: { from: 10, to: 50, min: 0.2 } };
    const at = (m: number, rank: number, sel = thin): number | null => {
      const s = selectCopy(sel, m, 1, rank, true, 0, 0);
      return s.levels.length === 0 ? null : s.gone;
    };
    for (const rank of [0.21, 0.4, 0.61, 0.8, 0.97, 0.999]) {
      // Whole to gone, never back, in more than a few steps, and nearly gone in the last place it is drawn.
      const run = Array.from({ length: 4001 }, (_, i) => at(10 + i / 100, rank));
      const drawn = run.filter((g): g is number => g !== null);
      expect(run.slice(drawn.length).every((g) => g === null)).toBe(true);
      expect(drawn.every((g, i) => i === 0 || g >= drawn[i - 1]!)).toBe(true);
      expect(drawn[0]).toBe(0);
      expect(drawn.at(-1)!).toBeGreaterThan(0.75 * COPY_GONE_FULL);
    }
    for (const rank of [0, 0.1, 0.2 - 1e-6]) for (const m of [5, 30, 49.9, 50, 90]) expect(at(m, rank)).toBe(0);
    for (const rank of [0, 0.5, 0.9999]) expect(at(9.9, rank)).toBe(0);
    // Off: whole for as long as it is drawn.
    expect([29.9, 30.1].map((m) => at(m, 0.6, { ...thin, thinBand: 0 }))).toEqual([0, null]);
    // Of a set part of the way down, about the band's share stands dithered.
    const n = Array.from({ length: 1000 }, (_, i) => at(30, i / 1000)).filter((g) => g !== null && g > 0).length;
    expect(n / 1000).toBeCloseTo(COPY_THIN_FADE_BAND, 2);
  });

  it('packs its state so that zero is fresh, and runs a fade down by the frame time', () => {
    expect(unpackCopyState(0)).toEqual({ level: -1, left: -1, remaining: 0, gone: 0 });
    const a = nextCopyState(0, 2, copyFadeStep(1 / 30));
    expect(unpackCopyState(a)).toEqual({ level: 2, left: -1, remaining: 0, gone: 0 });
    const b = nextCopyState(a, 3, copyFadeStep(1 / 30));
    expect(unpackCopyState(b)).toEqual({ level: 3, left: 2, remaining: COPY_FADE_FULL, gone: 0 });
    expect(unpackCopyState(nextCopyState(b, 3, copyFadeStep(COPY_LEVEL_FADE_S)))).toEqual({ level: 3, left: -1, remaining: 0, gone: 0 });
    expect(packCopyState(3, -1, 0)).toBe(4);
  });
});

describe('a copy\'s sphere (the selection pass tests the frustum and the pyramid with it)', () => {
  it('lies around the model\'s box centre as the copy places it, holds every corner of the placed box, and is far smaller than a sphere around a standing model\'s origin', () => {
    // A 3 m marker standing on its origin, as a tree or a rock does: x 0..3, y 0..3, z -1.5..1.5.
    const box = new THREE.Box3(new THREE.Vector3(0, 0, -1.5), new THREE.Vector3(3, 3, 1.5));
    const sphere = modelSphereOf(box);
    expect(sphere.centre).toEqual([1.5, 1.5, 0]);
    expect(sphere.radius).toBeCloseTo(Math.hypot(1.5, 1.5, 1.5), 12);
    const fromOrigin = Math.hypot(3, 3, 1.5);
    expect(sphere.radius / fromOrigin).toBeLessThan(0.6);
    expect(modelSphereOf(new THREE.Box3())).toEqual({ centre: [0, 0, 0], radius: 0 });
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let i = 0; i < 200; i += 1) {
      const q = new THREE.Quaternion(rnd(), rnd(), rnd(), rnd()).normalize();
      const scale = new THREE.Vector3(0.2 + Math.abs(rnd()) * 3, 0.2 + Math.abs(rnd()) * 3, 0.2 + Math.abs(rnd()) * 3);
      const place = new THREE.Vector3(rnd() * 100, rnd() * 10, rnd() * 100);
      const c = copySphereCentre(CPU_SCALAR_OPS, [place.x, place.y, place.z], [q.x, q.y, q.z, q.w], [scale.x, scale.y, scale.z], sphere.centre);
      // The draw's placement (copy-rows-draw.ts): turn(q, p × scale) + place, here by three's own quaternion.
      const want = new THREE.Vector3(...sphere.centre).multiply(scale).applyQuaternion(q).add(place);
      expect(c[0]).toBeCloseTo(want.x, 9);
      expect(c[1]).toBeCloseTo(want.y, 9);
      expect(c[2]).toBeCloseTo(want.z, 9);
      // The pass's radius: the model's times the copy's largest scale; every placed corner lies inside it.
      const r = sphere.radius * Math.max(scale.x, scale.y, scale.z);
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const corner = new THREE.Vector3(x, y, z).multiply(scale).applyQuaternion(q).add(place);
        expect(corner.distanceTo(want)).toBeLessThanOrEqual(r + 1e-9);
      }
    }
  });
});

/** A set of `count` copies on a line, with one LOD group of `levels` levels and two meshes a level, plus a near-shadow mesh. */
function source(count: number, levels: number, near: boolean): CopyRowsSource {
  const meshes = [];
  for (let l = 0; l < levels; l += 1) for (let m = 0; m < 2; m += 1) meshes.push({ mesh: new THREE.Mesh(new THREE.BoxGeometry()), group: 0, level: l, near: false, staticAll: l === 0 });
  if (near) meshes.push({ mesh: new THREE.Mesh(new THREE.BoxGeometry()), group: 0, level: 0, near: true, staticAll: false });
  return {
    count,
    groups: [{ distances: Array.from({ length: levels }, (_, i) => i * 40), culls: false }],
    meshes,
    copiesVersion: 1,
    writeCopies: (target, at) => {
      for (let i = 0; i < count; i += 1) target.set([i, 0, 0, 0.5, 0, 0, 0, 1, 1, 1, 1, 0, 1, 0, 0, 1], (at + i) * 16);
      return null;
    },
    world: new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0.25, 0.5, -0.75],
    density: null,
    nearReach: near ? 30 : null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: () => true,
    released: () => undefined,
  };
}

function host(): CopyRowsHost {
  const alloc = new RangeAllocator(4096);
  const copies = new RangeAllocator(4096);
  const rows = new RangeAllocator(64);
  const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
  return {
    alloc: (n) => alloc.alloc(n),
    release: (b, n) => alloc.release(b, n),
    allocCopies: (n) => copies.alloc(n),
    releaseCopies: (b, n) => copies.release(b, n),
    takeRows: (n) => rows.alloc(n),
    giveRows: (at, n) => rows.release(at, n),
    matrices: new StorageBufferAttribute(new Float32Array(4096 * 16), 4),
    spheres: new StorageBufferAttribute(new Float32Array(4096 * 4), 4),
    visible: u32(4096),
    slots: u32(4096),
    lists: u32(1 + 4096 * 2),
    dirtyMatrices: () => undefined,
    zeroVisible: () => undefined,
  };
}

/** The table's selection data as the pass reads it: the data, where the headers and the lists' places start. */
function dataOf(table: CopyRowsTable): { d: Uint32Array; f: Float32Array; headers: number; outs: number } {
  const t = table as unknown as { data: StorageBufferAttribute; floats: StorageBufferAttribute; layoutAt: { headers: number; outs: number } };
  return { d: t.data.array as Uint32Array, f: t.floats.array as Float32Array, headers: t.layoutAt.headers, outs: t.layoutAt.outs };
}

/** The passes that pick, as the table runs them now. */
function kernelsOf(table: CopyRowsTable): { select: unknown; outputs: unknown; rows: unknown } {
  return (table as unknown as { passes: { kernels: ReturnType<typeof kernelsOf> } }).passes.kernels;
}

/** Where chunk `i` names its selection's header (absolute in the data). */
function headerOfChunk(table: CopyRowsTable, i: number): number {
  const { d, headers } = dataOf(table);
  return headers + d[i * 2]!;
}

describe('a set of copies as the table rows', () => {
  it('gives every list a place, its first mesh the compaction (the others share it), and writes the selection data', () => {
    const computes: unknown[] = [];
    const renderer = { compute: (n: unknown) => void computes.push(n) } as never;
    const h = host();
    const table = new CopyRowsTable(renderer, h, LAYOUT);
    const a = source(100, 3, true);
    const b = source(70, 2, false);
    expect(table.adopt(a)).toBe(true);
    expect(table.adopt(b)).toBe(true);
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    table.writeCopies();
    // Per list: its rows together, the first one the owner; near-shadow rows are drawn by shadow cameras only.
    expect(rows.map((r) => `${r.level}:${r.owner ? 'o' : 's'}${r.sharers}${r.otherOnly ? 'n' : ''}`)).toEqual(['0:o1', '0:s0', '1:o1', '1:s0', '2:o1', '2:s0', '-1:o0n', '0:o1', '0:s0', '1:o1', '1:s0']);
    expect(rows.every((r, i) => r.row === i)).toBe(true);
    // Each list has a range of its own (its copies' count), apart from the set's copies; the sets' copies were written.
    const bases = new Set(rows.map((r) => r.base));
    expect(bases.size).toBe(4 + 2);
    const copiesA = rows[0]!.copies;
    expect((h.matrices.array as Float32Array)[(copiesA + 7) * 16]).toBe(7);
    for (const r of rows) expect(r.base === copiesA).toBe(false);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    cam.updateMatrixWorld(true);
    view.set(cam);
    table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 16), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 16), 1) }, 0);
    expect(table.ran).toBe(true);
    expect(computes.length).toBe(1);
    // The data: a chunk per 64 copies (2 + 2), each naming its set's header; each set's headers, its level outputs after them.
    const { d: data, outs } = dataOf(table);
    const hA = headerOfChunk(table, 0);
    const hB = headerOfChunk(table, 2);
    expect([data[1], data[3], data[5], data[7]]).toEqual([0, 64, 0, 64]);
    expect(headerOfChunk(table, 1)).toBe(hA);
    expect(headerOfChunk(table, 3)).toBe(hB);
    const nearA = rows.find((r) => r.otherOnly)!.output.index;
    expect([...data.subarray(hA, hA + SELECTION_U32)]).toEqual([copiesA, 100, copiesA, 3, 0, 0, hA + SELECTION_U32, NO_OUTPUT, nearA, NO_OUTPUT, NO_OUTPUT, NO_OUTPUT, 0]);
    const levelsA = [0, 1, 2].map((l) => rows.find((r) => r.copies === copiesA && r.level === l)!.output.index);
    expect([...data.subarray(hA + SELECTION_U32, hA + SELECTION_U32 + 3)]).toEqual(levelsA);
    expect([...data.subarray(hB + SELECTION_U32, hB + SELECTION_U32 + 2)]).toEqual([0, 1].map((l) => rows.find((r) => r.copies !== copiesA && r.level === l)!.output.index));
    // Each list's place and capacity at its slot.
    for (const r of rows) expect([data[outs + r.output.index * 2], data[outs + r.output.index * 2 + 1]]).toEqual([r.base, r.output.cap]);
    // A set whose blocks pick one level each (not per copy): its blocks' levels after its level outputs, block-major.
    const levels = Int16Array.from([1, 0, -1]);
    (b as { blockLevels: () => Int16Array | null }).blockLevels = () => levels;
    rows.length = 0;
    table.list(rows as unknown[], () => true);
    table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 16), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 16), 1) }, 0);
    const d2 = dataOf(table).d;
    const hB2 = headerOfChunk(table, 2);
    const blocksAt = hB2 + SELECTION_U32 + 2;
    expect(d2[hB2 + 9]).toBe(blocksAt);
    expect([...d2.subarray(blocksAt, blocksAt + 3)]).toEqual([1, 0, 0]);
    // A set no longer shown gives its places back.
    (b as { shown: () => boolean }).shown = () => false;
    const before = rows.length;
    rows.length = 0;
    table.list(rows as unknown[], () => true);
    expect(rows.length).toBe(before - 4);
  });

  it('lists the same rows again without going through them while nothing asked of a set changed, and anew when it did', () => {
    const table = new CopyRowsTable({ compute: () => undefined } as never, host(), LAYOUT);
    const a = source(100, 2, true);
    const b = source(70, 2, false) as { drawn?: () => boolean; castsStatic?: () => boolean; shown: () => boolean } & CopyRowsSource;
    table.adopt(a);
    table.adopt(b);
    let late: THREE.Object3D | null = null;
    const list = (): { rows: CopyRow[]; statics: CopyRow[]; still: boolean } => {
      const rows: unknown[] = [];
      const statics: CopyRow[] = [];
      table.list(rows, (o) => o !== late, statics);
      return { rows: rows as CopyRow[], statics, still: table.held.still };
    };
    const first = list();
    expect(first.still).toBe(false);
    const again = list();
    expect(again.still).toBe(true);
    expect(again.rows).toEqual(first.rows);
    // A mesh drawn in the other pass now.
    late = first.rows[0]!.mesh;
    expect([list().still, first.rows[0]!.firstPass, list().still]).toEqual([false, false, true]);
    // Wanted by the static shadow map alone: its rows leave the list and are named apart, frame after frame.
    b.drawn = () => false;
    b.castsStatic = () => true;
    for (const still of [false, true]) {
      const s = list();
      expect([s.still, s.rows.length, s.statics.length]).toEqual([still, first.rows.length - 4, 2]);
      expect(s.statics.every((r) => r.row === -1 && r.staticAll)).toBe(true);
    }
    // Out of the scene (its places go), back, and let go of.
    b.shown = () => false;
    expect([list().still, list().rows.length]).toEqual([false, first.rows.length - 4]);
    b.shown = () => true;
    delete b.drawn;
    const back = list();
    expect([back.still, back.rows.length, back.rows.every((r, i) => r.row === i && r.base >= 0 && r.copies >= 0)]).toEqual([false, first.rows.length, true]);
    table.forget(b);
    expect([list().still, list().rows.length]).toEqual([false, first.rows.length - 4]);
  });

  it('asks the rows\' pass in turns while the passes stand, and every one again when they moved', () => {
    const table = new CopyRowsTable({ compute: () => undefined } as never, host(), LAYOUT);
    table.adopt(source(100, 4, false));
    let asked = 0;
    let late: THREE.Object3D | null = null;
    const list = (passes?: number): { rows: CopyRow[]; asked: number; still: boolean } => {
      const rows: unknown[] = [];
      asked = 0;
      table.list(rows, (o) => ((asked += 1), o !== late), [], passes);
      return { rows: rows as CopyRow[], asked, still: table.held.still };
    };
    const all = list(1).rows.length;
    expect(all).toBe(8);
    expect(list().asked).toBe(all);
    expect(list(1).asked).toBe(all);
    expect([list(1).asked, list(1).asked, list(1).asked, list(1).asked]).toEqual([2, 2, 2, 2]);
    // One that changed without a word is met in its turn; with one, at once.
    late = list(1).rows[5]!.mesh;
    let frames = 1;
    while (list(1).still && frames < 9) frames += 1;
    expect(frames).toBeLessThanOrEqual(4);
    late = null;
    expect([list(2).still, list(2).still]).toEqual([false, true]);
  });

  it('keeps each set\'s selection data at places of its own for its life: a still frame writes none, a set leaving rewrites only its own, a moved holder only its parameters, a freed place is used again', () => {
    const table = new CopyRowsTable({ compute: () => undefined, getArrayBufferAsync: () => new Promise(() => undefined) } as never, host(), LAYOUT);
    const srcs = [source(100, 3, true), source(70, 2, false), source(130, 2, false)];
    for (const src of srcs) table.adopt(src);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    let rows: CopyRow[] = [];
    const frame = (): { data: number; floats: number } => {
      rows = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 32), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 32), 1) }, 0);
      return table.diagnostics().selectionWrites;
    };
    type Places = { chunkAt: number; headAt: number; headN: number; floatAt: number; floatN: number };
    const place = (src: CopyRowsSource): Places => {
      const p = (table as unknown as { sets: Map<CopyRowsSource, Places> }).sets.get(src)!;
      return { chunkAt: p.chunkAt, headAt: p.headAt, headN: p.headN, floatAt: p.floatAt, floatN: p.floatN };
    };
    const snap = (): { d: Uint32Array; f: Float32Array } => {
      const { d, f } = dataOf(table);
      return { d: d.slice(), f: f.slice() };
    };
    const changedAt = (was: ArrayLike<number>, now: ArrayLike<number>): number[] => Array.from({ length: now.length }, (_, i) => i).filter((i) => was[i] !== now[i]);
    const first = frame();
    expect(first.data).toBeGreaterThan(0);
    expect(first.floats).toBeGreaterThan(0);
    // A still frame: nothing written.
    expect(frame()).toEqual({ data: 0, floats: 0 });
    // The slots of a set's lists (its rows share its copies' first place).
    const indexOf = (src: CopyRowsSource): number[] => {
      const copies = rows.find((x) => x.mesh === src.meshes[0]!.mesh)!.copies;
      return rows.filter((r) => r.copies === copies).map((r) => r.output.index);
    };
    const listsA = indexOf(srcs[0]!);
    const listsC = indexOf(srcs[2]!);
    // The middle set leaves (no longer shown): only its own chunks are written (they name no set now), no parameters.
    const b = place(srcs[1]!);
    let was = snap();
    (srcs[1] as { shown: () => boolean }).shown = () => false;
    const left = frame();
    expect(left.floats).toBe(0);
    expect(left.data).toBeGreaterThan(0);
    const at = changedAt(was.d, dataOf(table).d);
    expect(at.length).toBe(left.data);
    for (const i of at) expect(i >= b.chunkAt * 2 && i < (b.chunkAt + 2) * 2).toBe(true);
    // The others' chunks, headers and lists stay where they were.
    for (const src of [srcs[0]!, srcs[2]!]) expect(dataOf(table).d[place(src).chunkAt * 2]).toBe(place(src).headAt);
    expect([indexOf(srcs[0]!), indexOf(srcs[2]!)]).toEqual([listsA, listsC]);
    // Back again: at its own places.
    (srcs[1] as { shown: () => boolean }).shown = () => true;
    frame();
    expect(place(srcs[1]!)).toEqual(b);
    expect(frame()).toEqual({ data: 0, floats: 0 });
    // Its holder moved: only its parameters, at its own place.
    was = snap();
    srcs[2]!.world.makeTranslation(5, 0, 0);
    const moved = frame();
    expect(moved.data).toBe(0);
    expect(moved.floats).toBeGreaterThan(0);
    const c = place(srcs[2]!);
    for (const i of changedAt(was.f, dataOf(table).f)) expect(i >= c.floatAt && i < c.floatAt + c.floatN).toBe(true);
    // A set let go: a set of the same shape taken after it gets its places.
    table.forget(srcs[1]!);
    const d = source(70, 2, false);
    table.adopt(d);
    frame();
    expect(place(d)).toEqual(b);
  });

  it('runs its pick only while something it reads changes (a still view keeps the last lists once fades are done)', () => {
    const computes: unknown[] = [];
    // A renderer that runs nothing: the counts' read-back (once the view holds still) reads nothing back.
    const table = new CopyRowsTable({ compute: (n: unknown) => void computes.push(n), getArrayBufferAsync: () => new Promise(() => undefined) } as never, host(), LAYOUT);
    table.adopt(source(10, 2, false));
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    let now = 1000;
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now);
    const frame = (): void => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 8), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 8), 1) }, 0);
    };
    try {
      frame();
      now += 100;
      frame();
      expect(computes.length).toBe(2);
      now += 1000;
      frame();
      expect([computes.length, table.ran]).toEqual([2, true]);
      // The view moves: picked again.
      cam.position.x += 1;
      cam.updateMatrixWorld(true);
      view.set(cam);
      now += 33;
      frame();
      expect(computes.length).toBe(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('picks from the frame that finds the programs of its passes: asked for with the first set, and said to be coming until then', async () => {
    const r = Object.assign(computeTestRenderer(), { getArrayBufferAsync: () => new Promise(() => undefined) });
    const table = new CopyRowsTable(r as never, host(), LAYOUT);
    const buffers = { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 8), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 8), 1) };
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    const frame = (): [ran: boolean, coming: boolean, passes: number] => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, buffers, 0);
      return [table.ran, table.coming, r.ran.length];
    };
    expect(frame(), 'nothing to pick').toEqual([false, false, 0]);
    table.adopt(source(10, 2, false));
    expect(table.prepare(buffers)).toBe(false);
    await settled();
    expect(r.building, 'the pick, its outputs, its rows').toHaveLength(3);
    expect(frame()).toEqual([false, true, 0]);
    r.building.shift()!.done();
    await settled();
    expect(frame()).toEqual([false, true, 0]);
    await r.built();
    expect(frame()).toEqual([true, false, 1]);
    expect(r.building).toEqual([]);
  });

  it('takes ground cover\'s point sets as sets of their own: flagged for the cover\'s thinning, its numbers in the falloff\'s place, counted apart, written only where they changed', () => {
    const dirty: [number, number][] = [];
    const h = { ...host(), dirtyMatrices: (a: number, b: number) => void dirty.push([a, b]) };
    const table = new CopyRowsTable({ compute: () => undefined } as never, h, LAYOUT);
    const copies = source(10, 2, false);
    const cover: CopyRowsSource = { ...source(128, 1, false), cover: { full: 21, reach: 80, min: 0.1 }, copiesVersion: 1, writeCopies: (_t, _at, since) => (since === undefined ? null : [64, 128]) };
    table.adopt(copies);
    table.adopt(cover);
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    table.writeCopies();
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 16), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 16), 1) }, 0);
    const { d: data, f: floats } = dataOf(table);
    // Chunks: 1 of the copies, 2 of the cover's points, each naming its set's header (flags at 4, floats at 5).
    expect(data[headerOfChunk(table, 0) + 4]).toBe(0);
    expect(data[headerOfChunk(table, 1) + 4]).toBe(SELECT_COVER);
    const f = data[headerOfChunk(table, 1) + 5]!;
    expect([...floats.subarray(f + 22, f + 25)].map((v) => Math.round(v * 100) / 100)).toEqual([21, 80, 0.1]);
    // Then the model's sphere centre (its radius at 19).
    expect([floats[f + 19], ...floats.subarray(f + 25, f + 28)]).toEqual([1, 0.25, 0.5, -0.75]);
    expect(table.diagnostics()).toMatchObject({ sets: 1, copies: 10, rows: 4, lists: 2, cover: { sets: 1, copies: 128, rows: 2, lists: 1 } });
    // A changed point set: only its range written (and uploaded).
    dirty.length = 0;
    (cover as { copiesVersion: number }).copiesVersion = 2;
    table.list([], () => true);
    table.writeCopies();
    const at = rows.find((r) => r.output.cover)!.copies;
    expect(dirty).toEqual([[(at + 64) * 16, (at + 128) * 16]]);
  });

  it('hands a set\'s copies on to the set that takes its place: they stand where they were until its first write, and its places are given back then', () => {
    const room = 4096;
    const copies = new RangeAllocator(room);
    const given: [number, number][] = [];
    const h = { ...host(), allocCopies: (n: number) => copies.alloc(n), releaseCopies: (b: number, n: number) => (given.push([b, n]), copies.release(b, n)) };
    const m = h.matrices.array as Float32Array;
    const table = new CopyRowsTable({ compute: () => undefined } as never, h, LAYOUT);
    const writes: (number | undefined)[][] = [];
    // Each copy its set's number; the next size reads the ones before it where they stand.
    const sized = (count: number, tag: number): CopyRowsSource => ({
      ...source(count, 1, false),
      copiesVersion: tag,
      writeCopies: (t, at, since, before) => {
        writes.push([tag, since, before]);
        for (let i = 0; i < count; i += 1) t[(at + i) * 16] = before === undefined ? tag : t[(before + (i % 64)) * 16]! + 100;
        return null;
      },
    });
    const frame = (): number[] => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      return [...new Set(rows.map((r) => r.copies))];
    };
    const [a, b, c, d] = [sized(64, 1), sized(128, 2), sized(256, 3), sized(300, 4)];
    table.adopt(a);
    const [atA] = frame();
    table.adopt(b, a);
    // Its places are still held, and its own draws gone.
    expect([given.length, table.rowOf(a, a.meshes[0]!.mesh)]).toEqual([0, null]);
    const [atB] = frame();
    expect(writes).toEqual([[1, undefined, undefined], [2, undefined, atA]]);
    expect(given).toEqual([[atA, 64]]);
    expect([atB === atA, m[atB! * 16], m[(atB! + 127) * 16]]).toEqual([false, 101, 101]);
    // Taken twice before a frame lists it: the size in between, never written, hands on what it was handed.
    table.adopt(c, b);
    table.adopt(d, c);
    expect(given.length).toBe(1);
    frame();
    expect(writes[2]).toEqual([4, undefined, atB]);
    expect(given.slice(1)).toEqual([[atB, 128]]);
    // Let go before it was listed: both sizes' places go.
    const e = sized(320, 5);
    table.adopt(e, d);
    given.length = 0;
    table.forget(e);
    expect(given.map(([, n]) => n)).toEqual([300]);
    // Where both do not fit, the last size goes first and the copies are written anew.
    const f = sized(2500, 6);
    const g = sized(3000, 7);
    copies.limit = room;
    table.adopt(f);
    frame();
    table.adopt(g, f);
    writes.length = 0;
    expect(frame().length).toBe(1);
    expect(writes).toEqual([[7, undefined, undefined]]);
  });

  it('looks at the copies a set has in use, and again at more once it says so', () => {
    const table = new CopyRowsTable({ compute: () => undefined } as never, host(), LAYOUT);
    let used = 64;
    const cover: CopyRowsSource = { ...source(256, 1, false), cover: { full: 21, reach: 80, min: 0.1 }, get used() { return used; }, get changes() { return used; } };
    table.adopt(cover);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    const counted = (): number => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 16), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 16), 1) }, 0);
      return dataOf(table).d[headerOfChunk(table, 0) + 1]!;
    };
    expect(counted()).toBe(64);
    used = 192;
    expect(counted()).toBe(192);
  });

  it('clamps a level chain longer than a copy\'s state holds to its first levels, names it once, and masks the level it writes', () => {
    const renderer = { compute: () => undefined } as never;
    const told: Array<[string, number]> = [];
    const h = { ...host(), tooManyLevels: (src: CopyRowsSource, levels: number) => void told.push([src.name ?? '?', levels]) };
    const table = new CopyRowsTable(renderer, h, LAYOUT);
    const long = { ...source(10, COPY_STATE_LEVELS + 1, false), name: 'chain' };
    expect(table.adopt(long)).toBe(true);
    expect(told).toEqual([['chain', COPY_STATE_LEVELS + 1]]);
    // A chain that fits is not named.
    expect(table.adopt(source(10, COPY_STATE_LEVELS, false))).toBe(true);
    expect(told).toHaveLength(1);
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    // The long set's rows: its first levels only (two meshes a level), none past them.
    const longRows = rows.filter((r) => r.copies === rows[0]!.copies);
    expect(Math.max(...longRows.map((r) => r.level))).toBe(COPY_STATE_LEVELS - 1);
    expect(longRows).toHaveLength(2 * COPY_STATE_LEVELS);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 128), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 128), 1) }, 0);
    // Its selection header says 30 levels, so the pass picks no level past the state's bits.
    // The long set's one chunk names its header.
    expect(dataOf(table).d[headerOfChunk(table, 0) + 3]).toBe(COPY_STATE_LEVELS);
    // The state the pass writes: the level clamped to the selection's and masked to its bits, as `packCopyState`.
    const k = kernelsOf(table);
    const wgsl = computeWgsl(k.select);
    expect(wgsl).toMatch(/(\w+) = min\( \1, \( \w+ - 1u \) \);/);
    expect(wgsl).toMatch(/\( \( \w+ \+ 1u \) & 31u \) \| \( \w+ << 5u \)/);
    // Every level the state holds packs and unpacks without touching the other fields.
    for (let l = 0; l < COPY_STATE_LEVELS; l += 1) expect(unpackCopyState(packCopyState(l, COPY_STATE_LEVELS - 1, 7, 5))).toEqual({ level: l, left: COPY_STATE_LEVELS - 1, remaining: 7, gone: 5 });
  });

  it('builds its three compute passes (WGSL: atomic counters, the shared level steps, the frustum)', () => {
    const renderer = { compute: () => undefined } as never;
    const table = new CopyRowsTable(renderer, host(), LAYOUT);
    const rows: CopyRow[] = [];
    table.adopt(source(10, 2, true));
    table.list(rows as unknown[], () => true);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    table.run(view, rows.length, { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 8), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 8), 1) }, 0);
    const k = kernelsOf(table);
    const select = computeWgsl(k.select);
    expect(select).toMatch(/atomicAdd/);
    expect(select).toMatch(/workgroup_size\( 64/);
    // Dispatched by size for any number of lists and rows: no early return at a thread count baked into the pass
    // (a node made with a count returns past it, which held the lists' counts and rows' arguments to the first 64).
    for (const pass of [k.select, k.outputs, k.rows]) expect(computeWgsl(pass)).not.toMatch(/if \( instanceIndex >= /);
    // Within WebGPU's default of 8 storage buffers a stage (a device asks for more only where an adapter has them).
    const storages = (wgsl: string): number => (wgsl.match(/var<storage/g) ?? []).length;
    for (const pass of [k.select, k.outputs, k.rows]) expect(storages(computeWgsl(pass))).toBeLessThanOrEqual(8);
    // The table's own passes too, with every row kind on (boxes, the far field's depth): the copies' counts ride in its rows.
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const kernel = cullKernelsOf(occ);
    expect(storages(computeWgsl(kernel('late', pyramid, false, false, true, true, true).node))).toBeLessThanOrEqual(8);
    expect(storages(computeWgsl(kernel('early', null, false, false, true).node))).toBeLessThanOrEqual(8);
    occ.dispose();
    expect(computeWgsl(k.outputs)).toMatch(/atomicStore/);
    expect(computeWgsl(k.rows)).toMatch(/fn main/);
  });
});

describe('the lists\' counts as the diagnostics read them', () => {
  it('sums stored copies in view and their triangles by the level each list draws, ground cover apart, near-shadow lists only as listed', () => {
    const out = (key: string, front: number, back: number, rows: Array<[number, number]>, cover = false) => ({ key, cover, front, back, rows: rows.map(([level, triangles]) => ({ level, triangles })) });
    const r = tallyCopyCounts([
      out('tree/0', 10, 2, [[0, 900], [0, 100]]),
      out('tree/1', 40, 0, [[1, 360]]),
      out('tree/2', 200, 5, [[2, 120]]),
      out('rock/ungrouped', 3, 0, [[-1, 50]]),
      out('near/tree', 0, 7, [[-1, 900]]),
      out('cover/grass', 1000, 0, [[0, 12]], true),
    ]);
    expect(r.levels).toEqual([
      { inView: 13, triangles: 10 * 1000 + 3 * 50 },
      { inView: 40, triangles: 40 * 360 },
      { inView: 200, triangles: 200 * 120 },
    ]);
    expect(r.inView).toBe(253);
    expect(r.triangles).toBe(r.levels.reduce((n, l) => n + l.triangles, 0));
    expect(r.listed).toBe(10 + 2 + 40 + 200 + 5 + 3 + 7);
    expect(r).toMatchObject({ coverInView: 1000, coverTriangles: 12_000 });
    expect(tallyCopyCounts([])).toEqual({ inView: 0, listed: 0, triangles: 0, levels: [], coverInView: 0, coverTriangles: 0 });
  });
});

describe('CopyRowsTable.place steady-state skip and repopulation', () => {
  it('skips rewriting copies/stateAt on steady frames and repopulates after unplace, regrown, and growShares', () => {
    const table = new CopyRowsTable({ compute: () => undefined, getArrayBufferAsync: () => new Promise(() => undefined) } as never, host(), LAYOUT);
    const sharedWorld = new THREE.Matrix4();
    const sharedMeshes = [{ mesh: new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()), group: 0, level: 0, near: false, staticAll: true, local: new THREE.Matrix4(), bend: 0 }];
    const share: CopyRowsShare = { name: 'shared-prop', groups: [{ distances: [0, 30], culls: false }], meshes: sharedMeshes, world: sharedWorld };
    const own = source(12, 2, false);
    const s1: CopyRowsSource = { ...source(10, 2, false), groups: share.groups, meshes: share.meshes, share };
    const s2: CopyRowsSource = { ...source(120, 2, false), groups: share.groups, meshes: share.meshes, share };
    table.adopt(own);
    table.adopt(s1);

    const listFrame = (): CopyRow[] => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      return rows;
    };

    const first = listFrame();
    const ownRow = first.find((r) => r.mesh === own.meshes[0]!.mesh)!;
    const sharedRow = first.find((r) => r.mesh === share.meshes[0]!.mesh)!;
    expect(ownRow.copies).toBeGreaterThanOrEqual(0);
    expect(ownRow.stateAt).toBeGreaterThanOrEqual(0);
    expect(sharedRow.copies).toBeGreaterThanOrEqual(0);
    const ownCopies0 = ownRow.copies;
    const ownState0 = ownRow.stateAt;
    const sharedCopies0 = sharedRow.copies;

    // Steady frame: place() returns early without disturbing copies/stateAt.
    listFrame();
    expect(ownRow.copies).toBe(ownCopies0);
    expect(ownRow.stateAt).toBe(ownState0);
    expect(sharedRow.copies).toBe(sharedCopies0);

    // Unplace (hidden then shown again): copies/stateAt clear while hidden and repopulate when shown.
    (own as { shown: () => boolean }).shown = () => false;
    listFrame();
    expect(ownRow.copies).toBe(-1);
    expect(ownRow.stateAt).toBe(-1);
    (own as { shown: () => boolean }).shown = () => true;
    listFrame();
    expect(ownRow.copies).toBeGreaterThanOrEqual(0);
    expect(ownRow.stateAt).toBeGreaterThanOrEqual(0);

    // regrown() keeps valid placements intact across the next frame.
    const beforeRegrow = { copies: ownRow.copies, stateAt: ownRow.stateAt, sharedCopies: sharedRow.copies };
    table.regrown();
    listFrame();
    expect(ownRow.copies).toBe(beforeRegrow.copies);
    expect(ownRow.stateAt).toBe(beforeRegrow.stateAt);
    expect(sharedRow.copies).toBe(beforeRegrow.sharedCopies);

    // growShares() unplaces the share when a larger member joins, then place() repopulates all rows.
    table.adopt(s2);
    const afterGrow = listFrame();
    const grownSharedRow = afterGrow.find((r) => r.mesh === share.meshes[0]!.mesh)!;
    expect(grownSharedRow.copies).toBeGreaterThanOrEqual(0);
    expect(grownSharedRow.stateAt).toBeGreaterThanOrEqual(0);
  });

  it('skips rewriting active chunks when headAt is unchanged, rewrites after deactivation or layout growth, and refreshes numeric sig/kernel ids', () => {
    const renderer = { compute: vi.fn() } as never;
    const table = new CopyRowsTable(renderer, host(), LAYOUT);
    const src = source(10, 1, false);
    expect(table.adopt(src)).toBe(true);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    const buffers = { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 32), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 32), 1) };
    const rows: CopyRow[] = [];

    const tick = (tableGen = 0, tableUploaded = false): void => {
      rows.length = 0;
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, buffers, tableGen, tableUploaded);
    };

    tick(0, false);
    expect(dataOf(table).d[0]).toBeGreaterThan(0);
    expect(table.diagnostics().selectionWrites.data).toBeGreaterThan(0);
    // Steady frame: chunksWrittenHeadAt matches headAt so chunk pairs are skipped.
    tick(0, false);
    expect(table.diagnostics().selectionWrites.data).toBe(0);

    // Deactivate then reactivate: chunk header pointer is cleared and restored.
    (src as { shown: () => boolean }).shown = () => false;
    tick(0, false);
    (src as { shown: () => boolean }).shown = () => true;
    tick(0, false);
    expect(dataOf(table).d[0]).toBeGreaterThan(0);

    // Forcing data layout growth clears chunksWrittenHeadAt and rewrites active chunks.
    const big = source(128, 1, false);
    expect(table.adopt(big)).toBe(true);
    tick(0, false);
    expect(dataOf(table).d[0]).toBeGreaterThan(0);

    // A table made anew (its generation moved) is swapped into the passes as they are: nothing is built again.
    const { select } = kernelsOf(table);
    buffers.table = new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 64), 1);
    tick(1, false);
    expect(kernelsOf(table).select).toBe(select);
    table.dispose();
  });
});

describe('a set that says when its levels or its end changed, or when anything did', () => {
  /** What a set says: nothing, when its levels or its end changed, or when anything it answers may be another. */
  type Says = 'nothing' | 'levels' | 'all';

  /** `source` with its blocks' levels, its end, its vertices' reach and its share to set, and how often its levels were read and it was asked. */
  function told(count: number, says: Says, share?: CopyRowsShare) {
    const levels = new Int16Array(4);
    const now = { changes: 0, news: 0, reach: 1, reaches: 0, reads: 0, asks: 0, version: 1, shown: true, end: { perScale: 10, min: 5, max: 50, share: 0.1, fadeS: 0.5 } };
    const src: CopyRowsSource = {
      ...source(count, 2, false),
      ...(share !== undefined ? { share } : {}),
      get copiesVersion() {
        return now.version;
      },
      get end() {
        return now.end;
      },
      blockLevels: () => ((now.reads += 1), levels),
      vertexReach: () => ((now.reaches += 1), now.reach),
      shown: () => ((now.asks += 1), now.shown),
      ...(says === 'all' ? { told: now } : {}),
    };
    if (says !== 'nothing') Object.defineProperty(src, 'changes', { get: () => now.changes });
    return { src, levels, now };
  }
  function run(says: Says) {
    const table = new CopyRowsTable({ compute: () => undefined } as never, host(), LAYOUT);
    const shared = source(1, 2, false);
    const share: CopyRowsShare = { name: 'm', groups: shared.groups, meshes: shared.meshes, world: new THREE.Matrix4() };
    const sets = [told(70, says), told(130, says), told(40, says, share)];
    for (const x of sets) table.adopt(x.src);
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    const buffers = { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 64), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 64), 1) };
    const frame = (): void => {
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld(true);
      view.set(cam);
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, buffers, 0);
    };
    return { table, sets, cam, frame, share, add: (n: number, shares: boolean) => { const x = told(n, says, shares ? share : undefined); sets.push(x); table.adopt(x.src); return x; } };
  }

  it('is left alone while it says nothing, and has written what a set asked every frame has, whatever changes: levels, end, place, copies, zoom, tuning, reach, sets come, grown past the pools\' room and gone', () => {
    const a = run('levels');
    const b = run('nothing');
    const c = run('all');
    type Run = typeof a;
    type Told = Run['sets'][number];
    const count = (r: Run, what: 'reads' | 'asks' | 'reaches'): number => {
      const n = r.sets.reduce((sum, x) => sum + x.now[what], 0);
      for (const x of r.sets) x.now[what] = 0;
      return n;
    };
    const says = (x: Told, levels = false): void => {
      x.now.news += 1;
      if (levels) x.now.changes += 1;
    };
    const same = (what: string): void => {
      for (const r of [a, b, c]) r.frame();
      const db = dataOf(b.table);
      const m = (r: Run): ArrayLike<number> => (r.table as unknown as { host: CopyRowsHost }).host.matrices.array;
      for (const r of [a, c]) {
        const d = dataOf(r.table);
        expect([d.headers, d.outs], what).toEqual([db.headers, db.outs]);
        expect(d.d, what).toEqual(db.d);
        expect(d.f, what).toEqual(db.f);
        expect(m(r), what).toEqual(m(b));
      }
    };
    const both = (what: string, change: (r: Run) => void): void => {
      const before = Float32Array.from(dataOf(a.table).f), words = Uint32Array.from(dataOf(a.table).d);
      for (const r of [a, b, c]) change(r);
      same(what);
      const { d, f } = dataOf(a.table);
      expect(before.length !== f.length || words.length !== d.length || before.some((v, i) => v !== f[i]) || words.some((v, i) => v !== d[i]), `${what} wrote something`).toBe(true);
    };
    same('first');
    for (const r of [a, b, c]) for (const what of ['reads', 'asks', 'reaches'] as const) count(r, what);
    same('still');
    expect([count(a, 'reads'), count(b, 'reads') > 0, count(c, 'reads')]).toEqual([0, true, 0]);
    expect([count(a, 'asks'), count(c, 'asks')], 'one that tells everything is not even asked').toEqual([a.sets.length, 0]);
    expect([count(a, 'reaches'), count(c, 'reaches')], 'nor how far its vertices move').toEqual([a.sets.length, 0]);
    both('levels', (r) => { r.sets[1]!.levels[2] = 1; says(r.sets[1]!, true); });
    // Only the one that said so.
    for (const r of [a, c]) expect(r.sets.map((x) => x.now.reads > 0)).toEqual([false, true, false]);
    expect(c.sets.map((x) => x.now.asks)).toEqual([0, 1, 0]);
    both('end', (r) => { r.sets[0]!.now.end = { ...r.sets[0]!.now.end, max: 80 }; says(r.sets[0]!, true); });
    both('place', (r) => { r.sets[0]!.src.world.setPosition(3, 4, 5); says(r.sets[0]!); });
    both('a shared set\'s place', (r) => { r.sets[2]!.src.world.setPosition(-3, 0, 5); says(r.sets[2]!); });
    both('zoom', (r) => { r.cam.zoom = 2; });
    both('tuning', (r) => { r.sets[1]!.src.tuning.set({ bias: 1.5 }); says(r.sets[1]!); });
    both('reach grown', (r) => { r.sets[1]!.now.reach = 3; says(r.sets[1]!); });
    both('reach fallen', (r) => { r.sets[1]!.now.reach = 0.5; says(r.sets[1]!); });
    both('the reach of all of them, by the wind', (r) => { for (const x of r.sets) x.now.reach = 4; reachNews.count += 1; });
    both('a set come', (r) => { r.add(64, false); });
    both('a shared set come, its share grown', (r) => { r.add(200, true); });
    both('sets past the data\'s room', (r) => { for (let k = 0; k < 12; k += 1) r.add(65, k % 2 === 0); });
    both('one out of the scene, its levels changed there', (r) => { r.sets[1]!.now.shown = false; says(r.sets[1]!); r.frame(); r.sets[1]!.levels[0] = 1; says(r.sets[1]!, true); r.sets[1]!.src.world.setPosition(0, 0, 9); r.sets[1]!.now.shown = true; });
    both('one gone, another in its place', (r) => { r.table.forget(r.sets[0]!.src); r.sets.shift(); r.add(70, false).now.reach = 7; });
    // Copies written in place are the pools' alone (the selection data stays).
    for (const r of [a, b, c]) { r.sets[1]!.now.version += 1; says(r.sets[1]!); }
    same('copies');
    // No view for a frame, in which one changed; then a view again.
    for (const r of [a, b, c]) {
      r.sets[1]!.levels[1] = 2;
      r.sets[1]!.src.world.setPosition(2, 2, 2);
      says(r.sets[1]!, true);
      r.table.list([], () => true);
      r.table.writeCopies();
      r.table.run(new CullView(), 0, null as never, 0);
    }
    same('a view again');
    for (const r of [a, b, c]) r.table.dispose();
  });

  it('every group takes the vertices\' reach, whatever its place held before', () => {
    const table = new CopyRowsTable({ compute: () => undefined } as never, host(), LAYOUT);
    let reach = 8;
    const src: CopyRowsSource = { ...source(10, 1, false), groups: [{ distances: [0], culls: false }, { distances: [0], culls: false }], vertexReach: () => reach, changes: 0 };
    table.adopt(src);
    // Values of sets let go: larger than this one's reach, each another.
    const at = [20, SELECTION_F32 + 1 + 20];
    const reaches = (): number[] => at.map((i) => dataOf(table).f[i]!);
    dataOf(table).f[at[0]!] = 10;
    dataOf(table).f[at[1]!] = 14;
    const view = new CullView();
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    view.set(cam);
    const buffers = { table: new StorageBufferAttribute(new Uint32Array(LAYOUT.stride * 16), 1), args: new StorageBufferAttribute(new Uint32Array(LAYOUT.argsStride * 16), 1) };
    const frame = (): number[] => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      table.writeCopies();
      table.run(view, rows.length, buffers, 0);
      return reaches();
    };
    expect(frame()).toEqual([8, 8]);
    reach = 12;
    expect(frame()).toEqual([12, 12]);
    // A sway that breathes writes nothing; one fallen to under half does.
    reach = 7;
    expect(frame()).toEqual([12, 12]);
    reach = 5;
    expect(frame()).toEqual([5, 5]);
    table.dispose();
  });
});
