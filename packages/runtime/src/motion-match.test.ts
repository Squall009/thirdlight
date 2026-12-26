/** Matching at play: which clips it picks along the way, how it fades, and that the body stays with its object. */
import { describe, expect, it } from 'vitest';

import type { AnimatorMatchLike } from './animator';
import { angleDelta, approach2, turnToward } from './character-moves';
import { MotionFrames } from './motion-frames';
import { MATCH_PARTS, MotionMatch } from './motion-match';
import { MotionPath } from './motion-path';
import { RigPoser } from './rig-pose';
import { clipRef, WALKER_CLIPS, walkerRig } from './test-walker';

const DT = 1 / 60;
const MOTION: AnimatorMatchLike = { kind: 'match', clips: WALKER_CLIPS.map((c) => clipRef(c, 'walker')) };
const FRAMES = MotionFrames.of(new RigPoser(walkerRig(), 'walker'), MOTION) as MotionFrames;
const ACCELERATION = 4;
const TURN = 4;

/** An object a player steers, and the matching that follows it. */
function player(motion = MOTION, scale = 1) {
  const path = new MotionPath();
  const at = { x: 5, z: -3, yaw: 1, vx: 0, vz: 0 };
  path.move(at.x, at.z, at.yaw, scale, null, DT);
  const match = new MotionMatch(motion, FRAMES, path);
  const seen: string[] = [];
  let apart = 0;
  /** Steer to `speed` metres a second toward `heading` (null: stand) for a while; a wall may stop it all at once. */
  const go = (seconds: number, speed: number, heading: number | null, rate = 1, wall = Infinity): void => {
    for (let i = 0; i < Math.round(seconds / DT); i += 1) {
      const against = at.z >= wall ? ([0, 1] as const) : null;
      const [toX, toZ] = heading === null || against !== null ? [0, 0] : [Math.sin(heading) * speed, Math.cos(heading) * speed];
      const acceleration = ACCELERATION * scale;
      [at.vx, at.vz] = against !== null ? [0, 0] : approach2(at.vx, at.vz, toX, toZ, acceleration * DT);
      if (heading !== null) at.yaw = turnToward(at.yaw, heading, TURN * DT);
      at.x += at.vx * DT;
      at.z = Math.min(wall, at.z + at.vz * DT);
      path.move(at.x, at.z, at.yaw, scale, { vx: at.vx, vz: at.vz, toX, toZ, acceleration, deceleration: acceleration, turn: heading === null ? 0 : angleDelta(at.yaw, heading), turnSpeed: TURN, against }, DT);
      match.step(DT, rate);
      const newest = match.clips()[match.clips().length - 1]!.clip;
      if (seen[seen.length - 1] !== newest) seen.push(newest);
      apart = Math.max(apart, match.apart().distance);
    }
  };
  return { path, match, at, seen, go, apart: () => apart };
}
const shows = (m: MotionMatch): string => m.clips().map((c) => c.clip).join();

describe('matching', () => {
  it('stands, starts, runs, turns and stops with the clips that do so', () => {
    const p = player();
    expect(shows(p.match)).toBe('Stand');
    p.go(1, 0, null);
    expect(p.seen).toEqual(['Stand']);
    p.go(1.5, 1, 1);
    expect(p.seen[1]).toBe('Start');
    expect(['Start', 'Walk']).toContain(p.seen[p.seen.length - 1]);
    p.go(2, 3, 1);
    expect(p.seen[p.seen.length - 1]).toBe('Run');
    p.go(3, 1, 1);
    p.go(1.2, 1, 1 + Math.PI / 2);
    expect(p.seen).toContain('Left');
    p.go(3, 1, 1 + Math.PI / 2);
    p.go(1.5, 0, null);
    expect(p.seen).toContain('Stop');
  });

  it('keeps the body with its object, and brings it there where they stand apart', () => {
    const p = player();
    p.go(1, 0, null);
    for (const heading of [0, 2, -1, 3]) {
      p.go(1, 3, heading);
      p.go(1, 1, heading);
    }
    // A quarter of the legs' length at most.
    expect(p.apart()).toBeLessThan(0.25 * FRAMES.legs + 1e-9);
    p.go(4, 1, 3);
    expect(p.match.apart().distance).toBeLessThan(0.05);
    expect(Math.abs(p.match.apart().turn)).toBeLessThan(0.05);
  });

  it('comes to rest where its object is, with small steps, and goes on standing', () => {
    for (const heading of [0, 2, -1]) {
      const p = player();
      p.go(1.3, 3, heading);
      // Its object stops at once: no clip does that, so it ends up elsewhere.
      p.at.vx = p.at.vz = 0;
      p.go(0.2, 0, null);
      expect(p.match.rests).toBe(false);
      p.go(3, 0, null);
      expect(p.apart()).toBeGreaterThan(0.15);
      expect(p.match.rests).toBe(true);
      expect(p.match.apart().distance).toBeLessThan(0.01);
      expect(Math.abs(p.match.apart().turn)).toBeLessThan(0.05);
      const { taken } = p.match;
      p.go(6, 0, null);
      expect(shows(p.match)).toBe('Stand');
      expect(p.match.taken).toBe(taken);
      p.go(0.5, 1, heading);
      expect(p.match.rests).toBe(false);
    }
  });

  it('stays out of a wall that stops its object', () => {
    const p = player();
    // Three and a half metres to the wall at a run, and on against it: the run carries the body on, but no further than a twentieth of the legs' length.
    let into = 0;
    for (let i = 0; i < 150; i += 1) {
      p.go(DT, 3, 0, 1, 0.5);
      if (p.at.vz === 0) into = Math.max(into, p.match.apart().distance);
    }
    expect(p.at.z).toBe(0.5);
    expect(into).toBeLessThan(0.05 * FRAMES.legs + 1e-6);
  });

  it('fades: the weights sum to one, the newest rises, and few parts play at once', () => {
    const p = player();
    let [most, changed] = [0, 0];
    for (let i = 0; i < 300; i += 1) {
      p.go(DT, i % 40 < 20 ? 3 : 1, (i / 40) % 6);
      const parts = p.match.clips();
      most = Math.max(most, parts.length);
      if (parts.length > 1) changed += 1;
      expect(parts.reduce((n, c) => n + c.weight, 0)).toBeCloseTo(1, 9);
    }
    expect(changed).toBeGreaterThan(20);
    expect(most).toBeLessThanOrEqual(MATCH_PARTS);
  });

  it('keeps a shorter fade when it is given one, and none at all', () => {
    const none = player({ ...MOTION, blend: 0 });
    none.go(1, 0, null);
    none.go(3, 1, 0);
    none.go(1, 3, 2);
    expect(none.match.taken).toBeGreaterThan(1);
    none.go(DT, 3, 2);
    expect(none.match.clips()).toHaveLength(1);
  });

  it('tells the stretch of the heaviest clip it played, over the end of a loop too', () => {
    const p = player();
    p.go(8, 1, 1);
    // A walk that goes round: up to its end, then from before its start.
    let round = false;
    for (let i = 0; i < 120 && !round; i += 1) {
      p.go(DT, 1, 1);
      const played = p.match.played();
      if (played.length === 1) expect(played[0]!.to - played[0]!.from).toBeGreaterThan(0);
      else {
        round = true;
        expect(played[0]!.to).toBe(1);
        expect(played[1]).toMatchObject({ clip: 'Walk', from: -1 });
        expect(played[1]!.to).toBeLessThan(0.03);
      }
    }
    expect(round).toBe(true);
  });

  it('starts over where it is when its object is put somewhere else', () => {
    const p = player();
    p.go(2, 3, 1);
    p.at.x += 100;
    p.at.vx = 0;
    p.at.vz = 0;
    p.go(DT, 0, null);
    expect(shows(p.match)).toBe('Stand');
    expect(p.match.apart().distance).toBe(0);
  });

  it('goes along with what carries its object', () => {
    const p = player();
    p.go(1, 0, null);
    for (let i = 0; i < 60; i += 1) {
      p.path.carry(0.05, 0);
      p.match.carry(0.05, 0);
      p.at.x += 0.05;
      p.go(DT, 0, null);
    }
    expect(p.seen).toEqual(['Stand']);
    expect(p.match.apart().distance).toBeLessThan(1e-9);
  });
});

describe('the speed its clips play at', () => {
  it('a walk at twice its speed goes two metres a second', () => {
    const p = player();
    p.go(4, 2, 1, 2);
    expect(shows(p.match)).toBe('Walk');
    expect(p.match.apart().distance).toBeLessThan(0.1);
    const [clip] = p.match.clips();
    p.go(DT, 2, 1, 2);
    const next = p.match.clips()[0]!;
    expect(((next.time - clip!.time + 1) % 1) / DT).toBeCloseTo(2, 0);
  });

  it('stands still at none', () => {
    const p = player();
    p.go(2, 1, 1);
    const before = p.match.clips();
    p.go(0.5, 0, null, 0);
    expect(p.match.clips()).toEqual(before);
  });

  it('a figure twice the size walks two metres a second', () => {
    const p = player(MOTION, 2);
    p.go(6, 2, 1);
    expect(shows(p.match)).toBe('Walk');
    expect(p.match.apart().distance).toBeLessThan(0.1);
  });
});
