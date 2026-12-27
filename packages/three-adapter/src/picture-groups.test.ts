import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { eyesAt, moveEye } from './eyes-fixture';
import { JOIN, KEPT_FRAMES, PART, PerGroup, PictureGroups } from './picture-groups';

const HALF = 32;

/** Which pictures (by their place in the list) each group in use holds, and where its middle is. */
const read = (g: PictureGroups, cameras: readonly THREE.Camera[]): [number, number[], number[]][] =>
  g.groups.flatMap((q, n) => (q.cameras.length === 0 ? [] : [[n, q.cameras.map((c) => cameras.indexOf(c)), q.middle.toArray()] as [number, number[], number[]]]));

describe('PictureGroups', () => {
  it('has one picture in the first group, round its own place', () => {
    const g = new PictureGroups();
    const [a] = eyesAt([1000.1, 7.3, -3.7]);
    g.follow([a!], HALF);
    expect(read(g, [a!])).toEqual([[0, [0], [1000.1, 7.3, -3.7]]]);
    expect(g.of(a!)).toBe(0);
  });

  it('keeps pictures near each other in one group round the middle between them, and gives one that goes off its own at once', () => {
    const g = new PictureGroups();
    const [a, b] = eyesAt([0, 2, 0], [2 * PART * HALF, 4, 0]);
    g.follow([a!, b!], HALF);
    expect(read(g, [a!, b!])).toEqual([[0, [0, 1], [PART * HALF, 3, 0]]]);
    moveEye(b!, 2 * PART * HALF + 0.1);
    g.follow([a!, b!], HALF);
    expect(read(g, [a!, b!])).toEqual([[0, [0], [0, 2, 0]], [1, [1], [2 * PART * HALF + 0.1, 0, 0]]]);
    expect(g.groups[1]!.from).toBe(0);
    // It comes in one frame only.
    g.follow([a!, b!], HALF);
    expect(g.groups[1]!.from).toBe(-1);
  });

  it('puts two together again only once they are somewhat nearer than where they parted', () => {
    const g = new PictureGroups();
    const [a, b] = eyesAt([0, 0, 0], [100, 0, 0]);
    g.follow([a!, b!], HALF);
    moveEye(b!, (PART + JOIN) * HALF);
    g.follow([a!, b!], HALF);
    expect(g.of(b!)).toBe(1);
    moveEye(b!, 2 * JOIN * HALF);
    g.follow([a!, b!], HALF);
    expect(g.of(b!)).toBe(0);
  });

  it('counts the height as often as the box is flatter than wide, and not at all where it reaches any height', () => {
    const [a, b] = eyesAt([0, 0, 0], [0, 2 * PART * HALF * 0.6, 0]);
    const any = new PictureGroups();
    any.follow([a!, b!], HALF);
    expect(any.of(b!)).toBe(0);
    const flat = new PictureGroups();
    flat.follow([a!, b!], HALF, 2);
    expect(flat.of(b!)).toBe(1);
  });

  it('puts four pictures into the groups they stand in, in one frame', () => {
    const g = new PictureGroups();
    const four = eyesAt([0, 0, 0], [500, 0, 0], [502, 0, 0], [0, 0, 500]);
    g.follow(four, HALF);
    expect(read(g, four).map(([, who]) => who)).toEqual([[0], [1, 2], [3]]);
    // One leaves the page: the others keep theirs.
    const before = [four[0]!, four[2]!, four[3]!].map((c) => g.of(c));
    g.follow([four[0]!, four[2]!, four[3]!], HALF);
    expect([four[0]!, four[2]!, four[3]!].map((c) => g.of(c))).toEqual(before);
  });
});

describe('PerGroup', () => {
  it('makes a further one when pictures part, from the one they had, and keeps it for the next time', () => {
    interface One { readonly n: number; from: number | null }
    let made = 0;
    const make = (): One => ({ n: (made += 1), from: null });
    const each = new PerGroup<One>({ n: 0, from: null }, make);
    const [a, b] = eyesAt([0, 0, 0], [1, 0, 0]);
    const frame = (): [number, number][] => {
      each.follow([a!, b!], HALF, 0, (one, from) => void (one.from = from.n));
      const out: [number, number][] = [];
      each.each((one, g) => out.push([one.n, g.cameras.length]));
      return out;
    };
    expect(frame()).toEqual([[0, 2]]);
    moveEye(b!, 100);
    expect(frame()).toEqual([[0, 1], [1, 1]]);
    expect([each.of(a!).n, each.of(b!).n, each.of(b!).from]).toEqual([0, 1, 0]);
    moveEye(b!, 1);
    expect(frame()).toEqual([[0, 2]]);
    moveEye(b!, 100);
    each.of(b!).from = null;
    expect(frame()).toEqual([[0, 1], [1, 1]]);
    expect([made, each.all.length, each.of(b!).from]).toEqual([1, 2, 0]);
  });

  it('lets a further one go that nobody has had for a while, and makes another when they part again', () => {
    let made = 0;
    const gone: number[] = [];
    const each = new PerGroup<number>(0, () => (made += 1), (one) => gone.push(one));
    const [a, b] = eyesAt([0, 0, 0], [100, 0, 0]);
    const frame = (): number => {
      each.follow([a!, b!], HALF, 0, () => undefined);
      return each.of(b!);
    };
    expect(frame()).toBe(1);
    moveEye(b!, 1);
    for (let i = 0; i < KEPT_FRAMES; i += 1) expect(frame()).toBe(0);
    expect([gone, each.all]).toEqual([[], [0, 1]]);
    // They part before it is let go: it is the same one, and its time begins anew.
    moveEye(b!, 100);
    expect(frame()).toBe(1);
    moveEye(b!, 1);
    for (let i = 0; i < KEPT_FRAMES; i += 1) frame();
    expect([gone, each.all]).toEqual([[], [0, 1]]);
    frame();
    expect([gone, each.all]).toEqual([[1], [0]]);
    moveEye(b!, 100);
    expect([frame(), each.all]).toEqual([2, [0, 2]]);
  });
});
