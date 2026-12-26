/**
 * "Play from here": where a character starts standing for a point of the
 * Scene view. The view's ray finds the nearest surface, drawn or of a voxel
 * world: ground is stood on, and a wall or a ceiling means the floor below
 * it. In a scene with a default plane (a side view) it is the point of the
 * plane itself, from which the character drops. Something new that has to
 * stand is put there too (`spot`).
 *
 * Browser-only (three.js).
 */
import { GridFrame } from '@thirdlight/voxel';
import * as THREE from 'three';
import type { ProjectedEntity } from '../session/projection';
import { decalSurfaceOf } from './decal-tool';
import { aimAtPointer, type SceneQueries } from './scene-queries';
import { structureMet, type SceneVoxels } from './scene-voxels';

type Vec3 = readonly [number, number, number];

/** A surface a ray met: where, its outward direction (a unit vector) and the object it is of (null: not known). */
export interface MetSurface {
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly owner: string | null;
}

/** The first surface a ray meets within `reach` metres (null: none). */
export type SurfaceCast = (origin: Vec3, dir: Vec3, reach: number) => Promise<MetSurface | null>;

/** A surface facing up at least this much (the cosine of its slope) is ground to stand on. */
const GROUND_UP = 0.6;
/** How far out from a wall its floor is looked for (metres): past a character's own half width. */
const FROM_WALL_M = 0.5;
/** How far down a floor is looked for (metres). */
const DOWN_M = 500;
const DOWN: Vec3 = [0, -1, 0];

const along = (o: Vec3, d: Vec3, t: number): Vec3 => [o[0] + d[0] * t, o[1] + d[1] * t, o[2] + d[2] * t];

/** What a character stands on for a look along a ray (null: nothing there). */
export async function groundOnRay(cast: SurfaceCast, origin: Vec3, dir: Vec3, reach: number): Promise<MetSurface | null> {
  const met = await cast(origin, dir, reach);
  return met === null || met.normal[1] >= GROUND_UP ? met : cast(along(met.point, met.normal, FROM_WALL_M), DOWN, DOWN_M);
}

/** What a ray meets in the open voxel worlds and their structure grids (null: nothing, or it starts inside the ground). */
async function landOnRay(voxels: SceneVoxels, synced: ReadonlyMap<string, ProjectedEntity>, origin: Vec3, dir: Vec3, reach: number): Promise<MetSurface | null> {
  const hit = await (voxels.pickHit(new THREE.Vector3(...origin), new THREE.Vector3(...dir), reach) ?? Promise.resolve(null));
  if (hit === null || hit.normal.every((v) => v === 0)) return null;
  const point = along(origin, dir, hit.t);
  const grid = structureMet(voxels, hit);
  if (grid !== undefined) {
    const frame = new GridFrame(grid.place);
    const [x, y, z] = frame.toWorld(...hit.normal);
    return { point, normal: [x - frame.position[0], y - frame.position[1], z - frame.position[2]], owner: grid.id };
  }
  const land = [...synced.values()].find((e) => (e.components['voxelWorld'] as { world?: unknown } | undefined)?.world === hit.world);
  return { point, normal: hit.normal, owner: land?.id ?? null };
}

export interface PlayHereHost {
  readonly camera: THREE.PerspectiveCamera;
  readonly root: () => HTMLElement;
  readonly queries: SceneQueries;
  readonly voxels: () => SceneVoxels;
  readonly synced: ReadonlyMap<string, ProjectedEntity>;
  readonly entityOf: (o: THREE.Object3D) => string | null;
  /** The point the view orbits. */
  readonly focus: () => THREE.Vector3;
  /** Where the pointer is on the page while it is over the view (null: elsewhere). */
  readonly pointer: () => { readonly x: number; readonly y: number } | null;
  /** Why the view shows no place to start at now (the world map, a stage of its own); null: it shows the scene. */
  readonly elsewhere: () => string | null;
}

/** Where a character starts: the point under its feet, the way it faces (degrees about +Y; absent: as its scene has it), and the object it stands on. */
export interface PlayHerePlace {
  readonly position: [number, number, number];
  readonly yaw?: number;
  readonly owner: string | null;
}

/** A scene's default plane: what moves in it stays on it. */
export interface PlayHerePlane {
  readonly axis: 'x' | 'z';
  readonly origin: number;
}

export class PlayHere {
  constructor(private readonly host: PlayHereHost) {}

  /** The place at a point of the page, else under the pointer, else where the view looks; or why there is none. `plane`: the scene's default plane. */
  async find(at: { readonly x: number; readonly y: number } | null, plane?: PlayHerePlane): Promise<PlayHerePlace | { readonly refused: string }> {
    const { camera, elsewhere, focus, pointer } = this.host;
    const away = elsewhere();
    if (away !== null) return { refused: away };
    const pointed = at ?? pointer();
    if (plane !== undefined) {
      const { origin, dir } = this.ray(pointed);
      const k = plane.axis === 'x' ? 0 : 2;
      const t = (plane.origin - origin[k]) / dir[k];
      return Number.isFinite(t) && t > 0 ? { position: [...along(origin, dir, t)] as [number, number, number], owner: null } : { refused: 'the view does not look at the scene\'s plane there' };
    }
    const to = focus();
    const towards = to.clone().sub(camera.position);
    const looks = [{ ...this.ray(null), reach: 2 * towards.length() }];
    if (pointed !== null) looks.unshift({ ...this.ray(pointed), reach: camera.far });
    let met: MetSurface | null = null;
    for (const { origin, dir, reach } of looks) met ??= await groundOnRay(this.cast, origin, dir, reach);
    met ??= await this.cast(to.toArray(), DOWN, DOWN_M);
    if (met === null) return { refused: 'there is nothing to stand on there' };
    return {
      position: [...met.point] as [number, number, number],
      ...(Math.hypot(towards.x, towards.z) > 1e-6 ? { yaw: (Math.atan2(towards.x, towards.z) * 180) / Math.PI } : {}),
      owner: met.owner,
    };
  }

  /**
   * Where something new is put, in whole millimetres: on what the view looks
   * at, on the empty ground (y = 0) there while nothing is built, else at the
   * point the view orbits.
   */
  async spot(plane?: PlayHerePlane): Promise<[number, number, number]> {
    const found = await this.find(null, plane);
    const [x, y, z] = 'position' in found ? found.position : ((plane === undefined ? this.emptyGround() : null) ?? this.host.focus().toArray());
    const whole = (v: number): number => Math.round(v * 1000) / 1000 + 0;
    return [whole(x), whole(y), whole(z)];
  }

  /** Where the middle of the view meets y = 0, not farther than twice as far as what it looks at. */
  private emptyGround(): Vec3 | null {
    const { camera, focus } = this.host;
    const { origin, dir } = this.ray(null);
    const t = -origin[1] / dir[1];
    return t > 0 && t <= 2 * focus().distanceTo(camera.position) ? along(origin, dir, t) : null;
  }

  /** The view's ray through a point of the page (null: through its middle). */
  private ray(at: { readonly x: number; readonly y: number } | null): { origin: Vec3; dir: Vec3 } {
    const rect = this.host.root().getBoundingClientRect();
    const caster = new THREE.Raycaster();
    aimAtPointer(caster, this.host.camera, at?.x ?? rect.left + rect.width / 2, at?.y ?? rect.top + rect.height / 2, rect);
    return { origin: caster.ray.origin.toArray(), dir: caster.ray.direction.toArray() };
  }

  /** The nearest of what is drawn and the voxel worlds' cells. */
  private readonly cast: SurfaceCast = async (origin, dir, reach) => {
    const { entityOf, queries, synced, voxels } = this.host;
    const drawn = decalSurfaceOf(queries.castRay(origin, dir, reach), queries.raycaster.ray, entityOf, () => null);
    const land = await landOnRay(voxels(), synced, origin, dir, reach);
    if (drawn === null || land === null) return drawn ?? land;
    const off = (s: MetSurface): number => Math.hypot(s.point[0] - origin[0], s.point[1] - origin[1], s.point[2] - origin[2]);
    return off(drawn) <= off(land) ? drawn : land;
  };
}
