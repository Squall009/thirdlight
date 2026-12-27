/**
 * Hands a voxel world's near water over to its far water: before each frame,
 * how far from the eye the near water ends, which of it gives way, and what
 * the far water learns of it. The shaders do the rest (fluid-band.ts).
 *
 * - **The end** lies a little inside the detail ring, and inside every edge
 *   near water is cut at: the side of a chunk it reaches whose neighbour the
 *   near field does not draw at level 0 (the ring's ragged rim, and whatever
 *   has not streamed in yet). So the rim is never seen, and while a world
 *   loads far water stands in for the chunks to come. It draws in at once
 *   when an edge comes nearer, and goes out again over a second or two. Each
 *   picture of a split screen has an eye, a part of the near field and so an
 *   end of its own; what gives way and what far water learns is one for all.
 * - **What gives way** is near water the far field holds: each top's
 *   vertices are looked up in the far rectangles over them, again whenever
 *   those change, a few chunks a frame. The rest (a brook narrower than the
 *   far field keeps, water under a bridge or a roof) stays whole.
 * - **What far water learns**: the level a chunk's water lies at, where most
 *   of it lies at one, which the far field keeps only to a step.
 */
import type * as THREE from 'three';
import { VOXEL_SIZE_M, type ChunkGrid, type FloatingOrigin } from '@thirdlight/voxel';
import { FLUID_HELD_ATTRIBUTE, NO_FLUID_BAND_M, type FluidBandEnds } from './fluid-band';
import { MOST_VIEWS } from './view-cull';
import type { FarCover } from './voxel-far-common';
import type { FarLiquidView } from './voxel-far-liquid';
import { LIQUID_TOPS_KEY, type LiquidTops } from './voxel-liquid-draw';

/** The share of the detail ring near water is drawn over at most. */
const RING_SHARE = 0.96;
/** Metres the near water ends short of an edge it is cut at. */
const EDGE_MARGIN_M = 1;
/** Metres a second the near water's end goes out at. */
const GROW_M_S = 25;
/** The least the end is put at (metres). */
const LEAST_END_M = 1;
/** Chunks looked up again in a frame after a far change (one never looked up is looked up at once). */
const LOOKS_A_FRAME = 4;
/** Metres a far rectangle may lie off a top and still hold its water, beside what its own height may be off. */
const HELD_WITHIN_M = 0.3;
/** Square metres of a chunk's water at one height that make it the level of that water. */
const LEVEL_LEAST_M2 = 32;

/** The near water a hand-over looks after. */
export interface HandoverWater {
  /** The liquid meshes drawn now. */
  readonly drawn: Iterable<THREE.Mesh>;
  /** What those meshes read the end from. */
  readonly band: FluidBandEnds;
  /** Leaves a mesh out of the pictures (bits by their numbers) it has nothing to draw in, and of no others. */
  rest(mesh: THREE.Mesh, pictures: number): void;
}

/** A picture's eye. */
export interface PictureEye {
  /** The picture's number. */
  readonly slot: number;
  /** Where it is (metres, the page's). */
  readonly at: readonly number[];
}

export interface FluidHandoverOptions {
  readonly grid: ChunkGrid;
  readonly origin: FloatingOrigin;
  readonly cover: FarCover;
  readonly far: FarLiquidView;
  readonly near: HandoverWater;
}

/** What is known of one near water mesh. */
interface NearWater {
  readonly tops: LiquidTops;
  /** Its chunk's corner, and its tops' ground (x0, z0, x1, z1): metres from the world's cell 0. */
  readonly at: readonly [number, number, number];
  readonly ground: readonly [number, number, number, number];
  /** The far water and the cover it was last looked up in (−1: never). */
  farVersion: number;
  coverVersion: number;
  /** All it draws is water the far field holds. */
  held: boolean;
  /** The sides it is cut at in each picture, by the picture's number: segments (x0, z0, x1, z1). */
  readonly edges: ReadonlyArray<readonly [number, number, number, number]>[];
}

const NO_EDGES: NearWater['edges'][number] = [];

/** Metres over the ground from a point to an axis-aligned box (a segment is one). */
function away(x: number, z: number, b: readonly [number, number, number, number]): number {
  return Math.hypot(Math.max(b[0] - x, 0, x - b[2]), Math.max(b[1] - z, 0, z - b[3]));
}

export class FluidHandover {
  private readonly known = new WeakMap<THREE.Mesh, NearWater>();
  /** By picture number: where the near water ends in it (null: nowhere). */
  private readonly ends: (number | null)[] = new Array<number | null>(MOST_VIEWS).fill(null);
  private at = 0;
  /** The detail ring's reach (metres; null: not known). */
  ringM: number | null = null;

  constructor(private readonly o: FluidHandoverOptions) {}

  /** Where the near water ends now in picture `slot` (metres from its eye; null: it is drawn to its chunks' edges). */
  endIn(slot: number): number | null {
    return this.ends[slot] ?? null;
  }

  /**
   * Before a frame at `now` (ms): `eyes` the pictures' eyes (none: not known), which {@link ringM} lies round.
   * True: a picture changes with it.
   */
  frame(eyes: readonly PictureEye[], now: number): boolean {
    const { cover, far, near, origin } = this.o;
    far.refresh();
    const seconds = Math.min(Math.max(now - this.at, 0), 100) / 1000;
    this.at = now;
    const on = far.quads > 0 && cover.sent;
    let changed = false;
    // A picture that is no more, or has no far water to hand over to.
    for (let slot = 0; slot < MOST_VIEWS; slot++) if (!on || !eyes.some((e) => e.slot === slot)) changed = this.put(slot, null) || changed;
    if (!on || eyes.length === 0) {
      if (changed) for (const mesh of near.drawn) near.rest(mesh, 0);
      return changed;
    }
    let looks = LOOKS_A_FRAME;
    for (const mesh of near.drawn) {
      const w = this.waterOf(mesh);
      if (w.coverVersion !== cover.version) {
        w.edges.length = 0;
        for (const { slot } of eyes) w.edges[slot] = this.edgesOf(w, slot);
        w.coverVersion = cover.version;
      }
      if (w.farVersion !== far.version && (w.farVersion < 0 || looks-- > 0)) changed = this.look(mesh, w) || changed;
    }
    const places = eyes.map(({ slot, at }) => ({ slot, x: at[0]! + origin.origin.x * VOXEL_SIZE_M, z: at[2]! + origin.origin.z * VOXEL_SIZE_M }));
    for (const { slot, x, z } of places) {
      let edge = Infinity;
      for (const mesh of near.drawn) for (const e of this.known.get(mesh)!.edges[slot] ?? NO_EDGES) edge = Math.min(edge, away(x, z, e));
      const reach = Math.max(LEAST_END_M, Math.min(this.ringM === null ? Infinity : this.ringM * RING_SHARE, edge - EDGE_MARGIN_M));
      const was = this.endIn(slot);
      const grown = was === null ? reach : was + GROW_M_S * seconds;
      changed = this.put(slot, Number.isFinite(reach) ? Math.min(reach, grown) : null) || changed;
    }
    for (const mesh of near.drawn) {
      const w = this.known.get(mesh)!;
      let resting = 0;
      if (w.held) for (const { slot, x, z } of places) if (away(x, z, w.ground) >= (this.endIn(slot) ?? Infinity)) resting |= 1 << slot;
      near.rest(mesh, resting);
    }
    return changed;
  }

  private put(slot: number, end: number | null): boolean {
    if (end === this.ends[slot]) return false;
    this.ends[slot] = end;
    this.o.near.band.endM[slot] = this.o.far.ends.endM[slot] = end ?? NO_FLUID_BAND_M;
    return true;
  }

  private waterOf(mesh: THREE.Mesh): NearWater {
    let w = this.known.get(mesh);
    if (w !== undefined) return w;
    const tops = mesh.userData[LIQUID_TOPS_KEY] as LiquidTops;
    const o = this.o.origin.origin;
    const p = mesh.parent!.position;
    const at = [p.x + o.x * VOXEL_SIZE_M, p.y + o.y * VOXEL_SIZE_M, p.z + o.z * VOXEL_SIZE_M] as const;
    const g: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const t of tops.tops) {
      g[0] = Math.min(g[0], at[0] + t.x0 * VOXEL_SIZE_M);
      g[1] = Math.min(g[1], at[2] + t.z0 * VOXEL_SIZE_M);
      g[2] = Math.max(g[2], at[0] + t.x1 * VOXEL_SIZE_M);
      g[3] = Math.max(g[3], at[2] + t.z1 * VOXEL_SIZE_M);
    }
    w = { tops, at, ground: g, farVersion: -1, coverVersion: -1, held: false, edges: [] };
    this.known.set(mesh, w);
    return w;
  }

  /** The sides of its chunk a mesh's water reaches, past which picture `slot` shows no level-0 chunk. */
  private edgesOf(w: NearWater, slot: number): NearWater['edges'][number] {
    if (w.tops.tops.length === 0) return NO_EDGES;
    const side = this.o.grid.edge * VOXEL_SIZE_M;
    const [x0, z0, x1, z1] = w.ground;
    const [ax, , az] = w.at;
    const mx = (x0 + x1) / 2;
    const mz = (z0 + z1) / 2;
    const near = 1e-3;
    const out: Array<readonly [number, number, number, number]> = [];
    if (x0 <= ax + near && !this.whole(ax - side / 2, w, mz, slot)) out.push([ax, z0, ax, z1]);
    if (x1 >= ax + side - near && !this.whole(ax + side * 1.5, w, mz, slot)) out.push([ax + side, z0, ax + side, z1]);
    if (z0 <= az + near && !this.whole(mx, w, az - side / 2, slot)) out.push([x0, az, x1, az]);
    if (z1 >= az + side - near && !this.whole(mx, w, az + side * 1.5, slot)) out.push([x0, az + side, x1, az + side]);
    return out;
  }

  /** Whether picture `slot` shows the chunk at a ground point (metres from the world's cell 0) at level 0, in a mesh's own row of chunks. */
  private whole(x: number, w: NearWater, z: number, slot: number): boolean {
    const o = this.o.origin.origin;
    const y = w.at[1] + (this.o.grid.edge * VOXEL_SIZE_M) / 2;
    return this.o.cover.levelIn(slot, x - o.x * VOXEL_SIZE_M, y - o.y * VOXEL_SIZE_M, z - o.z * VOXEL_SIZE_M) === 0;
  }

  /** Looks a mesh's tops up in the far water: its vertices the far field holds the water of, and the level it lies at. True: its vertices changed. */
  private look(mesh: THREE.Mesh, w: NearWater): boolean {
    const { far } = this.o;
    w.farVersion = far.version;
    this.teach(w);
    const [x0, z0, x1, z1] = w.ground;
    const over: Array<readonly [number, number, number, number, number, number, number]> = [];
    if (w.tops.tops.length > 0) far.over(x0, z0, x1, z1, (...r) => void over.push(r));
    const attribute = mesh.geometry.getAttribute(FLUID_HELD_ATTRIBUTE) as THREE.BufferAttribute;
    const out = attribute.array as Float32Array;
    let changed = false;
    let all = !w.tops.sides;
    for (const t of w.tops.tops) {
      const nx = t.x1 - t.x0;
      const nz = t.z1 - t.z0;
      const cells = new Uint8Array(nx * nz);
      const ax = w.at[0] + t.x0 * VOXEL_SIZE_M;
      const az = w.at[2] + t.z0 * VOXEL_SIZE_M;
      for (const [id, rx0, rz0, rx1, rz1, y, off] of over) {
        if (id !== t.id || Math.abs(y - (w.at[1] + t.y)) > HELD_WITHIN_M + off * 2) continue;
        // The cells whose middles it covers.
        const i0 = Math.max(0, Math.ceil((rx0 - ax) / VOXEL_SIZE_M - 0.5));
        const i1 = Math.min(nx, Math.ceil((rx1 - ax) / VOXEL_SIZE_M - 0.5));
        const j0 = Math.max(0, Math.ceil((rz0 - az) / VOXEL_SIZE_M - 0.5));
        const j1 = Math.min(nz, Math.ceil((rz1 - az) / VOXEL_SIZE_M - 0.5));
        for (let j = j0; j < j1; j++) cells.fill(1, j * nx + i0, j * nx + Math.max(i0, i1));
      }
      let v = t.first;
      for (let j = 0; j <= nz; j++) {
        for (let i = 0; i <= nx; i++, v++) {
          let held = 1;
          for (let q = Math.max(0, j - 1); q < Math.min(nz, j + 1); q++) for (let p = Math.max(0, i - 1); p < Math.min(nx, i + 1); p++) held &= cells[q * nx + p]!;
          if (held === 0) all = false;
          if (out[v] === held) continue;
          out[v] = held;
          changed = true;
        }
      }
    }
    if (changed) attribute.needsUpdate = true;
    w.held = all;
    return changed;
  }

  /** The level most of a mesh's water lies at, told to the far water. */
  private teach(w: NearWater): void {
    const area = new Map<string, { readonly id: number; readonly y: number; m2: number }>();
    for (const t of w.tops.tops) {
      const key = `${t.id}:${Math.round(t.y * 1000)}`;
      const m2 = (t.x1 - t.x0) * (t.z1 - t.z0) * VOXEL_SIZE_M * VOXEL_SIZE_M;
      const a = area.get(key);
      if (a === undefined) area.set(key, { id: t.id, y: t.y, m2 });
      else a.m2 += m2;
    }
    for (const a of area.values()) if (a.m2 >= LEVEL_LEAST_M2) this.o.far.know(a.id, w.at[1] + a.y);
  }
}
