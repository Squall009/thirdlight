/**
 * A game page's large plants: each voxel world's plants read once, the first
 * time its draws arrive (Play: the backend's plants route as the files are
 * when the world opens; an export: its catalog's world row), and handed to
 * the adapter's plants with the build's dressings, which say what model each
 * species draws. They are drawn within the world's detail reach as stored
 * copies (three-adapter voxel-plants-draw.ts), never as scene objects.
 */
import type { VoxelCoverTable } from '@thirdlight/runtime';
import type { ShippedPlant } from '@thirdlight/voxel';

/** What the page uses of the adapter's plants (three-adapter `VoxelPlants`). */
export interface PagePlantsDraw {
  setTable(table: VoxelCoverTable | null): void;
  setWorld(world: string, plants: readonly ShippedPlant[]): void;
  close(world: string): void;
}

/** How a page reads a world's plants (absent: none drawn). */
export type PagePlantsRead = (world: string) => Promise<readonly ShippedPlant[]>;

export interface PagePlants {
  /** Draws of `name` arrived (a world's, or a structure grid's, which holds no plants of its own); `closed`: the world closed (its plants go, read again when it opens). */
  seen(name: string, closed?: boolean): void;
}

export function pagePlants(read: PagePlantsRead | undefined, plants: () => PagePlantsDraw | null, table: VoxelCoverTable): PagePlants {
  const asked = new Set<string>();
  const ready = new Map<string, readonly ShippedPlant[]>();
  let tabled: PagePlantsDraw | null = null;
  return {
    seen(name: string, closed = false): void {
      // A structure grid's draws are named `<world>#<grid>`: its world's plants are the world's.
      if (read === undefined || name.includes('#')) return;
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
          (e: unknown) => console.warn(`[voxels] world ${name}: its large plants were not read (${e instanceof Error ? e.message : String(e)})`),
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
  };
}
