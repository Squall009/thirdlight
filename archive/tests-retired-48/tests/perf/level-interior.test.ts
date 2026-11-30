/**
 * Archived in 48.4 (generated architecture and level kits removed): cases moved out of level.test.ts, where they
 * tested the level bench's interior class, a building of generated architecture. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { architectureStylesOf, expandArchitecture, validateScatterRules, type ArchitectureComponent, type ModelErrorV2 } from '@thirdlight/project-model';
import { levelHeightAt, levelPlan, levelTerrainHeight, levelTerrainOrigin, levelTerrainRaw, levelScatterBlocks, levelScatterTerrain, LEVEL_SPEC } from '../../tools/perf/level';
import { levelInteriorPlan, LEVEL_INTERIOR_SPEC } from '../../tools/perf/level-interior';
import { farCostRows, levelTargetRows, LEVEL_FRAME_TARGET_MS, type LevelReport } from '../../tools/perf/level-run';
import type { FrameRunResult } from '../../tools/perf/frame-run';

describe('the interior class', () => {
  const p = levelInteriorPlan();
  const I = LEVEL_INTERIOR_SPEC;
  const arch = p.interior!.architecture as unknown as ArchitectureComponent;
  const layerAt = (p.layer.components['transform'] as { position: number[] }).position;
  /** The room (layer columns) a world point stands in, at least `margin` m from its walls (null: none). */
  const roomOf = (x: number, z: number, margin: number): number => p.rooms.findIndex((r) => x - layerAt[0]! >= r.box[0] + margin && x - layerAt[0]! <= r.box[2] - margin && z - layerAt[2]! >= r.box[1] + margin && z - layerAt[2]! <= r.box[3] - margin);

  it('is the same plan every time: 40 rooms side by side, sharing walls, in the starter room preset', () => {
    expect(JSON.stringify(levelInteriorPlan())).toBe(JSON.stringify(p));
    expect(p.kind).toBe('interior');
    expect(arch.outlines).toHaveLength(40);
    for (const o of arch.outlines!) {
      expect(o.preset).toBe('starter-room');
      expect(o.path.closed).toBe(true);
      for (const q of o.path.points) expect([q[0], q[2]].every((v) => Number.isInteger(v))).toBe(true);
    }
    // Expanded with the engine's starters on a layer: one storey each, every opening cut, nothing refused.
    const ex = expandArchitecture({ ...arch, layer: 'ground' }, layerAt, architectureStylesOf([]));
    expect(ex.problems).toEqual([]);
    expect(ex.rooms).toHaveLength(40);
    // Shared walls are made once: fewer wall sweeps' outlines than four sides a room.
    const walls = ex.component.elements.filter((e) => e.kind === 'sweep' && e.wall === true);
    expect(walls.length).toBeGreaterThan(0);
    const listed = arch.outlines!.reduce((n, o) => n + (o.openings?.length ?? 0), 0);
    const cut = walls.reduce((n, w) => n + ((w as { openings?: unknown[] }).openings?.length ?? 0), 0);
    expect(cut).toBeGreaterThanOrEqual(listed);
  });

  it('places its lamps, two shadowed spots among them', () => {
    const lights = p.batches.flat().map((e) => e.components['light'] as { type: string; castShadow?: boolean; range: number } | undefined).filter((l) => l !== undefined);
    expect(lights).toHaveLength(p.counts['lamps']!);
    expect(lights.filter((l) => l.type === 'spot' && l.castShadow === true)).toHaveLength(2);
    expect(lights.filter((l) => l.type === 'point')).toHaveLength(14);
    for (const l of lights) expect(l.range).toBe(I.lampRange);
  });

  it('stands its props on the rooms\' floors clear of the walls, and the camera inside a room looking along its row', () => {
    const models = p.batches.flat().filter((e) => e.components['model'] !== undefined);
    expect(models).toHaveLength(p.counts['props']!);
    const floor = 0.5;
    for (const m of models) {
      const [x, y, z] = (m.components['transform'] as { position: number[] }).position as [number, number, number];
      expect(roomOf(x, z, I.propMargin - 1e-6)).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(floor);
      expect(y).toBeLessThan(floor + 0.1);
    }
    const [x, y, z] = p.camera.position;
    const room = roomOf(x, z, 0.5);
    expect(room).toBe(I.cameraRoom[1] * I.grid.cols + I.cameraRoom[0]);
    expect(y).toBeCloseTo(floor + 0.01 + I.eye, 3);
    // Looking +x (a turn of −90° about up from three's −z).
    const q = p.camera.rotation;
    expect(q[0]).toBe(0);
    expect(q[2]).toBe(0);
    expect(q[1]).toBeCloseTo(-Math.SQRT1_2, 5);
    // The other classes are untouched by it: still only area and landscape by default.
    expect(levelPlan('area').interior).toBeUndefined();
  });

  it('with two storeys stacks every room, opens the upper doorways, climbs stairs through the slab and looks down from above', () => {
    const U = I.upper;
    const two = levelInteriorPlan(undefined, 2);
    const a = two.interior!.architecture as unknown as ArchitectureComponent;
    // The ground storey is the one-storey plan's: the same doors, the same props first.
    expect(two.blockEdits).toEqual(p.blockEdits);
    const models = (q: typeof p): { name?: string; components: Record<string, unknown> }[] => q.batches.flat().filter((e) => e.components['model'] !== undefined);
    expect(models(two).slice(0, p.counts['props']!)).toEqual(models(p));
    const ex = expandArchitecture({ ...a, layer: 'ground' }, layerAt, architectureStylesOf([]));
    expect(ex.problems).toEqual([]);
    expect(ex.rooms).toHaveLength(80);
    expect(two.counts).toMatchObject({ storeys: 2, props: 2 * 40 * I.propsPerRoom, upperProps: 40 * I.propsPerRoom, stairs: U.stairRooms.length });
    // Every opening but the way out repeats upstairs.
    const listed = (o: { openings?: { storey?: number }[] }, s: number): number => (o.openings ?? []).filter((x) => (x.storey ?? 0) === s).length;
    expect(a.outlines!.reduce((n, o) => n + listed(o, 1), 0)).toBe(a.outlines!.reduce((n, o) => n + listed(o, 0), 0) - 1);
    // Upstairs props stand one storey up, clear of the stairs' run along the north wall.
    const floor = 0.51;
    const upper = models(two).slice(p.counts['props']!);
    for (const m of upper) {
      const [x, y, z] = (m.components['transform'] as { position: number[] }).position as [number, number, number];
      expect(y).toBeCloseTo(floor + U.storeyHeight, 3);
      const room = roomOf(x, z, I.propMargin - 1e-6);
      expect(room).toBeGreaterThanOrEqual(0);
      if (U.stairRooms.some(([c, r]) => r * I.grid.cols + c === room)) expect(z - layerAt[2]!).toBeLessThanOrEqual(p.rooms[room]!.box[3] - 1.8 + 1e-6);
    }
    // Above the top storey's ceiling, south of the rooms it looks at, looking +z and down.
    const [, cy] = two.camera.position;
    expect(cy).toBeGreaterThan(floor + 2 * U.storeyHeight);
    const [qx, qy, qz, qw] = two.camera.rotation;
    // three's −z turned by the quaternion: the view's direction.
    const dir = [-2 * (qx * qz + qw * qy), -2 * (qy * qz - qw * qx), -(1 - 2 * (qx * qx + qy * qy))];
    expect(dir[2]).toBeGreaterThan(0);
    expect(dir[1]).toBeLessThan(-0.5);
    expect(dir[0]).toBeCloseTo(0, 5);
  });
});

