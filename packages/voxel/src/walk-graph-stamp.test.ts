/**
 * Structures stamped over a section's navigation: the result against the rule
 * read cell by cell, over random ground and random stamps; and a walk graph's
 * sections kept with the stamps over them: made once, made again for another
 * result or other classes, let go with their chunk.
 */
import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { chunkGrid } from './coords';
import { NAV_CLEARANCE_CELLS, NAV_CLEARANCE_CONTINUES, OCCUPANCY, type NavOut } from './derived-data';
import { STAMP_CLASS } from './structure-stamp';
import { StampedSections, stampedNav } from './walk-graph-stamp';

const grid = chunkGrid(32);
const SE = 16;
const CELLS = SE ** 3;
const at = (x: number, y: number, z: number): number => (x * SE + z) * SE + y;
const classAt = (x: number, y: number, z: number): number => (((x << grid.shift) | z) << grid.shift) | y;

/** A section's navigation from which cells block and which carry a walker (what a derive would give). */
function navOf(blocks: (x: number, y: number, z: number) => boolean, carries: (x: number, y: number, z: number) => boolean): NavOut {
  const bits = new Uint32Array(CELLS / 32);
  const standable: number[] = [];
  const clearance: number[] = [];
  let blocking = 0;
  for (let x = 0; x < SE; x++) for (let z = 0; z < SE; z++) for (let y = 0; y < SE; y++) {
    if (blocks(x, y, z)) {
      bits[at(x, y, z) >>> 5]! |= 1 << (at(x, y, z) & 31);
      blocking++;
      continue;
    }
    if (!carries(x, y, z)) continue;
    let free = 0;
    while (free < NAV_CLEARANCE_CELLS && y + free < SE && !blocks(x, y + free, z)) free++;
    standable.push(at(x, y, z));
    clearance.push(free < NAV_CLEARANCE_CELLS && y + free === SE ? free | NAV_CLEARANCE_CONTINUES : free);
  }
  const mixed = blocking > 0 && blocking < CELLS;
  return { blocking: blocking === 0 ? OCCUPANCY.empty : mixed ? OCCUPANCY.mixed : OCCUPANCY.solid, blocks: mixed ? bits : null, standable: Uint16Array.from(standable), clearance: Uint8Array.from(clearance) };
}

/** Ground up to `h` cells, a few cells higher or lower a column. */
function ground(rnd: () => number, h: number): NavOut {
  const tops = Array.from({ length: SE * SE }, () => h + Math.floor(rnd() * 3) - 1);
  return navOf((x, y, z) => y < tops[x * SE + z]!, (x, y, z) => y === tops[x * SE + z]!);
}

/** A chunk's classes: a stop in a share `stops` of its cells, some openings, the rest open. */
function classes(rnd: () => number, stops: number): Uint8Array {
  return Uint8Array.from({ length: grid.cellsPerChunk }, () => (rnd() < stops ? STAMP_CLASS.stop : rnd() < 0.1 ? STAMP_CLASS.opening : STAMP_CLASS.open));
}

describe('structures stamped over a section’s navigation', () => {
  it('blocks where a stamped stop falls, carries nobody over it, and is the section’s own everywhere else', () => {
    const rnd = mulberry32(11);
    const solid = navOf(() => true, () => false);
    const seen = { mixed: 0, solid: 0, own: 0 };
    for (let k = 0; k < 200; k++) {
      const own = [null, solid, ground(rnd, 0), ground(rnd, 1 + Math.floor(rnd() * 16))][k % 4]!;
      const stamps = rnd() < 0.9 ? classes(rnd, [0, 0.0002, 0.02, 1][Math.floor(rnd() * 4)]!) : null;
      const [ox, oy, oz] = [0, 0, 0].map(() => (rnd() < 0.5 ? 0 : SE)) as [number, number, number];
      const stop = (x: number, y: number, z: number): boolean => stamps !== null && stamps[classAt(ox + x, oy + y, oz + z)] === STAMP_CLASS.stop;
      const ownBlocks = (i: number): boolean => own !== null && (own.blocking === OCCUPANCY.solid || (own.blocks !== null && ((own.blocks[i >>> 5]! >>> (i & 31)) & 1) === 1));
      const stands = new Set(own?.standable ?? []);
      const want = navOf((x, y, z) => ownBlocks(at(x, y, z)) || stop(x, y, z), (x, y, z) => stands.has(at(x, y, z)));
      const got = stampedNav(own, stamps, ox, oy, oz, grid.shift, SE);
      let any = false;
      for (let i = 0; i < CELLS && !any; i++) any = stop(i >> 8, i & 15, (i >> 4) & 15);
      if (!any) {
        expect(got).toBe(own);
        seen.own++;
        continue;
      }
      expect(got).toEqual(want);
      seen[want.blocking === OCCUPANCY.solid ? 'solid' : 'mixed']++;
    }
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(10);
    expect(stampedNav(undefined, classes(rnd, 1), 0, 0, 0, grid.shift, SE)).toBeUndefined();
  });
});

describe('a walk graph’s sections with the stamps over them', () => {
  const rnd = mulberry32(5);
  /** Two chunks side by side with a stamp in each, none anywhere else. */
  function world(): { chunks: Map<string, Uint8Array>; s: StampedSections } {
    const chunks = new Map([['0,0,0', classes(rnd, 0.02)], ['1,0,0', classes(rnd, 0.02)]]);
    return { chunks, s: new StampedSections({ rooms: (cx, cy, cz) => chunks.get(`${cx},${cy},${cz}`) ?? null }, grid, SE) };
  }

  it('stamps a section once, and again only for another result or other classes in its chunk', () => {
    const { chunks, s } = world();
    const own = ground(rnd, 5);
    const first = s.nav(own, 1, 0, 1)!;
    const beside = s.nav(null, 2, 1, 0)!;
    expect(first).toEqual(stampedNav(own, chunks.get('0,0,0')!, 16, 0, 16, grid.shift, SE));
    expect(beside).toEqual(stampedNav(null, chunks.get('1,0,0')!, 0, 16, 0, grid.shift, SE));
    expect(s.nav(own, 1, 0, 1)).toBe(first);
    expect(s.nav(null, 2, 1, 0)).toBe(beside);
    // A new result, though it reads the same.
    const again = s.nav(ground(mulberry32(1), 5), 1, 0, 1)!;
    expect(again).not.toBe(first);
    // Other classes, written into the chunk's own array: its sections are stamped again once it is told, the other chunk's stand.
    chunks.get('0,0,0')!.fill(STAMP_CLASS.open);
    chunks.get('0,0,0')![classAt(20, 9, 20)] = STAMP_CLASS.stop;
    s.forget(0, 0, 0);
    const hit = s.nav(own, 1, 0, 1)!;
    expect(hit).toEqual(stampedNav(own, chunks.get('0,0,0')!, 16, 0, 16, grid.shift, SE));
    expect(hit).not.toEqual(first);
    expect(s.nav(null, 2, 1, 0)).toBe(beside);
  });

  it('gives a section its own navigation where its chunk has no stamp, or none of its cells one; a section not known stays so', () => {
    const { chunks, s } = world();
    const own = ground(rnd, 5);
    expect(s.nav(own, 0, 0, 2)).toBe(own);
    chunks.set('0,0,0', new Uint8Array(grid.cellsPerChunk));
    expect(s.nav(own, 0, 0, 0)).toBe(own);
    expect(s.nav(undefined, 1, 0, 1)).toBeUndefined();
    expect(s.bytes).toBe(0);
  });

  it('counts the bytes it keeps, and lets a chunk’s go with it', () => {
    const { s } = world();
    const size = (n: NavOut): number => n.blocks!.byteLength + n.standable.byteLength + n.clearance.byteLength;
    const a = s.nav(ground(rnd, 5), 0, 0, 0)!;
    const b = s.nav(ground(rnd, 5), 2, 0, 0)!;
    expect(s.bytes).toBe(size(a) + size(b));
    const c = s.nav(ground(rnd, 9), 0, 0, 0)!;
    expect(s.bytes).toBe(size(c) + size(b));
    s.forget(0, 0, 0);
    expect(s.bytes).toBe(size(b));
    s.clear();
    expect(s.bytes).toBe(0);
  });
});
