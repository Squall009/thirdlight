/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of tracer.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { TerrainField, architectureStylesOf, buildDistanceBrickSet, expandArchitecture, buildDistanceBricks, decodeDistanceBricks, encodeDistanceBricks, type ArchitectureComponent, type ModelGeometryPrimitive, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import type { CacheLight } from './surface-changes';
import { lightFrameCpu } from './surface-light-cpu';
import { SHADOW_TRACE } from './surface-light-pass';
import { EXACT_TRACE, rayTriangle, traceRayCpu, sceneView, unpackUnorm2, type TraceHit, type V3 } from './tracer-cpu';
import { traceArchitectureOf, traceModelInstancesOf, traceTerrainOf } from './tracer-sources';
import { CellGrid, traceCells } from './trace-cells-fixture';
import { TRACE_ARCH, TRACE_BLOCKS, TRACE_BRICKS, TRACE_MISS, TRACE_RESUMES, TRACE_TERRAIN, TRACE_UNFINISHED, invertAffine, packTraceScene, worldToLocalOf, type TraceSceneSource } from './tracer-scene';

describe('tracer: terrain', () => {
  const comp: TerrainComponent = { tileSamples: 17, spacing: 2, heightRange: [-8, 24], tiles: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 0, z: 1 }, { x: 2, z: 1 }] } as TerrainComponent;
  const origin: V3 = [-20, 1.5, 7];
  function field(seed: number): TerrainField {
    const r = mulberry32(seed);
    const tiles = new Map<string, TerrainTile>();
    for (const t of comp.tiles) {
      const heights = new Uint16Array(17 * 17);
      // Hills from a few bumps, continuous over tile edges (positions are global samples).
      for (let z = 0; z < 17; z += 1) {
        for (let x = 0; x < 17; x += 1) {
          const gx = t.x * 16 + x;
          const gz = t.z * 16 + z;
          const h = 4 + 6 * Math.sin(gx * 0.31) * Math.cos(gz * 0.23) + 3 * Math.sin(gx * 0.07 + gz * 0.11);
          heights[z * 17 + x] = Math.round(((h + 8) / 32) * 65535);
        }
      }
      const holes = new Uint8Array(32);
      if (t.x === 1) for (let k = 0; k < 6; k += 1) {
        const c = Math.floor(r() * 256);
        holes[c >> 3]! |= 1 << (c & 7);
      }
      tiles.set(`${t.x},${t.z}`, { samples: 17, heights, weights: null, holes: t.x === 1 ? holes : null, paint: null });
    }
    return new TerrainField(comp, origin, tiles);
  }
  function triangles(f: TerrainField): { a: V3; b: V3; c: V3 }[] {
    const out: { a: V3; b: V3; c: V3 }[] = [];
    for (const [key, t] of f.loadedTiles()) {
      const [tx, tz] = key.split(',').map(Number) as [number, number];
      const h = (x: number, z: number): number => origin[1] + comp.heightRange[0]! + (t.heights[z * 17 + x]! / 65535) * 32;
      for (let z = 0; z < 16; z += 1) {
        for (let x = 0; x < 16; x += 1) {
          const ci = z * 16 + x;
          if (t.holes !== null && (t.holes[ci >> 3]! & (1 << (ci & 7))) !== 0) continue;
          const P = (dx: number, dz: number): V3 => [origin[0] + (tx * 16 + x + dx) * 2, h(x + dx, z + dz), origin[2] + (tz * 16 + z + dz) * 2];
          out.push({ a: P(0, 0), b: P(1, 0), c: P(0, 1) }, { a: P(1, 1), b: P(0, 1), c: P(1, 0) });
        }
      }
    }
    return out;
  }

  it('meets the nearest terrain triangle (holes and missing tiles open), with its normal and cell', () => {
    const f = field(3);
    const t = traceTerrainOf(f, comp.heightRange)!;
    const src: TraceSceneSource = { terrain: [t] };
    const tris = triangles(f);
    const r = mulberry32(5);
    let hits = 0;
    let unfinished = 0;
    for (let i = 0; i < 500; i += 1) {
      const o: V3 = [origin[0] + r() * 110 - 7, origin[1] + 2 + r() * 30, origin[2] + r() * 76 - 6];
      const d = unit([r() * 2 - 1, -0.05 - r() * (i % 3 === 0 ? 0.15 : 1), r() * 2 - 1]);
      let ref: { t: number; tri: { a: V3; b: V3; c: V3 } } | null = null;
      for (const tri of tris) {
        const th = rayTriangle(o, d, tri.a, tri.b, tri.c, 0, 300);
        if (th < (ref?.t ?? Infinity)) ref = { t: th, tri };
      }
      const run = traceToEnd(src, o, d, 300);
      if (run.passes > 1) unfinished += 1;
      if (ref === null) {
        expect(run.hit.kind).toBe(TRACE_MISS);
        continue;
      }
      hits += 1;
      expect(run.hit.kind).toBe(TRACE_TERRAIN);
      expect(run.hit.t).toBeCloseTo(ref.t, 3);
      const { a, b, c } = ref.tri;
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      let n = unit([e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!]);
      if (n[1] < 0) n = [-n[0], -n[1], -n[2]];
      for (let k = 0; k < 3; k += 1) expect(run.hit.normal[k]).toBeCloseTo(n[k]!, 4);
      const p: V3 = [o[0] + d[0] * run.hit.t, 0, o[2] + d[2] * run.hit.t];
      const cx = Math.floor((p[0] - origin[0]) / 2);
      const cz = Math.floor((p[2] - origin[2]) / 2);
      const [fx, fz] = unpackUnorm2(run.hit.a1);
      expect(cz * t.cellsX + cx === run.hit.a0 || fx < 1e-3 || fz < 1e-3 || fx > 0.999 || fz > 0.999).toBe(true);
    }
    expect(hits).toBeGreaterThan(120);
    // Grazing rays may need a second pass; most finish in one.
    expect(unfinished).toBeLessThan(25);
  });
});


