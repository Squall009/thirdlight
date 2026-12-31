/**
 * The decal index changing in place (DecalGrid.set): a moved, added or
 * removed decal rewrites only its cells, and every lookup then finds what a
 * whole build of the same decals finds. Pure, no GPU.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { DECAL_CELL_BUDGET } from '@thirdlight/project-model';

import { DecalGrid, decalIndexTexelsMost, decalRowsAt, DECAL_ROW_TEXELS, DECAL_TEXTURE_WIDTH, packDecalOpacity, packDecalRow, type DecalBox, type DecalRow } from './decal-index';

const box = (x: number, y: number, z: number, side = 1, sortOrder = 0): DecalBox => ({ min: [x - side / 2, y - side / 2, z - side / 2], max: [x + side / 2, y + side / 2, z + side / 2], sortOrder });

/** Every point a lookup can tell apart near the boxes: each box's centre and corners, and points between. */
function probes(boxes: readonly (DecalBox | undefined)[], r: () => number): { x: number; y: number; z: number }[] {
  const out: { x: number; y: number; z: number }[] = [];
  for (const b of boxes) {
    if (b === undefined) continue;
    for (let k = 0; k < 6; k++) out.push({ x: b.min[0]! + r() * (b.max[0]! - b.min[0]!), y: b.min[1]! + r() * (b.max[1]! - b.min[1]!), z: b.min[2]! + r() * (b.max[2]! - b.min[2]!) });
  }
  for (let k = 0; k < 200; k++) out.push({ x: -60 + r() * 120, y: -4 + r() * 8, z: -60 + r() * 120 });
  return out;
}

describe('the decal index changing in place', () => {
  it('after moves, spawns and removals every lookup lists what a whole build lists', () => {
    const r = mulberry32(7);
    const boxes: (DecalBox | undefined)[] = Array.from({ length: 300 }, () => box(-40 + r() * 80, -1 + r() * 2, -40 + r() * 80, 0.6 + r() * 1.4, Math.floor(r() * 3)));
    const seq = boxes.map((_, i) => i);
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes, seq);
    let rebuilds = 0;
    let next = boxes.length;
    for (let round = 0; round < 400; round++) {
      const u = r();
      let i: number;
      if (u < 0.6) {
        // A decal moves a little (a door, a cart).
        i = Math.floor(r() * boxes.length);
        const b = boxes[i];
        if (b === undefined) continue;
        boxes[i] = box((b.min[0]! + b.max[0]!) / 2 + r() - 0.5, (b.min[1]! + b.max[1]!) / 2, (b.min[2]! + b.max[2]!) / 2 + r() - 0.5, b.max[0]! - b.min[0]!, b.sortOrder);
      } else if (u < 0.8) {
        // A spawn takes a free row, or a new one.
        i = boxes.findIndex((b) => b === undefined);
        if (i < 0) i = boxes.length;
        boxes[i] = box(-40 + r() * 80, -1 + r() * 2, -40 + r() * 80, 0.5 + r(), Math.floor(r() * 3));
        seq[i] = next++;
      } else {
        i = Math.floor(r() * boxes.length);
        boxes[i] = undefined;
      }
      if (!grid.set(i, boxes[i], seq[i])) {
        rebuilds += 1;
        grid.build(boxes, seq);
      }
    }
    const whole = new DecalGrid(DECAL_CELL_BUDGET);
    whole.build(boxes, seq);
    const at = (g: DecalGrid, p: { x: number; y: number; z: number }): number[] => decalRowsAt(g.view(), p);
    for (const p of probes(boxes, r)) {
      // What each finds is every decal whose box holds the point, in drawing order (the cells differ, the boxes do not).
      const holds = (g: DecalGrid): number[] => at(g, p).filter((k) => boxes[k] !== undefined && [0, 1, 2].every((a) => boxes[k]!.min[a]! <= [p.x, p.y, p.z][a]! && [p.x, p.y, p.z][a]! <= boxes[k]!.max[a]!));
      expect(holds(grid), JSON.stringify(p)).toEqual(holds(whole));
    }
    expect(grid.entries).toBeGreaterThan(0);
    expect(grid.dropped).toBe(whole.dropped);
    expect(rebuilds).toBeLessThan(5);
  });

  it('takes no more room than it says as many decals may need, however large they are and wherever they lie', () => {
    const r = mulberry32(11);
    const lines = (texels: number): number => Math.ceil(texels / DECAL_TEXTURE_WIDTH);
    let nearest = 0;
    for (const n of [1, 40, 340, 900]) {
      for (const [spread, largest] of [[2, 1], [40, 1], [400, 1], [400, 3], [400, 8]] as const) {
        const grid = new DecalGrid(DECAL_CELL_BUDGET);
        grid.build(Array.from({ length: n }, () => box(r() * spread, r() * spread, r() * spread, 0.5 + r() * largest)));
        const most = lines(decalIndexTexelsMost(n));
        expect(grid.view().height, `${n} within ${spread} m`).toBeLessThanOrEqual(most);
        nearest = Math.max(nearest, grid.view().height / most);
      }
    }
    expect(nearest, 'nor does it say far too much').toBeGreaterThan(0.5);
  });

  it('large authored decals, then many small spawns: the cells follow the sizes as a whole build sizes them', () => {
    // Ten 4 m puddles on the floor, then bullet holes (0.15 m) spawned one by one in a cluster on a wall.
    const r = mulberry32(11);
    const boxes: (DecalBox | undefined)[] = Array.from({ length: 10 }, (_, k) => ({ min: [k * 9 - 2, -0.25, -2], max: [k * 9 + 2, 0.25, 2], sortOrder: 0 }));
    const seq = boxes.map((_, i) => i);
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes, seq);
    const whole = new DecalGrid(DECAL_CELL_BUDGET);
    let rebuilds = 0;
    for (let k = 0; k < 60; k++) {
      const x = 20 + (k % 12) * 0.2 + r() * 0.05;
      const y = 1 + Math.floor(k / 12) * 0.2;
      const i = boxes.length;
      boxes[i] = { min: [x - 0.075, y - 0.075, 9.95], max: [x + 0.075, y + 0.075, 10.05], sortOrder: 0 };
      seq[i] = i;
      if (!grid.set(i, boxes[i], seq[i])) {
        rebuilds += 1;
        grid.build(boxes, seq);
      }
      // No hole is left out that a whole build would hold.
      whole.build(boxes, seq);
      expect(grid.dropped, `${k}`).toBeLessThanOrEqual(whole.dropped);
    }
    // Sized as a whole build sizes them (within the quarter octave the counts tell apart), dropping what it drops.
    const near = (a: readonly number[], b: readonly number[]): boolean => a.every((v, k) => Math.abs(Math.log2(v / b[k]!)) <= 0.25 + 1e-9);
    expect(near(grid.cell, whole.cell), `${grid.cell} vs ${whole.cell}`).toBe(true);
    expect(grid.dropped).toBe(whole.dropped);
    expect(grid.droppedDecals).toBe(whole.droppedDecals);
    // What each lookup draws: every decal whose box holds the point, in drawing order.
    for (const p of probes(boxes, r)) {
      const holds = (g: DecalGrid): number[] => decalRowsAt(g.view(), p).filter((k) => [0, 1, 2].every((a) => boxes[k]!.min[a]! <= [p.x, p.y, p.z][a]! && [p.x, p.y, p.z][a]! <= boxes[k]!.max[a]!));
      expect(holds(grid), JSON.stringify(p)).toEqual(holds(whole));
    }
    // The sizes changed once or twice on the way, not at every spawn.
    expect(rebuilds).toBeLessThan(6);
    // Taken out again: back to cells sized for the puddles.
    for (let i = 10; i < boxes.length; i++) {
      boxes[i] = undefined;
      if (!grid.set(i, undefined)) grid.build(boxes, seq);
    }
    const puddles = new DecalGrid(DECAL_CELL_BUDGET);
    puddles.build(boxes, seq);
    expect(near(grid.cell, puddles.cell), `${grid.cell} vs ${puddles.cell}`).toBe(true);
  });

  it('decals of two sizes, about as many of the one as of the other, come and go without a build', () => {
    // The median extent is the one or the other by which came or went last.
    const r = mulberry32(5);
    const at = (side: number): DecalBox => box(-40 + r() * 80, -1 + r() * 2, -40 + r() * 80, side);
    const boxes: (DecalBox | undefined)[] = Array.from({ length: 200 }, (_, i) => at(i % 2 === 0 ? 0.4 : 1.2));
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes);
    for (let round = 0; round < 60; round++) {
      const small = round % 4 < 2;
      const i = small ? 2 * (round % 50) : 2 * (round % 50) + 1;
      boxes[i] = undefined;
      expect(grid.set(i, undefined), `${round} goes`).toBe(true);
      boxes[i] = at(small ? 1.2 : 0.4);
      expect(grid.set(i, boxes[i]), `${round} comes`).toBe(true);
    }
    const whole = new DecalGrid(DECAL_CELL_BUDGET);
    whole.build(boxes);
    for (const p of probes(boxes, r)) {
      const holds = (g: DecalGrid): number[] => decalRowsAt(g.view(), p).filter((k) => [0, 1, 2].every((a) => boxes[k]!.min[a]! <= [p.x, p.y, p.z][a]! && [p.x, p.y, p.z][a]! <= boxes[k]!.max[a]!));
      expect(holds(grid), JSON.stringify(p)).toEqual(holds(whole));
    }
    // Once nearly all are of the one size, the cells are too.
    let builds = 0;
    for (let i = 0; i < boxes.length; i++) {
      boxes[i] = at(0.4);
      if (!grid.set(i, boxes[i])) {
        builds += 1;
        grid.build(boxes);
      }
    }
    whole.build(boxes);
    expect(grid.cell.every((v, a) => Math.abs(Math.log2(v / whole.cell[a]!)) <= 0.25 + 1e-9), `${grid.cell} vs ${whole.cell}`).toBe(true);
    expect(builds).toBeLessThan(3);
  });

  it('says what it wrote: a copy that takes only that holds what the index holds, and it is each decal\'s own few cells', () => {
    const r = mulberry32(17);
    const at = (): DecalBox => box(-60 + r() * 120, -1 + r() * 2, -60 + r() * 120, 0.6 + r());
    const boxes: (DecalBox | undefined)[] = Array.from({ length: 300 }, at);
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes);
    const copy = new Float32Array(grid.data.length);
    const take = (): number => {
      let texels = 0;
      for (const [from, to] of grid.takeWritten()) {
        copy.set(grid.data.subarray(from * 4, to * 4), from * 4);
        texels += to - from;
      }
      return texels;
    };
    expect(take(), 'all of a new layout').toBe(grid.height * DECAL_TEXTURE_WIDTH);
    let most = 0;
    for (let round = 0; round < 300; round++) {
      const i = Math.floor(r() * boxes.length);
      boxes[i] = boxes[i] === undefined || r() < 0.7 ? at() : undefined;
      expect(grid.set(i, boxes[i]), `${round}`).toBe(true);
      most = Math.max(most, take());
      expect(copy.findIndex((v, k) => v !== grid.data[k]), `${round}: the first that differs`).toBe(-1);
    }
    // The cells it left and those it entered, a slot and a short list each (and what moved up into the slots given back).
    expect(most).toBeLessThan(600);
    expect(take(), 'nothing since').toBe(0);
  });

  it('a decal far larger than the others goes in where it is, as long as they reach into few cells on average', () => {
    const r = mulberry32(23);
    const boxes: (DecalBox | undefined)[] = Array.from({ length: 200 }, () => box(-40 + r() * 80, 0, -40 + r() * 80, 1));
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes);
    const { cell } = grid;
    // A few hundred cells: more than a build would leave each of them on average, far fewer than all may have together.
    const large: DecalBox = { min: [-8, -0.5, -8], max: [8, 0.5, 8], sortOrder: 0 };
    expect(grid.set(200, large)).toBe(true);
    boxes[200] = large;
    expect(grid.cell).toBe(cell);
    for (let k = 0; k < 100; k++) expect(decalRowsAt(grid.view(), { x: -8 + r() * 16, y: 0, z: -8 + r() * 16 })).toContain(200);
    expect(grid.set(200, undefined)).toBe(true);
    for (let k = 0; k < 100; k++) expect(decalRowsAt(grid.view(), { x: -8 + r() * 16, y: 0, z: -8 + r() * 16 })).not.toContain(200);
  });

  it('decals of about the size the cells were laid out for ask for no other cells, those of quite another size do', () => {
    const laidOut = (): { grid: DecalGrid; at: (i: number, side: number) => DecalBox } => {
      const r = mulberry32(29);
      const at = (i: number, side: number): DecalBox => box(-60 + (i % 20) * 6 + r(), 0, -60 + Math.floor(i / 20) * 6 + r(), side);
      const grid = new DecalGrid(DECAL_CELL_BUDGET);
      grid.build(Array.from({ length: 100 }, (_, i) => at(i, 1)));
      return { grid, at };
    };
    const all = (side: number): boolean => {
      const { grid, at } = laidOut();
      return Array.from({ length: 100 }, (_, i) => grid.set(i, at(i, side))).every((ok) => ok);
    };
    for (const side of [0.6, 0.8, 1.3]) expect(all(side), `${side} m`).toBe(true);
    for (const side of [0.3, 3]) expect(all(side), `${side} m`).toBe(false);
  });

  it('a decal that fades has only its opacity written, as its whole row has it', () => {
    const row = (opacity: number): DecalRow => ({ worldToBox: Array.from({ length: 12 }, (_, k) => k + 1), min: [0, 0, 0], max: [1, 1, 1], rect: [0.1, 0.2, 0.3, 0.4], layers: [1, 2, 3], footprint: 4, opacity: [1, 0.9, 0.8, 0.7, 0.6, 0.5], normalFadeCos: [0.1, 0.2], edgeFade: [0.3, 0.4], fadeDistance: 30, layerMask: 5, tint: [0.2, 0.4, 0.6, opacity], emissive: [0.7, 0.8, 0.9], aoIntensity: 0.5, roughness: 0.3, metalness: 0.2, normalScale: [1, 1], sortOrder: 0 });
    const data = new Float32Array(3 * DECAL_ROW_TEXELS * 4);
    const whole = new Float32Array(data.length);
    for (let i = 0; i < 3; i++) {
      packDecalRow(data, i, row(1));
      packDecalRow(whole, i, row(i === 1 ? 0.25 : 1));
    }
    packDecalOpacity(data, 1, 0.25);
    expect(data).toEqual(whole);
  });

  it('a moved decal leaves its old cells and enters its new ones, keeping the drawing order', () => {
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build([box(0, 0, 0, 1, 5), box(0.2, 0, 0, 1, -3), box(9, 0, 0, 1, 0)]);
    expect(decalRowsAt(grid.view(), { x: 0.1, y: 0, z: 0 })).toEqual([1, 0]);
    expect(grid.set(2, box(0.1, 0, 0, 1, 0))).toBe(true);
    expect(decalRowsAt(grid.view(), { x: 0.1, y: 0, z: 0 })).toEqual([1, 2, 0]);
    expect(decalRowsAt(grid.view(), { x: 9, y: 0, z: 0 })).toEqual([]);
    // Past the grid's corner (negative cells) it is still found.
    expect(grid.set(2, box(-30, -5, -30, 1, 0))).toBe(true);
    expect(decalRowsAt(grid.view(), { x: -30, y: -5, z: -30 })).toEqual([2]);
    // A higher sort order moves it on top.
    expect(grid.set(1, box(0.2, 0, 0, 1, 9))).toBe(true);
    expect(decalRowsAt(grid.view(), { x: 0.1, y: 0, z: 0 })).toEqual([0, 1]);
    // Removed: gone from its cells; the cells probed past an emptied slot move up and are still found.
    expect(grid.set(0, undefined)).toBe(true);
    expect(decalRowsAt(grid.view(), { x: 0.1, y: 0, z: 0 })).toEqual([1]);
  });

  it('counts the budget\'s drops as decals come and go, and says when its layout cannot take a change', () => {
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    const boxes = Array.from({ length: DECAL_CELL_BUDGET }, (_, i) => box(0, 0, 0, 1, i));
    grid.build(boxes);
    expect(grid.dropped).toBe(0);
    // One more on the same spot: the lowest order drops there.
    expect(grid.set(DECAL_CELL_BUDGET, box(0, 0, 0, 1, 100))).toBe(true);
    expect(grid.droppedDecals).toBe(1);
    expect(decalRowsAt(grid.view(), { x: 0, y: 0, z: 0 })[0]).toBe(1);
    expect(grid.set(DECAL_CELL_BUDGET, undefined)).toBe(true);
    expect(grid.dropped).toBe(0);
    expect(grid.droppedDecals).toBe(0);
    // A decal far larger than the cells were sized for asks for a build (larger cells).
    expect(grid.set(3, box(0, 0, 0, 200))).toBe(false);
    // An empty grid has no layout yet.
    const empty = new DecalGrid(DECAL_CELL_BUDGET);
    empty.build([]);
    expect(empty.set(0, box(0, 0, 0))).toBe(false);
  });

  it('moving one decal of a few hundred updates the index in place, never rebuilding it', () => {
    const r = mulberry32(3);
    const boxes = Array.from({ length: 400 }, () => box(-50 + r() * 100, 0, -50 + r() * 100, 0.6 + r() * 1.4));
    const grid = new DecalGrid(DECAL_CELL_BUDGET);
    grid.build(boxes);
    const moves = 2000;
    let rebuilds = 0;
    const t0 = performance.now();
    for (let k = 0; k < moves; k++) {
      const i = k % boxes.length;
      const b = boxes[i]!;
      const c = [(b.min[0]! + b.max[0]!) / 2 + 0.05, 0, (b.min[2]! + b.max[2]!) / 2];
      boxes[i] = box(c[0]!, c[1]!, c[2]!, b.max[0]! - b.min[0]!);
      if (!grid.set(i, boxes[i])) {
        rebuilds++;
        grid.build(boxes);
      }
    }
    const each = (performance.now() - t0) / moves;
    // The time is printed, not asserted (it reads the host's load); the rule is that a move updates the index in place.
    console.log(`decal index: ${each.toFixed(4)} ms a moved decal (${boxes.length} decals), ${rebuilds} rebuilds`);
    expect(rebuilds).toBe(0);
  });
});
