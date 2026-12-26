/**
 * Obstacles a character jumps over, through the production composition: with a
 * jump pressed before one it passes over a low, shallow obstacle and comes
 * down behind it at the speed it came, or lands on a deep one; it goes over a
 * parapet and flies on where the floor behind is lower, and onto it where
 * there is none; a jump pressed too early passes over in the air; and where
 * there is no way over, a jump is a jump. Page and worker agree to the step.
 */
import { describe, expect, it } from 'vitest';

import { block, firstOf, marked, movesOf, play, sceneOf, STAND_Y, type Any, type Played, type Pressed } from './kit';

const between = (s: number, a: number, b: number): boolean => s >= a && s < b;
/** A fence across the way at z −3, 0.9 m high and 0.2 m deep. */
const fence = marked(block('fence-0001', [0, 0.45, -3], [2, 0.45, 0.1]));
const START = [0, STAND_Y, 0];
/** Forward, with a jump pressed at step `at`, at a walk (2 m/s) or a run (4 m/s). */
const forward = (at: number, run = false, until = 260): ((s: number) => Pressed) => (s) => ({ y: s < until ? 1 : 0, jump: between(s, at, at + 8), ...(run ? { actions: { run: true } } : {}) });
const over = async (controller: Any, things: Any[], script: (s: number) => Pressed, steps = 300): Promise<Played> => play('single', sceneOf(controller, START, things), script, steps);

describe('a low obstacle', () => {
  it('is passed over at a run without losing speed', async () => {
    const p = await over({}, [fence], forward(66, true));
    expect(p.errors).toEqual([]);
    expect(movesOf(p.steps)).toEqual(['vault']);
    const start = firstOf(p.steps, 'vault');
    const end = p.steps.findIndex((s, i) => i > start && s.move === null);
    // Down on the floor behind it, not on it.
    expect(p.steps[end]!.z).toBeLessThan(-3.1 - 0.3);
    expect(p.steps[end]!.y).toBeCloseTo(STAND_Y, 1);
    // Its lower end stays over the top all the way across.
    for (const s of p.steps.slice(start, end)) if (Math.abs(s.z + 3) < 0.1) expect(s.y - 0.9).toBeGreaterThan(0.9);
    const after = Array.from({ length: 10 }, (_, i) => (p.steps[end + 4 + i]!.z - p.steps[end + 5 + i]!.z) * 120);
    expect(Math.max(...after)).toBeCloseTo(4, 1);
    expect(after.filter((v) => v > 3.9).length).toBeGreaterThan(8);
    // Over the way of about 2.5 m it was no slower than 3 m/s.
    expect((end - start) / 120).toBeLessThan(0.9);
  });

  it('is passed over at a walk and from a stand', async () => {
    const walk = await over({}, [fence], forward(130));
    expect(movesOf(walk.steps)).toEqual(['vault']);
    expect(walk.steps[299]!.z).toBeLessThan(-3.4);
    const stand = await play('single', sceneOf({}, [0, STAND_Y, -2.4], [fence]), (s) => ({ y: between(s, 58, 62) ? 1 : 0, jump: between(s, 60, 66) }), 220);
    expect(movesOf(stand.steps)).toEqual(['vault']);
    expect(stand.steps[219]!.z).toBeLessThan(-3.4);
    expect(stand.steps[219]).toMatchObject({ grounded: true });
  });

  it('is passed over slantwise, going on the way it went', async () => {
    const p = await over({}, [marked(block('fence-0001', [0, 0.45, -3], [6, 0.45, 0.1]))], (s) => ({ y: s < 260 ? 0.8 : 0, x: s < 260 ? 0.6 : 0, jump: between(s, 80, 88), actions: { run: true } }));
    expect(movesOf(p.steps)).toEqual(['vault']);
    const start = firstOf(p.steps, 'vault');
    const end = p.steps.findIndex((s, i) => i > start && s.move === null);
    const [a, b] = [p.steps[start]!, p.steps[end]!];
    expect((b.x - a.x) / (a.z - b.z)).toBeCloseTo(0.75, 1);
  });

  it('too deep to pass over is landed on', async () => {
    const deep = marked(block('deck-0001', [0, 0.45, -4.9], [2, 0.45, 2]));
    const p = await over({}, [deep], forward(66, true, 110), 200);
    expect(movesOf(p.steps)).toEqual(['vault']);
    expect(p.steps[199]).toMatchObject({ grounded: true });
    expect(p.steps[199]!.y).toBeCloseTo(0.9 + STAND_Y, 2);
  });

  it('that a jump was pressed too early for is passed over in the air; a deep one is climbed onto', async () => {
    const early = await over({}, [fence], forward(50, true));
    expect(movesOf(early.steps)).toEqual(['vault']);
    expect(early.steps[firstOf(early.steps, 'vault') - 1]!.grounded).toBe(false);
    expect(early.steps[299]!.z).toBeLessThan(-3.4);
    const deep = await over({}, [marked(block('deck-0001', [0, 0.45, -4.9], [2, 0.45, 2]))], forward(100, false, 180), 260);
    expect(movesOf(deep.steps)).toEqual(['climbUp']);
    expect(deep.steps[259]!.y).toBeCloseTo(0.9 + STAND_Y, 2);
  });
});

describe('what is behind it', () => {
  // A roof 2 m up that ends at z −3 with a parapet 0.8 m high on its rim.
  const roof = block('roof-0001', [0, 1, 0], [3, 1, 3]);
  const parapet = marked(block('parapet-0001', [0, 2.4, -2.9], [3, 0.4, 0.1]));
  const onRoof = (extra: Any[]): { snapshot: Any; physics: Any } => sceneOf({}, [0, 2 + STAND_Y, 0], [roof, parapet, ...extra]);

  it('a lower floor: it goes over and flies on', async () => {
    const p = await play('single', onRoof([]), forward(66, true), 300);
    expect(movesOf(p.steps)).toEqual(['vault']);
    const end = p.steps.findIndex((s, i) => i > firstOf(p.steps, 'vault') && s.move === null);
    expect(p.steps[end]!.grounded).toBe(false);
    expect(p.steps[end]!.y).toBeGreaterThan(STAND_Y + 1.5);
    expect(p.steps[299]).toMatchObject({ grounded: true });
    expect(p.steps[299]!.y).toBeCloseTo(STAND_Y, 2);
  });

  it('nothing within 3 m: it lands on the parapet and looks down', async () => {
    const tower = block('tower-0001', [0, 5, 0], [3, 5, 3]);
    const rim = marked(block('parapet-0001', [0, 10.4, -2.9], [3, 0.4, 0.1]));
    const p = await play('single', sceneOf({}, [0, 10 + STAND_Y, 0], [tower, rim]), forward(120, false, 150), 260);
    expect(movesOf(p.steps)).toEqual(['vault']);
    expect(p.steps[259]).toMatchObject({ grounded: true });
    expect(p.steps[259]!.y).toBeCloseTo(10.8 + STAND_Y, 2);
  });
});

describe('no way over', () => {
  it('a beam over it, a fence higher than the vault height, or an obstacle that is not marked: a jump is a jump', async () => {
    const beam = block('beam-0001', [0, 1.6, -3], [2, 0.3, 0.5]);
    const high = marked(block('fence-0001', [0, 0.7, -3], [2, 0.7, 0.1]), { ledges: false });
    for (const things of [[fence, beam], [high], [block('fence-0001', [0, 0.45, -3], [2, 0.45, 0.1])], [marked(fence, { vault: false, ledges: false })]]) {
      const p = await over({}, things, forward(130), 260);
      expect(movesOf(p.steps)).toEqual([]);
      expect(Math.max(...p.steps.slice(130, 200).map((s) => s.y))).toBeGreaterThan(STAND_Y + 0.3);
      expect(p.steps[259]!.z).toBeGreaterThan(-3);
    }
  });

  it('higher than the vault height, it pulls itself up onto the edge it reaches from the ground', async () => {
    const p = await over({}, [marked(block('crate-0001', [0, 0.75, -4], [2, 0.75, 1.1]))], forward(130, false, 140), 300);
    expect(movesOf(p.steps)).toEqual(['climbUp']);
    expect(p.steps[299]!.y).toBeCloseTo(1.5 + STAND_Y, 2);
  });
});

describe('the page and the worker', () => {
  it('agree to the step on a run over three obstacles', async () => {
    const scene = sceneOf({}, START, [fence, marked(block('crate-0001', [0, 0.35, -6.5], [1, 0.35, 0.5])), marked(block('wall-0001', [0, 0.5, -10], [2, 0.5, 0.15]))]);
    const script = (s: number): Pressed => ({ y: s < 460 ? 1 : 0, jump: between(s, 66, 74) || between(s, 170, 178) || between(s, 305, 313), actions: { run: true } });
    const [page, worker] = await Promise.all([play('single', scene, script, 480), play('worker', scene, script, 480)]);
    expect(movesOf(page.steps)).toEqual(['vault', 'vault', 'vault']);
    expect(page.steps[479]!.z).toBeLessThan(-10.5);
    expect(worker.digests).toEqual(page.digests);
    expect(worker.errors).toEqual([]);
  });
});
