/**
 * Structure grids in the world grid's walk graph: a section's navigation with
 * the structures stamped over its chunk (structure-stamp.ts, held by
 * prop-channel.ts as a chunk's structure classes).
 *
 * A stamped stopping cell (a wall, a floor, a stair step, the foundation: any
 * construction cell the share rule fills) blocks a walker as a world cell of a
 * box form does, so the world's walker goes round a turned building, never
 * through it, and the ground under its foundation is no longer standable. A
 * structure is walked in its own grid's graph, stitched to the world's at its
 * doorsteps and foundation edges (walk-graph-links.ts), so a stamp carries
 * nobody: inside the footprint the world graph holds no place to stand. (One
 * that did would walk a turned floor and its stairs resampled at the world's
 * cells, which loses stair tops and lets a path graze a wall.) A stamped
 * opening or open cell is the world's own. Nothing is stored in the world: the
 * result is made when the walk graph first reads the section, from the classes
 * the channel holds then, and kept while neither changes
 * ({@link StampedSections}).
 */
import { chunkKeyOrNone, type ChunkGrid } from './coords';
import { NAV_CLEARANCE_CELLS, NAV_CLEARANCE_CONTINUES, OCCUPANCY, type NavOut } from './derived-data';
import { STAMP_CLASS } from './structure-stamp';
import type { SectionNav } from './walk-graph-cells';

/** The structure classes the walk graph reads (prop-channel.ts `rooms`: a chunk's {@link STAMP_CLASS} a cell, or null). */
export interface WalkStamps {
  rooms(cx: number, cy: number, cz: number): Uint8Array | null;
}

/** What {@link stampedNav} works in: the section's blocking cells (a bit each), and the cells a walker still stands in with their clearance. */
let blocks = new Uint32Array(0);
let standable = new Uint16Array(0);
let clearance = new Uint8Array(0);

const blocked = (i: number): boolean => ((blocks[i >>> 5]! >>> (i & 31)) & 1) === 1;

/**
 * A section's navigation with the structure classes of its chunk stamped over it: `classes` the chunk's (local index
 * `((x << csh) | z) << csh | y`), the section's cells at (`ox`, `oy`, `oz`) in it, edge `se`. `base` itself (the same
 * object) where no stamped stopping cell falls in the section; an unknown section stays unknown.
 */
export function stampedNav(base: SectionNav, classes: Uint8Array | null, ox: number, oy: number, oz: number, csh: number, se: number): SectionNav {
  if (base === undefined || classes === null) return base;
  const cells = se * se * se;
  const words = cells >>> 5;
  if (blocks.length < words) {
    blocks = new Uint32Array(words);
    standable = new Uint16Array(cells);
    clearance = new Uint8Array(cells);
  }
  blocks.fill(base !== null && base.blocking === OCCUPANCY.solid ? 0xffffffff : 0);
  if (base !== null && base.blocks !== null) blocks.set(base.blocks);
  let any = false;
  for (let x = 0, i = 0; x < se; x++) for (let z = 0; z < se; z++) {
    const row = ((((ox + x) << csh) | (oz + z)) << csh) | oy;
    for (let y = 0; y < se; y++, i++) {
      if (classes[row + y] !== STAMP_CLASS.stop) continue;
      blocks[i >>> 5]! |= 1 << (i & 31);
      any = true;
    }
  }
  if (!any) return base;
  let n = 0;
  for (const i of base?.standable ?? []) {
    if (blocked(i)) continue;
    const top = i - (i % se) + se;
    let end = i + 1;
    while (end < top && end - i < NAV_CLEARANCE_CELLS && !blocked(end)) end++;
    const free = end - i;
    standable[n] = i;
    clearance[n++] = free < NAV_CLEARANCE_CELLS && end === top ? free | NAV_CLEARANCE_CONTINUES : free;
  }
  let whole = -1;
  for (let w = 0; w < words; w++) whole &= blocks[w]!;
  const solid = whole === -1;
  return { blocking: solid ? OCCUPANCY.solid : OCCUPANCY.mixed, blocks: solid ? null : blocks.slice(0, words), standable: standable.slice(0, n), clearance: clearance.slice(0, n) };
}

/** A section as its result had it, and with the stamps over it (the same object where none falls in it). */
interface Stamped {
  readonly own: NavOut | null;
  readonly out: NavOut | null;
}

const madeBytes = (s: Stamped | undefined): number => {
  const nav = s === undefined || s.out === s.own ? null : s.out;
  return nav === null ? 0 : (nav.blocks?.byteLength ?? 0) + nav.standable.byteLength + nav.clearance.byteLength;
};

/**
 * The sections of a walk graph with the stamps over them, each made when first read and kept until its own result is
 * another or its chunk's classes change. Making a chunk again reads the sections of the chunks round it too, so a dig
 * beside houses would stamp dozens of sections it did not touch.
 */
export class StampedSections {
  /** By chunk key: its sections' by their place in it. */
  private readonly kept = new Map<number, (Stamped | undefined)[]>();
  /** Bytes of what was made. */
  bytes = 0;

  constructor(
    private readonly stamps: WalkStamps,
    private readonly grid: ChunkGrid,
    /** A section's edge (cells). */
    private readonly edge: number,
  ) {}

  /** The navigation `own` of section (`sx`, `sy`, `sz`) with the stamps over it ({@link stampedNav}). */
  nav(own: SectionNav, sx: number, sy: number, sz: number): SectionNav {
    if (own === undefined) return undefined;
    const per = this.grid.edge / this.edge;
    const cx = Math.floor(sx / per);
    const cy = Math.floor(sy / per);
    const cz = Math.floor(sz / per);
    const classes = this.stamps.rooms(cx, cy, cz);
    if (classes === null) return own;
    const key = chunkKeyOrNone(this.grid, cx, cy, cz);
    let list = this.kept.get(key);
    if (list === undefined) this.kept.set(key, (list = []));
    const lx = sx - cx * per;
    const ly = sy - cy * per;
    const lz = sz - cz * per;
    const at = (lx * per + lz) * per + ly;
    const had = list[at];
    if (had !== undefined && had.own === own) return had.out;
    const e = this.edge;
    const made: Stamped = { own, out: stampedNav(own, classes, lx * e, ly * e, lz * e, this.grid.shift, e)! };
    list[at] = made;
    this.bytes += madeBytes(made) - madeBytes(had);
    return made.out;
  }

  /** A chunk's classes changed, or it left: what was made for its sections goes. */
  forget(cx: number, cy: number, cz: number): void {
    const key = chunkKeyOrNone(this.grid, cx, cy, cz);
    for (const s of this.kept.get(key) ?? []) this.bytes -= madeBytes(s);
    this.kept.delete(key);
  }

  clear(): void {
    this.kept.clear();
    this.bytes = 0;
  }
}
