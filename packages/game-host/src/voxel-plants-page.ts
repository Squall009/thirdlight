/**
 * A game page's large plants, handed to the adapter's plants with the
 * build's dressings, which say what model each species draws. They are drawn
 * within the world's detail reach as stored copies (three-adapter
 * voxel-plants-draw.ts), never as scene objects.
 *
 * Two ways in. Play reads them by tile (`tiles`): once a world's draws
 * arrive, the tiles within its plants' reach of where the adapter sees it
 * from are read from the backend's plants route and those that leave are let
 * go (`@thirdlight/voxel` plant-tiles.ts, the reader the Scene view uses
 * too), and a change the editor forwards reads again the tiles it names. An
 * export reads a world's whole list once (`whole`: its catalog's world row,
 * already in memory) the first time its draws arrive.
 */
import type { VoxelCoverTable } from '@thirdlight/runtime';
import { PlantTileReader, type PlantTileDraw, type PlantTilesRead, type ShippedPlant } from '@thirdlight/voxel';

export type { PlantTilesRead };

/** What the page uses of the adapter's plants (three-adapter `VoxelPlants`). */
export interface PagePlantsDraw {
  setTable(table: VoxelCoverTable | null): void;
  setWorld(world: string, plants: readonly ShippedPlant[]): void;
  setTiles(world: string, tiles: Iterable<PlantTileDraw>): void;
  /** Told where each world is seen from and its plants' reach (null: not drawn) whenever that is worked out again. */
  watch(fn: ((world: string, seenFrom: readonly (readonly [number, number])[], reach: number | null) => void) | null): void;
  close(world: string): void;
}

/** How a page reads a world's plants, whole (absent: none drawn). */
export type PagePlantsRead = (world: string) => Promise<readonly ShippedPlant[]>;

export interface PagePlants {
  /** Draws of `name` arrived (a world's, or a structure grid's, which holds no plants of its own); `closed`: the world closed (its plants go, read again when it opens). */
  seen(name: string, closed?: boolean): void;
  /** A change named these tiles of a world (the editor's feed in Play; null: every tile): those read are read again. */
  changed(world: string, tiles: ReadonlyArray<readonly [number, number]> | null): void;
}

const warn = (world: string, e: unknown): void => console.warn(`[voxels] world ${world}: its large plants were not read (${e instanceof Error ? e.message : String(e)})`);

/** `read`: how the page reads them, by tile (Play) or whole (an export); absent: none drawn. */
export function pagePlants(read: { readonly tiles: PlantTilesRead } | { readonly whole: PagePlantsRead } | undefined, plants: () => PagePlantsDraw | null, table: VoxelCoverTable): PagePlants {
  if (read === undefined) return { seen: () => undefined, changed: () => undefined };
  return 'tiles' in read ? tilePlants(read.tiles, plants, table) : wholePlants(read.whole, plants, table);
}

function tilePlants(read: PlantTilesRead, plants: () => PagePlantsDraw | null, table: VoxelCoverTable): PagePlants {
  const reader = new PlantTileReader(read, { setTiles: (world, tiles) => plants()?.setTiles(world, tiles) }, warn);
  const open = new Set<string>();
  let bound: PagePlantsDraw | null = null;
  // The adapter the reader feeds (a new one starts empty: what is in reach is read again for it).
  const bind = (): PagePlantsDraw | null => {
    const p = plants();
    if (p === null || p === bound) return p;
    if (bound !== null) reader.forget();
    bound = p;
    p.setTable(table);
    p.watch((world, seenFrom, reach) => {
      if (open.has(world)) reader.focus(world, seenFrom, reach);
    });
    // Each open world held, so its updates tell where it is seen from.
    for (const world of open) p.setTiles(world, []);
    return p;
  };
  return {
    seen(name: string, closed = false): void {
      if (name.includes('#')) return;
      if (closed) {
        open.delete(name);
        reader.close(name);
        plants()?.close(name);
        return;
      }
      const fresh = !open.has(name);
      open.add(name);
      const p = bind();
      if (fresh) p?.setTiles(name, []);
    },
    changed(world: string, tiles: ReadonlyArray<readonly [number, number]> | null): void {
      if (!open.has(world)) return;
      reader.changed(world, tiles ?? reader.tiles(world).map((k) => k.split(',').map(Number) as [number, number]));
    },
  };
}

function wholePlants(read: PagePlantsRead, plants: () => PagePlantsDraw | null, table: VoxelCoverTable): PagePlants {
  const asked = new Set<string>();
  const ready = new Map<string, readonly ShippedPlant[]>();
  let tabled: PagePlantsDraw | null = null;
  return {
    seen(name: string, closed = false): void {
      // A structure grid's draws are named `<world>#<grid>`: its world's plants are the world's.
      if (name.includes('#')) return;
      if (closed) {
        asked.delete(name);
        ready.delete(name);
        plants()?.close(name);
        return;
      }
      if (!asked.has(name)) {
        asked.add(name);
        read(name).then(
          (list) => void ready.set(name, list),
          (e: unknown) => warn(name, e),
        );
      }
      if (ready.size === 0) return;
      const p = plants();
      if (p === null) return;
      if (tabled !== p) {
        p.setTable(table);
        tabled = p;
      }
      for (const [world, list] of ready) p.setWorld(world, list);
      ready.clear();
    },
    // An export's plants never change while it runs.
    changed: () => undefined,
  };
}
