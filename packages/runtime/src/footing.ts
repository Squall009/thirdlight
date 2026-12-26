/**
 * How far somebody gets who is pushed along the ground: walls hold them and
 * turn them along, they step onto a kerb and down a stair, and they do not go
 * over the edge of what they stand on.
 *
 * It asks the physics world with one ball at knee to hip height for a person
 * and a few along the back of an animal, and with one ray for the ground:
 * enough for a body that is moved a few centimetres a step and stands on its
 * own legs, at a small part of what a player's own sweep costs, since a whole
 * crowd may be pushed at once.
 *
 * It only reads: who is moved, and by how much, is the caller's.
 */
import type { PlanShape } from './plan-shapes';
import { WHAT_HOLDS, WHAT_STANDS, type PhysicsPort3D, type PhysicsVec3 } from './ports';

/** m, and the share of its height: what a body steps onto or over (an adult's knee; a hen's is a hand high). */
const STEP_UP = 0.45;
const STEP_SHARE = 0.4;
/** m: the ground may lie this much lower than its feet; deeper is an edge. */
const STEP_DOWN = 0.5;
/** The steepest ground it is pushed up (the cosine of 50°). */
const STEEPEST = Math.cos((50 * Math.PI) / 180);
/** The balls are this share of its width: it squeezes past a corner it would only brush. */
const ROUND = 0.9;
/** m: it is stopped this far from a wall. */
const SKIN = 0.02;
/** The balls along a long body stand this many of their radii apart, and there are never more than a few. */
const SPACING = 2.4;
const MOST_BALLS = 8;
/** It turns along a wall, and along the next one in a corner. */
const TURNS = 3;
/** A ray that meets a surface flatter than this along its way says little about how near it is (the ball finds it). */
const GRAZING = 0.2;
/** m: shorter ways are none. */
const NOWHERE = 1e-6;
/** A wall stands across a way that leads this straight at it (the cosine of the angle to its way out). */
const ACROSS = 0.7;

/** How far a body got (m), and how much higher or lower the ground is there. */
export interface Went {
  x: number;
  y: number;
  z: number;
}

/** What holds a body: walls and the edge of what it stands on; walls alone (one that is thrown and can fall); nothing (it goes through). */
export type Holds = 'all' | 'walls' | 'nothing';

const stepUp = (s: PlanShape): number => Math.min(STEP_UP, STEP_SHARE * (s.high - s.low));
const DOWN: Readonly<PhysicsVec3> = Object.freeze({ x: 0, y: -1, z: 0 });

export class Footing {
  /** The way out of the wall found last (level, a unit vector). */
  private wallX = 0;
  private wallZ = 0;
  /** Those of the walls that held the body `go` moved last, and whether an edge did. */
  private readonly walls: (readonly [number, number])[] = [];
  private edge = false;
  private readonly from: PhysicsVec3 = { x: 0, y: 0, z: 0 };
  private readonly along: PhysicsVec3 = { x: 0, y: 0, z: 0 };

  /** The physics world (undefined: there is none, and nothing holds anybody). */
  constructor(private readonly port: () => Pick<PhysicsPort3D, 'raycast' | 'castSphere'> | undefined) {}

  /** m: how high a body's feet are over the ground right where it is (null: there is none in reach, it stands in the air). */
  gapUnder(s: PlanShape): number | null {
    const ground = this.groundAt(s, s.x, s.z);
    return ground === null ? null : s.low - ground;
  }

  /**
   * A body wants to go by (dx, dz) along the ground: how far it gets, into
   * `out`. `gap` is how high its feet stand over the ground where it belongs
   * (null: it stands in the air there, so the ground does not matter).
   */
  go(s: PlanShape, gap: number | null, holds: Holds, dx: number, dz: number, out: Went): Went {
    const through = holds === 'nothing';
    this.walls.length = 0;
    this.edge = false;
    out.x = through ? dx : 0;
    out.y = 0;
    out.z = through ? dz : 0;
    let restX = dx;
    let restZ = dz;
    for (let turn = 0; turn < TURNS && !through; turn += 1) {
      const far = Math.hypot(restX, restZ);
      if (far < NOWHERE) break;
      const ux = restX / far;
      const uz = restZ / far;
      const free = this.free(s, s.x + out.x, s.z + out.z, ux, uz, far);
      out.x += ux * free;
      out.z += uz * free;
      if (free >= far) break;
      this.walls.push([this.wallX, this.wallZ]);
      // The rest of the way goes along the wall.
      const into = Math.min(0, ux * this.wallX + uz * this.wallZ);
      restX = (ux - into * this.wallX) * (far - free);
      restZ = (uz - into * this.wallZ) * (far - free);
    }
    if (gap === null) return out;
    const ground = this.groundAt(s, s.x + out.x, s.z + out.z);
    if (ground !== null) out.y = ground + gap - s.low;
    else if (holds === 'all') {
      out.x = out.z = 0;
      this.edge = true;
    }
    return out;
  }

  /** Whether what held the body that `go` moved last stands across the way (x, z) (of any length). */
  heldAcross(x: number, z: number): boolean {
    const far = Math.hypot(x, z);
    return far > 0 && (this.edge || this.walls.some(([wx, wz]) => -(wx * x + wz * z) > ACROSS * far));
  }

  /** Whether no wall stands in the way of going straight by (dx, dz). */
  clear(s: PlanShape, dx: number, dz: number): boolean {
    const far = Math.hypot(dx, dz);
    return far < NOWHERE || this.free(s, s.x, s.z, dx / far, dz / far, far) >= far;
  }

  /** How far along the unit vector (ux, uz), `far` at most, before a wall holds it (its way out is kept in `wallX`, `wallZ`). What is loose does not: they shove it, and it them (`loose-contacts.ts`). */
  private free(s: PlanShape, x: number, z: number, ux: number, uz: number, far: number): number {
    const port = this.port();
    if (port?.castSphere === undefined || port.raycast === undefined) return far;
    const r = s.radius * ROUND;
    const { from, along } = this;
    along.x = ux;
    along.z = uz;
    from.y = s.low + stepUp(s) + r;
    let free = far;
    const met = (distance: number, normal: Readonly<PhysicsVec3>): void => {
      if (distance >= free) return;
      free = Math.max(0, distance);
      const level = Math.hypot(normal.x, normal.z);
      this.wallX = level > 1e-3 ? normal.x / level : -ux;
      this.wallZ = level > 1e-3 ? normal.z / level : -uz;
    };
    const balls = s.half > 0 ? Math.min(MOST_BALLS, 1 + Math.ceil((2 * s.half) / (SPACING * r))) : 1;
    for (let i = 0; i < balls; i += 1) {
      const t = balls === 1 ? 0 : -s.half + (2 * s.half * i) / (balls - 1);
      from.x = x + t * s.ax;
      from.z = z + t * s.az;
      // A ball does not see a wall it already leans on; the ray from its middle does.
      const ray = port.raycast(from, along, far + 2 * r, WHAT_STANDS);
      if (ray !== null) {
        const toward = -(ray.normal.x * ux + ray.normal.z * uz);
        if (toward > GRAZING) met(ray.distance - (r + SKIN) / toward, ray.normal);
      }
      const hit = port.castSphere(from, along, r, free + SKIN, WHAT_STANDS);
      if (hit !== null) met(hit.distance - SKIN, hit.normal);
    }
    return free;
  }

  /** The height of the ground a body can stand on at (x, z), or null: there is none it reaches with a step. */
  private groundAt(s: PlanShape, x: number, z: number): number | null {
    const port = this.port();
    if (port?.raycast === undefined) return null;
    const { from } = this;
    const up = stepUp(s);
    from.x = x;
    from.y = s.low + up;
    from.z = z;
    const hit = port.raycast(from, DOWN, up + STEP_DOWN, WHAT_HOLDS);
    return hit === null || hit.normal.y < STEEPEST ? null : from.y - hit.distance;
  }
}
