import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { ShownFrame } from './sprite-pictures';
import { FACING, SpriteRows, type SpriteLookValues } from './sprite-rows';
import { rowOf, rowsRenderer } from './sprite-rows-fixture';

const LOOK: SpriteLookValues = { tint: 0xff8000, flash: 0x0000ff, flashAmount: 1, cutoff: 0.5, lightWrap: 0, paletteRow: 7, inFocus: true, facing: FACING.camera };
const WALK: ShownFrame = { frame: { page: 0, on: [0.25, 0.5, 0.125, 0.5], at: [-1, 0, 3, 2] }, mirrored: false };

describe.each([['WebGPU', false], ['WebGL 2', true]] as const)('the rows of sprites (%s)', (_name, webgl) => {
  it('hold the picture, its place, the look and the frames they are of', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const a = rows.take();
    const b = rows.take();
    rows.look(a, LOOK);
    rows.picture(a, WALK);
    rows.picture(b, { ...WALK, mirrored: true });
    rows.upload(r);
    expect(rowOf(rows, r, a)).toEqual([
      [0.25, 0.5, 0.125, 0.5],
      [-1, 0, 3, 2],
      [0xff8000, 0x0000ff, 0xff8000, 7 * 8 + 4 + 1],
      [0, 0, 0, 1],
      [0, 0, 0, -(2 ** 22)],
      [0, 0, 0, 0],
    ]);
    // Mirrored about the pivot: read from its right edge, standing as far to the other side.
    expect(rowOf(rows, r, b).slice(0, 2)).toEqual([[0.375, 0.5, -0.125, 0.5], [-2, 0, 3, 2]]);
  });

  it('write nothing for a sprite that stands still, and one row for one that changed', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const all = Array.from({ length: 300 }, () => rows.take());
    for (const i of all) {
      rows.look(i, LOOK);
      rows.picture(i, WALK);
    }
    rows.upload(r);
    rows.drawn();
    const before = r.writes;
    expect([rows.upload(r), r.writes - before]).toEqual([0, 0]);
    // A new picture is new in the frame it comes with; a look that fades is not.
    rows.picture(all[299]!, { ...WALK, mirrored: true });
    expect(rows.upload(r)).toBe(4 * 16);
    expect(r.writes - before).toBe(1);
    expect(rowOf(rows, r, all[299]!)[3]![3]).toBe(2);
    rows.look(all[299]!, { ...LOOK, flashAmount: 0 });
    expect(rows.upload(r)).toBe(16);
    expect(rowOf(rows, r, all[299]!)[2]![2]).toBe(0x008000);
    expect(rowOf(rows, r, all[298]!)[3]![3]).toBe(1);
  });

  it('say where a sprite was drawn last, for the one frame it moved in', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const a = rows.take();
    rows.picture(a, WALK);
    rows.drawn();
    const last = new THREE.Matrix4().makeRotationY(Math.PI / 2).scale(new THREE.Vector3(2, 3, 1)).setPosition(5, 6, 7);
    rows.moved(a, last.elements);
    // Prepared twice, as a frame held for its programs is: still the same frame.
    rows.moved(a, last.elements);
    rows.upload(r);
    const row = rowOf(rows, r, a);
    expect(row[3]!.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 0, -2, 1]);
    expect(row[4]!.map((v) => Math.round(v * 1e6) / 1e6 + 0)).toEqual([0, 3, 0, 2]);
    expect(row[5]!.slice(0, 3)).toEqual([5, 6, 7]);
    expect(rows.now).toBe(2);
    rows.drawn();
    expect([rows.now, rows.upload(r)]).toEqual([3, 0]);
  });

  it('keep the way a picture runs for a light through a move and another picture', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const a = rows.take();
    rows.cast(a, 0.75);
    rows.moved(a, new THREE.Matrix4().setPosition(5, 6, 7).elements);
    rows.picture(a, WALK);
    rows.look(a, LOOK);
    rows.upload(r);
    expect(rowOf(rows, r, a)[5]).toEqual([5, 6, 7, 0.75]);
  });

  it('grow with every row kept, and give a row to the next sprite as new', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const all = Array.from({ length: 200 }, () => rows.take());
    for (const i of all) rows.picture(i, { ...WALK, frame: { ...WALK.frame, on: [i, 0, 1, 1] } });
    rows.upload(r);
    const more = Array.from({ length: 1000 }, () => rows.take());
    for (const i of more) rows.picture(i, { ...WALK, frame: { ...WALK.frame, on: [i, 0, 1, 1] } });
    rows.upload(r);
    for (const i of [0, 199, 200, 255, 256, 1199]) expect(rowOf(rows, r, i)[0]![0]).toBe(i);
    expect(rows.size).toBe(1200);
    rows.moved(5, new THREE.Matrix4().elements);
    rows.give(5);
    expect(rows.size).toBe(1199);
    expect(rows.take()).toBe(5);
    rows.upload(r);
    expect([rowOf(rows, r, 5)[3]![3], rowOf(rows, r, 5)[4]![3]]).toEqual([-(2 ** 22), -(2 ** 22)]);
  });

  it('hold what each further picture sees of its own beside what the first one does, however many rows come', () => {
    const rows = new SpriteRows();
    const r = rowsRenderer(webgl);
    const a = rows.take();
    rows.picture(a, WALK);
    rows.look(a, LOOK);
    rows.upload(r);
    rows.drawn();
    rows.hold(3);
    rows.picture(a, { ...WALK, mirrored: true }, 2);
    rows.upload(r);
    const [on, at] = [[0.25, 0.5, 0.125, 0.5], [-1, 0, 3, 2]];
    expect([0, 1, 2].map((v) => rowOf(rows, r, a, v).slice(0, 2))).toEqual([[on, at], [[0, 0, 0, 0], [0, 0, 0, 0]], [[0.375, 0.5, -0.125, 0.5], [-2, 0, 3, 2]]]);
    // New in the picture it is new in, and in no other; a blink is new in all of them.
    expect([rowOf(rows, r, a)[3]![3], rowOf(rows, r, a, 2)[3]![3]]).toEqual([1, 2]);
    rows.drawn();
    rows.renew(a);
    rows.upload(r);
    expect([0, 1, 2].map((v) => rowOf(rows, r, a, v)[3]![3])).toEqual([3, 3, 3]);
    // Only the one written is sent.
    rows.picture(a, WALK, 1, true);
    expect(rows.upload(r)).toBe(4 * 16);
    expect(rowOf(rows, r, a, 1)[1]).toEqual([-1, 0, 3, -2]);
    // More rows than a line holds: every picture's go along.
    const more = Array.from({ length: 600 }, () => rows.take());
    rows.picture(more[599]!, WALK, 2);
    rows.upload(r);
    expect(rowOf(rows, r, a, 0).slice(0, 3)).toEqual([on, at, [0xff8000, 0x0000ff, 0xff8000, 7 * 8 + 4 + 1]]);
    expect([rowOf(rows, r, a, 1)[1], rowOf(rows, r, a, 2)[0], rowOf(rows, r, more[599]!, 2)[1]]).toEqual([[-1, 0, 3, -2], [0.375, 0.5, -0.125, 0.5], at]);
    // A row given to another sprite shows nothing yet in the further pictures.
    rows.give(a);
    expect(rows.take()).toBe(a);
    rows.upload(r);
    expect([1, 2].map((v) => rowOf(rows, r, a, v).slice(0, 2))).toEqual([[[0, 0, 0, 0], [0, 0, 0, 0]], [[0, 0, 0, 0], [0, 0, 0, 0]]]);
  });
});
