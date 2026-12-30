/** What the voxel worlds answer (info, files, far cache, commands and their reports) and the state the backend keeps a world open with. */
import type { FarFollowBatch } from './voxel-far-follow';
import type { FarChannelRebuild } from './voxel-far-liquid-build';
import { statSync } from 'node:fs';
import {
  UndoStore,
  FAR_LATER_CODES,
  FAR_MAX_LEVEL,
  VOXEL_SIZE_M,
  type GridPlacement,
  type PlacedGrid,
  type StructureDefinition,
  type StructureGenerator,
  type StructureMisfit,
  type CellBox,
  type ChunkCoord,
  type ChunkEdge,
  type RegionFootprint,
  type RegionLayout,
  type KitTestLabel,
  type ShippedPlant,
  type VoxelEditCommand,
} from '@thirdlight/voxel';
import { type VoxelWorldOp } from '@thirdlight/commands/mutation-ops';
import type { MutationResult } from '@thirdlight/commands';
import { REGION_WORLD_RESIDENT_BYTES, RegionWorld } from './voxel-world-files';
import { type HeldOverrides, type StructureChangeReport } from './voxel-structure-writes';
import { type WriteOps } from './write';
import { type FarBricksRebuild } from './voxel-far-bake';
import { FAR_EXPORT_WAIT_MS, type FarCacheManifest } from './voxel-far-cache';
import { type FarCacheJobs } from './voxel-far-jobs';
import { type WaterBodyReport } from './voxel-water';
import { type HeldRecord, type SplineChangeReport } from './voxel-spline-writes';
import { type VoxelWorldManifest } from './voxel-world-manifest';
import type { VoxelLayer } from './voxel-world-layers';
import type { BiomeMapReport } from './biome-map';
import type { CityReport } from './city-write';

/** Answers kept (per world, per project's line) for request ids sent again: enough for a client's retries in flight, small enough to hold for the process's life. */
export const ANSWERS_KEPT = 256;

/**
 * A heightmap's fields (a heightmap start's and `importHeightmap`'s): `image` a file of the project's folder by its
 * path (PNG 8/16-bit, TIFF and GeoTIFF integer or float, JPEG, WebP, BMP, PGM, PFM, EXR, or raw 16-bit `.r16` / `.raw`
 * with its `size`); `metresPerPixel`; `heights` how a sample becomes metres: `{black, white}` (the format's 0 and its
 * largest sample, or 0 and 1 of a float format) or `{metresPerUnit, offset}`; `origin` [x, z] metres where the image's
 * first pixel's outer corner lies (default [0, 0]; columns along +x, rows top first along +z); `noData` a sample whose
 * columns are left as they are (default the file's own, a GeoTIFF's; null none); `material` a terrain voxel material.
 * `materials` `{image, depth?}`: each column's own material, an image of the game folder of the heights' pixel size and
 * placement (an integer lossless format: PNG 8/16-bit, integer TIFF, BMP, PGM, raw 16-bit with the heights' `size`),
 * each sample a voxel material id whose use is terrain (0: `material`), read at the pixel nearest the column's centre;
 * it fills the surface cell and the cells under it down to `depth` metres (default 4, 0.5 … 32 in 0.5 m steps),
 * `material` below. Not into a layered world (`materials_layered`).
 */
export interface HeightmapArgs {
  image: string;
  metresPerPixel: number;
  heights: { black: number; white: number } | { metresPerUnit: number; offset?: number };
  origin?: [number, number];
  noData?: number | null;
  material: number;
  size?: [number, number];
  materials?: { image: string; depth?: number };
}

/**
 * A biome map's fields (`importBiomeMap`'s and a layers start's `biomes`): `image` a colour image of the game folder
 * (PNG, JPEG, WebP or 24/32-bit BMP); `colours` its table, `{colour: '#rrggbb', biome}` each naming a project biome;
 * `tolerance` the colour distance a pixel may lie from a row's colour and still take its biome (default 32);
 * `metresPerPixel` and `origin` its placement as a heightmap's (default: the heightmap's).
 */
export interface BiomeMapArgs {
  image: string;
  colours: Array<{ colour: string; biome: string }>;
  tolerance?: number;
  metresPerPixel?: number;
  origin?: [number, number];
}

/**
 * The voxel world ops' arguments, as {@link VoxelWorlds.command} reads them
 * (unknown fields refused). `world` names the folder `voxels/<world>/`.
 */
export type VoxelWorldOpArgs =
  | {
      op: 'createVoxelWorld';
      /**
       * A new world: the folder `voxels/<world>/` (refused `world_exists` when a folder of that name is there), in the
       * storage every world uses (32-cell chunks, stacked 256 m region tiles; not the caller's choice). `start`
       * absent or `{kind: 'empty'}`: a manifest and no voxels. `{kind: 'flat', height, material, min [x, z], max [x, z]}`
       * (metres, whole 0.5 m cells): ground of `material` (a voxel material id whose use is terrain, else refused
       * `material_not_terrain`) over the rectangle from min up to max, its surface at `height`, reaching down
       * through the chunk the surface lies in and the two chunks below it. One undo step on the project's line: undo
       * removes the folder (refused `world_in_use` while the world holds a later edit, which then comes first), redo
       * writes the same bytes. The far cache is built after it, as after any change.
       */
      args: { world: string; start?: { kind: 'empty' } | { kind: 'flat'; height: number; material: number; min: [number, number]; max: [number, number] } | ({ kind: 'heightmap' } & HeightmapArgs) | { kind: 'layers'; heightmap: HeightmapArgs; biomes?: BiomeMapArgs } };
    }
  | {
      op: 'importBiomeMap';
      /**
       * A colour map read into the world's biome layer (`layer`, else its lowest, else a new one above its highest
       * heightmap layer; a world that is no stack becomes one first): each 1 m sample takes the biome its pixel's
       * colour names in `colours` (`#rrggbb` → a project biome; another colour the nearest row within `tolerance`, else
       * none). Placed by `metresPerPixel` and `origin`, the lowest heightmap layer's when left out. One undo step on
       * the project's line; the answer's `biomeMap` is the colour report.
       */
      args: { world: string; layer?: number } & BiomeMapArgs;
    }
  | {
      op: 'importCity';
      /**
       * A city's maps (a folder of the game: `ground.png`, `buildings.png`, `roofs.png`, `surface.png` and the table
       * `city.json`) written into a city layer of the world: its ground, its surfaces and every building's walls,
       * windows, floors and roof. The layer is `layer`, else the one made from the same folder, else a new one over the
       * generated ground, under the splines and the hand edits; a world that is no stack becomes one first. In the
       * columns the maps cover the ground below is replaced. `origin` (metres, whole 0.5 m) places the north-west
       * corner (default: the table's). `materials` binds the table's names to voxel material ids; a name left out takes
       * the project's material of that name. `under` is the terrain material below the ground's top metre (null or left
       * out: each column's own surface). Left out, `origin`, `materials` and `under` stay as the layer had them. One
       * undo step; the answer's `city` counts what was built and warns of what the maps hold that was likely not meant.
       */
      args: { world: string; folder: string; layer?: number; origin?: [number, number]; materials?: Record<string, number>; under?: number | null };
    }
  | {
      op: 'importVoxels';
      /**
       * Finished blocks written over the world from one file of the game folder: a list of boxes of one voxel each
       * (a single cell is a box of one), later ones over earlier ones, cells no box holds left as they are. The file is
       * rows of ten little-endian 16-bit integers: a header (the twelve letters `TLVOXELBOXES`, the version 1 and the
       * number of boxes, each a 32-bit integer), then a row a box: its lowest cell x, y, z, its highest x, y, z (both
       * inclusive, cells of 0.5 m), material, role, shape, wetness (all four 0: air). For a level made elsewhere, in
       * place of thousands of `editVoxels`; no stroke's bound on the chunks it touches applies. A layered world takes
       * them into the sculpt layer `layer`, else its Hand edits layer. One undo step on the project's line.
       */
      args: { world: string; file: string; layer?: number };
    }
  | {
      op: 'importHeightmap';
      /**
       * A heightmap written into the world `voxels/<world>/` over the image's extent (the fields as a heightmap start's:
       * `image`, `metresPerPixel`, `heights`, `origin`, `noData`, `material`, `size`): in every column the image covers
       * with data, the ground from under its lowest surface up to the surface (the surface's cell filled to its share),
       * the cells above it cleared. One undo step on the project's line: undo puts the world's region files back as they
       * were, redo writes the import's again. A layered world takes the image as a heightmap layer instead: `layer`
       * names it (a heightmap layer), else the stack's lowest, else a new one above the base; its settings and grids
       * are set and the compile follows.
       */
      args: { world: string; layer?: number } & HeightmapArgs;
    }
  | {
      op: 'deleteVoxelWorld';
      /**
       * The world `voxels/<world>/` removed with its far cache (refused `world_in_use` while any scene's object names
       * it: its `voxelWorld`, a structure, a water or fog body; the answer's `named` lists them; `world_in_play` while a
       * running Play reads it, the Play named). One undo step on the
       * project's line: undo puts the folder and the cache back as they were, byte for byte; redo removes them again.
       */
      args: { world: string };
    }
  | {
      op: 'renameVoxelWorld';
      /**
       * The world `voxels/<world>/` renamed `to` (a folder name no folder and no object uses: refused `world_exists`;
       * `world_in_play` while a running Play reads the world, the Play named),
       * its far cache moved with it, and every object naming it (its `voxelWorld`, structures, water and fog bodies)
       * pointed at the new name by `setComponent` commands run with it. One undo step on the project's line: undo
       * puts back the names and the folders, redo renames again.
       */
      args: { world: string; to: string };
    }
  | {
      op: 'rewriteSplines';
      /**
       * Every spline of the project's scenes that writes into the world written again by today's spline writer, as a
       * changed spline is (what it wrote put back where it still holds it, hand edits kept by the fit rule): a river
       * an older writer version wrote takes the current writer's banks and waterline. One stroke of the world, one
       * undo step on the project's line. `no_change` when every spline already holds what the writer writes. The
       * project's Problems name the splines a rewrite would change when it opens (`splines_need_rewriting`).
       */
      args: { world: string };
    }
  | {
      op: 'editVoxels';
      /** One stroke; `command` is the voxel edit command format (`v`, `grid`, `kind`, …), rebuilt field by field. */
      args: { world: string; command: VoxelEditCommand };
    }
  | {
      op: 'writeKitTestScene';
      /**
       * Writes the kit test scene (@thirdlight/voxel `kitTestScene`: every
       * case of the world rules' catalogue built from voxels, a row a role,
       * a column a case) into the box from `origin` (world cells, its lowest
       * corner), emptying the box first; every built cell in `material` (a
       * kit's bound material, so the kit's pieces draw). One change: one
       * `undo` takes it back. The answer's `scene` labels each
       * exhibit's centre with its role, case and run section.
       */
      args: { world: string; origin: [number, number, number]; material: number };
    }
  | {
      op: 'plantsErase';
      /**
       * The world's large plant `plant` taken away: a generated one (its candidate key
       * `<dressing>:<species>:<ix>,<iz>`) erased, whatever its rules say, until restored; an added one (`+<n>`, its
       * place in the added list) gone. Writes `plants/overrides.json`; the plant's cells leave the prop overlay in
       * the same step. As a brush (`at`, `radius`): every plant standing within `radius` m of `at` across the ground,
       * each erased as one would be.
       */
      args: { world: string; plant: string } | { world: string; at: [number, number, number]; radius: number };
    }
  | {
      op: 'plantsMove';
      /**
       * Large plant `plant` (a candidate key, or `+<n>`) stood at `at` (world metres: its foot), turned `yaw`
       * degrees about up, at size `scale`: kept so through every generation of its tile while its candidate stands.
       */
      args: { world: string; plant: string; at: [number, number, number]; yaw: number; scale: number };
    }
  | {
      op: 'plantsAdd';
      /**
       * A plant of species `species` of dressing `dressing` added where the rules put none (named `+<n>` after). As a
       * brush (`radius` in place of `yaw` and `scale`): the species' candidates within `radius` m of `at` on ground
       * naming the dressing, its conditions not asked, none within its spacing (or another species' clearOthers) of
       * a plant standing, each added with its rules' size and turn. As a list (`plants`, each a plant of its own, as many
       * as one request holds; or `file`, that list as a JSON file of the game folder): plants whose places another tool
       * worked out, one step.
       */
      args: { world: string; dressing: string; species: number; at: [number, number, number]; yaw: number; scale: number } | { world: string; dressing: string; species: number; at: [number, number, number]; radius: number } | { world: string; plants: Array<{ dressing: string; species: number; at: [number, number, number]; yaw: number; scale: number }> } | { world: string; file: string };
    }
  | {
      op: 'plantsRestore';
      /** A generated plant's erase or move taken back: it stands as its rules make it (an added plant is erased instead). */
      args: { world: string; plant: string };
    }
  | {
      op: 'addVoxelLayer';
      /**
       * A manual layer added to the world's stack (`kind` `sculpt`, `height` or `paint`, or an empty `biome` layer;
       * `name` its label, default the kind's; `below` the id of the layer it goes under, default the props row or the
       * top, a biome layer's just above the highest heightmap layer). A world that is no stack
       * yet becomes one first: its region files its base layer, its splines' cells and its bodies taken out of the
       * base, and its Hand edits layers (a sculpt and a paint layer) made with it. One undo step on the project's
       * line: undo takes the added layer out again (a world made a stack stays one), redo adds it again.
       */
      args: { world: string; kind: 'sculpt' | 'height' | 'paint' | 'biome'; name?: string; below?: number };
    }
  | {
      op: 'setVoxelLayer';
      /**
       * A layer of the world's stack renamed, or switched on or off (`layer` its id). A layer switched that holds
       * anything compiles its regions again (the spline layer: its splines' boxes); the base is always on. The props
       * row switched off hides the stamped objects' overlay in the editor only: an export always ships it. One undo
       * step on the project's line. `biomes` (a biome layer's): project biome ids its table gains (the next ids), so
       * the biome brush can paint them.
       */
      args: { world: string; layer: number; on?: boolean; name?: string; biomes?: string[] };
    }
  | {
      op: 'moveVoxelLayer';
      /**
       * A layer of the world's stack moved under `below` (a layer's id; absent: under the props row, the top of what
       * compiles). Order decides who wins where two layers write. The base stays at the bottom and the props row at
       * the top. The regions the moved layer holds anything in compile again. One undo step on the project's line.
       */
      args: { world: string; layer: number; below?: number };
    }
  | {
      op: 'deleteVoxelLayer';
      /**
       * A manual layer taken out of the world's stack; its folder is moved aside into the project's cache, so the
       * undo brings it back as it was. The regions it held anything in compile again. The base, the props row and the
       * generated layers are refused (`layer_not_manual`), as is the stack's only sculpt layer (strokes naming no layer
       * land on it). One undo step on the project's line.
       */
      args: { world: string; layer: number };
    }
  | {
      op: 'setMaterialGroups';
      /**
       * The world's material groups, whole (they replace what it had; an empty list takes them away): each breaks up
       * `material` wherever it lies in the world, however it got there (painted, stamped, imported, a biome's), with
       * its members in natural patches. A member covers `percent` of that material's surface in patches about `patchM`
       * metres wide (1 … 512, 12 when left out); what the members leave (100 less their sum) stays `material`. No
       * count is capped. `seed` draws other patches (absent: the one the world has, 0 at first). The patches go into
       * the world's cells as it compiles, nearest the Scene view's camera first; painting, stamping and importing go
       * on naming `material`. A world that is no stack yet becomes one first. One undo step on the project's line.
       */
      args: { world: string; groups: Array<{ material: number; members: Array<{ material: number; percent: number; patchM?: number }> }>; seed?: number };
    }
  | {
      op: 'editLayer';
      /**
       * A column stroke on a height or paint layer's own grid, or on its mask (`editLayer` v1: one brush drag, sent at
       * its release). `command.world` is `world`. `raise` / `lower` add `strength` height steps (16 a cell) to the
       * height layer's delta; `flatten` moves its target toward `target` (height steps) and its weight toward whole by
       * `strength` (0 … 1); `smooth` adds the delta that evens the ground as it stands at the layer now; `paint` writes
       * `material` at `strength` of the whole weight, `erase` takes weight away; `maskPaint` / `maskErase` raise or
       * lower the layer's mask (a mask painted on a layer without one switches it on); `biome` paints a biome layer's
       * map (`biome` an id of its table) where the stroke covers at least half a 1 m sample. Coverage is whole within
       * `radius − rim` cells of a dab and falls to none at `radius`.
       */
      args: { world: string; command: { v: 1; world: string; layer: number; op: 'raise' | 'lower' | 'smooth' | 'flatten' | 'paint' | 'erase' | 'maskPaint' | 'maskErase'; dabs: number[]; radius: number; rim: number; strength?: number; material?: number; target?: number } };
    };

/** Why a world, a file or a command was refused. */
export interface VoxelWorldError {
  readonly code: string;
  readonly cls: 'validation' | 'conflict' | 'not_found' | 'internal';
  readonly message: string;
  readonly path?: string;
  /** `revision_conflict`: the revision the command expected and the world's. */
  readonly expectedRevision?: number;
  readonly currentRevision?: number;
  /**
   * `flood_leaks`: where the refused flood would leave its bound, as a water body's leaks are told: metres (in the
   * scene for the world grid, in the grid's own frame for a structure's), a place per 16 m of ground, the bound
   * crossed and the cells there.
   */
  readonly leaks?: ReadonlyArray<{ readonly at: readonly [number, number, number]; readonly kind: 'reach' | 'world'; readonly cells: number }>;
  /** `world_in_use` of a world's delete: the objects of the scenes that name the world (a scene, an object, the component naming it). */
  readonly named?: ReadonlyArray<{ readonly sceneId: string | null; readonly entityId: string; readonly component: string }>;
}

/** A world's manifest and its listed region files with their tags (null: listed, but missing or unreadable): the world grid's (`files`), each structure grid's (`grids`). */
export type VoxelWorldInfo =
  | {
      ok: true;
      world: string;
      manifest: VoxelWorldManifest;
      files: Array<{ name: string; etag: string | null }>;
      /** The world grid's prop overlay files (absent: none). */
      props?: Array<{ name: string; etag: string | null }>;
      /** Each structure grid the manifest lists: its files, where its structure object stands (absent: no object owns it), its last regenerate's report this backend holds (absent: none since the world was opened, or undone since), and how many cells its hand edits (overrides) hold. */
      grids: Array<{ id: number; files: Array<{ name: string; etag: string | null }>; props?: Array<{ name: string; etag: string | null }>; place?: PlacedGrid; lastRegenerate?: StructureGridReport; overrides: number }>;
      /** Each water body of the world (its object placed): its state after the last step that wrote it, or as the fill finds it now (filled, drained by a leak and where, its start cell blocked). Memory only, never stored. */
      bodies: WaterBodyReport[];
      /** Each spline writing into the world: the cells its record holds, and its last rewrite's report this backend holds (absent: none since the world was opened, or undone since). */
      splines: Array<{ entityId: string; written: number; recordBytes: number; lastWrite?: SplineReportAt }>;
    }
  | { ok: false; error: VoxelWorldError };

/** A world's files as an export ships them (`VoxelWorlds.shippedFiles`). */
export type ShippedWorldFiles =
  | {
      ok: true;
      world: { world: string; worldId: string; edge: ChunkEdge; layout: RegionLayout; footprint: RegionFootprint; revision: number };
      files: Array<{ name: string; path: string; digest: string; byteLength: number }>;
      /** The structure grids placed by the project's structure objects: each grid's region files and where it stands (absent: none). Never their definitions or overrides. */
      grids?: Array<{ id: number; position: [number, number, number]; yawRad: number; box: CellBox; files: Array<{ name: string; path: string; digest: string; byteLength: number }> }>;
      /** The world's far cache, current with its revision: what the far field draws (its files named `L<level>/<name>`). */
      far?: { minLevel: number; maxLevel: number; files: Array<{ name: string; path: string; digest: string; byteLength: number }>; bakeLevel?: number };
      /** Why the world ships without its far cache, or without the fine levels its bake level asks (still being built when the export stopped waiting). */
      farNote?: string;
      /** Its large plants, overrides applied, tile by tile (absent: none): the world row's `plants`. */
      plants?: ShippedPlant[];
    }
  | { ok: false; code: string; message: string };

export type RegionFileAnswer = { ok: true; path: string; etag: string } | { ok: false; error: VoxelWorldError };

/**
 * A world's far cache as served: its manifest and its files (`L<level>/<name>`)
 * with their tags, current with the world's revision. While it is being
 * built (missing, or of an older revision) the answer is `far_cache_building`,
 * and `far_cache_held` to a reader that leaves an edit mode's changes waiting.
 */
export type VoxelFarInfo = { ok: true; world: string; manifest: FarCacheManifest; files: Array<{ name: string; etag: string }>; fine?: VoxelFineBake; follow?: VoxelFarFollow; /** The world's sea as its scenes set it (absent: none): what a reader composes from the cache's `sea.bin`. */ sea?: { readonly level: number; readonly material: number } } | { ok: false; error: VoxelWorldError };

/** Whether a far read was refused for a while only (the cache is being built, or an edit mode holds it): its reader asks again. */
export function farLater(e: VoxelWorldError): boolean {
  return FAR_LATER_CODES.has(e.code);
}

/** The last far rebuild that followed commands after their answers (voxel-far-follow.ts), as the far info reports it. */
export interface VoxelFarFollow {
  /** Changes it built (an edit, an undo, a structure step: a structure made or changed gives its stroke and its place), and the world chunks it built again over. */
  readonly commands: number;
  readonly chunks: number;
  /** When it landed (ms since the epoch). */
  readonly at: number;
  /** What it built (null: there was no far cache). */
  readonly result: FarRebuilt | { readonly stale: string } | null;
}

/** A world's fine bake as the far info answers it: the level asked, whether it is baking now, and per fine level the region columns baked of all. */
export interface VoxelFineBake {
  readonly bakeLevel: number;
  readonly baking: boolean;
  /** Paused by the editor: the columns baked stay, and nothing bakes until it is resumed. */
  readonly paused: boolean;
  /** Why the last bake stopped with an error (a full disk, a failed read): it waits for a resume or a new bake level. */
  readonly failed?: string;
  readonly levels: ReadonlyArray<{ readonly level: number; readonly done: number; readonly total: number }>;
}

/** A far cache's level file folder name (`L<level>`: its nodes; `B<level>`: their baked bricks; `Q<level>`: their liquid channel; `G<level>`: their gas channel). */
export const FAR_LEVEL_RE = /^[LBQG](\d{1,2})$/;
export const isFarLevel = (level: string): boolean => {
  const m = FAR_LEVEL_RE.exec(level);
  return m !== null && Number(m[1]) <= FAR_MAX_LEVEL;
};

/** Waits for `p` or `ms`, whichever is first (a timer that keeps no process alive). */
export async function waitAtMost(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const elapsed = new Promise<void>((ok) => {
    timer = setTimeout(ok, ms);
    timer.unref();
  });
  await Promise.race([p, elapsed]);
  clearTimeout(timer);
}

/** A structure command's writes to a world (voxel-structure-writes.ts), its own op on the world's line of strokes. */
export const STRUCTURE_WRITE_OP = 'writeStructures';
/** A command's splines written into a world (voxel-spline-writes.ts), its own op on the world's line of strokes. */
export const SPLINE_WRITE_OP = 'writeSplines';

/** A spline rewrite's report with its left-alone cells and misfits placed in the world (metres, the cell's middle). */
export interface SplineReportAt extends Omit<SplineChangeReport, 'leftAlone' | 'misfits'> {
  readonly leftAlone: ReadonlyArray<SplineChangeReport['leftAlone'][number] & { readonly at: readonly [number, number, number] }>;
  readonly misfits: ReadonlyArray<SplineChangeReport['misfits'][number] & { readonly at: readonly [number, number, number] }>;
}
/** A command's water (voxel-water.ts: bodies made, changed or deleted, and those round the structures it wrote), its own op on the world's line of strokes. */
export const WATER_WRITE_OP = 'writeWater';
/**
 * A world's sea set again in its scenes (its level or material, set or taken away): no cell is written, the
 * revision moves on so open views read the sea's chunks again; on no line of strokes (the scene's undo sets it back).
 */
export const SEA_CHANGE_OP = 'seaChanged';
/**
 * A layered world's world grid compiled again from its stack (voxel-layer-runner.ts): a change compiled inside its
 * command, or a batch the runner wrote after; on no line of strokes (the compile is a function of the stack, which
 * the steps change).
 */
export const LAYER_COMPILE_OP = 'compileLayers';
/** A command's fog (voxel-fog.ts: bodies made, changed or deleted, and their boxes where the command's other writes met them), its own op on the world's line of strokes. */
export const FOG_WRITE_OP = 'writeFog';
/**
 * The stamped objects' prop overlays written again (voxel-props.ts): on no line of strokes (`stroke` is
 * {@link NO_STROKE}), since the overlay is a function of the records and every step writes it again from them.
 */
export const PROPS_WRITE_OP = 'writeProps';
/** The stroke of an answer that made none (a {@link PROPS_WRITE_OP}). */
export const NO_STROKE = -1;

/** The water and fog a stroke wrote after its edit, in the same stroke: what a client derives again for it (the liquid and gas parts, round `box`), and each water body's report. */
export interface VoxelWaterAnswer {
  readonly box: Readonly<CellBox>;
  readonly parts: number;
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  readonly bodies?: readonly WaterBodyReport[];
  /** Milliseconds the water took (inside `ms.apply`). */
  readonly ms?: number;
}

/** Whether the scene `sceneId` of `scenes` holds a `voxelWorld` object naming `world` (a body made from a record stands in the scene of its world). */
export function sceneNamesWorld(scenes: readonly unknown[], sceneId: string | null, world: string): boolean {
  const scene = scenes.find((s) => ((s as { sceneId?: string }).sceneId ?? null) === sceneId) as { entities?: Array<{ components?: { voxelWorld?: { world?: unknown } } }> } | undefined;
  return (scene?.entities ?? []).some((e) => e.components?.voxelWorld?.world === world);
}

/** An empty cell box: a change of structure grids only touches no cell of the world grid. */
export const NO_CELLS: Readonly<CellBox> = Object.freeze({ minX: 0, minY: 0, minZ: 0, maxX: -1, maxY: -1, maxZ: -1 });

/** A misfit of a regenerate: its cell in the structure's grid, and where that cell's middle stands in the world now (metres; null: the structure is not placed). */
export interface StructureMisfitAt extends StructureMisfit {
  readonly at: readonly [number, number, number] | null;
}

/** What a structure command did to one grid (its last regenerate's report, held in memory and answered again by {@link VoxelWorlds.info}). */
export interface StructureGridReport extends Omit<StructureChangeReport, 'misfits'> {
  readonly misfits: readonly StructureMisfitAt[];
}

/** What an applied voxel command answers. */
export interface VoxelCommandApplied {
  readonly ok: true;
  /** The op applied: a forward op (a structure command's writes: {@link STRUCTURE_WRITE_OP}; its splines: {@link SPLINE_WRITE_OP}; its water: {@link WATER_WRITE_OP}; its fog: {@link FOG_WRITE_OP}), or `undo` / `redo` of one of the world's strokes ({@link VoxelWorlds.step}). */
  readonly op: VoxelWorldOp | VoxelStepDirection | typeof STRUCTURE_WRITE_OP | typeof SPLINE_WRITE_OP | typeof WATER_WRITE_OP | typeof FOG_WRITE_OP | typeof PROPS_WRITE_OP | typeof SEA_CHANGE_OP | typeof LAYER_COMPILE_OP;
  readonly requestId: string | null;
  readonly world: string;
  /**
   * The world's revision before the change. A layered stroke writes its layer and then the grid, a revision each: a
   * reader at `before` that reads what the change names holds `revision`.
   */
  readonly before: number;
  /** The world's revision after the change. */
  readonly revision: number;
  /**
   * The far cache after the change: `queued`, the world chunks now waiting
   * to be built again after the answer (voxel-far-follow.ts; a rebuild's
   * own answer: the nodes rebuilt and the ms it took, from
   * {@link VoxelWorlds.farSettled}), or why it will not be (it is then built
   * again whole when next read); null when the world has none yet.
   */
  readonly far: FarRebuilt | { readonly queued: number } | { readonly stale: string } | null;
  /** Cells whose voxel changed. */
  readonly cells: number;
  /** The world grid's chunks whose content changed ([cx, cy, cz] each): what a client re-reads. Empty with `reread`. */
  readonly chunks: ReadonlyArray<readonly [number, number, number]>;
  /**
   * `box`: the change's chunks are not listed (a heightmap import and its undo or redo: a list per chunk grows with
   * the area); every chunk in `box` may have changed, so a client reads again the chunks it holds there. Absent: `chunks`
   * lists them.
   */
  readonly reread?: 'box';
  /** The structure grids' chunks that changed, by grid (absent: none). */
  readonly grids?: ReadonlyArray<{ readonly grid: number; readonly chunks: ReadonlyArray<readonly [number, number, number]> }>;
  /** The overlay's write of a step: the plant tiles (tx, tz) whose drawn plants it changed (absent: none), what a page reads again. */
  readonly plantTiles?: ReadonlyArray<readonly [number, number]>;
  /** A structure command's writes, a grid each: cells, kept and absorbed overrides, misfits (in the grid's cells and in world metres). */
  readonly structures?: readonly StructureGridReport[];
  /** A spline command's writes, a spline each: cells put back, written, left alone (edited since), kept and misfits by the fit rule. */
  readonly splines?: readonly SplineReportAt[];
  /**
   * The water and fog bodies the stroke followed after its edit (absent: none met): the cells their liquid or gas
   * took or left, which feed the liquid and gas parts alone (`box` and `parts` above are the edit's own); `bodies`
   * reports the water bodies. A {@link WATER_WRITE_OP} step answers its bodies here too, its `box` and `parts` its
   * own.
   */
  readonly water?: VoxelWaterAnswer;
  /**
   * The cells the change can have touched (inclusive; an undo answers the
   * box of the edit it undoes): what a client derives again from, only the
   * results within the rules' radius of it.
   */
  readonly box: Readonly<CellBox>;
  /**
   * The boxes the change can have touched apart, when `box` is the box round
   * more than one (a copy that moves: its source and its destination, which
   * may lie kilometres apart); absent: `box` alone. What follows a change by
   * place (the plants' tiles, the bodies' reach) reads these, not the box
   * round them.
   */
  readonly boxes?: ReadonlyArray<Readonly<CellBox>>;
  /**
   * The derived parts the change makes stale (DERIVED_PART bits of
   * @thirdlight/voxel, from the fields that changed): a client rebuilds
   * only these (only `shader` when only material or wetness changed: the
   * shader data of the chunks within its border of the box, nothing else).
   */
  readonly parts: number;
  /**
   * The distinct material changes (@thirdlight/voxel `materialSwap`: from,
   * to; an undo answers its edit's turned round): what tells a client
   * whether a shader-only change moves cells to another kit's pieces.
   */
  readonly materialSwaps: readonly number[];
  /** The region files rewritten, with their new entity tags. */
  readonly files: ReadonlyArray<{ readonly name: string; readonly etag: string | null }>;
  /** Edits that can still be undone. */
  readonly undoable: number;
  /** Edits undone that can be applied again. */
  readonly redoable: number;
  /** The stroke the command made (a forward op) or took back or applied again (a step): what the project's undo timeline names. */
  readonly stroke: number;
  /** True when this answers a request id seen before (nothing was applied again). */
  readonly duplicated: boolean;
  /** Milliseconds: the apply, and the region and manifest writes. */
  readonly ms: { readonly apply: number; readonly save: number };
  /**
   * A world's folder moved by a delete or a rename, or by a step of one (absent: none): `from` the name it left
   * (null: it came back from a delete), `to` the name it took (null: deleted). A client reading a world by the old
   * name reads it again by the new, or drops it.
   */
  readonly moved?: { readonly from: string | null; readonly to: string | null };
  /** The project commands run with it (a rename's rewrite of the objects naming the world, or their undo or redo), each on the editor's change feed. */
  readonly scenes?: readonly MutationResult[];
  /**
   * `importHeightmap` and a heightmap start only: the image's format as read, and what the write held at most and
   * wrote: image rows held at once, region files in memory at once, tiles (region tile columns) written, chunks built
   * cell by cell and chunks written as one value. The import's memory bound is counted in these, never timed.
   */
  readonly heightmap?: { readonly format: string; readonly rows: number; readonly regions: number; readonly tiles: number; readonly built: number; readonly uniform: number };
  /** A heightmap import or start with a materials image: the columns written by voxel material id (`"<id>": columns`). */
  readonly materials?: Readonly<Record<string, number>>;
  /** `importBiomeMap` (and a layers start with a biome map): the map's colour report (biome-map.ts). */
  readonly biomeMap?: BiomeMapReport;
  /** `importCity`: what the maps held and what was built (city-write.ts). */
  readonly city?: CityReport;
  /** `importVoxels`: the boxes the file held. */
  readonly imported?: { readonly boxes: number };
  /** `writeKitTestScene` only: the scene's box (inclusive) and its labels. */
  readonly scene?: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number]; readonly labels: readonly KitTestLabel[] };
  /** The prop overlays' writes that followed the step (each its own answer, on the editor's feed too). */
  readonly followed?: readonly VoxelCommandApplied[];
  /**
   * A layered world's change: the layer it wrote (a stroke's sculpt layer, the layer a layer op added), and the chunk
   * columns its compile left queued (written later in batches, each on the editors' feed as `compileLayers`); for a
   * column stroke, the samples of the layer's grid it changed.
   */
  /**
   * A layered change: the chunk columns left to the compile, the layer it landed on, the samples a column stroke
   * changed, and the layers that are on above it and hold something where it landed (it may not show under them).
   */
  readonly layers?: { readonly queued: number; readonly layer?: number; readonly samples?: number; readonly over?: readonly number[] };
}

export type VoxelCommandResult = VoxelCommandApplied | { ok: false; error: VoxelWorldError };

/** Which way {@link VoxelWorlds.step} goes: take a stroke back, or apply an undone one again. */
export type VoxelStepDirection = 'undo' | 'redo';

/**
 * One edit in a world's history: its stroke (an id unique in this process, kept through undo and redo), the id of
 * the record that steps it (undo: what it changed, as it was before; redo: what the undo found), the cells it
 * changed, the box it could change and the derived parts it made stale.
 */
export interface HistoryEntry {
  readonly stroke: number;
  readonly id: number;
  readonly cells: number;
  readonly box: Readonly<CellBox>;
  /** The boxes apart, when `box` is the box round more than one (a moving copy's source and destination). */
  readonly boxes?: ReadonlyArray<Readonly<CellBox>>;
  readonly parts: number;
  readonly materialSwaps: readonly number[];
  /** Structure grids' overrides files the stroke changed: their bytes before and after (null: no file). */
  readonly overrides?: ReadonlyArray<{ readonly grid: number; readonly before: Uint8Array | null; readonly after: Uint8Array | null }>;
  /** Splines' record files the stroke changed: their bytes before and after (null: no file). */
  readonly records?: ReadonlyArray<{ readonly entityId: string; readonly before: Uint8Array | null; readonly after: Uint8Array | null }>;
  /** A structure command's writes: the far field under its grids is the command's to build again (its objects may come or go with it). */
  readonly structural?: true;
  /** A water or fog body's write into a layered world's grid (the compile's tail): its step has the compile fold its columns again. */
  readonly media?: true;
  /** The water and fog a stroke wrote after its edit (answered again by its undo and redo). */
  readonly water?: { readonly box: Readonly<CellBox>; readonly parts: number; readonly chunks: ReadonlyArray<readonly [number, number, number]> };
  /** A plant override command's overrides file: its bytes before and after (null: no file). */
  readonly plants?: { readonly before: Uint8Array | null; readonly after: Uint8Array | null };
  /** A stroke into a sculpt layer: the layer, and the record of its dug store (`id` steps its cells store). */
  readonly layer?: { readonly id: number; readonly dug: number };
  /** A layer op: the world's stack before and after it. */
  readonly stack?: { readonly before: LayerStack; readonly after: LayerStack; readonly aside?: LayerAside };
  /**
   * A column stroke (`editLayer`): the layer whose grid tiles its record (`id`) holds, and whether the stroke switched
   * the layer's mask on (a mask painted on a layer that had none: taken off again when an undo leaves it no file).
   */
  readonly columns?: { readonly layer: number; readonly maskMade: boolean };
  /**
   * A change of a layer's source held outside the world (the splines, in the scenes): its undo and redo compile its
   * boxes again from that layer up, reading the source as the project holds it then.
   */
  readonly compile?: { readonly layer: number; readonly boxes: ReadonlyArray<Readonly<CellBox>> };
}

/** A world's stack as its manifest lists it. */
export interface LayerStack {
  readonly layers: readonly VoxelLayer[];
  readonly nextLayer: number;
}

/** A deleted layer's folder, moved aside for its undo: the layer, and where its folder lies meanwhile. */
export interface LayerAside {
  readonly layer: number;
  readonly path: string;
}

/** What a world folder holds as this process last read or wrote it. */
export interface WorldState {
  manifest: VoxelWorldManifest;
  /** Hash of the manifest's bytes. */
  manifestHash: string;
  world: RegionWorld;
  /** The structure grids' region files by grid id (a grid a command made is here before the manifest lists it). */
  grids: Map<number, RegionWorld>;
  /** The prop overlays' region files by lattice (0 the world grid's; opened on first use). */
  props: Map<number, RegionWorld>;
  /** The structure grids' overrides as read or written (read on first use). */
  overrides: Map<number, HeldOverrides>;
  /** The last regenerate's report of each structure grid (memory only: answered again, never stored). */
  reports: Map<number, StructureChangeReport>;
  /** The splines' records as read or written, by object id (read on first use). */
  records: Map<string, HeldRecord>;
  /** The last rewrite's report of each spline (memory only). */
  splineReports: Map<string, SplineChangeReport>;
  undo: UndoStore;
  history: HistoryEntry[];
  /** Strokes undone, newest last: a redo applies the last again; a new edit drops them all. */
  redo: HistoryEntry[];
  /**
   * File stamps (inode, size, change times) of the manifest and every listed
   * region file, by path ('absent' for a missing one): a file whose stamp
   * moved is checked by hash, and one whose bytes differ was changed by
   * someone else (a git checkout, a restore, another program).
   */
  stamps: Map<string, string>;
}

export interface OpenWorld extends WorldState {
  readonly projectId: string;
  readonly name: string;
  readonly dir: string;
  /** The world's far cache folder. */
  readonly farDir: string;
  /** Far cache file tags by path, with the stamp they were taken at. */
  readonly farTags: Map<string, { stamp: string; hash: string }>;
  readonly answers: Map<string, VoxelCommandApplied>;
  queue: Promise<unknown>;
}

/** A far rebuild's answer: the nodes rebuilt (the changed chunks' ancestors), the ms it took, its bricks and fine nodes. */
export type FarRebuilt = { readonly nodes: number; readonly ms: number; readonly bricks?: FarBricksRebuild; readonly fine?: FarBricksRebuild; readonly liquid?: FarChannelRebuild; readonly gas?: FarChannelRebuild };

export const refuse = (code: string, cls: VoxelWorldError['cls'], message: string, path?: string): { ok: false; error: VoxelWorldError } => ({ ok: false, error: { code, cls, message, ...(path !== undefined ? { path } : {}) } });

/** A file of a voxel world that cannot be read: its path in the project's folder, and why. */
export interface UnreadableVoxelFile {
  readonly file: string;
  readonly why: string;
}

export interface VoxelWorldsOptions {
  /** The project's folder (null: the project cannot be opened). */
  projectDir(projectId: string): string | null;
  /** The file operations of region and manifest writes (tests inject failures here). */
  readonly writeOps?: WriteOps;
  /** Store bytes each open world keeps of its clean region files (default {@link REGION_WORLD_RESIDENT_BYTES}). */
  readonly residentBytes?: number;
  /** Bytes of a world's files read in one turn of the thread as it is opened (default `READ_TURN_BYTES`). */
  readonly readTurnBytes?: number;
  /** Where far cache builds and rebuilds run (the backend's worker thread; default this thread). */
  readonly farJobs?: FarCacheJobs;
  /** How long an export waits for a far cache being built (default {@link FAR_EXPORT_WAIT_MS}). */
  readonly farExportWaitMs?: number;
  /** How long a command's far changes wait for more before they are built (default `FAR_FOLLOW_SETTLE_MS`). */
  readonly farFollowSettleMs?: number;
  /** When a layer compile's gathered far changes are built (default `FAR_FOLLOW_BATCH_COLUMNS` chunk columns or `FAR_FOLLOW_BATCH_MS`). */
  readonly farFollowBatch?: FarFollowBatch;
  /**
   * The project's scenes as stored: their voxel world components name each world's bake level (the finest any of them
   * sets; absent: the default, 2 m, no fine level baked).
   */
  scenes?(projectId: string): readonly unknown[];
  /**
   * A world's files were looked at for a page opening it: those that cannot be read, named from the project's folder,
   * and why (none: every listed file reads). The world stays open round them, and nothing writes them.
   */
  onFilesRead?(projectId: string, world: string, unreadable: readonly UnreadableVoxelFile[]): void;
  /** The project's content as stored: the materials and dressings a large-plant brush add grows from (absent: none, so it is refused). */
  content?(projectId: string): unknown;
  /** The game folder, where a list of plants to add is read from (absent: none is). */
  gameDir?(projectId: string): string | null;
  /** A layered world's compile wrote a batch after its command answered: the change the editor's feed names (the chunks to read again). */
  onLayersCompiled?(projectId: string, change: VoxelCommandApplied): void;
  /** A world made a stack kept cells changed by hand over its splines in its base as they were (world cells). */
  onLayerMisfits?(projectId: string, world: string, misfits: ReadonlyArray<{ readonly entityId: string; readonly x: number; readonly y: number; readonly z: number }>): void;
  /** Bytes of the selected layer's cache a world keeps (default `LAYER_CACHE_BUDGET_BYTES`). */
  readonly layerCacheBudgetBytes?: number;
  /** A world's sea set again in its scenes moved its composed cells: the change the editor's feed names (the chunks to read again). */
  onSeaChanged?(projectId: string, change: VoxelCommandApplied): void;
  /** The structures' generator (default the building generator; tests give one of another version). */
  readonly structureGenerator?: StructureGenerator<StructureDefinition>;
}

/**
 * A fine bake under way (voxel-far-fine.ts): it runs outside the world's queue, a region column at a time, each
 * column written in the queue; the chunks commands change meanwhile are built again in each column as it lands (a
 * column read the world's files while they changed).
 */
export interface FineBake {
  readonly level: number;
  readonly changed: ChunkCoord[];
  done: Promise<void>;
  /** Stopped (paused, or the level asked changed): no further column lands; the columns written stay. */
  stopped: boolean;
}

/**
 * A full far cache build under way: it runs outside the world's queue, so
 * commands go on meanwhile; the chunks they change are noted and built
 * again once the new cache has landed, and a change on disk by someone else
 * (`lost`) leaves the new cache stale, built again when next read.
 */
export interface FarBuild {
  readonly changed: Map<string, ChunkCoord>;
  lost: boolean;
  /** Its world was renamed or deleted while it ran: it lands nowhere, and removes what it wrote. */
  cancelled: boolean;
  /** Set to stop it at its next column or file (a pause, a cancel, its world let go of); its folder stays unless cancelled. */
  readonly stop: Int32Array;
  done: Promise<void>;
}

export const worldKey = (w: { projectId: string; name: string }): string => `${w.projectId}\u0000${w.name}`;

export function fileStamp(path: string): string {
  try {
    const s = statSync(path, { bigint: true });
    return `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}`;
  } catch {
    return 'absent';
  }
}

/** The object ids whose records a stepped stroke changed. */
export function strokeRecords(e: HistoryEntry | null): string[] {
  return (e?.records ?? []).map((r) => r.entityId);
}

/** A spline report with its cells' places (metres, a cell's middle). */
export function splineReportAt(r: SplineChangeReport): SplineReportAt {
  const m = VOXEL_SIZE_M;
  const at = (c: { x: number; y: number; z: number }): readonly [number, number, number] => [(c.x + 0.5) * m, (c.y + 0.5) * m, (c.z + 0.5) * m];
  return { ...r, leftAlone: r.leftAlone.map((c) => ({ ...c, at: at(c) })), misfits: r.misfits.map((c) => ({ ...c, at: at(c) })) };
}
