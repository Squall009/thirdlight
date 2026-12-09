/**
 * The stamped-prop cut against the level choice on a stand of props, the camera walked across a level-1 node's edge
 * at low (prop-cut-band.ts): what the band of props drawn by neither or by both is today. Counts, not pixels.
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

/** The counts beside the run, for the plan's results (a bench's record, read by hand; nothing asserts it). */
function record(name: string, steps: ReturnType<typeof propCutBand>): void {
  const dir = join(homedir(), '.cache', 'thirdlight-voxel-bench', 'prop-cut-band');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.json`), JSON.stringify({ reachM: REACH, rings: RINGS, props: PROPS.length, steps }, null, 1));
}
