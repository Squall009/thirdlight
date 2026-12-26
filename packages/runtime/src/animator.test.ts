/**
 * The animator state machine — transitions, conditions, exit
 * time, crossfade and blend weights, triggers and clip events.
 */
import { describe, expect, it } from 'vitest';

import { AnimatorMachine, type AnimatorControllerLike } from './animator';

const clip = (name: string, duration = 1) => ({ assetId: 'asset-0001', clip: name, duration });
const DT = 1 / 60;

function controller(extra: Partial<AnimatorControllerLike> = {}): AnimatorControllerLike {
  return {
    controllerId: 'player',
    parameters: [
      { name: 'speed', type: 'float', default: 0 },
      { name: 'grounded', type: 'bool', default: true },
      { name: 'jump', type: 'trigger' },
    ],
    states: [
      { id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: clip('idle', 2) }, speed: 1, loop: true },
      { id: 'run', name: 'Run', motion: { kind: 'clip', clip: clip('run', 0.5) }, speed: 1, loop: true },
      { id: 'jump', name: 'Jump', motion: { kind: 'clip', clip: clip('jump', 0.3) }, speed: 1, loop: false },
      { id: 'fall', name: 'Fall', motion: { kind: 'clip', clip: clip('fall', 0.6) }, speed: 1, loop: true },
    ],
    transitions: [
      { from: 'idle', to: 'run', conditions: [{ parameter: 'speed', op: 'greater', value: 0.1 }], duration: 0.1 },
      { from: 'run', to: 'idle', conditions: [{ parameter: 'speed', op: 'less', value: 0.1 }], duration: 0.1 },
      { from: '*', to: 'jump', conditions: [{ parameter: 'jump', op: 'trigger' }], duration: 0 },
      { from: 'jump', to: 'fall', conditions: [], duration: 0.05, exitTime: 1 },
      { from: 'fall', to: 'idle', conditions: [{ parameter: 'grounded', op: 'true' }], duration: 0.1 },
    ],
    entry: 'idle',
    events: [],
    ...extra,
  };
}
const run = (m: AnimatorMachine, seconds: number) => {
  const events: string[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) events.push(...m.step(DT).map((e) => e.name));
  return events;
};
const weightOf = (m: AnimatorMachine, name: string) => m.pose().clips.filter((c) => c.clip === name).reduce((s, c) => s + c.weight, 0);

describe('animator state machine', () => {
  it('starts in the entry state and loops its clip', () => {
    const m = new AnimatorMachine(controller());
    expect(m.stateName()).toBe('Idle');
    run(m, 2.5);
    const idle = m.pose().clips[0]!;
    expect(idle.clip).toBe('idle');
    expect(idle.time).toBeCloseTo(0.5, 1);
  });

  it('crossfades on a condition: weights move from source to target over the duration', () => {
    const m = new AnimatorMachine(controller());
    m.set('speed', 3);
    m.step(DT); // the transition fires and the fade starts
    run(m, 0.05);
    expect(weightOf(m, 'idle')).toBeGreaterThan(0.3);
    expect(weightOf(m, 'run')).toBeGreaterThan(0.3);
    expect(weightOf(m, 'idle') + weightOf(m, 'run')).toBeCloseTo(1, 5);
    run(m, 0.1);
    expect(m.stateName()).toBe('Run');
    expect(weightOf(m, 'run')).toBeCloseTo(1, 5);
    m.set('speed', 0);
    run(m, 0.2);
    expect(m.stateName()).toBe('Idle');
  });

  it('fires a trigger once from any state, then leaves a non-looping state at its exit time', () => {
    const m = new AnimatorMachine(controller());
    m.set('grounded', false);
    expect(m.trigger('jump')).toBe(true);
    m.step(DT);
    expect(m.stateName()).toBe('Jump');
    expect(m.get('jump')).toBe(false); // consumed
    run(m, 0.25);
    expect(m.stateName()).toBe('Jump'); // exit time 1 = 0.3 s not reached yet
    run(m, 0.2);
    expect(m.stateName()).toBe('Fall');
    run(m, 1);
    expect(m.stateName()).toBe('Fall'); // not grounded
    m.set('grounded', true);
    run(m, 0.2);
    expect(m.stateName()).toBe('Idle');
  });

  it('ignores unknown parameters and wrong types; clamps ints', () => {
    const m = new AnimatorMachine(controller({ parameters: [...controller().parameters, { name: 'count', type: 'int', default: 3 }] }), { count: 2.7, nope: 1 });
    expect(m.get('count')).toBe(2);
    expect(m.set('speed', true)).toBe(false);
    expect(m.set('grounded', 1)).toBe(false);
    expect(m.set('missing', 1)).toBe(false);
    expect(m.trigger('speed')).toBe(false);
  });

  it('blends a 1D tree by its parameter and keeps the clips in step', () => {
    const m = new AnimatorMachine(
      controller({
        states: [
          {
            id: 'move',
            name: 'Move',
            motion: { kind: 'blend1d', parameter: 'speed', children: [{ threshold: 0, clip: clip('walk', 1) }, { threshold: 4, clip: clip('run', 0.5) }] },
            speed: 1,
            loop: true,
          },
        ],
        transitions: [],
        entry: 'move',
      }),
    );
    m.set('speed', 1);
    expect(weightOf(m, 'walk')).toBeCloseTo(0.75, 5);
    expect(weightOf(m, 'run')).toBeCloseTo(0.25, 5);
    m.set('speed', 9);
    expect(weightOf(m, 'run')).toBeCloseTo(1, 5);
    m.set('speed', 2);
    run(m, 0.2);
    const [walk, runClip] = m.pose().clips;
    // Same normalized time in both clips.
    expect(walk!.time / 1).toBeCloseTo(runClip!.time / 0.5, 5);
  });

  it('scales playback by speed and a speed parameter', () => {
    const m = new AnimatorMachine(
      controller({
        parameters: [{ name: 'rate', type: 'float', default: 2 }],
        states: [{ id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: clip('idle', 4) }, speed: 0.5, speedParameter: 'rate', loop: true }],
        transitions: [],
        entry: 'idle',
      }),
    );
    run(m, 1);
    expect(m.pose().clips[0]!.time).toBeCloseTo(1, 1);
  });

  it('fires clip events each time a playing clip passes them (loops too)', () => {
    const m = new AnimatorMachine(controller({ events: [{ assetId: 'asset-0001', clip: 'idle', time: 0.5, name: 'step' }] }));
    expect(run(m, 0.4)).toEqual([]);
    expect(run(m, 0.2)).toEqual(['step']);
    expect(run(m, 2)).toEqual(['step']); // one more pass in the next loop (2 s clip)
  });

  it('is deterministic', () => {
    const a = new AnimatorMachine(controller());
    const b = new AnimatorMachine(controller());
    for (const m of [a, b]) {
      m.set('speed', 2);
      run(m, 0.37);
      m.trigger('jump');
      run(m, 0.91);
    }
    expect(a.pose()).toEqual(b.pose());
  });
});

describe('animator override layers', () => {
  /** Base: idle/run by speed. Layer "upper body" (mask spine, arm): empty until `attack`, then the attack clip once, back to empty. */
  const layered = (extra: Partial<AnimatorControllerLike['layers'] extends readonly (infer L)[] | undefined ? L : never> = {}): AnimatorControllerLike =>
    controller({
      parameters: [...controller().parameters, { name: 'attack', type: 'trigger' }, { name: 'aim', type: 'float', default: 1 }],
      layers: [
        {
          name: 'Upper body',
          mask: ['spine', 'arm'],
          weight: 1,
          states: [
            { id: 'none', name: 'None', motion: { kind: 'empty' }, speed: 1, loop: true },
            { id: 'attack', name: 'Attack', motion: { kind: 'clip', clip: clip('attack', 0.5) }, speed: 1, loop: false },
          ],
          transitions: [
            { from: 'none', to: 'attack', conditions: [{ parameter: 'attack', op: 'trigger' }], duration: 0 },
            { from: 'attack', to: 'none', conditions: [], duration: 0, exitTime: 1 },
          ],
          entry: 'none',
          ...extra,
        },
      ],
    });

  it('runs a second state machine beside the base layer and poses it with its mask and weight', () => {
    const m = new AnimatorMachine(layered());
    expect(m.layerCount()).toBe(2);
    m.set('speed', 3);
    run(m, 0.3);
    expect(m.stateName()).toBe('Run');
    expect(m.stateName(1)).toBe('None');
    let pose = m.pose();
    expect(pose.layers).toHaveLength(1);
    expect(pose.layers![0]).toMatchObject({ name: 'Upper body', mask: ['spine', 'arm'], weight: 1, state: 'None', clips: [] });
    // Attack with the upper body while running: the base keeps running.
    m.trigger('attack');
    m.step(DT);
    expect(m.stateName(1)).toBe('Attack');
    expect(m.stateName()).toBe('Run');
    expect(m.get('attack')).toBe(false);
    run(m, 0.25);
    pose = m.pose();
    expect(pose.clips.map((c) => c.clip)).toEqual(['run']);
    expect(pose.layers![0]!.clips.map((c) => c.clip)).toEqual(['attack']);
    expect(pose.layers![0]!.clips[0]!.time).toBeCloseTo(0.25 + DT, 2);
    // The attack plays once, then the layer is empty again (the base shows through).
    run(m, 0.35);
    expect(m.stateName(1)).toBe('None');
    expect(m.pose().layers![0]!.clips).toEqual([]);
    expect(m.stateName()).toBe('Run');
  });

  it('shares triggers: a trigger tested by both layers reaches both in the same step', () => {
    const c = layered();
    const both: AnimatorControllerLike = { ...c, transitions: [...c.transitions, { from: '*', to: 'jump', conditions: [{ parameter: 'attack', op: 'trigger' }], duration: 0 }] };
    const m = new AnimatorMachine(both);
    m.trigger('attack');
    m.step(DT);
    expect(m.stateName()).toBe('Jump');
    expect(m.stateName(1)).toBe('Attack');
    expect(m.get('attack')).toBe(false);
  });

  it('scales the layer weight by its weight parameter (clamped to 0–1) and fires no events at weight 0', () => {
    const c = layered({ weight: 0.5, weightParameter: 'aim', entry: 'attack', transitions: [] });
    const m = new AnimatorMachine({ ...c, events: [{ assetId: 'asset-0001', clip: 'attack', time: 0.1, name: 'hit' }] });
    expect(m.pose().layers![0]!.weight).toBeCloseTo(0.5, 6);
    m.set('aim', 4);
    expect(m.pose().layers![0]!.weight).toBe(1);
    m.set('aim', 0);
    expect(m.pose().layers![0]!.weight).toBe(0);
    expect(run(m, 0.2)).toEqual([]);
    const n = new AnimatorMachine({ ...c, events: [{ assetId: 'asset-0001', clip: 'attack', time: 0.1, name: 'hit' }] });
    expect(run(n, 0.2)).toEqual(['hit']);
  });

  it('crossfades a layer from empty: its clips ramp up from weight 0', () => {
    const m = new AnimatorMachine(layered({ transitions: [{ from: 'none', to: 'attack', conditions: [{ parameter: 'attack', op: 'trigger' }], duration: 0.2 }] }));
    m.trigger('attack');
    run(m, 0.1);
    const w = m.pose().layers![0]!.clips.reduce((s, x) => s + x.weight, 0);
    expect(w).toBeGreaterThan(0.3);
    expect(w).toBeLessThan(0.7);
    run(m, 0.2);
    expect(m.pose().layers![0]!.clips[0]!.weight).toBeCloseTo(1, 5);
  });

  it('a controller without layers poses exactly as before (no layers key)', () => {
    const m = new AnimatorMachine(controller());
    m.set('speed', 2);
    run(m, 0.5);
    expect(Object.keys(m.pose()).sort()).toEqual(['clips', 'state']);
    expect(m.layerCount()).toBe(1);
    expect(m.stateName(5)).toBe(m.stateName());
  });

  it('is deterministic with layers', () => {
    const a = new AnimatorMachine(layered());
    const b = new AnimatorMachine(layered());
    for (const m of [a, b]) {
      m.set('speed', 2);
      run(m, 0.37);
      m.trigger('attack');
      run(m, 0.21);
    }
    expect(a.pose()).toEqual(b.pose());
  });
});

describe('blend tree ground speed (homogeneous speed)', () => {
  // A walk authored at 1.4 m/s (1 s a cycle) and a run at 2.2 m/s (0.8 s a cycle), thresholds at those speeds.
  const locomotion = (speeds: boolean): AnimatorControllerLike =>
    controller({
      parameters: [{ name: 'speed', type: 'float', default: 0 }],
      states: [
        {
          id: 'move',
          name: 'Move',
          motion: { kind: 'blend1d', parameter: 'speed', children: [{ threshold: 1.4, clip: clip('walk', 1), ...(speeds ? { speed: 1.4 } : {}) }, { threshold: 2.2, clip: clip('run', 0.8), ...(speeds ? { speed: 2.2 } : {}) }] },
          speed: 1,
          loop: true,
        },
      ],
      transitions: [],
      entry: 'move',
    });
  const CLIP_SPEED: Record<string, number> = { walk: 1.4, run: 2.2 };
  const LENGTH: Record<string, number> = { walk: 1, run: 0.8 };
  /**
   * Ground the blended clips cover a second: each clip covers its authored
   * speed × the clip seconds it advanced, weighted by its blend weight.
   */
  const groundRate = (m: AnimatorMachine, seconds = 0.25): number => {
    const before = new Map(m.pose().clips.map((c) => [c.clip, c.time]));
    run(m, seconds);
    let rate = 0;
    for (const c of m.pose().clips) {
      let dt = c.time - (before.get(c.clip) ?? 0);
      if (dt < 0) dt += LENGTH[c.clip]!;
      rate += c.weight * CLIP_SPEED[c.clip]! * (dt / seconds);
    }
    return rate;
  };

  for (const x of [0.5, 1.4, 1.8, 2.2, 3]) {
    it(`plays the blended clips at the parameter's ground speed (${x} m/s)`, () => {
      const m = new AnimatorMachine(locomotion(true), { speed: x });
      expect(groundRate(m)).toBeCloseTo(x, 2);
    });
  }

  it('below 0 goes as fast the other way: a clip to the left keeps step like one to the right', () => {
    // A step of 0.5 m to either side in half a second, and standing between them.
    const child = (threshold: number, name: string, duration: number, speed: number) => ({ threshold, clip: clip(name, duration), speed });
    const sideways = controller({
      parameters: [{ name: 'side', type: 'float', default: 0 }],
      states: [{ id: 'side', name: 'Side', motion: { kind: 'blend1d', parameter: 'side', children: [child(-1, 'left', 0.5, 1), child(0, 'stand', 2, 0), child(1, 'right', 0.5, 1)] }, speed: 1, loop: true }],
      transitions: [],
      entry: 'side',
    });
    for (const [side, name] of [[-1.2, 'left'], [1.2, 'right']] as const) {
      const m = new AnimatorMachine(sideways, { side });
      run(m, 0.25);
      expect(m.pose().clips.map((c) => c.clip)).toEqual([name]);
      expect(m.pose().clips[0]!.time).toBeCloseTo(0.3, 2);
    }
  });

  it('a state speed and the machine speed still scale the matched rate', () => {
    const m = new AnimatorMachine(locomotion(true), { speed: 1.8 });
    m.setSpeed(2);
    expect(groundRate(m, 0.2)).toBeCloseTo(3.6, 2);
  });

  it('without ground speeds a tree plays as authored (one length a cycle)', () => {
    const m = new AnimatorMachine(locomotion(false), { speed: 0.5 });
    // Walk alone below its threshold: one cycle a second whatever the parameter.
    run(m, 0.5);
    expect(m.pose().clips[0]!.time).toBeCloseTo(0.5, 2);
  });

  it('a standing clip alone (blended speed 0) plays as authored', () => {
    const c = controller({
      parameters: [{ name: 'speed', type: 'float', default: 0 }],
      states: [{ id: 'move', name: 'Move', motion: { kind: 'blend1d', parameter: 'speed', children: [{ threshold: 0, clip: clip('idle', 2), speed: 0 }, { threshold: 1.4, clip: clip('walk', 1), speed: 1.4 }] }, speed: 1, loop: true }],
      transitions: [],
      entry: 'move',
    });
    const m = new AnimatorMachine(c, { speed: 0 });
    run(m, 0.5);
    expect(m.pose().clips[0]!.time).toBeCloseTo(0.5, 2);
  });
});

describe('a state whose time follows a parameter', () => {
  const climb = (loop = false): AnimatorControllerLike =>
    controller({
      parameters: [{ name: 'climbing', type: 'bool' }, { name: 'done', type: 'float', default: 0 }],
      states: [
        { id: 'idle', name: 'Idle', motion: { kind: 'clip', clip: clip('idle', 2) }, speed: 1, loop: true },
        { id: 'climb', name: 'Climb', motion: { kind: 'clip', clip: clip('climb', 4) }, speed: 3, timeParameter: 'done', loop },
      ],
      transitions: [
        { from: 'idle', to: 'climb', conditions: [{ parameter: 'climbing', op: 'true' }], duration: 0 },
        { from: 'climb', to: 'idle', conditions: [{ parameter: 'climbing', op: 'false' }], duration: 0.2 },
      ],
      events: [{ assetId: 'asset-0001', clip: 'climb', time: 2, name: 'step' }],
    });
  const climbTime = (m: AnimatorMachine): number | undefined => m.pose().clips.find((c) => c.clip === 'climb')?.time;
  const at = (m: AnimatorMachine, done: number): string[] => {
    m.set('done', done);
    return m.step(DT).map((e) => e.name);
  };

  it('is where the parameter says, whatever time passes and its speed, up to the ends of its clip', () => {
    const m = new AnimatorMachine(climb());
    m.set('climbing', true);
    at(m, 0.25);
    expect(climbTime(m)).toBe(1);
    run(m, 1);
    expect(climbTime(m)).toBe(1);
    at(m, 0.75);
    expect(climbTime(m)).toBe(3);
    at(m, 1.5);
    expect(climbTime(m)).toBe(4);
    at(m, -1);
    expect(climbTime(m)).toBe(0);
  });

  it('goes round where it loops, forward and back', () => {
    const m = new AnimatorMachine(climb(true));
    m.set('climbing', true);
    at(m, 2.25);
    expect(climbTime(m)).toBe(1);
    at(m, -0.25);
    expect(climbTime(m)).toBe(3);
  });

  it('stays where it was while it is left, though the parameter speaks of something else by then', () => {
    const m = new AnimatorMachine(climb());
    m.set('climbing', true);
    at(m, 0.5);
    m.set('climbing', false);
    at(m, 0);
    expect(climbTime(m)).toBe(2);
    expect(weightOf(m, 'climb')).toBeGreaterThan(0.8);
    run(m, 0.1);
    expect(climbTime(m)).toBe(2);
    run(m, 0.2);
    expect(climbTime(m)).toBeUndefined();
  });

  it('fires the events the parameter passes, once, and none on the way back', () => {
    const m = new AnimatorMachine(climb());
    m.set('climbing', true);
    expect(at(m, 0.4)).toEqual([]);
    expect(at(m, 0.6)).toEqual(['step']);
    expect(at(m, 0.6)).toEqual([]);
    expect(at(m, 0.3)).toEqual([]);
    expect(at(m, 1)).toEqual(['step']);
  });

  it('can be left at an exit time, holds still with the animator, and goes on from a save', () => {
    const c = climb();
    const m = new AnimatorMachine({ ...c, transitions: [c.transitions[0]!, { from: 'climb', to: 'idle', conditions: [], duration: 0, exitTime: 0.9 }] });
    m.set('climbing', true);
    at(m, 0.5);
    m.setSpeed(0);
    at(m, 0.7);
    expect(climbTime(m)).toBe(2);
    const again = new AnimatorMachine(c);
    again.restore(m.save());
    expect(climbTime(again)).toBe(2);
    m.setSpeed(1);
    at(m, 0.95);
    expect(m.stateName()).toBe('Climb');
    m.set('climbing', false);
    at(m, 0.95);
    expect(m.stateName()).toBe('Idle');
  });
});

describe('animator start time and play time', () => {
  it('starts every layer\'s entry state at the given normalized time', () => {
    const m = new AnimatorMachine(controller(), {}, 0.25);
    // Idle is 2 s long: a quarter in is 0.5 s.
    expect(m.pose().clips[0]!.time).toBeCloseTo(0.5, 6);
  });

  it('play() starts the new state at the given normalized time', () => {
    const m = new AnimatorMachine(controller());
    expect(m.play('Fall', 0, 0, 0.5)).toBe(true);
    expect(m.stateName()).toBe('Fall');
    expect(m.pose().clips[0]).toMatchObject({ clip: 'fall' });
    expect(m.pose().clips[0]!.time).toBeCloseTo(0.3, 6);
    expect(m.play('Fall', 0, 0, -1)).toBe(false);
    expect(m.play('Fall', 0, 0, Number.NaN)).toBe(false);
    expect(m.play('Fall', 0, 5, 0)).toBe(false);
  });
});
