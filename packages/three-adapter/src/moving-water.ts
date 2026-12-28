/**
 * The surface of water that moves, for the fluid shader to raise the near
 * water to: what the simulation holds of it (`FluidSettle.takeSurfaces`), in
 * place of the cells it writes a few times a second in whole fill steps.
 *
 * - **A table of heights**, a texel a voxel column, {@link MOVING_WATER_TEXELS}
 *   a side (128 m: past the 48 m the water moves in at its full rate, on
 *   every side of an eye), that repeats over the ground: a column's place is its cell modulo
 *   the table's side, and beside its height a texel holds which repeat it is
 *   of ({@link repeatOf}), so nothing moves as the eye does and a column never
 *   reads another's. Where two tiles want one place, the one nearer an eye has
 *   it.
 * - **Between ticks** each height glides to the one told last
 *   ({@link MOVING_WATER_GLIDE_S}), on the page: the tiles that move, no more.
 *   The table goes to the GPU in the frames something glides. No pass runs.
 * - **The vertex stage** ({@link MovingWater.riseNode}) takes a top's vertex to
 *   the mean of the four columns round it, as far as {@link MOVING_WATER_FROM_M}
 *   from where its cells have it (farther is another storey's water), and its
 *   slope there. A column no water is held of leaves it as it is.
 * - A page with no moving water makes no texture's bytes and changes none: the
 *   programs skip the read by one uniform.
 */
import { MOVING_WATER_TEXELS } from '@thirdlight/project-model';
import { SETTLE_SURFACE_FLOATS, SETTLE_TILE_CELLS, VOXEL_SIZE_M } from '@thirdlight/voxel';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { untransformedTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

/** Seconds a height takes to go most of the way to what was told last: about a tick of the settle. */
export const MOVING_WATER_GLIDE_S = 0.05;
/** Metres a vertex may lie from the held surface and still be it: over two rows of cells it is other water. */
export const MOVING_WATER_FROM_M = 1.25;
/** Metres under which a glide has arrived. */
const ARRIVED_M = 0.0005;
const TILES = MOVING_WATER_TEXELS / SETTLE_TILE_CELLS;
const COLUMNS = SETTLE_TILE_CELLS * SETTLE_TILE_CELLS;
/** The repeat no column is of: a texel that holds nothing. */
const NOWHERE = -1e6;

/** Which repeat of the table a column (cells) lies in, as one number a 32-bit float holds exactly. */
export const repeatOf = (x: number, z: number): number => Math.floor(x / MOVING_WATER_TEXELS) + 1024 * Math.floor(z / MOVING_WATER_TEXELS);

const mod = (a: number, n: number): number => ((a % n) + n) % n;

/** A tile in the table: its corner's cell, and the heights its columns glide to (metres; NaN: none held). */
interface Shown {
  readonly x: number;
  readonly z: number;
  readonly to: Float32Array;
}

/** What the shader reads of moving water at a still top's vertex. */
export interface MovingWaterRead {
  /** Metres the vertex rises by, and the surface's slope there along x and z (vec3; 0 where none is held). */
  riseNode(still: N): N;
}

export class MovingWater implements MovingWaterRead {
  /** Height (metres) and repeat, a texel a column. */
  private readonly texels = new Float32Array(MOVING_WATER_TEXELS * MOVING_WATER_TEXELS * 2).fill(NOWHERE);
  private readonly table: THREE.DataTexture;
  /** 1 while any column is held. */
  private readonly live: N = TSL.uniform(0).setGroup(TSL.renderGroup);
  /** The tiles shown, by their place in the table, and those of them that glide. */
  private readonly shown = new Map<number, Shown>();
  private readonly gliding = new Set<number>();
  private last: number | null = null;
  /** Times the table went to the GPU (tests, diagnostics). */
  uploads = 0;

  constructor() {
    this.table = new THREE.DataTexture(this.texels, MOVING_WATER_TEXELS, MOVING_WATER_TEXELS, THREE.RGFormat, THREE.FloatType);
    this.table.name = 'moving water';
    this.table.minFilter = this.table.magFilter = THREE.NearestFilter;
    this.table.generateMipmaps = false;
    this.table.needsUpdate = true;
  }

  /** Whether any water is held: the programs read the table. */
  get holds(): boolean {
    return this.shown.size > 0;
  }

  /** The height shown of a column now (cells; metres; null: none held). */
  heightAt(x: number, z: number): number | null {
    const at = this.texelOf(x, z);
    return this.texels[at + 1] === repeatOf(x, z) ? this.texels[at]! : null;
  }

  /** What the simulation told since the last frame ({@link SETTLE_SURFACE_FLOATS} numbers a tile), for pictures seen from `eyes` (world x, z). */
  take(told: readonly Float32Array[], eyes: readonly (readonly [number, number])[]): void {
    for (const tiles of told) for (let at = 0; at + SETTLE_SURFACE_FLOATS <= tiles.length; at += SETTLE_SURFACE_FLOATS) this.tile(tiles.subarray(at, at + SETTLE_SURFACE_FLOATS), eyes);
  }

  private tile(t: Float32Array, eyes: readonly (readonly [number, number])[]): void {
    const x = t[0]!;
    const z = t[1]!;
    const place = mod(z / SETTLE_TILE_CELLS, TILES) * TILES + mod(x / SETTLE_TILE_CELLS, TILES);
    const had = this.shown.get(place);
    const same = had !== undefined && had.x === x && had.z === z;
    if (had !== undefined && !same) {
      if (off(had.x, had.z, eyes) <= off(x, z, eyes)) return;
      this.clear(had);
    }
    const to = same ? had.to : new Float32Array(COLUMNS);
    let any = false;
    for (let k = 0; k < COLUMNS; k++) {
      const h = t[2 + k]! * VOXEL_SIZE_M;
      to[k] = h;
      any ||= !Number.isNaN(h);
    }
    if (!any) {
      if (same) {
        this.clear(had);
        this.shown.delete(place);
        this.gliding.delete(place);
        this.changed();
      } else if (had !== undefined) {
        this.shown.delete(place);
        this.gliding.delete(place);
        this.changed();
      }
      return;
    }
    this.shown.set(place, same ? had : { x, z, to });
    this.gliding.add(place);
  }

  /** A frame at `now` (seconds): the heights glide on. Returns whether they still do. */
  frame(now: number): boolean {
    const dt = this.last === null ? 0 : Math.max(0, now - this.last);
    this.last = now;
    if (this.gliding.size === 0) return false;
    const share = 1 - Math.exp(-dt / MOVING_WATER_GLIDE_S);
    for (const place of this.gliding) if (!this.glide(this.shown.get(place)!, share)) this.gliding.delete(place);
    this.changed();
    return this.gliding.size > 0;
  }

  private glide(t: Shown, share: number): boolean {
    const repeat = repeatOf(t.x, t.z);
    let moves = false;
    for (let j = 0, k = 0; j < SETTLE_TILE_CELLS; j++) {
      let at = this.texelOf(t.x, t.z + j);
      for (let i = 0; i < SETTLE_TILE_CELLS; i++, k++, at += 2) {
        const to = t.to[k]!;
        if (Number.isNaN(to)) {
          this.texels[at + 1] = NOWHERE;
          continue;
        }
        // A column new to the table starts where it is.
        const from = this.texels[at + 1] === repeat ? this.texels[at]! : to;
        const left = to - from;
        if (Math.abs(left) > ARRIVED_M) {
          this.texels[at] = from + left * share;
          moves = true;
        } else this.texels[at] = to;
        this.texels[at + 1] = repeat;
      }
    }
    return moves;
  }

  /** Metres up and the slope (vec3: rise, d/dx, d/dz) at a still surface's point (world), in a vertex stage. */
  riseNode(still: N): N {
    const n = MOVING_WATER_TEXELS;
    const table = untransformedTexture(this.table);
    return TSL.Fn(() => {
      const out = TSL.vec3(0, 0, 0).toVar();
      TSL.If(this.live.greaterThan(0), () => {
        // The four columns round the grid point the vertex stands on.
        const corner = TSL.floor(still.xz.div(VOXEL_SIZE_M).add(0.5));
        const column = (dx: number, dz: number): N => {
          const c = corner.add(TSL.vec2(dx, dz));
          const over = TSL.floor(c.div(n));
          const texel = TSL.ivec2(c.sub(over.mul(n)));
          const t = table.load(texel).xy;
          const held = t.y.equal(over.x.add(over.y.mul(1024))).and(TSL.abs(t.x.sub(still.y)).lessThan(MOVING_WATER_FROM_M));
          return TSL.select(held, TSL.vec2(t.x.sub(still.y), 1), TSL.vec2(0, 0)).toVar();
        };
        const a = column(-1, -1);
        const b = column(0, -1);
        const c = column(-1, 0);
        const d = column(0, 0);
        const count = a.y.add(b.y).add(c.y).add(d.y);
        TSL.If(count.greaterThan(0), () => {
          const mean = a.x.add(b.x).add(c.x).add(d.x).div(count).toVar();
          // A column that holds none stands at the mean: it makes no slope of its own.
          const at = (v: N): N => TSL.select(v.y.greaterThan(0), v.x, mean);
          const across = 2 * VOXEL_SIZE_M;
          out.assign(TSL.vec3(mean, at(b).add(at(d)).sub(at(a)).sub(at(c)).div(across), at(c).add(at(d)).sub(at(a)).sub(at(b)).div(across)));
        });
      });
      return out;
    })();
  }

  /** GPU bytes of the table (0 until water moved). */
  bytes(): number {
    return this.uploads === 0 ? 0 : this.texels.byteLength;
  }

  dispose(): void {
    this.table.dispose();
  }

  private texelOf(x: number, z: number): number {
    return (mod(z, MOVING_WATER_TEXELS) * MOVING_WATER_TEXELS + mod(x, MOVING_WATER_TEXELS)) * 2;
  }

  private clear(t: Shown): void {
    for (let j = 0; j < SETTLE_TILE_CELLS; j++) {
      const at = this.texelOf(t.x, t.z + j);
      for (let i = 0; i < SETTLE_TILE_CELLS; i++) this.texels[at + 2 * i + 1] = NOWHERE;
    }
  }

  private changed(): void {
    this.live.value = this.shown.size > 0 ? 1 : 0;
    this.table.needsUpdate = true;
    this.uploads++;
  }
}

/** How far a tile lies from the nearest eye (its square; none: everything alike). */
function off(x: number, z: number, eyes: readonly (readonly [number, number])[]): number {
  let least = Infinity;
  for (const [ex, ez] of eyes) least = Math.min(least, (x * VOXEL_SIZE_M - ex) ** 2 + (z * VOXEL_SIZE_M - ez) ** 2);
  return least;
}
