/**
 * The stamped-prop cut against the level choice on a stand of props, the camera walked across a level-1 node's edge
 * at low (prop-cut-band.ts): the band of props drawn by neither or by both under the cut by distance (before the mask,
 * `?propCells=level0`), and none under the cut by the levels drawn. Counts, not pixels.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { DEFAULT_QUALITY_LEVELS, resolveVoxelWorld } from '@thirdlight/project-model';
import { stampedDrawReach } from '@thirdlight/three-adapter';
import { worldLevelRings } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { propCutBand, propStand } from './prop-cut-band';

const LOW = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!;
const world = resolveVoxelWorld({ world: 'far' }, LOW);
const REACH = stampedDrawReach({ world: 'far' }, LOW);
const RINGS = worldLevelRings(world.levels, world.collision.radius);
// A stand 80 × 80 m ahead of the walk, a prop every 2 m; the camera 1.7 m up walking 48 m along x across the
// level-1 node edge at x = 0 (nodes are 32 m), a metre a step.
const PROPS = propStand(16, -40, 96, 40, 2);
const WALK = Array.from({ length: 49 }, (_, i) => -24 + i);

describe('the stamped-prop cut against the level choice', () => {
  it('walking: inside the reach exactly one draws (both only exactly on it), past it a band drawn by neither inside the level-0 nodes', () => {
    const steps = propCutBand({ reachM: REACH, rings: RINGS, props: PROPS, eyeY: 1.7, eyeZ: 0, walk: WALK });
    expect(REACH).toBeCloseTo(45.25, 1);
    for (const s of steps) {
      expect(s.drawn + s.cut).toBe(PROPS.length);
      // One focus: a node whose box is past the reach holds no prop inside it; a prop exactly on the reach is drawn
      // (the cut keeps what is not past it) on a node exactly at the ring (not split): both, only there.
      expect(s.bothOffM).toBeLessThan(1e-9);
      // Drawn by neither only past the reach, never past the level-0 node's far corner (a node's diagonal and the hysteresis).
      if (s.neither > 0) expect(s.neitherFarM).toBeGreaterThan(REACH);
      expect(s.neitherFarM).toBeLessThanOrEqual(REACH + Math.SQRT2 * 32 + (RINGS.hysteresis * 0.5));
    }
    expect(Math.max(...steps.map((s) => s.neither))).toBeGreaterThan(0);
    record('walk', steps);
  });

  it('level 0 held back (at speed): every prop inside the reach is drawn by both, none by neither', () => {
    const steps = propCutBand({ reachM: REACH, rings: RINGS, props: PROPS, eyeY: 1.7, eyeZ: 0, walk: WALK, detailHeld: true });
    for (const s of steps) {
      expect(s.neither).toBe(0);
      expect(s.both).toBe(s.drawn);
    }
    record('held', steps);
  });
});

describe('the stamped-prop cut by the levels drawn (the mask)', () => {
  const PCL = world.draw.propCellsLevel;
  const cases: Array<[string, Partial<Parameters<typeof propCutBand>[0]>]> = [
    ['walk', {}],
    ['held', { detailHeld: true }],
    // A character 60 m to the side holds level 0 round it, away from the camera.
    ['second', { secondFocus: [40, 60] }],
  ];
  it.each(cases)('%s: every prop drawn by exactly one of its model and its cells, at every step', (name, extra) => {
    expect(PCL).toBe(3);
    const steps = propCutBand({ reachM: REACH, rings: RINGS, props: PROPS, eyeY: 1.7, eyeZ: 0, walk: WALK, rule: 'after', propCellsLevel: PCL, endM: world.draw.bandEndM, ...extra });
    for (const s of steps) {
      expect([s.neither, s.both], `x ${s.x}`).toEqual([0, 0]);
      // Every prop of the stand stands inside the mesh rings: each draws as its model.
      expect(s.drawn).toBe(PROPS.length);
    }
    record(`after-${name}`, steps);
  });

  it('with prop cells drawn from level 1 (models only on level 0) a second focus still gives exactly one, and the old cut does not', () => {
    const after = propCutBand({ reachM: REACH, rings: RINGS, props: PROPS, eyeY: 1.7, eyeZ: 0, walk: WALK, rule: 'after', propCellsLevel: 1, secondFocus: [40, 60] });
    for (const s of after) expect([s.neither, s.both]).toEqual([0, 0]);
    expect(Math.max(...after.map((s) => s.cut))).toBeGreaterThan(0);
    const before = propCutBand({ reachM: REACH, rings: RINGS, props: PROPS, eyeY: 1.7, eyeZ: 0, walk: WALK, secondFocus: [40, 60] });
    expect(Math.max(...before.map((s) => s.neither))).toBeGreaterThan(0);
    record('before-second', before);
  });
});

/** The counts beside the run, for the plan's results (a bench's record, read by hand; nothing asserts it). */
function record(name: string, steps: ReturnType<typeof propCutBand>): void {
  const dir = join(homedir(), '.cache', 'thirdlight-voxel-bench', 'prop-cut-band');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ reachM: REACH, rings: RINGS, props: PROPS.length, steps }, null, 1));
}
