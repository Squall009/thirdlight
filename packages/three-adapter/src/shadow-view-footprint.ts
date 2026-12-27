/**
 * What a view reads of a directional light's shadow map: the view's pyramid cut by the map's box, seen along the
 * light, as a convex polygon of the map.
 *
 * A pixel looks the map up at its own place (moved a little by the light's normal bias and the filter's reach), and
 * every place a view draws lies inside its four side planes. So the map's texels outside that polygon are read by
 * nothing in the view's frame, and what covers the whole map every frame (the static depths copied under the moving
 * casters: 16.8 million texels at 4,096 a side) is drawn inside it alone. Of a picture that is seen in part (a player's
 * on a split screen) the planes are that part's.
 *
 * The overlap's corners are the box's faces cut by the four planes, and a perspective camera's own place where it
 * lies in the box (the pyramid's tip, the one corner no face of the box holds). The near and far planes are left out:
 * the polygon is only larger for it, and no depth convention matters. A light's rays are parallel, so a caster's
 * shadow lies where the caster does on the map: one whose sphere misses the polygon shades nothing the view reads.
 */
import * as THREE from 'three';

import { seenOf } from './aimed-camera';
import { WHOLE_SIDES } from './seen-part';

/** Metres round what the view reads that are drawn too: a receiver's own offsets besides the light's normal bias (a relief's recess, the camera's sub-pixel jitter far off). */
export const FOOTPRINT_PAD_M = 1;

/** Texels round it for the shadow filter's taps (three's PCF: a radius of one texel, each tap bilinear). */
export const FOOTPRINT_PAD_TEXELS = 3;

/** A shift of a view's projection up to this (clip space) is its sub-pixel jitter, which {@link FOOTPRINT_PAD_M} holds: the same view. */
const JITTER = 0.01;

/** What looks the map up aside of the place it is drawn at, with how far aside at most (metres): a sprite is lit as if on a card turned to the light. */
export interface ShadowLookupAside {
  readonly shadowLookupM: number;
}
const aside = new Set<ShadowLookupAside>();

/** `who` looks shadows up aside of where it is drawn from now on; returns its end. */
export function looksUpAside(who: ShadowLookupAside): () => void {
  aside.add(who);
  return () => void aside.delete(who);
}

/** How far aside of its own place anything on the page looks a shadow up (m). */
export function lookupAsideM(): number {
  let most = 0;
  for (const who of aside) most = Math.max(most, who.shadowLookupM);
  return most;
}

/**
 * The most corners a footprint has: a box cut by four planes shows at most sixteen corners from any side, the pad's
 * square adds four and the map's edge four more.
 */
export const FOOTPRINT_MAX_CORNERS = 24;

/** `?shadowView=off`: the key light's moving map is drawn whole whatever the view reads (a comparison). */
export const SHADOW_VIEW_URL_PARAM = 'shadowView';

/** Whether a page's query leaves the key light's map limited to the view (anything but `off`). */
export function shadowViewFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(SHADOW_VIEW_URL_PARAM) !== 'off';
}

/** The box's six faces as its corners' indices (bit 0: x, bit 1: y, bit 2: z), each in order round the face. */
const FACES: ReadonlyArray<readonly [number, number, number, number]> = [
  [0, 2, 6, 4],
  [1, 3, 7, 5],
  [0, 1, 5, 4],
  [2, 3, 7, 6],
  [0, 1, 3, 2],
  [4, 5, 7, 6],
];
/** A face cut by four planes has at most eight corners. */
const FACE_CORNERS = 8;
const PLANES = 4;
/** Every face's corners and the camera's place, before and after the pad. */
const MAX_POINTS = (FACES.length * FACE_CORNERS + 1) * 4;

const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _planes = new Float64Array(PLANES * 4);
/** A polygon being cut (x, y, z a corner; a cut adds one corner at most) and what the cut leaves. */
const CUT_CORNERS = MAX_POINTS + PLANES;
let _from = new Float64Array(CUT_CORNERS * 3);
let _to = new Float64Array(CUT_CORNERS * 3);
const _points = new Float64Array(MAX_POINTS * 2);
const _hull = new Float64Array(MAX_POINTS * 4);

/** Cut the polygon of `n` corners in `_from` by `a x + b y + c z + d ≥ 0`, left in `_from`; its corners now. */
function cut(n: number, a: number, b: number, c: number, d: number): number {
  const from = _from;
  const to = _to;
  let out = 0;
  const last = (n - 1) * 3;
  let px = from[last]!;
  let py = from[last + 1]!;
  let pz = from[last + 2]!;
  let dp = a * px + b * py + c * pz + d;
  for (let i = 0; i < n * 3; i += 3) {
    const qx = from[i]!;
    const qy = from[i + 1]!;
    const qz = from[i + 2]!;
    const dq = a * qx + b * qy + c * qz + d;
    if (dp >= 0 !== dq >= 0) {
      const t = dp / (dp - dq);
      to[out] = px + (qx - px) * t;
      to[out + 1] = py + (qy - py) * t;
      to[out + 2] = pz + (qz - pz) * t;
      out += 3;
    }
    if (dq >= 0) {
      to[out] = qx;
      to[out + 1] = qy;
      to[out + 2] = qz;
      out += 3;
    }
    px = qx;
    py = qy;
    pz = qz;
    dp = dq;
  }
  _from = to;
  _to = from;
  return out / 3;
}

/** The convex outline (counter-clockwise, no corner on a straight edge) of the first `n` points of `_points`, into `_hull`; its corners. */
function outline(n: number): number {
  // By x, then y (an insertion sort: a few dozen points, most of them already in runs).
  for (let i = 1; i < n; i += 1) {
    const x = _points[i * 2]!;
    const y = _points[i * 2 + 1]!;
    let j = i - 1;
    while (j >= 0 && (_points[j * 2]! > x || (_points[j * 2]! === x && _points[j * 2 + 1]! > y))) {
      _points[j * 2 + 2] = _points[j * 2]!;
      _points[j * 2 + 3] = _points[j * 2 + 1]!;
      j -= 1;
    }
    _points[j * 2 + 2] = x;
    _points[j * 2 + 3] = y;
  }
  const turns = (k: number, x: number, y: number): boolean => {
    const ax = _hull[k * 2 - 4]!;
    const ay = _hull[k * 2 - 3]!;
    return (_hull[k * 2 - 2]! - ax) * (y - ay) - (_hull[k * 2 - 1]! - ay) * (x - ax) > 1e-9;
  };
  let k = 0;
  const add = (i: number, floor: number): void => {
    const x = _points[i * 2]!;
    const y = _points[i * 2 + 1]!;
    while (k >= floor + 2 && !turns(k, x, y)) k -= 1;
    _hull[k * 2] = x;
    _hull[k * 2 + 1] = y;
    k += 1;
  };
  for (let i = 0; i < n; i += 1) add(i, 0);
  const lower = k - 1;
  for (let i = n - 2; i >= 0; i -= 1) add(i, lower);
  // The last corner is the first again.
  return Math.max(0, k - 1);
}

/** The part of a shadow map one view reads ({@link ViewFootprint.place}). */
export class ViewFootprint {
  /** The corners across the map in its camera's metres (x, y a corner), counter-clockwise: the first `count`. */
  readonly corners = new Float64Array(FOOTPRINT_MAX_CORNERS * 2);
  /** 0: the view reads nothing of the map. */
  count = 0;
  /** The share of the map's square the polygon covers (0 … 1). */
  share = 0;
  /** The polygon's edges as outward lines (x, y, offset an edge), and the map camera's axes across it. */
  private readonly edges = new Float64Array(FOOTPRINT_MAX_CORNERS * 3);
  private readonly across = new Float64Array(8);
  /** The map's square: its middle and half sides. */
  private readonly square = new Float64Array(4);
  /** The view last placed: its projection, then its way into view space. */
  private readonly seen = new Float64Array(32).fill(Number.NaN);
  /** And what was seen of its picture ({@link SeenPart.stamp}). */
  private part = 0;

  /**
   * Where `view` reads the map drawn by `map` (the matrices both are drawn with), `pad` metres round it. False: not
   * known (a camera of several views, a matrix that is not finite): the whole map is then to be drawn.
   */
  place(view: THREE.Camera, map: THREE.OrthographicCamera, pad: number): boolean {
    this.seen.set(view.projectionMatrix.elements);
    this.seen.set(view.matrixWorldInverse.elements, 16);
    this.part = seenOf(view)?.stamp ?? 0;
    if ((view as THREE.ArrayCamera).isArrayCamera === true) return false;
    // The view's clip space from the map camera's own: its side planes there.
    const e = _m.multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse).multiply(map.matrixWorld).elements;
    for (let i = 0; i < 16; i += 1) if (!Number.isFinite(e[i]!)) return false;
    const sides = seenOf(view)?.sides ?? WHOLE_SIDES;
    for (let k = 0; k < PLANES; k += 1) {
      for (let c = 0; c < 4; c += 1) _planes[k * 4 + c] = sides[k * 3]! * e[c * 4]! + sides[k * 3 + 1]! * e[c * 4 + 1]! + sides[k * 3 + 2]! * e[c * 4 + 3]!;
    }
    const { left, right, top, bottom, near, far } = map;
    const z0 = -far - pad;
    const z1 = -near + pad;
    let n = 0;
    for (const face of FACES) {
      for (let i = 0; i < 4; i += 1) {
        const k = face[i]!;
        _from[i * 3] = (k & 1) === 0 ? left : right;
        _from[i * 3 + 1] = (k & 2) === 0 ? bottom : top;
        _from[i * 3 + 2] = (k & 4) === 0 ? z0 : z1;
      }
      let count = 4;
      for (let k = 0; k < PLANES && count > 0; k += 1) count = cut(count, _planes[k * 4]!, _planes[k * 4 + 1]!, _planes[k * 4 + 2]!, _planes[k * 4 + 3]!);
      for (let i = 0; i < count; i += 1) {
        _points[n * 2] = _from[i * 3]!;
        _points[n * 2 + 1] = _from[i * 3 + 1]!;
        n += 1;
      }
    }
    if ((view as THREE.PerspectiveCamera).isPerspectiveCamera === true) {
      const p = _eye.setFromMatrixPosition(view.matrixWorld).applyMatrix4(map.matrixWorldInverse);
      if (p.x >= left && p.x <= right && p.y >= bottom && p.y <= top && p.z >= z0 && p.z <= z1) {
        _points[n * 2] = p.x;
        _points[n * 2 + 1] = p.y;
        n += 1;
      }
    }
    return this.padded(n, map, pad);
  }

  /** Whether `view` is the one last placed: the same lens, in the same place (its camera may have been turned since, as for a cube's next face). */
  isFor(view: THREE.Camera): boolean {
    const lens = view.projectionMatrix.elements;
    const place = view.matrixWorldInverse.elements;
    if (this.part !== (seenOf(view)?.stamp ?? 0)) return false;
    for (let i = 0; i < 16; i += 1) {
      if (!(Math.abs(lens[i]! - this.seen[i]!) <= (i === 8 || i === 9 ? JITTER : 0)) || place[i] !== this.seen[16 + i]) return false;
    }
    return true;
  }

  /** Whether a caster within `sphere` (world metres) may shade what the view reads. */
  meetsSphere(sphere: THREE.Sphere): boolean {
    if (this.count === 0) return false;
    const { x, y, z } = sphere.center;
    const a = this.across;
    const u = a[0]! * x + a[1]! * y + a[2]! * z + a[3]!;
    const v = a[4]! * x + a[5]! * y + a[6]! * z + a[7]!;
    for (let i = 0; i < this.count; i += 1) {
      if (this.edges[i * 3]! * u + this.edges[i * 3 + 1]! * v - this.edges[i * 3 + 2]! > sphere.radius) return false;
    }
    return true;
  }

  /** The corners in the map's clip space (x, y −1 … 1, y up) as triples into `out` from `at` on; how many. */
  clipCorners(out: Float32Array, at = 0): number {
    const cx = this.square[0]!;
    const cy = this.square[1]!;
    const hx = this.square[2]!;
    const hy = this.square[3]!;
    for (let i = 0; i < this.count; i += 1) {
      out[at + i * 3] = (this.corners[i * 2]! - cx) / hx;
      out[at + i * 3 + 1] = (this.corners[i * 2 + 1]! - cy) / hy;
      out[at + i * 3 + 2] = 0;
    }
    return this.count;
  }

  /** The polygon round the first `n` points: their outline grown by a square of half side `pad`, within the map (false: more corners than it holds). */
  private padded(n: number, map: THREE.OrthographicCamera, pad: number): boolean {
    const { left, right, top, bottom } = map;
    this.square[0] = (left + right) / 2;
    this.square[1] = (bottom + top) / 2;
    this.square[2] = (right - left) / 2;
    this.square[3] = (top - bottom) / 2;
    const w = map.matrixWorldInverse.elements;
    for (let c = 0; c < 4; c += 1) {
      this.across[c] = w[c * 4]!;
      this.across[c + 4] = w[c * 4 + 1]!;
    }
    this.count = 0;
    this.share = 0;
    if (n === 0) return true;
    const own = outline(n);
    // Fewer than three corners (a view that sees the map edge on) still grows into a square's outline.
    const seeds = own === 0 ? 1 : own;
    if (own > 0) for (let i = 0; i < own * 2; i += 1) _points[i] = _hull[i]!;
    for (let i = seeds - 1; i >= 0; i -= 1) {
      const x = _points[i * 2]!;
      const y = _points[i * 2 + 1]!;
      for (let k = 0; k < 4; k += 1) {
        _points[(i * 4 + k) * 2] = x + ((k & 1) === 0 ? -pad : pad);
        _points[(i * 4 + k) * 2 + 1] = y + ((k & 2) === 0 ? -pad : pad);
      }
    }
    let count = outline(seeds * 4);
    for (let i = 0; i < count; i += 1) {
      _from[i * 3] = _hull[i * 2]!;
      _from[i * 3 + 1] = _hull[i * 2 + 1]!;
      _from[i * 3 + 2] = 0;
    }
    count = cut(count, 1, 0, 0, -left);
    if (count > 0) count = cut(count, -1, 0, 0, right);
    if (count > 0) count = cut(count, 0, 1, 0, -bottom);
    if (count > 0) count = cut(count, 0, -1, 0, top);
    if (count < 3) return true;
    if (count > FOOTPRINT_MAX_CORNERS) return false;
    let area = 0;
    for (let i = 0; i < count; i += 1) {
      const j = (i + 1) % count;
      const ax = _from[i * 3]!;
      const ay = _from[i * 3 + 1]!;
      const bx = _from[j * 3]!;
      const by = _from[j * 3 + 1]!;
      area += ax * by - bx * ay;
      this.corners[i * 2] = ax;
      this.corners[i * 2 + 1] = ay;
      const len = Math.hypot(bx - ax, by - ay) || 1;
      const nx = (by - ay) / len;
      const ny = (ax - bx) / len;
      this.edges[i * 3] = nx;
      this.edges[i * 3 + 1] = ny;
      this.edges[i * 3 + 2] = nx * ax + ny * ay;
    }
    this.count = count;
    this.share = Math.min(1, area / 2 / ((right - left) * (top - bottom)));
    return true;
  }
}
