/**
 * The long work of making ground from images, as jobs of plain data: a new
 * landscape's folder written, an image, a biome map or a city written over a
 * world's files, an image read for what an import would make of it. A job reads its
 * image, works, and writes its files by itself, so the backend runs each on a
 * thread of its own ({@link LandscapeJobs}) and goes on answering every
 * other request; run from source, a job runs where it is asked.
 *
 * What the commands keep (voxel-world-create.ts, heightmap-import.ts): the
 * checks before, the world held closed meanwhile, the manifest after, and
 * putting the files back when a job stops part way.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MaterialDef } from '@thirdlight/project-model';
import type { CellBox } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { writeBiomeMapGrids, type BiomeMapReport, type BiomeMapSpec } from './biome-map';
import type { CityPlan } from './city-maps';
import { writeCity, type CityWritten } from './city-write';
import { readVoxelBoxes, writeVoxelBoxes, type VoxelBoxesWritten } from './voxel-boxes';
import { writeHeightmapGround, type HeightmapWritten, type LandscapeMeans } from './heightmap-ground';
import { fileSha256, imagePath } from './heightmap-layer';
import { heightRange, HeightmapUnreadable, RowCount, type HeightmapOpen, type HeightmapSpec, type HeightSource } from './heightmap-source';
import { newWriteCounts, type HeightmapGrid } from './heightmap-write';
import { refuse, type VoxelWorldError } from './voxel-world-answers';
import { writeHeightmapWorld } from './voxel-world-create';
import { replaceFile } from './voxel-world-files';

type Refused = { readonly ok: false; readonly error: VoxelWorldError };

/** The files of a world an import writes over. */
export interface ImportTarget {
  /** The folder they are in, and its name in the world (a failed write names it). */
  readonly dir: string;
  readonly folder: string;
  readonly grid: HeightmapGrid;
  /** The files it holds, as the world lists them. */
  readonly listed: readonly string[];
  /** Where each file is kept as it was (`<aside>/before/`), before the import's own takes its place. */
  readonly aside: string;
}

/** The folder of an import's kept files that holds them as they were before it. */
export const ASIDE_BEFORE = 'before';

/** A file an import wrote: the hash of its bytes before (null: it was not there) and after (null: it went). */
export interface ImportedFile {
  readonly name: string;
  readonly before: string | null;
  readonly after: string | null;
}

/** Writes an import's files into its target, each one it replaces kept aside first. */
function targetWriter(t: ImportTarget): { readonly files: ImportedFile[]; put(name: string, before: Uint8Array | null, after: Uint8Array | null): void; over(name: string, after: Uint8Array | null): void } {
  const files: ImportedFile[] = [];
  const put = (name: string, before: Uint8Array | null, after: Uint8Array | null): void => {
    const was = before === null ? null : sha256HexNative(before);
    if (before !== null) {
      mkdirSync(join(t.aside, ASIDE_BEFORE), { recursive: true });
      // Moved in once it is whole: what is put back after a job stopped here is never half a file.
      const part = join(t.aside, name);
      writeFileSync(part, before);
      renameSync(part, join(t.aside, ASIDE_BEFORE, name));
    }
    const r = replaceFile(t.dir, name, after, was);
    if (!r.ok) throw new Error(`${t.folder}/${name}: ${r.why}`);
    files.push({ name, before: was, after: r.hash });
  };
  /** A file written over whatever it holds. */
  const over = (name: string, after: Uint8Array | null): void => {
    const path = join(t.dir, name);
    put(name, existsSync(path) ? new Uint8Array(readFileSync(path)) : null, after);
  };
  return { files, put, over };
}

/** An image imported over a world's grid, or into its heightmap layer `layerId` (null: the grid). */
export interface HeightmapImportJob {
  readonly gameDir: string;
  readonly spec: HeightmapSpec;
  readonly target: ImportTarget;
  readonly layerId: number | null;
  readonly materials: readonly MaterialDef[];
}

/** The image's files written; `digest`: the image's, which a heightmap layer's settings keep. */
async function importHeightmapFiles(job: HeightmapImportJob, means: LandscapeMeans): Promise<{ readonly ok: true; readonly written: HeightmapWritten; readonly files: readonly ImportedFile[]; readonly digest: string | null } | Refused> {
  const { gameDir, spec, target: t, layerId, materials } = job;
  const to = targetWriter(t);
  const out = layerId === null ? { ground: { gridDir: t.dir, existing: new Set(t.listed), put: to.put } } : { levels: { layerId, put: to.over } };
  const r = await writeHeightmapGround({ gameDir, spec, at: '/args', grid: t.grid, out, materials }, means);
  if (!r.ok) return r;
  if (layerId === null) return { ok: true, written: r.written, files: to.files, digest: null };
  // A heightmap layer's grids the new image no longer reaches go.
  for (const name of t.listed) if (!r.written.levels.includes(name)) to.over(name, null);
  return { ok: true, written: r.written, files: to.files, digest: fileSha256(imagePath(gameDir, spec)) };
}

/** A biome map imported into a world's biome layer `layerId` (`ids`: each biome resource's id in the layer's table). */
export interface BiomeMapImportJob {
  readonly gameDir: string;
  readonly spec: BiomeMapSpec;
  readonly target: ImportTarget;
  readonly layerId: number;
  readonly ids: ReadonlyMap<string, number>;
}

/** The map's grids written (`names`: the layer's grids after it, by name). */
async function importBiomeMapFiles(job: BiomeMapImportJob, means: LandscapeMeans): Promise<{ readonly ok: true; readonly names: readonly string[]; readonly report: BiomeMapReport; readonly files: readonly ImportedFile[] } | Refused> {
  const { target: t } = job;
  const to = targetWriter(t);
  let source: HeightSource;
  try {
    source = await means.open(job.gameDir, { image: job.spec.image, colour: true });
  } catch (e) {
    if (e instanceof HeightmapUnreadable) return refuse('heightmap_unreadable', 'validation', e.message, '/args/image');
    throw e;
  }
  try {
    const { names, report } = await writeBiomeMapGrids(t.grid, job.layerId, source, job.spec, job.ids, to.over, newWriteCounts());
    // The grids the new map no longer reaches go.
    for (const name of t.listed) if (!names.has(name)) to.over(name, null);
    return { ok: true, names: [...names].sort(), report, files: to.files };
  } finally {
    await source.close();
  }
}

/** A city's maps imported into a world's city layer (its folder is `target`'s). */
export interface CityImportJob {
  readonly gameDir: string;
  readonly plan: CityPlan;
  readonly target: ImportTarget;
}

/** The layer's region files written; those the city no longer reaches go. */
async function importCityFiles(job: CityImportJob, means: LandscapeMeans): Promise<{ readonly ok: true; readonly written: CityWritten; readonly files: readonly ImportedFile[] } | Refused> {
  const to = targetWriter(job.target);
  const r = await writeCity({ gameDir: job.gameDir, plan: job.plan, grid: job.target.grid, at: '/args/folder' }, means.open, to.over);
  if (!r.ok) return r;
  for (const name of job.target.listed) if (!r.written.names.includes(name)) to.over(name, null);
  return { ok: true, written: r.written, files: to.files };
}

/** A file of finished blocks written over a world's grid, or into a sculpt layer (`sculpt`). */
export interface VoxelBoxesImportJob {
  readonly gameDir: string;
  readonly file: string;
  readonly target: ImportTarget;
  readonly sculpt: boolean;
  readonly materials: readonly MaterialDef[];
}

/** The region files the boxes change written; nothing is, and the import refused, when they change no cell. */
async function importVoxelBoxesFiles(job: VoxelBoxesImportJob): Promise<{ readonly ok: true; readonly written: VoxelBoxesWritten & { readonly box: CellBox; readonly boxes: number }; readonly files: readonly ImportedFile[] } | Refused> {
  const read = readVoxelBoxes(job.gameDir, job.file, job.materials, '/args/file');
  if (!read.ok) return read;
  const { target: t } = job;
  const to = targetWriter(t);
  const written = writeVoxelBoxes(read.boxes, { grid: t.grid, dir: t.dir, listed: t.listed, sculpt: job.sculpt }, to.put);
  if (to.files.length === 0) return refuse('no_change', 'validation', `the world holds every block of ${job.file} already: nothing to write`, '/args/file');
  return { ok: true, written: { ...written, box: read.boxes.box, boxes: read.boxes.count }, files: to.files };
}

/** An image read as an import reads it (`at`: where it sits in the arguments; `heights`: its height range is asked too). */
export interface HeightmapReadJob {
  readonly gameDir: string;
  readonly spec: HeightmapSpec;
  readonly at: string;
  readonly heights: boolean;
}

/** What an image holds (`heights` null: not asked, or every sample is the no-data value). */
async function readHeightmap(job: HeightmapReadJob, means: LandscapeMeans): Promise<{ readonly ok: true; readonly image: Pick<HeightSource, 'format' | 'width' | 'height' | 'unitMax' | 'noData' | 'windowed'>; readonly heights: { readonly min: number; readonly max: number } | null } | Refused> {
  let source: HeightSource;
  try {
    source = await means.open(job.gameDir, job.spec);
  } catch (e) {
    if (e instanceof HeightmapUnreadable) return refuse('heightmap_unreadable', 'validation', e.message, `${job.at}/image`);
    throw e;
  }
  try {
    const { format, width, height, unitMax, noData, windowed } = source;
    return { ok: true, image: { format, width, height, unitMax, noData, windowed }, heights: job.heights ? await heightRange(source, job.spec, new RowCount()) : null };
  } finally {
    await source.close();
  }
}

const JOBS = { create: writeHeightmapWorld, heightmap: importHeightmapFiles, biomes: importBiomeMapFiles, city: importCityFiles, boxes: importVoxelBoxesFiles, read: readHeightmap } as const;

export type LandscapeJobName = keyof typeof JOBS;
export type LandscapeJobInput<K extends LandscapeJobName> = Parameters<(typeof JOBS)[K]>[0];
export type LandscapeJobResult<K extends LandscapeJobName> = Awaited<ReturnType<(typeof JOBS)[K]>>;

/** Where landscape jobs run. */
export interface LandscapeJobs {
  /** Runs a job. It rejects when the job threw or its thread stopped, and nothing of it runs any more by then: what it wrote can be put back. */
  run<K extends LandscapeJobName>(job: K, input: LandscapeJobInput<K>): Promise<LandscapeJobResult<K>>;
}

/** Runs one job here. */
export function runLandscapeJob<K extends LandscapeJobName>(job: K, input: LandscapeJobInput<K>, means: LandscapeMeans): Promise<LandscapeJobResult<K>> {
  return (JOBS[job] as (input: LandscapeJobInput<K>, means: LandscapeMeans) => Promise<LandscapeJobResult<K>>)(input, means);
}

/** Jobs run on the thread that asks (from source: there is no thread script). */
export function landscapeJobsHere(open: HeightmapOpen): LandscapeJobs {
  return { run: (job, input) => runLandscapeJob(job, input, { open }) };
}
