/**
 * Cached bench worlds: the long bench placements of the picture set (the forest, the cover run's meadow, road,
 * reeds and stand, the water run's lake, river, fall, lava and sea) placed once into a bench project of their own in
 * staging's data root, beside the town they are made from, and taken from there by every later picture run (no
 * placing, no undo). `run.mjs bench-world <name> [--rebuild]` makes one (bench-world-cli.ts).
 *
 * A bench project is a copy of the town's project whose unchanged files are hard links: the backend writes every
 * file under a project folder as a new file renamed into place (the workspace's `writeAtomic`, the far cache's
 * fresh folder swapped in), so a placement replaces the bench project's link with a file of its own and never
 * writes the town's bytes. What the backend writes in place lives in folders that are not copied: the project's
 * own state (`.thirdlight/`: ownership, held bytes) and the voxel undo's scratch folder (`cache/voxel-undo`, emptied
 * when a world opens). The files naming the project (`project.json`, `content.json`, the scenes) are written anew
 * with the copy's id.
 *
 * A bench world is fresh while its key holds: the bench's name and options, a digest of its placement modules'
 * code (the packages they import left out: engine code changes every phase, and a cached world is then a project
 * saved by an earlier build, which the engine must open anyway; `--rebuild` covers a change to what a placement
 * writes), the engine's stored-format versions, and a digest of the town's voxel files. A new key replaces it.
 */
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DRESSING_FORMAT, PLANTS_FORMAT, PROJECT_SCHEMA_VERSION, VOXEL_KIT_FORMAT } from '@thirdlight/project-model';
import { FAR_CACHE_FORMAT, OVERRIDE_FORMAT_VERSION, PALETTE_CODEC_VERSION, PROP_STAMP_VERSION, REGION_FORMAT_VERSION, VOXEL_EDIT_VERSION } from '@thirdlight/voxel';
import { CONTENT_STORAGE_VERSION, farCacheDir, farCacheStale, readVoxelWorldManifest, SIDECAR_FORMAT, UNDO_SPILL_SEGMENTS, VOXEL_WORLD_FORMAT, VOXEL_WORLD_MANIFEST } from '@thirdlight/workspace';

import { codeDigest } from './world-cache';

/** The cached benches: the picture run each serves, its project's id and the modules whose code places it. */
export const BENCH_WORLDS = Object.freeze({
  forest: Object.freeze({ project: 'bench-town-forest', modules: Object.freeze(['./bench-forest']) }),
  cover: Object.freeze({ project: 'bench-town-cover', modules: Object.freeze(['./bench-cover', './bench-stand']) }),
  water: Object.freeze({ project: 'bench-town-water', modules: Object.freeze(['./bench-water']) }),
});
export type BenchWorldName = keyof typeof BENCH_WORLDS;
export const isBenchWorld = (name: string): name is BenchWorldName => Object.hasOwn(BENCH_WORLDS, name);

/** The town the bench worlds are copied from. */
export const BENCH_WORLD_SOURCE = 'voxel-slice';
/** The new bytes the cached worlds may hold together (their own files, not the links). */
export const BENCH_WORLDS_MAX_BYTES = 2 * 1024 ** 3;
/** Below this much free disk no bench world is made. */
export const BENCH_WORLD_MIN_FREE_BYTES = 4 * 1024 ** 3;
/** The record beside a bench world's project files. */
export const BENCH_WORLD_FILE = 'bench-world.json';

/** Folders of a project that are never copied: its own state, and the undo's scratch folder (both written in place). */
export const NOT_COPIED: readonly string[] = Object.freeze(['.thirdlight', UNDO_SPILL_SEGMENTS.join('/')]);
/** The files that name the project: written anew with the copy's id, never linked. */
export const RENAMED_FILES: readonly string[] = Object.freeze(['project.json', 'content.json']);

/** The engine's stored-format versions a bench world's files were written in. */
export function storedFormats(): Record<string, number> {
  return { PROJECT_SCHEMA_VERSION, CONTENT_STORAGE_VERSION, VOXEL_WORLD_FORMAT, SIDECAR_FORMAT, REGION_FORMAT_VERSION, PALETTE_CODEC_VERSION, VOXEL_EDIT_VERSION, OVERRIDE_FORMAT_VERSION, PROP_STAMP_VERSION, FAR_CACHE_FORMAT, PLANTS_FORMAT, DRESSING_FORMAT, VOXEL_KIT_FORMAT };
}

/** What a bench world's key is made of. */
export interface BenchWorldKeyParts {
  readonly bench: string;
  readonly options: Readonly<Record<string, unknown>>;
  readonly code: string;
  readonly formats: Readonly<Record<string, number>>;
  readonly regions: string;
}

const digest = (x: unknown): string => createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);

/** The key: a digest of its parts (the options' and formats' keys sorted, so their order is no change). */
export function benchWorldKey(p: BenchWorldKeyParts): string {
  const sorted = (o: Readonly<Record<string, unknown>>): Array<[string, unknown]> => Object.entries(o).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return digest([p.bench, sorted(p.options), p.code, sorted(p.formats), p.regions]);
}

/** Every file under `dir`, relative, sorted (folders named in `skip`, relative to `root`, left out). */
export function filesUnder(root: string, skip: readonly string[] = [], rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel === '' ? e.name : `${rel}/${e.name}`;
    if (skip.includes(r)) continue;
    if (e.isDirectory()) out.push(...filesUnder(root, skip, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/**
 * A digest of a project's voxel files (`voxels/`: names and bytes). A world manifest is read without its revision:
 * every other picture run places and undoes its bench on the town, which leaves the cells as they were and only the
 * revision moved, and that must not make the cached worlds stale.
 */
export function regionsDigest(projectDir: string): string {
  const dir = join(projectDir, 'voxels');
  const h = createHash('sha256');
  const bytes = (f: string): Buffer | string => {
    const b = readFileSync(join(dir, f));
    if (basename(f) !== VOXEL_WORLD_MANIFEST) return b;
    const { revision: _revision, ...rest } = JSON.parse(b.toString('utf8')) as Record<string, unknown>;
    return JSON.stringify(rest);
  };
  if (existsSync(dir)) for (const f of filesUnder(dir)) h.update(`${f}\0`).update(bytes(f));
  return h.digest('hex').slice(0, 16);
}

// Bundled by run.mjs into dist/, this module's own folder no longer holds the benches: the repository's does.
const HERE = process.env['TL_VOXEL_BENCH_REPO'] !== undefined && process.env['TL_VOXEL_BENCH_REPO'] !== '' ? join(process.env['TL_VOXEL_BENCH_REPO'], 'tools', 'voxel-bench') : dirname(fileURLToPath(import.meta.url));

/** A bench world's key parts now: its options, its placement code, the formats and the town's voxel files. */
export function benchWorldKeyParts(name: BenchWorldName, sourceDir: string, options: Readonly<Record<string, unknown>> = {}, codeDir = HERE): BenchWorldKeyParts {
  return { bench: name, options, code: codeDigest(BENCH_WORLDS[name].modules, codeDir, true), formats: storedFormats(), regions: regionsDigest(sourceDir) };
}

/** What `bench-world.json` holds. */
export interface BenchWorldRecord {
  readonly bench: string;
  readonly key: string;
  readonly parts: BenchWorldKeyParts;
  readonly source: string;
  readonly madeAt: string;
  /** What the placement wrote (the bench's own facts, as the picture run reports them). */
  readonly facts: Readonly<Record<string, unknown>>;
  readonly seconds: { readonly copy: number; readonly place: number; readonly settle: number };
  readonly files: { readonly linked: number; readonly copied: number; readonly ownBytes: number };
}

export function readBenchWorld(projectDir: string): BenchWorldRecord | null {
  try {
    return JSON.parse(readFileSync(join(projectDir, BENCH_WORLD_FILE), 'utf8')) as BenchWorldRecord;
  } catch {
    return null;
  }
}

export function writeBenchWorld(projectDir: string, r: BenchWorldRecord): void {
  const tmp = join(projectDir, `.${BENCH_WORLD_FILE}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(r, null, 1)}\n`);
  renameSync(tmp, join(projectDir, BENCH_WORLD_FILE));
}

/**
 * Why a world's far cache on disk is not current with the world's own revision (null: it is). A cache left one
 * command behind is built whole at the world's next open, which on the town takes longer than a picture run waits.
 */
export function benchWorldFarStale(projectDir: string, world: string): string | null {
  try {
    return farCacheStale(farCacheDir(projectDir, world), readVoxelWorldManifest(join(projectDir, 'voxels', world)));
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Whether a bench world is there, holds this key, and its far cache is current with its world. */
export const benchWorldFresh = (projectDir: string, key: string, world: string): boolean => readBenchWorld(projectDir)?.key === key && benchWorldFarStale(projectDir, world) === null;

/** A project API call over HTTP (the bench API's `api`). */
export type BenchWorldCall = (path: string, body?: unknown, method?: string) => Promise<{ status: number; json: Record<string, unknown> }>;

/**
 * A bench world claimed for a run: its bench-world command releases it at the end (its far cache then current on disk),
 * and a backend that released a project refuses it `workspace_closed` until it is taken over, as an owner ends an
 * outside edit. Asked once; taken over only when refused so; asked again, which must answer. Says which it was.
 */
export async function claimBenchWorld(api: BenchWorldCall, project: string): Promise<'open' | 'taken over'> {
  const ask = async (): Promise<Record<string, unknown>> => (await api('commands', { op: 'queryProject', projectId: project, args: {} })).json;
  // The refusal's reason sits inside its error (project_unavailable's details): read wherever the error puts it.
  const closed = (j: Record<string, unknown>): boolean => j['ok'] !== true && JSON.stringify(j['error'] ?? null).includes('"workspace_closed"');
  const first = await ask();
  if (first['ok'] === true) return 'open';
  if (!closed(first)) throw new Error(`${project} does not open: ${JSON.stringify(first).slice(0, 400)}`);
  const took = await api(`admin/projects/${project}/takeover`, {});
  if (took.status !== 200) throw new Error(`${project}: the takeover answered ${took.status} ${JSON.stringify(took.json).slice(0, 300)}`);
  const again = await ask();
  if (again['ok'] !== true) throw new Error(`${project} does not open after its takeover: ${JSON.stringify(again).slice(0, 400)}`);
  return 'taken over';
}

/**
 * A project file naming the project with the copy's id, its form kept: `project.json`'s id and name, and in the
 * content and scene files every `projectId` (their own and their command records', which must name the project
 * that holds them).
 */
export function renamedProjectFile(rel: string, text: string, from: string, to: string, name: string): string {
  const swap = (s: string, re: RegExp, by: string): string => {
    if (!re.test(s)) throw new Error(`${rel}: no ${re.source} to rename`);
    return s.replace(re, by);
  };
  if (rel === 'project.json') return swap(swap(text, new RegExp(`"id": *"${from}"`), `"id": "${to}"`), /"name": *"[^"]*"/, `"name": ${JSON.stringify(name)}`);
  return swap(text, new RegExp(`"projectId": *"${from}"`), `"projectId": "${to}"`).replace(new RegExp(`"projectId":( *)"${from}"`, 'g'), `"projectId":$1"${to}"`);
}

/**
 * The town's project copied to `dst` (which must not exist) as project `id`: every file a hard link but the ones
 * naming the project (written anew) and the folders never copied. Built in a hidden folder beside `dst` and renamed
 * into place, so a cut copy is never taken for a project.
 */
export function linkCopyProject(src: string, dst: string, id: string, name: string): { linked: number; copied: number } {
  if (existsSync(dst)) throw new Error(`${dst} exists: remove it first`);
  const from = JSON.parse(readFileSync(join(src, 'project.json'), 'utf8')) as { id: string };
  const tmp = join(dirname(dst), `.${id}.copy-${process.pid}`);
  rmSync(tmp, { recursive: true, force: true });
  let linked = 0;
  let copied = 0;
  for (const rel of filesUnder(src, NOT_COPIED)) {
    const to = join(tmp, rel);
    mkdirSync(dirname(to), { recursive: true });
    if (RENAMED_FILES.includes(rel) || /^scenes\/[^/]+\.json$/.test(rel)) {
      writeFileSync(to, renamedProjectFile(rel, readFileSync(join(src, rel), 'utf8'), from.id, id, name));
      copied++;
    } else {
      linkSync(join(src, rel), to);
      linked++;
    }
  }
  renameSync(tmp, dst);
  return { linked, copied };
}

/** The bytes of a project's own files: those not shared by a link with another folder. */
export function ownBytes(dir: string): number {
  let n = 0;
  for (const rel of filesUnder(dir)) {
    const s = lstatSync(join(dir, rel));
    if (s.nlink === 1) n += s.size;
  }
  return n;
}

/** The free bytes of the file system holding `path`. */
export function freeBytes(path: string): number {
  const s = statfsSync(path);
  return Number(s.bavail) * Number(s.bsize);
}

/** The links a project folder holds to files of `other` (the same inode in both). */
export function sharedFiles(dir: string, other: string): number {
  let n = 0;
  for (const rel of filesUnder(dir)) {
    const o = join(other, rel);
    if (existsSync(o) && statSync(o).ino === statSync(join(dir, rel)).ino) n++;
  }
  return n;
}
