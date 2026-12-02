/**
 * What a game observation reads of the voxel worlds while a game runs (`tl_game_observe` section `voxels`): each
 * world's rooms (its enclosed open regions, as `ctx.voxels.regionAt` answers one), the portals on their boundaries
 * (as `portalsOf` answers them, a door prop's state with each), and the paths the game's scripts asked for most
 * recently (as `ctx.voxels.paths` answered them). Read only when an observation asks for it: nothing is kept for it
 * but the last few path answers.
 *
 * The rooms are those the world's regions hold now (the loaded part of the world), nearest the player first; a
 * structure's rooms are the world's regions too (its grid is stamped into them), each naming its structure's grid.
 */
import { VOXEL_SIZE_M, type OpenRegionInfo } from '@thirdlight/voxel';

import { voxelRegionInfo, type VoxelPathAnswer, type VoxelPortalInfo, type VoxelRegionInfo } from './voxel-api';

/** Rooms an observation lists a world (nearest the player first): its bound is the observation's size, not a world's. */
export const OBSERVE_ROOMS_MAX = 32;
/** Path answers an observation lists a world (the newest). */
export const OBSERVE_PATHS_MAX = 8;
/** Waypoints an observation lists a path (its first ones; `pointCount` says how many it had). */
export const OBSERVE_PATH_POINTS_MAX = 64;

/** A path answer as an observation lists it: the answer, its waypoints cut to {@link OBSERVE_PATH_POINTS_MAX}. */
export interface ObservedPath extends Omit<VoxelPathAnswer, 'world'> {
  /** Waypoints the answer had in all (`points` holds at most the first {@link OBSERVE_PATH_POINTS_MAX}). */
  readonly pointCount: number;
}

/** One world in a game observation. */
export interface VoxelWorldObservation {
  readonly world: string;
  /** Rooms the world's regions hold now, all of them. */
  readonly roomCount: number;
  /** The rooms nearest the player (by the gap to their box; without a player, by id), at most {@link OBSERVE_ROOMS_MAX}. */
  readonly rooms: readonly VoxelRegionInfo[];
  /** The portals on those rooms' boundaries, each once. */
  readonly portals: readonly VoxelPortalInfo[];
  /** The newest path answers the game's scripts were given in this world, oldest first. */
  readonly paths: readonly ObservedPath[];
  /** Path and reach queries still waiting to be served. */
  readonly queued: number;
}

/** What the listing reads of a world where it runs. */
export interface ObservedWorld {
  readonly name: string;
  readonly regions: { regionList(): OpenRegionInfo[] } | null;
  /** The structure grid whose box holds a world point (metres; 0: none). */
  gridAt(x: number, y: number, z: number): number;
  portalsOf(id: number): readonly VoxelPortalInfo[];
  readonly pathsQueued: number;
}

/** A world's rooms nearest a point (metres; null: by id) and their portals. */
export function observeRooms(w: ObservedWorld, near: readonly number[] | null): Pick<VoxelWorldObservation, 'roomCount' | 'rooms' | 'portals'> {
  const all = (w.regions?.regionList() ?? []).filter((r) => r.enclosed && r.cells > 0);
  const gap = (r: OpenRegionInfo): number => {
    if (near === null) return 0;
    let d = 0;
    for (let a = 0; a < 3; a++) {
      const lo = r.min[a]! * VOXEL_SIZE_M;
      const hi = (r.max[a]! + 1) * VOXEL_SIZE_M;
      const v = near[a]!;
      const o = v < lo ? lo - v : v > hi ? v - hi : 0;
      d += o * o;
    }
    return d;
  };
  const keyed = all.map((r) => ({ r, d: gap(r) })).sort((a, b) => a.d - b.d || a.r.id - b.r.id).slice(0, OBSERVE_ROOMS_MAX);
  const portals = new Map<number, VoxelPortalInfo>();
  const rooms = keyed.map(({ r }) => {
    for (const p of w.portalsOf(r.id)) if (!portals.has(p.id)) portals.set(p.id, p);
    const mid = [0, 1, 2].map((a) => ((r.min[a]! + r.max[a]! + 1) / 2) * VOXEL_SIZE_M);
    return voxelRegionInfo(r, false, w.gridAt(mid[0]!, mid[1]!, mid[2]!));
  });
  return { roomCount: all.length, rooms, portals: [...portals.values()] };
}

/** The newest path answers by world ({@link OBSERVE_PATHS_MAX} a world), as the game's scripts were given them. */
export class RecentPaths {
  private readonly byWorld = new Map<string, ObservedPath[]>();

  add(a: VoxelPathAnswer): void {
    const { world, points, ...rest } = a;
    let list = this.byWorld.get(world);
    if (list === undefined) this.byWorld.set(world, (list = []));
    list.push(Object.freeze({ ...rest, points: points.slice(0, OBSERVE_PATH_POINTS_MAX), pointCount: points.length }));
    if (list.length > OBSERVE_PATHS_MAX) list.shift();
  }

  of(world: string): readonly ObservedPath[] {
    return this.byWorld.get(world) ?? [];
  }

  /** A new run (or every world gone): what the last one asked is not this one's. */
  clear(): void {
    this.byWorld.clear();
  }
}

/** Every world's observation, in load order. */
export function observeWorlds(worlds: readonly ObservedWorld[], near: readonly number[] | null, paths: RecentPaths): VoxelWorldObservation[] {
  return worlds.map((w) => Object.freeze({ world: w.name, ...observeRooms(w, near), paths: paths.of(w.name), queued: w.pathsQueued }));
}
