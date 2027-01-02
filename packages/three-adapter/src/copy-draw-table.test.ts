/**
 * Per-draw table for stored copies' rows: every per-row field mirrors the
 * table's state immediately (never waiting for a draw hook), two meshes of one
 * level in one material take distinct ranges in `rangeToRow`, static-only sets
 * keep static indirect argument sets clamped to `cap`, `mergedPath` picks
 * `first-instance` vs `per-row` from device capabilities and `?rowMerge=off`,
 * and both vertex and compute WGSL compile cleanly within WebGPU limits.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { StorageBufferAttribute } from 'three/webgpu';
import { describe, expect, it, vi } from 'vitest';

import { shellPageFlag } from '@thirdlight/shared';

import {
  assertArgInstanceCount,
  assertArgsWithinCap,
  COPY_DRAW_STRIDE,
  CopyDrawTable,
  NO_COPY_ROW,
  STATIC_ARGS_STRIDE,
} from './copy-draw-table';
import { CopyRowsTable, type CopyRow, type CopyRowsHost, type CopyRowsShare, type CopyRowsSource } from './copy-rows';
import { copySelectKernels } from './copy-rows-select';
import { COPY_ROW_KEY, COPY_ROW_TINT_KEY, COPY_ROWS_ATTRIBUTE, installCopyRows, rowsPlacement, type CopyRowDraw } from './copy-rows-draw';
import { COVER_DRAW_KEY, installCoverPlacement } from './cover-gpu';
import { LodTuning } from './lod-switch';
import { COPY_ROWS_LAYOUT as LAYOUT } from './occlusion-dispatches';
import { InstanceOcclusion } from './occlusion-instances';
import { rowMergeFromUrl, selectCopyMergedPath, type CopyMergedPath } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';
import { computeWgsl, litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { kernelsOf } from './two-pass-fixture';
import { EyeNodes } from './view-eyes';

function makeHost(initial = 4096): CopyRowsHost {
  const alloc = new RangeAllocator(initial);
  const copies = new RangeAllocator(initial);
  const rows = new RangeAllocator(64);
  const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
  return {
    alloc: (n) => alloc.alloc(n),
    release: (b, n) => alloc.release(b, n),
    allocCopies: (n) => copies.alloc(n),
    releaseCopies: (b, n) => copies.release(b, n),
    takeRows: (n) => rows.alloc(n),
    giveRows: (at, n) => rows.release(at, n),
    matrices: new StorageBufferAttribute(new Float32Array(initial * 16), 4),
    spheres: new StorageBufferAttribute(new Float32Array(initial * 4), 4),
    visible: u32(initial),
    slots: u32(initial),
    lists: u32(1 + initial * 2),
    dirtyMatrices: () => undefined,
    zeroVisible: () => undefined,
  };
}

function makeSource(opts: {
  count: number;
  levels?: number;
  meshesPerLevel?: number;
  material?: THREE.Material;
  local?: THREE.Matrix4;
  bend?: number;
  shrinkReach?: number;
  staticAll?: boolean;
  share?: CopyRowsShare | null;
  shown?: () => boolean;
  drawn?: () => boolean;
  castsStatic?: () => boolean;
}): CopyRowsSource {
  const levels = opts.levels ?? 1;
  const perLevel = opts.meshesPerLevel ?? 1;
  const mat = opts.material ?? new THREE.MeshStandardMaterial();
  const meshes = [];
  for (let l = 0; l < levels; l += 1) {
    for (let m = 0; m < perLevel; m += 1) {
      const geo = new THREE.BoxGeometry();
      const mesh = new THREE.Mesh(geo, mat);
      meshes.push({
        mesh,
        group: 0,
        level: l,
        near: false,
        staticAll: opts.staticAll ?? l === 0,
        ...(opts.local !== undefined ? { local: opts.local.clone() } : {}),
        ...(opts.bend !== undefined ? { bend: opts.bend } : {}),
        ...(opts.shrinkReach !== undefined ? { shrinkReach: opts.shrinkReach } : {}),
      });
    }
  }
  return {
    count: opts.count,
    groups: [{ distances: Array.from({ length: levels }, (_, i) => i * 40), culls: false }],
    meshes,
    copiesVersion: 1,
    writeCopies: (target, at) => {
      for (let i = 0; i < opts.count; i += 1) {
        target.set([i, 0, 0, 0.5, 0, 0, 0, 1, 1, 1, 1, 0, 1, 0, 0, 1], (at + i) * 16);
      }
      return null;
    },
    ...(opts.share !== undefined ? { share: opts.share } : {}),
    world: new THREE.Matrix4(),
    modelReach: 1,
    modelCentre: [0, 0, 0],
    density: null,
    nearReach: null,
    blockLevels: () => null,
    tuning: new LodTuning(),
    vertexReach: () => 0,
    shown: opts.shown ?? (() => true),
    ...(opts.drawn !== undefined ? { drawn: opts.drawn } : {}),
    ...(opts.castsStatic !== undefined ? { castsStatic: opts.castsStatic } : {}),
    released: () => undefined,
  };
}

function rendererWithFeature(hasFirstInstance: boolean) {
  const r = wgslRenderer();
  (r as unknown as { compute: () => void }).compute = () => undefined;
  (r as unknown as { backend: { device?: { features?: { has(name: string): boolean } } } }).backend.device = {
    features: { has: (name: string) => name === 'indirect-first-instance' && hasFirstInstance },
  };
  return r;
}

describe('per-draw table and range space', () => {
  it('mirrors all per-row fields immediately after 8 distinct changes without any draw hook', () => {
    const renderer = { compute: () => undefined } as never;
    const h = makeHost();
    const table = new CopyRowsTable(renderer, h, LAYOUT, undefined, 'first-instance');
    const initialLocal = new THREE.Matrix4().makeTranslation(1, 2, 3);
    let shown = true;
    let drawn = true;
    const src = makeSource({
      count: 16,
      levels: 2,
      local: initialLocal,
      bend: 0.4,
      shrinkReach: 18,
      shown: () => shown,
      drawn: () => drawn,
    });
    expect(table.adopt(src)).toBe(true);
    const listFrame = (): CopyRow[] => {
      const rows: CopyRow[] = [];
      table.list(rows as unknown[], () => true);
      return rows;
    };
    const assertMirrors = (r: CopyRow): void => {
      const e = table.drawTable.readRow(r.tableIndex);
      expect(e.listBase).toBe(Math.max(0, r.base));
      expect(e.cap).toBe(r.cap);
      expect(e.copiesFirst).toBe(Math.max(0, r.copies));
      expect(e.state).toBe(Math.max(0, r.stateAt));
      expect(e.output).toBe(Math.max(0, r.output.index));
      expect(e.level).toBe(r.level + 1);
      expect(e.bend).toBeCloseTo(r.bend, 6);
      expect(e.shrinkReach).toBeCloseTo(r.shrinkReach, 6);
      for (let i = 0; i < 16; i += 1) {
        expect(e.local[i]).toBeCloseTo(r.local.elements[i]!, 6);
      }
      expect(e.rangeStart).toBe(r.rangeStart);
    };

    // Change 1: initial listing allocates listBase, copiesFirst, state, output, rangeStart.
    const rows = listFrame();
    const r0 = table.rowOf(src, src.meshes[0]!.mesh)!;
    const r1 = table.rowOf(src, src.meshes[1]!.mesh)!;
    expect(rows).toHaveLength(2);
    assertMirrors(r0);
    assertMirrors(r1);
    expect(r0.base).toBeGreaterThanOrEqual(0);
    expect(r0.copies).toBeGreaterThanOrEqual(0);
    expect(r0.output.index).toBeGreaterThanOrEqual(0);

    // Change 2: local matrix updated.
    const movedLocal = new THREE.Matrix4().makeTranslation(4, 5, 6);
    table.setRowParams(r0, { local: movedLocal });
    assertMirrors(r0);

    // Change 3: bend updated.
    table.setRowParams(r0, { bend: 0.85 });
    assertMirrors(r0);

    // Change 4: shrinkReach updated.
    table.setRowParams(r0, { shrinkReach: 42.5 });
    assertMirrors(r0);

    // Change 5: what it draws of its geometry updated, in its own buffers and in its pool's.
    table.setRowParams(r0, { firstIndex: 12, indexCount: 6 });
    const own = table.drawTable.readStaticArgs(r0.tableIndex);
    const pooled = table.drawTable.readStaticArgs(r0.tableIndex, true);
    expect([own.first, own.count, own.baseVertex]).toEqual([12, 6, 0]);
    expect([pooled.first, pooled.count, pooled.baseVertex]).toEqual([r0.poolLease!.indexOffset + 12, 6, r0.poolLease!.baseVertex]);

    // Change 6: set hidden (unplaced) clears listBase, copiesFirst, state, output, range.
    shown = false;
    listFrame();
    assertMirrors(r0);
    expect(table.drawTable.readRow(r0.tableIndex).rangeStart).toBe(0);
    expect(table.drawTable.rangeOf(r0.tableIndex)).toBeNull();

    // Change 7: set shown again (re-placed) restores fields in the frame it returns.
    shown = true;
    listFrame();
    assertMirrors(r0);
    expect(r0.copies).toBeGreaterThanOrEqual(0);
    expect(r0.output.index).toBeGreaterThanOrEqual(0);

    // Change 8: drawn becomes false (unlisted) resets output slot to 0.
    drawn = false;
    listFrame();
    assertMirrors(r0);
    expect(table.drawTable.readRow(r0.tableIndex).output).toBe(0);

    table.dispose();
  });

  it('gives two meshes of one level in one material distinct ranges and maps every place in rangeToRow to its owner', () => {
    const renderer = { compute: () => undefined } as never;
    const table = new CopyRowsTable(renderer, makeHost(), LAYOUT, undefined, 'first-instance');
    const sharedMat = new THREE.MeshStandardMaterial();
    const src = makeSource({ count: 24, levels: 1, meshesPerLevel: 2, material: sharedMat });
    expect(table.adopt(src)).toBe(true);
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    expect(rows).toHaveLength(2);
    const [a, b] = rows as [CopyRow, CopyRow];

    // Both meshes share the same list (same output, base, cap) yet have distinct table rows and non-overlapping ranges.
    expect(a.base).toBe(b.base);
    expect(a.cap).toBe(b.cap);
    expect(a.tableIndex).not.toBe(b.tableIndex);
    expect(a.rangeStart + a.cap <= b.rangeStart || b.rangeStart + b.cap <= a.rangeStart).toBe(true);

    for (let i = 0; i < a.cap; i += 1) {
      expect(table.drawTable.rowAtPlace(a.rangeStart + i)).toBe(a.tableIndex);
    }
    for (let i = 0; i < b.cap; i += 1) {
      expect(table.drawTable.rowAtPlace(b.rangeStart + i)).toBe(b.tableIndex);
    }

    // Forgetting frees both row slots and clears rangeToRow entries to NO_COPY_ROW.
    const freedStart = a.rangeStart;
    const freedCap = a.cap;
    const freedIdx = a.tableIndex;
    const freedIdxB = b.tableIndex;
    table.forget(src);
    expect(a.tableIndex).toBe(-1);
    expect(b.tableIndex).toBe(-1);
    for (let i = 0; i < freedCap; i += 1) {
      expect(table.drawTable.rowAtPlace(freedStart + i)).toBe(NO_COPY_ROW);
    }
    // Re-adopting reuses a freed row slot instead of leaking table slots.
    const src2 = makeSource({ count: 12, levels: 1, meshesPerLevel: 1, material: sharedMat });
    table.adopt(src2);
    const nextRow = table.rowOf(src2, src2.meshes[0]!.mesh)!;
    expect(nextRow.tableIndex === freedIdx || nextRow.tableIndex === freedIdxB).toBe(true);

    table.dispose();
  });

  it('asserts argument instanceCount never exceeds row cap and gives static-only sets a static argument set', () => {
    expect(() => assertArgInstanceCount(10, 10)).not.toThrow();
    expect(() => assertArgInstanceCount(11, 10)).toThrow(/exceeds row cap/);
    const buf = new Uint32Array(15);
    buf[1] = 5;
    buf[6] = 10;
    buf[11] = 11;
    expect(() => assertArgsWithinCap(buf, 0, 15, 10)).toThrow(/exceeds row cap/);

    const dt = new CopyDrawTable({ compute: () => undefined } as never, 'first-instance');
    const idx = dt.allocRow();
    expect(() => dt.writeStaticArgs(idx, { cap: 8, firstIndex: 0, indexCount: 36, indexed: true, pooledFirst: 0, pooledBaseVertex: 0 }, 9, 0)).toThrow(/exceeds row cap/);
    dt.dispose();

    // Static-only set: drawn() === false, castsStatic() === true.
    const occ = new InstanceOcclusion(rendererWithFeature(true), { drawing: 0, firstPass: () => true });
    let castsStatic = true;
    const src = makeSource({
      count: 32,
      levels: 1,
      staticAll: true,
      drawn: () => false,
      castsStatic: () => castsStatic,
    });
    expect(occ.adoptCopies(src)).toBe(true);
    const camera = new THREE.PerspectiveCamera();
    camera.updateMatrixWorld(true);
    occ.update([], camera, undefined, null);

    const row = occ.copySets.rowOf(src, src.meshes[0]!.mesh)!;
    expect(row.row).toBe(-1); // Not in the frame's table.
    const geo = new THREE.InstancedBufferGeometry();
    const binding = { mode: 0, list: 0, row: null };
    occ.drawCopies(row, geo, 'static', binding);
    expect(geo.indirect).not.toBeNull();
    expect(geo.instanceCount).toBe(row.cap);
    const rawBuf = (geo.indirect as unknown as StorageBufferAttribute).array.buffer as ArrayBuffer;
    const sArgs = new Uint32Array(rawBuf, geo.indirectOffset as number, STATIC_ARGS_STRIDE);
    expect(sArgs[1]).toBe(row.cap);
    expect(sArgs[1]! <= row.cap).toBe(true);
    expect(sArgs[4]).toBe(row.rangeStart);

    // Non-static-casting and unplaced set has instanceCount = 0.
    castsStatic = false;
    const unplaced = makeSource({
      count: 16,
      levels: 1,
      staticAll: true,
      shown: () => false,
    });
    occ.adoptCopies(unplaced);
    occ.update([], camera, undefined, null);
    const uRow = occ.copySets.rowOf(unplaced, unplaced.meshes[0]!.mesh)!;
    const uGeo = new THREE.InstancedBufferGeometry();
    occ.drawCopies(uRow, uGeo, 'static', { mode: 0, list: 0, row: null });
    expect(uGeo.instanceCount).toBe(0);
    expect(uGeo.indirect).toBeNull();

    occ.dispose();
  });

  it('re-syncs cap and rangeToRow when a share grows', () => {
    const renderer = { compute: () => undefined } as never;
    const table = new CopyRowsTable(renderer, makeHost(), LAYOUT, undefined, 'first-instance');
    const sharedMesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    const share: CopyRowsShare = {
      groups: [{ distances: [0], culls: false }],
      meshes: [{ mesh: sharedMesh, group: 0, level: 0, near: false, staticAll: true }],
      world: new THREE.Matrix4(),
    };
    const s1 = makeSource({ count: 40, share });
    const s2 = makeSource({ count: 60, share });
    table.adopt(s1);
    const rows: CopyRow[] = [];
    table.list(rows as unknown[], () => true);
    const sr = table.sharedRowOf(share, sharedMesh)!;
    const cap1 = sr.cap;
    expect(table.drawTable.readRow(sr.tableIndex).cap).toBe(cap1);

    table.adopt(s2);
    rows.length = 0;
    table.list(rows as unknown[], () => true);
    expect(sr.cap).toBeGreaterThan(cap1);
    expect(table.drawTable.readRow(sr.tableIndex).cap).toBe(sr.cap);
    for (let i = 0; i < sr.cap; i += 1) {
      expect(table.drawTable.rowAtPlace(sr.rangeStart + i)).toBe(sr.tableIndex);
    }
    table.dispose();
  });
});

describe('mergedPath selection and page flag', () => {
  it('chooses first-instance only when the device has indirect-first-instance and rowMerge is not off', () => {
    expect(selectCopyMergedPath(true, true)).toBe('first-instance');
    expect(selectCopyMergedPath(true, false)).toBe('per-row');
    expect(selectCopyMergedPath(false, true)).toBe('per-row');
    expect(selectCopyMergedPath(false, false)).toBe('per-row');
    expect(rowMergeFromUrl('')).toBe(true);
    expect(rowMergeFromUrl('?rowMerge=off')).toBe(false);
    expect(rowMergeFromUrl('?rowMerge=0')).toBe(false);
    expect(shellPageFlag('rowMerge=off')).toEqual({ ok: true, name: 'rowMerge', value: 'off' });
    expect(shellPageFlag('rowMerge=bad').ok).toBe(false);

    const occWith = new InstanceOcclusion(rendererWithFeature(true), { drawing: 0, firstPass: () => true }, undefined, undefined, undefined, true);
    expect(occWith.mergedPath).toBe('first-instance');
    expect(occWith.diagnostics().copies.mergedPath).toBe('first-instance');
    occWith.dispose();

    const occOff = new InstanceOcclusion(rendererWithFeature(true), { drawing: 0, firstPass: () => true }, undefined, undefined, undefined, false);
    expect(occOff.mergedPath).toBe('per-row');
    expect(occOff.diagnostics().copies.mergedPath).toBe('per-row');
    occOff.dispose();

    const occNoFeat = new InstanceOcclusion(rendererWithFeature(false), { drawing: 0, firstPass: () => true }, undefined, undefined, undefined, true);
    expect(occNoFeat.mergedPath).toBe('per-row');
    expect(occNoFeat.diagnostics().copies.mergedPath).toBe('per-row');
    occNoFeat.dispose();
  });
});

describe('per-draw table WGSL', () => {
  function vertexWgslFor(path: CopyMergedPath): string {
    installCoverPlacement();
    installCopyRows();
    const renderer = wgslRenderer();
    const scene = litScene();
    const geo = new THREE.InstancedBufferGeometry();
    const box = new THREE.BoxGeometry();
    for (const [k, v] of Object.entries(box.attributes)) geo.setAttribute(k, v);
    geo.setIndex(box.index);
    geo.setAttribute(COPY_ROWS_ATTRIBUTE, box.getAttribute('position'));
    const mat = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh(geo, mat);
    const dummy = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE), 1);
    const dummyVec4 = new StorageBufferAttribute(new Float32Array(4), 4);
    const rowDraw: CopyRowDraw = {
      binding: { mode: 0, list: 0, row: null },
      local: new THREE.Matrix4(),
      bend: 1,
      mergedPath: path,
      pools: () => ({
        matrices: dummyVec4,
        slots: dummy,
        lists: dummy,
        visible: dummy,
        counts: dummy,
        draws: dummy,
        rangeToRow: dummy,
      }),
    };
    mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    mesh.userData[COPY_ROW_KEY] = rowDraw;
    scene.add(mesh);
    return wgslOf(renderer, scene, mesh);
  }

  it('builds both first-instance and per-row vertex shaders reading the per-draw table within 8 storage buffers', () => {
    const storages = (wgsl: string): number => (wgsl.match(/var<storage/g) ?? []).length;

    const merged = vertexWgslFor('first-instance');
    expect(merged).toMatch(/bitcast<f32>/);
    expect(merged).toContain('instanceIndex');
    expect(merged).toMatch(/\* 32u/);
    expect(storages(merged)).toBeLessThanOrEqual(8);

    const perRow = vertexWgslFor('per-row');
    expect(perRow).toMatch(/bitcast<f32>/);
    expect(perRow).toMatch(/\* 32u/);
    // Fewer storage bindings on per-row because it skips rangeToRow lookup.
    expect(storages(perRow)).toBeLessThan(storages(merged));
    expect(storages(perRow)).toBeLessThanOrEqual(8);
  });

  it('stores default and updated linear RGB tint in CopyDrawTable and emits tlCopyTint only on colour copy-row builds', () => {
    const table = new CopyDrawTable({ compute: () => undefined } as never, 'first-instance');
    const idx = table.allocRow();
    expect(table.readRow(idx).color).toEqual([1, 1, 1]);

    table.writeRow(idx, {
      listBase: 0,
      cap: 4,
      copiesFirst: 0,
      state: 0,
      output: 0,
      level: 1,
      local: new THREE.Matrix4().elements,
      bend: 1,
      shrinkReach: 0,
      firstIndex: 0,
      pooledFirst: 0,
      pooledBaseVertex: 0,
      indexCount: 6,
      indexed: true,
      placed: true,
      staticAll: true,
    });
    expect(table.readRow(idx).color).toEqual([1, 1, 1]);

    table.writeRow(idx, {
      listBase: 0,
      cap: 4,
      copiesFirst: 0,
      state: 0,
      output: 0,
      level: 1,
      local: new THREE.Matrix4().elements,
      bend: 1,
      shrinkReach: 0,
      color: [0.25, 0.5, 0.75],
      firstIndex: 0,
      pooledFirst: 0,
      pooledBaseVertex: 0,
      indexCount: 6,
      indexed: true,
      placed: true,
      staticAll: true,
    });
    expect(table.readRow(idx).color[0]).toBeCloseTo(0.25, 6);
    expect(table.readRow(idx).color[1]).toBeCloseTo(0.5, 6);
    expect(table.readRow(idx).color[2]).toBeCloseTo(0.75, 6);

    table.draws.clearUpdateRanges();
    table.flush();
    table.draws.clearUpdateRanges();
    table.writeRowColor(idx, 0.25, 0.75, 0.75);
    table.flush();
    expect(table.draws.updateRanges).toHaveLength(1);
    expect(table.draws.updateRanges[0]!.count).toBe(1);
    expect(table.readRow(idx).color[1]).toBeCloseTo(0.75, 6);

    table.freeRow(idx);
    expect(table.readRow(idx).color).toEqual([1, 1, 1]);
    table.dispose();

    // Verify WGSL output: only white merged clone copy-row colour builds emit tlCopyTint (never unmerged rows, shadows, or plain meshes).
    installCoverPlacement();
    installCopyRows();
    const renderer = wgslRenderer();
    const scene = litScene();
    const box = new THREE.BoxGeometry();
    const geo = new THREE.InstancedBufferGeometry();
    for (const [k, v] of Object.entries(box.attributes)) geo.setAttribute(k, v);
    geo.setIndex(box.index);
    geo.setAttribute(COPY_ROWS_ATTRIBUTE, box.getAttribute('position'));
    const dummy = new StorageBufferAttribute(new Uint32Array(COPY_DRAW_STRIDE), 1);
    const dummyVec4 = new StorageBufferAttribute(new Float32Array(4), 4);
    const rowDraw: CopyRowDraw = {
      binding: { mode: 0, list: 0, row: null },
      local: new THREE.Matrix4(),
      bend: 1,
      mergedPath: 'first-instance',
      pools: () => ({
        matrices: dummyVec4,
        slots: dummy,
        lists: dummy,
        visible: dummy,
        counts: dummy,
        draws: dummy,
        rangeToRow: dummy,
      }),
    };
    const unmergedMat = new THREE.MeshStandardMaterial({ color: 0xcc2222 });
    const unmergedMesh = new THREE.Mesh(geo, unmergedMat);
    unmergedMesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    unmergedMesh.userData[COPY_ROW_KEY] = rowDraw;
    scene.add(unmergedMesh);
    expect(wgslOf(renderer, scene, unmergedMesh)).not.toContain('tlCopyTint');

    const mergedMat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    mergedMat.userData[COPY_ROW_TINT_KEY] = true;
    const mergedMesh = new THREE.Mesh(geo, mergedMat);
    mergedMesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    mergedMesh.userData[COPY_ROW_KEY] = rowDraw;
    scene.add(mergedMesh);
    expect(wgslOf(renderer, scene, mergedMesh)).toContain('tlCopyTint');

    const shadowMat = new THREE.MeshStandardMaterial();
    shadowMat.userData[COPY_ROW_TINT_KEY] = true;
    (shadowMat as unknown as { isShadowPassMaterial?: boolean }).isShadowPassMaterial = true;
    const shadowMesh = new THREE.Mesh(geo, shadowMat);
    shadowMesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    shadowMesh.userData[COPY_ROW_KEY] = rowDraw;
    scene.add(shadowMesh);
    expect(wgslOf(renderer, scene, shadowMesh)).not.toContain('tlCopyTint');

    const plainMesh = new THREE.Mesh(box, new THREE.MeshStandardMaterial());
    scene.add(plainMesh);
    expect(wgslOf(renderer, scene, plainMesh)).not.toContain('tlCopyTint');

    // End-to-end check with InstanceOcclusion + CopyMergedDraws: the red row's own mesh omits tlCopyTint while its white merged clone includes it.
    const occRenderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(occRenderer, { drawing: 1, firstPass: () => true }, undefined, undefined, undefined, true);
    const redMat = new THREE.MeshStandardMaterial({ color: 0xdd3311 });
    const ownRowMesh = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(box, redMat);
    const src = makeSource({ count: 2, levels: 1, meshesPerLevel: 1, material: redMat });
    src.meshes[0]!.mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    occ.adoptCopies(src);
    const cam = new THREE.PerspectiveCamera();
    cam.updateMatrixWorld(true);
    occ.update([], cam, undefined, null);
    const group = occ.mergedDraws.groupOfObject(src.meshes[0]!.mesh)!;
    expect(group.keyParts.colorMerged).toBe(true);
    const row = occ.copySets.rowOf(src, src.meshes[0]!.mesh)!;
    expect((occ as unknown as { copyRows: { drawTable: CopyDrawTable } }).copyRows.drawTable.readRow(row.tableIndex).color[0]).toBeCloseTo(redMat.color.r, 5);
    expect(group.material.userData[COPY_ROW_TINT_KEY]).toBe(true);
    expect((group.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xffffff);
    ownRowMesh.geometry = geo;
    ownRowMesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    ownRowMesh.userData[COPY_ROW_KEY] = { ...rowDraw, binding: { mode: 0, list: 0, row } };
    scene.add(ownRowMesh);
    scene.add(group.mesh);
    expect(wgslOf(renderer, scene, ownRowMesh)).not.toContain('tlCopyTint');
    expect(wgslOf(renderer, scene, group.mesh)).toContain('tlCopyTint');
    occ.dispose();
  });

  it('builds rows, early and late compute WGSL with clamped instance counts, baseVertex and firstInstance', () => {
    const renderer = rendererWithFeature(true);
    const occ = new InstanceOcclusion(renderer, { drawing: 0, firstPass: () => true });
    const src = makeSource({ count: 16, levels: 1, meshesPerLevel: 2 });
    occ.adoptCopies(src);
    const camera = new THREE.PerspectiveCamera();
    camera.updateMatrixWorld(true);
    occ.update([], camera, undefined, null);

    const kernel = kernelsOf(occ);
    const early = computeWgsl(kernel('early', null, false, false, true).node);
    expect(early).toMatch(/min\( \w+, \w+ \)/);
    const storages = (wgsl: string): number => (wgsl.match(/var<storage/g) ?? []).length;
    expect(storages(early)).toBeLessThanOrEqual(8);

    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const late = computeWgsl(kernel('late', pyramid, false, false, true, true, true).node);
    expect(late).toMatch(/min\( \w+, \w+ \)/);
    expect(storages(late)).toBeLessThanOrEqual(8);

    const h = makeHost();
    const u32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Uint32Array(n), 1);
    const f32 = (n: number): StorageBufferAttribute => new StorageBufferAttribute(new Float32Array(n), 1);
    const sel = copySelectKernels(
      { matrices: h.matrices, spheres: h.spheres, visible: h.visible, slots: h.slots, data: u32(64), floats: f32(64), tally: u32(16), counts: u32(16), table: u32(LAYOUT.stride * 16), args: u32(LAYOUT.argsStride * 16) },
      {
        eyes: new EyeNodes(),
        planes: TSL.uniformArray(Array.from({ length: 24 }, () => new THREE.Vector4())),
        fadeStep: TSL.uniform(0, 'uint'),
        now: TSL.uniform(0),
        thinBand: TSL.uniform(0),
        rowCount: TSL.uniform(1, 'uint'),
        chunkCount: TSL.uniform(1, 'uint'),
        headersAt: TSL.uniform(0, 'uint'),
        outsAt: TSL.uniform(0, 'uint'),
        outputCount: TSL.uniform(1, 'uint'),
      },
      LAYOUT,
    );
    const rowsWgsl = computeWgsl(sel.rows);
    expect(rowsWgsl).toMatch(/min\( \w+, \w+ \)/);
    expect(storages(rowsWgsl)).toBeLessThanOrEqual(8);

    occ.dispose();
  });

  it('skips rangeToRow allocation on per-row and keeps draws buffer clean on steady frames', () => {
    const renderer = { compute: () => undefined } as never;
    const perRow = new CopyRowsTable(renderer, makeHost(8192), LAYOUT, undefined, 'per-row');
    const srcPerRow = makeSource({ count: 256, levels: 2, meshesPerLevel: 2 });
    expect(perRow.adopt(srcPerRow)).toBe(true);
    const rowsA: CopyRow[] = [];
    perRow.list(rowsA as unknown[], () => true);
    expect(perRow.drawTable.rangeToRow.count).toBe(4);
    expect(perRow.drawTable.rangeToRow.array.byteLength).toBe(16);

    const firstInst = new CopyRowsTable(renderer, makeHost(8192), LAYOUT, undefined, 'first-instance');
    const src = makeSource({ count: 32, levels: 2, meshesPerLevel: 2 });
    expect(firstInst.adopt(src)).toBe(true);
    const rows: CopyRow[] = [];
    firstInst.list(rows as unknown[], () => true);
    const drawsAttr = firstInst.drawTable.draws;
    const staticAttr = firstInst.drawTable.staticArgs;
    const rangeAttr = firstInst.drawTable.rangeToRow;
    drawsAttr.clearUpdateRanges();
    staticAttr.clearUpdateRanges();
    rangeAttr.clearUpdateRanges();
    const dv = drawsAttr.version;
    const sv = staticAttr.version;
    const rv = rangeAttr.version;

    // A steady frame must not rewrite output slots (slot -> 0 -> slot) or trigger GPU buffer uploads.
    rows.length = 0;
    firstInst.list(rows as unknown[], () => true);
    expect(drawsAttr.version).toBe(dv);
    expect(staticAttr.version).toBe(sv);
    expect(rangeAttr.version).toBe(rv);
    expect(drawsAttr.updateRanges).toHaveLength(0);
    expect(staticAttr.updateRanges).toHaveLength(0);
    expect(rangeAttr.updateRanges).toHaveLength(0);

    // Dirty-tracking skips writeRow completely on steady frames, then writes immediately on setRowParams.
    const writeSpy = vi.spyOn(firstInst.drawTable, 'writeRow');
    rows.length = 0;
    firstInst.list(rows as unknown[], () => true);
    expect(writeSpy).toHaveBeenCalledTimes(0);
    firstInst.setRowParams(rows[0]!, { bend: 0.42 });
    expect(writeSpy).toHaveBeenCalledTimes(1);
    expect(firstInst.drawTable.readRow(rows[0]!.tableIndex).bend).toBeCloseTo(0.42, 6);

    perRow.dispose();
    firstInst.dispose();
  });

  it('sends what was written to buffers that are made, without a draw asking', () => {
    const made = new Set<unknown>();
    const sent: unknown[] = [];
    const renderer = { _attributes: { has: (a: unknown) => made.has(a), update: (a: unknown) => void sent.push(a), delete: () => null } };
    const dt = new CopyDrawTable(renderer as never, 'first-instance');
    const row = dt.allocRow();
    const entry = {
      listBase: 0,
      cap: 32,
      copiesFirst: 0,
      state: 0,
      output: 0,
      level: 0,
      bend: 1,
      shrinkReach: 0,
      local: new THREE.Matrix4().elements,
      firstIndex: 0,
      pooledFirst: 0,
      pooledBaseVertex: 0,
      indexed: true,
      placed: true,
      staticAll: true,
      indexCount: 3,
    };
    dt.writeRow(row, entry);
    dt.flush();
    // Never drawn: their first draw makes them, whole, and no range waits for it.
    expect(sent).toEqual([]);
    expect([dt.draws, dt.rangeToRow, dt.staticArgs].map((a) => a.updateRanges.length)).toEqual([0, 0, 0]);

    for (const a of [dt.draws, dt.rangeToRow, dt.staticArgs]) made.add(a);
    dt.writeRow(row, { ...entry, copiesFirst: 40 });
    dt.flush();
    expect(sent).toEqual([dt.draws]);
    sent.length = 0;
    dt.flush();
    expect(sent).toEqual([]);

    dt.freeRow(row);
    dt.flush();
    expect(sent).toEqual([dt.draws, dt.rangeToRow, dt.staticArgs]);
    dt.dispose();
  });

  it('defers releasing replaced storage buffers until retireOldBuffers or dispose runs', () => {
    const renderer = wgslRenderer();
    const deleted: unknown[] = [];
    (renderer as unknown as { _attributes: { delete(attr: unknown): boolean } })._attributes = {
      delete(attr: unknown): boolean {
        deleted.push(attr);
        return true;
      },
    };
    const dt = new CopyDrawTable(renderer, 'first-instance');
    const oldDraws = dt.draws;
    const oldStatic = dt.staticArgs;
    const oldRange = dt.rangeToRow;

    // Grow rows past initial capacity (64) and grow rangeToRow past initial places (1024).
    for (let i = 0; i < 65; i += 1) {
      const idx = dt.allocRow();
      dt.writeRow(idx, {
        listBase: 0,
        cap: 32,
        copiesFirst: 0,
        state: 0,
        output: 0,
        level: 0,
        bend: 1,
        shrinkReach: 0,
        local: new THREE.Matrix4().elements,
        firstIndex: 0,
        pooledFirst: 0,
        pooledBaseVertex: 0,
        indexed: true,
        placed: true,
        staticAll: false,
        indexCount: 3,
      });
    }
    expect(dt.draws).not.toBe(oldDraws);
    expect(dt.staticArgs).not.toBe(oldStatic);
    expect(dt.rangeToRow).not.toBe(oldRange);
    expect(deleted).toHaveLength(0);

    dt.retireOldBuffers();
    expect(deleted).toContain(oldDraws);
    expect(deleted).toContain(oldStatic);
    expect(deleted).toContain(oldRange);
    const countAfterRetire = deleted.length;

    // Calling retireOldBuffers again is a no-op.
    dt.retireOldBuffers();
    expect(deleted).toHaveLength(countAfterRetire);

    // Growing again and calling dispose releases both the newly retired buffers and the live buffers.
    const midDraws = dt.draws;
    const midStatic = dt.staticArgs;
    const midRange = dt.rangeToRow;
    for (let i = 0; i < 64; i += 1) {
      const idx = dt.allocRow();
      dt.writeRow(idx, {
        listBase: 0,
        cap: 32,
        copiesFirst: 0,
        state: 0,
        output: 0,
        level: 0,
        bend: 1,
        shrinkReach: 0,
        local: new THREE.Matrix4().elements,
        firstIndex: 0,
        pooledFirst: 0,
        pooledBaseVertex: 0,
        indexed: true,
        placed: true,
        staticAll: false,
        indexCount: 3,
      });
    }
    expect(dt.draws).not.toBe(midDraws);
    dt.dispose();
    expect(deleted).toContain(midDraws);
    expect(deleted).toContain(midStatic);
    expect(deleted).toContain(midRange);
    expect(deleted).toContain(dt.draws);
    expect(deleted).toContain(dt.staticArgs);
    expect(deleted).toContain(dt.rangeToRow);
  });
});
