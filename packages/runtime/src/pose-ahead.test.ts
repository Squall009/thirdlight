/**
 * Poses that are played on: a pose made now and then shows in between what the
 * animator itself comes to, and passes into the next one without a jump.
 */
import { describe, expect, it } from 'vitest';

import { AnimatorMachine, type AnimatorControllerLike, type AnimatorPose, type AnimatorPoseClip } from './animator';
import { poseAfter, poseAhead } from './pose-ahead';

const HZ = 120;
const clip = (name: string, duration: number) => ({ assetId: 'person', clip: name, duration });

/** Somebody who stands, walks or runs by their speed, waves with the arms, and sits down once and stays there. */
const PERSON: AnimatorControllerLike = {
  controllerId: 'person',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'sit', type: 'bool', default: false }, { name: 'wave', type: 'bool', default: false }],
  states: [
    { id: 'go', name: 'Go', motion: { kind: 'blend1d', parameter: 'speed', children: [{ clip: clip('stand', 3), threshold: 0 }, { clip: clip('walk', 1.1), threshold: 1.5 }, { clip: clip('run', 0.7), threshold: 4 }] }, speed: 1, loop: true },
    { id: 'sit', name: 'Sit', motion: { kind: 'clip', clip: clip('sit', 0.9) }, speed: 1.5, loop: false },
  ],
  transitions: [
    { from: 'go', to: 'sit', conditions: [{ parameter: 'sit', op: 'true' }], duration: 0 },
    { from: 'sit', to: 'go', conditions: [{ parameter: 'sit', op: 'false' }], duration: 0 },
  ],
  entry: 'go',
  events: [],
  layers: [
    {
      name: 'Arms',
      mask: ['arm'],
      weight: 1,
      states: [
        { id: 'none', name: 'None', motion: { kind: 'empty' }, speed: 1, loop: true },
        { id: 'wave', name: 'Wave', motion: { kind: 'clip', clip: clip('wave', 0.8) }, speed: 1, loop: true },
      ],
      transitions: [
        { from: 'none', to: 'wave', conditions: [{ parameter: 'wave', op: 'true' }], duration: 0 },
        { from: 'wave', to: 'none', conditions: [{ parameter: 'wave', op: 'false' }], duration: 0 },
      ],
      entry: 'none',
    },
  ],
};

const person = (): AnimatorMachine => new AnimatorMachine(PERSON);
const goesOn = (m: AnimatorMachine, seconds: number): void => {
  for (let i = 0; i < Math.round(seconds * HZ); i += 1) m.step(1 / HZ);
};
const made = (m: AnimatorMachine, since: number): AnimatorPose => ({ ...m.pose(true), since });
/** What of each clip shows, as [time, weight] by name (the same clip twice: `name'`). */
const shows = (clips: readonly AnimatorPoseClip[]): Record<string, readonly [number, number]> => {
  const out: Record<string, readonly [number, number]> = {};
  for (const c of clips) if (c.weight > 0) out[c.clip in out ? `${c.clip}'` : c.clip] = [c.time, c.weight];
  return out;
};
const expectSame = (got: readonly AnimatorPoseClip[], want: readonly AnimatorPoseClip[]): void => {
  const [a, b] = [shows(got), shows(want)];
  expect(Object.keys(a).sort()).toEqual(Object.keys(b).sort());
  for (const [name, [time, weight]] of Object.entries(b)) {
    // (At its end a clip that goes round is where it begins.)
    const { duration } = [...PERSON.states, ...PERSON.layers![0]!.states].flatMap((s) => (s.motion.kind === 'clip' ? [s.motion.clip] : s.motion.kind === 'blend1d' ? s.motion.children.map((k) => k.clip) : [])).find((c) => c.clip === name)!;
    const apart = Math.abs(a[name]![0] - time);
    expect(Math.min(apart, Math.abs(duration - apart)), name).toBeLessThan(1e-9);
    expect(a[name]![1], name).toBeCloseTo(weight, 9);
  }
};

describe('a pose that is played on', () => {
  it('comes to what the animator does: clips that go round, blends of clips that keep step, one that ends and stays there', () => {
    const m = person();
    for (const [speed, sit, wave] of [[0, false, false], [2.2, false, true], [2.2, true, true], [0.7, false, true]] as const) {
      m.set('speed', speed);
      m.set('sit', sit);
      m.set('wave', wave);
      goesOn(m, 0.4);
      const pose = made(m, 10);
      for (let i = 1; i <= HZ; i += 1) {
        m.step(1 / HZ);
        const now = poseAhead(pose, i / HZ);
        const want = m.pose();
        expectSame(now.clips, want.clips);
        expectSame(now.layers![0]!.clips, want.layers![0]!.clips);
      }
    }
  });

  it('goes with the speed the animator plays at, and stands where it stands', () => {
    const m = person();
    m.setSpeed(0.25);
    m.set('speed', 1.5);
    goesOn(m, 1);
    expect(poseAhead(made(m, 0), 1).clips[0]!.time - m.pose().clips[0]!.time).toBeCloseTo(0.25, 9);
    m.setSpeed(0);
    m.step(1 / HZ);
    expect(poseAhead(made(m, 0), 1).clips).toEqual(m.pose().clips);
  });

  it('is what it is where nobody plays it on: a pose of somebody near, and any pose at its own time', () => {
    const m = person();
    goesOn(m, 0.3);
    const [near, far] = [m.pose(), made(m, 3)];
    expect(poseAhead(near, 0.2)).toBe(near);
    expect(poseAhead(far, 0)).toEqual(far);
    // A frame drawn before the end of the step it is of: a little before it.
    expect(poseAhead(far, -0.01).clips[0]!.time).toBeCloseTo(far.clips[0]!.time - 0.01, 9);
  });
});

describe('the pose after it', () => {
  it('is the same one for as long as all goes on as it was said to, over minutes', () => {
    const m = person();
    m.set('speed', 1.8);
    m.set('wave', true);
    goesOn(m, 0.1);
    const first = made(m, 0);
    let shown = first;
    for (let turn = 1; turn <= 480; turn += 1) {
      goesOn(m, 0.25);
      shown = poseAfter(shown, turn * 0.25, made(m, turn * 0.25));
      expect(shown).toBe(first);
    }
  });

  it('says so when somebody goes faster, sits down, waves or turns their head', () => {
    const m = person();
    m.set('speed', 1.8);
    goesOn(m, 0.1);
    let shown = made(m, 0);
    let turn = 0;
    const next = (more: Partial<AnimatorPose> = {}): boolean => {
      turn += 1;
      goesOn(m, 0.25);
      const last = shown;
      shown = poseAfter(last, (turn - last.since! * 4) * 0.25, { ...made(m, turn * 0.25), ...more });
      return shown !== last;
    };
    expect(next()).toBe(false);
    m.set('speed', 2.6);
    expect(next()).toBe(true);
    // (What played before has faded out, as was said.)
    expect(next()).toBe(false);
    m.set('wave', true);
    expect(next()).toBe(true);
    m.set('sit', true);
    expect(next()).toBe(true);
    const look = { yaw: 20, pitch: 0, bones: [{ node: 'head', rotation: [0, 0.17, 0, 0.98] as const }] };
    for (let i = 0; i < 4; i += 1) next();
    expect(next()).toBe(false);
    expect(next({ look } as Partial<AnimatorPose>)).toBe(true);
    expect(next({ look: structuredClone(look) } as Partial<AnimatorPose>)).toBe(false);
  });

  it('begins with what was shown, and has given way to what plays now a fifth of a second later', () => {
    const m = person();
    m.set('speed', 1.5);
    goesOn(m, 0.4);
    const last = made(m, 0);
    m.set('sit', true);
    m.set('wave', true);
    goesOn(m, 0.25);
    const next = poseAfter(last, 0.25, made(m, 0.25));
    const [before, after] = [poseAhead(last, 0.25), poseAhead(next, 0.2)];
    expectSame(next.clips, before.clips);
    expect(shows(next.layers![0]!.clips)).toEqual({});
    // All of the weight at any moment, and no more; the one that goes plays on to its last.
    let walked = before.clips.find((c) => c.clip === 'walk')!.time;
    for (let ahead = 0.01; ahead < 0.2; ahead += 0.01) {
      const now = shows(poseAhead(next, ahead).clips);
      expect(now['sit']![1] + now['walk']![1]).toBeCloseTo(1, 9);
      expect(now['walk']![0] - walked).toBeCloseTo(0.01, 9);
      walked = now['walk']![0];
    }
    goesOn(m, 0.2);
    expectSame(after.clips, m.pose().clips);
    expectSame(after.layers![0]!.clips, m.pose().layers![0]!.clips);
  });

  it('has the same clip twice while it begins anew: the one that goes and the one that comes, each at its own place', () => {
    const m = person();
    m.set('speed', 1.5);
    goesOn(m, 0.6);
    const last = made(m, 0);
    m.play('Go');
    goesOn(m, 0.1);
    const next = poseAfter(last, 0.1, made(m, 0.1));
    const half = poseAhead(next, 0.1);
    expect(half.clips.map((c) => [c.clip, c.part ?? 0, c.weight.toFixed(3)])).toEqual([['walk', 0, '0.500'], ['walk', 1, '0.500']]);
    expect(half.clips[1]!.time - half.clips[0]!.time).toBeCloseTo(0.6, 2);
  });

  it('goes on from the middle of one change into another', () => {
    const m = person();
    goesOn(m, 0.2);
    let last = made(m, 0);
    m.set('sit', true);
    goesOn(m, 0.1);
    last = poseAfter(last, 0.1, made(m, 0.1));
    m.set('sit', false);
    m.set('speed', 4);
    goesOn(m, 0.1);
    const next = poseAfter(last, 0.1, made(m, 0.2));
    expectSame(next.clips, poseAhead(last, 0.1).clips);
    expect(Object.keys(shows(poseAhead(next, 0.1).clips)).sort()).toEqual(['run', 'sit', 'stand']);
    expect(Object.keys(shows(poseAhead(next, 0.2).clips))).toEqual(['run']);
  });
});
