/**
 * The light of the far field's samples traced over the world's own cells (far-light.ts says what it is kept as): from
 * the real surface under each sample, rays over its hemisphere through the 0.5 m cells, each hit lit by the sun, the
 * lamps and its own glow and bounced on, a ray that leaves taking the sky; and the share of the sun the sample's cell
 * of surface sees.
 *
 * - **Cells** ({@link LightCells}): a box of the world, a byte a cell (0 open, else a colour of the bake's table), its
 *   chunks kept only where they are mixed, with a coarse occupancy of 4³ blocks to step over.
 * - **Past the box** ({@link LightHeights}): the world's tops over 4 m columns, so a tower or a hill far off still
 *   shades; what is hit there is lit as open ground of a plain colour is, a guess for the few rays that go so far.
 * - **Where a sample stands.** A coarse node's surface lies up to a cell off the real one: each ray starts from a point
 *   spread over the sample's cell of surface, dropped onto the real cells along the normal. A sample none of whose
 *   points finds a surface has no light of its own (its neighbours' is spread to it).
 *
 * Pure and deterministic: the same cells and lights give the same bytes.
 */
import { DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SAMPLES, DISTANCE_BRICK_SIDE, distanceOfSample, DISTANCE_BRICK_BAND_VOXELS } from './distance-brick-format';
import type { FarBricks } from './far-bricks';
import type { MipNode } from './voxel-mips';
import { VOXEL_SIZE_M } from './coords';

/** Words a lamp takes: the light volume's lamp record (place, reach; colour × intensity, decay; axis, kind; first half side, cos outer; second half side, cos inner). */
export const LIGHT_LAMP_WORDS = 20;

/** A look's light, as a page gathers it. */
export interface FarLightLook {
  /** The unit direction to the sun and its irradiance (null: none). */
  readonly sun: { readonly dir: readonly number[]; readonly colour: readonly number[] } | null;
  /** The sky's radiance: twelve numbers, first-order SH, RGB of band 0 and of the y, z and x terms. */
  readonly sky: readonly number[];
  /** The lamps whose bounce is kept, {@link LIGHT_LAMP_WORDS} numbers each (their direct light is drawn live). */
  readonly lamps: readonly number[];
  /** By material id: its colour (share of light sent back) and its glow (radiance), six numbers. */
  readonly materials: Readonly<Record<string, readonly number[]>>;
}

/** Rays a sample, and bounces a ray. */
export interface FarLightQuality {
  readonly rays: number;
  readonly bounces: number;
}

/** What a bake traces: 64 rays leave a filtered far view free of visible noise; past three bounces little light is left. */
export const FAR_LIGHT_QUALITY: FarLightQuality = Object.freeze({ rays: 64, bounces: 3 });
/** What a value of the near light is traced with (its neighbours on the same surface smooth it: near-light-bake.ts). */
export const NEAR_LIGHT_QUALITY: FarLightQuality = Object.freeze({ rays: 32, bounces: 3 });

/** Cells a side a height column spans (4 m). */
export const LIGHT_HEIGHT_CELLS = 8;

/** The colour far tops outside a box send light back with. */
const PLAIN_COLOUR = 0.3;

/** The world's tops: a column every {@link LIGHT_HEIGHT_CELLS} cells, the cell row over its highest solid cell ({@link NO_TOP}: none). */
export interface LightHeights {
  /** The first column's x and z (in columns), and the columns along each. */
  readonly x0: number;
  readonly z0: number;
  readonly nx: number;
  readonly nz: number;
  readonly tops: Int16Array;
  /** The highest of them. */
  readonly max: number;
}

/** A column with nothing solid. */
export const NO_TOP = -32768;

const BLOCK = 4;

/** A box of the world's cells for tracing. */
export class LightCells {
  /** Per chunk of the box: −1 open, −2 − c wholly colour c, else its place in {@link cells}. */
  readonly chunks: Int32Array;
  private cells: Uint8Array;
  private blocks: Uint8Array;
  private held = 0;
  /** Cells along each axis. */
  readonly size: readonly [number, number, number];
  /** The box's first cell. */
  readonly lo: readonly [number, number, number];
  private readonly shift: number;
  private readonly blockSide: number;

  /** `chunk0`: the box's first chunk, `n`: its chunks along each axis; `edge`: cells a chunk side. */
  constructor(readonly chunk0: readonly [number, number, number], readonly n: readonly [number, number, number], readonly edge: number) {
    this.shift = Math.log2(edge);
    this.blockSide = edge / BLOCK;
    this.chunks = new Int32Array(n[0] * n[1] * n[2]).fill(-1);
    this.cells = new Uint8Array(0);
    this.blocks = new Uint8Array(0);
    this.size = [n[0] * edge, n[1] * edge, n[2] * edge];
    this.lo = [chunk0[0] * edge, chunk0[1] * edge, chunk0[2] * edge];
  }

  private at(cx: number, cy: number, cz: number): number {
    return ((cz - this.chunk0[2]) * this.n[1] + (cy - this.chunk0[1])) * this.n[0] + (cx - this.chunk0[0]);
  }

  /** A chunk wholly of one colour (0: open). */
  setUniform(cx: number, cy: number, cz: number, colour: number): void {
    this.chunks[this.at(cx, cy, cz)] = colour === 0 ? -1 : -2 - colour;
  }

  /** A chunk's cells: a colour a cell in the grid's own order (x, then z, then y fastest; 0: open). */
  set(cx: number, cy: number, cz: number, colours: Uint8Array): void {
    const per = this.edge ** 3;
    const blocksPer = this.blockSide ** 3;
    if ((this.held + 1) * per > this.cells.length) {
      const room = Math.max(64, Math.ceil(this.held * 1.5));
      const c = new Uint8Array(room * per);
      c.set(this.cells.subarray(0, this.held * per));
      this.cells = c;
      const b = new Uint8Array(room * blocksPer);
      b.set(this.blocks.subarray(0, this.held * blocksPer));
      this.blocks = b;
    }
    const slot = this.held++;
    this.cells.set(colours, slot * per);
    const s = this.shift;
    const e = this.edge;
    const B = this.blockSide;
    let any = false;
    for (let x = 0; x < e; x++) for (let z = 0; z < e; z++) for (let y = 0; y < e; y++) {
      if (colours[(((x << s) | z) << s) | y] === 0) continue;
      any = true;
      this.blocks[slot * blocksPer + ((x >> 2) * B + (z >> 2)) * B + (y >> 2)] = 1;
    }
    if (!any) {
      this.held--;
      this.blocks.fill(0, slot * blocksPer, (slot + 1) * blocksPer);
    }
    this.chunks[this.at(cx, cy, cz)] = any ? slot : -1;
  }

  /** The colour at a cell of the box (its own cells, from {@link lo}); 0 open. */
  colour(x: number, y: number, z: number): number {
    const s = this.shift;
    const k = this.chunks[((z >> s) * this.n[1] + (y >> s)) * this.n[0] + (x >> s)]!;
    if (k < 0) return k === -1 ? 0 : -2 - k;
    const m = this.edge - 1;
    return this.cells[((((k << s) | (x & m)) << s | (z & m)) << s) | (y & m)]!;
  }

  /** The side (cells) of the open block round a cell, 0 when the cell is solid. */
  open(x: number, y: number, z: number): number {
    const s = this.shift;
    const k = this.chunks[((z >> s) * this.n[1] + (y >> s)) * this.n[0] + (x >> s)]!;
    if (k < 0) return k === -1 ? this.edge : 0;
    const m = this.edge - 1;
    const B = this.blockSide;
    if (this.blocks[((k * B + ((x & m) >> 2)) * B + ((z & m) >> 2)) * B + ((y & m) >> 2)] === 0) return BLOCK;
    return this.cells[((((k << s) | (x & m)) << s | (z & m)) << s) | (y & m)] === 0 ? 1 : 0;
  }

  /** Bytes it holds. */
  get bytes(): number {
    return this.cells.byteLength + this.blocks.byteLength + this.chunks.byteLength;
  }
}

/** A ray left the world, met a cell, met a far top, or was lost (under the world, or begun in a cell). */
const SKY = 0;
const HIT = 1;
const TOP = 2;
const LOST = 3;

/** Traces samples over one box of cells, for one look. */
export class FarLightTracer {
  /** The last walk's end: its distance (cells), the cell and the axis it entered by. */
  private t = 0;
  private cx = 0;
  private cy = 0;
  private cz = 0;
  private axis = 0;
  private seed = 1;
  private readonly sun: Float64Array | null;
  private readonly sunColour: Float64Array;
  private readonly lamps: Float64Array;
  private readonly plain: Float64Array;
  private readonly e = new Float64Array(3);
  private readonly d = new Float64Array(3);
  private readonly basis = new Float64Array(6);
  private readonly sum = new Float64Array(3);

  /** `colours`: six numbers a colour of the cells' bytes (its colour, its glow). Places are in cells of the world. */
  constructor(
    private readonly cells: LightCells,
    private readonly heights: LightHeights,
    look: Pick<FarLightLook, 'sun' | 'sky' | 'lamps'>,
    private readonly colours: Float32Array,
  ) {
    this.sun = look.sun === null ? null : Float64Array.from(look.sun.dir);
    this.sunColour = look.sun === null ? new Float64Array(3) : Float64Array.from(look.sun.colour);
    this.sky = Float64Array.from(look.sky);
    // Only the lamps that reach the box (its samples and most of their rays' hits).
    const kept: number[] = [];
    for (let i = 0; i + LIGHT_LAMP_WORDS <= look.lamps.length; i += LIGHT_LAMP_WORDS) {
      const r = look.lamps[i + 3]!;
      const meets = [0, 1, 2].every((a) => look.lamps[i + a]! + r > cells.lo[a]! * VOXEL_SIZE_M && look.lamps[i + a]! - r < (cells.lo[a]! + cells.size[a]!) * VOXEL_SIZE_M);
      if (meets) kept.push(...look.lamps.slice(i, i + LIGHT_LAMP_WORDS));
    }
    this.lamps = Float64Array.from(kept);
    // Open ground far off: the sky from above and a share of the sun, sent back.
    this.plain = new Float64Array(3);
    for (let k = 0; k < 3; k++) {
      const up = (this.sky[k]! * 0.282095 * Math.PI + this.sky[3 + k]! * 0.488603 * ((2 * Math.PI) / 3)) * 0.5;
      const sun = this.sun === null ? 0 : this.sunColour[k]! * Math.max(0, this.sun[1]!) * 0.5;
      this.plain[k] = (Math.max(0, up) + sun) * (PLAIN_COLOUR / Math.PI);
    }
  }

  private readonly sky: Float64Array;

  private random(): number {
    let s = this.seed;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.seed = s;
    return (s >>> 8) / 16777216;
  }

  /** Walks from a point (cells of the box) along a unit direction, at most `max` cells. */
  private walk(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, max: number): number {
    const [sx, sy, sz] = this.cells.size;
    let x = Math.floor(ox);
    let y = Math.floor(oy);
    let z = Math.floor(oz);
    const px = dx >= 0;
    const py = dy >= 0;
    const pz = dz >= 0;
    const ix = 1 / Math.max(1e-9, Math.abs(dx));
    const iy = 1 / Math.max(1e-9, Math.abs(dy));
    const iz = 1 / Math.max(1e-9, Math.abs(dz));
    let t = 0;
    let axis = -1;
    for (;;) {
      if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) {
        if (y < 0) return LOST;
        return this.past(ox, oy, oz, dx, dy, dz, t, max);
      }
      const s = this.cells.open(x, y, z);
      if (s === 0) {
        this.t = t;
        this.cx = x;
        this.cy = y;
        this.cz = z;
        this.axis = axis;
        return axis < 0 ? LOST : HIT;
      }
      const m = ~(s - 1);
      const tx = (px ? (x & m) + s - ox : ox - (x & m)) * ix;
      const ty = (py ? (y & m) + s - oy : oy - (y & m)) * iy;
      const tz = (pz ? (z & m) + s - oz : oz - (z & m)) * iz;
      if (tx <= ty && tx <= tz) {
        t = tx;
        axis = 0;
        const yy = y & m;
        const zz = z & m;
        x = px ? (x & m) + s : (x & m) - 1;
        y = Math.min(yy + s - 1, Math.max(yy, Math.floor(oy + dy * t)));
        z = Math.min(zz + s - 1, Math.max(zz, Math.floor(oz + dz * t)));
      } else if (ty <= tz) {
        t = ty;
        axis = 1;
        const xx = x & m;
        const zz = z & m;
        y = py ? (y & m) + s : (y & m) - 1;
        x = Math.min(xx + s - 1, Math.max(xx, Math.floor(ox + dx * t)));
        z = Math.min(zz + s - 1, Math.max(zz, Math.floor(oz + dz * t)));
      } else {
        t = tz;
        axis = 2;
        const xx = x & m;
        const yy = y & m;
        z = pz ? (z & m) + s : (z & m) - 1;
        x = Math.min(xx + s - 1, Math.max(xx, Math.floor(ox + dx * t)));
        y = Math.min(yy + s - 1, Math.max(yy, Math.floor(oy + dy * t)));
      }
      if (t > max) return SKY;
    }
  }

  /** The walk past the box, over the world's tops. */
  private past(ox: number, oy: number, oz: number, dx: number, dy: number, dz: number, from: number, max: number): number {
    const h = this.heights;
    const H = LIGHT_HEIGHT_CELLS;
    const lo = this.cells.lo;
    // In columns, from the first.
    const ax = (ox + lo[0]) / H - h.x0;
    const az = (oz + lo[2]) / H - h.z0;
    const ay = oy + lo[1];
    const ux = dx / H;
    const uz = dz / H;
    const ix = 1 / Math.max(1e-9, Math.abs(ux));
    const iz = 1 / Math.max(1e-9, Math.abs(uz));
    let t = from + 1e-4;
    let x = Math.floor(ax + ux * t);
    let z = Math.floor(az + uz * t);
    for (;;) {
      if ((x < 0 && ux <= 0) || (z < 0 && uz <= 0) || (x >= h.nx && ux >= 0) || (z >= h.nz && uz >= 0)) return SKY;
      const y0 = ay + dy * t;
      if (dy >= 0 && y0 > h.max) return SKY;
      const tx = (ux >= 0 ? x + 1 - ax : ax - x) * ix;
      const tz = (uz >= 0 ? z + 1 - az : az - z) * iz;
      const to = Math.min(tx, tz);
      if (x >= 0 && z >= 0 && x < h.nx && z < h.nz) {
        const top = h.tops[z * h.nx + x]!;
        if (top !== NO_TOP && Math.min(y0, ay + dy * to) < top) return TOP;
      }
      if (to > max) return SKY;
      t = Math.max(t, to);
      if (tx <= tz) x += ux >= 0 ? 1 : -1;
      else z += uz >= 0 ? 1 : -1;
    }
  }

  private sunSeen(x: number, y: number, z: number): boolean {
    const s = this.sun!;
    return this.walk(x, y, z, s[0]!, s[1]!, s[2]!, Infinity) === SKY;
  }

  /** Adds the lamps' irradiance at a point (cells of the box) facing n to `e`. */
  private lampLight(x: number, y: number, z: number, nx: number, ny: number, nz: number): void {
    const L = this.lamps;
    const lo = this.cells.lo;
    for (let i = 0; i < L.length; i += LIGHT_LAMP_WORDS) {
      let dx = L[i]! - (x + lo[0]) * VOXEL_SIZE_M;
      let dy = L[i + 1]! - (y + lo[1]) * VOXEL_SIZE_M;
      let dz = L[i + 2]! - (z + lo[2]) * VOXEL_SIZE_M;
      const d2 = dx * dx + dy * dy + dz * dz;
      const reach = L[i + 3]!;
      if (d2 >= reach * reach || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      dx /= d;
      dy /= d;
      dz /= d;
      const facing = nx * dx + ny * dy + nz * dz;
      if (facing <= 0) continue;
      const kind = L[i + 11]!;
      const shape = kind & 3;
      const window = 1 - (d / reach) ** 4;
      let f = window * window * facing;
      const along = -(dx * L[i + 8]! + dy * L[i + 9]! + dz * L[i + 10]!);
      if (shape < 2) {
        f /= Math.max(Math.pow(d, L[i + 7]!), 0.01);
        if (shape === 1) {
          const outer = L[i + 15]!;
          const s = Math.min(1, Math.max(0, (along - outer) / Math.max(1e-5, L[i + 19]! - outer)));
          f *= s * s * (3 - 2 * s);
        }
      } else {
        // An area light as a point at its middle: its radiance over its area seen from here.
        const area = 4 * Math.hypot(L[i + 12]!, L[i + 13]!, L[i + 14]!) * Math.hypot(L[i + 16]!, L[i + 17]!, L[i + 18]!);
        const seen = (kind & 4) !== 0 ? Math.abs(along) : along;
        f *= (area * Math.max(0, seen)) / Math.max(d2, area, 0.01);
      }
      if (f <= 0) continue;
      // Up to a cell short of the lamp: it hangs in or against what holds it.
      const w = this.walk(x, y, z, dx, dy, dz, Math.max(0, d / VOXEL_SIZE_M - 1.2));
      if (w !== SKY) continue;
      this.e[0]! += L[i + 4]! * f;
      this.e[1]! += L[i + 5]! * f;
      this.e[2]! += L[i + 6]! * f;
    }
  }

  private setBasis(nx: number, ny: number, nz: number): void {
    const b = this.basis;
    const useY = Math.abs(ny) < 0.9;
    // n × (y or x axis)
    let ux = useY ? -nz : 0;
    let uy = useY ? 0 : nz;
    let uz = useY ? nx : -ny;
    const l = 1 / Math.hypot(ux, uy, uz);
    ux *= l;
    uy *= l;
    uz *= l;
    b[0] = ux;
    b[1] = uy;
    b[2] = uz;
    b[3] = ny * uz - nz * uy;
    b[4] = nz * ux - nx * uz;
    b[5] = nx * uy - ny * ux;
  }

  /** A cosine-weighted direction about n (its basis set) from two numbers in 0–1. */
  private aim(nx: number, ny: number, nz: number, a: number, b: number): void {
    const q = Math.sqrt(a);
    const w = Math.sqrt(Math.max(0, 1 - a));
    const c = q * Math.cos(2 * Math.PI * b);
    const s = q * Math.sin(2 * Math.PI * b);
    const k = this.basis;
    this.d[0] = k[0]! * c + k[3]! * s + nx * w;
    this.d[1] = k[1]! * c + k[4]! * s + ny * w;
    this.d[2] = k[2]! * c + k[5]! * s + nz * w;
  }

  /** The radiance that comes back along `d` from a point, added to `out` (three numbers). */
  private radiance(x: number, y: number, z: number, bounces: number, out: Float64Array): void {
    let r = 1;
    let g = 1;
    let b = 1;
    for (let k = 0; ; k++) {
      const dx = this.d[0]!;
      const dy = this.d[1]!;
      const dz = this.d[2]!;
      const end = this.walk(x, y, z, dx, dy, dz, Infinity);
      if (end === LOST) return;
      if (end === SKY) {
        const s = this.sky;
        const c = 0.488603;
        out[0]! += r * Math.max(0, s[0]! * 0.282095 + (s[3]! * dy + s[6]! * dz + s[9]! * dx) * c);
        out[1]! += g * Math.max(0, s[1]! * 0.282095 + (s[4]! * dy + s[7]! * dz + s[10]! * dx) * c);
        out[2]! += b * Math.max(0, s[2]! * 0.282095 + (s[5]! * dy + s[8]! * dz + s[11]! * dx) * c);
        return;
      }
      if (end === TOP) {
        out[0]! += r * this.plain[0]!;
        out[1]! += g * this.plain[1]!;
        out[2]! += b * this.plain[2]!;
        return;
      }
      const t = this.t;
      const axis = this.axis;
      const nx = axis === 0 ? (dx > 0 ? -1 : 1) : 0;
      const ny = axis === 1 ? (dy > 0 ? -1 : 1) : 0;
      const nz = axis === 2 ? (dz > 0 ? -1 : 1) : 0;
      const colour = this.cells.colour(this.cx, this.cy, this.cz) * 6;
      // On the face that was met, a hair in front of it.
      const gap = 0.01;
      const hx = axis === 0 ? (dx > 0 ? this.cx - gap : this.cx + 1 + gap) : x + dx * t;
      const hy = axis === 1 ? (dy > 0 ? this.cy - gap : this.cy + 1 + gap) : y + dy * t;
      const hz = axis === 2 ? (dz > 0 ? this.cz - gap : this.cz + 1 + gap) : z + dz * t;
      x = hx;
      y = hy;
      z = hz;
      const e = this.e;
      e[0] = e[1] = e[2] = 0;
      if (this.sun !== null) {
        const c = nx * this.sun[0]! + ny * this.sun[1]! + nz * this.sun[2]!;
        if (c > 0 && this.sunSeen(x, y, z)) {
          e[0] = this.sunColour[0]! * c;
          e[1] = this.sunColour[1]! * c;
          e[2] = this.sunColour[2]! * c;
        }
      }
      if (this.lamps.length > 0) this.lampLight(x, y, z, nx, ny, nz);
      const C = this.colours;
      out[0]! += r * C[colour + 3]!;
      out[1]! += g * C[colour + 4]!;
      out[2]! += b * C[colour + 5]!;
      r *= C[colour]!;
      g *= C[colour + 1]!;
      b *= C[colour + 2]!;
      out[0]! += (r * e[0]!) / Math.PI;
      out[1]! += (g * e[1]!) / Math.PI;
      out[2]! += (b * e[2]!) / Math.PI;
      if (k >= bounces) return;
      this.setBasis(nx, ny, nz);
      this.aim(nx, ny, nz, this.random(), this.random());
    }
  }

  /**
   * The light at a sample: its irradiance but for the sun's own, and the share of the sun seen, into `out` (four
   * numbers); false when no point of its cell of surface stands in the open. `p` in cells of the world, `n` unit,
   * `cell` the side of its cell of surface (cells), `seed` any number that is its own.
   */
  sample(p: ArrayLike<number>, n: ArrayLike<number>, cell: number, seed: number, quality: FarLightQuality, out: Float64Array): boolean {
    const nx = n[0]!;
    const ny = n[1]!;
    const nz = n[2]!;
    const lo = this.cells.lo;
    const size = this.cells.size;
    this.seed = (Math.imul(seed + 1, 0x9e3779b1) ^ 0x5bd1e995) | 1;
    for (let k = 0; k < 3; k++) this.random();
    const [sa, sb, sc, sd] = [this.random(), this.random(), this.random(), this.random()];
    const sum = new Float64Array(3);
    let used = 0;
    let suns = 0;
    let lit = 0;
    const L = new Float64Array(3);
    for (let k = 0; k < quality.rays; k++) {
      // Even over the cell and the hemisphere (additive recurrences of four numbers, begun at random).
      const a = (sa + (k + 1) * 0.8566748838545029) % 1;
      const b = (sb + (k + 1) * 0.733891856627126) % 1;
      const u = (sc + (k + 1) * 0.6287067210378087) % 1;
      const v = (sd + (k + 1) * 0.5385972572236101) % 1;
      this.setBasis(nx, ny, nz);
      const q = this.basis;
      const ja = (u - 0.5) * cell;
      const jb = (v - 0.5) * cell;
      // From a cell in front of the coarse surface back along the normal to the real one.
      const gx = p[0]! - lo[0] + q[0]! * ja + q[3]! * jb + nx * cell;
      const gy = p[1]! - lo[1] + q[1]! * ja + q[4]! * jb + ny * cell;
      const gz = p[2]! - lo[2] + q[2]! * ja + q[5]! * jb + nz * cell;
      if (gx < 0 || gy < 0 || gz < 0 || gx >= size[0] || gy >= size[1] || gz >= size[2]) continue;
      if (this.walk(gx, gy, gz, -nx, -ny, -nz, cell * 2.5) !== HIT) continue;
      const t = this.t - 0.02;
      if (t <= 0) continue;
      const x = gx - nx * t;
      const y = gy - ny * t;
      const z = gz - nz * t;
      this.aim(nx, ny, nz, a, b);
      L[0] = L[1] = L[2] = 0;
      this.radiance(x, y, z, quality.bounces, L);
      // A lamp's own light on it is drawn live: what is kept is the bounce.
      for (let c = 0; c < 3; c++) sum[c]! += L[c]! * Math.PI;
      used++;
      if (this.sun !== null && (k & 1) === 0) {
        suns++;
        if (this.sunSeen(x, y, z)) lit++;
      }
    }
    if (used === 0) return false;
    out[0] = sum[0]! / used;
    out[1] = sum[1]! / used;
    out[2] = sum[2]! / used;
    out[3] = suns === 0 ? 0 : lit / suns;
    return true;
  }

  /**
   * The light arriving in the open cells `cells` (x, y, z of the world each, one after another) at a surface facing
   * unit axis direction `n`: the irradiance but for the sun's own and the lamps' own, into `out` (three numbers);
   * false when none of them lies in the box. A ray starts anywhere on its cell's middle plane.
   */
  air(cells: ArrayLike<number>, n: readonly number[], seed: number, quality: FarLightQuality, out: Float64Array): boolean {
    const [nx, ny, nz] = [n[0]!, n[1]!, n[2]!];
    const lo = this.cells.lo;
    const size = this.cells.size;
    this.seed = (Math.imul(seed + 1, 0x9e3779b1) ^ 0x5bd1e995) | 1;
    for (let k = 0; k < 3; k++) this.random();
    const [sa, sb, sc, sd] = [this.random(), this.random(), this.random(), this.random()];
    const count = cells.length / 3;
    const L = this.sum;
    L[0] = L[1] = L[2] = 0;
    let used = 0;
    for (let k = 0; k < quality.rays; k++) {
      const c = (k % count) * 3;
      const [cx, cy, cz] = [cells[c]! - lo[0], cells[c + 1]! - lo[1], cells[c + 2]! - lo[2]];
      if (cx < 0 || cy < 0 || cz < 0 || cx >= size[0] || cy >= size[1] || cz >= size[2]) continue;
      const u = ((sc + (k + 1) * 0.6287067210378087) % 1) * 0.98 + 0.01;
      const v = ((sd + (k + 1) * 0.5385972572236101) % 1) * 0.98 + 0.01;
      this.setBasis(nx, ny, nz);
      this.aim(nx, ny, nz, (sa + (k + 1) * 0.8566748838545029) % 1, (sb + (k + 1) * 0.733891856627126) % 1);
      this.radiance(cx + (nx !== 0 ? 0.5 : u), cy + (ny !== 0 ? 0.5 : nx !== 0 ? u : v), cz + (nz !== 0 ? 0.5 : v), quality.bounces, L);
      used++;
    }
    if (used === 0) return false;
    for (let k = 0; k < 3; k++) out[k] = (L[k]! * Math.PI) / used;
    return true;
  }
}

/** A sample's surface further than this from it (cells of its node) is another sample's to light. */
export const FAR_LIGHT_REACH_CELLS = 1.8;

/**
 * Where a node's bricks' samples stand on their surface: calls `each` with a sample's index (over every block), its
 * point (cells of the world), its normal and its cell's side (cells of the world), for each sample near the surface.
 */
export function farLightPoints(n: MipNode, edge: number, b: FarBricks, each: (index: number, p: Float64Array, normal: Float64Array, cell: number) => void): void {
  const S = DISTANCE_BRICK_SIDE;
  const cell = 2 ** n.level;
  const blocks = b.samples.length / DISTANCE_BRICK_SAMPLES;
  const at = [n.nx * edge, n.ny * edge, n.nz * edge];
  const p = new Float64Array(3);
  const g = new Float64Array(3);
  const stride = [1, S, S * S];
  for (let k = 0; k < blocks; k++) {
    const base = k * DISTANCE_BRICK_SAMPLES;
    for (let s = 0; s < DISTANCE_BRICK_SAMPLES; s++) {
      const d = distanceOfSample(b.samples[base + s]!, DISTANCE_BRICK_BAND_VOXELS);
      if (Math.abs(d) > FAR_LIGHT_REACH_CELLS) continue;
      const q = [s % S, Math.floor(s / S) % S, Math.floor(s / (S * S))];
      let l = 0;
      for (let a = 0; a < 3; a++) {
        const up = q[a]! < S - 1 ? s + stride[a]! : s;
        const down = q[a]! > 0 ? s - stride[a]! : s;
        g[a] = (b.samples[base + up]! - b.samples[base + down]!) / (up === down ? 1 : (up - down) / stride[a]!);
        l += g[a]! * g[a]!;
      }
      l = Math.sqrt(l);
      if (l < 3) continue;
      for (let a = 0; a < 3; a++) {
        g[a]! /= l;
        p[a] = (at[a]! + b.blocks[k * 4 + a]! * DISTANCE_BRICK_CELLS + q[a]! - g[a]! * d) * cell;
      }
      each(base + s, p, g, cell);
    }
  }
}

/** The brightest lamp bounce a bake's range makes room for (irradiance): only the wall right at a strong lamp is clipped, and the dim steps stay fine. */
const LAMP_RANGE = 4;

/** The irradiance a look's full byte stands for: above what its sky, sun bounce and nearest lamps give. */
export function farLightMax(look: Pick<FarLightLook, 'sun' | 'sky' | 'lamps'>): number {
  let max = 0.5;
  for (let k = 0; k < 3; k++) {
    const sky = look.sky[k]! * 0.282095 * Math.PI + Math.hypot(look.sky[3 + k]!, look.sky[6 + k]!, look.sky[9 + k]!) * 0.488603 * ((2 * Math.PI) / 3);
    max = Math.max(max, sky * 1.5 + (look.sun === null ? 0 : look.sun.colour[k]! * 0.6));
    for (let i = 0; i + LIGHT_LAMP_WORDS <= look.lamps.length; i += LIGHT_LAMP_WORDS) if ((look.lamps[i + 11]! & 3) < 2) max = Math.max(max, Math.min(LAMP_RANGE, look.lamps[i + 4 + k]! / 2));
  }
  return max;
}
