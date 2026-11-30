/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of mesh-scatter.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { validateModelComponent } from './components';
import { bakeCoverPoints, coverPointAt, type CoverPointSet } from './cover-points';
import type { ModelErrorV2 } from './errors';
import { meshCoverChunkRect, meshCoverChunks, meshScatterSurface, validateMeshCoverRules } from './mesh-scatter';
import type { ScatterRule } from './scatter';

describe('mesh-scatter.test.ts: heightfield terrain (retired)', () => {
  it('grows on generated floors: the ground storey round its stairwell and the storey above, not the ceiling', () => {
    const c: ArchitectureComponent = {
      elements: [
        { id: 'floor', kind: 'fill', path: { points: [[0, 0, 0], [0, 0, 4], [6, 0, 4], [6, 0, 0]], closed: true }, shape: 'flat', slot: 'floor', holes: [{ points: [[1, 0, 1], [1, 0, 3], [3, 0, 3], [3, 0, 1]], closed: true }] },
        { id: 'upper', kind: 'fill', path: { points: [[0, 0, 0], [0, 0, 4], [6, 0, 4], [6, 0, 0]], closed: true }, shape: 'flat', slot: 'floor', height: 3 },
        { id: 'ceiling', kind: 'fill', path: { points: [[0, 0, 0], [0, 0, 4], [6, 0, 4], [6, 0, 0]], closed: true }, shape: 'flat', slot: 'ceiling', height: 2.8, face: 'down' },
      ],
    } as ArchitectureComponent;
    const tris = architectureFloorTriangles(c);
    // Two floors' triangles, each facing up.
    expect(tris.length % 9).toBe(0);
    expect(tris.length / 9).toBeGreaterThanOrEqual(4);
    const set = bakeCoverPoints(MOSS, meshScatterSurface(tris, ORIGIN), meshCoverChunkRect(ORIGIN, 0, 0), ORIGIN);
    const ps = points(set);
    const ground = ps.filter((p) => Math.abs(p.y) < 1e-4);
    const upper = ps.filter((p) => Math.abs(p.y - 3) < 1e-4);
    expect(ground.length + upper.length).toBe(set.count);
    // 24 m² less the 4 m² stairwell below, 24 m² above.
    expect(ground.length / (20 * 4)).toBeGreaterThan(0.8);
    expect(ground.length / (20 * 4)).toBeLessThan(1.2);
    expect(upper.length / (24 * 4)).toBeGreaterThan(0.8);
    expect(upper.length / (24 * 4)).toBeLessThan(1.2);
    const inWell = (p: { x: number; z: number }): boolean => p.x > 1.01 && p.x < 2.99 && p.z > 1.01 && p.z < 2.99;
    expect(ground.some(inWell)).toBe(false);
    expect(upper.some(inWell)).toBe(true);
  });
});
