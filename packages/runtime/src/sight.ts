/**
 * Whether one sees from one point of the world to another: for those who
 * look out for others (`senses.ts`) and for places to hide or to look out
 * from (`nav-system.ts`).
 *
 * What the physics world has in between stops a look, but for what nobody's
 * eyes stop at: people and animals, what a collider says one sees through,
 * what nothing draws, the glass of a voxel world (where light gets through,
 * a look does), and what belongs to one of the two (what they carry, what
 * they sit in).
 */
import { isUnder } from './parent-frame';
import { WHAT_HOLDS, type PhysicsPort3D, type PhysicsVec3 } from './ports';
import { isUndrawnBody, voxelWorldOf } from './voxel-world-host';

/** m: what is so near to the point one looks at is that point: the floor somebody lies on, the wall a picture hangs on. */
const NEXT_TO = 0.02;
/** So many things one sees through can stand one behind the other. */
const THROUGH = 4;

export interface SightHost {
  readonly physics3d: PhysicsPort3D | undefined;
  /** Whether an object's collider says that one sees through it. */
  seenThrough(id: string): boolean;
  parentOf(id: string): string | null | undefined;
  /** Whether light gets so far through a voxel world (null: there is no such world). */
  lit(world: string, from: PhysicsVec3, along: PhysicsVec3, distance: number): boolean | null;
}

export class Sight {
  /** The rays cast so far: who has only so many of them reads it before and after. */
  rays = 0;

  constructor(private readonly host: SightHost) {}

  /** Whether nothing is in the way between two points; `of` and `to`: whose eyes they are, and who is looked at. */
  clear(a: PhysicsVec3, b: PhysicsVec3, of?: string, to?: string): boolean {
    const port = this.host.physics3d;
    if (port?.raycast === undefined) return true;
    const along = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
    const far = Math.hypot(along.x, along.y, along.z) - NEXT_TO;
    if (!(far > 0)) return true;
    this.rays += 1;
    let hit = port.raycast(a, along, far, WHAT_HOLDS);
    if (hit === null) return true;
    // Hardly ever is there something to see through: only then is the ray cast again, past that.
    const past = new Set<string>();
    const worlds = new Map<string, boolean>();
    const through = (id: string): boolean => past.has(id) || this.through(id, a, along, far, worlds, of, to);
    for (let k = 0; hit !== null && k < THROUGH; k += 1) {
      if (!through(hit.entityId)) return false;
      past.add(hit.entityId);
      this.rays += 1;
      hit = port.raycast(a, along, far, { ...WHAT_HOLDS, accept: (id) => !past.has(id) });
    }
    return hit === null;
  }

  private through(id: string, a: PhysicsVec3, along: PhysicsVec3, far: number, worlds: Map<string, boolean>, of?: string, to?: string): boolean {
    const { host } = this;
    const world = voxelWorldOf(id);
    if (world !== null) {
      if (isUndrawnBody(id)) return true;
      let lit = worlds.get(world);
      if (lit === undefined) {
        this.rays += 1;
        lit = host.lit(world, a, along, far) === true;
        worlds.set(world, lit);
      }
      return lit;
    }
    if (host.seenThrough(id)) return true;
    const parentOf = (x: string): string | null | undefined => host.parentOf(x);
    return (of !== undefined && isUnder(id, of, parentOf)) || (to !== undefined && isUnder(id, to, parentOf));
  }
}
