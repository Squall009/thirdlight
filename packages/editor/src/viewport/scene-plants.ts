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
import type { ShippedPlant } from '@thirdlight/voxel';

/** Where a world's plants are read (its route; the headers it needs). */
export interface ScenePlantsSource {
  url(world: string): string;
  readonly headers: Readonly<Record<string, string>>;
}

type TilesAnswer = { readonly tiles?: ReadonlyArray<{ readonly tile: readonly [number, number]; readonly plants: readonly ShippedPlant[] }> };

export class ScenePlants {
  /** The worlds open, each with the reads made of it (a read answered after a newer one began is dropped). */
  private readonly open = new Map<string, number>();
  private table: VoxelCoverTable | null = null;

  constructor(
    private readonly source: ScenePlantsSource,
    private readonly plants: () => VoxelPlants | null,
    private readonly changed: () => void,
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
    const p = this.plants();
    if (p === null) return;
    if (this.table !== null) p.setTable(this.table);
    if (tiles === null) p.setWorld(world, (answer.tiles ?? []).flatMap((t) => t.plants));
    else p.setTiles(world, answer.tiles ?? []);
    this.changed();
  }
}
