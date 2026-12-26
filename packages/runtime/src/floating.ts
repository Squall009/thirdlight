/**
 * The loose bodies in the voxel worlds' fluids: what the physics port asks
 * about the fluid round a body before each step (`FluidAt3D`), answered from
 * the reading `ctx.water` gives, so a crate floats on the waves a script
 * reads and the page draws.
 *
 * - **The surface** is the one at the body's middle. A raft or a log lies
 *   across the waves instead of on the side of one: for a body that reaches
 *   further than {@link WIDE_M} it is the plane through the surface at four
 *   points round its middle, where all of them are over a fluid.
 * - **How fast it rises** is its height at the body against the last step's: a
 *   body that drifts down a river's steps follows them. A jump (over the lip
 *   of a fall, water let into a lock) counts as {@link RISE_MAX_MS} at most.
 * - **How thick it is** follows from how quickly it spreads against water (a
 *   material's flow rate): lava holds back what water lets through.
 * - **Going in and coming out** are fluid events like everybody's, by the
 *   body's lowest point under the surface it rides; the speed is the one it
 *   met the surface with, before the fluid slowed it (what a splash is made by).
 *
 * Pure simulation state, read in the order the port asks (by id), so a replay
 * reads the same. Nothing is saved: a body put into a fluid by a loaded save
 * goes into it at the first step.
 */
import type { PhysicsVec3 } from './ports';
import type { FluidAt3D, FluidRound3D } from './ports-bodies';
import type { WaterAt } from './water-api';

/** m over a body's lowest point its fluid is looked for from, where its middle is higher: the look goes 4 m down. */
const LOOK_FROM_M = 3.5;
/** m: a body that reaches further from its middle than this lies across the waves. */
export const WIDE_M = 1;
/** The share of its reach at which the surface round a wide body is read: a square raft lies on the plane through those four points as on all of the surface under it. */
const WIDE_AT = 1 / Math.sqrt(3);
/** m/s. */
export const RISE_MAX_MS = 5;
/** The least a fluid spreads against water, as far as a body feels it. */
const FLOW_RATE_MIN = 0.01;

export interface FloatingSource {
  /** Whether a world is loaded that may hold a fluid. */
  any(): boolean;
  /** The fluid at a point (`ctx.water.at`). */
  at(x: number, y: number, z: number): WaterAt | null;
  /** How quickly a fluid spreads, against water. */
  flowRateOf(material: number): number;
  /** How far down its waves stir a fluid (m). */
  stirsOf(material: number): number;
  /** A body with its lowest point at (x, low, z), the fluid there and the height of the surface it rides: the events it makes. */
  seen(id: string, at: WaterAt | null, surfaceY: number, x: number, low: number, z: number, speed: () => number, stepIndex: number): void;
  /** One is no loose body any more. */
  ashore(id: string): void;
}

/** A body the fluid was looked up for in the last step, and was there: its surface over the body's middle, how deep that is under it (m), and where the fluid goes (m/s). */
export interface Adrift {
  readonly id: string;
  readonly surfaceY: number;
  readonly depth: number;
  readonly flow: readonly number[];
}

/** What is kept of a body in a fluid from one step to the next. */
interface Afloat {
  surfaceY: number;
  /** m: how much of that is waves. */
  waves: number;
  material: number;
  step: number;
  /** m/s: how fast it went up or down as it met the surface. */
  met: number;
}

export class Floating {
  private readonly bodies = new Map<string, Afloat>();
  /** Those of the last step, in the order the port asked: all that move, and now and then one that lies still. */
  readonly adrift: Adrift[] = [];
  private stepIndex = 0;
  private hz = 60;
  private speedOf: (id: string) => number = () => 0;

  constructor(private readonly src: FloatingSource) {}

  /** The fluids as the port asks about them in the step about to run (null: there are none). `speedOf`: how fast a body goes up or down now (m/s). */
  before(stepIndex: number, hz: number, speedOf: (id: string) => number): FluidAt3D | null {
    this.adrift.length = 0;
    if (!this.src.any()) {
      this.bodies.clear();
      return null;
    }
    this.stepIndex = stepIndex;
    this.hz = hz;
    this.speedOf = speedOf;
    return this.round;
  }

  private readonly round: FluidAt3D = (id, middle, low, reach) => {
    const from = Math.min(middle.y, low + LOOK_FROM_M);
    const a = this.src.at(middle.x, from, middle.z);
    const s = a !== null && reach > WIDE_M ? this.across(a, middle, from, reach * WIDE_AT) : a;
    const over = a === null || s === null || Math.max(a.surfaceY, s.surfaceY) <= low;
    const last = this.bodies.get(id);
    if (!over && last === undefined) this.bodies.set(id, { surfaceY: a.surfaceY, waves: 0, material: a.material, step: -1, met: this.speedOf(id) });
    this.src.seen(id, a, s?.surfaceY ?? low, middle.x, low, middle.z, () => this.bodies.get(id)?.met ?? this.speedOf(id), this.stepIndex);
    if (over) {
      this.bodies.delete(id);
      return null;
    }
    const kept = this.bodies.get(id)!;
    const known = kept.step === this.stepIndex - 1 && kept.material === a.material;
    const waves = s.surfaceY - s.stillY;
    const rate = (m: number): number => (known ? Math.max(-RISE_MAX_MS, Math.min(RISE_MAX_MS, m * this.hz)) : 0);
    const rise = rate(s.surfaceY - kept.surfaceY);
    const heave = rate(waves - kept.waves);
    kept.surfaceY = s.surfaceY;
    kept.waves = waves;
    kept.material = a.material;
    kept.step = this.stepIndex;
    this.adrift.push({ id, surfaceY: s.surfaceY, depth: s.surfaceY - middle.y, flow: a.flow });
    const [nx, ny, nz] = s.normal;
    const [fx, fy, fz] = a.flow;
    return { surfaceY: s.surfaceY, normal: { x: nx, y: ny, z: nz }, flow: { x: fx, y: fy, z: fz }, rise, heave, stirs: this.src.stirsOf(a.material), density: a.density, thickness: 1 / Math.max(FLOW_RATE_MIN, this.src.flowRateOf(a.material)) } satisfies FluidRound3D;
  };

  /** The plane through the surface at `d` m to each side of the middle (one of them over no fluid: the surface at the middle). */
  private across(a: WaterAt, middle: Readonly<PhysicsVec3>, y: number, d: number): Pick<WaterAt, 'surfaceY' | 'stillY' | 'normal'> {
    const [east, west, south, north] = [this.src.at(middle.x + d, y, middle.z), this.src.at(middle.x - d, y, middle.z), this.src.at(middle.x, y, middle.z + d), this.src.at(middle.x, y, middle.z - d)];
    if (east === null || west === null || south === null || north === null) return a;
    const nx = (west.surfaceY - east.surfaceY) / (2 * d);
    const nz = (north.surfaceY - south.surfaceY) / (2 * d);
    const l = Math.hypot(nx, 1, nz);
    return { surfaceY: (east.surfaceY + west.surfaceY + south.surfaceY + north.surfaceY) / 4, stillY: (east.stillY + west.stillY + south.stillY + north.stillY) / 4, normal: [nx / l, 1 / l, nz / l] };
  }

  /** One is no loose body any more. */
  forget(id: string): void {
    this.bodies.delete(id);
    const i = this.adrift.findIndex((a) => a.id === id);
    if (i >= 0) this.adrift.splice(i, 1);
    this.src.ashore(id);
  }

  /** A new run: no body has met a fluid yet. */
  reset(): void {
    this.bodies.clear();
    this.adrift.length = 0;
  }
}
