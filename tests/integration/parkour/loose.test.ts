/**
 * Loose objects (crates physics moves) a character climbs, through the
 * production composition: it jumps over one and climbs onto one without
 * knocking it about, and hangs from one that slides and turns as if it were
 * a part of it. Page and worker agree to the step.
 */
import { describe, expect, it } from 'vitest';

import { behaviorModule, block, marked, movesOf, play, sceneOf, STAND_Y, transformOf, type Any, type Mode, type Played, type Pressed, type Step } from './kit';

const between = (s: number, a: number, b: number): boolean => s >= a && s < b;

/** A marked crate physics moves. */
function crate(at: number[], half: number[], body: Any): Any {
  const b = marked(block('crate-0001', at, half));
  b.components.physicsBody = body;
  return b;
}

interface Pose {
  readonly position: number[];
  readonly rotation: number[];
}
/** How far a body's own up leans from the world's (degrees). */
const lean = (p: Pose): number => (Math.acos(Math.min(1, 1 - 2 * (p.rotation[0]! ** 2 + p.rotation[2]! ** 2))) * 180) / Math.PI;
/** Which way a body that stands upright is turned (rad), and where the character is in its own space. */
const turned = (p: Pose): number => 2 * Math.atan2(p.rotation[1]!, p.rotation[3]!);
function within(p: Pose, s: Step): number[] {
  const [x, z] = [s.x - p.position[0]!, s.z - p.position[2]!];
  const a = turned(p);
  return [x * Math.cos(a) - z * Math.sin(a), s.y - p.position[1]!, x * Math.sin(a) + z * Math.cos(a)];
}

/** A scene with a crate, played; the crate's place after each step. `script`: what a script does each step (`s`). */
async function withCrate(mode: Mode, start: number[], box: Any, pressed: (s: number) => Pressed, steps: number, script?: string): Promise<Played & { poses: Pose[] }> {
  const poses: Pose[] = [];
  const mod = script === undefined ? null : behaviorModule('pusher', `export default { instantiate() { return {}; }, step(_state, ctx) { const s = ctx.stepIndex; if (ctx.phase === 'intent') { ${script} } } };`);
  const things = mod === null ? [box] : [box, { id: 'pusher-0001', components: { transform: transformOf([0, 0, 0]), behavior: { behaviorId: 'pusher', values: {} } } }];
  const played = await play(mode, sceneOf({}, start, things), pressed, steps, mod === null ? {} : { behaviors: [{ ...mod, row: { ...mod.row, ownedTransforms: [] } }] }, 'player-0001', undefined, (rt) => {
    const t = rt.curr.get('crate-0001');
    poses.push({ position: [...t.position], rotation: [...t.rotation] });
  });
  expect(played.errors).toEqual([]);
  return { ...played, poses };
}

describe('a loose crate', () => {
  it('is jumped over, and stays where it is', async () => {
    const p = await withCrate('single', [0, STAND_Y, 0], crate([0, 0.45, -3], [0.45, 0.45, 0.45], { mass: 60 }), (s) => ({ y: s < 260 ? 1 : 0, jump: between(s, 60, 68), actions: { run: true } }), 300);
    expect(movesOf(p.steps)).toEqual(['vault']);
    expect(p.steps[299]!.z).toBeLessThan(-3.8);
    const end = p.poses[299]!;
    expect(Math.hypot(end.position[0]!, end.position[2]! + 3)).toBeLessThan(0.02);
    expect(Math.max(...p.poses.map(lean))).toBeLessThan(1);
  });

  it('as tall as a wall is climbed, and does not tip', async () => {
    const p = await withCrate('single', [0, STAND_Y, -2.4], crate([0, 1, -4], [1, 1, 1], { mass: 300 }), (s) => ({ y: between(s, 100, 220) ? 1 : 0, jump: between(s, 60, 66) }), 260);
    expect(movesOf(p.steps)).toEqual(['climbUp']);
    expect(p.steps[259]).toMatchObject({ grounded: true });
    expect(p.steps[259]!.y).toBeCloseTo(2 + STAND_Y, 1);
    expect(Math.max(...p.poses.map(lean))).toBeLessThan(1);
  });

  it('takes along what hangs from it, as it slides and turns', async () => {
    // On a slippery floor.
    const slide = "if (s === 140) ctx.body.setVelocity('crate-0001', [1.5, 0, -0.5], [0, 0.8, 0]);";
    const box = crate([0, 1.2, -4], [1, 1.2, 1], { mass: 200, friction: 0 });
    const pressed = (s: number): Pressed => ({ y: between(s, 10, 40) ? 1 : 0, jump: between(s, 60, 66) });
    const p = await withCrate('single', [0, STAND_Y, -2], box, pressed, 300, slide);
    expect(movesOf(p.steps)).toEqual(['jumpUp', 'hang']);
    const [before, after] = [p.poses[138]!, p.poses[299]!];
    // It went a good way and turned.
    expect(after.position[0]!).toBeGreaterThan(1);
    expect(Math.abs(turned(after))).toBeGreaterThan(0.5);
    // The hands never left their place on it.
    const [a, b] = [within(before, p.steps[138]!), within(after, p.steps[299]!)];
    expect(Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!, b[2]! - a[2]!)).toBeLessThan(0.01);
    const worker = await withCrate('worker', [0, STAND_Y, -2], box, pressed, 300, slide);
    expect(worker.digests).toEqual(p.digests);
  }, 90_000);
});
