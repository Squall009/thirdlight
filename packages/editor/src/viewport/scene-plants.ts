/**
 * The Scene view's large plants: each open voxel world's plants read from
 * the backend's plants route by tile (the generated lists with the overrides
 * applied), only the tiles within the world's detail reach of the point the
 * view orbits (`@thirdlight/voxel` plant-tiles.ts, the reader Play uses), so
 * a world of kilometres is never read whole; a tile that leaves the reach is
 * let go, and a held tile is read again when a change's feed names it
 * (`plantTiles`: a step that made a tile again, or an override's erase,
 * move, add or restore). The tiles go to the adapter's plants, which draw
 * them as Play does (three-adapter voxel-plants-draw.ts): stored copies
 * within the world's detail reach, never scene objects. The reach is the
 * adapter's for the world at the view's quality level (what it reports to
 * `watch`); the tiles held, with their counts, are what the world map marks.
 */
import type { VoxelsChangedPayload } from '@thirdlight/protocol';
import type { VoxelCoverTable } from '@thirdlight/project-model';
import type { VoxelPlants } from '@thirdlight/three-adapter';
import { PlantTileReader, plantTileKey, type PlantTileDraw, type ShippedPlant } from '@thirdlight/voxel';
import type { MapPlantTile } from './world-map-markers';

/** Where a world's plants are read (its route; the headers it needs). */
export interface ScenePlantsSource {
  url(world: string): string;
  readonly headers: Readonly<Record<string, string>>;
}

type TileAnswer = { readonly tile: readonly [number, number]; readonly plants: readonly ShippedPlant[]; readonly ids?: readonly string[]; readonly moved?: readonly string[]; readonly erased?: ReadonlyArray<{ readonly id: string; readonly at: readonly [number, number, number] }> };
type TilesAnswer = { readonly tiles?: readonly TileAnswer[] };

/** A plant of a world as the Plants rail picks it: its name, species and pose, and whether a hand edit stands on it. */
export interface PickedPlant extends ShippedPlant {
  readonly world: string;
  /** Its candidate key, or `+<n>` for a plant added by hand. */
  readonly id: string;
  /** Moved by hand (Restore puts it back where its rules put it). */
  readonly moved: boolean;
  /** Erased by hand: drawn by nothing, standing here only to be restored. */
  readonly erased: boolean;
}

/** The plant standing nearest a point across the ground within `radiusM` (null: none), erased ones only when asked. */
export function nearestPlant(plants: Iterable<PickedPlant>, x: number, z: number, radiusM: number, erased = false): PickedPlant | null {
  let best: PickedPlant | null = null;
  let bestD = radiusM * radiusM;
  for (const p of plants) {
    if (p.erased !== erased) continue;
    const d = (p.at[0] - x) ** 2 + (p.at[2] - z) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

export class ScenePlants {
  /** The worlds open (each held in the adapter's plants so its updates say the reach). */
  private readonly open = new Set<string>();
  private table: VoxelCoverTable | null = null;
  /** Each open world's plants by tile, named (the Plants rail picks among them). */
  private readonly named = new Map<string, Map<string, PickedPlant[]>>();
  /** Each open world's tiles held: how many grow there and their mean height (the world map's plant markers). */
  private readonly counts = new Map<string, Map<string, MapPlantTile>>();
  /** Each world's plant reach as the adapter last said it (metres; null: no scene draws it). */
  private readonly reach = new Map<string, number | null>();
  /** Where the view orbits (x, z; null: not told yet). */
  private target: readonly [number, number] | null = null;
  /** The adapter's plants the reader feeds (a new one starts empty: what is in reach is read again for it). */
  private bound: VoxelPlants | null = null;
  private readonly reader: PlantTileReader;

  constructor(
    private readonly source: ScenePlantsSource,
    private readonly plants: () => VoxelPlants | null,
    private readonly changed: () => void,
  ) {
    this.reader = new PlantTileReader(
      (world, tiles) => this.readTiles(world, tiles),
      { setTiles: (world, tiles) => this.landed(world, [...tiles] as TileAnswer[]) },
      (world, e) => console.warn(`[voxels] world ${world}: its large plants were not read (${e instanceof Error ? e.message : String(e)})`),
    );
  }

  /** What the project's dressings grow (the kits' read): which model each species draws. */
  setTable(table: VoxelCoverTable | null): void {
    this.table = table;
    this.plants()?.setTable(table);
    this.changed();
  }

  /** A world opened: held in the adapter's plants, its tiles read once the reach round the view's target is known. */
  opened(world: string): void {
    this.open.add(world);
    this.bind()?.setTiles(world, []);
    this.follow(world);
  }

  /** A world closed: its plants go. */
  closed(world: string): void {
    this.named.delete(world);
    this.counts.delete(world);
    this.reach.delete(world);
    this.reader.close(world);
    if (!this.open.delete(world)) return;
    this.plants()?.close(world);
  }

  /** Where the view orbits now (world metres): each open world's tiles within reach of it are read, those past it let go. */
  focus(x: number, z: number): void {
    this.target = [x, z];
    this.bind();
    for (const world of this.open) this.follow(world);
  }

  /** A change from the feed: the tiles it names, of those held, read again (every tile held for one that names a box to read again). */
  feed(c: VoxelsChangedPayload): void {
    if (!this.open.has(c.world)) return;
    if (c.reread === 'box') this.reader.changed(c.world, this.reader.tiles(c.world).map((k) => k.split(',').map(Number) as [number, number]));
    else if (c.plantTiles !== undefined && c.plantTiles.length > 0) this.reader.changed(c.world, c.plantTiles);
  }

  /** The tiles held, with their counts (every open world's). */
  tiles(): MapPlantTile[] {
    return [...this.counts.values()].flatMap((m) => [...m.values()]);
  }

  /** The tiles of a world read or being read (keys): what a test reads. */
  held(world: string): string[] {
    return this.reader.tiles(world);
  }

  /** A world's tiles followed round the target with its reach (none known yet: nothing asked). */
  private follow(world: string): void {
    const t = this.target;
    if (t === null || !this.reach.has(world)) return;
    this.reader.focus(world, t[0], t[1], this.reach.get(world)!);
  }

  /** The adapter's plants, watched for each world's reach; a new one is handed the open worlds and read for again. */
  private bind(): VoxelPlants | null {
    const p = this.plants();
    if (p === null || p === this.bound) return p;
    if (this.bound !== null) this.reader.forget();
    this.bound = p;
    p.setTable(this.table);
    p.watch((world, _x, _z, reach) => {
      if (!this.open.has(world) || this.reach.get(world) === reach) return;
      this.reach.set(world, reach);
      this.follow(world);
    });
    for (const world of this.open) p.setTiles(world, []);
    return p;
  }

  private async readTiles(world: string, tiles: ReadonlyArray<readonly [number, number]>): Promise<readonly PlantTileDraw[]> {
    const query = `?tiles=${tiles.map((t) => `${t[0]},${t[1]}`).join(';')}`;
    const r = await fetch(`${this.source.url(world)}/plants${query}`, { headers: this.source.headers });
    if (!r.ok) throw new Error(`the plants route answered ${r.status}`);
    return ((await r.json()) as TilesAnswer).tiles ?? [];
  }

  /** Tiles the reader landed (an empty list: one let go): named, counted and handed to the adapter's plants. */
  private landed(world: string, tiles: readonly TileAnswer[]): void {
    if (!this.open.has(world)) return;
    this.name(world, tiles);
    let counts = this.counts.get(world);
    if (counts === undefined) this.counts.set(world, (counts = new Map()));
    for (const t of tiles) {
      const k = plantTileKey(t.tile);
      if (t.plants.length === 0) counts.delete(k);
      else counts.set(k, { world, tile: [t.tile[0], t.tile[1]], count: t.plants.length, y: t.plants.reduce((a, p) => a + p.at[1], 0) / t.plants.length });
    }
    const p = this.bind();
    if (p === null) return;
    p.setTiles(world, tiles.map((t) => ({ tile: t.tile, plants: t.plants })));
    this.changed();
  }

  /** A world's plants (and its erased ones) within `radiusM` of (x, z) across the ground, the nearest first; erased plants only when `erased`. */
  near(world: string, x: number, z: number, radiusM: number, erased = false): PickedPlant | null {
    const by = this.named.get(world);
    return by === undefined ? null : nearestPlant([...by.values()].flat(), x, z, radiusM, erased);
  }

  private name(world: string, tiles: readonly TileAnswer[]): void {
    let by = this.named.get(world);
    if (by === undefined) this.named.set(world, (by = new Map()));
    for (const t of tiles) {
      const key = plantTileKey(t.tile);
      if (t.plants.length === 0 && (t.erased ?? []).length === 0) {
        by.delete(key);
        continue;
      }
      const moved = new Set(t.moved ?? []);
      const own: PickedPlant[] = t.plants.map((p, i) => ({ ...p, world, id: t.ids?.[i] ?? '', moved: moved.has(t.ids?.[i] ?? ''), erased: false }));
      for (const e of t.erased ?? []) {
        const [dressing, species] = e.id.split(':');
        own.push({ world, id: e.id, dressing: dressing!, species: Number(species), at: e.at, yaw: 0, scale: 1, moved: false, erased: true });
      }
      by.set(key, own.filter((p) => p.id !== ''));
    }
  }
}
