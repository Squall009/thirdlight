/**
 * What of the running game a character may hold: the climb marks of the
 * loaded objects (`climbable`), of the voxel materials, and the edges placed
 * by hand (`ledge`). The rule of what a mark says is the project model's
 * (climb-marks.ts); this keeps the marks of what is loaded and answers for a
 * place on a collider.
 */
import { CLIMB_EDGE_MAX_Y, climbMarkOf, type ClimbMark, type EntityV3, type VoxelMaterialInfo } from '@thirdlight/project-model';
import { rotate3 } from './geometry3';
import { gridBodyId } from './voxel-grid-host';
import { worldTransformOf } from './world-transform';

import type { PhysicsVec3 } from './ports';
import type { TransformState } from './types';
import type { BehaviorVoxelWorld } from './voxel-api';

/** One of the three things a mark says. */
export type ClimbPart = keyof Required<ClimbMark>;
/** What a mark says, in full. */
export type ClimbSaid = Readonly<Required<ClimbMark>>;

/** A direction over the ground (unit). */
export interface GroundDir {
  readonly x: number;
  readonly z: number;
}

/** A placed ledge where its object stands this step (world metres). */
export interface PlacedLedge {
  readonly id: string;
  /** The middle of the edge. */
  readonly at: PhysicsVec3;
  /** Along the edge, to the right of who faces it (unit). */
  readonly along: PhysicsVec3;
  /** Out of what carries it, toward who holds it (across the edge). */
  readonly out: GroundDir;
  readonly half: number;
}

/** What the marks read of the voxel worlds. */
export interface VoxelClimb {
  /** Whether a material of the game says a thing may be done. */
  any(part: ClimbPart): boolean;
  /** The material of the cell of a world a point lies in (null: air, or not loaded). */
  materialAt(world: string, x: number, y: number, z: number): VoxelMaterialInfo | null;
}

/** The voxel worlds as the marks read them: what the build's materials say, and the material at a point of a loaded world. */
export function voxelClimbOf(voxels: { readonly materials: ReadonlyMap<number, VoxelMaterialInfo>; readonly api: { world(id: string): Pick<BehaviorVoxelWorld, 'materialAt'> | null } }): VoxelClimb {
  const said = [...voxels.materials.values()].flatMap((m) => (m.climb === null ? [] : [m.climb]));
  const any = { ledges: said.some((m) => m.ledges), walls: said.some((m) => m.walls), vault: said.some((m) => m.vault) };
  return { any: (part) => any[part], materialAt: (world, x, y, z) => voxels.api.world(world)?.materialAt(x, y, z) ?? null };
}

export interface ClimbMarksHost {
  readonly curr: ReadonlyMap<string, TransformState>;
  parentOf(id: string): string | undefined;
  /** The objects switched off now. */
  inactive(): ReadonlySet<string>;
  readonly voxels?: VoxelClimb;
}

/** A ledge's half length and its place, kept while neither it nor what it hangs under moves. */
interface Line {
  readonly half: number;
  /** The numbers its place was read from: its own transform, then its parents'. */
  readonly from: number[];
  placed: PlacedLedge | null;
}

/** Deeper than any scene nests objects: a parent chain longer than this loops. */
const MAX_DEPTH = 64;
/**
 * How far inside a voxel surface its material is read (m), nearest first. A
 * smooth surface runs up to a cell outside the cells that carry the
 * material, so the nearest solid cell behind it answers.
 */
const INSIDE_M = [0.05, 0.25, 0.5, 0.75] as const;
/** What the ids of a voxel world's bodies start with, before the world's name and a colon (voxel-world-host.ts). */
const VOXEL_BODY = 'voxel:';

export class ClimbMarks {
  private readonly marks = new Map<string, ClimbSaid>();
  private readonly ledges = new Map<string, Line>();
  /** The structure objects by the body their grid's cells collide as. */
  private readonly structures = new Map<string, string>();
  /** Whether a loaded object says a thing may be done (null: asked again after a change). */
  private said: Record<ClimbPart, boolean> | null = null;

  constructor(private readonly host: ClimbMarksHost) {}

  add(e: EntityV3): void {
    const c = e.components as { climbable?: ClimbMark; ledge?: { length: number }; voxelStructure?: { world: string; grid: number } };
    if (c.climbable !== undefined) this.marks.set(e.id, climbMarkOf(c.climbable));
    if (c.ledge !== undefined) this.ledges.set(e.id, { half: c.ledge.length / 2, from: [], placed: null });
    if (c.voxelStructure !== undefined) this.structures.set(gridBodyId(c.voxelStructure.world, c.voxelStructure.grid), e.id);
    this.said = null;
  }

  remove(id: string): void {
    this.marks.delete(id);
    this.ledges.delete(id);
    for (const [body, owner] of this.structures) if (owner === id) this.structures.delete(body);
    this.said = null;
  }

  /** Whether anything in the game says `part` may be done: where nothing does, a character that takes only what is marked looks for nothing. */
  any(part: ClimbPart): boolean {
    if (this.said === null) {
      const all = [...this.marks.values()];
      this.said = { ledges: this.ledges.size > 0 || all.some((m) => m.ledges), walls: all.some((m) => m.walls), vault: all.some((m) => m.vault) };
    }
    return this.said[part] || this.host.voxels?.any(part) === true;
  }

  /**
   * What is said of the surface of collider `id` at a point with the outward
   * normal `n`: by the nearest mark from its object (a structure's, for its
   * grid) up its parents, else by the voxel material behind the surface;
   * null: nothing is said of it.
   */
  of(id: string, p: PhysicsVec3, n: PhysicsVec3): ClimbSaid | null {
    let at: string | undefined = this.structures.get(id) ?? id;
    for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth += 1) {
      const m = this.marks.get(at);
      if (m !== undefined) return m;
      at = this.host.parentOf(at);
    }
    const voxels = this.host.voxels;
    if (voxels === undefined || !id.startsWith(VOXEL_BODY)) return null;
    const world = id.slice(VOXEL_BODY.length, id.indexOf(':', VOXEL_BODY.length));
    for (const d of INSIDE_M) {
      const m = voxels.materialAt(world, p.x - n.x * d, p.y - n.y * d, p.z - n.z * d);
      if (m !== null) return m.climb;
    }
    return null;
  }

  /** The placed ledges that come within `reach` of a point, in load order. */
  ledgesNear(p: PhysicsVec3, reach: number): PlacedLedge[] {
    const out: PlacedLedge[] = [];
    if (this.ledges.size === 0) return out;
    const off = this.host.inactive();
    for (const [id, line] of this.ledges) {
      if (off.has(id) || this.marks.get(id)?.ledges === false) continue;
      const l = this.placed(id, line);
      if (l !== null && Math.hypot(l.at.x - p.x, l.at.y - p.y, l.at.z - p.z) <= l.half + reach) out.push(l);
    }
    return out;
  }

  /** A ledge where its object stands now, or null (its object is not in the game, it runs too steep to move along, or its front points straight up or down). */
  private placed(id: string, line: Line): PlacedLedge | null {
    let n = 0;
    let same = true;
    let at: string | undefined = id;
    for (let depth = 0; at !== undefined && depth < MAX_DEPTH; depth += 1) {
      const t = this.host.curr.get(at);
      if (t === undefined) break;
      for (const part of [t.position, t.rotation, t.scale]) {
        for (let i = 0; i < part.length; i += 1, n += 1) {
          if (line.from[n] === part[i]) continue;
          line.from[n] = part[i]!;
          same = false;
        }
      }
      at = this.host.parentOf(at);
    }
    if (same && line.from.length === n && n > 0) return line.placed;
    line.from.length = n;
    line.placed = null;
    const w = worldTransformOf(id, this.host.curr, (e) => this.host.parentOf(e) ?? null);
    if (w === undefined) return null;
    const along = rotate3(w.rotation, [1, 0, 0]);
    const front = rotate3(w.rotation, [0, 0, 1]);
    const h = Math.hypot(along[0], along[2]);
    if (Math.abs(along[1]) > CLIMB_EDGE_MAX_Y || Math.hypot(front[0], front[2]) < 1e-3) return null;
    // Across the edge over the ground, on the side its front is; upside down, its X runs the other way.
    const k = -along[2] * front[0] + along[0] * front[2] < 0 ? -1 : 1;
    line.placed = {
      id,
      at: { x: w.position[0], y: w.position[1], z: w.position[2] },
      along: { x: along[0] * k, y: along[1] * k, z: along[2] * k },
      out: { x: (-along[2] * k) / h, z: (along[0] * k) / h },
      half: line.half,
    };
    return line.placed;
  }
}
