/**
 * Upright bodies seen from above. What stands and walks and is bumped into
 * is, on the ground, a line with a round edge all round it (a person's line
 * is a point, which makes a circle; a cow's runs from its shoulders to its
 * rump), and it reaches from one height to another. Whoever meets it is
 * pushed along the ground, never up or down.
 *
 * Pure; the answers go into a record the caller reuses, so a crowd costs no
 * memory a step.
 */

export interface PlanShape {
  /** m, world: the middle of the line. */
  x: number;
  z: number;
  /** Unit vector along the line. */
  ax: number;
  az: number;
  /** m: half the line's length (0: a circle). */
  half: number;
  /** m: the round edge. */
  radius: number;
  /** m, world: from its feet to its head. */
  low: number;
  high: number;
}

/** Where two shapes touch, seen from the first. */
export interface PlanContact {
  /** m: how far they are in each other. */
  depth: number;
  /** Unit vector from the first toward the second. */
  nx: number;
  nz: number;
  /** m, world: the middle of where they overlap. */
  x: number;
  z: number;
}

export const planShape = (): PlanShape => ({ x: 0, z: 0, ax: 0, az: 1, half: 0, radius: 0, low: 0, high: 0 });
export const planContact = (): PlanContact => ({ depth: 0, nx: 0, nz: 1, x: 0, z: 0 });

/** m: two bodies this much in each other's height bump; less is one passing over the other's head. */
const HEIGHT_OVERLAP = 0.1;

/** How far a shape reaches from its middle. */
export const planReach = (s: PlanShape): number => s.half + s.radius;

/** Whether two shapes stand high enough beside each other to bump. */
export const sameHeight = (a: PlanShape, b: PlanShape): boolean => Math.min(a.high, b.high) - Math.max(a.low, b.low) > HEIGHT_OVERLAP;

/** The closest points of two lines (`a`'s first). */
const near = { ax: 0, az: 0, bx: 0, bz: 0 };

/** How far (−half…half) along `s`'s line the point of it nearest to (x, z) is. */
const alongOf = (s: PlanShape, x: number, z: number): number => Math.max(-s.half, Math.min(s.half, (x - s.x) * s.ax + (z - s.z) * s.az));

/** Whether a shape stands over the point (x, z) of the ground. */
export function covers(s: PlanShape, x: number, z: number): boolean {
  const t = alongOf(s, x, z);
  return Math.hypot(x - s.x - t * s.ax, z - s.z - t * s.az) < s.radius;
}

/** The closest points of two lines that do not cross: an end of one of them and the point of the other nearest to it. */
function nearestPoints(a: PlanShape, b: PlanShape): number {
  let best = Infinity;
  const take = (ax: number, az: number, bx: number, bz: number): void => {
    const d = (bx - ax) * (bx - ax) + (bz - az) * (bz - az);
    if (d >= best) return;
    best = d;
    near.ax = ax;
    near.az = az;
    near.bx = bx;
    near.bz = bz;
  };
  for (let side = -1; side <= (a.half > 0 ? 1 : -1); side += 2) {
    const x = a.x + side * a.half * a.ax;
    const z = a.z + side * a.half * a.az;
    const t = alongOf(b, x, z);
    take(x, z, b.x + t * b.ax, b.z + t * b.az);
  }
  for (let side = -1; side <= (b.half > 0 ? 1 : -1); side += 2) {
    const x = b.x + side * b.half * b.ax;
    const z = b.z + side * b.half * b.az;
    const t = alongOf(a, x, z);
    take(a.x + t * a.ax, a.z + t * a.az, x, z);
  }
  return best;
}

/** Whether two lines cross each other. */
function cross(a: PlanShape, b: PlanShape): boolean {
  if (a.half === 0 || b.half === 0) return false;
  const turn = a.ax * b.az - a.az * b.ax;
  if (Math.abs(turn) < 1e-9) return false;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  return Math.abs((dx * b.az - dz * b.ax) / turn) < a.half && Math.abs((dx * a.az - dz * a.ax) / turn) < b.half;
}

/** Whether `a` and `b` are in each other, and where (`out`, only then written). Heights are not looked at (`sameHeight`). */
export function touching(a: PlanShape, b: PlanShape, out: PlanContact): boolean {
  const both = a.radius + b.radius;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const far = both + a.half + b.half;
  if (dx * dx + dz * dz >= far * far) return false;
  const crossed = cross(a, b);
  const d = crossed ? 0 : Math.sqrt(nearestPoints(a, b));
  if (d >= both) return false;
  out.depth = both - d;
  if (d > 1e-6) {
    out.nx = (near.bx - near.ax) / d;
    out.nz = (near.bz - near.az) / d;
    out.x = near.ax + out.nx * (a.radius - out.depth / 2);
    out.z = near.az + out.nz * (a.radius - out.depth / 2);
    return true;
  }
  // One is right in the other: apart from middle to middle, and from the very same middle across the first one's line.
  const middle = Math.hypot(dx, dz);
  out.nx = middle > 1e-6 ? dx / middle : a.az;
  out.nz = middle > 1e-6 ? dz / middle : -a.ax;
  out.x = a.x + dx / 2;
  out.z = a.z + dz / 2;
  return true;
}

/** The way along `other`'s line to the end `s` is nearer to, into `out` (none for somebody round, and right at the middle). */
export function nearerEnd(s: PlanShape, other: PlanShape, out: { x: number; z: number }): void {
  const t = other.half > 0 ? (s.x - other.x) * other.ax + (s.z - other.z) * other.az : 0;
  out.x = other.ax * t;
  out.z = other.az * t;
}

/** Somebody pushed goes off at least this far to the side of the way the push comes. */
const SLIP = (40 * Math.PI) / 180;
const SLIP_COS = Math.cos(SLIP);
const SLIP_SIN = Math.sin(SLIP);

export interface Slip {
  /** Unit vector: the way it goes. */
  x: number;
  z: number;
  /** How far it goes for each metre it has to get out of the way (1 or more). */
  stretch: number;
}

/**
 * The way somebody goes who is pushed along (`nx`, `nz`) by one coming along
 * (`mx`, `mz`, any length): to the side it already is on. Hit square it would
 * be shoved along in front for as long as the other walks; people and animals
 * turn off to the side of whoever comes, and the two pass each other. One hit
 * dead centre goes to the left of the one who comes. Along the side of
 * somebody long (`toX`, `toZ`: the way to their nearer end, `nearerEnd`) it
 * goes round that end, wherever it wants to go: it would come to stand before
 * them otherwise.
 */
export function slipOf(nx: number, nz: number, mx: number, mz: number, out: Slip, toX = 0, toZ = 0): Slip {
  const len = Math.hypot(mx, mz);
  const ux = len > 1e-9 ? mx / len : 0;
  const uz = len > 1e-9 ? mz / len : 0;
  const ahead = ux * nx + uz * nz;
  if (ahead <= SLIP_COS) {
    out.x = nx;
    out.z = nz;
    out.stretch = 1;
    return out;
  }
  const end = ux * toZ - uz * toX;
  const side = (Math.abs(end) > 1e-9 ? end : ux * nz - uz * nx) > 1e-9 ? 1 : -1;
  out.x = ux * SLIP_COS - side * uz * SLIP_SIN;
  out.z = uz * SLIP_COS + side * ux * SLIP_SIN;
  out.stretch = 1 / (out.x * nx + out.z * nz);
  return out;
}
