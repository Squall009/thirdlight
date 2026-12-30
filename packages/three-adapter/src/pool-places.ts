/**
 * Where in the occlusion pools a draw's copies and its places are: a copy is stored once (its matrix and sphere, most
 * of the pools' bytes), while a list and a state hold a place for it in every draw that may list it, so the two are
 * allocated apart. `grown` is told after every range asked for: the pools are then made as large as the allocators say.
 */
import { LARGE_SCENE_COPIES, largeScenePools } from './occlusion-instances-rule';
import { RangeAllocator } from './range-allocator';

/** A draw's first copy and its first place (-1: none). */
export interface PoolRoom {
  copies: number;
  base: number;
}

export class PoolPlaces {
  readonly copies: RangeAllocator;
  readonly places: RangeAllocator;

  constructor(
    initial: number,
    private readonly grown: () => void,
  ) {
    this.copies = new RangeAllocator(initial);
    this.places = new RangeAllocator(initial);
  }

  /** A range of `n` copies (-1: not within the device's binding limit). */
  takeCopies(n: number): number {
    const at = this.copies.alloc(n);
    this.grown();
    return at;
  }

  /** A range of `n` places of lists and state (-1 as {@link takeCopies}). */
  takePlaces(n: number): number {
    const at = this.places.alloc(n);
    this.grown();
    return at;
  }

  /** `n` copies and as many places for a draw's own (false: not both within the limit, and none taken). */
  take(room: PoolRoom, n: number): boolean {
    room.copies = this.takeCopies(n);
    room.base = room.copies < 0 ? -1 : this.takePlaces(n);
    if (room.base >= 0) return true;
    this.give(room, n);
    return false;
  }

  give(room: PoolRoom, n: number): void {
    if (room.copies >= 0) this.copies.release(room.copies, n);
    if (room.base >= 0) this.places.release(room.base, n);
    room.copies = -1;
    room.base = -1;
  }

  /** As much room again as is in use ({@link RangeAllocator.spare}). */
  spare(): void {
    this.copies.spare();
    this.places.spare();
    this.grown();
  }

  /** Room made at once for what is about to be asked. */
  reserve(copies: number, places: number): void {
    this.copies.reserve(copies);
    this.places.reserve(places);
    this.grown();
  }

  /** Both as large as this, in one growth ({@link RangeAllocator.reach}). */
  reach(copies: number, places: number): void {
    this.copies.reach(copies);
    this.places.reach(places);
    this.grown();
  }
}

/** When a scene has proven large, and the room it goes on to need ({@link largeScenePools}): said once. */
export class LargeSceneRoom {
  private said = false;

  /** `gameBytes`: the graphics memory a game may take on this machine (null: not known). */
  constructor(private readonly gameBytes: () => number | null) {}

  /** What pools that hold `copies` and `places` are to hold in one step (null: they grow as they fill). */
  due(copies: number, places: number): { copies: number; places: number } | null {
    if (this.said || (copies < LARGE_SCENE_COPIES && places < LARGE_SCENE_COPIES * 2)) return null;
    const bytes = this.gameBytes();
    if (bytes === null) return null;
    this.said = true;
    return largeScenePools(bytes);
  }
}
