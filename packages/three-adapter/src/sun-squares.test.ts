/** Which pictures read the sun's shadow of one square: those near each other of the same, round the middle between them, and one that went off of its own once its maps are there. */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { JOIN, PART } from './picture-groups';
import { STEP, SunSquares } from './sun-squares';

const HALF = 40;

/** To a thousandth of a metre. */
const mm = (x: number): number => Math.round(x * 1000) / 1000;

/** Players at `x` metres along a line, a frame at a time; `ready`: whether the maps of a square that comes are there. */
function players(count: number) {
  const squares = new SunSquares();
  const cameras: THREE.Camera[] = Array.from({ length: count }, () => new THREE.PerspectiveCamera());
  const asked: number[] = [];
  const at = {
    ready: true as boolean | null,
    cameras,
    asked,
    frame(...x: number[]) {
      const { ready } = at;
      asked.length = 0;
      squares.follow(cameras.slice(0, x.length), x.map((v) => new THREE.Vector3(v, 0, 0)), HALF, ready === null ? null : (n) => (asked.push(n), ready));
      return at.now();
    },
    /** The same for so long that every square is where it goes. */
    stay(...x: number[]) {
      for (let i = 0; i < 1 / STEP; i += 1) at.frame(...x);
      return at.now();
    },
    /** The square each reads, and each square's pictures and middle. */
    now: () => ({ of: cameras.map((c) => squares.of(c)), squares: squares.squares.filter((q) => q.cameras.length > 0).map((q) => [q.cameras.map((c) => cameras.indexOf(c)), mm(q.point.x)]) }),
    squares,
  };
  return at;
}

/** So far apart two players still have one square, and near enough for one again. */
const NEAR = PART * 2 * HALF - 0.1;
const BACK = JOIN * 2 * HALF - 0.1;

describe('the squares of the sun\'s shadow', () => {
  it('one picture has one round its own place, to the bit', () => {
    const p = players(1);
    p.squares.follow(p.cameras, [new THREE.Vector3(0.1 + 0.2, 7, -1e-7)], HALF, () => true);
    expect(p.squares.squares[0]!.point.toArray()).toEqual([0.1 + 0.2, 7, -1e-7]);
    p.squares.follow(p.cameras, [new THREE.Vector3(1 / 3, 7, 0)], HALF, () => true);
    expect(p.squares.squares[0]!.point.x).toBe(1 / 3);
    expect(p.asked).toEqual([]);
  });

  it('players near each other have one, round the middle between them', () => {
    const p = players(3);
    expect(p.frame(0, 6)).toEqual({ of: [0, 0, 0], squares: [[[0, 1], 3]] });
    // They walk: it is there with them.
    expect(p.frame(0, NEAR)).toEqual({ of: [0, 0, 0], squares: [[[0, 1], mm(NEAR / 2)]] });
    expect(p.frame(0, NEAR, 10)).toEqual({ of: [0, 0, 0], squares: [[[0, 1, 2], mm(NEAR / 2)]] });
    expect(p.squares.coming).toBe(-1);
  });

  it('one who goes off gets their own once its maps are there, and reads the shared one until then', () => {
    const p = players(2);
    p.ready = false;
    p.frame(0, NEAR);
    const off = NEAR + 0.2;
    // The square that comes lies where they are; the one both read is still round the middle.
    for (const [x, n] of [[off, 0], [off + 1, 1], [off + 2, 1]] as const) {
      expect(p.frame(0, x)).toEqual({ of: [0, 0], squares: [[[0, 1], mm(x / 2)], [[1], mm(x)]] });
      expect([p.squares.coming, p.asked.length]).toEqual([1, n]);
    }
    p.ready = true;
    // From here on each has their own; the first one's goes back to them a little each frame, so that its static map keeps up.
    const from = (off + 2) / 2;
    expect(p.frame(0, off + 3)).toEqual({ of: [0, 1], squares: [[[0], mm(from - STEP * HALF)], [[1], mm(off + 3)]] });
    expect(p.squares.coming).toBe(-1);
    expect(p.frame(0, off + 3).squares[0]).toEqual([[0], mm(from - 2 * STEP * HALF)]);
    // (It walks with them on the way.)
    expect(p.frame(-1, off + 3).squares[0]).toEqual([[0], mm(from - 3 * STEP * HALF - 1)]);
    expect(p.stay(-1, off + 3).squares).toEqual([[[0], -1], [[1], mm(off + 3)]]);
  });

  it('somebody at the border does not change back and forth, and one who comes back shares again', () => {
    const p = players(2);
    p.frame(0, NEAR + 1);
    expect(p.frame(0, NEAR + 1).of).toEqual([0, 1]);
    for (const x of [NEAR - 0.5, NEAR + 1, BACK + 0.2]) expect(p.frame(0, x).of).toEqual([0, 1]);
    p.stay(0, BACK + 0.2);
    expect(p.frame(0, BACK)).toEqual({ of: [0, 0], squares: [[[0, 1], mm(STEP * HALF)]] });
    expect(p.stay(0, BACK).squares).toEqual([[[0, 1], mm(BACK / 2)]]);
    // One who turns back before their square was there never leaves.
    p.ready = false;
    p.frame(0, NEAR + 1);
    expect(p.squares.coming).toBe(1);
    expect(p.frame(0, BACK).squares).toHaveLength(1);
    expect([p.squares.coming, p.now().of]).toEqual([-1, [0, 0]]);
  });

  it('two who go off together share theirs, and whoever comes near a square reads it', () => {
    const p = players(4);
    expect(p.stay(0, 4, 40, 42)).toEqual({ of: [0, 0, 1, 1], squares: [[[0, 1], 2], [[2, 3], 41]] });
    // The second goes over to the others: their own square first, then one with theirs.
    p.frame(0, 38, 40, 42);
    p.frame(0, 38, 40, 42);
    p.frame(0, 38, 40, 42);
    expect(p.now().of).toEqual([0, 1, 1, 1]);
    expect(p.stay(0, 38, 40, 42).squares).toEqual([[[0], 0], [[1, 2, 3], 40]]);
    // Each for themselves.
    for (let i = 0; i < 6; i += 1) p.frame(0, 100, 200, 300);
    expect(new Set(p.now().of).size).toBe(4);
    expect(p.now().of[0]).toBe(0);
  });

  it('one far off at once does not draw the others\' square away from them', () => {
    const p = players(2);
    p.ready = false;
    expect(p.frame(0, 500).squares).toEqual([[[0, 1], 0], [[1], 500]]);
    // The first one far off at once: it is there with them.
    p.ready = true;
    p.stay(0, 6);
    expect(p.frame(900, 6).squares[0]).toEqual([[0, 1], 900]);
  });

  it('a picture that goes leaves its square, one that is new reads the first; with the maps on their way for another sun nobody moves', () => {
    const p = players(3);
    p.frame(0, 100);
    p.frame(0, 100);
    expect(p.stay(0)).toEqual({ of: [0, 0, 0], squares: [[[0], 0]] });
    p.ready = null;
    for (let i = 0; i < 3; i += 1) p.frame(0, 100, 5);
    expect([p.now().of, p.squares.coming]).toEqual([[0, 0, 0], -1]);
  });
});
