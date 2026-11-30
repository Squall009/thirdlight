/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of vertex-paint.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { glbBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import type { ModelErrorV2 } from './errors';
import { readModelGeometry } from './model-collision';
import { validateSceneV4 } from './scene-v3';
import { sweepSplineMesh } from './spline-mesh';
import type { SplineComponent } from './spline';
import { defaultTrimSheet } from './trim-sheet';
import {
  PATH_PAINT_CELL,
  VERTEX_PAINT_BYTES,
  canonicalVertexPaint,
  copyIndexMap,
  copySlot,
  decodeCopyTable,
  encodeCopyTable,
  paintableMeshes,
  remapCopyTable,
  validateInstancePaint,
  validateVertexPaintComponent,
  vertexPaintMismatches,
  type VertexPaintComponent,
} from './vertex-paint';
import { paintIsEmpty, paintVertexDabs, vertexPaintStrokeError, type VertexPaintBrush } from './vertex-paint-stroke';
import { paintPathDabs, pathPaintFrame, samplePathPaint, type PathGrid } from './vertex-paint-paths';

describe('vertex-paint.test.ts: heightfield terrain (retired)', () => {
  it('a wall painted on its right face keeps the paint where it was when it is made again taller, longer, with another profile', () => {
    const c = wall([[0, 0], [0, 3]]);
    const frame = pathPaintFrame({ architecture: c }, 'element:wall')!;
    // The face looks to the right of travel (+Z for a path along +X); a dab on it at x = 3, 1 m up.
    const r = paintPathDabs(null, frame, 'right', [[3, 1, 0.01]], brush);
    expect(r.changed).toBeGreaterThan(0);
    const before = painted(c, { right: r.grid! });
    const lit = [...before.paint].filter(([, v]) => v > 0);
    expect(lit.length).toBeGreaterThan(0);
    // Only vertices within the radius (on the face: along × up; one grid cell more where they lie between points) took paint.
    for (const [k] of lit) {
      const [x, y] = k.split(',').map(Number);
      expect(Math.hypot(x! - 3, y! - 1), k).toBeLessThanOrEqual(1 + PATH_PAINT_CELL);
    }
    expect(Math.max(...lit.map(([, v]) => v))).toBe(255);
    // Made again taller, longer, with a row more: every vertex that is where one was before has its paint.
    const after = painted(wall([[0, 0], [0, 1.25], [0, 4]], 9), { right: r.grid! });
    expect(after.vertices).toBeGreaterThan(before.vertices);
    let same = 0;
    for (const [k, v] of before.paint) {
      if (!after.paint.has(k)) continue;
      same++;
      expect(after.paint.get(k), k).toBe(v);
    }
    expect(same).toBeGreaterThan(lit.length);
    // The other side was not painted.
    expect([...painted(c, { left: r.grid! }).paint.values()].every((v) => v === 0)).toBe(true);
  });
  it('a closed path painted across its start paints both ends', () => {
    const square = { points: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4]] as [number, number, number][], closed: true };
    const frame = pathPaintFrame({ architecture: { elements: [{ id: 'room', kind: 'sweep', path: square, profile: 'w' }] } as unknown as ArchitectureComponent }, 'element:room')!;
    const r = paintPathDabs(null, frame, 'right', [[0.1, 0, 0]], brush);
    const g = r.grid!;
    // Points near s = 0 and near s = 16 (the length) are both painted.
    expect(g.origin[0]).toBe(0);
    expect(g.origin[0] + g.size[0] - 1).toBe(64);
  });
});

// The describe's helpers (paint in path space) these cases used:
  const SHEETS = { '*': defaultTrimSheet() };
  const wall = (profile: [number, number][], end = 6, openings?: unknown[]): ArchitectureComponent => ({
    elements: [{ id: 'wall', kind: 'sweep', path: { points: [[0, 0, 0], [end, 0, 0]] }, profile: 'wall', ...(openings !== undefined ? { openings } : {}) }],
    profiles: { wall: { points: profile, slots: profile.slice(1).map(() => 'lower_wall') } },
  } as ArchitectureComponent);
  /** Every generated vertex's R paint by its place ("x,y,z"), and how many vertices were made. */
  const painted = (c: ArchitectureComponent, grids: Partial<Record<'left' | 'right' | 'top', PathGrid>>): { paint: Map<string, number>; vertices: number } => {
    const paint = new Map<string, number>();
    let vertices = 0;
    for (const chunk of generateArchitecture(c, SHEETS)) {
      for (const m of chunk.meshes) {
        const out = new Uint8Array((m.mesh.positions.length / 3) * VERTEX_PAINT_BYTES);
        samplePathPaint([{ frame: pathPaintFrame({ architecture: c }, 'element:wall')!, grids }], m.mesh.positions, m.mesh.normals, out);
        vertices += out.length / 4;
        for (let i = 0; i < out.length / 4; i++) paint.set(`${m.mesh.positions[i * 3]!},${m.mesh.positions[i * 3 + 1]!},${m.mesh.positions[i * 3 + 2]!}`, out[i * 4]!);
      }
    }
    return { paint, vertices };
  };
