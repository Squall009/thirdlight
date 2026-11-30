/**
 * Archived in 48.2 (block layers removed): cases moved out of level.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { architectureStylesOf, expandArchitecture, validateScatterRules, type ArchitectureComponent, type ModelErrorV2 } from '@thirdlight/project-model';
import { levelHeightAt, levelPlan, levelTerrainHeight, levelTerrainOrigin, levelTerrainRaw, levelScatterBlocks, levelScatterTerrain, LEVEL_SPEC } from '../../tools/perf/level';
import { levelInteriorPlan, LEVEL_INTERIOR_SPEC } from '../../tools/perf/level-interior';
import { farCostRows, levelTargetRows, LEVEL_FRAME_TARGET_MS, type LevelReport } from '../../tools/perf/level-run';
import type { FrameRunResult } from '../../tools/perf/frame-run';

describe('level.test.ts: block layers (retired)', () => {
  it('has a closed door in half of the doorways and nothing in the other half, and the counts it reports', () => {
    const c = p.counts;
    const { cols, rows } = I.grid;
    const inner = rows * (cols - 1) + I.rowDoorColumns.length * (rows - 1);
    expect(c).toMatchObject({ rooms: 40, doorways: inner + 1, windows: 6, props: 40 * I.propsPerRoom });
    expect(c['closedDoors']! + c['openDoorways']!).toBe(c['doorways']);
    expect(c['closedDoors']).toBe(c['openDoorways']);
    // Only closed doors are pieces (an edge piece draws the same open or closed): one edit, nothing open in it.
    const edges = p.blockEdits.filter((e) => e['kind'] === 'edges');
    expect(edges).toHaveLength(1);
    const closed = edges[0]!;
    expect(closed['edge']).toEqual({ block: p.interior!.doorType['blockId'] });
    // Each door is the edges its 1 m opening covers, a cell wide, in the rows whose middles lie between the sill (0)
    // and the head (2.1 m) over the floor: four half-metre rows.
    const rowsHigh = 4;
    expect((closed['at'] as number[]).length / 4).toBe(c['closedDoors']! * rowsHigh);
    expect(c['doorEdges']).toBe(c['closedDoors']! * rowsHigh);
    expect(JSON.stringify(closed).length).toBeLessThan(64 * 1024);
    // The doors' rows stand on the slab (row 0) and every edge lies on a room's outline.
    const at = closed['at'] as number[];
    for (let k = 0; k < at.length; k += 4) {
      expect(at[k + 1]).toBeGreaterThanOrEqual(1);
      const [x, z, axis] = [at[k]!, at[k + 2]!, at[k + 3]!];
      expect(p.rooms.some((r) => (axis === 0 ? (x === r.box[0] || x === r.box[2]) && z >= r.box[1] && z < r.box[3] : (z === r.box[1] || z === r.box[3]) && x >= r.box[0] && x < r.box[2]))).toBe(true);
    }
    expect(p.interior!.doorType).toMatchObject({ placement: 'edge' });
  });
});
