/**
 * The ledge climb of the free controller (`ledgeClimb`): pushed into a wall
 * whose walkable top is higher than a step and at most its ledge height over
 * its feet, a character goes up alongside the wall and then onto the top, in
 * a fixed time; the same takes it out of the water onto a bank. Its hands
 * hold it on the way, and it is set down where it stands afterwards: its
 * height rises and settles, it never trembles.
 *
 * What it hangs from, climbs along and jumps over is `character-parkour.ts`.
 */
import type { Character3DQueries } from './types';
import type { PhysicsVec3 } from './ports';

/** How far over the top the feet pass its edge beyond twice the skin (m). */
const OVER_TOP_M = 0.01;
/** The share of the time the way up takes; the rest is the way onto the top. */
const RISE_SHARE = 0.6;
/** How far over the highest ledge the look down for its top starts, and the lowest a ledge is (m). */
const MARGIN_M = 0.05;

export interface LedgeClimber {
  readonly id: string;
  readonly radius: number;
  readonly offset: PhysicsVec3;
  /** From its origin down to its capsule's lowest point (m). */
  readonly feetBelowOrigin: number;
  readonly skin: number;
  readonly stepHeight: number;
  /** The least upward part of the normal of a top it walks on. */
  readonly climbCos: number;
  /** How many steps a climb takes. */
  readonly steps: number;
}

interface Climb {
  /** Its origin at the start, at the top of the rise, and where it is set down. */
  readonly from: PhysicsVec3;
  readonly top: PhysicsVec3;
  readonly to: PhysicsVec3;
  step: number;
}

export class LedgeClimb {
  private climb: Climb | null = null;
  private readonly steps: number;
  private readonly riseSteps: number;

  constructor(
    private readonly c: LedgeClimber,
    private readonly queries: Character3DQueries | undefined,
  ) {
    this.steps = Math.max(2, c.steps);
    this.riseSteps = Math.max(1, Math.round(this.steps * RISE_SHARE));
  }

  /** Whether it is on its way up a ledge. */
  get climbing(): boolean {
    return this.climb !== null;
  }

  stop(): void {
    this.climb = null;
  }

  /** From `o`, up the ledge in `dir` (unit, over the ground) whose top is at most `maxHeight` over its feet: this step's move; null: there is none it can climb. */
  start(o: PhysicsVec3, dir: { readonly x: number; readonly z: number }, maxHeight: number): PhysicsVec3 | null {
    this.climb = this.find(o, dir, maxHeight);
    return this.next(o);
  }

  /** This step's move on its way up a ledge from where it is (`o`); null: it is not on one. */
  next(o: PhysicsVec3): PhysicsVec3 | null {
    const c = this.climb;
    if (c === null) return null;
    c.step += 1;
    if (c.step >= this.steps) this.climb = null;
    const rises = c.step <= this.riseSteps;
    const a = rises ? c.from : c.top;
    const b = rises ? c.top : c.to;
    const f = rises ? c.step / this.riseSteps : (c.step - this.riseSteps) / (this.steps - this.riseSteps);
    return { x: a.x + (b.x - a.x) * f - o.x, y: a.y + (b.y - a.y) * f - o.y, z: a.z + (b.z - a.z) * f - o.z };
  }

  private find(o: PhysicsVec3, dir: { readonly x: number; readonly z: number }, maxHeight: number): Climb | null {
    const { queries } = this;
    if (queries === undefined) return null;
    const { id, radius, offset, skin } = this.c;
    const feetY = o.y - this.c.feetBelowOrigin;
    // Probe where the capsule would stand on the ledge: one capsule width ahead of its centre.
    const reach = 2 * radius + skin;
    const px = o.x + offset.x + dir.x * reach;
    const pz = o.z + offset.z + dir.z * reach;
    const startY = feetY + maxHeight + MARGIN_M;
    // The top under the capsule's centre and under its front edge, the higher one standing: a rounded bank
    // (soft natural ground) still rises past the centre, and a lift measured there alone leaves the capsule in it.
    let hit = queries.raycast({ x: px, y: startY, z: pz }, { x: 0, y: -1, z: 0 }, maxHeight + MARGIN_M);
    if (hit === null) return null;
    const front = queries.raycast({ x: px + dir.x * radius, y: startY, z: pz + dir.z * radius }, { x: 0, y: -1, z: 0 }, maxHeight + MARGIN_M);
    if (front !== null && front.distance < hit.distance) hit = front;
    const h = startY - hit.distance - feetY;
    // Above what a plain step (or the snap) handles, at most the ledge height, and a walkable top.
    if (!(h > Math.max(this.c.stepHeight, MARGIN_M)) || h > maxHeight || hit.distance <= 1e-6) return null;
    if (!(hit.normal.y >= this.c.climbCos - 1e-6)) return null;
    const lift = h + 2 * skin + OVER_TOP_M;
    const top = { x: o.x, y: o.y + lift, z: o.z };
    const over = { x: o.x + dir.x * reach, y: o.y + lift, z: o.z + dir.z * reach };
    // Room to rise alongside the wall, and for the whole capsule on top.
    const rise = queries.clearance(top, id);
    if (rise === null || rise.reason === 'blocked') return null;
    const land = queries.clearance(over, id);
    if (land === null || !land.ok) return null;
    return { from: o, top, to: { ...over, y: o.y + h + skin }, step: 0 };
  }
}
