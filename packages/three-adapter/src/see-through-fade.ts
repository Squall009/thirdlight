/**
 * How far a pixel fades for see-through (see-through.ts): what the shader reads of each subject, the bits a draw
 * carries, and the steps from both to a fade, written once for the shader and for the CPU.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import { SEE_THROUGH_LEVEL_FLOOR } from '@thirdlight/voxel';
import { SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, type SeeThroughSettings } from '@thirdlight/project-model';

import type { N } from './effects-tsl';
import type { SeeThroughCellMask } from './see-through-cell-mask';
import type { SubjectExtent } from './see-through-subject';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { If, all, float, max, min, mix, smoothstep, vec3 } = TSL;

/** The circle's radius is at least this share of the subject's height (round its middle: past its head and feet). */
const BODY_COVER = 0.75;
/** A pixel this close to the camera plane counts as at it (no division by zero). */
const NEAR_Z = -1e-4;

const _rect = new THREE.Vector4();
const _v = new THREE.Vector3();

/**
 * A draw's bits: bit `k` (below `SEE_THROUGH_SUBJECTS`) says the draw is slot `k`'s occluder as a whole; the bits
 * after them are each slot's boxes in turn, those the draw's bounds reach. One 32-bit integer holds them all, and
 * a draw's own fade as each slot's occluder rides in one vec4.
 */
export const BOX_BIT0 = SEE_THROUGH_SUBJECTS;
if (BOX_BIT0 + SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS > 31 || SEE_THROUGH_SUBJECTS > 4) throw new Error('see-through: the subjects and their boxes must fit one signed 32-bit mask and one vec4');
/** The bit of a voxel world's draw some slot's cells reach (`see-through-cell-mask.ts`): it reads every live slot's cells. */
export const SEE_THROUGH_CELL_BIT = 1 << (BOX_BIT0 + SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS);
/** The bit of a draw some slot's cut columns reach (cut-away: a voxel world's draw or a placed model): read anywhere on screen. */
export const SEE_THROUGH_CUT_CELL_BIT = SEE_THROUGH_CELL_BIT << 1;
if (BOX_BIT0 + SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS + 2 > 31) throw new Error('see-through: the cell bits must fit the signed 32-bit mask');
/** The bit of slot `k`'s box `j`. */
export const seeThroughBoxBit = (k: number, j: number): number => 1 << (BOX_BIT0 + k * SEE_THROUGH_OCCLUDERS + j);
/** Every bit of slot `k` (its whole-draw bit and its boxes'). */
export const slotBits = (k: number): number => (1 << k) | (((1 << SEE_THROUGH_OCCLUDERS) - 1) << (BOX_BIT0 + k * SEE_THROUGH_OCCLUDERS)) | SEE_THROUGH_CELL_BIT;

/** One subject packed for the shader (view space of one camera). */
export interface SubjectPack {
  /** The circle's centre (view space, at the subject's depth) and whether the camera is a perspective one (1) or not (0). */
  readonly centre: THREE.Vector4;
  /** Inner and outer radius (metres at the subject's depth), unused, the fade. */
  readonly shape: THREE.Vector4;
  /** World up in view space (the body's axis runs along it through the centre) and the offset that makes `dot(plane.xyz, p) + plane.w` a pixel's height over half the subject's height. */
  readonly plane: THREE.Vector4;
  /** Half the body's height (its axis reaches that far either side of the centre), the metres a pixel must be nearer along its view ray, the farthest a pixel may lie along its ray and still fade (view depth past it: never), and the body's radius (the farthest a pixel may lie past the subject across the ground). */
  readonly body: THREE.Vector4;
}

/** Vec4s per subject in the packed array (centre, shape, plane, body). */
export const PACK_VEC4S = 4;

export function emptyPack(): SubjectPack {
  return { centre: new THREE.Vector4(), shape: new THREE.Vector4(), plane: new THREE.Vector4(), body: new THREE.Vector4() };
}

/** The view's height (metres) at view distance `d` from `camera`. */
function viewHeightAt(camera: THREE.Camera, d: number): number {
  const o = camera as THREE.OrthographicCamera;
  if (o.isOrthographicCamera === true) return (o.top - o.bottom) / o.zoom;
  const p = camera as THREE.PerspectiveCamera;
  return (2 * d * Math.tan(THREE.MathUtils.degToRad(p.fov) / 2)) / p.zoom;
}

/** The circle's outer radius (metres at the subject's distance) for `camera`; `_v` left the subject's centre in view space. */
export function circleOuter(camera: THREE.Camera, ext: SubjectExtent, s: Readonly<SeeThroughSettings>): number {
  _v.copy(ext.centre).applyMatrix4(camera.matrixWorldInverse);
  return Math.max(s.radius * viewHeightAt(camera, Math.max(-_v.z, 0)), BODY_COVER * ext.height);
}

/** Pack one subject for `camera` (its world matrices current): the uniforms the mask reads. */
export function packSubject(camera: THREE.Camera, ext: SubjectExtent, s: Readonly<SeeThroughSettings>, fade: number, out: SubjectPack): void {
  const perspective = (camera as THREE.OrthographicCamera).isOrthographicCamera !== true;
  const outer = circleOuter(camera, ext, s);
  const d = -_v.z;
  const inner = Math.min(outer * (1 - s.softness), outer - 1e-4);
  // A subject behind a perspective camera has no circle on screen.
  const f = perspective && d <= 0 ? 0 : fade;
  out.centre.set(_v.x, _v.y, _v.z, perspective ? 1 : 0);
  out.shape.set(inner, outer, 0, f);
  // Along any ray the body is no farther than its centre's distance plus the axis's reach (half its height and the
  // circle): a world's cells fade with no depth margin, so the bound takes none.
  const far = (perspective ? _v.length() : -_v.z) + ext.height / 2 + outer;
  out.body.set(ext.height / 2, s.depthMargin, far, ext.radius);
  // A pixel's world height is row 1 of the camera's world matrix applied to its view position.
  const e = camera.matrixWorld.elements;
  out.plane.set(e[1]!, e[5]!, e[9]!, e[13]! - (ext.feet + ext.height / 2));
}

/**
 * The operations the mask is written in, once for both places it runs: TSL
 * nodes in the shader (`SeeThroughView.keep`), numbers on the CPU
 * ({@link seeThroughFadeAt}, what the tests and the bounds checks read). One
 * set of steps, so the shader and its reference cannot drift apart.
 */
export interface FadeOps<F, B> {
  num(x: number): F;
  add(a: F, b: F): F;
  sub(a: F, b: F): F;
  mul(a: F, b: F): F;
  div(a: F, b: F): F;
  neg(a: F): F;
  min(a: F, b: F): F;
  max(a: F, b: F): F;
  sign(a: F): F;
  /** `a·(1−t) + b·t`. */
  mix(a: F, b: F, t: F): F;
  smoothstep(e0: F, e1: F, x: F): F;
  sqrt(a: F): F;
  ge(a: F, b: F): B;
  gt(a: F, b: F): B;
  le(a: F, b: F): B;
  lt(a: F, b: F): B;
  and(a: B, b: B): B;
  or(a: B, b: B): B;
  /** A value worked out once (a shader variable). */
  once(a: F): F;
  /** Run `body` only where `c` holds (a branch in the shader). */
  when(c: B, body: () => void): void;
  /** A variable (`name`: its name in the shader, unique per variable). */
  variable(init: F, name: string): { read(): F; write(v: F): void };
  /** Whether point `p` moved `lo[3]` against normal `n` lies in the box from `lo` to `hi` (xyz). */
  inBox(p: readonly [F, F, F], n: readonly [F, F, F], lo: readonly [F, F, F, F], hi: readonly [F, F, F, F]): B;
}

export type Four<F> = readonly [F, F, F, F];
type Three<F> = readonly [F, F, F];

/** What the steps read: the pixel's view position, the box round the circles, and each slot. */
export interface FadeInputs<F, B> {
  readonly p: Three<F>;
  /** The box (`circleRect`) and whether the view is perspective (1) or not (0). */
  readonly rect: Four<F>;
  readonly perspective: F;
  /** Whether the draw takes any of slot `k`'s bits and the slot is in use. */
  taken(k: number): B;
  /** Slot `k`'s pack: centre, shape, plane, body. */
  slot(k: number): { readonly c: Four<F>; readonly s: Four<F>; readonly pl: Four<F>; readonly body: Four<F> };
  /** Whether the draw is slot `k`'s occluder as a whole, and its fade as one. */
  whole(k: number): B;
  wholeFade(k: number): F;
  /** The largest fade of slot `k`'s boxes the pixel is in ({@link boxSteps}). */
  boxes(k: number): F;
  /** Slot `k`'s thinned cells at the pixel (a voxel world's draw; 0 for any other). */
  cells(k: number): F;
}

/** What one slot's box steps read: the pixel, whether the draw takes box `j` and the box (min xyz and nudge, max xyz and fade). */
export interface BoxInputs<F, B> {
  readonly world: Three<F>;
  readonly normal: Three<F>;
  taken(j: number): B;
  box(j: number): { readonly lo: Four<F>; readonly hi: Four<F> };
}

/**
 * The largest fade of one slot's boxes the draw takes that hold the pixel's point (moved by each box's nudge
 * against its face's normal). In the shader it is one function, built once and called per slot with the slot's
 * boxes as its arguments, so its body reads them with constant indices (a loop over the array cost the mask
 * twice as much on an Iris Xe) and is built once (unrolled per slot, it made every program's build several
 * times slower).
 */
export function boxSteps<F, B>(o: FadeOps<F, B>, i: BoxInputs<F, B>, out: { read(): F; write(v: F): void }): void {
  for (let j = 0; j < SEE_THROUGH_OCCLUDERS; j++) {
    o.when(i.taken(j), () => {
      const { lo, hi } = i.box(j);
      o.when(o.inBox(i.world, i.normal, lo, hi), () => out.write(o.max(out.read(), hi[3])));
    });
  }
}

/** Below this, a view ray runs along the body's axis (a camera straight above): its nearest point is the axis's top. */
const PARALLEL = 1e-4;

/**
 * The fade of a pixel (the largest over the slots the draw takes of circle ×
 * occluder × the subject's fade, where the pixel is above half the subject's
 * height, nearer along its view ray than the body by the depth margin, and
 * no farther past the subject across the ground than the body's radius),
 * handed to `done` for a pixel inside the box round the circles; a pixel
 * outside it (most of the view) is left after four comparisons. The slots
 * are unrolled with constant indices (a dynamic index into the array cost
 * three times as much on an Iris Xe); a slot's circle is worked out only for
 * pixels it may fade, its boxes ({@link boxSteps}) only for those inside
 * the circle, and the depth along the ray only for those an occluder holds.
 *
 * The body's depth along the pixel's ray: the ray's point nearest the body's
 * axis (the line along world up through the centre): the line-line closest
 * point, the axis parameter kept within the circle's reach past the body's
 * ends; a ray along the axis (a camera straight above) meets it at the top.
 *
 * A voxel world's thinned cells were chosen per cell as standing between the
 * eye and the body (`@thirdlight/voxel` see-through-cells.ts), however many
 * layers deep: they take no depth margin, so the wall a subject stands
 * against thins with those nearer the eye. The ground test (the body's
 * radius past its middle along the eye's ground direction, softened as the
 * view turns straight down, `seeThroughPastSubject`) keeps anything behind
 * the subject solid under any pitch, where the ray's nearest point to the
 * axis is held at the circle's reach over the head.
 */
export function fadeSteps<F, B>(o: FadeOps<F, B>, i: FadeInputs<F, B>, done: (fade: F) => void): void {
  const [px, py, pz] = i.p;
  const [rx0, ry0, rx1, ry1] = i.rect;
  const fade = o.variable(o.num(0), 'seeThroughFade');
  const invZ = o.once(o.div(o.num(1), o.min(pz, o.num(NEAR_Z))));
  const k = o.mix(o.num(1), o.neg(invZ), i.perspective);
  const ax = o.mul(px, k);
  const ay = o.mul(py, k);
  o.when(o.and(o.and(o.ge(ax, rx0), o.ge(ay, ry0)), o.and(o.le(ax, rx1), o.le(ay, ry1))), () => {
    // First what each slot would fade the pixel by as an occluder (the cheap tests: above half height, not past the
    // body's farthest reach, inside the circle, then in one of its boxes); the depth along the ray only after, for
    // the slots left: most pixels in a circle are in no occluder.
    const want: { read(): F; write(v: F): void }[] = [];
    const wantCells: { read(): F; write(v: F): void }[] = [];
    let any: B | null = null;
    for (let n = 0; n < SEE_THROUGH_SUBJECTS; n++) {
      const w = o.variable(o.num(0), `seeThroughWant${n}`);
      const wc = o.variable(o.num(0), `seeThroughWantCells${n}`);
      want.push(w);
      wantCells.push(wc);
      o.when(i.taken(n), () => {
        const { c, s, pl, body } = i.slot(n);
        const height = o.add(o.add(o.add(o.mul(pl[0], px), o.mul(pl[1], py)), o.mul(pl[2], pz)), pl[3]);
        const m = o.mix(o.num(1), o.mul(c[2], invZ), c[3]);
        const qx = o.sub(o.mul(px, m), c[0]);
        const qy = o.sub(o.mul(py, m), c[1]);
        const d2 = o.once(o.add(o.mul(qx, qx), o.mul(qy, qy)));
        o.when(o.and(o.and(o.ge(height, o.num(0)), o.le(o.neg(pz), body[2])), o.lt(d2, o.mul(s[1], s[1]))), () => {
          // As an occluder: the draw as a whole, or the boxes its point is in; apart, the world's cells.
          const occ = o.variable(i.boxes(n), `seeThroughOccluder${n}`);
          o.when(i.whole(n), () => occ.write(o.max(occ.read(), i.wholeFade(n))));
          const circle = o.once(o.mul(s[3], o.sub(o.num(1), o.smoothstep(s[0], s[1], o.sqrt(d2)))));
          w.write(o.mul(circle, occ.read()));
          wc.write(o.mul(circle, i.cells(n)));
        });
      });
      const more = o.or(o.gt(w.read(), o.num(0)), o.gt(wc.read(), o.num(0)));
      any = any === null ? more : o.or(any, more);
    }
    o.when(any!, () => {
      // The pixel's view ray: from the eye (perspective) or from its own place on the view plane (orthographic), and
      // how far along it the pixel lies.
      const len = o.once(o.sqrt(o.add(o.add(o.mul(px, px), o.mul(py, py)), o.mul(pz, pz))));
      const flat = o.sub(o.num(1), i.perspective);
      const reach = o.once(o.mix(o.neg(pz), len, i.perspective));
      const dx = o.once(o.mul(o.div(px, len), i.perspective));
      const dy = o.once(o.mul(o.div(py, len), i.perspective));
      const dz = o.once(o.mix(o.num(-1), o.div(pz, len), i.perspective));
      const ox = o.once(o.mul(px, flat));
      const oy = o.once(o.mul(py, flat));
      for (let n = 0; n < SEE_THROUGH_SUBJECTS; n++) {
        const w = want[n]!;
        const wc = wantCells[n]!;
        // A slot that would fade the pixel no more than one already passed needs no depth test (the fade is the largest).
        o.when(o.gt(o.max(w.read(), wc.read()), fade.read()), () => {
          const { c, s, pl, body } = i.slot(n);
          // From the body's centre to the ray's origin; the ray and the axis (world up in view space).
          const wx = o.sub(ox, c[0]);
          const wy = o.sub(oy, c[1]);
          const wz = o.neg(c[2]);
          const b = o.once(o.add(o.add(o.mul(dx, pl[0]), o.mul(dy, pl[1])), o.mul(dz, pl[2])));
          const dd = o.once(o.add(o.add(o.mul(dx, wx), o.mul(dy, wy)), o.mul(dz, wz)));
          const e = o.add(o.add(o.mul(pl[0], wx), o.mul(pl[1], wy)), o.mul(pl[2], wz));
          const det = o.once(o.sub(o.num(1), o.mul(b, b)));
          const along = o.variable(o.mul(o.neg(o.sign(b)), body[0]), `seeThroughAxis${n}`);
          o.when(o.gt(det, o.num(PARALLEL)), () => along.write(o.div(o.sub(e, o.mul(b, dd)), det)));
          // Along the axis line as far as the circle reaches past the body's ends: a ray over the head passes the
          // subject where it crosses the line, not where it is nearest the top of the head.
          const lim = o.add(body[0], s[1]);
          const t = o.min(o.max(along.read(), o.neg(lim)), lim);
          // How far along the ray the body is.
          const bodyAt = o.once(o.sub(o.mul(t, b), dd));
          // How far past the subject's middle the pixel lies along the eye's ground direction (the view direction to
          // the subject with world up taken out), as metres while the view is not near straight down.
          const vx = o.mul(c[0], c[3]);
          const vy = o.mul(c[1], c[3]);
          const vz = o.mix(o.num(-1), c[2], c[3]);
          const vl = o.sqrt(o.add(o.add(o.mul(vx, vx), o.mul(vy, vy)), o.mul(vz, vz)));
          const vu = o.add(o.add(o.mul(vx, pl[0]), o.mul(vy, pl[1])), o.mul(vz, pl[2]));
          const gx = o.sub(vx, o.mul(vu, pl[0]));
          const gy = o.sub(vy, o.mul(vu, pl[1]));
          const gz = o.sub(vz, o.mul(vu, pl[2]));
          const level = o.sqrt(o.add(o.add(o.mul(gx, gx), o.mul(gy, gy)), o.mul(gz, gz)));
          const ahead = o.add(o.add(o.mul(o.sub(px, c[0]), gx), o.mul(o.sub(py, c[1]), gy)), o.mul(o.sub(pz, c[2]), gz));
          const past = o.div(ahead, o.max(level, o.mul(vl, o.num(SEE_THROUGH_LEVEL_FLOOR))));
          o.when(o.le(past, body[3]), () => {
            o.when(o.le(reach, o.sub(bodyAt, body[1])), () => fade.write(o.max(fade.read(), w.read())));
            o.when(o.le(reach, bodyAt), () => fade.write(o.max(fade.read(), wc.read())));
          });
        });
      }
    });
    done(fade.read());
  });
}

/** The steps on numbers. */
const CPU_OPS: FadeOps<number, boolean> = {
  num: (x) => x,
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  neg: (a) => -a,
  min: Math.min,
  max: Math.max,
  sign: Math.sign,
  mix: (a, b, t) => a * (1 - t) + b * t,
  smoothstep: (e0, e1, x) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  },
  sqrt: Math.sqrt,
  ge: (a, b) => a >= b,
  gt: (a, b) => a > b,
  le: (a, b) => a <= b,
  lt: (a, b) => a < b,
  and: (a, b) => a && b,
  or: (a, b) => a || b,
  once: (a) => a,
  when: (c, body) => {
    if (c) body();
  },
  variable: (init) => {
    let v = init;
    return { read: () => v, write: (x) => void (v = x) };
  },
  inBox: (p, n, lo, hi) => {
    for (let a = 0; a < 3; a++) {
      const q = p[a]! - n[a]! * lo[3];
      if (q < lo[a]! || q > hi[a]!) return false;
    }
    return true;
  },
};

/** The steps as shader nodes. */
export const TSL_OPS: FadeOps<N, N> = {
  num: (x) => float(x),
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  mul: (a, b) => a.mul(b),
  div: (a, b) => a.div(b),
  neg: (a) => a.negate(),
  min: (a, b) => min(a, b),
  max: (a, b) => max(a, b),
  sign: (a) => a.sign(),
  mix: (a, b, t) => mix(a, b, t),
  smoothstep: (e0, e1, x) => smoothstep(e0, e1, x),
  sqrt: (a) => a.sqrt(),
  ge: (a, b) => a.greaterThanEqual(b),
  gt: (a, b) => a.greaterThan(b),
  le: (a, b) => a.lessThanEqual(b),
  lt: (a, b) => a.lessThan(b),
  and: (a, b) => a.and(b),
  or: (a, b) => a.or(b),
  once: (a) => a.toVar(),
  when: (c, body) => void If(c, body),
  variable: (init, name) => {
    const v = init.toVar(name);
    return { read: () => v, write: (x) => void v.assign(x) };
  },
  // One vector test (a handful of nodes): the boxes are unrolled for every slot, and node count is build time.
  inBox: (p, n, lo, hi) => {
    const q = vec3(p[0], p[1], p[2]).sub(vec3(n[0], n[1], n[2]).mul(lo[3]));
    return all(q.greaterThanEqual(vec3(lo[0], lo[1], lo[2]))).and(all(q.lessThanEqual(vec3(hi[0], hi[1], hi[2]))));
  },
};

const four = (v: THREE.Vector4): Four<number> => [v.x, v.y, v.z, v.w];

/** What a draw takes beside its bits, for the CPU reference: the pixel's world place and face normal, its whole-draw fades and the slots' boxes. */
export interface SeeThroughDrawInputs {
  /** The pixel's world position and its face's normal toward the camera (only read for boxes). */
  readonly world?: readonly [number, number, number];
  readonly normal?: readonly [number, number, number];
  /** The draw's fade as each slot's occluder as a whole (absent: 1). */
  readonly whole?: readonly number[];
  /** The picture's boxes as packed (`SeeThroughView.packedBoxes`). */
  readonly boxes?: readonly THREE.Vector4[];
  /** The cells, where the picture's slots lie in them, and each slot's cut fade (`SeeThroughView.packedCells`): read by a draw with the cell bit. */
  readonly cells?: { readonly mask: SeeThroughCellMask; readonly first?: number; readonly cutFades: readonly number[] };
}

const ZERO3 = [0, 0, 0] as const;

/**
 * The fade of a pixel at view position `p`: the shader's own steps
 * ({@link fadeSteps}) run on numbers, for the first `count` subjects, with
 * the draw's bits `bits` (bit `k`: slot `k`'s occluder as a whole; then the
 * boxes, {@link seeThroughBoxBit}).
 */
export function seeThroughFadeAt(p: readonly [number, number, number], packs: readonly SubjectPack[], count: number, bits: number, draw: SeeThroughDrawInputs = {}): number {
  if (bits === 0) return 0;
  const perspective = circleRect(packs, count, _rect) ? 1 : 0;
  // A voxel world's draw: each slot's cells at the pixel's point; the cut ones, wherever the pixel is on screen.
  let cut = 0;
  const see: number[] = [];
  if ((bits & (SEE_THROUGH_CELL_BIT | SEE_THROUGH_CUT_CELL_BIT)) !== 0 && draw.cells !== undefined) {
    for (let k = 0; k < count; k++) {
      const [thin, c] = draw.cells.mask.sampleAt((draw.cells.first ?? 0) + k, draw.world ?? ZERO3, draw.normal ?? ZERO3);
      if ((bits & SEE_THROUGH_CELL_BIT) !== 0) see[k] = thin;
      if ((bits & SEE_THROUGH_CUT_CELL_BIT) !== 0) cut = Math.max(cut, c * (draw.cells.cutFades[k] ?? 0));
    }
  }
  let out = cut;
  const box = (k: number, j: number): THREE.Vector4 => draw.boxes?.[(k * SEE_THROUGH_OCCLUDERS + j) * 2] ?? new THREE.Vector4();
  const boxHi = (k: number, j: number): THREE.Vector4 => draw.boxes?.[(k * SEE_THROUGH_OCCLUDERS + j) * 2 + 1] ?? new THREE.Vector4();
  const boxes = (k: number): number => {
    const v = CPU_OPS.variable(0, '');
    boxSteps(CPU_OPS, { world: draw.world ?? ZERO3, normal: draw.normal ?? ZERO3, taken: (j) => (bits & seeThroughBoxBit(k, j)) !== 0, box: (j) => ({ lo: four(box(k, j)), hi: four(boxHi(k, j)) }) }, v);
    return v.read();
  };
  fadeSteps(
    CPU_OPS,
    {
      p,
      rect: four(_rect),
      perspective,
      taken: (k) => (bits & slotBits(k)) !== 0 && k < count,
      slot: (k) => ({ c: four(packs[k]!.centre), s: four(packs[k]!.shape), pl: four(packs[k]!.plane), body: four(packs[k]!.body) }),
      whole: (k) => ((bits >> k) & 1) === 1,
      wholeFade: (k) => draw.whole?.[k] ?? 1,
      boxes,
      cells: (k) => see[k] ?? 0,
    },
    (f) => (out = Math.max(f, cut)),
  );
  return out;
}

/**
 * Whether any point of a sphere (centre in view space, radius) may be faded by one subject: some of it not past
 * the subject's depth reach, above its half-height plane and, projected to the subject's depth, inside its outer
 * circle. Conservative: a sphere reaching the camera plane always may.
 */
export function mayFade(c: THREE.Vector3, r: number, p: SubjectPack): boolean {
  const { centre, shape, plane, body } = p;
  if (shape.w <= 0) return false;
  if (-(c.z + r) > body.z) return false;
  if (plane.x * c.x + plane.y * c.y + plane.z * c.z + plane.w + r < 0) return false;
  if (centre.w === 0) return Math.hypot(c.x - centre.x, c.y - centre.y) < shape.y + r;
  const near = c.z + r;
  if (near >= NEAR_Z) return true;
  // Projected to the subject's depth, the sphere's centre line runs from where its nearest depth puts it to where
  // its farthest does, and no part lies farther from that line than its radius at its nearest depth.
  const kn = centre.z / near;
  const kf = centre.z / (c.z - r);
  const ax = c.x * kf - centre.x;
  const ay = c.y * kf - centre.y;
  const dx = c.x * (kn - kf);
  const dy = c.y * (kn - kf);
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + dx * t, ay + dy * t) < shape.y + r * kn;
}

/**
 * The screen box round every live subject's outer circle, in the coordinates the mask tests a pixel in first:
 * a perspective view's `x / −z, y / −z` (the pixel's view position, its depth clamped as the mask clamps it), an
 * orthographic view's `x, y`. Empty (min past max) when nothing fades. Returns whether the view is perspective.
 */
export function circleRect(packs: readonly SubjectPack[], count: number, out: THREE.Vector4): boolean {
  out.set(Infinity, Infinity, -Infinity, -Infinity);
  let perspective = true;
  for (let i = 0; i < count; i++) {
    const { centre: c, shape } = packs[i]!;
    if (shape.w <= 0) continue;
    perspective = c.w !== 0;
    const k = perspective ? 1 / Math.max(-c.z, -NEAR_Z) : 1;
    const r = shape.y * k;
    out.set(Math.min(out.x, c.x * k - r), Math.min(out.y, c.y * k - r), Math.max(out.z, c.x * k + r), Math.max(out.w, c.y * k + r));
  }
  return perspective;
}
