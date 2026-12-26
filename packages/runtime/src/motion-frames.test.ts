/** The frames a matching motion chooses from: what is read of the clips, and the search among them. */
import { describe, expect, it } from 'vitest';

import { AHEAD_SIZE, BODY_SIZE, describeAhead, MATCH_AHEAD, wantedFrame, type WantedFrame } from './frame-search';
import { MotionFrames } from './motion-frames';
import { goOn, stepTo, type PathPoint } from './path-point';
import { RigPoser } from './rig-pose';
import { clipRef, WALKER_CLIPS, walkerRig, type WalkerClip } from './test-walker';

const framesOf = (clips: readonly WalkerClip[] = WALKER_CLIPS, carrier: 'root' | 'hips' = 'root', extra: object = {}): MotionFrames | string =>
  MotionFrames.of(new RigPoser(walkerRig(clips, 'walker', carrier), 'walker'), { clips: clips.map((c) => clipRef(c, 'walker')), ...extra });
const known = (f: MotionFrames | string): MotionFrames => {
  if (typeof f === 'string') throw new Error(f);
  return f;
};
const clipAt = (f: MotionFrames, frame: number): string => {
  const at = f.whereIs(frame);
  return `${f.clips[at.clip]!.clip} ${at.time.toFixed(2)}`;
};
const named = (...names: string[]): WalkerClip[] => names.map((n) => WALKER_CLIPS.find((c) => c.name === n)!);
/** The path ahead of something that goes on at (x, z) metres a second, turning to `yaw`. */
const going = (x: number, z: number, yaw = 0): PathPoint[] => MATCH_AHEAD.map((t) => ({ x: x * t, y: 0, z: z * t, yaw }));
/** What is looked for: the body as in a frame (null: any) on this path. */
function want(f: MotionFrames, wanted: WantedFrame, frame: number | null, points: readonly PathPoint[]): void {
  const [ahead, body] = [new Float64Array(AHEAD_SIZE), new Float64Array(BODY_SIZE)];
  describeAhead(ahead, 0, points, false);
  if (frame !== null) {
    const { clip, time } = f.whereIs(frame);
    f.bodyAt(clip, time, null, body);
  }
  f.search('stand')!.want(wanted, frame === null ? null : body, ahead);
}

describe('steps from place to place', () => {
  it('a step taken from a place and measured from it are the same', () => {
    const from = { x: 3, y: 1, z: -2, yaw: 2 };
    const by = { x: 0.5, y: 0.25, z: 1.5, yaw: 0.7 };
    const back = stepTo(from, goOn(from, by));
    for (const k of ['x', 'y', 'z', 'yaw'] as const) expect(back[k]).toBeCloseTo(by[k], 12);
    // One metre to the front of something facing +X.
    expect(goOn({ x: 0, y: 0, z: 0, yaw: Math.PI / 2 }, { x: 0, y: 0, z: 1, yaw: 0 }).x).toBeCloseTo(1, 12);
  });
});

describe('reading a set of clips', () => {
  it('finds the feet, the bone that carries the clips and which of them loop', () => {
    const f = known(framesOf());
    expect(f.feet).toEqual(['foot_L', 'foot_R']);
    expect(f.root).toBe('root');
    expect(f.legs).toBeCloseTo(0.906, 2);
    // One that turns and ends as it began goes round and round.
    expect(f.clips.filter((c) => c.loops).map((c) => c.clip)).toEqual(['Stand', 'Walk', 'Run', 'Left', 'Right']);
    expect(f.count).toBe(WALKER_CLIPS.reduce((n, c) => n + Math.round(c.duration * 30) + 1, 0));
    // In a rig whose root bone stays, the hips carry them.
    expect(known(framesOf(undefined, 'hips')).root).toBe('hips');
    // A bone may be named.
    expect(known(framesOf(undefined, 'root', { root: 'hips' })).root).toBe('hips');
  });

  it('knows what a clip does over the ground, past the end of one that loops too', () => {
    const f = known(framesOf());
    const of = (name: string): number => f.clips.findIndex((c) => c.clip === name);
    const walked = f.travel(of('Walk'), 0.25, 0.75);
    expect([walked.x, walked.z, walked.yaw].map((v) => Number(v.toFixed(6)))).toEqual([0, 0.5, 0]);
    expect(f.travel(of('Walk'), 0.75, 1.25).z).toBeCloseTo(0.5, 6);
    // The quarter turn, seen from where it starts and from its middle.
    const turned = f.travel(of('Left'), 1, 2);
    expect(turned.x).toBeCloseTo(2 / Math.PI, 2);
    expect(turned.z).toBeCloseTo(2 / Math.PI, 2);
    expect(turned.yaw).toBeCloseTo(Math.PI / 2, 6);
    expect(f.travel(of('Left'), 1.5, 2).yaw).toBeCloseTo(Math.PI / 4, 6);
  });

  it('knows which feet stand', () => {
    const f = known(framesOf());
    const walk = f.clips.findIndex((c) => c.clip === 'Walk');
    expect(f.standing(walk, 0.25)).toEqual([true, false]);
    expect(f.standing(walk, 0.75)).toEqual([false, true]);
    expect(f.standing(f.clips.findIndex((c) => c.clip === 'Stand'), 0.5)).toEqual([true, true]);
  });

  it('smooths the path of hips that carry a clip: what they swing with each step stays in the pose', () => {
    // 3 cm to each side, two and a half times a second.
    const swung = named('Walk').map((c): WalkerClip => ({ ...c, duration: 4, path: (t) => ({ x: 0.03 * Math.sin(5 * Math.PI * t), z: t, yaw: 0 }) }));
    const f = known(framesOf(swung, 'hips'));
    const out = [0, 0, 0, 0, 0, 0, 0];
    f.rootAt(0, 2.1, out);
    expect(out[0]).toBeGreaterThan(0.025);
    expect(out[1]).toBeCloseTo(0.92, 6);
    expect(Math.abs(f.travel(0, 2.1, 2.3).x)).toBeLessThan(0.06 / 4);
  });

  it('says why a set cannot be matched', () => {
    const inPlace = named('Walk').map((c) => ({ ...c, path: () => ({ x: 0, z: 0, yaw: 0 }) }));
    expect(framesOf(inPlace)).toMatch(/none of its clips goes anywhere: the bone "hips" stays on the spot/);
    expect(framesOf(undefined, 'root', { root: 'pelvis' })).toBe('the model has no bone "pelvis"');
    expect(framesOf(undefined, 'root', { feet: ['foot_L', 'paw_R'] })).toBe('the model has no bone "paw_R"');
    expect(framesOf(undefined, 'root', { clips: [{ assetId: 'other', clip: 'Walk', duration: 1 }] })).toBe('the build has no clip "Walk" for it');
    const rig = walkerRig();
    expect(MotionFrames.of(new RigPoser({ ...rig, nodes: rig.nodes.map((n, i) => ({ ...n, name: `bone${i}` })) }, 'walker'), { clips: [] })).toMatch(/no feet are found by the names/);
  });
});

describe('the search', () => {
  it('finds the clip that goes the way that is wanted', () => {
    const f = known(framesOf());
    const wanted = wantedFrame();
    const onPath = (clip: number, t: number): PathPoint => ({ ...WALKER_CLIPS[clip]!.path(t), y: 0 });
    const best = (ahead: PathPoint[]): string => {
      want(f, wanted, null, ahead);
      return clipAt(f, f.search('stand')!.nearest(wanted)!.frame).split(' ')[0]!;
    };
    expect(best(going(0, 0))).toBe('Stand');
    expect(best(going(0, 3))).toBe('Run');
    // Round to the left: as the walk that turns there does from its first second on.
    expect(best(MATCH_AHEAD.map((t) => stepTo(onPath(5, 1), onPath(5, 1 + t))))).toBe('Left');
    expect(best(MATCH_AHEAD.map((t) => stepTo(onPath(6, 1), onPath(6, 1 + t))))).toBe('Right');
  });

  it('goes on in the body it is in: walking on fits a frame of the walk best at that very frame', () => {
    const f = known(framesOf());
    const wanted = wantedFrame();
    const walk = f.clips.findIndex((c) => c.clip === 'Walk');
    const at = f.frameAt(walk, 0.4);
    const search = f.search('stand')!;
    want(f, wanted, at, going(0, 1));
    expect(search.distance(at, wanted)).toBeLessThan(1e-3);
    expect(search.nearest(wanted)!.distance).toBeLessThan(1e-3);
  });

  it('would rather not begin what has to be left soon, nor stand where that lasts for a moment only', () => {
    const f = known(framesOf());
    const wanted = wantedFrame();
    const search = f.search('stand')!;
    const frameOf = (name: string, time: number): number => f.frameAt(f.clips.findIndex((c) => c.clip === name), time);
    const next = (from: number, ahead: readonly PathPoint[]): string => {
      want(f, wanted, from, ahead);
      return clipAt(f, search.nearest(wanted)!.frame);
    };
    // At the end of a start it walks as in the walk that goes round and round.
    expect(next(frameOf('Start', 1.5), going(0, 1))).toBe('Walk 0.50');
    // Once it has stopped it stands as in the clip that goes on standing.
    expect(next(frameOf('Stop', 1.2), going(0, 0))).toMatch(/^Stand/);
    // The same frame counts further away the sooner its clip ends.
    const itself = [1.1, 1.3, 1.5].map((t) => {
      want(f, wanted, frameOf('Stop', t), going(0, 0));
      return search.distance(frameOf('Stop', t), wanted);
    });
    expect(itself[0]).toBeGreaterThan(0.1);
    expect(itself[1]).toBeGreaterThan(itself[0]!);
    expect(itself[2]).toBeGreaterThan(itself[1]!);
  });

  it('passes over nothing nearer: every answer is the nearest of all frames, and none is given beyond a bound', () => {
    const f = known(framesOf());
    const wanted = wantedFrame();
    const search = f.search('stand')!;
    const open = new Set<number>();
    // Frames at the end of a clip that does not loop are never taken: a search asked for them exactly finds another.
    for (let i = 0; i < f.count; i += 1) {
      const { clip, time } = f.whereIs(i);
      const c = f.clips[clip]!;
      if (c.loops ? i - c.first < c.count - 1 : time < c.duration - 0.3 + 1e-9) open.add(i);
    }
    for (let i = 0; i < f.count; i += 7) {
      want(f, wanted, i, going(Math.sin(i), Math.cos(i * 3) * 2, Math.sin(i * 5)));
      let least = Infinity;
      for (const k of open) least = Math.min(least, search.distance(k, wanted));
      const found = search.nearest(wanted)!;
      expect(found.distance).toBeCloseTo(least, 9);
      expect(open.has(found.frame)).toBe(true);
      expect(search.nearest(wanted, least * 0.999)).toBeNull();
    }
  });
});
