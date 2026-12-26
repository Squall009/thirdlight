/**
 * A follow camera and what comes between it and its player, through the
 * production game host on the Rapier backend: a crate that flies by, somebody
 * who walks by and a lift that passes. The camera looks past what comes and
 * goes and moves in front of the rest, and a collider can say otherwise of
 * itself. A first person's lean stops at all of them.
 */
import { afterEach, describe, expect, it } from 'vitest';

import type { Mode } from '../m22-worker/harness';
import { onStep, play } from './bodies-kit';
import { block, holdMove, HZ, STAND_Y, T, type Any, type Run } from './character-kit';

const runs: Run[] = [];
afterEach(async () => {
  for (const run of runs.splice(0)) await run.h.dispose();
});

/** Six metres behind the player (+Z) and a little above: 1.4 m up at three metres, 1.6 m at four. */
const CAMERA: Any = { id: 'cam-follow', components: { transform: T([0, 3, 8]), virtualCamera: { rig: 'follow', priority: 10, target: 'player-0001', distance: 6, yaw: 0, pitch: 10 } } };
type Says = 'stop' | 'pass' | null;
/** An object, its collider saying what a follow camera does at it. */
const saying = (e: Any, camera: Says): Any => (camera === null ? e : { ...e, components: { ...e.components, collider: { ...e.components.collider, camera } } });

/** A crate thrown across the view half a second in, somebody with a tall load who walks through it after two seconds and a lift that passes after four. */
const passers = (crate: Says, load: Says, lift: Says): Any[] => {
  const box = block('crate', [-5, 0.5, 3], [0.3, 0.3, 0.3]);
  return [
    CAMERA,
    saying({ ...box, components: { ...box.components, physicsBody: { mass: 20 } } }, crate),
    { id: 'person', components: { transform: T([-4, STAND_Y, 4]), characterBody: {}, patrol: { mode: 'waypoints', waypoints: [[8, 0, 0]], speed: 2 } } },
    saying({ id: 'load', parentId: 'person', components: { transform: T([0, 0.5, 0]), collider: { shape: { type: 'box', hx: 0.3, hy: 0.5, hz: 0.3 } } } }, load),
    saying({ ...block('lift', [-8, 1, 2], [0.3, 1, 0.3]), components: { ...block('lift', [-8, 1, 2], [0.3, 1, 0.3]).components, mover: { waypoints: [[12, 0, 0]], speed: 2, mode: 'once' } } }, lift),
  ];
};
const THROWS = onStep("if (s === 5) ctx.body.setVelocity('crate', [10, 6.8, 0]);");
/** The seconds each of them is in the view, and a little round it. */
const PASSING = [[0.3, 1], [1.6, 2.6], [3.6, 4.6]] as const;
const STEPS = 4.7 * HZ;

/** How far the camera moved from its place while each of the three passed (m), and that place. */
async function passed(mode: Mode, things: Any[]): Promise<{ by: number[]; place: readonly number[]; run: Run }> {
  const run = await play(mode, things, STEPS, { script: THROWS, start: [0, STAND_Y, 0] });
  runs.push(run);
  expect(run.errors).toEqual([]);
  if (mode === 'worker') return { by: [], place: [], run };
  const place = run.at(20).view.position;
  const moved = (step: number): number => Math.hypot(...run.at(step).view.position.map((v, k) => v - place[k]!));
  const by = PASSING.map(([from, to]) => Math.max(...Array.from({ length: Math.round((to - from) * HZ) }, (_, i) => moved(Math.round(from * HZ) + i))));
  return { by, place, run };
}

describe('what comes between a follow camera and its player', () => {
  it('looks past a crate that flies by and somebody who walks by, and moves in front of a lift', async () => {
    const { by, place, run } = await passed('single', passers(null, null, null));
    // Its whole six metres.
    expect(Math.hypot(place[0]!, place[1]! - STAND_Y, place[2]!)).toBeCloseTo(6, 3);
    expect(by[0]).toBeLessThan(0.001);
    expect(by[1]).toBeLessThan(0.001);
    expect(by[2]).toBeGreaterThan(3);
    // The simulation worker sees it the same.
    const worker = await passed('worker', passers(null, null, null));
    expect(worker.run.digests).toEqual(run.digests);
  });

  it('does what a collider says of itself: stops in front of a crate and somebody, looks past a lift and a pane of glass', async () => {
    const glass = saying(block('glass', [0, 1.5, 1.2], [3, 1.5, 0.02]), 'pass');
    const { by, place } = await passed('single', [...passers('stop', 'stop', 'pass'), glass]);
    expect(Math.hypot(place[0]!, place[1]! - STAND_Y, place[2]!)).toBeCloseTo(6, 3);
    expect(by[0]).toBeGreaterThan(2);
    expect(by[1]).toBeGreaterThan(1);
    expect(by[2]).toBeLessThan(0.001);
  });

  it('a body of several objects says it once, for all of them', async () => {
    // A post on a crate stands in the view from the start.
    const at = async (own: Says, post: Says): Promise<number> => {
      const box = block('base', [0, 0.2, 3], [0.4, 0.2, 0.4]);
      const run = await play('single', [
        CAMERA,
        saying({ ...box, components: { ...box.components, physicsBody: { mass: 200 } } }, own),
        saying({ ...block('post', [0, 1.2, 0], [0.1, 1, 0.1]), parentId: 'base' }, post),
      ], 60, { start: [0, STAND_Y, 0] });
      runs.push(run);
      expect(run.errors).toEqual([]);
      return Math.hypot(...run.at(50).view.position.map((v, k) => v - [0, STAND_Y, 0][k]!));
    };
    expect(await at(null, 'stop')).toBeCloseTo(6, 3);
    expect(await at('stop', 'pass')).toBeLessThan(3);
  });

  it('a lean is stopped by a crate beside the head all the same', async () => {
    const eyes: Any = { id: 'eyes-0001', components: { transform: T([0, 3, 8]), virtualCamera: { rig: 'firstPerson', priority: 10, target: 'player-0001', leanAction: 'lean' } } };
    const tall = block('crate', [-0.75, 0.95, 0], [0.3, 0.95, 0.3]);
    const leaned = async (extra: Any[]): Promise<number> => {
      const run = await play('single', [eyes, ...extra], 90, { start: [0, STAND_Y, 0], replay: holdMove(90, 0, 0, () => ({ actions: { lean: { v: 1, p: 'held' } } })) });
      runs.push(run);
      expect(run.errors).toEqual([]);
      // Facing +Z its right is −X.
      return -run.at(80).view.position[0]!;
    };
    const free = await leaned([]);
    const held = await leaned([{ ...tall, components: { ...tall.components, physicsBody: { mass: 400 } } }]);
    // The eyes stay their clearance (0.2 m) from its side, 0.45 m away.
    expect(free).toBeGreaterThan(0.3);
    expect(held).toBeCloseTo(0.25, 1);
    expect(held).toBeLessThan(free - 0.05);
  });
});
