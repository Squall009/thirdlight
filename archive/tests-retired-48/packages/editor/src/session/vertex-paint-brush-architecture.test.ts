/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of vertex-paint-brush.test.ts, where they
 * tested generated architecture or level kits only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_BRUSH_MASK } from './brush';
import { paintVerticesArgs, pathTargetAt, stalePaintOf, strokeBrush, VERTEX_PAINT_DEFAULT_BRUSH, withoutMeshPaint } from './vertex-paint-brush';

describe('vertex-paint-brush.test.ts: heightfield terrain (retired)', () => {
  it('the path nearest the point, the side its face looks to', () => {
    // On the room's first wall (z = 0), its face looking −z, then +z.
    const out = pathTargetAt({ architecture }, [2, 1, -0.1], [0, 0, -1]);
    const inn = pathTargetAt({ architecture }, [2, 1, 0.1], [0, 0, 1]);
    expect(out?.path).toBe('outline:room');
    expect(inn?.path).toBe('outline:room');
    expect(out?.side).not.toBe(inn?.side);
    expect(['left', 'right']).toContain(out?.side);
    // The shed's wall, and a face looking up.
    expect(pathTargetAt({ architecture }, [12, 1, -0.1], [0, 0, -1])?.path).toBe('building:shed');
    expect(pathTargetAt({ architecture }, [12, 3, 0], [0, 1, 0])?.side).toBe('top');
  });
});

// The describe's fixture these cases used:
  // A 4 × 4 m room outline (closed, anticlockwise seen from above) and a building beside it.
  const architecture = {
    elements: [],
    outlines: [{ id: 'room', preset: 'p', path: { points: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4]] as [number, number, number][], closed: true } }],
    buildings: [{ id: 'shed', preset: 'p', path: { points: [[10, 0, 0], [14, 0, 0], [14, 0, 3], [10, 0, 3]] as [number, number, number][], closed: true } }],
  } as never;
