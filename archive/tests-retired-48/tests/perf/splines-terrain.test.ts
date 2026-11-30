/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of splines.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SplineCurve, decodeSplineMade, flatTerrainTile, terrainFlatStep, type ScatterCell, type ScatterRule, type SceneV4, type SplineComponent, type SurfaceRule, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import { planTerrainEdit, planTerrainSplineRebake, splineRebakeRects } from '@thirdlight/commands';
import { loadMeshSimplifier } from '@thirdlight/asset-pipeline';
import { splineMadeBlob } from '../../packages/workspace/src/spline-follows';

describe('splines.test.ts: heightfield terrain (retired)', () => {
  it('a 1 km road added, a point moved 5 m, the road removed', () => {
    const blobs: Blobs = { tiles: new Map(), cells: new Map() };
    const tiles = [];
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      const d = name();
      blobs.tiles.set(d, hills(x, z));
      tiles.push({ x, z, data: d });
    }
    let comp: TerrainComponent = { tileSamples: 257, spacing: 2, heightRange: RANGE, tiles, rules: RULES, scatter: SCATTER };
    const read = (d: string) => ({ ok: true as const, tile: blobs.tiles.get(d)! });
    const readCell = (d: string) => ({ ok: true as const, cell: blobs.cells.get(d)! });
    // The rules and scatter baked first (as the class's terrain is).
    const bake = planTerrainEdit(scene(comp, null), undefined, { entityId: GROUND, kind: 'bake', rules: RULES, scatter: SCATTER }, read, undefined, readCell);
    if (!bake.ok) throw new Error(JSON.stringify(bake.error));
    const apply = (plan: { tiles: Map<string, TerrainTile>; bases: Map<string, TerrainTile | null>; scatter: Map<string, ScatterCell | null> }): number => {
      const t0 = performance.now();
      comp = {
        ...comp,
        tiles: comp.tiles.map((t) => {
          const key = `${t.x},${t.z}`;
          const out = { ...t };
          const tile = plan.tiles.get(key);
          if (tile !== undefined) {
            const blob = terrainBlobOf(tile);
            blobs.tiles.set((out.data = blob.digest), tile);
          }
          if (plan.bases.has(key)) {
            const b = plan.bases.get(key)!;
            if (b === null) delete out.base;
            else {
              const blob = terrainBlobOf(b);
              blobs.tiles.set((out.base = blob.digest), b);
            }
          }
          if (plan.scatter.has(key)) {
            const c = plan.scatter.get(key)!;
            if (c === null) delete out.scatter;
            else blobs.cells.set((out.scatter = name()), c);
          }
          return out;
        }),
      };
      return ms(t0);
    };
    apply({ tiles: bake.plan.tiles, bases: new Map(), scatter: bake.plan.scatter });

    // A winding road about 1 km long across the terrain.
    const points: SplineComponent['points'] = [];
    for (let k = 0; k <= 10; k++) points.push({ at: [300 + k * 90, 140, 900 + 120 * Math.sin(k / 1.7)] });
    const road: SplineComponent = { points, width: 8, terrain: { falloff: 6, offset: 0.1, paint: { layer: 1, falloff: 2 } }, scatter: { margin: 1 } };
    const length = SplineCurve.of(road, [0, 0, 0]).length;
    const step = (label: string, before: SceneV4, after: SceneV4): void => {
      const t0 = performance.now();
      const rects = splineRebakeRects(before, after).get(GROUND) ?? [];
      const planned = planTerrainSplineRebake(after, GROUND, rects, read, readCell);
      if (!planned.ok || planned.plan === null) throw new Error(`${label}: nothing planned`);
      const planMs = ms(t0);
      const encodeMs = apply(planned.plan);
      record(`spline re-bake: ${label} (${Math.round(length)} m road, ${rects.length} boxes): plan ${planMs} ms (heights, rules + paint, scatter), encode + gzip ${encodeMs} ms, ${planned.plan.tiles.size} tiles, ${planned.plan.bases.size} hand-made forms, ${planned.plan.scatter.size} scatter tiles; total ${Math.round((planMs + encodeMs) * 100) / 100} ms`);
      expect(planned.plan.tiles.size).toBeGreaterThan(0);
    };
    const s0 = scene(comp, null);
    const s1 = scene(comp, road);
    step('added', s0, s1);
    const moved = { ...road, points: road.points.map((p, i) => (i === 5 ? { at: [p.at[0], p.at[1], p.at[2] + 5] as [number, number, number] } : p)) };
    step('a point moved 5 m', scene(comp, road), scene(comp, moved));
    step('removed', scene(comp, moved), scene(comp, null));
  }, 300_000);
});
