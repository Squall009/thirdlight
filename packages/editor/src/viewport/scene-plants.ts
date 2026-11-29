/**
 * The Scene view's large plants: each open voxel world's plants read from
 * the backend's plants route when it opens (the generated lists with the
 * overrides applied, tile by tile), and a tile read again when a change's
 * feed names it (`plantTiles`: a step that made a tile again, or an
 * override's erase, move, add or restore), handed to the adapter's plants,
 * which draw them as Play does (three-adapter voxel-plants-draw.ts): stored
 * copies within the world's detail reach, never scene objects.
 */
import type { VoxelsChangedPayload } from '@thirdlight/protocol';
import type { VoxelCoverTable } from '@thirdlight/project-model';
import type { VoxelPlants } from '@thirdlight/three-adapter';
import { VOXEL_SIZE_M, type ShippedPlant } from '@thirdlight/voxel';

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

/** A model's box in its own metres (what its plants' stamp boxes are made from at each plant's size and turn). */
export type PlantModelBox = { readonly min: readonly number[]; readonly max: readonly number[] };

/**
 * Whether ground point (x, z) is under a plant: within its model's box across the ground at the plant's own size
 * and turn, a cell's width round it (the pick lands on a cell). A plant whose box is not known yet is picked at its
 * foot's cell alone.
 */
export function plantCovers(p: PickedPlant, box: PlantModelBox | null, x: number, z: number): boolean {
  const dx = x - p.at[0];
  const dz = z - p.at[2];
  if (box === null) return Math.hypot(dx, dz) <= VOXEL_SIZE_M;
  // Into the model's own frame: turned back by the plant's yaw about up, then by its size.
  const t = (p.yaw * Math.PI) / 180;
  const lx = dx * Math.cos(t) - dz * Math.sin(t);
  const lz = dx * Math.sin(t) + dz * Math.cos(t);
  const m = VOXEL_SIZE_M;
  const s = p.scale;
  return lx >= box.min[0]! * s - m && lx <= box.max[0]! * s + m && lz >= box.min[2]! * s - m && lz <= box.max[2]! * s + m;
}

/** The plant under a ground point nearest it by its foot (null: none), erased ones only when asked; `boxOf` names each plant's model box. */
export function nearestPlant(plants: Iterable<PickedPlant>, x: number, z: number, boxOf: (p: PickedPlant) => PlantModelBox | null, erased = false): PickedPlant | null {
  let best: PickedPlant | null = null;
  let bestD = Infinity;
  for (const p of plants) {
    if (p.erased !== erased || !plantCovers(p, boxOf(p), x, z)) continue;
    const d = (p.at[0] - x) ** 2 + (p.at[2] - z) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

export class ScenePlants {
  /** The worlds open, each with the reads made of it (a read answered after a newer one began is dropped). */
  private readonly open = new Map<string, number>();
  private table: VoxelCoverTable | null = null;
  /** Each open world's plants by tile, named (the Plants rail picks among them). */
  private readonly named = new Map<string, Map<string, PickedPlant[]>>();

  constructor(
    private readonly source: ScenePlantsSource,
    private readonly plants: () => VoxelPlants | null,
    private readonly changed: () => void,
    /** A model's box (the asset's recorded bounds; null: not known yet). */
    private readonly modelBox: (assetId: string) => PlantModelBox | null = () => null,
  ) {}

  /** What the project's dressings grow (the kits' read): which model each species draws. */
  setTable(table: VoxelCoverTable | null): void {
    this.table = table;
    this.plants()?.setTable(table);
    this.changed();
  }

  /** A world opened: all its plants read. */
  opened(world: string): void {
    this.open.set(world, 0);
    void this.read(world, null);
  }

  /** A world closed: its plants go. */
  closed(world: string): void {
    this.named.delete(world);
    if (!this.open.delete(world)) return;
    this.plants()?.close(world);
  }

  /** A change from the feed: the tiles it names read again. */
  feed(c: VoxelsChangedPayload): void {
    if (!this.open.has(c.world) || c.plantTiles === undefined || c.plantTiles.length === 0) return;
    void this.read(c.world, c.plantTiles);
  }

  /** The adapter was replaced: its plants are empty, so every open world's are read again. */
  replaced(): void {
    this.plants()?.setTable(this.table);
    for (const world of this.open.keys()) void this.read(world, null);
  }

  private async read(world: string, tiles: ReadonlyArray<readonly [number, number]> | null): Promise<void> {
    const n = (this.open.get(world) ?? 0) + 1;
    this.open.set(world, n);
    const query = tiles === null ? '' : `?tiles=${tiles.map((t) => `${t[0]},${t[1]}`).join(';')}`;
    let answer: TilesAnswer;
    try {
      const r = await fetch(`${this.source.url(world)}/plants${query}`, { headers: this.source.headers });
      if (!r.ok) return;
      answer = (await r.json()) as TilesAnswer;
    } catch {
      return;
    }
    // A whole read begun later replaces this one; a tile read lands whenever it comes (it is newer for its tiles).
    if (!this.open.has(world) || (tiles === null && this.open.get(world) !== n)) return;
    this.name(world, answer.tiles ?? [], tiles === null);
    const p = this.plants();
    if (p === null) return;
    if (this.table !== null) p.setTable(this.table);
    const drawn = (answer.tiles ?? []).map((t) => ({ tile: t.tile, plants: t.plants }));
    if (tiles === null) p.setWorld(world, drawn.flatMap((t) => t.plants));
    else p.setTiles(world, drawn);
    this.changed();
  }

  /** A world's plant under (x, z) by its own box (its species' model at its size and turn), the nearest by its foot; erased plants only when `erased`. */
  near(world: string, x: number, z: number, erased = false): PickedPlant | null {
    const by = this.named.get(world);
    if (by === undefined) return null;
    const boxOf = (p: PickedPlant): PlantModelBox | null => {
      const model = this.table?.dressings.find((d) => d.dressingId === p.dressing)?.species[p.species]?.model;
      return typeof model === 'string' && model !== '' ? this.modelBox(model) : null;
    };
    return nearestPlant([...by.values()].flat(), x, z, boxOf, erased);
  }

  private name(world: string, tiles: readonly TileAnswer[], whole: boolean): void {
    let by = this.named.get(world);
    if (by === undefined || whole) this.named.set(world, (by = new Map()));
    for (const t of tiles) {
      const moved = new Set(t.moved ?? []);
      const own: PickedPlant[] = t.plants.map((p, i) => ({ ...p, world, id: t.ids?.[i] ?? '', moved: moved.has(t.ids?.[i] ?? ''), erased: false }));
      for (const e of t.erased ?? []) {
        const [dressing, species] = e.id.split(':');
        own.push({ world, id: e.id, dressing: dressing!, species: Number(species), at: e.at, yaw: 0, scale: 1, moved: false, erased: true });
      }
      by.set(`${t.tile[0]},${t.tile[1]}`, own.filter((p) => p.id !== ''));
    }
  }
}
