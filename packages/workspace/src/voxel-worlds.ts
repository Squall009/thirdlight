/**
 * A project's voxel worlds, as the backend serves and edits them: each
 * world is a folder `voxels/<name>/` in the project holding `world.json`
 * (its format, id, chunk edge, region layout and footprint, the world
 * grid's region files, its structure grids' region files, and a revision
 * that moves with every applied change), the world grid's region files
 * under `grid-0/` and each structure grid's under `grid-<id>/`. Where a
 * structure grid stands is not the world's to say (its structure object's
 * place and yaw): the files hold only its cells.
 *
 * The manifest says which region files the world has: a region it does not
 * list is all air, and one it lists that is missing or unreadable is
 * damaged (reported, never read as air), so a lost tile cannot pass as
 * empty sky.
 *
 * Edits arrive as commands (`editVoxels`: one stroke command, the same
 * format and the same deterministic apply as everywhere else). A world's
 * edits are taken back and applied again by {@link VoxelWorlds.step}: an
 * undo writes back the record of what its stroke changed and keeps what it
 * found as the redo record; a redo writes that back (the exact voxels the
 * undo took away, no brush run again). The project's one undo
 * (undo-timeline.ts) decides which world's stroke is next. Each command is applied to the world in memory, then its dirty
 * region files and the next revision of the manifest are written as one
 * staged change: every file is written beside its target first, and only
 * when all are on disk are they renamed into place, the manifest last. A
 * failed write leaves files, memory and undo history as before the command;
 * a rename failing midway is reported with the files it reached. A client
 * never writes files: it reads region files by range and re-reads the
 * chunks a command reports changed.
 *
 * Files someone else changes (a git checkout or pull, a restore) are found
 * by their stamps before the next command or read: the world is read again
 * and the command meeting the change is refused (`world_changed`), so no
 * edit is written over files this process has not seen.
 *
 * Commands of one world run one at a time in arrival order. A request id
 * seen again answers the first answer (a resent stroke is not applied
 * twice). Undo records live in memory up to the voxel package's budget (per
 * open world) and spill to the project's cache folder; they last as long as
 * the world is open in this process.
 */
import { forgetSeaColumns, seaColumnsOf, seaSide, worldSeaMask, writeNewestSeaMask } from './voxel-sea';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { REQUEST_ID_RE } from '@thirdlight/project-model/request-id';
import { largePlantTable, plantsByTile, sceneFogBodies, sceneStructures, sceneWaterBodies, placedStructureGrids, structureDefinitionOf, structurePlacements, voxelWorldBakeLevel, voxelWorldBakeLevels, voxelWorldSea, voxelWorldWaterTable, type SceneFogBody, type SceneWaterBody } from '@thirdlight/project-model';
import {
  editLayerOf,
  canonicalEditCommand,
  chunkUndos,
  editBounds,
  editBoxes,
  editChunks,
  materialSwap,
  swapFrom,
  swapTo,
  EditCommandError,
  EditRefused,
  valueRole,
  isLiquidRole,
  fogOwnsCell,
  CellSet,
  WORLD_GRID_ID,
  VOXEL_GRID_ID_MAX,
  FAR_MIN_LEVEL,
  DEFAULT_FAR_BAKE_LEVEL_M,
  farBakeLevelOf,
  VOXEL_SIZE_M,
  BUILDING_GENERATOR,
  gridBoxInWorld,
  GridFrame,
  StructureDefinitionError,
  type GridPlacement,
  type PlacedGrid,
  type StructureDefinition,
  type StructureGenerator,
  type CellBox,
  type ChunkCoord,
  type ChunkUndo,
  type FarSettle,
  SEA_MASK_FILE,
  SEA_COLUMN_CELLS,
  DERIVED_PART,
  type SeaMask,
} from '@thirdlight/voxel';
import { isVoxelWorldOp, type VoxelWorldOp } from '@thirdlight/commands/mutation-ops';
import type { StructureOverrides } from '@thirdlight/voxel';
import { parseOrigin } from '@thirdlight/commands';
import { sha256HexNative } from './digest';
import { commitWorldsStaged, REGION_FILE_NAME_RE, RegionWorld, replaceFile, type StagedFile, type StagedOutcome } from './voxel-world-files';
import { applyStructureChanges, capturedOverrides, readOverrides, StructureWriteRefused, STRUCTURE_OVERRIDES_FILE, type StructureChange, type StructureChangeReport, type StructureGridHost } from './voxel-structure-writes';
import { farBricksFolder } from './voxel-far-bake';
import { FAR_EXPORT_WAIT_MS, farCacheBuildDir, farCacheCut, farCacheDir, farCacheFiles, farCacheStale, FarWorldSource, placedGridChunks, readFarCacheManifest, readSeaMask, swapFarCache, type FarCacheManifest, type FarSea } from './voxel-far-cache';
import { farFineComplete, farFinePending, farFineProgress, rebakeFarFine, startFarFine, writeFarFineColumn, type FarFineResult } from './voxel-far-fine';
import { farColumnsWritten, forgetFarColumns } from './voxel-far-build';
import { farBuildStop, farBuildStopped, stopFarBuild } from './voxel-far-stop';
import { VoxelLightBakes } from './voxel-light-bakes';
import { FarFollow, type FarChannelChunks, type FarChannelsOnly, type FarFollowLanded, type FarRun, type FarTurn } from './voxel-far-follow';
import { farSnapshotDir, snapshotWorld } from './voxel-far-snapshot';
import { inProcessFarJobs, type FarCacheJobs } from './voxel-far-jobs';
import { WaterBodies, type WaterBodyReport, type WaterChange, type WaterWorld } from './voxel-water';
import { chunkCellBoxes, followFog, placeFogBodies, rewriteFog, type FogChange, type FogWrites } from './voxel-fog';
import { followMediaTail, mediaZonesOf } from './voxel-layer-media';
import type { PropGrid } from './voxel-props';
import { fillTableDug, tableGround } from './voxel-water-table';
import { worldSplineChanges } from './spline-commands';
import { applySplineChanges, listedSplineRecords, readSplineRecord, staleSplines, splineRecordFile, SPLINE_RECORDS_FOLDER, type HeldRecord, type SplineChange, type SplineChangeReport } from './voxel-spline-writes';

import { gridFolder, manifestBytes, propsFolder, worldOptions, VOXEL_WORLD_MANIFEST, VOXEL_WORLDS_FOLDER, type VoxelPropOverlay, type VoxelWorldManifest } from './voxel-world-manifest';
import { applyPropWrites, chunksBox, flattenedFiles, PROP_WRITE_PARTS, type PropChunkWrite } from './voxel-props-store';
import { listedPropRegions } from './voxel-world-props';
import { propsRowShown, strokeLayerTarget } from './voxel-world-layers';
import { VoxelWorldLayers } from './voxel-world-layer-ops';
import type { LayerStoreSave } from './voxel-layer-strokes';
import { ANSWERS_KEPT, fileStamp, isFarLevel, NO_CELLS, refuse, splineReportAt, strokeRecords, waitAtMost, worldKey, type FarBuild, type FarRebuilt, type FineBake, type HistoryEntry, type OpenWorld, type RegionFileAnswer, type ShippedWorldFiles, type StructureGridReport, type VoxelCommandApplied, type VoxelCommandResult, type VoxelFarInfo, type VoxelFineBake, type VoxelStepDirection, type VoxelWaterAnswer, type VoxelWorldError, type VoxelWorldInfo, type VoxelWorldsOptions, FOG_WRITE_OP, NO_STROKE, PROPS_WRITE_OP, SEA_CHANGE_OP, SPLINE_WRITE_OP, STRUCTURE_WRITE_OP, WATER_WRITE_OP } from './voxel-world-answers';
import { changedRefusal, fileName, fileTag, FLAT_CACHE_SEGMENTS, OpenWorlds, queued, regionNamed, unreadableFiles } from './voxel-world-open';
import { writeKitTestScene } from './voxel-kit-scene-write';
import { plantCellSource, PLANT_OVERRIDES_FILE, readPlantOverrideBytes, worldPlants } from './voxel-plants';
import { isPlantOp, PLANT_OP_FIELDS, plantOpFlip, plantOverridesDir, plantOverridesHash, type PlantOverridesFlip } from './voxel-plant-ops';

export * from './voxel-world-manifest';
export * from './voxel-world-answers';

/** Refusals of a step that mean the world no longer holds its strokes. */
const STROKES_LOST = new Set(['world_changed', 'world_not_found', 'world_unreadable', 'project_not_found']);

/** A stroke's media side (the water it followed, if any) with the fog that followed it: one box, the parts of both, their chunks. */
function mediaSide(water: VoxelWaterAnswer | undefined, fog: { readonly box: FogWrites['box']; readonly parts: number; readonly chunks: ReadonlyArray<readonly [number, number, number]>; readonly ms: number }): VoxelWaterAnswer {
  const fb = fog.box ?? NO_CELLS;
  if (water === undefined) return { box: fb, parts: fog.parts, chunks: fog.chunks, ms: fog.ms };
  const wb = water.box;
  const box = fb.maxX < fb.minX ? wb : wb.maxX < wb.minX ? fb : { minX: Math.min(wb.minX, fb.minX), minY: Math.min(wb.minY, fb.minY), minZ: Math.min(wb.minZ, fb.minZ), maxX: Math.max(wb.maxX, fb.maxX), maxY: Math.max(wb.maxY, fb.maxY), maxZ: Math.max(wb.maxZ, fb.maxZ) };
  const chunks = [...new Map([...water.chunks, ...fog.chunks].map((c) => [c.join(','), c])).values()];
  return { ...water, box, parts: water.parts | fog.parts, chunks, ms: (water.ms ?? 0) + fog.ms };
}

/** What a world reads of the project's scenes: the scenes' own read (none: no scenes, as a bare world). */
type ScenesOpt = Pick<VoxelWorldsOptions, 'scenes'>;

/** The world's water bodies as the project's scenes hold them now (placed ones only: their seed is their place). */
function waterBodiesOf(opts: ScenesOpt, w: OpenWorld): SceneWaterBody[] {
  return opts.scenes === undefined ? [] : sceneWaterBodies(opts.scenes(w.projectId)).filter((b) => b.body.world === w.name && b.seed !== null);
}

/** The world's fog bodies as the project's scenes hold them now (placed ones only: their position is their box's place). */
function fogBodiesOf(opts: ScenesOpt, w: OpenWorld): SceneFogBody[] {
  return opts.scenes === undefined ? [] : sceneFogBodies(opts.scenes(w.projectId)).filter((b) => b.body.world === w.name && b.at !== null);
}

/** The structure objects of the scenes building in the world. */
function structuresOf(opts: ScenesOpt, w: OpenWorld): ReturnType<typeof sceneStructures> {
  return opts.scenes === undefined ? [] : sceneStructures(opts.scenes(w.projectId)).filter((s) => s.component.world === w.name);
}

/** The world's sea as its scenes set it (null: none). */
function seaSpecOf(opts: ScenesOpt, w: OpenWorld): ReturnType<typeof voxelWorldSea> {
  return opts.scenes === undefined ? null : voxelWorldSea(opts.scenes(w.projectId), w.name);
}

/** Where the world's structure grids stand, from the scenes' structure objects. */
function placementsOf(opts: ScenesOpt, w: OpenWorld): GridPlacement[] {
  return opts.scenes === undefined ? [] : (structurePlacements(opts.scenes(w.projectId)).get(w.name) ?? []);
}

/** Where the world's structure grids stand, each with its structure's box by `gen` (what is carried to a page or a build). */
function placedOf(opts: ScenesOpt, w: OpenWorld, gen: StructureGenerator<StructureDefinition>): PlacedGrid[] {
  return opts.scenes === undefined ? [] : (placedStructureGrids(opts.scenes(w.projectId), gen).get(w.name) ?? []);
}

/** The world's structure grids as the props' and fog bodies' lattice rule reads them, by id. */
function latticeGridsOf(opts: ScenesOpt, w: OpenWorld, gen: StructureGenerator<StructureDefinition>): Map<number, PropGrid> {
  return new Map(placedOf(opts, w, gen).map((g) => [g.gridId, { place: g, box: g.box }]));
}

/** A far cache that could not follow is dropped (the next read builds it whole): why. */
function farDropped(w: OpenWorld, e: unknown): { readonly stale: string } {
  rmSync(w.farDir, { recursive: true, force: true });
  w.farTags.clear();
  return { stale: e instanceof Error ? e.message : String(e) };
}

/** A far cache whose rebuild was stopped serves what it holds until the next read has built it whole. */
function farCut(w: OpenWorld): { readonly stale: string } {
  try {
    farCacheCut(w.farDir);
    return { stale: 'its rebuild was stopped' };
  } catch (e) {
    return farDropped(w, e);
  }
}

/**
 * What a far rebuild reads, taken in the world's queue: the folder of the world's files (a snapshot's for a rebuild
 * outside the queue), where the structure grids stand, the sea's mask over the chunks and the chunks with the sea's
 * rows that flipped.
 */
interface FarRebuildInput {
  readonly dir: string;
  readonly grids: GridPlacement[];
  readonly sea: FarSea | null;
  readonly all: readonly ChunkCoord[];
}

/** Why a far read is answered `far_cache_building`: why the cache is stale, the region columns written, paused or not. */
/** What a write answers of the far cache while the world's far work is paused. */
const FAR_PAUSED_STALE = 'far work is paused: the far cache is built whole once it is resumed';

function farBuildingWords(w: OpenWorld, stale: string, paused: boolean): string {
  const written = farColumnsWritten(farCacheBuildDir(w.farDir));
  return `voxel world ${w.name}'s far cache is being built (${stale}; ${written} region columns written${paused ? '; paused: resume it to go on' : ''}); ask again shortly`;
}

/** The definition of the structure owning grid `id` (canonical, by the generator; null: no object owns it). */
function definitionOf(opts: VoxelWorldsOptions, w: OpenWorld, gen: StructureGenerator<StructureDefinition>, id: number): StructureDefinition | null {
  const s = structuresOf(opts, w).find((x) => x.component.grid === id);
  return s === undefined ? null : gen.canonical(structureDefinitionOf(s.component as unknown as Record<string, unknown>));
}

/**
 * The voxel worlds of every project this process serves, opened on first
 * use and kept current with their folders: before a command, and before
 * the manifest or a region file is served, the files' stamps are checked,
 * and a world whose files someone else changed is read again (its undo
 * history, which describes the old files, is dropped). A command that
 * meets such a change is refused (`world_changed`) once the world is read
 * again, so a client re-reads what changed before it edits.
 */
export class VoxelWorlds {
  /** The worlds open in this process (opened on first use; the voxel queries read through the same open). */
  readonly worlds: OpenWorlds;
  /** Far cache builds running, by world. */
  private readonly farBuilds = new Map<string, FarBuild>();
  /** Builds cancelled while they run (their world renamed or deleted), by the folder they write: a build into it waits for them. */
  private readonly farDraining = new Map<string, Promise<void>>();
  /** Fine bakes running, by world. */
  private readonly fineBakes = new Map<string, FineBake>();
  /** Worlds whose last fine bake failed, with why (keyed as {@link fineBakes}): not started again by a far read. */
  private readonly fineFailed = new Map<string, string>();
  /**
   * Worlds whose far work the editor or a script paused: their whole far build, the far follow of their writes and
   * their fine bake (keyed as {@link fineBakes}: project and world name). Held in memory only, so a build's releases
   * (an import, a rename) keep it; a rename moves it, a delete or the project's close drops it, a restart forgets it.
   */
  private readonly farPaused = new Set<string>();
  /** By project: the world the editor's edit mode is open on, its far rebuilds held ({@link farHold}). */
  private readonly farHeld = new Map<string, string>();
  /** Per project, the bake level each world its scenes name asks, as last seen ({@link scenesChanged}). */
  private readonly bakeAsked = new Map<string, Map<string, number>>();
  /** By project: each world's sea as its scenes last set it (a key: level and material; '' none). */
  private readonly seaAsked = new Map<string, Map<string, string>>();
  private readonly farJobs: FarCacheJobs;
  /** Layered worlds: their stacks' changes and the compile, the one writer of their world grids (voxel-world-layer-ops.ts). */
  readonly layers: VoxelWorldLayers;
  /** The worlds' far light, baked a look at a time (voxel-light-bakes.ts). */
  readonly light: VoxelLightBakes;
  /** The next stroke id: unique in this process, so a stroke named after its world was read again is never another's. */
  private nextStroke = 1;
  /** The generator structure grids are written with. */
  readonly generator: StructureGenerator<StructureDefinition>;
  /** The water bodies' held state (what each owns, its last report): memory only. */
  private readonly water = new WaterBodies();
  /** Per world, the highest structure grid id handed out in this process ({@link nextGridId}). */
  private readonly gridsGiven = new Map<string, number>();

  /** The far rebuilds that follow commands after their answers, and the worlds they are for (by {@link worldKey}). */
  private readonly farGather: FarFollow<FarRebuilt | { readonly stale: string }>;
  private readonly farFollowing = new Map<string, OpenWorld>();

  constructor(private readonly opts: VoxelWorldsOptions) {
    // The seas the scenes set when a world of the project is first read: a sea set by the next command is a change.
    this.worlds = new OpenWorlds(
      opts,
      (projectId) => {
        if (!this.seaAsked.has(projectId) && opts.scenes !== undefined) this.seaAsked.set(projectId, this.seasOf(projectId, voxelWorldBakeLevels(opts.scenes(projectId)).keys()));
      },
      (w, turns) => this.layers.compiler.opening(w, turns),
      // A layered world whose compiled keys do not match its stack compiles those regions again.
      (w) => void queued(w, () => Promise.resolve(this.layers.compiler.opened(w))),
    );
    this.farGather = new FarFollow((...run) => this.farFollowRun(...run), opts.farFollowSettleMs, opts.farFollowBatch);
    this.farJobs = opts.farJobs ?? inProcessFarJobs();
    this.generator = opts.structureGenerator ?? BUILDING_GENERATOR;
    this.light = new VoxelLightBakes({
      projectDir: (projectId) => opts.projectDir(projectId),
      jobs: this.farJobs,
      load: (projectId, name) => this.worlds.load(projectId, name),
      farCurrent: async (w) => {
        await this.farGather.settle(worldKey(w));
        if (this.farStale(w) !== null) await this.buildFar(w).then(() => this.farGather.settle(worldKey(w)));
        return farCacheStale(w.farDir, w.manifest);
      },
      placements: (w) => placementsOf(this.opts, w),
      sea: (w) => this.seaWhole(w),
    });
    this.layers = new VoxelWorldLayers({ opts, farJobs: this.farJobs, load: (projectId, name) => this.worlds.load(projectId, name), openOf: (projectId) => this.worlds.openOf(projectId), refresh: (w) => this.refresh(w), save: (w, layerFiles, layerParts) => this.save(w, undefined, undefined, undefined, layerFiles, layerParts), nextStroke: () => this.nextStroke++, waterWorld: (w) => this.waterWorld(w), waterTable: (w) => (this.opts.scenes === undefined ? null : voxelWorldWaterTable(this.opts.scenes(w.projectId), w.name)), farAfter: (w, before, chunks, batch) => this.farAfter(w, before, chunks, null, true, batch === true), farFlush: (w) => this.farGather.flush(worldKey(w)), splines: (w) => (this.opts.scenes === undefined ? [] : worldSplineChanges(this.opts.scenes(w.projectId), w.name).map((c) => ({ entityId: c.entityId, definition: c.definition! }))), media: async (w) => {
      const lattices = latticeGridsOf(this.opts, w, this.generator);
      return { water: await this.waterWorld(w), bodies: waterBodiesOf(this.opts, w), lattices, fog: placeFogBodies(fogBodiesOf(this.opts, w), lattices) };
    }, mediaZones: (w) => {
      const fog = fogBodiesOf(this.opts, w);
      return mediaZonesOf(waterBodiesOf(this.opts, w), fog.length === 0 ? [] : placeFogBodies(fog, latticeGridsOf(this.opts, w, this.generator)), w.name);
    }, tail: async (w, box) => {
      const bodies = waterBodiesOf(this.opts, w);
      const fog = fogBodiesOf(this.opts, w);
      if (bodies.length === 0 && fog.length === 0) return null;
      const lattices = fog.length === 0 ? new Map<number, PropGrid>() : latticeGridsOf(this.opts, w, this.generator);
      return followMediaTail(this.water, await this.waterWorld(w), w.name, bodies, lattices, placeFogBodies(fog, lattices), box);
    }, seaFlips: (w, chunks) => this.seaFlipChunks(w, chunks), seaSide: (w, chunks) => mediaSide(undefined, seaSide(w.world.opts.grid.shift, chunks)) });
  }

  /**
   * Reads a world again when someone else changed its files; returns the
   * files that changed (empty: none), or why the world cannot be read now
   * (then it is closed, and opened again on next use).
   */
  private async refresh(w: OpenWorld, files?: readonly string[]): Promise<string[] | { ok: false; error: VoxelWorldError }> {
    const changed = this.worlds.changedOnDisk(w, files);
    if (changed.length === 0) return changed;
    // Someone else's change: a far cache being built meanwhile cannot tell which chunks it missed.
    const build = this.farBuilds.get(worldKey(w));
    if (build !== undefined) build.lost = true;
    const projectDir = this.opts.projectDir(w.projectId);
    const state = projectDir === null ? refuse('project_not_found', 'not_found', `project ${w.projectId} cannot be opened`) : await this.worlds.readState(projectDir, w.dir, w.name);
    if ('ok' in state) {
      this.worlds.forget(w);
      return state;
    }
    Object.assign(w, state);
    // What the bodies owned was read from the files as they were.
    this.water.forget(worldKey(w));
    return changed;
  }

  /** The world's manifest and its region files with their entity tags. */
  async info(projectId: string, name: string): Promise<VoxelWorldInfo> {
    const w = await this.worlds.load(projectId, name);
    const refused = (r: { ok: false; error: VoxelWorldError }): typeof r => {
      if (r.error.code === 'world_unreadable') this.opts.onFilesRead?.(projectId, name, [{ file: `${VOXEL_WORLDS_FOLDER}/${name}/${VOXEL_WORLD_MANIFEST}`, why: r.error.message }]);
      return r;
    };
    if ('ok' in w) return refused(w);
    return queued(w, async (): Promise<VoxelWorldInfo> => {
      const fresh = await this.refresh(w);
      if (!Array.isArray(fresh)) return refused(fresh);
      this.opts.onFilesRead?.(projectId, name, unreadableFiles(w));
      const tags = (g: RegionWorld): Array<{ name: string; etag: string | null }> => g.listedRegions().map((file) => ({ name: file, etag: g.files.get(file)?.hash ?? null }));
      const places = placedOf(this.opts, w, this.generator);
      const host = this.gridHost(w);
      return {
        ok: true,
        world: name,
        manifest: w.manifest,
        files: tags(w.world),
        // The props row switched off: the editor draws the world without the overlay (an export bakes it all the same).
        ...(w.props.has(WORLD_GRID_ID) && propsRowShown(w.manifest.layers) ? { props: tags(w.props.get(WORLD_GRID_ID)!) } : {}),
        grids: w.manifest.grids.map((g) => {
          const report = w.reports.get(g.id);
          const place = places.find((p) => p.gridId === g.id);
          let overrides = 0;
          for (const c of host.overrides(g.id).value.chunks.values()) overrides += c.value.count;
          const overlay = w.props.get(g.id);
          return { id: g.id, files: tags(this.gridOf(w, g.id)), ...(overlay !== undefined ? { props: tags(overlay) } : {}), ...(place !== undefined ? { place } : {}), ...(report !== undefined ? { lastRegenerate: this.reportAt(w, report) } : {}), overrides };
        }),
        bodies: await this.waterReports(w),
        splines: [...new Set([...listedSplineRecords(w.dir), ...w.splineReports.keys()])].sort().map((id) => {
          const held = this.recordOf(w, id);
          const report = w.splineReports.get(id);
          let written = 0;
          for (const c of held.value.chunks.values()) written += c.value.count;
          return { entityId: id, written, recordBytes: held.bytes?.length ?? 0, ...(report !== undefined ? { lastWrite: splineReportAt(report) } : {}) };
        }),
      };
    });
  }

  /**
   * Where a region file is and its entity tag (the hash of its bytes as
   * this process wrote or read them). A region the world does not list is
   * not found: a client reads its chunks as air. A listed region that is
   * missing or unreadable is refused as damaged: a client reports its chunks.
   * `gridId`: the grid the file is of (default the world grid); a grid the
   * world does not list has no region.
   */
  async regionFile(projectId: string, name: string, file: string, gridId: number = WORLD_GRID_ID, props = false): Promise<RegionFileAnswer> {
    if (!REGION_FILE_NAME_RE.test(file)) return refuse('invalid_request', 'validation', 'not a region file name', '/file');
    if (!Number.isInteger(gridId) || gridId < 0 || gridId > VOXEL_GRID_ID_MAX) return refuse('invalid_request', 'validation', 'not a grid id', '/grid');
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return w;
    return queued(w, async (): Promise<RegionFileAnswer> => {
      const entry = w.manifest.grids.find((g) => g.id === gridId);
      const listed = props ? ((gridId === WORLD_GRID_ID ? w.manifest.props : entry?.props)?.regions ?? []) : gridId === WORLD_GRID_ID ? w.manifest.regions : (entry?.regions ?? []);
      const key = props ? `${propsFolder(gridId)}/${file}` : gridId === WORLD_GRID_ID ? file : `${gridFolder(gridId)}/${file}`;
      // Only a listed file can be stale here; a file the manifest does not list is no part of the world (a new one comes with a changed manifest).
      const fresh = await this.refresh(w, listed.includes(file) ? [key] : []);
      if (!Array.isArray(fresh)) return fresh;
      const g = props ? w.props.get(gridId) : gridId === WORLD_GRID_ID ? w.world : w.grids.get(gridId);
      const broken = g?.damagedRegions.get(file);
      if (broken !== undefined) return refuse('region_damaged', 'conflict', `voxel world ${name} lists region ${key}, which cannot be read: ${broken}`);
      const f = g?.files.get(file);
      if (g === undefined || f === undefined || f.hash === null) return refuse('region_not_found', 'not_found', `voxel world ${name} has no region ${key}`);
      return { ok: true, path: join(g.dir, file), etag: f.hash };
    });
  }

  /**
   * The world's far cache, current with its revision; when it is missing or
   * stale it is built in the background (commands go on meanwhile, see
   * {@link buildFar}) and the answer is `far_cache_building` until it lands.
   */
  async farInfo(projectId: string, name: string, settle: FarSettle = 'always'): Promise<VoxelFarInfo> {
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return w;
    if (settle === 'unheld' && this.farGather.waits(worldKey(w))) return refuse('far_cache_held', 'conflict', `voxel world ${name}'s far cache waits for its edit mode to be left; ask again then`);
    // What commands left to build goes first: a cache read now is the one they made.
    if (settle !== 'never') await this.farGather.settle(worldKey(w));
    const stale = this.farStale(w);
    if (stale !== null) {
      void this.buildFar(w);
      return refuse('far_cache_building', 'conflict', farBuildingWords(w, stale, this.farPaused.has(worldKey(w))));
    }
    return queued(w, async (): Promise<VoxelFarInfo> => {
      const fresh = await this.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      const now = this.farStale(w);
      if (now !== null) {
        void this.buildFar(w);
        return refuse('far_cache_building', 'conflict', farBuildingWords(w, now, this.farPaused.has(worldKey(w))));
      }
      const files = farCacheFiles(w.farDir).slice(1).map((f) => ({ name: f, etag: this.farTag(w, f) }));
      const manifest = readFarCacheManifest(w.farDir);
      const fine = this.fineState(w, manifest);
      if (fine !== undefined && !fine.baking && !fine.paused && fine.failed === undefined && fine.levels.some((l) => l.done < l.total)) void this.bakeFine(w);
      const follow = this.farGather.last.get(worldKey(w));
      const sea = seaSpecOf(this.opts, w);
      return { ok: true, world: name, manifest, files, ...(fine !== undefined ? { fine: { ...fine, baking: this.fineBakes.has(worldKey(w)) } } : {}), ...(follow !== undefined ? { follow } : {}), ...(sea !== null ? { sea: { level: sea.level, material: sea.material } } : {}) };
    }, 'far-read');
  }

  /**
   * Builds a world's whole far cache unless a build runs already (or the editor paused it): by the far
   * jobs (a worker thread in the backend) into a fresh folder, outside the
   * world's queue, so commands, reads and other worlds go on while it runs.
   * It goes on from what a cut build left in that folder and takes from the
   * cache in use what did not change (voxel-far-build.ts). It lands in the
   * queue: swapped in whole, and the chunks commands changed meanwhile (their
   * columns' files dropped, made again by the next build) handed to the far
   * follow, which builds them on it outside the queue: a compile writing the
   * world while a build ran goes on when it lands, not after its catch-up.
   */
  private buildFar(w: OpenWorld): Promise<void> {
    const key = worldKey(w);
    const had = this.farBuilds.get(key);
    if (had !== undefined) return had.done;
    if (this.farPaused.has(key)) return Promise.resolve();
    const job: FarBuild = { changed: new Map(), lost: false, cancelled: false, stop: farBuildStop(), done: Promise.resolve() };
    const fresh = farCacheBuildDir(w.farDir);
    const drop = (): void => {
      if (this.farBuilds.get(key) === job) this.farBuilds.delete(key);
    };
    job.done = (async () => {
      // A build let go of by a rename or a delete may still write this folder: it ends first.
      await this.farDraining.get(fresh);
      if (farCacheStale(w.farDir, w.manifest) === null) return;
      // The sea's mask first, from the ground: the build composes the sea's cells from it.
      const sea = this.seaWhole(w);
      await this.farJobs.build(w.dir, fresh, placementsOf(this.opts, w), sea, { from: w.farDir, stop: job.stop });
      await queued(w, () => this.farGather.write(worldKey(w), async () => {
        // From here commands see no build under way: theirs rebuild the landed cache themselves.
        drop();
        // The world was let go of (renamed or deleted) while it ran: what it built is no world's.
        if (job.cancelled) {
          rmSync(fresh, { recursive: true, force: true });
          return;
        }
        swapFarCache(fresh, w.farDir);
        w.farTags.clear();
        forgetFarColumns(w.farDir, w.world.store.grid, w.manifest.footprint, job.changed.values());
        writeNewestSeaMask(w, sea?.mask ?? null);
        if (job.lost || job.changed.size === 0) return;
        const changed = [...job.changed.values()];
        // Which of them moved gas is not kept: the gas channel over all of them too. Changes gathered before the build
        // began wait in the follow on an older base than this cache: then they are built here, in the queue.
        if (this.farGather.pending(key)) await this.farRebuild(w, changed, { liquid: [], gas: changed });
        else {
          this.farFollowing.set(key, w);
          this.farGather.add(key, readFarCacheManifest(w.farDir).revision, changed);
        }
      }), 'far-build-land');
      // The fine bake reads a current cache: after the follow has built what changed during the build.
      // An edit mode's strokes wait for the mode to be left: the first far read after it starts the bake.
      if (!job.cancelled && this.wantedBake(w) < FAR_MIN_LEVEL && !this.farGather.waits(key)) void this.farGather.settle(key).then(() => this.bakeFine(w));
    })()
      // A paused build's folder stays for the next to go on from; a failed one's, or one let go of, goes.
      .catch(() => (farBuildStopped(job.stop) && !job.cancelled ? undefined : rmSync(fresh, { recursive: true, force: true })))
      .finally(drop);
    this.farBuilds.set(key, job);
    return job.done;
  }

  /**
   * The kept ancestors of `chunks` built again by the far jobs, in a turn at the cache (`input`: read in the queue
   * before; absent: read now, in the queue; `stop`: set to end it part way); a cache that cannot be is dropped (the
   * next read builds it whole).
   */
  private async farRebuild(w: OpenWorld, chunks: readonly ChunkCoord[], channels: FarChannelChunks = { liquid: [], gas: [] }, input?: FarRebuildInput, stop?: Int32Array): Promise<FarRebuilt | { readonly stale: string }> {
    try {
      const i = input ?? { dir: w.dir, grids: placementsOf(this.opts, w), ...this.seaRebuilt(w, chunks) };
      // A liquid- or gas-only change leaves the ground's columns as they were: no sea column flips, no node or brick changes.
      const r = await this.farJobs.rebuild(i.dir, w.farDir, i.all, i.grids, i.sea, channels, stop);
      writeNewestSeaMask(w, i.sea?.mask ?? null);
      return { nodes: r.rebuilt.length, ms: r.ms, ...(r.bricks !== undefined ? { bricks: r.bricks } : {}), ...(r.fine !== undefined ? { fine: r.fine } : {}), ...(r.liquid !== undefined ? { liquid: r.liquid } : {}), ...(r.gas !== undefined ? { gas: r.gas } : {}) };
    } catch (e) {
      return farBuildStopped(stop) ? farCut(w) : farDropped(w, e);
    }
  }

  /** The far level a world's scenes bake down to (2: the kept levels only). */
  private wantedBake(w: OpenWorld): number {
    return farBakeLevelOf(this.opts.scenes === undefined ? DEFAULT_FAR_BAKE_LEVEL_M : voxelWorldBakeLevel(this.opts.scenes(w.projectId), w.name));
  }

  /** A world's fine bake toward the level its scenes ask, as the far info answers it (undefined: it asks none). */
  private fineState(w: OpenWorld, m: FarCacheManifest): VoxelFineBake | undefined {
    const want = this.wantedBake(w);
    if (want >= FAR_MIN_LEVEL) return undefined;
    const failed = this.fineFailed.get(worldKey(w));
    return { bakeLevel: want, baking: this.fineBakes.has(worldKey(w)), paused: this.farPaused.has(worldKey(w)), ...(failed !== undefined ? { failed } : {}), levels: farFineProgress(m, new FarWorldSource(w.dir, placementsOf(this.opts, w)), want) };
  }

  /** Each world's sea as the project's scenes set it now (a key: level and material; '' none). */
  private seasOf(projectId: string, worlds: Iterable<string>): Map<string, string> {
    const scenes = this.opts.scenes?.(projectId) ?? [];
    return new Map([...worlds].map((world) => {
      const sea = voxelWorldSea(scenes, world);
      return [world, sea === null ? '' : `${sea.level}:${sea.material}`] as const;
    }));
  }

  /**
   * The seas before the first change this process sees of a project none of whose worlds it read yet: a world whose
   * far cache holds no sea mask had none (a sea set now is built in); one with a mask is taken as unchanged (its
   * level is not on disk).
   */
  private seasFirstSeen(projectId: string, seas: ReadonlyMap<string, string>): Map<string, string> {
    const projectDir = this.opts.projectDir(projectId);
    const out = new Map<string, string>();
    for (const [world, sea] of seas) {
      let mask = null;
      try {
        mask = projectDir === null ? null : readSeaMask(farCacheDir(projectDir, world));
      } catch {
        mask = null;
      }
      out.set(world, mask === null ? '' : sea);
    }
    return out;
  }

  /**
   * The project's scenes changed (a command applied): a world whose bake level they ask changed starts baking toward
   * it at once (its far cache built first when it is not current), and a bake toward a level no longer asked stops.
   * Background work: the command has answered; the bake writes a column at a time in the world's queue.
   */
  scenesChanged(projectId: string): void {
    if (this.opts.scenes === undefined) return;
    const asked = new Map([...voxelWorldBakeLevels(this.opts.scenes(projectId))].map(([world, m]) => [world, farBakeLevelOf(m)]));
    const before = this.bakeAsked.get(projectId);
    this.bakeAsked.set(projectId, asked);
    const seas = this.seasOf(projectId, [...asked.keys(), ...(this.seaAsked.get(projectId)?.keys() ?? [])]);
    const seasBefore = this.seaAsked.get(projectId) ?? this.seasFirstSeen(projectId, seas);
    this.seaAsked.set(projectId, seas);
    for (const [world, sea] of seas) {
      const was = seasBefore.get(world) ?? '';
      if (was !== sea) this.seaEdited(projectId, world, was).then((c) => c !== null && this.opts.onSeaChanged?.(projectId, c), () => undefined);
    }
    for (const [world, level] of asked) {
      // First seen: only a world asking a fine level (a bake left part way goes on).
      if (before === undefined ? level >= FAR_MIN_LEVEL : before.get(world) === level) continue;
      this.startFineBake(projectId, world).catch(() => undefined);
    }
  }

  /**
   * The editor pauses, resumes or cancels a world's far work: its whole far build and its fine bake. Paused, what is
   * written stays (a build's region columns, a bake's columns) and nothing more runs (a far read starts nothing);
   * resumed, each goes on from what is written; cancelled, a whole build under way stops and its folder is removed,
   * and the work stays paused until resumed. Answers the far info (`far_cache_building` while no cache is current).
   */
  async farBakeControl(projectId: string, name: string, action: 'pause' | 'resume' | 'cancel'): Promise<VoxelFarInfo> {
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return w;
    const key = worldKey(w);
    if (action === 'resume') {
      this.farPaused.delete(key);
      this.fineFailed.delete(key);
      if (this.farStale(w) !== null) void this.buildFar(w);
      this.startFineBake(projectId, name).catch(() => undefined);
      return this.farInfo(projectId, name);
    }
    this.farPaused.add(key);
    const fine = this.fineBakes.get(key);
    if (fine !== undefined) fine.stopped = true;
    const build = this.farBuilds.get(key);
    if (build !== undefined) stopFarBuild(build.stop);
    // Changes gathered and not built yet are not followed: the cache stays behind and resume builds it whole.
    this.farGather.drop(key);
    if (action === 'cancel') {
      await build?.done.catch(() => undefined);
      await queued(w, () => Promise.resolve(rmSync(farCacheBuildDir(w.farDir), { recursive: true, force: true })));
    }
    return this.farInfo(projectId, name);
  }

  /**
   * The world the editor's edit mode is open on now (null: none): its far rebuilds are held, every stroke gathered, and
   * a project's edit mode left (or opened on another world) builds the last one's in one rebuild (voxel-far-follow.ts).
   */
  farHold(projectId: string, world: string | null): void {
    const had = this.farHeld.get(projectId) ?? null;
    if (had === world) return;
    this.farHeld.delete(projectId);
    if (had !== null) this.farGather.release(worldKey({ projectId, name: had }));
    if (world === null) return;
    this.farHeld.set(projectId, world);
    this.farGather.hold(worldKey({ projectId, name: world }));
  }

  /** A world's fine bake toward the level its scenes ask, started now (its far cache built first where not current). */
  private async startFineBake(projectId: string, name: string): Promise<void> {
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return;
    const key = worldKey(w);
    const level = this.wantedBake(w);
    const running = this.fineBakes.get(key);
    // A bake toward another level stops; the next one starts from the columns written.
    if (running !== undefined && running.level !== level) {
      running.stopped = true;
      await running.done;
      this.fineFailed.delete(key);
    }
    if (level >= FAR_MIN_LEVEL || this.farPaused.has(key)) return;
    await this.farGather.settle(key);
    if (this.farStale(w) !== null) await this.buildFar(w);
    await this.farGather.settle(key);
    await this.bakeFine(w);
  }

  /**
   * Bakes a world's fine levels down to the level its scenes ask unless a bake runs already: the columns not baked
   * yet, in the far jobs (bake threads in the backend) outside the world's queue, each column written in the queue
   * as it lands, so commands go on and a stopped bake goes on from the columns written. A full build of the cache
   * (another revision on disk) stops it; the next read starts it again on the new cache.
   */
  private bakeFine(w: OpenWorld): Promise<void> {
    const key = worldKey(w);
    const had = this.fineBakes.get(key);
    if (had !== undefined) return had.done;
    const level = this.wantedBake(w);
    if (level >= FAR_MIN_LEVEL || this.farPaused.has(key)) return Promise.resolve();
    const job: FineBake = { level, changed: [], done: Promise.resolve(), stopped: false };
    const drop = (): void => {
      if (this.fineBakes.get(key) === job) this.fineBakes.delete(key);
    };
    const current = (): boolean => !this.farBuilds.has(key) && farCacheStale(w.farDir, w.manifest) === null;
    job.done = (async () => {
      const pending = await queued(w, () => Promise.resolve(current() ? farFinePending(startFarFine(w.farDir, level), new FarWorldSource(w.dir, placementsOf(this.opts, w)), level) : []));
      if (pending.length === 0) return;
      for await (const r of this.farJobs.bakeFine(pending.map((t) => ({ worldDir: w.dir, ...t, grids: placementsOf(this.opts, w) })))) {
        if (job.stopped) break;
        const landed = await queued(w, () => this.farGather.write(worldKey(w), () => current() && !job.stopped && this.landFine(w, job, r)), 'far-fine-land');
        if (!landed) break;
      }
    })()
      // Kept and answered (the far info's `failed`, the Inspector's state): a full disk would otherwise fail again
      // at every far read, unseen. The columns written stay; a resume goes on from them.
      .catch((e: unknown) => void this.fineFailed.set(key, e instanceof Error ? e.message : String(e)))
      .finally(drop);
    this.fineBakes.set(key, job);
    return job.done;
  }

  /**
   * A baked column written (in the world's queue), then its nodes over the chunks changed since the bake began built
   * again: it may have read them before they changed. Only its own: a column baked before a change was built again
   * with the change, and one not baked yet reads the chunks as they are.
   */
  private landFine(w: OpenWorld, job: FineBake, r: FarFineResult): boolean {
    writeFarFineColumn(w.farDir, w.world.store.grid, r);
    w.farTags.clear();
    if (job.changed.length > 0) rebakeFarFine(w.dir, w.farDir, job.changed, { level: r.level, rx: r.rx, rz: r.rz }, placementsOf(this.opts, w));
    return true;
  }

  /** A far cache file's tag (the hash of its bytes), taken again only when its stamp moved. */
  private farTag(w: OpenWorld, file: string): string {
    const path = join(w.farDir, file);
    const stamp = fileStamp(path);
    const had = w.farTags.get(path);
    if (had !== undefined && had.stamp === stamp) return had.hash;
    const hash = sha256HexNative(readFileSync(path));
    w.farTags.set(path, { stamp, hash });
    return hash;
  }

  /** Where a far cache file is and its tag (`level`: `L<n>`), when the cache lists it (a stale one is built again meanwhile). */
  async farFile(projectId: string, name: string, level: string, file: string): Promise<RegionFileAnswer> {
    // The sea mask lies beside the levels (`sea/sea.bin` on the route).
    const seaFile = level === 'sea' && file === SEA_MASK_FILE;
    if (!seaFile && (!isFarLevel(level) || !REGION_FILE_NAME_RE.test(file))) return refuse('invalid_request', 'validation', 'not a far cache file name', '/file');
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return w;
    return queued(w, async (): Promise<RegionFileAnswer> => {
      // A stale cache (the world changed on disk) is served as it is while it is built again: a page drawing it
      // keeps the old far field rather than a hole, and the build replaces the folder whole.
      if (this.farStale(w) !== null) void this.buildFar(w);
      const rel = seaFile ? SEA_MASK_FILE : `${level}/${file}`;
      if (!farCacheFiles(w.farDir).includes(rel)) return refuse('region_not_found', 'not_found', `voxel world ${name}'s far cache has no ${rel}`);
      return { ok: true, path: join(w.farDir, rel), etag: this.farTag(w, rel) };
    });
  }

  /**
   * Why a world's far cache must be built whole (null: it need not). A cache
   * behind its world only by the changes its follow has gathered or is
   * building is not: those land on it in seconds, where a whole build of a
   * large world takes many minutes and holds every later change until it
   * lands. A page streaming the far field reads its files between a command
   * and its rebuild all the time, so a read that built whole on that gap
   * left the cache behind for as long as the commands kept coming.
   */
  private farStale(w: OpenWorld): string | null {
    const stale = farCacheStale(w.farDir, w.manifest);
    const key = worldKey(w);
    const base = stale === null || !this.farGather.pending(key) ? undefined : this.farGather.before(key);
    if (base === undefined) return stale;
    let at: number;
    try {
      at = readFarCacheManifest(w.farDir).revision;
    } catch {
      return stale;
    }
    // At the revision the follow began from (or one it already wrote since), and stale in nothing but its revision.
    return at >= base && at <= w.manifest.revision && farCacheStale(w.farDir, { ...w.manifest, revision: at }) === null ? null : stale;
  }

  /**
   * After a change written in full: the far cache's ancestors of the
   * changed chunks rebuilt (it was current before the change) by the far
   * jobs, off the event loop; while a full build runs, the chunks join it
   * instead; else the reason it is now stale (built again whole when next
   * read).
   */
  private async farAfter(w: OpenWorld, before: number, chunks: ReadonlyArray<readonly [number, number, number]>, only: FarChannelsOnly | null = null, gasMoved = true, batch = false): Promise<VoxelCommandApplied['far']> {
    // A column of a fine bake under way may have read these chunks before they changed: built again when it lands
    // (fine bricks read no liquid or gas: a change of only those is not one for them).
    if (only === null) this.fineBakes.get(worldKey(w))?.changed.push(...chunks.map(([cx, cy, cz]) => ({ cx, cy, cz })));
    const build = this.farBuilds.get(worldKey(w));
    if (build !== undefined) {
      for (const [cx, cy, cz] of chunks) build.changed.set(`${cx},${cy},${cz}`, { cx, cy, cz });
      return { stale: 'the far cache is being built; this change is built into it when it lands' };
    }
    const key = worldKey(w);
    // Paused: the cache is left behind (stale by its revision) and built whole once on resume.
    if (this.farPaused.has(key)) return { stale: FAR_PAUSED_STALE };
    // Changes gathered and not built yet: the cache is still at the revision the first of them found.
    const base = this.farGather.before(key) ?? before;
    // A rebuild under way found the cache current when it began, and the revision it writes is not this change's
    // base: what is gathered now is built on what it wrote, once it lands.
    if (!this.farGather.building(key)) {
      const stale = farCacheStale(w.farDir, { ...w.manifest, revision: base });
      if (stale === 'not built') return null;
      if (stale !== null) return { stale };
    }
    this.farFollowing.set(key, w);
    const coords = chunks.map(([cx, cy, cz]) => ({ cx, cy, cz }));
    // A layer compile's batch is gathered by the far follow's batch rule (voxel-far-follow.ts), a command's by its settle.
    return { queued: batch ? this.farGather.addBatch(key, before, coords) : this.farGather.add(key, before, coords, only, gasMoved) };
  }

  /**
   * A world's gathered far changes built (voxel-far-follow.ts). In the world's queue only what must see the world
   * whole: whether the cache can follow, the sea's mask over the chunks, the world's files linked as they stand
   * (voxel-far-snapshot.ts) and this rebuild's turn at the cache. The rebuild reads the linked files outside the
   * queue, so commands and compile batches are never queued behind it; what was written meanwhile is gathered for the
   * next rebuild, built on what this one wrote, and this one records the revision before it.
   */
  private async farFollowRun(key: string, before: number, chunks: ChunkCoord[], channels: FarChannelChunks, run: FarRun): Promise<FarFollowLanded<FarRebuilt | { readonly stale: string }>> {
    const w = this.farFollowing.get(key);
    if (w === undefined) return { result: null, revision: null };
    const snapshot = farSnapshotDir(w.farDir);
    const start = await queued(
      w,
      async (): Promise<{ landed: FarFollowLanded<FarRebuilt | { readonly stale: string }> } | { input: FarRebuildInput; turn: FarTurn }> => {
        const build = this.farBuilds.get(key);
        if (build !== undefined) {
          for (const c of [...chunks, ...channels.liquid, ...channels.gas]) build.changed.set(`${c.cx},${c.cy},${c.cz}`, c);
          return { landed: { result: { stale: 'the far cache is being built; these changes are built into it when it lands' }, revision: null } };
        }
        const stale = farCacheStale(w.farDir, { ...w.manifest, revision: before });
        if (stale === 'not built') return { landed: { result: null, revision: null } };
        if (stale !== null) return { landed: { result: { stale }, revision: null } };
        if (farBuildStopped(run.stop)) return { landed: { result: farCut(w), revision: null } };
        try {
          snapshotWorld(w.dir, { ...w.manifest, revision: run.behind() ?? w.manifest.revision }, snapshot);
          const input: FarRebuildInput = { dir: snapshot, grids: placementsOf(this.opts, w), ...this.seaRebuilt(w, chunks) };
          return { input, turn: this.farGather.turn(key) };
        } catch (e) {
          rmSync(snapshot, { recursive: true, force: true });
          return { landed: { result: farDropped(w, e), revision: null } };
        }
      },
      'far-follow-snapshot',
    );
    if ('landed' in start) return start.landed;
    try {
      await start.turn.ready;
      const r = await this.farRebuild(w, chunks, channels, start.input, run.stop);
      // What changes gathered meanwhile are checked against: the revision the rebuild read, as its manifest holds it.
      return { result: r, revision: 'stale' in r ? null : readFarCacheManifest(w.farDir).revision };
    } finally {
      rmSync(snapshot, { recursive: true, force: true });
      start.turn.end();
    }
  }

  /**
   * Builds now what commands left for a world's far cache and answers once it landed: the rebuild's answer (null: none
   * waited, or the world has no far cache). Benches and tests read the far cache current with it.
   */
  async farSettled(projectId: string, world: string): Promise<FarRebuilt | { readonly stale: string } | null> {
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return null;
    return this.farGather.settle(worldKey(w));
  }

  /**
   * What an export ships of a world: its manifest fields and every listed
   * region file with its path, length and hash, read in one queued step (no
   * command half applied). A listed file that is missing or damaged refuses
   * it: an export never ships a world with holes. A far cache being built
   * is waited for outside the queue (commands go on) up to the export's
   * wait; one still not current then is left out, and `farNote` says so.
   */
  async shippedFiles(projectId: string, name: string): Promise<ShippedWorldFiles> {
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return { ok: false, code: w.error.code, message: w.error.message };
    const wait = this.opts.farExportWaitMs ?? FAR_EXPORT_WAIT_MS;
    const t0 = performance.now();
    // A layered world ships its compiled result: the compile (its media tail in each batch's write) lands first, then the far field follows it.
    await this.layers.settled(projectId, name);
    await this.farGather.settle(worldKey(w));
    if (this.farStale(w) !== null) await waitAtMost(this.buildFar(w).then(() => this.farGather.settle(worldKey(w))), wait);
    if (this.wantedBake(w) < FAR_MIN_LEVEL && farCacheStale(w.farDir, w.manifest) === null) await waitAtMost(this.bakeFine(w), Math.max(0, wait - (performance.now() - t0)));
    return queued(w, async (): Promise<ShippedWorldFiles> => {
      const fresh = await this.refresh(w);
      if (!Array.isArray(fresh)) return { ok: false, code: fresh.error.code, message: fresh.error.message };
      const m = w.manifest;
      const files: Array<{ name: string; path: string; digest: string; byteLength: number }> = [];
      // Each lattice's prop overlay ships laid into its region files (written into the project's cache), never apart.
      const flatDir = (id: number): string => join(this.opts.projectDir(w.projectId) ?? w.dir, ...FLAT_CACHE_SEGMENTS, w.name, gridFolder(id));
      const flat = await flattenedFiles(w.world, w.props.get(WORLD_GRID_ID), flatDir(WORLD_GRID_ID));
      for (const file of w.world.listedRegions()) {
        const broken = w.world.damagedRegions.get(file);
        const f = w.world.files.get(file);
        if (broken !== undefined || f === undefined || f.hash === null) return { ok: false, code: 'region_damaged', message: `voxel world ${name} lists region ${file}, which cannot be read${broken !== undefined ? `: ${broken}` : ''}` };
        const path = join(w.world.dir, file);
        files.push(flat.get(file) !== undefined ? { name: file, ...flat.get(file)! } : { name: file, path, digest: f.hash, byteLength: statSync(path).size });
      }
      // A region only the overlay holds cells in ships as its flattened file.
      for (const [file, f] of flat) if (!files.some((x) => x.name === file)) files.push({ name: file, ...f });
      files.sort((a, b) => (a.name < b.name ? -1 : 1));
      // Each placed structure grid ships its region files as the world grid's are, with its place (never resampled into the world grid).
      const grids: NonNullable<Extract<ShippedWorldFiles, { ok: true }>['grids']> = [];
      for (const place of placedOf(this.opts, w, this.generator)) {
        if (!m.grids.some((g) => g.id === place.gridId)) continue;
        const rw = this.gridOf(w, place.gridId);
        const gridFiles: (typeof grids)[number]['files'] = [];
        const gridFlat = await flattenedFiles(rw, w.props.get(place.gridId), flatDir(place.gridId));
        for (const file of rw.listedRegions()) {
          const broken = rw.damagedRegions.get(file);
          const f = rw.files.get(file);
          if (broken !== undefined || f === undefined || f.hash === null) return { ok: false, code: 'region_damaged', message: `voxel world ${name} lists region ${gridFolder(place.gridId)}/${file}, which cannot be read${broken !== undefined ? `: ${broken}` : ''}` };
          const path = join(rw.dir, file);
          gridFiles.push(gridFlat.get(file) !== undefined ? { name: file, ...gridFlat.get(file)! } : { name: file, path, digest: f.hash, byteLength: statSync(path).size });
        }
        for (const [file, f] of gridFlat) if (!gridFiles.some((x) => x.name === file)) gridFiles.push({ name: file, ...f });
        gridFiles.sort((a, b) => (a.name < b.name ? -1 : 1));
        grids.push({ id: place.gridId, position: [place.position[0], place.position[1], place.position[2]], yawRad: place.yawRad, box: { ...place.box }, files: gridFiles });
      }
      // The large plants ship as the world row's list, overrides applied (the overrides themselves never ship).
      const placed = worldPlants(w.dir)?.plants ?? [];
      const plants = [...plantsByTile(placed).values()].flatMap((t) => t.plants);
      const withGrids = { ...(grids.length > 0 ? { grids } : {}), ...(plants.length > 0 ? { plants } : {}) };
      const stale = farCacheStale(w.farDir, m);
      if (stale !== null) {
        if (this.farStale(w) !== null) void this.buildFar(w);
        const shipped = { world: name, worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint, revision: m.revision };
        return { ok: true, world: shipped, files, ...withGrids, farNote: `voxel world ${name} ships without its far field: its far cache is still being built (${stale}); export again once it is built to draw the world past its load ring` };
      }
      const far = readFarCacheManifest(w.farDir);
      // The fine levels ship only whole, and only down to the level the scenes ask (a finer bake held stays home).
      const want = this.wantedBake(w);
      const fine = want < FAR_MIN_LEVEL ? farFineComplete(far, new FarWorldSource(w.dir, placementsOf(this.opts, w)), want) : [];
      const fineFolders = new Set(fine.map((l) => `${farBricksFolder(l)}/`));
      const farFiles = farCacheFiles(w.farDir)
        .slice(1)
        .filter((f) => {
          if (f === SEA_MASK_FILE) return true;
          const level = Number(/^[LBQG](\d+)\//.exec(f)?.[1] ?? NaN);
          return level >= far.minLevel || fineFolders.has(f.slice(0, f.indexOf('/') + 1));
        })
        .map((f) => {
          const path = join(w.farDir, f);
          return { name: f, path, digest: this.farTag(w, f), byteLength: statSync(path).size };
        });
      const shipped = { world: name, worldId: m.worldId, edge: m.edge, layout: m.layout, footprint: m.footprint, revision: m.revision };
      const farOut = { minLevel: far.minLevel, maxLevel: far.maxLevel, files: [...farFiles, ...this.light.shipped(w)], ...(fine.length > 0 ? { bakeLevel: Math.min(...fine) } : {}) };
      if (want < FAR_MIN_LEVEL && fine.length === 0) {
        void this.bakeFine(w);
        return { ok: true, world: shipped, files, ...withGrids, far: farOut, farNote: `voxel world ${name} ships without its baked fine levels (bake level ${VOXEL_SIZE_M * 2 ** want} m): they are still being baked; until an export ships them the game draws its mesh rings past the detail ring (or builds fine bricks on WebGPU where the world's fine build is compute): export again once the bake is done` };
      }
      return { ok: true, world: shipped, files, ...withGrids, far: farOut };
    });
  }

  /**
   * Applies a voxel command envelope (`op`, `projectId`, optional
   * `requestId`, `origin` and `expectedRevision`, `args`: `{ world, command }` for an edit). A command that changes
   * nothing is refused with `no_change`; one whose `expectedRevision` is not the world's revision is refused with
   * `revision_conflict` (the world's current revision named), the way project commands are.
   */
  async command(projectId: string, envelope: Record<string, unknown>): Promise<VoxelCommandResult> {
    const op = envelope.op;
    if (!isVoxelWorldOp(op)) return refuse('invalid_request', 'validation', 'not a voxel world op', '/op');
    // A new, deleted or renamed world, or a heightmap imported, is a step of the project's undo line (voxel-world-create.ts, voxel-world-names.ts, heightmap-import.ts), not an edit of an open world.
    if (op === 'createVoxelWorld' || op === 'deleteVoxelWorld' || op === 'renameVoxelWorld' || op === 'importHeightmap' || op === 'importBiomeMap' || op === 'importCity' || op === 'importVoxels') return refuse('invalid_request', 'validation', `${op} runs on the project undo line`, '/op');
    if (envelope.projectId !== projectId) return refuse('invalid_request', 'validation', 'projectId must name the project of the route', '/projectId');
    const rid = envelope.requestId;
    if (rid !== undefined && (typeof rid !== 'string' || !REQUEST_ID_RE.test(rid))) return refuse('invalid_request', 'validation', 'requestId must be req- + 32 hex', '/requestId');
    if (envelope.origin !== undefined) {
      const origin = parseOrigin(envelope.origin);
      if (!origin.ok) return refuse('invalid_request', 'validation', origin.error.message, origin.error.path ?? '/origin');
    }
    const expected = envelope.expectedRevision;
    if (expected !== undefined && (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0)) return refuse('invalid_request', 'validation', "expectedRevision is the world's revision (a whole number ≥ 0)", '/expectedRevision');
    const args = envelope.args;
    if (typeof args !== 'object' || args === null || Array.isArray(args)) return refuse('invalid_request', 'validation', 'args must be an object', '/args');
    const a = args as Record<string, unknown>;
    const allowed = op === 'editVoxels' || op === 'editLayer' ? ['world', 'command'] : op === 'rewriteSplines' ? ['world'] : op === 'addVoxelLayer' ? ['world', 'kind', 'name', 'below'] : op === 'setVoxelLayer' ? ['world', 'layer', 'on', 'name', 'biomes'] : op === 'moveVoxelLayer' ? ['world', 'layer', 'below'] : op === 'deleteVoxelLayer' ? ['world', 'layer'] : op === 'setMaterialGroups' ? ['world', 'groups', 'seed'] : isPlantOp(op) ? PLANT_OP_FIELDS[op] : ['world', 'origin', 'material'];
    const extra = Object.keys(a).find((k) => !allowed.includes(k));
    if (extra !== undefined) return refuse('invalid_request', 'validation', `unknown field ${extra}`, `/args/${extra}`);
    if (typeof a.world !== 'string') return refuse('invalid_request', 'validation', 'args.world names the voxel world', '/args/world');
    const w = await this.worlds.load(projectId, a.world);
    if ('ok' in w) return w;
    if (op === 'rewriteSplines') {
      // Read when the stroke runs, so the scenes it writes from are those of the commands before it.
      return queued(w, () => {
        const changes = worldSplineChanges(this.opts.scenes?.(projectId) ?? [], w.name);
        if (changes.length === 0) return Promise.resolve(refuse('no_change', 'validation', `no spline of the project writes into voxel world ${w.name}`));
        return this.apply(w, SPLINE_WRITE_OP, { changes }, rid ?? null, expected as number | undefined);
      });
    }
    return queued(w, () => this.apply(w, op, a, rid ?? null, expected as number | undefined));
  }

  /**
   * The splines writing into `world` whose record a rewrite would change (their object ids, sorted): what the
   * project's Problems name on open. Nothing is written; a world that cannot be opened answers none.
   */
  async staleSplines(projectId: string, world: string): Promise<string[]> {
    const changes = worldSplineChanges(this.opts.scenes?.(projectId) ?? [], world);
    if (changes.length === 0) return [];
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return [];
    // A layered world's splines are its spline layer's, compiled from the scenes as they are: never stale, no record.
    if (w.manifest.layers !== undefined) return [];
    return queued(w, () => staleSplines({ world: w.world, record: (id) => this.recordOf(w, id) }, changes));
  }

  /**
   * A structure command's writes to a world's grids (voxel-structure-writes.ts) as one stroke: every change's
   * region files, overrides files and the next manifest in one staged write; one undo takes them all back. The
   * answer names each grid's cells, kept and absorbed overrides and misfits; a world grid edit is not one of them.
   */
  async writeStructures(projectId: string, world: string, changes: readonly StructureChange[], requestId: string | null): Promise<VoxelCommandResult> {
    if (changes.length === 0) return refuse('no_change', 'validation', 'no structure to write');
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, () => this.apply(w, STRUCTURE_WRITE_OP, { changes }, requestId));
  }

  /**
   * A command's splines written into a world (voxel-spline-writes.ts) as one stroke: what each wrote put back where
   * it still holds it, its new course written, the region files and the record files in one staged write. The answer
   * names each spline's cells, those left alone and the fit rule's misfits.
   */
  async writeSplines(projectId: string, world: string, changes: readonly SplineChange[], requestId: string | null): Promise<VoxelCommandResult> {
    if (changes.length === 0) return refuse('no_change', 'validation', 'no spline to write');
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, () => this.apply(w, SPLINE_WRITE_OP, { changes }, requestId));
  }

  /**
   * A command's water as one stroke of the world (voxel-water.ts): the bodies it made, changed, moved or deleted
   * (`changes`, as the scenes held them before and hold them now) written again or cleared, then every other body
   * of the world whose reach `boxes` meet (the world cells under the structures it wrote) followed round them. The
   * answer's `water.bodies` reports each body; `no_change` when no cell changes.
   */
  async writeWater(projectId: string, world: string, changes: readonly WaterChange[], boxes: readonly CellBox[], requestId: string | null): Promise<VoxelCommandResult> {
    if (changes.length === 0 && boxes.length === 0) return refuse('no_change', 'validation', 'no water to write');
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, () => this.apply(w, WATER_WRITE_OP, { changes, boxes }, requestId));
  }

  /**
   * A command's fog as one stroke of the world (voxel-fog.ts): the bodies it made, changed, moved or deleted
   * (`changes`, as the scenes held them before and hold them now) written again over the boxes they left and
   * stand in (each in its lattice: voxel-fog.ts), and every body's box where `boxes` (the world cells the command's
   * structures, splines and water wrote) or `gridChunks` (by structure grid, its chunks the command's structures
   * wrote) meet it. `no_change` when no cell changes.
   */
  async writeFog(projectId: string, world: string, changes: readonly FogChange[], boxes: readonly CellBox[], gridChunks: ReadonlyMap<number, ReadonlyArray<readonly [number, number, number]>>, requestId: string | null): Promise<VoxelCommandResult> {
    if (changes.length === 0 && boxes.length === 0 && gridChunks.size === 0) return refuse('no_change', 'validation', 'no fog to write');
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, () => this.apply(w, FOG_WRITE_OP, { changes, boxes, gridChunks }, requestId));
  }

  /**
   * The stamped objects' cells written into the world's prop overlays (voxel-props.ts decides them: each chunk's
   * cells as its lattice's placements give them), only where they differ, the overlays' files and the next manifest
   * in one staged write. On no line of strokes: an undo or redo writes the overlays again from the records. The
   * answer names the world chunks and each grid's chunks that changed, read composed by every reader, and their far
   * field follows (a grid's chunks: the world chunks where it stands). `no_change` when no chunk differs.
   */
  async writeProps(projectId: string, world: string, writes: readonly PropChunkWrite[], requestId: string | null): Promise<VoxelCommandResult> {
    if (writes.length === 0) return refuse('no_change', 'validation', 'no prop cells to write');
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async (): Promise<VoxelCommandResult> => {
      const fresh = await this.refresh(w);
      if (!Array.isArray(fresh)) return fresh;
      if (fresh.length > 0) return changedRefusal(w, fresh);
      const t0 = performance.now();
      let changed: PropChunkWrite[];
      try {
        changed = await applyPropWrites((id) => this.propsOf(w, id), writes);
      } catch (e) {
        return refuse('region_damaged', 'conflict', `voxel world ${w.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
      if (changed.length === 0) return refuse('no_change', 'validation', 'the prop overlays already hold these cells: nothing to write');
      const t1 = performance.now();
      const before = w.manifest.revision;
      const saved = this.save(w);
      for (const o of w.props.values()) o.trim();
      if (!saved.ok) {
        // The overlays are read again as their files hold them. Nothing puts the cells of this write back: a later write
        // rewrites only the placements it changes, so the refusal is answered and the overlay stays out of step until then.
        const again = await this.refresh(w);
        if (!Array.isArray(again)) return again;
        if (saved.kind === 'external') return changedRefusal(w, saved.changed);
        w.props = new Map();
        return refuse('write_failed', 'internal', `voxel world ${w.name}: ${saved.why}`);
      }
      const at = (id: number): Array<readonly [number, number, number]> => changed.filter((c) => c.grid === id).map((c) => [c.cx, c.cy, c.cz] as const);
      const chunks = at(WORLD_GRID_ID);
      const gridIds = [...new Set(changed.map((c) => c.grid).filter((g) => g !== WORLD_GRID_ID))].sort((x, y) => x - y);
      // A grid's overlay is drawn far where the grid stands: the world chunks under it are built again.
      const under = gridIds.length === 0 || farCacheStale(w.farDir, w.manifest) === 'not built' ? [] : placedGridChunks(w.dir, placementsOf(this.opts, w).filter((p) => gridIds.includes(p.gridId)));
      const far = await this.farAfter(w, before, [...chunks, ...under]);
      const files = [...saved.tags].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([name, etag]) => ({ name, etag }));
      const answer: VoxelCommandApplied = {
        ok: true,
        op: PROPS_WRITE_OP,
        requestId,
        world: w.name,
        before,
        revision: w.manifest.revision,
        far,
        cells: changed.length,
        chunks,
        ...(gridIds.length > 0 ? { grids: gridIds.map((grid) => ({ grid, chunks: at(grid) })) } : {}),
        box: chunksBox(w.world.opts.grid.shift, chunks.map(([cx, cy, cz]) => ({ cx, cy, cz }))),
        parts: PROP_WRITE_PARTS,
        materialSwaps: [],
        files,
        undoable: w.history.length,
        redoable: w.redo.length,
        stroke: NO_STROKE,
        duplicated: false,
        ms: { apply: t1 - t0, save: performance.now() - t1 },
      };
      return answer;
    }, 'props-write');
  }

  /**
   * The next free structure grid id of a world, given out once: one above every id the world's manifest lists, the
   * project's structure objects name, a command made in this process and this process gave out before. So an id is
   * never given again while this backend runs, which is as long as an undo can bring back a deleted structure (the
   * project's undo is held in this process); after a restart nothing can bring one back, and the ids its files and
   * objects hold are skipped.
   */
  async nextGridId(projectId: string, world: string): Promise<number | { ok: false; error: VoxelWorldError }> {
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return w;
    return queued(w, async () => {
      const key = worldKey(w);
      let top = this.gridsGiven.get(key) ?? 0;
      for (const g of w.manifest.grids) top = Math.max(top, g.id);
      for (const id of w.grids.keys()) top = Math.max(top, id);
      for (const s of structuresOf(this.opts, w)) top = Math.max(top, s.component.grid);
      if (top >= VOXEL_GRID_ID_MAX) return refuse('grid_ids_exhausted', 'conflict', `voxel world ${world} has given out every grid id`);
      this.gridsGiven.set(key, top + 1);
      return top + 1;
    });
  }

  /**
   * The world chunks each placed structure grid lies over, by grid (what the far build reads of it), from the grids'
   * files as they are now; empty while the world has no far cache (nothing to build again). Read outside the world's
   * queue (a structure's move must not wait for a far rebuild under way there; region files are replaced whole, so a
   * read sees a file before or after a write).
   */
  async gridFarChunks(projectId: string, world: string, places: readonly GridPlacement[]): Promise<Map<number, Array<readonly [number, number, number]>>> {
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w) return new Map();
    return farCacheStale(w.farDir, w.manifest) === 'not built' ? new Map() : new Map(places.map((p) => [p.gridId, placedGridChunks(w.dir, [p])]));
  }

  /**
   * The world's far cache to be built again over `chunks` with the structure grids where their objects stand then (a
   * structure made, moved, turned or deleted: no voxel of the world grid changed): gathered, not waited for, outside
   * the world's queue, so a drag's moves gather into one rebuild while each is answered. Null: no far cache yet.
   */
  async farFollow(projectId: string, world: string, chunks: ReadonlyArray<readonly [number, number, number]>): Promise<VoxelCommandApplied['far']> {
    const w = await this.worlds.load(projectId, world);
    if ('ok' in w || chunks.length === 0) return null;
    // No world grid cell changed, and the far gas channel reads only the world grid's: it stays as it is.
    return this.farAfter(w, w.manifest.revision, [...new Map(chunks.map((c) => [c.join(','), c])).values()], null, false);
  }

  /**
   * Takes back (`undo`) or applies again (`redo`) one of a world's strokes: `stroke` must be the newest of the
   * world's undoable strokes (undo) or of its undone ones (redo); anything else, or a stroke whose record is lost,
   * is refused `history_gone` (the world was read again, closed or deleted since, or the stroke was stepped by
   * someone else), so a caller holding an order of strokes can skip it. Derived data follows as for an edit: the
   * answer names the stroke's chunks, box, parts and material changes.
   */
  async step(projectId: string, world: string, direction: VoxelStepDirection, stroke: number, requestId: string | null): Promise<VoxelCommandResult> {
    const w = await this.worlds.load(projectId, world);
    const r = 'ok' in w ? w : await queued(w, () => this.apply(w, direction, {}, requestId, undefined, stroke));
    // A world deleted, unreadable or changed on disk (read again: its history cleared) holds none of its strokes now.
    if (!r.ok && STROKES_LOST.has(r.error.code)) return refuse('history_gone', 'conflict', `stroke ${stroke} of voxel world ${world} cannot be ${direction === 'undo' ? 'undone' : 'redone'}: ${r.error.message}`);
    return r;
  }

  /**
   * Where a stroke stands in a world this process has open: `undo` while it can be undone, `redo` while it is undone
   * and can be applied again, null when the world holds it no longer (read again, closed, or never). Read without
   * waiting for the world's queue: a step under way may have taken it off one stack and not put it on the other yet.
   */
  strokeSide(projectId: string, world: string, stroke: number): VoxelStepDirection | null {
    const w = this.worlds.openNow(projectId, world);
    if (w === null) return null;
    if (w.history.some((e) => e.stroke === stroke)) return 'undo';
    return w.redo.some((e) => e.stroke === stroke) ? 'redo' : null;
  }

  /** The stroke a step of a world this process has open would take next: its newest undoable one, or the last undone (null: none, or not open). */
  newestStroke(projectId: string, world: string, side: VoxelStepDirection = 'undo'): number | null {
    const w = this.worlds.openNow(projectId, world);
    return (side === 'undo' ? w?.history : w?.redo)?.at(-1)?.stroke ?? null;
  }

  /** Drops a world's undone strokes (a new edit elsewhere in the project's one timeline ends their redo). */
  clearRedo(projectId: string, world: string): Promise<void> {
    const w = this.worlds.openNow(projectId, world);
    if (w === null) return Promise.resolve();
    return queued(w, async () => {
      for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
    });
  }

  private async apply(w: OpenWorld, op: VoxelWorldOp | VoxelStepDirection | typeof STRUCTURE_WRITE_OP | typeof SPLINE_WRITE_OP | typeof WATER_WRITE_OP | typeof FOG_WRITE_OP, a: Record<string, unknown>, requestId: string | null, expectedRevision?: number, stroke?: number): Promise<VoxelCommandResult> {
    if (requestId !== null) {
      const seen = w.answers.get(requestId);
      if (seen !== undefined) return { ...seen, duplicated: true };
    }
    const fresh = await this.refresh(w);
    if (!Array.isArray(fresh)) return fresh;
    if (fresh.length > 0) return changedRefusal(w, fresh);
    if (expectedRevision !== undefined && expectedRevision !== w.manifest.revision) {
      return { ok: false, error: { code: 'revision_conflict', cls: 'conflict', message: `voxel world ${w.name} is at revision ${w.manifest.revision}, not ${expectedRevision}: read the world again, then send the edit again`, expectedRevision, currentRevision: w.manifest.revision } };
    }
    const layered = w.manifest.layers !== undefined;
    // A layered world's hand edits land on its layers, and its layer ops change its stack: the compile writes its grid.
    if (op === 'addVoxelLayer') return this.layers.strokes.add(w, a, requestId);
    if (op === 'setVoxelLayer') return this.layers.strokes.set(w, a, requestId);
    if (op === 'moveVoxelLayer') return this.layers.strokes.move(w, a, requestId);
    if (op === 'deleteVoxelLayer') return this.layers.strokes.remove(w, a, requestId);
    if (op === 'setMaterialGroups') return this.layers.strokes.setGroups(w, a, requestId);
    if (op === 'editLayer') return this.layers.columns.stroke(w, a, requestId);
    if (op === SPLINE_WRITE_OP && layered) return this.layers.splines.write(w, a.changes as readonly SplineChange[], requestId);
    if ((op === 'undo' || op === 'redo') && layered) {
      const top = (op === 'undo' ? w.history : w.redo).at(-1);
      const [from, to] = op === 'undo' ? [w.history, w.redo] : [w.redo, w.history];
      if (top !== undefined && top.stroke === stroke) {
        if (top.layer !== undefined || top.stack !== undefined) return this.layers.strokes.step(w, op, from, to, requestId);
        if (top.columns !== undefined) return this.layers.columns.step(w, op, from, to, requestId);
        if (top.compile !== undefined) return this.layers.splines.step(w, op, from, to, requestId);
      }
    }
    if (op === 'writeKitTestScene' && layered) {
      const l = editLayerOf(w.manifest.layers!);
      return l === null ? refuse('layer_not_found', 'not_found', `voxel world ${w.name}'s stack holds no sculpt layer for the scene to land on`) : this.layers.strokes.stroke(w, l, { kit: a }, op, requestId);
    }
    const t0 = performance.now();
    let record: readonly ChunkUndo[];
    let cells: number;
    let box: Readonly<CellBox>;
    /** The boxes apart when `box` is the box round several (a moving copy). */
    let boxes: ReadonlyArray<Readonly<CellBox>> | undefined;
    let parts: number;
    let materialSwaps: readonly number[];
    /** The stroke a step takes from one stack to the other (null: a forward op). */
    let stepped: HistoryEntry | null = null;
    let scene: VoxelCommandApplied['scene'];
    /** Overrides files this change writes (null: the file goes), by grid; their bytes before, for the undo. */
    const flips = new Map<number, { before: Uint8Array | null; after: Uint8Array | null; value?: StructureOverrides }>();
    let structures: StructureChangeReport[] | undefined;
    /** Spline record files this change writes (null: the file goes), by object id; their bytes before, for the undo. */
    const recordFlips = new Map<string, { before: Uint8Array | null; after: Uint8Array | null; value?: HeldRecord['value'] }>();
    let splines: SplineChangeReport[] | undefined;
    /** The water a stroke wrote after its edit (or a water step's bodies). */
    let water: VoxelWaterAnswer | undefined;
    /** A step's chunks as it found them: the other way's record, and written back if the step cannot be saved. */
    let inverse: ChunkUndo[] = [];
    /** The plant overrides file this change writes (absent: none). */
    let plantFlip: PlantOverridesFlip | undefined;
    const isStep = op === 'undo' || op === 'redo';
    const from = op === 'undo' ? w.history : w.redo;
    const to = op === 'undo' ? w.redo : w.history;
    const host = this.gridHost(w);
    if (op === 'editVoxels') {
      try {
        const cmd = canonicalEditCommand(a.command);
        const target = cmd.grid === WORLD_GRID_ID ? w.world : w.grids.get(cmd.grid);
        if (target === undefined || (cmd.grid !== WORLD_GRID_ID && !w.manifest.grids.some((g) => g.id === cmd.grid))) return refuse('grid_not_found', 'not_found', `voxel world ${w.name} has no structure grid ${cmd.grid}`, '/args/command/grid');
        const onto = cmd.grid === WORLD_GRID_ID ? strokeLayerTarget(w.manifest.layers, cmd.layer) : { ok: true as const, layer: null };
        if (!onto.ok) return onto;
        if (onto.layer !== null) return this.layers.strokes.stroke(w, onto.layer, { cmd }, op, requestId);
        await target.ensure(editChunks(w.world.opts.grid, cmd));
        // Made with the water table's preview on: the ground it opens under the table is read first, filled after.
        const table = cmd.grid === WORLD_GRID_ID && cmd.waterTable === true && this.opts.scenes !== undefined ? voxelWorldWaterTable(this.opts.scenes(w.projectId), w.name) : null;
        const tableCells = table === null ? null : tableGround(await this.waterWorld(w), editBoxes(w.world.opts.grid, cmd), table);
        const out = target.edit(cmd);
        if (out.cells === 0) return refuse('no_change', 'validation', 'the stroke changes no voxel');
        record = out.chunks;
        cells = out.cells;
        box = cmd.grid === WORLD_GRID_ID ? editBounds(w.world.opts.grid, cmd) : NO_CELLS;
        const apart = cmd.grid === WORLD_GRID_ID ? editBoxes(w.world.opts.grid, cmd) : [];
        if (apart.length > 1) boxes = apart;
        parts = out.parts;
        materialSwaps = out.materialSwaps;
        // A hand edit on a structure's grid is kept as overrides over what its generator makes there.
        const def = cmd.grid === WORLD_GRID_ID ? null : definitionOf(this.opts, w, this.generator, cmd.grid);
        const fogBodies = fogBodiesOf(this.opts, w);
        const lattices = fogBodies.length === 0 ? new Map<number, PropGrid>() : latticeGridsOf(this.opts, w, this.generator);
        const fogs = placeFogBodies(fogBodies, lattices);
        if (def !== null) {
          // A fog body's gas in the grid is the body's, never a hand edit: the capture reads it as air.
          const own = fogs.filter((f) => f.lattice === cmd.grid).map((f) => f.spec);
          const captured = capturedOverrides(host, this.generator, cmd.grid, def, out.chunks, own.length === 0 ? undefined : (x, y, z, v) => fogOwnsCell(own, x, y, z, v));
          if (captured !== null) flips.set(cmd.grid, { before: host.overrides(cmd.grid).bytes, after: captured.bytes, value: captured.value });
        }
        // The bodies whose reach the stroke meets follow it, in the same stroke: ground (or a building's hand edit) first, then water.
        // A layered world's bodies are written after its compile, never by a stroke (its world grid is the compile's).
        const bodies = layered ? [] : waterBodiesOf(this.opts, w);
        const reached = bodies.length === 0 ? [] : cmd.grid === WORLD_GRID_ID ? (boxes ?? [box]) : this.gridEditBoxes(w, cmd.grid, out.chunks);
        const followed = reached.length === 0 ? null : this.water.follow(await this.waterWorld(w), bodies, reached);
        if (followed !== null) {
          record = [...followed.record, ...record];
          cells += followed.cells;
          for (const sw of followed.materialSwaps) if (!materialSwaps.includes(sw)) materialSwaps = [...materialSwaps, sw].sort((x, y) => x - y);
          water = { box: followed.box ?? NO_CELLS, parts: followed.parts, chunks: followed.chunks, bodies: followed.bodies, ms: followed.ms };
        }
        // Then what it opened under the water table seeps full (after the bodies, which regenerate exactly as before).
        const seeped = table === null || tableCells === null || tableCells.length === 0 ? null : fillTableDug(await this.waterWorld(w), tableCells, table);
        if (seeped !== null) {
          record = [...seeped.record, ...record];
          cells += seeped.cells;
          for (const sw of seeped.materialSwaps) if (!materialSwaps.includes(sw)) materialSwaps = [...materialSwaps, sw].sort((x, y) => x - y);
          water = mediaSide(water, seeped);
        }
        // Then the fog bodies whose boxes the stroke or its water met: last, over what the ground and water left.
        const fogReached = fogs.length === 0 || layered ? [] : [...(cmd.grid === WORLD_GRID_ID ? (boxes ?? [box]) : this.gridEditBoxes(w, cmd.grid, out.chunks)), ...(followed?.box != null ? [followed.box] : []), ...(seeped?.box != null ? [seeped.box] : [])];
        const fogGridEdits = new Map(fogs.length === 0 || cmd.grid === WORLD_GRID_ID ? [] : [[cmd.grid, chunkCellBoxes(out.chunks.map((c) => [c.cx, c.cy, c.cz] as const), w.world.opts.grid.shift)]]);
        const fogged = fogReached.length === 0 && fogGridEdits.size === 0 ? null : followFog(await this.waterWorld(w), w.name, lattices, fogs, { world: fogReached, grids: fogGridEdits });
        if (fogged !== null) {
          record = [...fogged.record, ...record];
          cells += fogged.cells;
          for (const sw of fogged.materialSwaps) if (!materialSwaps.includes(sw)) materialSwaps = [...materialSwaps, sw].sort((x, y) => x - y);
          water = mediaSide(water, fogged);
        }
      } catch (e) {
        if (e instanceof EditCommandError) return refuse('invalid_args', 'validation', e.message, `/args/command${e.path}`);
        if (e instanceof EditRefused) {
          const refused = refuse(e.code, e.code === 'chunk_not_loaded' ? 'conflict' : 'validation', e.message);
          if (e.leaks === undefined) return refused;
          const m = VOXEL_SIZE_M;
          return { ok: false, error: { ...refused.error, leaks: e.leaks.map((l) => ({ at: [l.at[0] * m, l.at[1] * m, l.at[2] * m] as const, kind: l.kind, cells: l.cells })) } };
        }
        throw e;
      }
    } else if (op === 'writeKitTestScene') {
      const made = await writeKitTestScene(w.world, a);
      if (!made.ok) return made;
      ({ record, cells, box, parts, materialSwaps } = made);
      scene = made.scene;
    } else if (op === STRUCTURE_WRITE_OP) {
      const changes = a.changes as readonly StructureChange[];
      let made: Awaited<ReturnType<typeof applyStructureChanges>>;
      try {
        made = await applyStructureChanges(host, this.generator, changes);
      } catch (e) {
        // What the changes before the refused one did is in no record: the grids are read again from their files.
        if (e instanceof StructureWriteRefused || e instanceof StructureDefinitionError) {
          await this.reloadGrids(w, changes);
          return e instanceof StructureWriteRefused ? refuse(e.code, 'conflict', e.message) : refuse('invalid_structure', 'validation', e.message, `/definition${e.path}`);
        }
        throw e;
      }
      if (made.cells === 0 && made.overrides.size === 0) return refuse('no_change', 'validation', 'the structures already hold these voxels: nothing to write');
      record = made.record;
      cells = made.cells;
      box = NO_CELLS;
      parts = made.parts;
      materialSwaps = made.materialSwaps;
      for (const [grid, o] of made.overrides) flips.set(grid, { before: host.overrides(grid).bytes, after: o.bytes, value: o.value });
      structures = made.reports;
    } else if (op === SPLINE_WRITE_OP) {
      const made = await applySplineChanges({ world: w.world, record: (id) => this.recordOf(w, id) }, a.changes as readonly SplineChange[]);
      if (made.cells === 0 && made.records.size === 0) return refuse('no_change', 'validation', 'the splines already hold these voxels: nothing to write');
      record = made.record;
      cells = made.cells;
      box = made.box ?? NO_CELLS;
      parts = made.parts;
      materialSwaps = made.materialSwaps;
      for (const [id, r] of made.records) recordFlips.set(id, { before: this.recordOf(w, id).bytes, after: r.bytes, value: r.value });
      splines = made.reports;
    } else if (op === WATER_WRITE_OP) {
      const made = this.water.rewrite(await this.waterWorld(w), w.name, a.changes as readonly WaterChange[], waterBodiesOf(this.opts, w), a.boxes as readonly CellBox[]);
      if (made === null || made.cells === 0) {
        // Nothing to write; the bodies' reports stand for the world's route all the same.
        return refuse('no_change', 'validation', 'the water bodies already hold this water: nothing to write');
      }
      record = made.record;
      cells = made.cells;
      box = made.box ?? NO_CELLS;
      parts = made.parts;
      materialSwaps = made.materialSwaps;
      water = { box, parts, chunks: made.chunks, bodies: made.bodies, ms: made.ms };
    } else if (op === FOG_WRITE_OP) {
      const lattices = latticeGridsOf(this.opts, w, this.generator);
      const made = rewriteFog(await this.waterWorld(w), w.name, lattices, a.changes as readonly FogChange[], placeFogBodies(fogBodiesOf(this.opts, w), lattices), { world: a.boxes as readonly CellBox[], grids: new Map([...(a.gridChunks as ReadonlyMap<number, ReadonlyArray<readonly [number, number, number]>>)].map(([id, c]) => [id, chunkCellBoxes(c, w.world.opts.grid.shift)])) });
      if (made === null) return refuse('no_change', 'validation', 'the fog bodies already hold this fog: nothing to write');
      record = made.record;
      cells = made.cells;
      box = made.box ?? NO_CELLS;
      parts = made.parts;
      materialSwaps = made.materialSwaps;
    } else if (isPlantOp(op)) {
      // A brush add reads the world's saved cells (every step is saved as it lands) and the materials' large species.
      const made = plantOpFlip(w.dir, op, a, { table: () => largePlantTable(this.opts.content?.(w.projectId) as Parameters<typeof largePlantTable>[0]), cells: () => plantCellSource(new FarWorldSource(w.dir, placementsOf(this.opts, w), false), new Int32Array(0)), gameDir: () => this.opts.gameDir?.(w.projectId) ?? null });
      if ('ok' in made) return made;
      plantFlip = made;
      record = [];
      cells = 0;
      box = NO_CELLS;
      parts = 0;
      materialSwaps = [];
    } else {
      const top = from[from.length - 1];
      if (top === undefined || top.stroke !== stroke) return refuse('history_gone', 'conflict', `voxel world ${w.name} holds no stroke ${stroke} to ${op} (the world was read again since, or the stroke was stepped by another command)`);
      from.pop();
      try {
        record = chunkUndos(await w.undo.take(top.id));
      } catch (e) {
        return refuse('history_gone', 'conflict', `voxel world ${w.name}: the record of stroke ${stroke} is lost (${e instanceof Error ? e.message : String(e)}); it cannot be ${op === 'undo' ? 'undone' : 'redone'}`);
      }
      stepped = top;
      // What the bodies owned is the step's to change: they read it again from the voxels when next followed.
      this.water.forget(worldKey(w));
      if (top.water !== undefined) water = top.water;
      await this.ensureRecord(w, record);
      inverse = record.map((u) => ({ grid: u.grid, cx: u.cx, cy: u.cy, cz: u.cz, before: { kind: 'image', bytes: this.gridOf(w, u.grid).store.encodeChunk(u.cx, u.cy, u.cz) } }));
      this.undoInto(w, record);
      for (const f of top.overrides ?? []) flips.set(f.grid, { before: op === 'undo' ? f.after : f.before, after: op === 'undo' ? f.before : f.after });
      for (const f of top.records ?? []) recordFlips.set(f.entityId, { before: op === 'undo' ? f.after : f.before, after: op === 'undo' ? f.before : f.after });
      if (top.plants !== undefined) plantFlip = { before: op === 'undo' ? top.plants.after : top.plants.before, after: op === 'undo' ? top.plants.before : top.plants.after };
      cells = top.cells;
      box = top.box;
      boxes = top.boxes;
      parts = top.parts;
      // Undoing a change takes each cell back from the material it took to the one it left; a redo makes it again.
      materialSwaps = op === 'undo' ? top.materialSwaps.map((sw) => materialSwap(swapTo(sw), swapFrom(sw))).sort((x, y) => x - y) : top.materialSwaps;
    }
    // A body's media are the compile's tail: written over the compiled grid as they stand (the compile carries them on).
    const bodyWrite = layered && (op === WATER_WRITE_OP || op === FOG_WRITE_OP);
    if (layered && !bodyWrite && stepped === null && record.some((u) => u.grid === WORLD_GRID_ID)) {
      // Only the compile writes a layered world's grid: a writer that would write it directly is refused, its cells put back.
      this.undoInto(w, record);
      this.water.forget(worldKey(w));
      return refuse('world_grid_compiled', 'conflict', `voxel world ${w.name} is a layer stack: its world grid is written only by the stack's compile, and ${op} would write it directly`);
    }
    const t1 = performance.now();
    const structural = op === STRUCTURE_WRITE_OP || stepped?.structural === true;
    const before = w.manifest.revision;
    const saved = this.save(w, flips, recordFlips, plantFlip);
    // Saved files are clean: they may be dropped again (the next edit reaching them reads them back).
    w.world.trim();
    for (const g of w.grids.values()) g.trim();
    if (!saved.ok && saved.kind === 'external') {
      // Someone else's files: read the world again (memory and history describe the old ones).
      const again = await this.refresh(w);
      if (!Array.isArray(again)) return again;
      return changedRefusal(w, saved.changed);
    }
    if (!saved.ok && saved.kind === 'failed') {
      // Nothing was written: memory and history go back to what the files hold (the chunks stay dirty; the next save rewrites them as they are).
      if (stepped === null) this.undoInto(w, record);
      else {
        this.undoInto(w, inverse);
        from.push({ ...stepped, id: await w.undo.put(record) });
      }
      return refuse('write_failed', 'internal', `voxel world ${w.name}: ${saved.why}`);
    }
    // Written in full, or in part: memory keeps the change, which the files written hold.
    let made: number;
    if (stepped !== null) {
      to.push({ ...stepped, id: await w.undo.put(inverse) });
      made = stepped.stroke;
      // A regenerate's misfits answered again are its own: an undo or redo of a grid leaves none held.
      for (const u of record) w.reports.delete(u.grid);
      for (const f of strokeRecords(stepped)) w.splineReports.delete(f);
    } else {
      made = this.nextStroke++;
      const overrides = [...flips].map(([grid, f]) => ({ grid, before: f.before, after: f.after }));
      const records = [...recordFlips].map(([entityId, f]) => ({ entityId, before: f.before, after: f.after }));
      w.history.push({ stroke: made, id: await w.undo.put(record), cells, box, ...(boxes !== undefined ? { boxes } : {}), parts, materialSwaps, ...(overrides.length > 0 ? { overrides } : {}), ...(records.length > 0 ? { records } : {}), ...(structural ? { structural: true as const } : {}), ...(bodyWrite ? { media: true as const } : {}), ...(water !== undefined && op === 'editVoxels' ? { water: { box: water.box, parts: water.parts, chunks: water.chunks } } : {}), ...(plantFlip !== undefined ? { plants: plantFlip } : {}) });
      // A new edit ends the redo of what was undone before it.
      for (const e of w.redo.splice(0)) await w.undo.drop(e.id);
      for (const r of structures ?? []) if (r.kind === 'write') w.reports.set(r.grid, r);
      for (const r of splines ?? []) w.splineReports.set(r.entityId, r);
    }
    if (!saved.ok) {
      return refuse('write_partial', 'internal', `voxel world ${w.name}: ${saved.why}. The ${isStep ? op : 'edit'} is applied in this backend and in ${saved.written.join(', ') || 'no file'}; ${saved.notWritten.join(', ') || 'no file'} still hold${saved.notWritten.length === 1 ? 's' : ''} the state before it, rewritten by the next save that succeeds`);
    }
    // A scene's record names a chunk once an edit of it: each chunk is answered once.
    const chunksOf = (id: number): Array<readonly [number, number, number]> => [...new Map(record.filter((u) => u.grid === id).map((u) => [`${u.cx},${u.cy},${u.cz}`, [u.cx, u.cy, u.cz] as const])).values()];
    const chunks = chunksOf(WORLD_GRID_ID);
    // A layered world's compile folds again what it held of these columns from the files before them; a step's, all of
    // them (its chunks came back as they were when the body was written, which a compile since may have moved).
    if (bodyWrite || (layered && stepped?.media === true)) this.layers.compiler.mediaWritten(w, chunks, stepped !== null);
    const gridIds = [...new Set(record.map((u) => u.grid).filter((g) => g !== WORLD_GRID_ID))].sort((x, y) => x - y);
    // The far field reads the grids where they stand: a hand edit on a grid builds the world chunks under it again
    // (a structure command does that itself once its objects are where the command leaves them).
    // A breach that joins a basin to the sea (or a fill that cuts one off) moves the sea's cells in the columns it
    // flipped: their chunks are named with the media side, so open views read them composed again.
    const seaChunks = structural ? [] : this.seaFlipChunks(w, chunks);
    if (seaChunks.length > 0) {
      for (const c of seaChunks) if (!chunks.some((k) => k[0] === c[0] && k[1] === c[1] && k[2] === c[2])) chunks.push(c);
      water = mediaSide(water, seaSide(w.world.opts.grid.shift, seaChunks));
    }
    // Liquid or gas alone (a stroke of water or fog, a body regenerated with no bank to wet): only the far liquid or gas
    // channel follows.
    const moved = parts | (water?.parts ?? 0);
    const media = DERIVED_PART.liquid | DERIVED_PART.gas;
    const mediaOnly = !structural && gridIds.length === 0 && seaChunks.length === 0 && moved !== 0 && (moved & ~media) === 0;
    const only: FarChannelsOnly | null = mediaOnly ? { liquid: (moved & DERIVED_PART.liquid) !== 0, gas: (moved & DERIVED_PART.gas) !== 0 } : null;
    // The far gas channel reads the world grid's gas cells only: built again only where the change moved gas.
    const far = await this.farAfter(w, before, [...chunks, ...(structural ? [] : this.farChunksOf(w, record))], only, (moved & DERIVED_PART.gas) !== 0);
    const files = [...new Set(record.map((u) => fileName(w, u)))].sort().map((name) => ({ name, etag: saved.tags.get(name) ?? fileTag(w, name) }));
    const answer: VoxelCommandApplied = {
      ok: true,
      op,
      requestId,
      world: w.name,
      before,
      revision: w.manifest.revision,
      far,
      cells,
      chunks,
      ...(gridIds.length > 0 ? { grids: gridIds.map((grid) => ({ grid, chunks: chunksOf(grid) })) } : {}),
      ...(structures !== undefined ? { structures: structures.map((r) => this.reportAt(w, r)) } : {}),
      ...(splines !== undefined ? { splines: splines.map(splineReportAt) } : {}),
      ...(water !== undefined ? { water } : {}),
      box,
      ...(boxes !== undefined ? { boxes } : {}),
      parts,
      materialSwaps,
      files,
      undoable: w.history.length,
      redoable: w.redo.length,
      stroke: made,
      duplicated: false,
      ms: { apply: t1 - t0, save: performance.now() - t1 },
      ...(scene !== undefined ? { scene } : {}),
    };
    if (requestId !== null) {
      w.answers.set(requestId, answer);
      if (w.answers.size > ANSWERS_KEPT) w.answers.delete(w.answers.keys().next().value!);
    }
    return answer;
  }

  /**
   * The prop overlay of lattice `id` as its listed files hold it (one not on disk yet starts empty, in its folder to
   * be): after a refused write drops the overlays held, the next is read again from the files the manifest lists.
   */
  private propsOf(w: OpenWorld, id: number): RegionWorld {
    let o = w.props.get(id);
    if (o === undefined) {
      o = RegionWorld.scan(join(w.dir, propsFolder(id)), worldOptions(w.manifest, id), listedPropRegions(w.manifest, id) ?? [], this.opts.residentBytes);
      w.props.set(id, o);
    }
    return o;
  }

  /** The region world of grid `id` (a structure grid not on disk yet starts empty, in its folder to be). */
  private gridOf(w: OpenWorld, id: number): RegionWorld {
    if (id === WORLD_GRID_ID) return w.world;
    let g = w.grids.get(id);
    if (g === undefined) {
      g = RegionWorld.scan(join(w.dir, gridFolder(id)), worldOptions(w.manifest, id), [], this.opts.residentBytes);
      w.grids.set(id, g);
    }
    return g;
  }

  /** A spline's record as held (read on first use; absent: empty). */
  private recordOf(w: OpenWorld, entityId: string): HeldRecord {
    let held = w.records.get(entityId);
    if (held === undefined) {
      held = readSplineRecord(w.dir, w.world.opts.grid, entityId);
      w.records.set(entityId, held);
    }
    return held;
  }

  /** What a structure change needs of a world: its grids and their overrides. */
  private gridHost(w: OpenWorld): StructureGridHost {
    return {
      grid: w.world.opts.grid,
      gridWorld: (id) => this.gridOf(w, id),
      overrides: (id) => {
        let held = w.overrides.get(id);
        if (held === undefined) {
          held = readOverrides(join(w.dir, gridFolder(id)), w.world.opts.grid, id);
          w.overrides.set(id, held);
        }
        return held;
      },
    };
  }

  /** The world as its water reads it: its grid and its placed structure grids, loaded whole (they are small). */
  private async waterWorld(w: OpenWorld): Promise<WaterWorld> {
    const grids: Array<{ place: GridPlacement; world: RegionWorld }> = [];
    for (const place of placementsOf(this.opts, w)) {
      if (!w.manifest.grids.some((g) => g.id === place.gridId) && !w.grids.has(place.gridId)) continue;
      const rw = this.gridOf(w, place.gridId);
      await rw.ensureAll();
      grids.push({ place, world: rw });
    }
    let rivers: CellSet | null = null;
    const riversOf = (): CellSet => (rivers ??= this.riverCells(w));
    return { key: worldKey(w), world: w.world, grids, rivers: riversOf };
  }

  /** The cells the world's splines wrote liquid into, from their records. */
  private riverCells(w: OpenWorld): CellSet {
    const out = new CellSet();
    const g = w.world.opts.grid;
    const s = g.shift;
    for (const id of new Set([...listedSplineRecords(w.dir), ...w.records.keys()])) {
      for (const c of this.recordOf(w, id).value.chunks.values()) {
        for (let k = 0; k < c.value.count; k++) {
          const v = c.value.values[k]!;
          if (v === 0 || !isLiquidRole(valueRole(v))) continue;
          const i = c.value.cells[k]!;
          out.add((c.cx << s) + (i >>> (s << 1)), (c.cy << s) + (i & g.mask), (c.cz << s) + ((i >>> s) & g.mask));
        }
      }
    }
    return out;
  }

  /** The world cells a hand edit on structure grid `gridId` can have changed (its chunks where the grid stands; none while it is not placed). */
  private gridEditBoxes(w: OpenWorld, gridId: number, chunks: readonly ChunkCoord[]): CellBox[] {
    const place = placementsOf(this.opts, w).find((p) => p.gridId === gridId);
    if (place === undefined || chunks.length === 0) return [];
    const s = w.world.opts.grid.shift;
    const b = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
    for (const c of chunks) {
      b.minX = Math.min(b.minX, c.cx << s);
      b.minY = Math.min(b.minY, c.cy << s);
      b.minZ = Math.min(b.minZ, c.cz << s);
      b.maxX = Math.max(b.maxX, ((c.cx + 1) << s) - 1);
      b.maxY = Math.max(b.maxY, ((c.cy + 1) << s) - 1);
      b.maxZ = Math.max(b.maxZ, ((c.cz + 1) << s) - 1);
    }
    return [gridBoxInWorld(b, place)];
  }

  /** Each placed body's report (held, or the fill read now). */
  private async waterReports(w: OpenWorld): Promise<WaterBodyReport[]> {
    const bodies = waterBodiesOf(this.opts, w);
    return bodies.length === 0 ? [] : this.water.reports(await this.waterWorld(w), bodies);
  }

  /** The chunks of an undo record loaded, each in its grid. */
  private async ensureRecord(w: OpenWorld, record: readonly ChunkUndo[]): Promise<void> {
    for (const id of new Set(record.map((u) => u.grid))) await this.gridOf(w, id).ensure(record.filter((u) => u.grid === id));
  }

  /** An undo record written back, each chunk into its grid. */
  private undoInto(w: OpenWorld, record: readonly ChunkUndo[]): void {
    for (const id of new Set(record.map((u) => u.grid))) this.gridOf(w, id).undo(record.filter((u) => u.grid === id));
  }

  /** Grids a refused structure command touched, read again from their files (what it applied is in no record). */
  private async reloadGrids(w: OpenWorld, changes: readonly StructureChange[]): Promise<void> {
    for (const id of new Set(changes.flatMap((c) => (c.kind === 'copy' ? [c.grid, c.from] : [c.grid])))) {
      const listed = w.manifest.grids.find((g) => g.id === id)?.regions ?? [];
      w.grids.set(id, RegionWorld.scan(join(w.dir, gridFolder(id)), worldOptions(w.manifest, id), listed, this.opts.residentBytes));
    }
  }

  /** The world's sea with its mask flooded whole from the ground (voxel-sea.ts), for a whole far build (null: no sea). */
  private seaWhole(w: OpenWorld): FarSea | null {
    const spec = seaSpecOf(this.opts, w);
    forgetSeaColumns(w.dir);
    const built = worldSeaMask(new FarWorldSource(w.dir, placementsOf(this.opts, w)), spec);
    return spec === null || built === null ? null : { spec, mask: built.mask };
  }

  /**
   * The world's sea after an edit of `chunks`: its mask read again over their columns, and the chunks to build
   * again with them (the rows the sea can hold cells in of every chunk column whose sea flipped against the mask
   * the cache was built with: a breach joining a dry basin, a fill cutting one off).
   */
  private seaRebuilt(w: OpenWorld, chunks: readonly ChunkCoord[]): { sea: FarSea | null; all: readonly ChunkCoord[] } {
    const spec = seaSpecOf(this.opts, w);
    let before = null;
    try {
      before = readSeaMask(w.farDir);
    } catch {
      before = null;
    }
    const built = worldSeaMask(new FarWorldSource(w.dir, placementsOf(this.opts, w)), spec, chunks, before);
    if (spec === null || built === null) return { sea: null, all: chunks };
    const sea = { spec, mask: built.mask };
    if (built.flipped.length === 0) return { sea, all: chunks };
    const all = new Map(chunks.map((c) => [`${c.cx},${c.cy},${c.cz}`, c]));
    const src = new FarWorldSource(w.dir, placementsOf(this.opts, w), true, sea);
    for (const { cx, cz } of built.flipped) for (const cy of src.seaChunkRows(cx, cz)) all.set(`${cx},${cy},${cz}`, { cx, cy, cz });
    return { sea, all: [...all.values()] };
  }

  /**
   * The world's sea set again in its scenes (its level or material, set or taken away; `was`: its key before, '' none).
   * With a current far cache the sea's mask is flooded again and only the chunk columns sea under either sea are built
   * again, on the path a ground edit's chunks take; the world's revision moves on (no cell written) so the change
   * names those chunks to open views. A cache not built or stale is built whole on its next read, with the new sea.
   */
  private async seaEdited(projectId: string, name: string, was: string): Promise<VoxelCommandApplied | null> {
    const w = await this.worlds.load(projectId, name);
    if ('ok' in w) return null;
    await this.farBuilds.get(worldKey(w))?.done;
    // The changes a follow holds land first: a cache behind only by them is the follow's, not stale.
    await this.farGather.settle(worldKey(w));
    return queued(w, () => this.farGather.write(worldKey(w), async (): Promise<VoxelCommandApplied | null> => {
      const t0 = performance.now();
      forgetSeaColumns(w.dir);
      const fresh = await this.refresh(w);
      if (!Array.isArray(fresh) || fresh.length > 0 || this.farStale(w) !== null) return null;
      let before: SeaMask | null;
      try {
        before = readSeaMask(w.farDir);
      } catch {
        before = null;
      }
      const [lv, mat] = was.split(':').map(Number);
      const old = was === '' || before === null ? null : { spec: { level: lv!, material: mat! }, mask: before };
      const spec = seaSpecOf(this.opts, w);
      const built = worldSeaMask(new FarWorldSource(w.dir, placementsOf(this.opts, w)), spec);
      const now = spec === null || built === null ? null : { spec, mask: built.mask };
      const chunks = this.seaRows(w, seaColumnsOf(before, now?.mask ?? null), [old, now]);
      // The new mask beside the cache at once: the rebuild below builds the chunks named, a page reads it with them.
      writeNewestSeaMask(w, now?.mask ?? null);
      if (chunks.length === 0) return null;
      const revision = w.manifest.revision;
      const saved = this.save(w);
      if (!saved.ok) return null;
      // Built whole, nodes and all, though only liquid moved: the far levels keep the sea's cells where no ground shares
      // their cell (a sea with no floor under it in the mask's box holds node rows of its own), which the far index lists.
      const far = await this.farAfter(w, revision, chunks, null, false);
      const side = seaSide(w.world.opts.grid.shift, chunks);
      return { ok: true, op: SEA_CHANGE_OP, requestId: null, world: w.name, before: revision, revision: w.manifest.revision, far, cells: 0, chunks, box: side.box ?? NO_CELLS, parts: side.parts, materialSwaps: [], files: [], water: { box: side.box ?? NO_CELLS, parts: side.parts, chunks }, undoable: w.history.length, redoable: w.redo.length, stroke: NO_STROKE, duplicated: false, ms: { apply: performance.now() - t0, save: 0 } };
    }), 'sea-change');
  }

  /**
   * After an edit of `chunks` (written): the chunks of the sea's rows in each chunk column whose sea the edit flipped
   * against the mask beside the far cache (none: no sea, no mask yet, or nothing flipped). The new mask is written
   * there at once: readers compose the sea round the camera from it, however long the far nodes wait to follow.
   */
  private seaFlipChunks(w: OpenWorld, chunks: ReadonlyArray<readonly [number, number, number]>): Array<readonly [number, number, number]> {
    const spec = seaSpecOf(this.opts, w);
    if (spec === null || chunks.length === 0) return [];
    let before: SeaMask | null;
    try {
      before = readSeaMask(w.farDir);
    } catch {
      return [];
    }
    if (before === null) return [];
    const built = worldSeaMask(new FarWorldSource(w.dir, placementsOf(this.opts, w)), spec, chunks.map(([cx, , cz]) => ({ cx, cz })), before);
    if (built === null || built.flipped.length === 0) return [];
    try {
      writeNewestSeaMask(w, built.mask);
    } catch {
      // The edit is written all the same: the rebuild that follows it finds the flips again and writes the mask.
    }
    const per = w.world.opts.grid.edge / SEA_COLUMN_CELLS;
    return this.seaRows(w, built.flipped.map((c) => ({ x: c.cx * per, z: c.cz * per })), [{ spec, mask: built.mask }]);
  }

  /** The chunks each sea can hold cells in (its rows read down over the ground) of the chunk columns holding `columns` (2 m). */
  private seaRows(w: OpenWorld, columns: ReadonlyArray<{ readonly x: number; readonly z: number }>, seas: ReadonlyArray<FarSea | null>): Array<readonly [number, number, number]> {
    const per = w.world.opts.grid.edge / SEA_COLUMN_CELLS;
    const cols = new Map(columns.map((c) => [`${Math.floor(c.x / per)},${Math.floor(c.z / per)}`, [Math.floor(c.x / per), Math.floor(c.z / per)] as const]));
    const all = new Map<string, readonly [number, number, number]>();
    for (const sea of seas) {
      if (sea === null) continue;
      const src = new FarWorldSource(w.dir, placementsOf(this.opts, w), true, sea);
      for (const [cx, cz] of cols.values()) for (const cy of src.seaChunkRows(cx, cz)) all.set(`${cx},${cy},${cz}`, [cx, cy, cz]);
    }
    return [...all.values()];
  }

  /** The world chunks the record's structure grids lie over where they stand (none while the far cache is not built). */
  private farChunksOf(w: OpenWorld, record: readonly ChunkUndo[]): Array<readonly [number, number, number]> {
    const ids = new Set(record.map((u) => u.grid).filter((g) => g !== WORLD_GRID_ID));
    if (ids.size === 0 || farCacheStale(w.farDir, w.manifest) === 'not built') return [];
    return placedGridChunks(w.dir, placementsOf(this.opts, w).filter((p) => ids.has(p.gridId)));
  }

  /** A grid's report with its misfits' places in the world (its structure's place now). */
  private reportAt(w: OpenWorld, r: StructureChangeReport): StructureGridReport {
    const place = placementsOf(this.opts, w).find((p) => p.gridId === r.grid);
    const frame = place === undefined ? null : new GridFrame(place);
    const m = VOXEL_SIZE_M;
    return { ...r, misfits: r.misfits.map((x) => ({ ...x, at: frame === null ? null : frame.toWorld((x.x + 0.5) * m, (x.y + 0.5) * m, (x.z + 0.5) * m) })) };
  }

  /**
   * Writes the dirty region files of every grid, the overrides files that
   * change (`flips`: the bytes after; null: the file goes) and the next
   * revision of the manifest (its grids: those holding a region file) as one
   * staged write (every file staged on disk first, the manifest renamed
   * last), then renews the files' stamps; the new tags by region file.
   */
  private save(w: OpenWorld, flips: ReadonlyMap<number, { readonly after: Uint8Array | null; readonly value?: StructureOverrides }> = new Map(), recordFlips: ReadonlyMap<string, { readonly after: Uint8Array | null; readonly value?: HeldRecord['value'] }> = new Map(), plantFlip?: PlantOverridesFlip, layerFiles: readonly StagedFile[] = [], layerParts: readonly LayerStoreSave[] = []): { ok: true; tags: Map<string, string | null> } | Exclude<StagedOutcome, { ok: true }> {
    const listedAfter = (rw: RegionWorld, prepared: ReturnType<RegionWorld['prepareSaves']>): string[] => {
      const listed = new Set(rw.listedRegions());
      for (const p of prepared) {
        if (p.bytes === null) listed.delete(p.name);
        else listed.add(p.name);
      }
      return [...listed].sort();
    };
    const parts = [w.world, ...[...w.grids.keys()].sort((x, y) => x - y).map((id) => w.grids.get(id)!)].map((world) => ({ world, prepared: world.prepareSaves() }));
    const overlays = [...w.props.keys()].sort((x, y) => x - y).map((id) => ({ id, world: w.props.get(id)!, prepared: w.props.get(id)!.prepareSaves() }));
    // A lattice's prop overlay is listed by its files after the write (none left: no listing).
    const overlayOf = (id: number): { props?: VoxelPropOverlay } => {
      const o = overlays.find((x) => x.id === id);
      const regions = o === undefined ? (id === WORLD_GRID_ID ? w.manifest.props : w.manifest.grids.find((g) => g.id === id)?.props)?.regions : listedAfter(o.world, o.prepared);
      return regions !== undefined && regions.length > 0 ? { props: { regions } } : {};
    };
    // A grid with an overlay and no entry yet (its structure's files not written) is listed by its overlay alone.
    const gridIds = [...new Set([...parts.slice(1).map((p) => p.world.gridId), ...overlays.map((o) => o.id).filter((id) => id !== WORLD_GRID_ID)])].sort((x, y) => x - y);
    const grids = gridIds
      .map((id) => {
        const p = parts.find((x) => x.world.gridId === id && x.world !== w.world);
        const regions = p !== undefined ? listedAfter(p.world, p.prepared) : (w.manifest.grids.find((g) => g.id === id)?.regions ?? []);
        return { id, regions, ...overlayOf(id) };
      })
      .filter((g) => g.regions.length > 0 || g.props !== undefined);
    const { props: _listed, ...held } = w.manifest;
    const next: VoxelWorldManifest = { ...held, regions: listedAfter(w.world, parts[0]!.prepared), ...overlayOf(WORLD_GRID_ID), grids, revision: w.manifest.revision + 1 };
    const bytes = manifestBytes(next);
    const manifestPath = join(w.dir, VOXEL_WORLD_MANIFEST);
    const extra: StagedFile[] = [...layerFiles];
    for (const [grid, f] of flips) {
      if (f.after === null) continue;
      const dir = join(w.dir, gridFolder(grid));
      extra.push({ dir, name: STRUCTURE_OVERRIDES_FILE, bytes: f.after, expect: w.overrides.get(grid)?.hash ?? null });
    }
    for (const [id, f] of recordFlips) {
      if (f.after === null) continue;
      extra.push({ dir: join(w.dir, SPLINE_RECORDS_FOLDER), name: splineRecordFile(id), bytes: f.after, expect: this.recordOf(w, id).hash });
    }
    // The plant overrides as the step leaves them, over the file it read (absent after: the file goes once the manifest is written).
    const plantDir = plantOverridesDir(w.dir);
    if (plantFlip?.after != null) extra.push({ dir: plantDir, name: PLANT_OVERRIDES_FILE, bytes: plantFlip.after, expect: plantOverridesHash(readPlantOverrideBytes(w.dir)) });
    // A new grid's folder (or overlay's, or the world grid's of a world made empty) is made before its files are staged in it.
    for (const p of [...parts, ...overlays, ...layerParts]) if (p.prepared.some((x) => x.bytes !== null)) mkdirSync(p.world.dir, { recursive: true });
    for (const f of extra) mkdirSync(f.dir, { recursive: true });
    const out = commitWorldsStaged([...parts, ...overlays, ...layerParts], [{ dir: w.dir, name: VOXEL_WORLD_MANIFEST, bytes, expect: w.manifestHash }], this.opts.writeOps, extra);
    const written = out.ok || out.kind === 'partial' ? out.hashes : new Map<string, string>();
    for (const path of written.keys()) w.stamps.set(path, fileStamp(path));
    if (written.has(manifestPath)) {
      w.manifest = next;
      w.manifestHash = sha256HexNative(bytes);
      if (out.ok) for (const p of [...parts, ...overlays, ...layerParts]) p.world.flushRemovals();
    }
    for (const [grid, f] of flips) {
      const path = join(w.dir, gridFolder(grid), STRUCTURE_OVERRIDES_FILE);
      // A grid's overrides gone with it go once the manifest is written; a file written is held as written.
      if (f.after === null ? !out.ok : !written.has(path)) continue;
      if (f.after === null) replaceFile(join(w.dir, gridFolder(grid)), STRUCTURE_OVERRIDES_FILE, null, null);
      const value = f.value ?? readOverrides(join(w.dir, gridFolder(grid)), w.world.opts.grid, grid).value;
      w.overrides.set(grid, { bytes: f.after, hash: f.after === null ? null : sha256HexNative(f.after), value: f.after === null ? { ...value, chunks: new Map() } : value });
      w.stamps.set(path, fileStamp(path));
    }
    for (const [id, f] of recordFlips) {
      const dir = join(w.dir, SPLINE_RECORDS_FOLDER);
      const path = join(dir, splineRecordFile(id));
      // A record emptied goes once the manifest is written; a file written is held as written.
      if (f.after === null ? !out.ok : !written.has(path)) continue;
      if (f.after === null) replaceFile(dir, splineRecordFile(id), null, null);
      const value = f.value ?? readSplineRecord(w.dir, w.world.opts.grid, id).value;
      w.records.set(id, { bytes: f.after, hash: f.after === null ? null : sha256HexNative(f.after), value: f.after === null ? { ...value, chunks: new Map() } : value });
      w.stamps.set(path, fileStamp(path));
    }
    if (plantFlip !== undefined && plantFlip.after === null && out.ok) replaceFile(plantDir, PLANT_OVERRIDES_FILE, null, null);
    if (!out.ok) return out;
    const tags = new Map<string, string | null>();
    for (const p of parts) for (const x of p.prepared) tags.set(p.world.gridId === WORLD_GRID_ID ? x.name : `${gridFolder(p.world.gridId)}/${x.name}`, p.world.files.get(x.name)?.hash ?? null);
    for (const o of overlays) for (const x of o.prepared) tags.set(`${propsFolder(o.id)}/${x.name}`, o.world.files.get(x.name)?.hash ?? null);
    return { ok: true, tags };
  }

  /**
   * Lets go of a world before its folder is moved or removed (a world's rename or delete) or its files are written
   * over. Its queued commands are waited for, and so is a far rebuild following a stroke; one of a larger change (up
   * to minutes) is stopped part way ({@link FarFollow.end}), its cache built whole at the next read. An open of the
   * world under way is waited for too (what it reads is let go of with the rest). A whole far cache build is not (it
   * may take minutes): it is cancelled, so it lands nowhere and removes what it wrote, and a later build into the same
   * folder waits for it to end; a fine bake is stopped at its next column, which lands nowhere either. Then the world
   * is closed and everything this process kept of it by name is dropped, except a far-work pause: a scripted build's
   * import or rename releases the world, and its pause holds through them (`gone`: the world is deleted, and its pause
   * goes too).
   * A read meanwhile may open it again; the caller moves the folder in the same tick as this answers, and a read
   * that opened it then finds no files and is answered so. `held`, for work on its files that takes longer than a
   * tick (an import, on another thread): the world stays closed until the function this answers is called, and
   * whoever asks for it meanwhile waits.
   */
  async release(projectId: string, name: string, o: { readonly gone?: boolean; readonly held?: boolean } = {}): Promise<() => void> {
    const key = `${projectId}\u0000${name}`;
    const projectDir = this.opts.projectDir(projectId);
    const opened = await this.worlds.current(projectId, name);
    await Promise.all([this.farGather.end(key), opened === undefined || 'ok' in opened ? undefined : queued(opened, () => Promise.resolve())].map((p) => p?.catch(() => undefined)));
    const fine = this.fineBakes.get(key);
    if (fine !== undefined) fine.stopped = true;
    const build = this.farBuilds.get(key);
    if (build !== undefined && projectDir !== null) {
      build.cancelled = true;
      build.lost = true;
      stopFarBuild(build.stop);
      this.farBuilds.delete(key);
      const fresh = farCacheBuildDir(farCacheDir(projectDir, name));
      const ended = build.done.catch(() => undefined);
      this.farDraining.set(fresh, ended);
      void ended.then(() => {
        if (this.farDraining.get(fresh) === ended) this.farDraining.delete(fresh);
      });
    }
    this.fineBakes.delete(key);
    await this.light.release(key);
    this.layers.compiler.stop(key);
    this.worlds.forgetNamed(projectId, name);
    this.water.forget(key);
    this.farFollowing.delete(key);
    this.gridsGiven.delete(key);
    this.fineFailed.delete(key);
    if (o.gone === true) this.farPaused.delete(key);
    return o.held === true ? this.worlds.hold(projectId, name) : () => undefined;
  }

  /** Resolves once every far build cancelled by a rename or a delete has ended (its worker done, its folder removed). */
  async drained(): Promise<void> {
    while (this.farDraining.size > 0) await Promise.all(this.farDraining.values());
  }

  /**
   * A world renamed: what this process last saw its scenes ask of it (bake level, sea) is kept under the new name, so
   * the rename starts no bake and rewrites no sea; a far-work pause moves with it.
   */
  renamed(projectId: string, from: string, to: string): void {
    if (this.farPaused.delete(worldKey({ projectId, name: from }))) this.farPaused.add(worldKey({ projectId, name: to }));
    for (const asked of [this.bakeAsked.get(projectId), this.seaAsked.get(projectId)] as Array<Map<string, unknown> | undefined>) {
      if (asked === undefined || !asked.has(from)) continue;
      asked.set(to, asked.get(from));
      asked.delete(from);
    }
  }

  /**
   * Forgets a project's open worlds (or every world): called when a project
   * is closed, released or unregistered, so its next use reads the folder
   * again. A command already running finishes on the world it started on.
   */
  close(projectId?: string): void {
    // The process ends: what waits for a far rebuild is not built any more (a project's is, held or not).
    if (projectId === undefined) this.farGather.close();
    if (projectId === undefined) this.light.close();
    for (const id of projectId === undefined ? [...this.farHeld.keys()] : [projectId]) this.farHold(id, null);
    this.layers.compiler.stopProject(projectId);
    this.worlds.close(projectId);
    if (projectId === undefined) this.bakeAsked.clear();
    else this.bakeAsked.delete(projectId);
    for (const key of [...this.farPaused]) if (projectId === undefined || key.startsWith(worldKey({ projectId, name: '' }))) this.farPaused.delete(key);
  }
}
