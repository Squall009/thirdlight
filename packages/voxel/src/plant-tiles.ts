/**
 * A voxel world's large plants by tile: the tile grid the plant lists are
 * made and served in (squares of {@link PLANT_TILE_M} across the ground),
 * and a reader that keeps the tiles within a reach of a point read and lets
 * go of those that leave it, so a page holds the plants round its camera,
 * never a large world's whole forest.
 *
 * The reader asks its `read` for the tiles that came within the reach (one
 * call for all of them), hands each answered tile to its sink, and hands an
 * empty list for a tile that left (its rows go). A tile is held by the one
 * tile hold rule ({@link tileHeld}): read once it is within the reach and a
 * margin, let go only past the reach and twice the margin. A change that names tiles (the change feed's `plantTiles`) reads
 * again only those the reader holds; the others are read as they come within
 * reach. An answer that comes after its tile left, or after a newer read of
 * it began, is dropped.
 *
 * Pure: no I/O; the read is injected.
 */
import type { ShippedPlant } from './shipped-world';

/** The side of a plant list's tile, in metres (a region file's footprint at the default 512 cells). */
export const PLANT_TILE_M = 256;

/** How far past the reach a tile is read ahead (m); it is let go past the reach and twice this. */
export const PLANT_TILE_MARGIN_M = 32;

/** The tile a world point (x, z) lies in. */
export function plantTileOf(x: number, z: number): [number, number] {
  return [Math.floor(x / PLANT_TILE_M), Math.floor(z / PLANT_TILE_M)];
}

/** A tile's key (`tx,tz`). */
export const plantTileKey = (t: readonly [number, number]): string => `${t[0]},${t[1]}`;

const PLANT_TILE_KEY_BIAS = 1 << 20;
const PLANT_TILE_KEY_STRIDE = 1 << 21;

/** Packed numeric key for a tile coordinate (`tx, tz` within ±2²⁰). */
export const plantTileKeyInt = (tx: number, tz: number): number =>
  (tx + PLANT_TILE_KEY_BIAS) * PLANT_TILE_KEY_STRIDE + (tz + PLANT_TILE_KEY_BIAS);

/** Squared distance (m²) across the ground from `(x, z)` to the nearest point of tile `(tx, tz)` (0 inside it). */
export function plantTileDistanceSq(tx: number, tz: number, x: number, z: number): number {
  const x0 = tx * PLANT_TILE_M;
  const z0 = tz * PLANT_TILE_M;
  const dx = x0 > x ? x0 - x : x > x0 + PLANT_TILE_M ? x - (x0 + PLANT_TILE_M) : 0;
  const dz = z0 > z ? z0 - z : z > z0 + PLANT_TILE_M ? z - (z0 + PLANT_TILE_M) : 0;
  return dx * dx + dz * dz;
}

/** The distance (m) across the ground from (x, z) to the nearest point of a tile's square (0 inside it). */
export function plantTileDistance(tile: readonly [number, number], x: number, z: number): number {
  return Math.sqrt(plantTileDistanceSq(tile[0], tile[1], x, z));
}

/**
 * How far (m) across the ground a thing loaded by tile is held at `reach`: read once a tile of it comes within the
 * reach and {@link PLANT_TILE_MARGIN_M}, kept (`wasHeld`) until all its tiles are past the reach and twice the margin, so
 * a point standing at a tile's edge does not read it again and again. Null or a reach below 0: not held.
 */
export function tileHoldReach(reach: number | null, wasHeld: boolean): number | null {
  if (reach === null || !(reach >= 0)) return null;
  return reach + (wasHeld ? 2 : 1) * PLANT_TILE_MARGIN_M;
}

/**
 * Whether a thing on `tiles` (one tile or several) is held seen from (x, z) with `reach`: the one hold rule of
 * everything loaded by tile ({@link tileHoldReach}).
 */
export function tileHeld(tiles: Iterable<readonly [number, number]>, x: number, z: number, reach: number | null, wasHeld: boolean): boolean {
  const within = tileHoldReach(reach, wasHeld);
  if (within === null) return false;
  const limitSq = within * within;
  for (const t of tiles) if (plantTileDistanceSq(t[0], t[1], x, z) <= limitSq) return true;
  return false;
}

/** Visit every tile `(tx, tz)` whose square lies within `reach` metres of `(x, z)` across the ground, z then x. */
export function forEachPlantTileWithin(x: number, z: number, reach: number, visit: (tx: number, tz: number) => void): void {
  if (!(reach >= 0)) return;
  const reachSq = reach * reach;
  const [ax, az] = plantTileOf(x - reach, z - reach);
  const [bx, bz] = plantTileOf(x + reach, z + reach);
  for (let tz = az; tz <= bz; tz++) {
    const z0 = tz * PLANT_TILE_M;
    const dz = z0 > z ? z0 - z : z > z0 + PLANT_TILE_M ? z - (z0 + PLANT_TILE_M) : 0;
    const dzSq = dz * dz;
    for (let tx = ax; tx <= bx; tx++) {
      const x0 = tx * PLANT_TILE_M;
      const dx = x0 > x ? x0 - x : x > x0 + PLANT_TILE_M ? x - (x0 + PLANT_TILE_M) : 0;
      if (dx * dx + dzSq <= reachSq) visit(tx, tz);
    }
  }
}

/** The tiles whose squares lie within `reach` metres of (x, z) across the ground, z then x. */
export function plantTilesWithin(x: number, z: number, reach: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  forEachPlantTileWithin(x, z, reach, (tx, tz) => out.push([tx, tz]));
  return out;
}

/** One tile's plants as a page draws them (an empty list: none there). */
export interface PlantTileDraw {
  readonly tile: readonly [number, number];
  readonly plants: readonly ShippedPlant[];
}

/** Reads some tiles of a world (each asked answered; a tile with none an empty list). */
export type PlantTilesRead = (world: string, tiles: ReadonlyArray<readonly [number, number]>) => Promise<readonly PlantTileDraw[]>;

/** Where the read tiles go (the adapter's plants, `VoxelPlants.setTiles`). */
export interface PlantTileSink {
  setTiles(world: string, tiles: Iterable<PlantTileDraw>): void;
}

interface HeldTile {
  readonly tile: readonly [number, number];
  /** The read whose answer this tile takes (a newer one makes older answers stale). */
  seq: number;
}

export class PlantTileReader {
  /** Each world's tiles read or being read, by key. */
  private readonly worlds = new Map<string, Map<string, HeldTile>>();
  private seq = 0;

  constructor(
    private readonly read: PlantTilesRead,
    private readonly sink: PlantTileSink,
    private readonly failed: (world: string, e: unknown) => void = () => undefined,
  ) {}

  /**
   * Where a world is seen from (x, z, world metres, of each eye) and its plants' reach there (m; null: nothing of it
   * drawn): the tiles that came within reach of any are read, those that left all of them are let go.
   */
  focus(world: string, seenFrom: readonly (readonly [number, number])[], reach: number | null): void {
    const held = this.held(world);
    const gone: PlantTileDraw[] = [];
    for (const [k, t] of held) {
      if (seenFrom.some(([x, z]) => tileHeld([t.tile], x, z, reach, true))) continue;
      held.delete(k);
      gone.push({ tile: t.tile, plants: [] });
    }
    if (gone.length > 0) this.sink.setTiles(world, gone);
    const within = tileHoldReach(reach, false);
    if (within === null) return;
    const fresh = new Map<string, readonly [number, number]>();
    for (const [x, z] of seenFrom) for (const t of plantTilesWithin(x, z, within)) if (!held.has(plantTileKey(t))) fresh.set(plantTileKey(t), t);
    this.ask(world, held, [...fresh.values()]);
  }

  /** A change named these tiles of a world: those held are read again. */
  changed(world: string, tiles: ReadonlyArray<readonly [number, number]>): void {
    const held = this.worlds.get(world);
    if (held === undefined) return;
    this.ask(world, held, tiles.filter((t) => held.has(plantTileKey(t))));
  }

  /** A world closed: its tiles are forgotten (its draws close with it). */
  close(world: string): void {
    this.worlds.delete(world);
  }

  /** Every world forgotten (the draws were replaced: the next focus reads what is in reach again). */
  forget(): void {
    this.worlds.clear();
  }

  /** The tiles of a world read or being read (keys, sorted): what a test reads. */
  tiles(world: string): string[] {
    return [...(this.worlds.get(world)?.keys() ?? [])].sort();
  }

  private held(world: string): Map<string, HeldTile> {
    let h = this.worlds.get(world);
    if (h === undefined) this.worlds.set(world, (h = new Map()));
    return h;
  }

  private ask(world: string, held: Map<string, HeldTile>, tiles: ReadonlyArray<readonly [number, number]>): void {
    if (tiles.length === 0) return;
    const seq = ++this.seq;
    for (const t of tiles) {
      const k = plantTileKey(t);
      const h = held.get(k);
      if (h !== undefined) h.seq = seq;
      else held.set(k, { tile: [t[0], t[1]], seq });
    }
    // Still this read's: the world open, the tile held, no newer read of it begun.
    const current = (t: readonly [number, number]): boolean => this.worlds.get(world) === held && held.get(plantTileKey(t))?.seq === seq;
    this.read(world, tiles).then(
      (answer) => {
        const landed = answer.filter((a) => current(a.tile));
        if (landed.length > 0) this.sink.setTiles(world, landed);
      },
      (e: unknown) => {
        // Not read: let go, so the next focus asks again.
        for (const t of tiles) if (current(t)) held.delete(plantTileKey(t));
        this.failed(world, e);
      },
    );
  }
}
