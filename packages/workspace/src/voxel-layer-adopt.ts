/**
 * An existing world made a layer stack: its region files become the base
 * layer and its compiled result at once, so nothing is compiled and nothing
 * a reader reads changes.
 *
 * The base layer's files are hard links to the world grid's (files are only
 * ever replaced by rename, so a link is never written through; a copy where
 * the file system refuses links). What the splines and the bodies wrote is
 * then taken out of the base by the same paths that delete them (a spline's
 * record put back, a water body cleared with its bank, a fog body's gas
 * cleared), each a write to the base's own files only, so the stack writes
 * them back over the base and a later move gives the ground back. The
 * splines' records go: the spline layer owns what they wrote from now on
 * (its fold writes the scenes' splines over the base, and the compiled
 * keys name them, so the world opens current).
 * Cells changed by hand since a spline wrote them stay in the base as they
 * are (the record's removal leaves them alone) and are answered as misfits,
 * for Problems.
 */
import { copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { SceneWaterBody } from '@thirdlight/project-model';
import { BASE_LAYER_ID, CellSet, emptyWorldRecord } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { rewriteFog, type FogPlaced } from './voxel-fog';
import { compiledLayers, keyXZ, regionColumnFiles, regionColumnKey, SourceDigests, stackRegions, type StackSplines } from './voxel-layer-keys';
import { splineLayerEntry } from './voxel-layer-splines';
import { COMPILED_KEYS_FILE, writeCompiledKeys } from './voxel-layer-files';
import type { PropGrid } from './voxel-props';
import { applySplineChanges, listedSplineRecords, readSplineRecord, splineRecordFile, SPLINE_RECORDS_FOLDER } from './voxel-spline-writes';
import { WaterBodies, type WaterWorld } from './voxel-water';
import { RegionWorld, type StagedFile, type StagedOutcome } from './voxel-world-files';
import { handEditsLayers, propsRowEntry, layerFolder, type VoxelLayer } from './voxel-world-layers';
import { gridFolder } from './voxel-world-manifest';
import { fileStamp, refuse, type OpenWorld, type VoxelWorldError } from './voxel-world-answers';

/** The bodies standing in a world as its scenes hold them now, and the world as the water reads it. */
export interface WorldMedia {
  readonly water: WaterWorld;
  readonly bodies: readonly SceneWaterBody[];
  /** The world's structure grids as the fog's lattice rule places bodies among them. */
  readonly lattices: ReadonlyMap<number, PropGrid>;
  readonly fog: readonly FogPlaced[];
}

/** What making a world a stack asks of the voxel worlds. */
export interface LayerAdoptHost {
  media(w: OpenWorld): Promise<WorldMedia>;
  /** The world's staged write: its next manifest (and any edited chunks: none here). */
  save(w: OpenWorld, layerFiles?: readonly StagedFile[]): { ok: true; tags: Map<string, string | null> } | Exclude<StagedOutcome, { ok: true }>;
  /** The splines the project's scenes write into the world now, in their objects' id order. */
  splines(w: OpenWorld): StackSplines;
}

/** A cell a spline wrote that was changed by hand since: it stays in the base as it is (world cells). */
export interface LayerBaseMisfit {
  readonly entityId: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** What making a world a stack did. */
export interface LayerAdopted {
  readonly ok: true;
  readonly world: string;
  readonly layers: readonly VoxelLayer[];
  /** Base files that are links to the world grid's (unchanged), and files of their own (rewritten by the removals, or copies where links were refused). */
  readonly links: number;
  readonly own: number;
  /** Splines, water bodies and fog bodies taken out of the base, and the cells that took. */
  readonly splines: number;
  readonly water: number;
  readonly fog: number;
  readonly cells: number;
  readonly misfits: readonly LayerBaseMisfit[];
}


/**
 * Makes a world without layers a stack of its base (and a spline layer when splines wrote into it) and its Hand edits
 * layers, inside the world's queue. Refused when the world already is a stack.
 */
export async function adoptWorld(w: OpenWorld, host: LayerAdoptHost): Promise<LayerAdopted | { ok: false; error: VoxelWorldError }> {
  if (w.manifest.layers !== undefined) return refuse('layers_exist', 'conflict', `voxel world ${w.name} already is a layer stack`);
  const baseDir = join(w.dir, layerFolder(BASE_LAYER_ID));
  // A cut run's base goes: it is made again from the world grid as it is now.
  rmSync(baseDir, { recursive: true, force: true });
  mkdirSync(baseDir, { recursive: true });
  for (const name of w.manifest.regions) {
    const from = join(w.dir, gridFolder(0), name);
    try {
      linkSync(from, join(baseDir, name));
    } catch {
      copyFileSync(from, join(baseDir, name));
    }
  }
  const base = RegionWorld.scan(baseDir, w.world.opts, w.manifest.regions);
  const grid = w.world.opts.grid;
  // Splines first, as deleting them would: each record's cells put back, those changed since left alone.
  const splineIds = listedSplineRecords(w.dir);
  const made = await applySplineChanges({ world: base, record: (id) => readSplineRecord(w.dir, grid, id) }, splineIds.map((entityId) => ({ entityId, definition: null })));
  const misfits: LayerBaseMisfit[] = made.reports.flatMap((r) => [...r.leftAlone, ...r.misfits].map((c) => ({ entityId: r.entityId, x: c.x, y: c.y, z: c.z })));
  let cells = made.cells;
  // Then the bodies, read over the base: no spline writes there any more, so no river cell is ground to a lake.
  const media = await host.media(w);
  const into: WaterWorld = { ...media.water, key: `${media.water.key}\u0000base`, world: base, rivers: () => new CellSet() };
  const water = new WaterBodies().rewrite(into, w.name, media.bodies.map((b) => ({ before: b, after: null })), [], []);
  cells += water?.cells ?? 0;
  // Fog in the world grid only: a structure grid's fog is that grid's, not the base's.
  const worldFog = media.fog.filter((p) => p.lattice === 0 && p.world === w.name);
  const fog = rewriteFog(into, w.name, media.lattices, worldFog.map((p) => ({ before: p, after: null })), media.fog.filter((p) => !worldFog.includes(p)), { world: [], grids: new Map() });
  cells += fog?.cells ?? 0;
  base.save();
  const files = base.listedRegions();
  const layers: VoxelLayer[] = [{ id: BASE_LAYER_ID, kind: 'base', name: 'Base', on: true, files, settings: {} } as VoxelLayer];
  // The spline layer writes the splines back over the base: those that wrote here, and those the scenes write here now.
  const splines = host.splines(w);
  if (splineIds.length > 0 || splines.length > 0) layers.push(splineLayerEntry(BASE_LAYER_ID + 1));
  // Where hand edits land from now on: they hold nothing yet, so the compile is still the world grid as it is.
  layers.push(...handEditsLayers(layers.length));
  // The stamped objects' overlay as the stack's top row (its files stay the overlay's own, composed at every read).
  layers.push(propsRowEntry(layers.length));
  const next = { ...w.manifest, layers, nextLayer: layers.length };
  // The world grid is the stack's compile as it stands: its keys are written before the manifest names the stack.
  const digests = new SourceDigests();
  const keys = new Map<string, string>();
  for (const r of stackRegions(next, compiledLayers(layers), splines)) {
    const [rx, rz] = keyXZ(r);
    const key = regionColumnKey(w.dir, next, compiledLayers(layers), rx, rz, digests, splines);
    for (const f of regionColumnFiles(next.layout, next.regions, rx, rz)) keys.set(f, key);
  }
  const keysPath = join(w.dir, COMPILED_KEYS_FILE);
  writeCompiledKeys(w.dir, keys, existsSync(keysPath) ? sha256HexNative(readFileSync(keysPath)) : null);
  const was = w.manifest;
  w.manifest = next;
  const out = host.save(w);
  if (!out.ok) {
    w.manifest = was;
    return refuse('write_failed', 'internal', `voxel world ${w.name}: ${out.kind === 'external' ? `changed on disk: ${out.changed.join(', ')}` : out.why}`);
  }
  for (const id of splineIds) {
    const path = join(w.dir, SPLINE_RECORDS_FOLDER, splineRecordFile(id));
    rmSync(path, { force: true });
    w.records.set(id, { bytes: null, hash: null, value: emptyWorldRecord(grid) });
    w.stamps.set(path, fileStamp(path));
  }
  // The world's strokes describe it before it was a stack: none is stepped over the stack.
  w.history.length = 0;
  w.redo.length = 0;
  const links = files.filter((f) => existsSync(join(w.dir, gridFolder(0), f)) && statSync(join(baseDir, f)).ino === statSync(join(w.dir, gridFolder(0), f)).ino).length;
  return { ok: true, world: w.name, layers, links, own: files.length - links, splines: splineIds.length, water: media.bodies.length, fog: worldFog.length, cells, misfits };
}
