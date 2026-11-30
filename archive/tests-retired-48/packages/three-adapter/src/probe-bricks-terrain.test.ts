/**
 * Archived in 48.3 (heightfield terrain removed): cases moved out of probe-bricks.test.ts, where they
 * tested heightfield terrain only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { buildDistanceBrickSet, placeProbeGrids, probeCount } from '@thirdlight/project-model';
import { NO_BRICK, PROBE_BRICK_SIDE, PROBE_PLACED_DROPPED, PROBE_PLACED_MOVED, PROBE_PLACED_VALID, ProbeMarks, brickMapAt, brickSide, latticeKey, levelSpacing, placeProbeBricks, type PlacedBricks, type ProbeSolid } from './probe-bricks';
import { insideDistanceBricks, probeSolid, terrainMarks, terrainProbeWindow } from './probe-geometry';
import { EMPTY_PROBE_INDEX, PROBE_INDEX_WIDTH, probeRowAt, withBrickMap } from './probe-index';
import { LiveProbes, PROBE_FLOATS, PROBE_UPDATES_AT, liveProbeWeight, probesIrradianceAt, shIrradiance } from './surface-probes';
import { CellGrid } from './trace-cells-fixture';
import { SurfaceCacheHost } from './surface-cache-host';

describe('probe-bricks.test.ts: heightfield terrain (retired)', () => {
  it('terrain: bricks over the ground near the eye within the surface cache rings, none beyond, none under it; they follow the eye', () => {
    const n = 65;
    const comp = { tileSamples: n, spacing: 2, heightRange: [-32, 32], tiles: [0, 1, 2].flatMap((z) => [0, 1, 2].map((x) => ({ x, z }))) } as unknown as TerrainComponent;
    const tiles = new Map<string, TerrainTile>();
    const h = (x: number, z: number): number => 6 * Math.sin(x / 23) * Math.cos(z / 31);
    for (let tz = 0; tz < 3; tz += 1) for (let tx = 0; tx < 3; tx += 1) {
      const heights = new Uint16Array(n * n);
      for (let z = 0; z < n; z += 1) for (let x = 0; x < n; x += 1) heights[z * n + x] = Math.round(((h(-192 + (tx * (n - 1) + x) * 2, -192 + (tz * (n - 1) + z) * 2) + 32) / 64) * 65535);
      tiles.set(`${tx},${tz}`, { samples: n, heights, weights: null, holes: null, paint: null });
    }
    const field = new TerrainField(comp, [-192, 0, -192], tiles);
    const placeAt = (eye: V3): PlacedBricks => {
      const marks = new ProbeMarks(SPACING);
      terrainMarks(field, [eye[0], eye[2]], brickSide(SPACING, 1), marks);
      return placeProbeBricks(marks.finish(), probeSolid({ terrains: [field] }, brickSide(SPACING, 0)));
    };
    const placed = placeAt([0, 4, 0]);
    const ground = (x: number, z: number): number => field.heightAt(x, z)!;
    expect(levelAt(placed, [5, ground(5, 5) + 1, 5])).toBe(1);
    expect(levelAt(placed, [-70, ground(-70, 60) + 1, 60])).toBe(2);
    const [, , far] = terrainProbeWindow(1, [0, 0], brickSide(SPACING, 1));
    expect(levelAt(placed, [far + brickSide(SPACING, 2) + 1, ground(150, 0), 0])).toBe(-1);
    // Lit probes stand above the ground: those just under it were moved up onto it (a tenth of their spacing over it), the others dropped.
    let moved = 0;
    for (let i = 0; i < placed.keys.length; i += 1) {
      const pt = placed.points.subarray(i * 3, i * 3 + 3);
      const o = placed.origins.subarray(i * 3, i * 3 + 3);
      const g = field.heightAt(pt[0]!, pt[2]!)!;
      const s = levelSpacing(SPACING, placed.levels[i]!);
      if (placed.states[i] === PROBE_PLACED_MOVED) {
        moved += 1;
        expect(o[1]!).toBeCloseTo(g + 0.1 * s, 3);
        expect(g + 0.1 * s - pt[1]!).toBeLessThanOrEqual(0.55 * s + 1e-6);
      } else if (placed.states[i] === PROBE_PLACED_DROPPED) expect(g + 0.1 * s - pt[1]!).toBeGreaterThan(0.55 * s - 1e-6);
      else expect(pt[1]!).toBeGreaterThanOrEqual(g);
    }
    expect(moved).toBeGreaterThan(0);
    // 100 m on, the fine bricks went with the eye.
    const on = placeAt([100, 4, 0]);
    expect(levelAt(on, [105, ground(105, 5) + 1, 5])).toBe(1);
    expect(levelAt(on, [5, ground(5, 5) + 1, 5])).toBe(2);
  });
});
