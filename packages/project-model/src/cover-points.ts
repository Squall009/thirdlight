/**
 * Ground cover on surfaces the GPU cannot read for itself (a block layer's
 * tops, its floors under ceilings): a cover rule's point set over one chunk,
 * baked when the chunk changes and thinned by distance on the GPU.
 *
 * The bake lays the rule's candidate grid over the chunk at the rule's full
 * density (the stored scatter's grid and hashes: on a surface with one
 * ground a point stands where the stored bake would put a copy), and keeps a
 * candidate on every floor of its column whose ground meets the rule's
 * conditions, its `spacing` held between points of any floor. Each point
 * keeps what the vertex stage cannot work out again: where it stands, the
 * ground's normal, its turn and size, and its threshold — the share of
 * copies kept below which it is drawn (a hash of its candidate cell, so an
 * edit keeps every other point's threshold and nothing pops).
 *
 * A point is {@link COVER_POINT_FLOATS} floats, each a whole number below
 * 2^24 or a height, so the array is the GPU's texture as it is (no
 * conversion on the page):
 * - its place across the chunk, 12 bits a side ({@link COVER_POINT_STEPS}
 *   steps of the chunk's width and depth);
 * - its height in the source's frame (m);
 * - its threshold, turn and size, a byte each (shares of 256);
 * - its normal, octahedral, a byte a component.
 *
 * Points are sorted by threshold, so a draw that keeps at most a share of
 * them reads a prefix ({@link coverPointsBelow}).
 *
 * Pure.
 */
import { brushHash, copyRotation, type Quat } from './instance-brush';
import { SCATTER_MIN_NORMAL_Y, scatterRuleSeed, type HangAxis, type ScatterGround, type ScatterRect, type ScatterRule, type ScatterSurface } from './scatter';
import { ruleConditionsAt, ruleRangeAt } from './surface-rules';

/** Floats a point takes. */
export const COVER_POINT_FLOATS = 4;
/** Steps a point's place takes across a chunk's side (12 bits). */
export const COVER_POINT_STEPS = 4096;
/** Hash lanes a lower floor's candidate adds per floor (the top floor reads the stored scatter's own lanes). */
const FLOOR_LANES = 16;
/** Hash lanes of a candidate: jitter x and z, scale, turn, kept by the conditions, priority (as the stored scatter's), threshold. */
const LANE = Object.freeze({ jx: 0, jz: 1, scale: 2, yaw: 3, keep: 4, priority: 5, threshold: 6 });

/** A rule's points over one chunk. */
export interface CoverPointSet {
  /** The chunk's corner in the source's frame (m) and its width and depth. */
  readonly x0: number;
  readonly z0: number;
  readonly w: number;
  readonly d: number;
  /** The lowest and highest point (the source's frame, m; 0 when empty). */
  readonly low: number;
  readonly high: number;
  readonly count: number;
  /** {@link COVER_POINT_FLOATS} floats a point, sorted by threshold. */
  readonly data: Float32Array;
}

/** One point read back (the CPU reference of the vertex stage's decoding). */
export interface CoverPoint {
  /** Its place in the source's frame (m), the ground's height less nothing (the rule's sink is the draw's). */
  x: number;
  y: number;
  z: number;
  normal: [number, number, number];
  /** Drawn while the share kept is above this. */
  threshold: number;
  /** Its turn about up (a share of the rule's `yaw`) and size (a share of its scale range). */
  yaw: number;
  scale: number;
}

/** A byte share's value: the middle of its step. */
const share = (b: number): number => (b + 0.5) / 256;
const byte = (v: number): number => Math.min(255, Math.max(0, Math.floor(v * 256)));

/** Octahedral bytes of a unit normal. */
function octOf(nx: number, ny: number, nz: number): [number, number] {
  const s = Math.abs(nx) + Math.abs(ny) + Math.abs(nz) || 1;
  let u = nx / s;
  let v = nz / s;
  if (ny < 0) [u, v] = [(1 - Math.abs(v)) * Math.sign(u || 1), (1 - Math.abs(u)) * Math.sign(v || 1)];
  return [Math.round((u * 0.5 + 0.5) * 255), Math.round((v * 0.5 + 0.5) * 255)];
}

/** The unit normal of octahedral bytes. */
export function coverPointNormal(bu: number, bv: number): [number, number, number] {
  let x = (bu / 255) * 2 - 1;
  let z = (bv / 255) * 2 - 1;
  const y = 1 - Math.abs(x) - Math.abs(z);
  if (y < 0) [x, z] = [(1 - Math.abs(z)) * Math.sign(x || 1), (1 - Math.abs(x)) * Math.sign(z || 1)];
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

/** A candidate a rule keeps on a surface: where it stands, its ground's normal and floor, and its candidate cell. */
export interface CoverCandidate {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly floor: number;
  readonly ix: number;
  readonly iz: number;
}

/** Where each candidate cell's kept candidates begin ({@link coverCandidates}; made once for the largest box asked). */
let starts = new Int32Array(4096);
const NO_LAYERS: NonNullable<ScatterRule['layers']> = [];

/**
 * The candidates rule `rule` keeps over the world XZ box `rect`, read from `surface` (every floor it gives): those its
 * conditions keep, its `spacing` held among them (decided from the candidates within it past the box too, so a
 * candidate is kept or not whatever box asks). In candidate order.
 */
export function coverCandidates(rule: ScatterRule, surface: ScatterSurface, rect: ScatterRect): CoverCandidate[] {
  const size = 1 / Math.sqrt(rule.density);
  const seed = scatterRuleSeed(rule);
  const spacing = Math.max(0, rule.spacing ?? 0);
  const blocks = rule.blocks !== undefined ? new Set(rule.blocks) : null;
  const layers = rule.layers ?? NO_LAYERS;
  const lane = (c: CoverCandidate, l: number): number => brushHash(seed, c.ix, c.iz, l + c.floor * FLOOR_LANES);
  // The candidates the conditions keep, over the box and the spacing round it, cell after cell: those of the cell
  // numbered c are kept[starts[c]] … kept[starts[c + 1] − 1]. A chunk asks for some thousand cells a rule, and most
  // keep nothing: a cell itself makes no object.
  const kept: CoverCandidate[] = [];
  const x0 = Math.floor((rect[0] - spacing) / size);
  const z0 = Math.floor((rect[1] - spacing) / size);
  const x1 = Math.floor((rect[2] + spacing) / size);
  const z1 = Math.floor((rect[3] + spacing) / size);
  const across = Math.max(0, x1 - x0 + 1);
  const cells = across * Math.max(0, z1 - z0 + 1);
  if (starts.length <= cells) starts = new Int32Array(cells + 1);
  let g: ScatterGround | null = null;
  const cavity = (r: number): number => g!.cavity(r);
  let cell = 0;
  for (let iz = z0; iz <= z1; iz++) {
    for (let ix = x0; ix <= x1; ix++) {
      starts[cell++] = kept.length;
      const x = (ix + brushHash(seed, ix, iz, LANE.jx)) * size;
      const z = (iz + brushHash(seed, ix, iz, LANE.jz)) * size;
      if ((rule.exclude !== undefined && surface.excluded?.(x, z, rule.exclude) === true) || surface.cleared?.(x, z, rule.id) === true) continue;
      g = surface.at(x, z);
      for (let floor = 0; g !== null; floor++) {
        const y: number = g.y;
        if (g.ny > SCATTER_MIN_NORMAL_Y) {
          let f = ruleConditionsAt(rule, g, blocks, cavity);
          for (let k = 0; k < layers.length && f > 0; k++) f *= ruleRangeAt(layers[k]!, g.layer(layers[k]!.layer));
          if (f > 0 && brushHash(seed, ix, iz, LANE.keep + floor * FLOOR_LANES) < f) kept.push({ x, y, z, nx: g.nx, ny: g.ny, nz: g.nz, floor, ix, iz });
        }
        g = surface.under?.(x, z, y) ?? null;
        // Each floor lies under the one before (a surface answering otherwise ends the column).
        if (g !== null && g.y >= y) break;
      }
    }
  }
  starts[cells] = kept.length;
  // Spacing: a candidate gives way to one within it (any floor) with the higher priority, as the stored scatter decides.
  const reach = Math.ceil(spacing / size);
  const gap = spacing * spacing;
  const gives = (c: CoverCandidate): boolean => {
    if (spacing <= 0) return false;
    const mine = lane(c, LANE.priority);
    for (let iz = Math.max(z0, c.iz - reach); iz <= Math.min(z1, c.iz + reach); iz++) {
      // The cells beside each other in a row, and with them their candidates.
      const row = (iz - z0) * across - x0;
      const end = starts[row + Math.min(x1, c.ix + reach) + 1]!;
      for (let k = starts[row + Math.max(x0, c.ix - reach)]!; k < end; k++) {
        const o = kept[k]!;
        if (o === c || (o.x - c.x) ** 2 + (o.y - c.y) ** 2 + (o.z - c.z) ** 2 >= gap) continue;
        const theirs = lane(o, LANE.priority);
        if (theirs > mine || (theirs === mine && (o.iz < c.iz || (o.iz === c.iz && (o.ix < c.ix || (o.ix === c.ix && o.floor < c.floor)))))) return true;
      }
    }
    return false;
  };
  return kept.filter((c) => c.x >= rect[0] && c.x < rect[2] && c.z >= rect[1] && c.z < rect[3] && !gives(c));
}

/** Candidates of rule `rule` (kept over `rect`, {@link coverCandidates}) as its point set over that chunk, in the frame of a source at world `origin`. */
export function packCoverPoints(rule: ScatterRule, candidates: readonly CoverCandidate[], rect: ScatterRect, origin: readonly number[]): CoverPointSet {
  const seed = scatterRuleSeed(rule);
  const lane = (c: CoverCandidate, l: number): number => brushHash(seed, c.ix, c.iz, l + c.floor * FLOOR_LANES);
  const ox = origin[0] ?? 0;
  const oy = origin[1] ?? 0;
  const oz = origin[2] ?? 0;
  const w = rect[2] - rect[0];
  const d = rect[3] - rect[1];
  const rows: { t: number; f: [number, number, number, number] }[] = [];
  let low = Infinity;
  let high = -Infinity;
  for (const c of candidates) {
    const qx = Math.min(COVER_POINT_STEPS - 1, Math.round(((c.x - rect[0]) / w) * (COVER_POINT_STEPS - 1)));
    const qz = Math.min(COVER_POINT_STEPS - 1, Math.round(((c.z - rect[1]) / d) * (COVER_POINT_STEPS - 1)));
    const y = c.y - oy;
    const t = byte(lane(c, LANE.threshold));
    const [bu, bv] = octOf(c.nx, c.ny, c.nz);
    rows.push({ t, f: [qx + qz * COVER_POINT_STEPS, y, t + byte(lane(c, LANE.yaw)) * 256 + byte(lane(c, LANE.scale)) * 65536, bu + bv * 256] });
    low = Math.min(low, y);
    high = Math.max(high, y);
  }
  rows.sort((a, b) => a.t - b.t || a.f[0] - b.f[0] || a.f[1] - b.f[1]);
  const data = new Float32Array(rows.length * COVER_POINT_FLOATS);
  rows.forEach((r, i) => data.set(r.f, i * COVER_POINT_FLOATS));
  return { x0: rect[0] - ox, z0: rect[1] - oz, w, d, low: rows.length > 0 ? low : 0, high: rows.length > 0 ? high : 0, count: rows.length, data };
}

/**
 * Rule `rule`'s points over the chunk whose world XZ box is `rect`, read
 * from `surface` (every floor it gives), in the frame of a source at world
 * `origin`.
 */
export function bakeCoverPoints(rule: ScatterRule, surface: ScatterSurface, rect: ScatterRect, origin: readonly number[]): CoverPointSet {
  return packCoverPoints(rule, coverCandidates(rule, surface, rect), rect, origin);
}

/** Point `i` of a set (as the vertex stage reads it). */
export function coverPointAt(set: CoverPointSet, i: number): CoverPoint {
  const o = i * COVER_POINT_FLOATS;
  const xz = set.data[o]!;
  const qx = xz % COVER_POINT_STEPS;
  const qz = Math.floor(xz / COVER_POINT_STEPS);
  const bytes = set.data[o + 2]!;
  const n = set.data[o + 3]!;
  return {
    x: set.x0 + (qx / (COVER_POINT_STEPS - 1)) * set.w,
    y: set.data[o + 1]!,
    z: set.z0 + (qz / (COVER_POINT_STEPS - 1)) * set.d,
    normal: coverPointNormal(n % 256, Math.floor(n / 256)),
    threshold: share(bytes % 256),
    yaw: share(Math.floor(bytes / 256) % 256),
    scale: share(Math.floor(bytes / 65536)),
  };
}

/** The points of a set drawn while at most `kept` of them are (those whose threshold is below it): a prefix, the set being sorted. */
export function coverPointsBelow(set: CoverPointSet, kept: number): number {
  let lo = 0;
  let hi = set.count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (share(set.data[mid * COVER_POINT_FLOATS + 2]! % 256) < kept) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Each hang axis's angle about up from +z (radians), as a turn about up moves +z: the turn that brings it to +z less this. */
export const HANG_AXIS_ANGLE: Readonly<Record<HangAxis, number>> = Object.freeze({ '+z': 0, '+x': Math.PI / 2, '-z': Math.PI, '-x': -Math.PI / 2 });

/**
 * Ground steeper than this (the normal's share across the ground, about a degree) has a fall line to hang by; flatter
 * turns at random. Above the stored normal's rounding (its octahedral bytes are 1/128 apart), so level ground stays level.
 */
export const HANG_MIN_ACROSS = 0.02;

/**
 * A copy's turn about up (degrees) for a rule's `yaw` and `hang`, from its share of the turn (`share`, 0-1) and the
 * ground's normal. Without `hang`: a share of `yaw` (absent 360). With it: the hang axis turned down the fall line
 * (the normal's way across the ground: downhill), then by a share of `yaw` (absent 0) centred on it, so the lean to
 * the normal carries the axis down the slope; on level ground, which has no fall line, a share of a whole turn.
 */
export function coverTurnDeg(share: number, nx: number, nz: number, rule: Pick<ScatterRule, 'yaw' | 'hang'>): number {
  if (rule.hang === undefined) return share * (rule.yaw ?? 360);
  if (Math.hypot(nx, nz) < HANG_MIN_ACROSS) return share * 360;
  const down = Math.atan2(nx, nz) - HANG_AXIS_ANGLE[rule.hang];
  return (down * 180) / Math.PI + (share - 0.5) * (rule.yaw ?? 0);
}

/** A point's copy as the vertex stage places it: its rotation for a rule's `align`, `yaw` and `hang`, and its size in a rule's scale range. */
export function coverPointCopy(p: CoverPoint, rule: Pick<ScatterRule, 'align' | 'yaw' | 'scale' | 'hang'>): { rotation: Quat; scale: number } {
  const sc = rule.scale ?? [1, 1];
  return { rotation: copyRotation(p.normal[0], p.normal[1], p.normal[2], rule.align ?? 0, coverTurnDeg(p.yaw, p.normal[0], p.normal[2], rule)), scale: sc[0] + p.scale * (sc[1] - sc[0]) };
}

/** Leans a reader keeps, by the low bits of a normal's two bytes. */
const LEANS_KEPT = 4096;
const LEAN_MASK = Math.sqrt(LEANS_KEPT) - 1;

/**
 * A rule's copies of many points, one after the other: what {@link coverPointAt} and {@link coverPointCopy} answer,
 * put in the reader's own fields. A page places tens of thousands of points in the frames a zone's cover arrives, and
 * most of the time those two take goes to what they make for each point: here the turns a byte can say are worked out
 * once, and the leans of the ground's normals kept as they come (the points of a slope share theirs).
 */
export class CoverCopyReader {
  x = 0;
  y = 0;
  z = 0;
  threshold = 0;
  rx = 0;
  ry = 0;
  rz = 0;
  rw = 1;
  scale = 1;
  /** Per byte of a point's turn: the sine and cosine of half of it (a rule that hangs turns by the ground too: worked out a point). */
  private readonly turns: Float64Array | null;
  private readonly leanOf = new Int32Array(LEANS_KEPT).fill(-1);
  /** Per lean kept: its turn from up, and the ground's normal across. */
  private readonly leans = new Float64Array(LEANS_KEPT * 6);
  private readonly smallest: number;
  private readonly range: number;

  constructor(private readonly rule: Pick<ScatterRule, 'align' | 'yaw' | 'scale' | 'hang'>) {
    const [a, b] = rule.scale ?? [1, 1];
    this.smallest = a;
    this.range = b - a;
    this.turns = rule.hang !== undefined ? null : new Float64Array(512);
    for (let t = 0; t < 256 && this.turns !== null; t++) {
      const q = copyRotation(0, 1, 0, 0, coverTurnDeg(share(t), 0, 0, rule));
      this.turns[t * 2] = q[1];
      this.turns[t * 2 + 1] = q[3];
    }
  }

  /** Where the lean of a normal's bytes stands in {@link leans}. */
  private leanAt(n: number): number {
    const v = Math.floor(n / 256);
    const u = n - v * 256;
    const slot = (u & LEAN_MASK) + (v & LEAN_MASK) * (LEAN_MASK + 1);
    if (this.leanOf[slot] !== n) {
      const [nx, ny, nz] = coverPointNormal(u, v);
      const q = copyRotation(nx, ny, nz, this.rule.align ?? 0, 0);
      this.leans.set(q, slot * 6);
      this.leans[slot * 6 + 4] = nx;
      this.leans[slot * 6 + 5] = nz;
      this.leanOf[slot] = n;
    }
    return slot * 6;
  }

  /** Point `i` of `set` as the rule's copy of it. */
  read(set: CoverPointSet, i: number): this {
    const d = set.data;
    const o = i * COVER_POINT_FLOATS;
    const xz = d[o]!;
    const row = Math.floor(xz / COVER_POINT_STEPS);
    const bytes = d[o + 2]!;
    const high = Math.floor(bytes / 65536);
    const mid = Math.floor(bytes / 256);
    const turn = mid - high * 256;
    this.x = set.x0 + ((xz - row * COVER_POINT_STEPS) / (COVER_POINT_STEPS - 1)) * set.w;
    this.y = d[o + 1]!;
    this.z = set.z0 + (row / (COVER_POINT_STEPS - 1)) * set.d;
    this.threshold = share(bytes - mid * 256);
    this.scale = this.smallest + share(high) * this.range;
    const L = this.leans;
    const l = this.leanAt(d[o + 3]!);
    let sin: number;
    let cos: number;
    if (this.turns !== null) {
      sin = this.turns[turn * 2]!;
      cos = this.turns[turn * 2 + 1]!;
    } else {
      const half = (coverTurnDeg(share(turn), L[l + 4]!, L[l + 5]!, this.rule) * Math.PI) / 180 / 2;
      sin = Math.sin(half);
      cos = Math.cos(half);
    }
    // The lean after the turn about up (0, sin, 0, cos).
    const ax = L[l]!;
    const ay = L[l + 1]!;
    const az = L[l + 2]!;
    const aw = L[l + 3]!;
    this.rx = ax * cos - az * sin;
    this.ry = aw * sin + ay * cos;
    this.rz = az * cos + ax * sin;
    this.rw = aw * cos - ay * sin;
    return this;
  }
}
