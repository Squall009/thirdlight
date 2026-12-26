/**
 * An animator that runs only now and then goes through the same states as one
 * that runs in every step, and sends the same events at the same times.
 */
import { describe, expect, it } from 'vitest';

import { AnimatorMachine, type AnimatorControllerLike } from './animator';
import { mulberry32 } from '@thirdlight/shared';

const HZ = 120;
/** s: how far apart the two may be after `changes` of state: the one that runs in every step leaves a state, and is there in the next, a step late each. */
const apart = (changes: number): number => (2 + 2 * changes) / HZ + 1e-6;
const clip = (name: string, duration: number) => ({ assetId: 'person', clip: name, duration });
const state = (id: string, duration: number, loop: boolean, speed = 1): AnimatorControllerLike['states'][number] => ({ id, name: id, motion: { kind: 'clip', clip: clip(id, duration) }, speed, loop });

/** Somebody who walks, and reels when bumped (and stands up in two moves). */
const PERSON: AnimatorControllerLike = {
  controllerId: 'person',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'bumped', type: 'trigger' }],
  states: [state('stand', 2.5, true), state('walk', 1.04, true), state('reel', 0.3, false), state('recover', 0.35, false, 1.4)],
  transitions: [
    { from: '*', to: 'reel', conditions: [{ parameter: 'bumped', op: 'trigger' }], duration: 0.05 },
    { from: 'reel', to: 'recover', conditions: [], duration: 0.05, exitTime: 0.9 },
    { from: 'recover', to: 'stand', conditions: [], duration: 0.1, exitTime: 1 },
    { from: 'stand', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.2 }], duration: 0.2 },
    { from: 'walk', to: 'stand', conditions: [{ parameter: 'speed', op: 'less', value: 0.2 }], duration: 0.2 },
  ],
  entry: 'stand',
  events: [
    { assetId: 'person', clip: 'walk', time: 0.1, name: 'left' },
    { assetId: 'person', clip: 'walk', time: 0.62, name: 'right' },
    { assetId: 'person', clip: 'reel', time: 0.02, name: 'ouch' },
    { assetId: 'person', clip: 'recover', time: 0.3, name: 'up' },
  ],
  layers: [
    {
      name: 'Hands',
      mask: ['hand'],
      weight: 1,
      states: [state('rest', 1.7, true), state('fend', 0.4, false)],
      transitions: [
        { from: 'rest', to: 'fend', conditions: [{ parameter: 'bumped', op: 'trigger' }], duration: 0.05 },
        { from: 'fend', to: 'rest', conditions: [], duration: 0.05, exitTime: 1 },
      ],
      entry: 'rest',
    },
  ],
};

interface Heard {
  readonly name: string;
  readonly at: number;
}

/** What one hears of `m` in `steps` steps from the second `from` on, taken in one. */
const heard = (m: AnimatorMachine, steps: number, from: number): Heard[] => m.step(steps / HZ).map((e) => ({ name: e.name, at: from + steps / HZ - e.ago }));

describe('an animator that runs now and then', () => {
  it('comes to the same states and sends the same events at about the same times, whatever happens to it', () => {
    const random = mulberry32(7);
    const often = new AnimatorMachine(PERSON);
    const seldom = new AnimatorMachine(PERSON);
    const [all, some]: [Heard[], Heard[]] = [[], []];
    const states = new Set<string>();
    let calm = 0;
    /** Since the last bump: that begins for both at once. */
    let changes = 0;
    let same = 0;
    for (let at = 0; at < 400 * HZ; ) {
      if (random() < 0.05) {
        const speed = random() < 0.5 ? 0 : 1.4;
        for (const m of [often, seldom]) m.set('speed', speed);
        calm = 0;
      }
      // (A bump is missed by who is on their way from one state to another: a matter of one step.)
      const still = often.pose().clips.length === 1 && seldom.pose().clips.length === 1 && often.stateName() === seldom.stateName();
      if (random() < 0.03 && still) {
        for (const m of [often, seldom]) m.trigger('bumped');
        calm = changes = 0;
      }
      const steps = 12 + Math.floor(random() * 19);
      for (let i = 0; i < steps; i += 1) {
        const before = often.stateName();
        all.push(...heard(often, 1, (at + i) / HZ));
        if (often.stateName() !== before) changes += 1;
      }
      some.push(...heard(seldom, steps, at / HZ));
      at += steps;
      calm += steps / HZ;
      // After a change (the longest takes most of a second) both are in the same state, about as far in it.
      states.add(often.stateName());
      if (calm < 1.5) continue;
      const [a, b] = [often.pose(), seldom.pose()];
      if (a.clips.length > 1 || b.clips.length > 1) continue;
      same += 1;
      expect(b.state).toBe(a.state);
      expect(b.layers![0]!.state).toBe(a.layers![0]!.state);
      const { duration } = (PERSON.states.find((s) => s.id === a.clips[0]!.clip)!.motion as { clip: { duration: number } }).clip;
      const between = Math.abs(a.clips[0]!.time - b.clips[0]!.time);
      expect(Math.min(between, duration - between)).toBeLessThan(apart(changes));
    }
    expect([...states].sort()).toEqual(['recover', 'reel', 'stand', 'walk']);
    expect(same).toBeGreaterThan(200);
    // Nothing is left out, and nothing said twice (but where somebody stops as a foot comes down, one may hear it and the other not).
    const lone = (of: readonly Heard[], among: readonly Heard[]): Heard[] => of.filter((e) => !among.some((o) => o.name === e.name && Math.abs(o.at - e.at) < apart(4)));
    for (const name of ['left', 'right', 'ouch', 'up']) expect(all.filter((e) => e.name === name).length, name).toBeGreaterThan(8);
    for (const missed of [lone(all, some), lone(some, all)]) {
      expect(missed.filter((e) => e.name !== 'left' && e.name !== 'right')).toEqual([]);
      expect(missed.length).toBeLessThan(all.length / 50);
    }
  });

  it('walks to the same beat: its events lie as far apart as those of one that runs in every step', () => {
    const often = new AnimatorMachine(PERSON);
    const seldom = new AnimatorMachine(PERSON);
    for (const m of [often, seldom]) m.set('speed', 1.4);
    const [all, some]: [Heard[], Heard[]] = [[], []];
    for (let at = 0; at < 20 * HZ; at += 30) {
      for (let i = 0; i < 30; i += 1) all.push(...heard(often, 1, (at + i) / HZ));
      some.push(...heard(seldom, 30, at / HZ));
    }
    expect(some.map((e) => e.name)).toEqual(all.map((e) => e.name));
    some.forEach((e, i) => expect(Math.abs(e.at - all[i]!.at)).toBeLessThan(1e-9));
  });

  it('does what follows by itself when it is due, however often it runs', () => {
    const sneezes: AnimatorControllerLike = {
      controllerId: 'has a cold',
      parameters: [],
      states: [state('stand', 2.5, true), state('sneeze', 0.8, false)],
      transitions: [{ from: 'stand', to: 'sneeze', conditions: [], duration: 0.1, exitTime: 1.2 }, { from: 'sneeze', to: 'stand', conditions: [], duration: 0.1, exitTime: 1 }],
      entry: 'stand',
      events: [{ assetId: 'person', clip: 'sneeze', time: 0.5, name: 'achoo' }],
    };
    const m = new AnimatorMachine(sneezes);
    const said: Heard[] = [];
    for (let at = 0; at < 60 * HZ; at += 30) said.push(...heard(m, 30, at / HZ));
    // Three seconds of standing, eight tenths of sneezing (the first tenth of each while the other goes).
    expect(said.length).toBe(15);
    said.forEach((e, i) => expect(Math.abs(e.at - (3.5 + 3.8 * i))).toBeLessThan(1 / 500));
  });

  it('goes through several states in one long step, one after the other', () => {
    const m = new AnimatorMachine(PERSON);
    m.trigger('bumped');
    const said = heard(m, 0.9 * HZ, 0);
    expect(said.map((e) => e.name)).toEqual(['ouch', 'up']);
    expect(m.stateName()).toBe('stand');
    expect(m.stateName(1)).toBe('rest');
  });
});
