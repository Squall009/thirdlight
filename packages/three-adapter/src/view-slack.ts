/**
 * How far a view may go on before what it was found to see could be another answer.
 *
 * A draw culled inside asks of each of its members whether the view sees it, and a camera that walks or turns is another
 * view on every frame: thousands of members were asked again although nearly none had come near the edge of the picture.
 * What decides is a sphere's distance from the planes of the view, and between two frames that changes by no more than the
 * eye went, and by how far the sphere lies from the eye times how far the planes turned. So the distance left is noted with
 * the answer, and the view counts its way (`CullView.gone`): the answer stands until that is used up.
 *
 * This is exact, unlike a view kept with a band round it (`GuardedView`, view-cull.ts): what the view sees is never more
 * than it sees, so no draw is left in the frame for something beside the picture.
 */
import { FAR_PLANE, PLANES, SphereSide, type CullView } from './view-cull';

/** Shaved off every distance left (m): far more than the rounding of all the sums. */
const SPARE_M = 1e-3;

/** What {@link askView} found: how far the eye may go, the planes turn, and the eye go with the near and far plane moving. */
const left = { way: 0, turn: 0, range: 0 };

/** Whether what `view` counts of its way tells how it moved: one camera, whose picture has a vanishing point. */
const tells = (view: CullView): boolean => view.count === 1 && (view.cameraOf(0) as { isPerspectiveCamera?: boolean } | null)?.isPerspectiveCamera === true;

/** `m`: how far the sphere is from another answer by a plane through the eye, `n`: by one of the others; `far`: how far from the eye. */
function leave(m: number, n: number, far: number): void {
  left.way = (m - SPARE_M) / 2;
  left.range = (n - SPARE_M) / 2;
  left.turn = (Math.min(m, n) - SPARE_M) / (2 * far);
}

/**
 * Where a sphere stands against a view of one camera, how far that is from another answer in `left`. `whole`: Crossing and
 * Inside are two answers (Crossing has no distance: what lies within the sphere is asked itself); else they are one.
 */
function askView(view: CullView, x: number, y: number, z: number, r: number, whole: boolean): SphereSide {
  const { planes: pl, eyes } = view;
  let eye = Infinity;
  let other = Infinity;
  for (let i = 0; i < PLANES; i += 4) {
    const d = pl[i]! * x + pl[i + 1]! * y + pl[i + 2]! * z + pl[i + 3]!;
    if (i < FAR_PLANE) {
      if (d < eye) eye = d;
    } else if (d < other) other = d;
  }
  const dx = x - eyes[0]!, dy = y - eyes[1]!, dz = z - eyes[2]!;
  const far = Math.max(Math.sqrt(dx * dx + dy * dy + dz * dz), 1e-6);
  if (eye < -r || other < -r) {
    // One plane keeps it out: the one it lies farthest beyond.
    if (eye <= other) leave(-r - eye, Infinity, far);
    else leave(Infinity, -r - other, far);
    return SphereSide.Outside;
  }
  const inside = eye >= r && other >= r;
  if (!whole) leave(eye + r, other + r, far);
  else if (inside) leave(eye - r, other - r, far);
  else leave(Infinity, Infinity, far);
  return inside ? SphereSide.Inside : SphereSide.Crossing;
}

/** The distance left of one draw: of all it asked since {@link begin}. */
export class ViewSlack {
  private cuts = -1;
  private way = 0;
  private turned = 0;
  private ranged = 0;
  private told = false;

  /** The draw asks anew, of `view` as it is now. */
  begin(view: CullView): void {
    this.told = tells(view);
    this.cuts = this.told ? view.gone.cuts : -1;
    this.way = this.turned = this.ranged = Infinity;
  }

  /** Where the sphere round several members stands: what lies within one that crosses is asked itself. */
  side(view: CullView, x: number, y: number, z: number, r: number): SphereSide {
    if (!this.told) return view.side(x, y, z, r);
    const side = askView(view, x, y, z, r, true);
    this.note(view);
    return side;
  }

  /** Whether the view sees any of a sphere. */
  sees(view: CullView, x: number, y: number, z: number, r: number): boolean {
    if (!this.told) return view.side(x, y, z, r) !== SphereSide.Outside;
    const side = askView(view, x, y, z, r, false);
    this.note(view);
    return side !== SphereSide.Outside;
  }

  /** Whether every answer since {@link begin} is still that of `view`. */
  holds({ gone }: CullView): boolean {
    return this.cuts === gone.cuts && gone.way < this.way && gone.turned < this.turned && gone.way + gone.ranged < this.ranged;
  }

  private note({ gone }: CullView): void {
    this.way = Math.min(this.way, gone.way + left.way);
    this.turned = Math.min(this.turned, gone.turned + left.turn);
    this.ranged = Math.min(this.ranged, gone.way + gone.ranged + left.range);
  }
}

/** The numbers of a sphere: its centre and radius. */
export const SPHERE_NUMBERS = 4;
/** The limits of one: how far the view may have gone, turned, and gone with its near and far plane moving. */
const LIMITS = 3;

/** Many spheres, each with a distance left of its own, and whether the view sees it. */
export class SeenSpheres {
  /** The spheres (centre and radius, in the world), by their place; a place let go of has no radius. */
  at = new Float64Array(64 * SPHERE_NUMBERS);
  seen = new Uint8Array(64);
  private limits = new Float64Array(64 * LIMITS);
  private readonly free: number[] = [];
  private end = 0;
  private view: CullView | null = null;
  private cuts = -1;
  /** How many were asked in the last {@link look} (diagnostics, tests). */
  asked = 0;

  /** A place for a sphere ({@link put}). */
  take(): number {
    const i = this.free.pop() ?? this.end++;
    if (i >= this.seen.length) this.grow();
    this.seen[i] = 0;
    return i;
  }

  give(i: number): void {
    this.empty(i);
    this.free.push(i);
  }

  /** No sphere is at place `i` until one is {@link put} there. */
  empty(i: number): void {
    this.at[i * SPHERE_NUMBERS + 3] = Number.NaN;
    this.limits[i * LIMITS] = Infinity;
    this.limits[i * LIMITS + 1] = Infinity;
    this.limits[i * LIMITS + 2] = Infinity;
    this.seen[i] = 0;
  }

  /** There are places 0 to `n`, whose owner says itself what is at each (and takes none). */
  reach(n: number): void {
    while (n > this.seen.length) this.grow();
    for (; this.end < n; this.end += 1) this.empty(this.end);
  }

  /** The sphere at place `i` is this one now: it is asked at the next {@link look}. */
  put(i: number, x: number, y: number, z: number, r: number): void {
    const o = i * SPHERE_NUMBERS;
    this.at[o] = x;
    this.at[o + 1] = y;
    this.at[o + 2] = z;
    this.at[o + 3] = r;
    this.limits[i * LIMITS] = -1;
  }

  /** What is at place `from` goes to place `to`, as the view last saw it. */
  move(from: number, to: number): void {
    this.at.copyWithin(to * SPHERE_NUMBERS, from * SPHERE_NUMBERS, (from + 1) * SPHERE_NUMBERS);
    this.limits.copyWithin(to * LIMITS, from * LIMITS, (from + 1) * LIMITS);
    this.seen[to] = this.seen[from]!;
    this.empty(from);
  }

  clear(): void {
    this.free.length = 0;
    this.end = 0;
  }

  /** Bring {@link seen} up to `view`; `turned`: a sphere came into it or left it. */
  look(view: CullView, turned: (i: number) => void): void {
    const { at, seen, limits, end } = this;
    const { gone } = view;
    const { way, turned: angle } = gone;
    const range = way + gone.ranged;
    const told = tells(view);
    // (Each view counts its own way.)
    if (!told || view !== this.view || gone.cuts !== this.cuts) for (let i = 0; i < end; i += 1) limits[i * LIMITS] = -1;
    this.view = view;
    this.cuts = gone.cuts;
    let asked = 0;
    for (let i = 0, l = 0, o = 0; i < end; i += 1, l += LIMITS, o += SPHERE_NUMBERS) {
      if (way < limits[l]! && angle < limits[l + 1]! && range < limits[l + 2]!) continue;
      const x = at[o]!, y = at[o + 1]!, z = at[o + 2]!, r = at[o + 3]!;
      if (!(r >= 0)) continue;
      asked += 1;
      let side: SphereSide;
      if (told) {
        side = askView(view, x, y, z, r, false);
        limits[l] = way + left.way;
        limits[l + 1] = angle + left.turn;
        limits[l + 2] = range + left.range;
      } else side = view.side(x, y, z, r);
      const now = side === SphereSide.Outside ? 0 : 1;
      if (now === seen[i]) continue;
      seen[i] = now;
      turned(i);
    }
    this.asked = asked;
  }

  private grow(): void {
    const n = this.seen.length * 2;
    const at = new Float64Array(n * SPHERE_NUMBERS), seen = new Uint8Array(n), limits = new Float64Array(n * LIMITS);
    at.set(this.at);
    seen.set(this.seen);
    limits.set(this.limits);
    this.at = at;
    this.seen = seen;
    this.limits = limits;
  }
}
