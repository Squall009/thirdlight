/**
 * A cached bench world made (`node tools/voxel-bench/run.mjs bench-world forest|cover|water [--rebuild]`): staging's
 * town (`voxel-slice`) copied as a hard-linked project beside it (bench-world.ts), the bench placed into the copy by
 * the same bench code the picture run's light-shots uses (no undo), the far cache read until it is current with the world (a cache left behind would be built whole at the next open), and
 * `bench-world.json` written with the key. Nothing is done while the world there holds the key (`--rebuild` makes it
 * again). Refused under 4 GB free on the disk, and taken out again when the three worlds' own bytes would pass 2 GB.
 * The town is never written: its voxel files are compared (sha256) before and after.
 *
 * Staging is started (6G) when it is not running and stopped after if it was started here. The copy is released in
 * the backend at the end (its ownership file says so) and the undo's scratch folder removed: the next open starts
 * the world without an undo history, as the copy did.
 *
 *   --origin URL (staging's)   --world NAME (far)
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { commandEnvelope } from '../../tests/support/commands';
import { placeBenchCover } from './bench-cover';
import { placeBenchForest } from './bench-forest';
import { placeBenchStand, placeStandWoods } from './bench-stand';
import { placeBenchWater } from './bench-water';
import { BENCH_WORLD_MIN_FREE_BYTES, BENCH_WORLD_SOURCE, BENCH_WORLDS, BENCH_WORLDS_MAX_BYTES, benchWorldFarStale, benchWorldFresh, benchWorldKey, benchWorldKeyParts, filesUnder, freeBytes, isBenchWorld, linkCopyProject, ownBytes, readBenchWorld, writeBenchWorld, type BenchWorldName } from './bench-world';
import { benchApi } from './flight-camera';

const argv = process.argv.slice(2);
const arg = (name: string): string | null => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? null : (argv[i + 1] ?? null);
};
const NAME = argv[0] ?? '';
const REBUILD = argv.includes('--rebuild');
const ORIGIN = arg('origin') ?? 'http://127.0.0.1:4180';
const WORLD = arg('world') ?? 'far';
const ROOT = join(homedir(), 'thirdlight-staging-p45');
const PROJECTS = join(ROOT, 'projects');
const SOURCE = join(PROJECTS, BENCH_WORLD_SOURCE);
const t0 = Date.now();
const secs = (from = t0): number => Math.round((Date.now() - from) / 1000);
const log = (s: string): void => console.log(`bench-world (${secs()} s): ${s}`);
const GB = 1024 ** 3;

const stagingActive = (): boolean => spawnSync('systemctl', ['is-active', '--quiet', 'thirdlight-staging']).status === 0;
const voxelShas = (dir: string): string => {
  const h = createHash('sha256');
  for (const f of filesUnder(join(dir, 'voxels'))) h.update(`${f}\0`).update(createHash('sha256').update(readFileSync(join(dir, 'voxels', f))).digest());
  return h.digest('hex');
};

/** The bench placed into the copy as the picture run's light-shots places it; its facts as that run reports them. */
async function place(name: BenchWorldName, b: ReturnType<typeof benchApi>, projectDir: string, project: string): Promise<Record<string, unknown>> {
  const clientId = 'voxel-bench-bench-world';
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', commandEnvelope(op, project, op === 'editVoxels' ? undefined : await b.revision(), args, clientId))).json;
  const settleFar = (): Promise<unknown> => b.api(`voxels/${WORLD}/far`, {}, 'GET');
  const addPack = async (id: string): Promise<Record<string, unknown>> => (await b.api(`packs/${id}`, { origin: { kind: 'mcp', clientId } })).json;
  const query = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', { op, projectId: project, args })).json;
  if (name === 'forest') {
    const forest = await placeBenchForest({ raw, settleFar, projectDir, addPack, query }, WORLD, { tree: 'kit' });
    return { benchCover: { forest: forest.facts } };
  }
  if (name === 'cover') {
    // In light-shots' order: the stand's woods, the cover, then the stand.
    await placeStandWoods({ raw, projectDir, settleFar }, WORLD);
    const cover = await placeBenchCover({ raw, addPack, settleFar, projectDir }, WORLD);
    const stand = await placeBenchStand({ raw, projectDir });
    return { benchCover: { ...cover.facts, stand: stand.facts } };
  }
  const water = await placeBenchWater({ command: (op, args) => b.command(op, args), raw, settleFar, query }, WORLD);
  return { benchWater: water.facts };
}

/** How long the far cache may take to catch up with the placement's last command. */
const FAR_SETTLE_MS = 20 * 60_000;
/** Between two reads of the far cache: a command's follow-up (a fluid's settle) can land after a first answer. */
const FAR_SETTLE_GAP_MS = 5_000;

/**
 * Reads the far cache until the backend answers it built (200) and, on disk, at the world's own revision, twice in a
 * row: released while a follow-up still runs, the world would be left a revision ahead of its cache.
 */
async function farCurrent(b: ReturnType<typeof benchApi>, dir: string): Promise<number> {
  const until = Date.now() + FAR_SETTLE_MS;
  let reads = 0;
  let current = 0;
  let last = '';
  while (Date.now() < until) {
    reads += 1;
    const r = await b.api(`voxels/${WORLD}/far`, {}, 'GET');
    const stale = benchWorldFarStale(dir, WORLD);
    current = r.status === 200 && stale === null ? current + 1 : 0;
    last = stale ?? `HTTP ${r.status}`;
    if (current === 2) return reads;
    await new Promise((ok) => setTimeout(ok, FAR_SETTLE_GAP_MS));
  }
  throw new Error(`the far cache did not catch up with the world in ${FAR_SETTLE_MS / 60_000} min (${last})`);
}

async function main(): Promise<number> {
  if (!isBenchWorld(NAME)) throw new Error(`usage: run.mjs bench-world ${Object.keys(BENCH_WORLDS).join('|')} [--rebuild]`);
  const project = BENCH_WORLDS[NAME].project;
  const dir = join(PROJECTS, project);
  const parts = benchWorldKeyParts(NAME, SOURCE);
  const key = benchWorldKey(parts);
  if (!REBUILD && benchWorldFresh(dir, key, WORLD)) {
    log(`${project} holds key ${key}: fresh, nothing to do`);
    return 0;
  }
  if (!REBUILD && readBenchWorld(dir)?.key === key) log(`${project} holds the key, but its far cache is not current (${benchWorldFarStale(dir, WORLD) ?? ''}): made again`);
  const free = freeBytes(ROOT);
  if (free < BENCH_WORLD_MIN_FREE_BYTES) {
    log(`refused: ${(free / GB).toFixed(1)} GB free on the disk, under the ${BENCH_WORLD_MIN_FREE_BYTES / GB} GB floor`);
    return 3;
  }
  const others = (Object.keys(BENCH_WORLDS) as BenchWorldName[]).filter((n) => n !== NAME).map((n) => join(PROJECTS, BENCH_WORLDS[n].project)).filter((d) => existsSync(d)).reduce((s, d) => s + ownBytes(d), 0);
  log(`${project}: ${existsSync(dir) ? `stale (it holds ${readBenchWorld(dir)?.key ?? 'no key'}${REBUILD ? ', --rebuild' : ''})` : 'missing'}, making it with key ${key}; ${(free / GB).toFixed(1)} GB free, the other worlds' own bytes ${(others / GB).toFixed(2)} GB`);
  const townBefore = voxelShas(SOURCE);
  let startedStaging = false;
  try {
    if (!stagingActive()) {
      log('starting staging (6G)');
      startedStaging = spawnSync('tools/staging.sh', ['start'], { env: { ...process.env, TL_STAGING_MEM: '6G' }, stdio: 'inherit' }).status === 0;
      if (!startedStaging) throw new Error('staging did not start');
    }
    const token = readFileSync(join(ROOT, 'owner-token'), 'utf8').trim();
    const b = benchApi({ origin: ORIGIN, token, project, clientId: 'voxel-bench-bench-world' });
    const replaced = existsSync(dir);
    if (replaced) {
      // A new key replaces the world: released in the backend first, so nothing it holds open is written again.
      await b.api(`admin/projects/${project}/release`, {}).catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    }
    let t = Date.now();
    const files = linkCopyProject(SOURCE, dir, project, `Bench town ${NAME}`);
    const copyS = secs(t);
    log(`copied ${BENCH_WORLD_SOURCE} as ${project}: ${files.linked} files linked, ${files.copied} written anew (${copyS} s)`);
    // The backend keeps the old world's release for this id (its next query is refused `workspace_closed`): the copy
    // is claimed again by a takeover, as an owner ends an outside edit.
    if (replaced) log(`taken over: ${(await b.api(`admin/projects/${project}/takeover`, {})).status}`);
    const opened = await b.api('commands', { op: 'queryProject', projectId: project, args: {} });
    if (opened.json['ok'] !== true) throw new Error(`${project} does not open: ${JSON.stringify(opened.json).slice(0, 400)}`);
    t = Date.now();
    const facts = await place(NAME, b, dir, project);
    const placeS = secs(t);
    log(`${NAME} placed (${placeS} s)`);
    t = Date.now();
    const reads = await farCurrent(b, dir);
    const settleS = secs(t);
    log(`far cache current with the world (${reads} reads, ${settleS} s)`);
    const rel = await b.api(`admin/projects/${project}/release`, {});
    log(`released: ${rel.status}`);
    const left = benchWorldFarStale(dir, WORLD);
    if (left !== null) {
      rmSync(dir, { recursive: true, force: true });
      log(`refused: after the release the far cache is not current (${left}): ${project} removed`);
      return 6;
    }
    rmSync(join(dir, 'cache', 'voxel-undo'), { recursive: true, force: true });
    const own = ownBytes(dir);
    log(`${project}: ${(own / GB).toFixed(2)} GB of its own (${(own / 1e6).toFixed(0)} MB), the three together ${((own + others) / GB).toFixed(2)} GB`);
    if (own + others > BENCH_WORLDS_MAX_BYTES) {
      rmSync(dir, { recursive: true, force: true });
      log(`refused: the three would hold ${((own + others) / GB).toFixed(2)} GB, past ${BENCH_WORLDS_MAX_BYTES / GB} GB: ${project} removed`);
      return 4;
    }
    writeBenchWorld(dir, { bench: NAME, key, parts, source: BENCH_WORLD_SOURCE, madeAt: new Date().toISOString(), facts, seconds: { copy: copyS, place: placeS, settle: settleS }, files: { ...files, ownBytes: own } });
    log(`${project} made with key ${key}`);
  } finally {
    if (startedStaging) spawnSync('tools/staging.sh', ['stop'], { stdio: 'inherit' });
    const same = voxelShas(SOURCE) === townBefore;
    log(`${BENCH_WORLD_SOURCE}'s voxel files ${same ? 'byte-identical before and after' : 'CHANGED'}`);
    if (!same) process.exitCode = 5;
  }
  return process.exitCode === 5 ? 5 : 0;
}

process.exit(await main().catch((e: unknown) => {
  console.error(`bench-world: ${String(e)}`);
  return 2;
}));
