/**
 * Which voxel worlds this process has open, and how one is opened: a world
 * is read from its folder on first use (its manifest, the listings of its
 * grids' region files and prop overlays, the files' stamps and a fresh undo
 * store), and kept until its project closes or its files cannot be read.
 * A world that could not be opened is tried again next time. The names
 * answers give a world's region files, and how a world's commands queue,
 * live here too, beside the world they read.
 */
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { UndoStore, VOXEL_WORLD_NAME_RE, WORLD_GRID_ID, type ChunkCoord } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { ReadTurns } from './read-turns';
import { DiskUndoSpill, RegionWorld, addressName, addressOf } from './voxel-world-files';
import { STRUCTURE_OVERRIDES_FILE } from './voxel-structure-writes';
import { farCacheDir } from './voxel-far-cache';
import { dropPlantLists } from './voxel-plants';
import { listedSplineRecords, splineRecordFile, SPLINE_RECORDS_FOLDER } from './voxel-spline-writes';
import { gridFolder, liftManifest, parseVoxelWorldManifest, propsFolder, worldOptions, VOXEL_WORLD_MANIFEST, VOXEL_WORLDS_FOLDER, type VoxelWorldManifest } from './voxel-world-manifest';
import { fileStamp, refuse, type OpenWorld, type UnreadableVoxelFile, type VoxelWorldError, type VoxelWorldsOptions, type WorldState } from './voxel-world-answers';

/** Where a world's undo records spill in its project (`<segments>/<world>`): emptied whenever the world is opened. */
export const UNDO_SPILL_SEGMENTS = ['cache', 'voxel-undo'] as const;
/** Where a world's flattened stamped grids are written for an export (`<segments>/<world>/grid-<id>`): made again by each export. */
export const FLAT_CACHE_SEGMENTS = ['cache', 'voxel-flat'] as const;

/** The voxel worlds open in this process, by project and name. */
export class OpenWorlds {
  private readonly open = new Map<string, Promise<OpenWorld | { ok: false; error: VoxelWorldError }>>();
  /** The worlds opened, by their pending open (what {@link residency} reads without waiting). */
  private readonly known = new WeakMap<Promise<unknown>, OpenWorld>();
  /** Each project's folder as its worlds were first read (a closed project's is asked of no registry any more). */
  private readonly projectDirs = new Map<string, string>();
  /** The worlds held closed, by when each is let go. */
  private readonly held = new Map<string, Promise<void>>();

  /**
   * `opening`: told a project's world is about to be read for the first time in this process (before any command on it applies).
   * `reading`: reads what else opening the world takes, before whoever asked for it has it.
   * `opened`: told a world was read from its folder (once a time it is opened).
   */
  constructor(
    private readonly opts: Pick<VoxelWorldsOptions, 'projectDir' | 'residentBytes' | 'readTurnBytes'>,
    private readonly opening?: (projectId: string) => void,
    private readonly reading?: (w: OpenWorld, turns: ReadTurns) => Promise<void>,
    private readonly opened?: (w: OpenWorld) => void,
  ) {}

  load(projectId: string, name: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }> {
    if (!VOXEL_WORLD_NAME_RE.test(name)) return Promise.resolve(refuse('invalid_request', 'validation', `a world name matches ${VOXEL_WORLD_NAME_RE.source}`, '/world'));
    const key = `${projectId}\u0000${name}`;
    let p = this.open.get(key);
    if (p === undefined) {
      this.opening?.(projectId);
      p = this.openWorld(projectId, name);
      this.open.set(key, p);
      const opened = p;
      void opened.then((w) => {
        // Closed while it was read: nothing is started for it.
        if ('ok' in w || this.open.get(key) !== opened) return;
        this.known.set(opened, w);
        this.opened?.(w);
      });
      // A world that could not be opened is tried again next time (it may be written meanwhile).
      void p.then((w) => {
        if ('ok' in w && this.open.get(key) === p) this.open.delete(key);
      });
    }
    return p;
  }

  /**
   * Holds a world closed (its files are being written over, on another thread): an open asked for meanwhile waits, and
   * reads the world once the function this answers is called.
   */
  hold(projectId: string, name: string): () => void {
    const key = `${projectId}\u0000${name}`;
    let go!: () => void;
    const until = new Promise<void>((done) => (go = done));
    this.held.set(key, until);
    return () => {
      if (this.held.get(key) === until) this.held.delete(key);
      go();
    };
  }

  /** The open of a world under way or done, if there is one (it answers once it is). */
  current(projectId: string, name: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }> | undefined {
    return this.open.get(`${projectId}\u0000${name}`);
  }

  private async openWorld(projectId: string, name: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }> {
    for (let held = this.held.get(`${projectId}\u0000${name}`); held !== undefined; held = this.held.get(`${projectId}\u0000${name}`)) await held;
    const projectDir = this.opts.projectDir(projectId);
    if (projectDir === null) return refuse('project_not_found', 'not_found', `project ${projectId} cannot be opened`);
    this.projectDirs.set(projectId, projectDir);
    const dir = join(projectDir, VOXEL_WORLDS_FOLDER, name);
    const turns = new ReadTurns(this.opts.readTurnBytes);
    const state = await this.readState(projectDir, dir, name, turns);
    if ('ok' in state) return state;
    const w: OpenWorld = { projectId, name, dir, farDir: farCacheDir(projectDir, name), farTags: new Map(), ...state, answers: new Map(), queue: Promise.resolve() };
    // Read ahead only: what cannot be read is met again by whoever needs it, and the world opens all the same.
    await this.reading?.(w, turns).catch(() => undefined);
    return w;
  }

  /** Reads a world folder: manifest, region files, a fresh undo store and the files' stamps. The thread is given back between files (`turns`). */
  async readState(projectDir: string, dir: string, name: string, turns = new ReadTurns(this.opts.readTurnBytes)): Promise<WorldState | { ok: false; error: VoxelWorldError }> {
    let manifest: VoxelWorldManifest;
    let manifestHash: string;
    const manifestPath = join(dir, VOXEL_WORLD_MANIFEST);
    const manifestStamp = fileStamp(manifestPath);
    try {
      const bytes = readFileSync(manifestPath);
      manifestHash = sha256HexNative(bytes);
      manifest = parseVoxelWorldManifest(liftManifest(JSON.parse(bytes.toString('utf8')) as Record<string, unknown>, dir));
    } catch (e) {
      if (!existsSync(manifestPath)) return refuse('world_not_found', 'not_found', `this project has no voxel world ${name}`);
      return refuse('world_unreadable', 'internal', `voxel world ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Undo records of an earlier run (or of the files before someone else changed them) are gone: the folder starts
    // empty. Emptied before the files are read in turns: a world closed and opened again meanwhile keeps its own.
    const spillDir = join(projectDir, ...UNDO_SPILL_SEGMENTS, name);
    rmSync(spillDir, { recursive: true, force: true });
    mkdirSync(spillDir, { recursive: true });
    const opts = worldOptions(manifest);
    const gridDir = join(dir, gridFolder(WORLD_GRID_ID));
    const stamps = new Map<string, string>([[manifestPath, manifestStamp]]);
    // Stamped before the read: a change while reading moves the stamp, and the next check reads the world again.
    for (const file of manifest.regions) stamps.set(join(gridDir, file), fileStamp(join(gridDir, file)));
    // Opened on demand: a file's chunks load when an edit reaches them, so a world of any size is served in bounded memory.
    const world = await RegionWorld.scanInTurns(gridDir, opts, manifest.regions, turns, this.opts.residentBytes);
    const grids = new Map<number, RegionWorld>();
    for (const g of manifest.grids) {
      const dirOf = join(dir, gridFolder(g.id));
      for (const file of g.regions) stamps.set(join(dirOf, file), fileStamp(join(dirOf, file)));
      grids.set(g.id, await RegionWorld.scanInTurns(dirOf, worldOptions(manifest, g.id), g.regions, turns, this.opts.residentBytes));
    }
    // Each lattice's prop overlay: its files stamped and checked as region files are (opened on demand).
    const props = new Map<number, RegionWorld>();
    for (const [id, listing] of [[WORLD_GRID_ID, manifest.props] as const, ...manifest.grids.map((g) => [g.id, g.props] as const)]) {
      if (listing === undefined) continue;
      const dirOf = join(dir, propsFolder(id));
      for (const file of listing.regions) stamps.set(join(dirOf, file), fileStamp(join(dirOf, file)));
      props.set(id, await RegionWorld.scanInTurns(dirOf, worldOptions(manifest, id), listing.regions, turns, this.opts.residentBytes));
    }
    // A grid's overrides file is stamped with its region files (read when a command first needs it).
    for (const g of manifest.grids) {
      const path = join(dir, gridFolder(g.id), STRUCTURE_OVERRIDES_FILE);
      stamps.set(path, fileStamp(path));
    }
    // So is every spline's record.
    for (const id of listedSplineRecords(dir)) {
      const path = join(dir, SPLINE_RECORDS_FOLDER, splineRecordFile(id));
      stamps.set(path, fileStamp(path));
    }
    return { manifest, manifestHash, world, grids, props, overrides: new Map(), reports: new Map(), records: new Map(), splineReports: new Map(), undo: new UndoStore(opts.grid, new DiskUndoSpill(spillDir)), history: [], redo: [], stamps };
  }

  /**
   * The files of a world (the manifest and `files`, by default every listed
   * region of every grid; a structure grid's named `grid-<id>/<file>`)
   * someone else changed since this process last read or wrote them: a
   * moved stamp whose bytes still hash to what this process knows is not a
   * change (the stamp is renewed).
   */
  changedOnDisk(w: OpenWorld, files?: readonly string[]): string[] {
    const checks: Array<{ name: string; path: string; known: string | null | undefined }> = [{ name: VOXEL_WORLD_MANIFEST, path: join(w.dir, VOXEL_WORLD_MANIFEST), known: w.manifestHash }];
    const overlays = [...(w.manifest.props?.regions ?? []).map((f) => `${propsFolder(WORLD_GRID_ID)}/${f}`), ...w.manifest.grids.flatMap((g) => (g.props?.regions ?? []).map((f) => `${propsFolder(g.id)}/${f}`))];
    const all = files ?? [...w.manifest.regions, ...w.manifest.grids.flatMap((g) => g.regions.map((f) => `${gridFolder(g.id)}/${f}`)), ...overlays];
    for (const name of all) {
      const { world: g, file } = regionNamed(w, name);
      if (g === undefined) continue;
      checks.push({ name, path: join(g.dir, file), known: g.files.get(file)?.hash });
    }
    if (files === undefined) {
      for (const g of w.manifest.grids) {
        const held = w.overrides.get(g.id);
        // A file this process never read: any change of its stamp is someone else's (absent: known absent).
        checks.push({ name: `${gridFolder(g.id)}/${STRUCTURE_OVERRIDES_FILE}`, path: join(w.dir, gridFolder(g.id), STRUCTURE_OVERRIDES_FILE), known: held === undefined ? undefined : held.hash });
      }
      for (const id of new Set([...listedSplineRecords(w.dir), ...w.records.keys()])) {
        const held = w.records.get(id);
        checks.push({ name: `${SPLINE_RECORDS_FOLDER}/${splineRecordFile(id)}`, path: join(w.dir, SPLINE_RECORDS_FOLDER, splineRecordFile(id)), known: held === undefined ? undefined : held.hash });
      }
    }
    const changed: string[] = [];
    for (const c of checks) {
      const stamp = fileStamp(c.path);
      const was = w.stamps.get(c.path);
      if (was === stamp) continue;
      if (was === undefined && stamp === 'absent') continue;
      let now: string | null = null;
      try {
        now = stamp === 'absent' ? null : sha256HexNative(readFileSync(c.path));
      } catch {
        now = null;
      }
      if (c.known !== undefined && now !== null && now === c.known) w.stamps.set(c.path, stamp);
      else changed.push(c.name);
    }
    return changed;
  }

  forget(w: OpenWorld): void {
    this.forgetNamed(w.projectId, w.name);
  }

  /** Forgets a world by name whether it is open, opening or not (its next use reads the folder again). */
  forgetNamed(projectId: string, name: string): void {
    this.open.delete(`${projectId}\u0000${name}`);
  }

  openNow(projectId: string, world: string): OpenWorld | null {
    const p = this.open.get(`${projectId}\u0000${world}`);
    return p === undefined ? null : (this.known.get(p) ?? null);
  }
  /** The project's worlds this process has open now. */
  openOf(projectId: string): OpenWorld[] {
    const out: OpenWorld[] = [];
    for (const [key, p] of this.open) {
      const w = key.startsWith(`${projectId}\u0000`) ? this.known.get(p) : undefined;
      if (w !== undefined) out.push(w);
    }
    return out;
  }

  /**
   * What an open world holds in this process: the store bytes of its loaded
   * region files, how many of its listed files are loaded, and the loads
   * and drops since it opened (null: not open).
   */
  residency(projectId: string, name: string): { residentBytes: number; loaded: number; listed: number; loads: number; drops: number } | null {
    const known = this.openNow(projectId, name);
    if (known === null) return null;
    const world = known.world;
    let loaded = 0;
    for (const f of world.files.values()) if (f.loaded && f.hash !== null) loaded++;
    return { residentBytes: world.residentBytes, loaded, listed: world.listedRegions().length, loads: world.counters.loads, drops: world.counters.drops };
  }

  /** Forgets a project's open worlds (or every world). */
  close(projectId?: string): void {
    for (const key of [...this.open.keys()]) if (projectId === undefined || key.startsWith(`${projectId}\u0000`)) this.open.delete(key);
    // The plants' decoded tile lists go with their project.
    if (projectId === undefined) {
      dropPlantLists();
      this.projectDirs.clear();
      return;
    }
    // The folder its worlds were read from: the service is not asked while the project closes (a release then takeover
    // answered otherwise when it was).
    const dir = this.projectDirs.get(projectId);
    if (dir !== undefined) dropPlantLists(dir);
    this.projectDirs.delete(projectId);
  }
}

/** Who held a world's queue, how long they waited for it and how long they held it (a bench's trace; never asserted). */
export type VoxelQueueTrace = (world: string, holder: string, waitedMs: number, heldMs: number) => void;
let queueTrace: VoxelQueueTrace | null = null;

/** Traces every world queue's holders from now on (null: stops). The backend sets it only when a bench asks. */
export function traceVoxelQueues(trace: VoxelQueueTrace | null): void {
  queueTrace = trace;
}

/** Runs `fn` after the world's queued commands (reads see no half-applied command); `holder` names it in a trace. */
export function queued<T>(w: OpenWorld, fn: () => Promise<T>, holder = 'command'): Promise<T> {
  const trace = queueTrace;
  const asked = trace === null ? 0 : performance.now();
  const run = w.queue.then(
    trace === null
      ? fn
      : async () => {
          const t0 = performance.now();
          try {
            return await fn();
          } finally {
            trace(w.name, holder, t0 - asked, performance.now() - t0);
          }
        },
  );
  w.queue = run.catch(() => undefined);
  return run;
}

/** A world's listed files that cannot be read (cut short, damaged, of another world, gone). */
export function unreadableFiles(w: OpenWorld): UnreadableVoxelFile[] {
  const of = (g: RegionWorld, folder: string): UnreadableVoxelFile[] => [...g.damagedRegions].map(([file, why]) => ({ file: `${VOXEL_WORLDS_FOLDER}/${w.name}/${folder}/${file}`, why }));
  return [...of(w.world, gridFolder(WORLD_GRID_ID)), ...[...w.grids].flatMap(([id, g]) => of(g, gridFolder(id))), ...[...w.props].flatMap(([id, g]) => of(g, propsFolder(id)))];
}

/** The refusal of a command that met files someone else changed: the world is read again first. */
export function changedRefusal(w: OpenWorld, changed: readonly string[]): { ok: false; error: VoxelWorldError } {
  const shown = changed.slice(0, 4).join(', ') + (changed.length > 4 ? `, … (${changed.length})` : '');
  return refuse('world_changed', 'conflict', `voxel world ${w.name} changed on disk outside this backend (${shown}); reloaded at revision ${w.manifest.revision}, undo history cleared: read the world again, then send the edit again`);
}

/** A chunk's region file name as answers name it: the world grid's by name, a structure grid's `grid-<id>/<name>`. */
export function fileName(w: OpenWorld, c: ChunkCoord & { readonly grid?: number }): string {
  const name = addressName(addressOf(w.world.opts.grid, w.manifest.layout, w.manifest.footprint, c));
  return c.grid === undefined || c.grid === WORLD_GRID_ID ? name : `${gridFolder(c.grid)}/${name}`;
}

/** A region file's tag as last written or read ({@link fileName}'s names). */
export function fileTag(w: OpenWorld, name: string): string | null {
  const { world, file } = regionNamed(w, name);
  return world?.files.get(file)?.hash ?? null;
}

/**
 * The region world a file name of an answer belongs to and its name there: the world grid's `<name>`, a structure
 * grid's `grid-<id>/<name>`, a prop overlay's `props/<name>` (the world grid's) or `grid-<id>/props/<name>`.
 */
export function regionNamed(w: OpenWorld, name: string): { world: RegionWorld | undefined; file: string } {
  const overlay = /^(?:grid-(\d+)\/)?props\/([^/]+)$/.exec(name);
  if (overlay !== null) return { world: w.props.get(overlay[1] === undefined ? WORLD_GRID_ID : Number(overlay[1])), file: overlay[2]! };
  const inGrid = /^grid-(\d+)\/(.+)$/.exec(name);
  return inGrid === null ? { world: w.world, file: name } : { world: w.grids.get(Number(inGrid[1])), file: inGrid[2]! };
}
