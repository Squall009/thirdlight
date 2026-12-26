/**
 * What the climbing moves tell of themselves, through the production
 * composition: how much of a climb up and of a vault is done goes by where
 * the body is over the edge, the same at every height, depth and speed; how
 * fast a move goes to its right and up; and an animation timed by it is where
 * the body is, in the page and in the worker.
 */
import { describe, expect, it } from 'vitest';

import { block, firstOf, marked, movesOf, play, sceneOf, STAND_Y, type Any, type Pressed, type Step } from './kit';

/** Something with its near edge at z −2, so high and so deep. */
const RIM = -2;
const deck = (top: number, deep = 4, mark: Any = {}): Any => marked(block('deck-0001', [0, top / 2, RIM - deep / 2], [3, top / 2, deep / 2]), mark);

/** The progress at which the body crosses a line `behind` metres behind the near edge. */
function progressOver(steps: readonly Step[], behind = 0): number {
  const k = steps.findIndex((s) => s.z <= RIM - behind);
  const [a, b] = [steps[k - 1]!, steps[k]!];
  const f = (a.z - (RIM - behind)) / (a.z - b.z);
  return a.progress + (b.progress - a.progress) * f;
}
/** The progress at which the body is so far under the edge (its origin's height, m). */
function progressAt(steps: readonly Step[], y: number): number {
  const k = steps.findIndex((s) => s.y >= y);
  const [a, b] = [steps[k - 1]!, steps[k]!];
  return a.progress + ((b.progress - a.progress) * (y - a.y)) / (b.y - a.y);
}
const rises = (steps: readonly Step[]): boolean => steps.every((s, i) => i === 0 || s.progress >= steps[i - 1]!.progress);

describe('how much of a climb up is done', () => {
  /** The steps of the climb onto a deck so high. */
  async function climb(top: number, start: number, script: (s: number) => Pressed): Promise<Step[]> {
    const p = await play('single', sceneOf({}, [0, STAND_Y, start], [deck(top)]), script, 330);
    expect(p.errors).toEqual([]);
    expect(p.steps[329]!.y).toBeCloseTo(top + STAND_Y, 2);
    return p.steps.filter((s) => s.move === 'climbUp');
  }
  const jumpAt = (at: number, run = false) => (s: number): Pressed => ({ y: s < 150 ? 1 : 0, jump: s >= at && s < at + 8, ...(run ? { actions: { run: true } } : {}) });

  it('goes by where the body is over the edge, at every height', async () => {
    const hang = await climb(2.9, -1, (s) => ({ y: s < 60 || (s > 150 && s < 200) ? 1 : 0, jump: s > 30 && s < 40 }));
    const chest = await climb(1.5, -1.2, jumpAt(30));
    const knee = await climb(0.9, 1, jumpAt(66, true));
    for (const steps of [hang, chest, knee]) {
      expect(rises(steps)).toBe(true);
      expect(progressOver(steps)).toBeCloseTo(0.85, 2);
      expect(steps[steps.length - 1]!.progress).toBeGreaterThan(0.97);
    }
    // From a hang it is the whole move; from the ground onto something lower it starts part of the way.
    expect(hang[0]!.progress).toBeLessThan(0.01);
    expect(chest[0]!.progress).toBeGreaterThan(0.1);
    expect(knee[0]!.progress).toBeGreaterThan(chest[0]!.progress + 0.1);
    // At the same height under the edge or over it the one is where the other is.
    for (const y of [-0.4, 0, 0.3, 0.6]) expect(progressAt(chest, 1.5 + y)).toBeCloseTo(progressAt(hang, 2.9 + y), 2);
    for (const y of [0.1, 0.3, 0.6]) expect(progressAt(knee, 0.9 + y)).toBeCloseTo(progressAt(hang, 2.9 + y), 2);
  });
});

describe('how much of a vault is done', () => {
  it.each([
    [0.6, 0.2],
    [0.9, 0.6],
    [1.1, 1.1],
  ])('is a third over the near edge and two thirds over the far one: %s m high, %s m deep', async (top, deep) => {
    const p = await play('single', sceneOf({}, [0, STAND_Y, 1], [deck(top, deep)]), (s) => ({ y: s < 150 ? 1 : 0, jump: s >= 66 && s < 74, actions: { run: true } }), 220);
    expect(movesOf(p.steps)).toEqual(['vault']);
    const steps = p.steps.filter((s) => s.move === 'vault');
    expect(rises(steps)).toBe(true);
    // Within what a step of 3 cm makes of it.
    expect(Math.abs(progressOver(steps) - 1 / 3)).toBeLessThan(0.02);
    expect(Math.abs(progressOver(steps, deep) - 2 / 3)).toBeLessThan(0.02);
    expect(steps[steps.length - 1]!.progress).toBeGreaterThan(0.97);
  });
});

describe('how fast a move goes', () => {
  it('up a wall it jumps at, along an edge, and on round its corners', async () => {
    const box = marked(block('box-0001', [0, 1.45, -3], [1, 1.45, 1]));
    const p = await play('single', sceneOf({}, [0, STAND_Y, -1], [box]), (s) => ({ y: s < 60 ? 1 : 0, x: s >= 100 ? -1 : 0, jump: s > 30 && s < 40 }), 500);
    expect(p.errors).toEqual([]);
    const jump = p.steps[firstOf(p.steps, 'jumpUp') + 3]!;
    expect(jump.up).toBeGreaterThan(2);
    const [hang, corner] = [p.steps.filter((s) => s.move === 'hang'), p.steps.filter((s) => s.move === 'corner')];
    expect(new Set(hang.map((s) => s.progress))).toEqual(new Set([1]));
    expect(hang[60]!.along).toBeCloseTo(-1.2, 2);
    expect(corner.length).toBeGreaterThan(20);
    for (const s of corner) {
      // As fast as along the edge, less where it turns.
      expect(s.along).toBeLessThan(-1);
      expect(s.along).toBeGreaterThan(-1.3);
      expect(Math.abs(s.up)).toBeLessThan(0.01);
    }
  });
});

describe('an animation timed by the moves', () => {
  const clip = (name: string): Any => ({ kind: 'clip', clip: { assetId: 'asset-0001', clip: name, duration: 2 } });
  const when = (move: number): Any[] => [{ parameter: 'parkour', op: 'equals', value: move }];
  const CONTROLLER: Any = {
    controllerId: 'climber',
    name: 'Climber',
    parameters: [{ name: 'parkour', type: 'int', default: 0 }, { name: 'parkourProgress', type: 'float', default: 0 }],
    states: [
      { id: 'idle', name: 'Idle', motion: clip('idle'), speed: 1, loop: true },
      { id: 'hang', name: 'Hang', motion: clip('hang'), speed: 1, loop: true },
      { id: 'up', name: 'Up', motion: clip('up'), speed: 1, timeParameter: 'parkourProgress', loop: false },
    ],
    transitions: [
      { from: '*', to: 'hang', conditions: when(2), duration: 0.1 },
      { from: '*', to: 'up', conditions: when(4), duration: 0.1 },
      { from: 'up', to: 'idle', conditions: when(0), duration: 0.2 },
    ],
    entry: 'idle',
    events: [],
  };
  const script = (s: number): Pressed => ({ y: s < 60 || (s > 150 && s < 200) ? 1 : 0, jump: s > 30 && s < 40 });
  function scene(): { snapshot: Any; physics: Any } {
    const made = sceneOf({}, [0, STAND_Y, -1], [deck(2.9)]);
    const player = made.entities.find((e) => e.id === 'player-0001')!;
    player.components.model = { asset: { assetId: 'asset-0001' } };
    player.components.animator = { controller: 'climber' };
    return { physics: made.physics, snapshot: { ...made.snapshot, animators: [CONTROLLER] } };
  }

  it('is where the body is all the way up, and stays at its end while the next state takes over', async () => {
    const poses: Any[] = [];
    const p = await play('single', scene(), script, 330, {}, 'player-0001', undefined, (rt) => poses.push(rt.animators.poseOf('player-0001')));
    expect(p.errors).toEqual([]);
    const time = (k: number): number | undefined => poses[k]!.clips.find((c: Any) => c.clip === 'up')?.time;
    const first = firstOf(p.steps, 'climbUp');
    const end = p.steps.findIndex((s, i) => i > first && s.move === null);
    for (let k = first; k < end; k += 1) expect(time(k)).toBeCloseTo(2 * p.steps[k]!.progress, 6);
    // While the next state takes over it stays at its end.
    expect(time(end)).toBeCloseTo(2 * p.steps[end - 1]!.progress, 6);
    expect(time(end + 20)).toBe(time(end));
    expect(time(end + 30)).toBeUndefined();
    expect(poses[end + 30]!.state).toBe('Idle');
  });

  it('and the same in the worker', async () => {
    const [page, worker] = await Promise.all([play('single', scene(), script, 330), play('worker', scene(), script, 330)]);
    expect(movesOf(page.steps)).toEqual(['jumpUp', 'hang', 'climbUp']);
    expect(worker.digests).toEqual(page.digests);
    expect(worker.errors).toEqual([]);
  });
});
