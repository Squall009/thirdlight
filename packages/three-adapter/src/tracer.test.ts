/**
 * The tracer against brute force, per geometry kind: every ray's nearest hit
 * is also found by testing it against every cell box, terrain triangle,
 * architecture box or model triangle on its own, and the tracer's distance,
 * normal and address must agree. Real engine data feeds it (a grid of cells, a
 * `TerrainField` over its tiles, architecture's own colliders, bricks built
 * from a mesh as an import builds them).
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { buildDistanceBrickSet, buildDistanceBricks, decodeDistanceBricks, encodeDistanceBricks, type ModelGeometryPrimitive } from '@thirdlight/project-model';

import type { CacheLight } from './surface-changes';
import { lightFrameCpu } from './surface-light-cpu';
import { SHADOW_TRACE } from './surface-light-pass';
import { EXACT_TRACE, rayTriangle, traceRayCpu, sceneView, unpackUnorm2, type TraceHit, type V3 } from './tracer-cpu';
import { traceModelInstancesOf } from './tracer-sources';
import { CellGrid, traceCells } from './trace-cells-fixture';
import { TRACE_ARCH, TRACE_BLOCKS, TRACE_BRICKS, TRACE_MISS, TRACE_RESUMES, TRACE_TERRAIN, TRACE_UNFINISHED, invertAffine, packTraceScene, worldToLocalOf, type TraceSceneSource } from './tracer-scene';

function unit(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
}

/** Trace, re-tracing from where an unfinished ray stopped (what a caller does over passes). */
function traceToEnd(src: TraceSceneSource, o: V3, d: V3, tmax: number): { hit: TraceHit; passes: number } {
  const s = sceneView(packTraceScene(src));
  let tmin = 0;
  for (let passes = 1; passes < 64; passes += 1) {
    const hit = traceRayCpu(s, o, d, tmin, tmax, { ...EXACT_TRACE, resumes: 0 });
    if (hit.kind !== TRACE_UNFINISHED) return { hit, passes };
    expect(hit.t).toBeGreaterThan(tmin);
    tmin = hit.t;
  }
  throw new Error('never finished');
}

/** Slab test of a box; the entry distance and its face normal. */
function rayBox(o: V3, d: V3, lo: V3, hi: V3, tmax: number): { t: number; n: V3 } | null {
  let t0 = 0;
  let t1 = tmax;
  let n: V3 = [0, 0, 0];
  for (let k = 0; k < 3; k += 1) {
    const inv = 1 / d[k]!;
    const a = (lo[k]! - o[k]!) * inv;
    const b = (hi[k]! - o[k]!) * inv;
    const near = Math.min(a, b);
    if (near > t0) {
      t0 = near;
      n = [0, 0, 0];
      n[k] = d[k]! > 0 ? -1 : 1;
    }
    t1 = Math.min(t1, Math.max(a, b));
  }
  // A ray starting inside the box meets it where it starts.
  return t0 < t1 ? { t: t0, n } : null;
}

describe('tracer: cell grids', () => {
  const cellSize: V3 = [1, 0.5, 1];
  const origin: V3 = [-10.5, 2, 4.25];
  function layer(seed: number, min: V3, max: V3, fill: number): { grid: CellGrid; cells: V3[] } {
    const grid = new CellGrid({ cellSize, bounds: { min, max } });
    const r = mulberry32(seed);
    const cells: V3[] = [];
    for (let y = min[1]; y < max[1]; y += 1) {
      for (let z = min[2]; z < max[2]; z += 1) {
        for (let x = min[0]; x < max[0]; x += 1) {
          const v = r();
          if (v < fill) {
            grid.set(x, y, z, { block: 'rock' });
            cells.push([x, y, z]);
          }
        }
      }
    }
    return { grid, cells };
  }
  function brute(cells: V3[], o: V3, d: V3, tmax: number): { t: number; n: V3; cell: V3 } | null {
    let best: { t: number; n: V3; cell: V3 } | null = null;
    for (const c of cells) {
      const lo: V3 = [origin[0] + c[0] * cellSize[0], origin[1] + c[1] * cellSize[1], origin[2] + c[2] * cellSize[2]];
      const hi: V3 = [lo[0] + cellSize[0], lo[1] + cellSize[1], lo[2] + cellSize[2]];
      const h = rayBox(o, d, lo, hi, tmax);
      if (h !== null && (best === null || h.t < best.t)) best = { ...h, cell: c };
    }
    return best;
  }

  it('meets the nearest opaque cell, with its face and cell', () => {
    const min: V3 = [-6, -2, -5];
    const max: V3 = [30, 20, 26];
    const { grid, cells } = layer(7, min, max, 0.03);
    const src: TraceSceneSource = { blocks: [traceCells(grid, origin)] };
    const r = mulberry32(11);
    let hits = 0;
    for (let i = 0; i < 400; i += 1) {
      const o: V3 = [origin[0] + (r() * 44 - 8), origin[1] + r() * 12 - 1, origin[2] + r() * 40 - 8];
      const d = unit([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
      const ref = brute(cells, o, d, 200);
      const { hit } = traceToEnd(src, o, d, 200);
      if (ref === null) {
        expect(hit.kind).toBe(TRACE_MISS);
        continue;
      }
      hits += 1;
      expect(hit.kind).toBe(TRACE_BLOCKS);
      expect(hit.t).toBeCloseTo(ref.t, 4);
      if (ref.t > 0) expect(hit.normal.map((v) => Math.round(v))).toEqual(ref.n.map((v) => v + 0));
      const D = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
      const [x, y, z] = [ref.cell[0] - min[0], ref.cell[1] - min[1], ref.cell[2] - min[2]];
      expect(hit.a0).toBe((y * D[2]! + z) * D[0]! + x);
      const [fu, fv] = unpackUnorm2(hit.a1);
      expect(fu).toBeGreaterThanOrEqual(0);
      expect(fv).toBeLessThanOrEqual(1);
    }
    expect(hits).toBeGreaterThan(100);
  });

  it('steps empty chunks and sub-blocks whole across a large layer, and resumes rays that run out of steps', () => {
    // 512 cells wide, nearly empty: a ray across it crosses ~30 chunks but few cells.
    const min: V3 = [0, 0, 0];
    const max: V3 = [512, 32, 512];
    const grid = new CellGrid({ cellSize, bounds: { min, max } });
    const cells: V3[] = [];
    for (const c of [[500, 3, 497], [260, 10, 255], [3, 2, 7]] as V3[]) {
      grid.set(c[0], c[1], c[2], { block: 'rock' });
      cells.push(c);
    }
    // A band of chunks with one far cell each: every chunk is occupied, but the ray's sub-blocks are empty.
    for (let x = 16; x < 496; x += 16) {
      grid.set(x + 15, 31, 0, { block: 'rock' });
      cells.push([x + 15, 31, 0]);
    }
    // A band with a cell in every sub-block along the ray (none on its row) forces cell steps.
    for (let x = 16; x < 496; x += 4) {
      grid.set(x, 28, 3, { block: 'rock' });
      cells.push([x, 28, 3]);
    }
    const src: TraceSceneSource = { blocks: [traceCells(grid, origin)] };
    const target: V3 = [origin[0] + 500.5, origin[1] + 3.5 * 0.5, origin[2] + 497.5];
    const o: V3 = [origin[0] + 3.5, origin[1] + 8, origin[2] + 3.5];
    const d = unit([target[0] - o[0], target[1] - o[1], target[2] - o[2]]);
    const ref = brute(cells, o, d, 2000)!;
    const { hit, passes } = traceToEnd(src, o, d, 2000);
    expect(hit.kind).toBe(TRACE_BLOCKS);
    expect(hit.t).toBeCloseTo(ref.t, 3);
    expect(passes).toBe(1);
    // Past the sparse band in one pass; along the dense band every sub-block's cells are walked: more than one pass's budget.
    const o1: V3 = [origin[0] + 16.2, origin[1] + 10.25, origin[2] + 8.5];
    const sparse = traceToEnd(src, o1, unit([1, 0.00001, 0.00001]), 2000);
    expect(brute(cells, o1, unit([1, 0.00001, 0.00001]), 2000)).toBeNull();
    expect(sparse.hit.kind).toBe(TRACE_MISS);
    expect(sparse.passes).toBe(1);
    const o2: V3 = [origin[0] + 16.2, origin[1] + 15.25, origin[2] + 0.5];
    const d2 = unit([1, 0.00001, 0.00001]);
    const ref2 = brute(cells, o2, d2, 2000);
    const run = traceToEnd(src, o2, d2, 2000);
    expect(ref2).toBeNull();
    expect(run.hit.kind).toBe(TRACE_MISS);
    expect(run.passes).toBeGreaterThan(1);
    // Within one call the tracer resumes it itself, to the same answer.
    const resumed = traceRayCpu(sceneView(packTraceScene(src)), o2, d2, 0, 2000);
    expect(run.passes).toBeLessThanOrEqual(1 + TRACE_RESUMES);
    expect(resumed.kind).toBe(TRACE_MISS);
  });
});

/** A closed mesh: a box with a sphere on it (sharp edges and a smooth curve). */
function boxAndSphere(): { positions: V3[]; triangles: V3[] } {
  const positions: V3[] = [];
  const triangles: V3[] = [];
  const quad = (a: V3, b: V3, c: V3, e: V3): void => {
    const i = positions.length;
    positions.push(a, b, c, e);
    triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
  };
  const [x0, y0, z0, x1, y1, z1] = [-1, 0, -0.6, 1, 0.8, 0.6];
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]);
  quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]);
  quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]);
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
  quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]);
  // A sphere of radius 0.5 floating above the box.
  const base = positions.length;
  const [rings, segs, R, cy] = [16, 24, 0.5, 1.6];
  for (let i = 0; i <= rings; i += 1) {
    for (let j = 0; j < segs; j += 1) {
      const th = (i / rings) * Math.PI;
      const ph = (j / segs) * 2 * Math.PI;
      positions.push([R * Math.sin(th) * Math.cos(ph), cy + R * Math.cos(th), R * Math.sin(th) * Math.sin(ph)]);
    }
  }
  for (let i = 0; i < rings; i += 1) {
    for (let j = 0; j < segs; j += 1) {
      const a = base + i * segs + j;
      const b = base + i * segs + ((j + 1) % segs);
      const c = a + segs;
      const e = b + segs;
      triangles.push([a, b, e], [a, e, c]);
    }
  }
  return { positions, triangles };
}

describe('tracer: imported static models (distance-field bricks)', () => {
  it('meets the model within a voxel of its triangles, placed rotated and scaled; the blob round-trips', () => {
    const mesh = boxAndSphere();
    const t0 = performance.now();
    const set = buildDistanceBrickSet('', [mesh])!;
    const ms = performance.now() - t0;
    const bricks = decodeDistanceBricks(encodeDistanceBricks({ sets: [set] }))!;
    expect(bricks.sets[0]!.samples).toEqual(set.samples);
    expect(Array.from(bricks.sets[0]!.bricks)).toEqual(Array.from(set.bricks));
    // Longest side 2.1 m (the sphere's top): 32 voxels.
    expect(set.voxel).toBeCloseTo(2.1 / 32, 6);
    // Printed, not asserted: a wall-clock bound reads the host's load.
    console.log(`distance bricks of a box and a sphere built in ${ms.toFixed(0)} ms`);
    const placed = [3, -1, 2];
    const rot = [0, Math.sin(0.35), 0, Math.cos(0.35)];
    const scale = 1.5;
    const toLocal = worldToLocalOf(placed, rot, [scale, scale, scale]);
    const toWorld = invertAffine(toLocal);
    const world = (p: V3): V3 => [0, 1, 2].map((r) => toWorld[r * 4]! * p[0] + toWorld[r * 4 + 1]! * p[1] + toWorld[r * 4 + 2]! * p[2] + toWorld[r * 4 + 3]!) as V3;
    const tris = mesh.triangles.map((t) => t.map((i) => world(mesh.positions[i]!)) as [V3, V3, V3]);
    const src: TraceSceneSource = { bricks: traceModelInstancesOf(bricks, toLocal) };
    const r = mulberry32(33);
    const tolerance = set.voxel * scale;
    let hits = 0;
    let disagree = 0;
    let alike = 0;
    for (let i = 0; i < 500; i += 1) {
      const target: V3 = world([r() * 2.4 - 1.2, r() * 2.4 - 0.2, r() * 1.6 - 0.8]);
      // From outside the model (6 m off; it spans 3.2 m).
      const away = unit([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
      const o: V3 = [placed[0]! + away[0] * 6, placed[1]! + away[1] * 6, placed[2]! + away[2] * 6];
      const d = unit([target[0] - o[0], target[1] - o[1], target[2] - o[2]]);
      let ref = Infinity;
      let refN: V3 = [0, 0, 0];
      for (const [a, b, c] of tris) {
        const t = rayTriangle(o, d, a, b, c, 0, 50);
        if (t < ref) {
          ref = t;
          refN = unit([(b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1]), (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]), (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])]);
        }
      }
      const { hit } = traceToEnd(src, o, d, 50);
      // Grazing rays may disagree within a voxel of the silhouette.
      if ((ref === Infinity) !== (hit.kind === TRACE_MISS)) {
        disagree += 1;
        continue;
      }
      if (ref === Infinity) continue;
      hits += 1;
      expect(hit.kind).toBe(TRACE_BRICKS);
      expect(Math.abs(hit.t - ref)).toBeLessThan(tolerance);
      // The field's gradient is the surface normal, rounded within a voxel or two of the box's edges.
      if (hit.normal[0] * refN[0] + hit.normal[1] * refN[1] + hit.normal[2] * refN[2] > 0.9) alike += 1;
    }
    expect(hits).toBeGreaterThan(250);
    expect(alike / hits).toBeGreaterThan(0.85);
    expect(disagree).toBeLessThan(15);
  });

  it('shadow rays: any hit blocks wherever the nearest hit does; the cone blocks only rays passing close by', () => {
    const set = buildDistanceBrickSet('', [boxAndSphere()])!;
    const bricks = { sets: [set] };
    // A row of the model, and a ground slab of blocks under it.
    const grid = new CellGrid({ cellSize: [1, 1, 1], bounds: { min: [-8, -1, -8], max: [8, 0, 8] } });
    for (let z = -8; z < 8; z += 1) for (let x = -8; x < 8; x += 1) grid.set(x, -1, z, { block: 'rock' });
    const src: TraceSceneSource = {
      blocks: [traceCells(grid, [0, 0, 0])],
      bricks: [-4, 0, 4].flatMap((x) => traceModelInstancesOf(bricks, worldToLocalOf([x, 0, 0], [0, 0, 0, 1], [1, 1, 1]))),
    };
    const s = sceneView(packTraceScene(src));
    const r = mulberry32(5);
    let blocked = 0;
    let extra = 0;
    for (let i = 0; i < 600; i += 1) {
      const o: V3 = [r() * 14 - 7, 0.02, r() * 6 - 3];
      const d = unit([r() * 2 - 1, 0.2 + r(), r() * 2 - 1]);
      const exact = traceRayCpu(s, o, d, 0, 40);
      const any = traceRayCpu(s, o, d, 0, 40, { anyHit: true, cone: 0 });
      const cone = traceRayCpu(s, o, d, 0, 40, { anyHit: true, cone: 0.01 });
      if (exact.kind !== TRACE_MISS) {
        blocked += 1;
        expect(any.kind, `ray ${i}`).not.toBe(TRACE_MISS);
        expect(cone.kind, `ray ${i}`).not.toBe(TRACE_MISS);
      } else if (cone.kind !== TRACE_MISS) {
        extra += 1;
        // Blocked by the cone: the ray passes within cone × distance (plus a voxel) of the model.
        expect(cone.kind).toBe(TRACE_BRICKS);
      }
      expect(any.kind === TRACE_MISS).toBe(exact.kind === TRACE_MISS);
    }
    expect(blocked).toBeGreaterThan(60);
    expect(extra).toBeLessThan(blocked * 0.2);
  });

  it('a model as the engine reads it: one set per top-level piece of its render geometry', () => {
    const mesh = boxAndSphere();
    const prim = (piece: string, extra: Partial<ModelGeometryPrimitive> = {}): ModelGeometryPrimitive => ({ piece, collision: false, higherLod: false, pieceCollision: false, occluder: false, positions: mesh.positions, triangles: mesh.triangles, node: piece, primitive: 0, local: [], ...extra });
    const one = buildDistanceBricks({ primitives: [prim('crate'), prim('crate', { collision: true }), prim('crate', { higherLod: true })], skipped: [] });
    expect(one.sets.map((s) => s.piece)).toEqual(['']);
    const kit = buildDistanceBricks({ primitives: [prim('wall'), prim('arch')], skipped: [] });
    expect(kit.sets.map((s) => s.piece)).toEqual(['arch', 'wall']);
  });
});

/** Slab test of an oriented box (centre, half extents, rotation): the entry distance, or null. */
function rayObb(o: V3, d: V3, center: readonly number[], half: readonly number[], q: readonly number[]): number | null {
  const [x, y, z, w] = [q[0]!, q[1]!, q[2]!, q[3]!];
  const axes: V3[] = [
    [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)],
    [2 * (x * y - z * w), 1 - 2 * (x * x + z * z), 2 * (y * z + x * w)],
    [2 * (x * z + y * w), 2 * (y * z - x * w), 1 - 2 * (x * x + y * y)],
  ];
  const rel: V3 = [o[0] - center[0]!, o[1] - center[1]!, o[2] - center[2]!];
  let t0 = 0;
  let t1 = Infinity;
  for (let k = 0; k < 3; k += 1) {
    const a = axes[k]!;
    const e = a[0] * rel[0] + a[1] * rel[1] + a[2] * rel[2];
    const f = a[0] * d[0] + a[1] * d[1] + a[2] * d[2];
    const lo = (-half[k]! - e) / f;
    const hi = (half[k]! - e) / f;
    t0 = Math.max(t0, Math.min(lo, hi));
    t1 = Math.min(t1, Math.max(lo, hi));
  }
  return t0 <= t1 ? t0 : null;
}
