/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of tracer.test.ts, where they
 * tested generated architecture only. Kept as record; not run.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import { architectureStylesOf, buildDistanceBrickSet, expandArchitecture, buildDistanceBricks, decodeDistanceBricks, encodeDistanceBricks, type ArchitectureComponent, type ModelGeometryPrimitive } from '@thirdlight/project-model';
import type { CacheLight } from './surface-changes';
import { lightFrameCpu } from './surface-light-cpu';
import { SHADOW_TRACE } from './surface-light-pass';
import { EXACT_TRACE, rayTriangle, traceRayCpu, sceneView, unpackUnorm2, type TraceHit, type V3 } from './tracer-cpu';
import { traceArchitectureOf, traceModelInstancesOf } from './tracer-sources';
import { CellGrid, traceCells } from './trace-cells-fixture';
import { TRACE_ARCH, TRACE_BLOCKS, TRACE_BRICKS, TRACE_MISS, TRACE_RESUMES, TRACE_TERRAIN, TRACE_UNFINISHED, invertAffine, packTraceScene, worldToLocalOf, type TraceSceneSource } from './tracer-scene';

describe('tracer: generated architecture', () => {
  const path = { points: [[0, 0, 0], [8, 0, 0], [8, 0, 6], [0, 0, 6]] as [number, number, number][], closed: true as const };
  const room: ArchitectureComponent = {
    chunkSize: 16,
    profiles: { wall: { points: [[0.15, 0], [0.15, 3], [-0.15, 3], [-0.15, 0]], slots: ['lower_wall', 'bevel', 'upper_wall'] } },
    elements: [
      { id: 'a', kind: 'sweep', path, profile: 'wall', openings: [{ id: 'door', at: 4, width: 1.2, bottom: 0, top: 2.2 }] },
      { id: 'a-floor', kind: 'fill', path, shape: 'flat', slot: 'floor' },
    ],
  } as ArchitectureComponent;
  const origins: V3[] = [[2, 0.5, -3], [14, 0.5, 4]];

  it('meets the nearest wall box (with its thickness, the door open) or floor triangle', () => {
    const objects = origins.map((origin) => ({ component: room, origin }));
    const arch = traceArchitectureOf(objects);
    expect(arch.boxes.length).toBeGreaterThan(4);
    expect(arch.triangles.length).toBeGreaterThan(0);
    const src: TraceSceneSource = { arch };
    const r = mulberry32(21);
    let hits = 0;
    for (let i = 0; i < 600; i += 1) {
      const o: V3 = [-2 + r() * 28, 0.6 + r() * 3.5, -6 + r() * 18];
      const d = unit([r() * 2 - 1, r() * 1.6 - 0.9, r() * 2 - 1]);
      let ref = Infinity;
      for (const b of arch.boxes) ref = Math.min(ref, rayObb(o, d, b.center, b.half, b.rotation) ?? Infinity);
      for (let k = 0; k < arch.triangles.length; k += 9) {
        const t = arch.triangles;
        ref = Math.min(ref, rayTriangle(o, d, [t[k]!, t[k + 1]!, t[k + 2]!], [t[k + 3]!, t[k + 4]!, t[k + 5]!], [t[k + 6]!, t[k + 7]!, t[k + 8]!], 0, 100));
      }
      const { hit } = traceToEnd(src, o, d, 100);
      if (ref > 100) {
        expect(hit.kind).toBe(TRACE_MISS);
        continue;
      }
      hits += 1;
      expect(hit.kind).toBe(TRACE_ARCH);
      expect(hit.t).toBeCloseTo(ref, 4);
      expect(Math.hypot(...hit.normal)).toBeCloseTo(1, 5);
    }
    expect(hits).toBeGreaterThan(120);
    // Through the door: no wall; beside it: the wall's outer face, 0.15 m before its middle line.
    const o: V3 = [origins[0]![0] + 4, origins[0]![1] + 1, origins[0]![2] - 3];
    expect(traceToEnd(src, o, [0, 0, 1], 2.9).hit.kind).toBe(TRACE_MISS);
    const beside = traceToEnd(src, [o[0] + 1.5, o[1], o[2]], [0, 0, 1], 10).hit;
    expect(beside.kind).toBe(TRACE_ARCH);
    expect(beside.t).toBeCloseTo(3 - 0.15, 4);
    expect(beside.normal[2]).toBeCloseTo(-1, 5);
  });

  it('a closed starter room holds its lamp in: its ceiling stops light though nothing collides with it, and faces the room', () => {
    const outline = { id: 'r', preset: 'starter-room', path: { points: [[0, 0, 0], [6, 0, 0], [6, 0, 5], [0, 0, 5]] as [number, number, number][], closed: true } };
    const component = expandArchitecture({ elements: [], outlines: [outline] } as ArchitectureComponent, [0, 0, 0], architectureStylesOf([])).component;
    const arch = traceArchitectureOf([{ component, origin: [0, 0, 0] }]);
    const scene = packTraceScene({ arch });
    // From inside, straight up: the ceiling, wound to face down into the room.
    const up = traceToEnd({ arch }, [3, 1.5, 2.5], [0, 1, 0], 20).hit;
    expect(up.kind).toBe(TRACE_ARCH);
    expect(up.normal[1]).toBeCloseTo(-1, 5);
    const lamp: CacheLight = { id: 'lamp', kind: 'point', on: true, position: [3, 2, 2.5], direction: [0, -1, 0], color: [20, 20, 20], range: 14, cone: 0, penumbra: 0, shadows: true };
    const lit = (p: V3, n: V3): number => {
      const copies = 32;
      const points = new Float32Array(copies * 6);
      for (let i = 0; i < copies; i += 1) points.set([...p, ...n], i * 6);
      const e = lightFrameCpu({ points, slices: [{ texels: copies, lights: [0], suns: 0, level: 0 }], lights: [lamp], suns: [] }, scene, 3, SHADOW_TRACE);
      let sum = 0;
      for (let i = 0; i < copies; i += 1) sum += e[i * 3]!;
      return sum / copies;
    };
    expect(lit([3, 0.05, 2.5], [0, 1, 0])).toBeGreaterThan(0.5);
    // Above the ceiling looking down at the lamp, and outside each wall looking in: dark.
    expect(lit([3, 4, 2.5], [0, -1, 0])).toBe(0);
    expect(lit([2, 6, 1.5], [0, -1, 0])).toBe(0);
    expect(lit([-1, 1, 2.5], [1, 0, 0])).toBe(0);
    expect(lit([7, 1, 2.5], [-1, 0, 0])).toBe(0);
    expect(lit([3, 1, -1], [0, 0, 1])).toBe(0);
    expect(lit([3, 1, 6], [0, 0, -1])).toBe(0);
  });
});
