/**
 * The static bodies of a voxel grid in the runtime's physics port: what its
 * collision ring keeps there of its chunks (voxel collision-ring.ts), a
 * body a derive section, for the world's grid and for a structure's alike.
 *
 * A game's worlds change while they are played, so a body is made again
 * only where what it holds changed. An edit derives every section within the
 * rules' reach again and most of them collide as they did
 * (`collisionStamp`): a hole in a hill costs the sections it cuts, a shot
 * at a wall costs that piece of the wall, not the ground of whole chunks or
 * the whole house.
 *
 * What changed goes to the port as one change of its world
 * ({@link SectionBodies.flush}, once the chunks told of together are in):
 * the bodies of a swap come and go between the same two steps as its draws,
 * nothing is ever seen without either, and however many there are the
 * world's queries are brought up to date once.
 *
 * To a game a chunk's ground is one thing, and so is a house: each body is a
 * piece of it (`StaticColliderSpec3D.partOf`), and a ray, a contact or the
 * ground under a character names the whole.
 */
import { COLLIDER_3D_LIMITS } from '@thirdlight/project-model';
import { chunkOrigin, collisionBodyParts, collisionGeometry, collisionStamp, sectionLocalOrigin, VOXEL_SIZE_M, type ChunkGrid, type CollisionBodies, type CollisionBodySet, type CollisionSource, type GridFrame, type SectionCollision, type StreamEvent } from '@thirdlight/voxel';

import type { ColliderShape3D, PhysicsPort3D, PhysicsVec3, StaticColliderSpec3D } from './ports';

const IDENTITY = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });
/** What the port takes of one mesh: ground past it is cut into several. */
const MESH_LIMITS = Object.freeze({ maxVertices: COLLIDER_3D_LIMITS.meshVertices, maxTriangles: COLLIDER_3D_LIMITS.meshTriangles });

/** What the ids of a voxel world's bodies start with, before the world's name (which holds no colon) and a colon. */
const VOXEL_BODY = 'voxel:';
/** What the id of a body of cells drawn nowhere holds (`voxel:<world>:undrawn:cx,cy,cz`). */
const UNDRAWN_BODY = ':undrawn:';

/** The voxel world a physics collider belongs to (null: it is none of one). */
export function voxelWorldOf(id: string): string | null {
  return id.startsWith(VOXEL_BODY) ? id.slice(VOXEL_BODY.length, id.indexOf(':', VOXEL_BODY.length)) : null;
}

/**
 * Whether a physics collider id is a voxel world's body of cells drawn nowhere (a barrier): a camera looks through
 * it; characters, bodies and scripts' queries still meet it.
 */
export function isUndrawnBody(id: string): boolean {
  return id.startsWith(VOXEL_BODY) && id.includes(UNDRAWN_BODY);
}

/** The physics collider id of a structure's cells: its grid's one in a world. */
export const gridBodyId = (world: string, gridId: number): string => `${VOXEL_BODY}${world}:grid-${gridId}`;

/**
 * Whether this event is the last of the chunks a streamer tells of together, so the bodies made of them go to the port
 * now ({@link SectionBodies.flush}); a collision-only result comes alone.
 */
export const bodiesFollow = (e: StreamEvent): boolean => e.type === 'collision' || (e.type === 'chunk' && e.last === true);

/** A body a section gets: which of its cells it holds, and what it is a piece of. */
interface BodyKind {
  readonly cells: CollisionBodySet;
  /** What a game calls the thing chunk (cx, cy, cz)'s body is a piece of. */
  whole(cx: number, cy: number, cz: number): string;
}

/** What a section has in the port, or will have at the next flush. */
interface SectionBody {
  /** The collision its bodies were made of. */
  readonly stamp: string;
  readonly ids: readonly string[];
  readonly shapes: number;
  /** The geometry handed over and what the physics engine holds for it. */
  readonly bytes: number;
}

/** A grid's bodies in the port and what they took to build (diagnostics). */
export interface VoxelBodyStats {
  readonly bodies: number;
  /** Collider parts of the bodies. */
  readonly shapes: number;
  /** Chunks with a body. */
  readonly chunks: number;
  /** Sections whose bodies were made, and the ms that and the port's changes took in all. */
  readonly builds: number;
  readonly buildMs: number;
}

export class SectionBodies implements CollisionBodies<SectionCollision> {
  private readonly chunks = new Map<number, (SectionBody | null)[]>();
  /** Since the last flush: bodies of the port to take out, and bodies to put in. */
  private readonly gone = new Set<string>();
  private readonly made = new Map<string, StaticColliderSpec3D>();
  private builds = 0;
  private buildMs = 0;

  /** `frame`: where the grid stands (null: its metres are the world's). */
  private constructor(
    private readonly port: PhysicsPort3D,
    private readonly grid: ChunkGrid,
    private readonly frame: GridFrame | null,
    private readonly kinds: readonly BodyKind[],
  ) {}

  /** The world grid's: each chunk's ground is a thing of its own, its cells drawn nowhere another ({@link isUndrawnBody}). */
  static ofWorld(port: PhysicsPort3D, grid: ChunkGrid, world: string): SectionBodies {
    return new SectionBodies(port, grid, null, [
      { cells: 'drawn', whole: (cx, cy, cz) => `${VOXEL_BODY}${world}:${cx},${cy},${cz}` },
      { cells: 'undrawn', whole: (cx, cy, cz) => `${VOXEL_BODY}${world}${UNDRAWN_BODY}${cx},${cy},${cz}` },
    ]);
  }

  /** A structure grid's: all of it is the one thing `name` ({@link gridBodyId}), standing where its frame puts it. */
  static ofStructure(port: PhysicsPort3D, grid: ChunkGrid, frame: GridFrame, name: string): SectionBodies {
    return new SectionBodies(port, grid, frame, [{ cells: 'all', whole: () => name }]);
  }

  set(key: number, cx: number, cy: number, cz: number, source: SectionCollision): number {
    const t0 = performance.now();
    const held = this.chunks.get(key) ?? [];
    let bytes = 0;
    const now = source.map((s, section) => {
      const was = held[section] ?? null;
      const stamp = s === null ? null : collisionStamp(s);
      if (was !== null && was.stamp === stamp) {
        bytes += was.bytes;
        return was;
      }
      if (was !== null) this.takeOut(was);
      if (s === null || stamp === null) return null;
      const body = this.make(cx, cy, cz, section, s, stamp);
      bytes += body.bytes;
      return body;
    });
    if (bytes > 0) this.chunks.set(key, now);
    else this.chunks.delete(key);
    this.buildMs += performance.now() - t0;
    return bytes;
  }

  remove(key: number): void {
    for (const b of this.chunks.get(key) ?? []) if (b !== null) this.takeOut(b);
    this.chunks.delete(key);
  }

  flush(): void {
    if (this.gone.size === 0 && this.made.size === 0) return;
    const t0 = performance.now();
    const gone = [...this.gone];
    const specs = [...this.made.values()];
    this.gone.clear();
    this.made.clear();
    if (this.port.replaceStaticColliders !== undefined) this.port.replaceStaticColliders(gone, specs);
    else {
      if (gone.length > 0) this.port.removeStaticColliders!(gone);
      if (specs.length > 0) this.port.addStaticColliders!(specs);
    }
    this.buildMs += performance.now() - t0;
  }

  /** Every body out of the port (the world unloads). */
  clear(): void {
    for (const key of [...this.chunks.keys()]) this.remove(key);
    this.flush();
  }

  stats(): VoxelBodyStats {
    let bodies = 0;
    let shapes = 0;
    for (const list of this.chunks.values()) for (const b of list) {
      bodies += b?.ids.length ?? 0;
      shapes += b?.shapes ?? 0;
    }
    return { bodies, shapes, chunks: this.chunks.size, builds: this.builds, buildMs: this.buildMs };
  }

  private takeOut(b: SectionBody): void {
    // One made since the last flush never reached the port.
    for (const id of b.ids) if (!this.made.delete(id)) this.gone.add(id);
  }

  /** A section's bodies, to go into the port at the next flush. */
  private make(cx: number, cy: number, cz: number, section: number, source: CollisionSource, stamp: string): SectionBody {
    const geo = collisionGeometry(source, MESH_LIMITS);
    const o = sectionLocalOrigin(this.grid.edge, source.edge, section);
    const corner: PhysicsVec3 = { x: (chunkOrigin(this.grid, cx) + o[0]) * VOXEL_SIZE_M, y: (chunkOrigin(this.grid, cy) + o[1]) * VOXEL_SIZE_M, z: (chunkOrigin(this.grid, cz) + o[2]) * VOXEL_SIZE_M };
    const ids: string[] = [];
    let shapes = 0;
    let bytes = 0;
    for (const kind of this.kinds) {
      const parts = collisionBodyParts(geo, kind.cells);
      if (parts.length === 0) continue;
      const whole = kind.whole(cx, cy, cz);
      const id = `${whole}/${cx},${cy},${cz}/${section}`;
      const placed = this.placed(corner, parts);
      this.made.set(id, { entityId: id, partOf: whole, ...placed });
      ids.push(id);
      shapes += parts.length;
      bytes += this.port.staticBodyBytes?.(placed.shape) ?? 0;
    }
    if (ids.length === 0) return { stamp, ids, shapes, bytes };
    this.builds++;
    return { stamp, ids, shapes, bytes: bytes + geo.bytes };
  }

  /**
   * A body of `parts` (metres from the section's corner) where it stands: the world's at that corner; a structure's
   * where the structure stands, turned with it, its parts placed from the structure's cell 0.
   */
  private placed(corner: PhysicsVec3, parts: ReturnType<typeof collisionBodyParts>): Pick<StaticColliderSpec3D, 'position' | 'rotation'> & { readonly shape: ColliderShape3D } {
    const f = this.frame;
    const own = f === null ? parts : parts.map((p) => ({ ...p, position: { x: p.position.x + corner.x, y: p.position.y + corner.y, z: p.position.z + corner.z } }));
    // The port reads the typed arrays element by element; the runtime's shape lists them as plain lists.
    const shape = { type: 'compound', parts: own } as unknown as ColliderShape3D;
    if (f === null) return { shape, position: corner, rotation: IDENTITY };
    return { shape, position: { x: f.position[0], y: f.position[1], z: f.position[2] }, rotation: f.quaternion() };
  }
}
