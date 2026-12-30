/**
 * The light bakes of the worlds a process serves (voxel-far-light.ts): one at a time a world, on the far jobs' threads,
 * outside the world's queue, so commands and reads go on. A bake reads the world's far cache, so that is built first;
 * a change landing meanwhile leaves its nodes drawn without the bake (their keys differ) until the next one.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FAR_LIGHT_FILE_RE, FAR_LIGHT_FOLDER, FAR_LIGHT_MANIFEST, farLightFiles, farLightManifestProblem, NEAR_LIGHT_FILE_RE, type FarLightManifest, type GridPlacement } from '@thirdlight/voxel';
import { sha256HexNative } from './digest';
import { clearFarLight, farLightDir, readFarLightManifest, type FarLightAsk } from './voxel-far-light';
import type { FarSea } from './voxel-far-cache';
import type { FarCacheJobs } from './voxel-far-jobs';
import { farBuildStop, farBuildStopped, stopFarBuild } from './voxel-far-stop';
import { fileStamp, refuse, worldKey, type OpenWorld, type RegionFileAnswer, type VoxelWorldError } from './voxel-world-answers';

/** The most looks one bake takes. */
export const LIGHT_ASKS_MAX = 32;

/** A bake's course. */
export interface VoxelLightJob {
  readonly state: 'waiting' | 'baking' | 'done' | 'failed' | 'stopped';
  readonly done: number;
  readonly total: number;
  readonly startedAt: number;
  readonly millis: number;
  readonly looks: number;
  readonly why?: string;
}

/** A world's light bakes and the one running or last run (null: none since the process began). */
export type VoxelLightInfo = { readonly ok: true; readonly world: string; readonly revision: number; readonly manifest: FarLightManifest | null; readonly job: VoxelLightJob | null } | { readonly ok: false; readonly error: VoxelWorldError };

interface Running {
  job: VoxelLightJob;
  readonly stop: Int32Array;
  ended: Promise<void>;
}

export interface LightBakesHost {
  projectDir(projectId: string): string | null;
  readonly jobs: FarCacheJobs;
  load(projectId: string, name: string): Promise<OpenWorld | { ok: false; error: VoxelWorldError }>;
  /** Builds what the world's far cache lacks; null once it is current, or why it is not. */
  farCurrent(w: OpenWorld): Promise<string | null>;
  placements(w: OpenWorld): GridPlacement[];
  sea(w: OpenWorld): FarSea | null;
}

/** Why a request's looks are not ones a bake can take (null: they are). */
export function farLightAsksProblem(v: unknown): string | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > LIGHT_ASKS_MAX) return `looks is a list of 1 to ${LIGHT_ASKS_MAX}`;
  const numbers = (x: unknown, n?: number): x is number[] => Array.isArray(x) && (n === undefined || x.length === n) && x.every((c) => typeof c === 'number' && Number.isFinite(c));
  const seen = new Set<string>();
  for (const [i, raw] of (v as unknown[]).entries()) {
    const a = raw as Partial<FarLightAsk> | null;
    if (typeof a !== 'object' || a === null || typeof a.sceneId !== 'string' || a.sceneId === '' || typeof a.presetId !== 'string') return `looks[${i}] names its sceneId and presetId`;
    const key = `${a.sceneId}\u0000${a.presetId}`;
    if (seen.has(key)) return `looks[${i}] is asked twice`;
    seen.add(key);
    const l = a.look;
    if (typeof l !== 'object' || l === null) return `looks[${i}].look is missing`;
    if (l.sun !== null && (typeof l.sun !== 'object' || !numbers(l.sun.dir, 3) || !numbers(l.sun.colour, 3) || Math.abs(Math.hypot(...l.sun.dir) - 1) > 0.01)) return `looks[${i}].look.sun is {dir, colour} with a unit dir, or null`;
    if (!numbers(l.sky, 12)) return `looks[${i}].look.sky is 12 numbers`;
    if (!numbers(l.lamps) || l.lamps.length % 20 !== 0) return `looks[${i}].look.lamps is 20 numbers a lamp`;
    if (typeof l.materials !== 'object' || l.materials === null || !Object.entries(l.materials).every(([k, c]) => /^\d{1,5}$/.test(k) && numbers(c, 6))) return `looks[${i}].look.materials is six numbers by material id`;
  }
  return null;
}

export class VoxelLightBakes {
  private readonly running = new Map<string, Running>();
  /** A light file's hash with the stamp it was taken at. */
  private readonly tags = new Map<string, { stamp: string; hash: string }>();

  constructor(private readonly host: LightBakesHost) {}

  private dir(w: { readonly projectId: string; readonly name: string }): string | null {
    const p = this.host.projectDir(w.projectId);
    return p === null ? null : farLightDir(p, w.name);
  }

  private answer(w: OpenWorld): VoxelLightInfo {
    const dir = this.dir(w);
    const m = dir === null ? null : readFarLightManifest(dir);
    // A world made again under its name is another world: the light of the one before is not its.
    const manifest = m !== null && m.worldId === w.manifest.worldId ? m : null;
    return { ok: true, world: w.name, revision: w.manifest.revision, manifest, job: this.running.get(worldKey(w))?.job ?? null };
  }

  async info(projectId: string, name: string): Promise<VoxelLightInfo> {
    const w = await this.host.load(projectId, name);
    return 'ok' in w ? w : this.answer(w);
  }

  /** Starts a bake of `asks`, `near`: with the near light (near-light.ts) ({@link farLightAsksProblem} says why not); answers at once, `info` tells its course. */
  async start(projectId: string, name: string, asks: readonly FarLightAsk[], near = false): Promise<VoxelLightInfo> {
    const problem = farLightAsksProblem(asks);
    if (problem !== null) return refuse('invalid_request', 'validation', problem, '/looks');
    const w = await this.host.load(projectId, name);
    if ('ok' in w) return w;
    const dir = this.dir(w);
    const { light } = this.host.jobs;
    if (dir === null || light === undefined) return refuse('light_unavailable', 'internal', 'this process bakes no light');
    const key = worldKey(w);
    const had = this.running.get(key)?.job.state;
    if (had === 'waiting' || had === 'baking') return refuse('light_baking', 'conflict', `voxel world ${name}'s light is being baked already: stop it or wait for it`);
    const startedAt = Date.now();
    const r: Running = { job: { state: 'waiting', done: 0, total: 0, startedAt, millis: 0, looks: asks.length }, stop: farBuildStop(), ended: Promise.resolve() };
    const set = (part: Partial<VoxelLightJob>): void => void (r.job = { ...r.job, millis: Date.now() - startedAt, ...part });
    this.running.set(key, r);
    r.ended = (async () => {
      try {
        const stale = await this.host.farCurrent(w);
        if (farBuildStopped(r.stop)) return set({ state: 'stopped' });
        if (stale !== null) return set({ state: 'failed', why: `its far cache is not current: ${stale}` });
        set({ state: 'baking' });
        await light({ worldDir: w.dir, farDir: w.farDir, dir, asks, grids: this.host.placements(w), sea: this.host.sea(w), near, stop: r.stop }, (done, total) => set({ done, total }));
        set({ state: 'done' });
      } catch (e) {
        set(farBuildStopped(r.stop) ? { state: 'stopped' } : { state: 'failed', why: e instanceof Error ? e.message : String(e) });
      }
    })();
    return this.answer(w);
  }

  /** Stops a world's bake (what was there before it stays). */
  async cancel(projectId: string, name: string): Promise<VoxelLightInfo> {
    const w = await this.host.load(projectId, name);
    if ('ok' in w) return w;
    await this.end(worldKey(w));
    return this.answer(w);
  }

  /** Takes a world's bakes away: all, a scene's, or one look's. */
  async clear(projectId: string, name: string, sceneId?: string, presetId?: string): Promise<VoxelLightInfo> {
    const w = await this.host.load(projectId, name);
    if ('ok' in w) return w;
    await this.end(worldKey(w));
    const dir = this.dir(w);
    if (dir !== null) clearFarLight(dir, sceneId, presetId);
    return this.answer(w);
  }

  /** Where a light tile lies and its tag. */
  async file(projectId: string, name: string, file: string): Promise<RegionFileAnswer> {
    if (!FAR_LIGHT_FILE_RE.test(file) && !NEAR_LIGHT_FILE_RE.test(file)) return refuse('invalid_request', 'validation', 'not a light file name', '/file');
    const w = await this.host.load(projectId, name);
    if ('ok' in w) return w;
    const dir = this.dir(w);
    if (dir === null || !existsSync(join(dir, file))) return refuse('region_not_found', 'not_found', `voxel world ${name} has no light file ${file}`);
    // Named by its bake's id, so its bytes never change: the name is the tag.
    return { ok: true, path: join(dir, file), etag: file };
  }

  /** The files an export ships with the far cache (none: no bake of this world). */
  shipped(w: OpenWorld): Array<{ name: string; path: string; digest: string; byteLength: number }> {
    const dir = this.dir(w);
    const m = dir === null ? null : readFarLightManifest(dir);
    if (dir === null || m === null || m.worldId !== w.manifest.worldId || farLightManifestProblem(m) !== null) return [];
    const names = [FAR_LIGHT_MANIFEST, ...new Set(m.bakes.flatMap(farLightFiles))].filter((f) => existsSync(join(dir, f)));
    return names.map((f) => ({ name: `${FAR_LIGHT_FOLDER}${f}`, path: join(dir, f), digest: this.tag(join(dir, f)), byteLength: statSync(join(dir, f)).size }));
  }

  private tag(path: string): string {
    const stamp = fileStamp(path);
    const had = this.tags.get(path);
    if (had?.stamp === stamp) return had.hash;
    const hash = sha256HexNative(readFileSync(path));
    this.tags.set(path, { stamp, hash });
    return hash;
  }

  /** Stops a bake and waits for it (nothing runs: at once). */
  async end(key: string): Promise<void> {
    const r = this.running.get(key);
    if (r === undefined) return;
    stopFarBuild(r.stop);
    await r.ended;
  }

  /** A world renamed or deleted: its bake ends, and is not told of any more. */
  async release(key: string): Promise<void> {
    await this.end(key);
    this.running.delete(key);
  }

  /** The process ends. */
  close(): void {
    for (const r of this.running.values()) stopFarBuild(r.stop);
    this.running.clear();
  }
}
