/**
 * Archived in 48.2 (block layers removed): cases moved out of probe-bricks.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { TerrainField, buildDistanceBrickSet, placeProbeGrids, probeCount, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';
import { NO_BRICK, PROBE_BRICK_SIDE, PROBE_PLACED_DROPPED, PROBE_PLACED_MOVED, PROBE_PLACED_VALID, ProbeMarks, brickMapAt, brickSide, latticeKey, levelSpacing, placeProbeBricks, type PlacedBricks, type ProbeSolid } from './probe-bricks';
import { insideDistanceBricks, probeSolid, terrainMarks, terrainProbeWindow } from './probe-geometry';
import { EMPTY_PROBE_INDEX, PROBE_INDEX_WIDTH, probeRowAt, withBrickMap } from './probe-index';
import { LiveProbes, PROBE_FLOATS, PROBE_UPDATES_AT, liveProbeWeight, probesIrradianceAt, shIrradiance } from './surface-probes';
import { CellGrid } from './trace-cells-fixture';
import { SurfaceCacheHost } from './surface-cache-host';

describe('probe-bricks.test.ts: block layers (retired)', () => {
  it('on the page: a changed surface is placed once it is made again (never without it), and the probes are not settled while a placement waits', async () => {
    const hostOver = (grid: BlockGrid, gens: Map<string, number>): SurfaceCacheHost =>
      new SurfaceCacheHost({ layers: () => [{ id: 'town', origin: [0, 0, 0], grid, version: 1, chunks: [...gens], opaque: OPAQUE }], terrains: () => [], architecture: () => [], models: () => [], bricks: () => null }, 64 * 1024 * 1024);
    const gens = new Map<string, number>();
    for (let cz = -3; cz < 3; cz += 1) for (let cx = -3; cx < 3; cx += 1) gens.set(`${cx},${cz}`, 1);
    const { grid } = town();
    const host = hostOver(grid, gens);
    // Frame times from now on (the host makes tiles within a time share from the frame's start).
    let now = performance.now();
    const eye = [4, 2, 4];
    const frames = async (n: number, each: (settled: boolean) => void = () => {}): Promise<void> => {
      for (let f = 0; f < n; f += 1) {
        host.update(eye, (now += 16));
        await Promise.resolve();
        each(host.diagnostics().probes.settled);
      }
    };
    await frames(200);
    const before = host.probes.layout;
    expect(host.probes.grids.length).toBeGreaterThan(0);
    // A wall of the yard dug through: its chunk is made again a frame later; the probes are placed once, over it.
    for (let y = 0; y < 4; y += 1) grid.set(3, y, 0, null);
    gens.set('0,0', 2);
    let waited = 0;
    await frames(200, (settled) => {
      if (host.probes.layout === before && !settled) waited += 1;
    });
    expect(host.probes.layout).toBe(before + 1);
    expect(waited).toBeGreaterThan(0);
    // The same bricks as a page that loaded the dug scene.
    const fresh = hostOver(grid, gens);
    for (let f = 0; f < 200; f += 1) {
      fresh.update(eye, (now += 16));
      await Promise.resolve();
    }
    const keys = (h: SurfaceCacheHost): string[] => h.probes.grids.map((g) => g.key).sort();
    expect(keys(host)).toEqual(keys(fresh));
  });
});
