import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { crate, curtain, deepestIn, somebody, strandsOf, type Curtain, type CurtainShape } from './curtain-fixture';
import { parseSprings, SpringBones } from './spring-bones';
import type { TouchBody } from './spring-touch';

const STILL = { x: 0, z: 0, turbulence: 0 };

interface Played {
  readonly c: Curtain;
  readonly springs: SpringBones;
  /** The deepest the cloth lay in anybody at the end of a frame (m), and the fastest a joint went (m/s). */
  readonly deepest: number;
  readonly fastest: number;
  /** How fast the fastest joint went in the last frame (m/s). */
  readonly last: number;
}

/** Hang a curtain and let bodies go their ways: `bodies(t, before)` are those there at `t`, and where they were a frame before. */
function play(shape: CurtainShape, seconds: number, bodies: (t: number, before: number) => TouchBody[], hz = 60): Played {
  const c = curtain(shape);
  const springs = SpringBones.of(c.root)!;
  let deepest = 0, fastest = 0, last = 0;
  let before: THREE.Vector3[][] | null = null;
  for (let f = 0; f <= seconds * hz; f += 1) {
    const near = bodies(f / hz, Math.max(0, f - 1) / hz);
    springs.restore();
    springs.update(f / hz, {}, STILL, true, near);
    for (const b of near) deepest = Math.max(deepest, deepestIn(c, b));
    const now = strandsOf(c);
    last = 0;
    if (before !== null) now.forEach((own, s) => own.forEach((p, k) => (last = Math.max(last, p.distanceTo(before![s]![k]!) * hz))));
    fastest = Math.max(fastest, last);
    before = now;
  }
  return { c, springs, deepest, fastest, last };
}

/** Somebody who walks along z through (x, 0), a metre and a half away at the start. */
function through(speed: number, x = 0.07, way = 1, stop = Number.POSITIVE_INFINITY): (t: number, before: number) => TouchBody[] {
  const at = (t: number): number => way * Math.min(stop, speed * t - 1.5);
  return (t, before) => [somebody(x, at(t), x, at(before))];
}
const hem = (p: Played): THREE.Vector3[] => strandsOf(p.c).map((own) => own[own.length - 1]!);

describe('cloth that gives way', () => {
  for (const sheet of [true, false]) {
    const what = sheet ? 'a sheet' : 'strips';
    it(`${what}: pushed ahead by whoever walks into it, from either side`, () => {
      for (const way of [1, -1]) {
        const p = play({ sheet }, 1.25, through(1.4, 0.07, way));
        // The body stands 0.25 m past the rail: what is in front of it hangs there.
        expect(Math.max(...hem(p).map((q) => q.z * way))).toBeGreaterThan(0.45);
        expect(p.deepest).toBeLessThan(0.01);
      }
    });

    it(`${what}: slides off behind a walk and a run, and hangs still again`, () => {
      for (const speed of [1.4, 6]) {
        const p = play({ sheet }, 11, through(speed));
        expect(p.deepest).toBeLessThan(0.01);
        expect(p.last).toBeLessThan(0.02);
        for (const q of hem(p)) expect(Math.abs(q.z)).toBeLessThan(0.02);
      }
    });

    it(`${what}: does not let a runner skip through at a few frames a second`, () => {
      const p = play({ sheet }, 0.4, through(7), 20);
      expect(Math.max(...hem(p).map((q) => q.z))).toBeGreaterThan(1);
      expect(p.deepest).toBeLessThan(0.02);
    });

    it(`${what}: stays off somebody who stands in it, and comes to rest`, () => {
      const p = play({ sheet }, 12, through(1.4, 0, 1, 0.05));
      expect(p.deepest).toBeLessThan(0.01);
      expect(p.last).toBeLessThan(0.02);
      // A sheet leans on them; strips have gone round them.
      if (sheet) expect(Math.max(...hem(p).map((q) => q.z))).toBeGreaterThan(0.3);
    });

    it(`${what}: passes whoever walks along it, in its very line too`, () => {
      for (const z of [0, 0.2]) {
        const p = play({ sheet }, 4, (t, before) => [somebody(-2 + 1.4 * t, z, -2 + 1.4 * before, z)]);
        expect(p.deepest).toBeLessThan(0.01);
        expect(p.fastest).toBeLessThan(5);
      }
    });
  }

  it('lets two through at once from both sides', () => {
    const p = play({}, 9, (t, before) => [
      somebody(-0.33, 1.4 * t - 1.5, -0.33, 1.4 * before - 1.5, 0.3, 1.8, 'a'),
      somebody(0.33, 1.5 - 1.2 * t, 0.33, 1.5 - 1.2 * before, 0.3, 1.8, 'b'),
    ]);
    expect(p.deepest).toBeLessThan(0.06);
    expect(p.last).toBeLessThan(0.03);
  });

  it('is not wrung round by two who pass each other in it', () => {
    const chain = { stiffness: [0.25, 0.1], damping: 4.5, gravity: 9.8 };
    for (const x of [0.33, 0.45, 0.6]) {
      const p = play({ strips: 12, joints: 6, width: 2.6, rail: 2.4, length: 2.3, chain }, 2.6, (t, before) => [
        somebody(-x, 1.5 * t - 2, -x, 1.5 * before - 2, 0.3, 1.8, 'a'),
        somebody(x, 2 - 1.5 * t, x, 2 - 1.5 * before, 0.3, 1.8, 'b'),
      ]);
      // They have only just let go of it, one on each side: along the rail every strip is where it belongs.
      const strands = strandsOf(p.c);
      strands.slice(1).forEach((own, s) => own.forEach((q, k) => expect(q.x - strands[s]![k]!.x).toBeGreaterThan(0.05)));
    }
  });

  it('keeps a small animal and a cart out of a wide curtain with few strips', () => {
    for (const [radius, height] of [[0.14, 0.4], [0.9, 1.2]] as const) {
      const p = play({ width: 3, rail: 2.4, length: 2.35 }, 3, (t, before) => [somebody(0, 1.4 * t - 2, 0, 1.4 * before - 2, radius, height)]);
      expect(p.deepest).toBeLessThan(0.02);
    }
  });

  it('stays whole over the head of whoever turns back under it, or runs into a wide one', () => {
    const wide = { width: 3, rail: 2.4, length: 2.35 };
    // Under it for two seconds, and back out the way they came: it folds over their head, further than the file lets it turn by itself.
    const z = (t: number): number => Math.min(1.5 * t - 1.5, 0.93, Math.max(-1.5, 0.93 - 1.5 * (t - 4)));
    const back = play(wide, 6, (t, before) => [somebody(-0.26, z(t), -0.26, z(before), 0.27, 1.73)]);
    expect(back.deepest).toBeLessThan(0.02);
    const run = (t: number): readonly [number, number] => [-0.24 + 0.57 * t, -2.5 + 6.1 * t];
    const fast = play(wide, 1, (t, before) => [somebody(...run(t), ...run(before), 0.22, 1.86)]);
    expect(fast.deepest).toBeLessThan(0.05);
  });

  it('lies still on the back of a long animal that stands in it', () => {
    const at = (t: number): number => Math.min(0.1, 1.4 * t - 2.5);
    const cow = (t: number, before: number): TouchBody => ({ ...somebody(0.07, at(t), 0.07, at(before), 0.35, 1.45), flat: { side: 0, along: 0.65, was: 0, now: 0 } });
    const p = play({}, 14, (t, before) => [cow(t, before)]);
    expect(p.last).toBeLessThan(0.02);
    // Over its back, not through it: the hem hangs in front of it or behind.
    for (const q of hem(p)) if (Math.abs(q.x - 0.07) < 0.3) expect(q.y).toBeGreaterThan(1.4);
  });

  it('lies on the flat sides of a crate, and none of its corners comes through', () => {
    for (const sheet of [true, false]) {
      for (const [turn, size] of [[0, [0.62, 1.1, 0.62]], [0.6, [0.9, 1.3, 0.5]], [0, [1.4, 1.2, 2.4]]] as const) {
        const at = (t: number): number => 1.6 * t - 2;
        const p = play({ sheet }, 2.6, (t, before) => [crate(0.05, at(t), 0.05, at(before), size, turn)]);
        expect(p.deepest).toBeLessThan(0.02);
      }
    }
  });

  it('goes along with a leaf that turns, however far its end goes', () => {
    // A leaf of 0.9 m on a hinge at the cloth's edge swings through half a turn in half a second.
    const leaf = (t: number, before: number): TouchBody => {
      const [turn, was] = [t, before].map((s) => Math.PI * (Math.min(1, Math.max(0, s - 0.5) * 2) - 0.5)) as [number, number];
      const middle = (a: number): [number, number] => [-0.6 + 0.45 * Math.cos(a), 0.45 * Math.sin(a)];
      return { ...somebody(...middle(turn), ...middle(was), 0.03, 2, 'leaf'), flat: { side: 0, along: 0.42, was: Math.PI / 2 - was, now: Math.PI / 2 - turn } };
    };
    const p = play({}, 0.9, (t, before) => [leaf(t, before)]);
    expect(p.deepest).toBeLessThan(0.03);
    expect(Math.max(...hem(p).map((q) => q.z))).toBeGreaterThan(0.3);
  });

  it('goes to one side of whoever is suddenly in the middle of it, without a jump', () => {
    const p = play({}, 2, (t) => (t < 1 ? [] : [somebody(0.03, -0.02)]));
    expect(p.fastest).toBeLessThan(10);
    expect(deepestIn(p.c, somebody(0.03, -0.02))).toBeLessThan(0.01);
    // Every strip in front of the body lies on the same side of it.
    for (const q of hem(p)) if (Math.abs(q.x - 0.03) < 0.25) expect(q.z).toBeGreaterThan(0.1);
  });

  it('hangs calmly in somebody taller than its rail, and beside whose head is a little higher', () => {
    for (const [radius, height, stop] of [[0.5, 3, 0], [0.5, 3, 0.1], [0.35, 2.3, 0.1], [0.35, 2.3, 0.25]] as const) {
      const at = (t: number): number => Math.min(stop, 1.4 * t - 1.5);
      const p = play({}, 8, (t, before) => [somebody(0.07, at(t), 0.07, at(before), radius, height)]);
      expect(p.fastest).toBeLessThan(8);
      expect(p.last).toBeLessThan(0.02);
    }
  });

  it('keeps its lengths while it is pushed', () => {
    const p = play({}, 1.3, through(3));
    for (const own of strandsOf(p.c)) for (let k = 0; k + 1 < own.length; k += 1) expect(own[k]!.distanceTo(own[k + 1]!)).toBeCloseTo(p.c.joint, 5);
  });

  it('touches nothing when the file does not ask for it', () => {
    const p = play({ touch: false }, 1.25, through(1.4));
    for (const q of hem(p)) expect(Math.abs(q.z)).toBeLessThan(1e-6);
  });

  it('is written on the whole set or on a chain, whose own word counts', () => {
    const chain = { kind: 'cloth', joints: ['a'], end: [0, -1, 0] };
    const touch = (set: unknown, own: unknown): boolean => parseSprings({ version: 1, touch: set, chains: [{ ...chain, touch: own }] })!.chains[0]!.touch;
    expect(touch(undefined, undefined)).toBe(false);
    expect(touch(true, undefined)).toBe(true);
    expect(touch(true, false)).toBe(false);
    expect(touch(undefined, true)).toBe(true);
    expect(touch('yes', 1)).toBe(false);
  });

  it('shows the same cloth on another instance of the same object, whichever is updated first', () => {
    const a = curtain(), b = curtain();
    const first = SpringBones.of(a.root)!;
    const second = SpringBones.of(b.root, first)!;
    for (let f = 0; f <= 80; f += 1) {
      const near = through(1.4)(f / 60, Math.max(0, f - 1) / 60);
      for (const s of f % 2 === 0 ? [first, second] : [second, first]) {
        s.restore();
        s.update(f / 60, {}, STILL, true, near);
      }
    }
    const one = strandsOf(a).flat(), other = strandsOf(b).flat();
    expect(Math.max(...one.map((p) => Math.abs(p.z)))).toBeGreaterThan(0.3);
    one.forEach((p, i) => expect(p.distanceTo(other[i]!)).toBeLessThan(1e-9));
  });
});
