/**
 * The batch bench command line (`node tools/perf/run.mjs batch …`): what a
 * clean-up, a large import and a large update cost in a project of about
 * 10,000 files, over the real backend and its HTTP routes (no browser).
 *
 *   --files N                    files in the project's game folder, sidecars not counted (10000)
 *   --texture-size N             edge of the project's textures, px (256: about 140 KB a file)
 *   --batch N                    files each batch step touches (5000)
 *   --sample N                   files the one-at-a-time steps touch; their whole-batch time is worked out from these (30)
 *   --steps open,delete-one,delete,undo,redo,import,update,move,encode   (default: all)
 *   --changed N --moved N        files the update and move steps touch when other than --batch
 *   --encode N --encode-size PX  pictures the encode step imports as KTX2, and their edge (60 of 512)
 *   --profile DIR                write the backend's CPU profile there
 *   --seed N --keep --out FILE
 *
 * The project is written once per size and seed under
 * ~/.cache/thirdlight-perf/batch/<name>/pristine and copied for each run.
 * While a step runs, another client asks the backend for the project's
 * revision ten times a second: `longestWaitMs` is the longest it waited, what
 * an open editor feels as a freeze. After a step the backend may go on with
 * work of its own (`busyAfterMs`: until it is quiet); then one object is moved
 * and one asset labelled twenty times (`nextEditMs`, `nextAssetEditMs`: one of
 * them), what every small edit costs from then on.
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';

import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';

import { PERF_ROOT, REPO, startPerfBackend, type PerfBackend, type ProjectClient } from './backend';
import { sphereGlb } from './assets';
import { generateScaleProject, SCALE_DEFAULT_SEED, SCALE_FULL, SCALE_GENERATOR_VERSION, type ScaleResult, type ScaleSpec } from './scale-generate';
import { opusVoice, pcmWav, scalePng } from './scale-media';

export type BatchStep = 'open' | 'delete-one' | 'delete' | 'undo' | 'redo' | 'import' | 'update' | 'move' | 'encode';
export const BATCH_STEPS: readonly BatchStep[] = ['open', 'delete-one', 'delete', 'undo', 'redo', 'import', 'update', 'move', 'encode'];

/** What one step cost. */
export interface BatchStepReport {
  /** Files the step touched. */
  files: number;
  ms: number;
  msPerFile: number;
  /** The whole batch's time at this rate, for a step that ran on a sample. */
  batchMs?: number;
  /** The longest another client's small query waited while the step ran. */
  longestWaitMs: number;
  /** The backend's resident set after the step (MiB). */
  rssMiB: number | null;
  /** How long the backend went on working after the step (null where /proc has no CPU times). */
  busyAfterMs?: number | null;
  /** One small scene edit, and one small edit of an asset, once it was quiet. */
  nextEditMs?: number;
  nextAssetEditMs?: number;
  note?: string;
}

const PROJECT = 'batch';
const pad = (i: number): string => String(i).padStart(5, '0');

/** A project of about `files` files: art, sounds and voices, with the prefabs, materials and scenes that use part of them. */
export function batchSpec(files: number, textureSize: number): ScaleSpec {
  const n = (share: number): number => Math.max(1, Math.round(files * share));
  return {
    ...SCALE_FULL,
    voices: n(0.2),
    voiceMinMs: 1_000,
    voiceMaxMs: 6_000,
    sounds: n(0.1),
    textures: n(0.4),
    textureSize,
    models: n(0.14),
    prefabs: n(0.1),
    materials: n(0.05),
    scenes: Math.max(2, n(0.006)),
    dialogueNodes: n(0.02),
    walkthroughLines: Math.min(20, n(0.02)),
    labelled: n(0.02),
    embedSize: 256,
  };
}

/** The project's assets nothing uses, the kinds mixed as a clean-up meets them. */
export function unusedAssets(spec: ScaleSpec): string[] {
  const lists = [
    Array.from({ length: Math.max(0, spec.textures - 3 * spec.materials) }, (_, i) => `texture-${pad(3 * spec.materials + i)}`),
    Array.from({ length: Math.max(0, spec.voices - spec.dialogueNodes) }, (_, i) => `voice-${pad(spec.dialogueNodes + i)}`),
    Array.from({ length: spec.sounds }, (_, i) => `sound-${pad(i)}`),
    Array.from({ length: Math.max(0, spec.models - spec.prefabs) }, (_, i) => `model-${pad(spec.prefabs + i)}`),
  ];
  const out: string[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) out.push(l[i]!);
  return out;
}

/** The same picture in other bytes: a text chunk before the end of the file. */
function touchedPng(png: Buffer, tag: string): Buffer {
  const end = png.length - 12;
  if (!png.subarray(0, 8).equals(PNG_SIGNATURE) || png.toString('latin1', end + 4, end + 8) !== 'IEND') throw new Error('touchedPng: not a PNG file ending in IEND');
  return Buffer.concat([png.subarray(0, end), pngChunk('tEXt', Buffer.from(`Comment\0${tag}`, 'latin1')), png.subarray(end)]);
}

/** `count` new files under `dir`, the project's own mix, written once. */
function writeIncoming(dir: string, count: number, textureSize: number, seed: number, log: (s: string) => void): void {
  if (existsSync(join(dir, 'done'))) return;
  rmSync(dir, { recursive: true, force: true });
  const files = join(dir, 'files');
  for (const d of ['textures', 'sounds', 'voices', 'models']) mkdirSync(join(files, d), { recursive: true });
  const t0 = performance.now();
  for (let i = 0; i < count; i++) {
    const s = seed * 100_003 + i;
    const slot = i % 10;
    if (slot < 5) writeFileSync(join(files, 'textures', `new-texture-${pad(i)}.png`), scalePng(s, textureSize));
    else if (slot < 6) writeFileSync(join(files, 'sounds', `new-sound-${pad(i)}.wav`), pcmWav(s, 200 + (i % 8) * 100));
    else if (slot < 8) writeFileSync(join(files, 'voices', `new-voice-${pad(i)}.opus`), opusVoice(s, 1000 + (i % 5) * 1000, `incoming ${i}`));
    else writeFileSync(join(files, 'models', `new-model-${pad(i)}.glb`), sphereGlb(s, 6 + (i % 6), 8));
  }
  writeFileSync(join(dir, 'done'), `${count}\n`);
  log(`batch: wrote ${count} files to import in ${Math.round(performance.now() - t0)} ms`);
}

/** A process's resident set (MiB), null where /proc has none. */
function rssMiB(pid: number): number | null {
  try {
    const m = /^VmRSS:\s+(\d+) kB/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m === null ? null : Math.round(Number(m[1]) / 1024);
  } catch {
    return null;
  }
}

/** The CPU time a process has used (ms), null where /proc has none. */
function cpuMs(pid: number): number | null {
  try {
    // After the name in brackets: state is field 3, utime and stime fields 14 and 15, in ticks of 10 ms.
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1]!.split(' ');
    return (Number(fields[11]) + Number(fields[12])) * 10;
  } catch {
    return null;
  }
}

/** Wait until a process has been quiet for half a second (at most `maxMs`); how long it went on working. */
async function quiet(pid: number, maxMs = 300_000): Promise<number | null> {
  const t0 = performance.now();
  let busyUntil = t0;
  for (let before = cpuMs(pid); performance.now() - t0 < maxMs; ) {
    await new Promise((ok) => setTimeout(ok, 100));
    const now = cpuMs(pid);
    if (before === null || now === null) return null;
    if (now - before >= 30) busyUntil = performance.now();
    else if (performance.now() - busyUntil >= 500) break;
    before = now;
  }
  return Math.round(busyUntil - t0);
}

/** Run `work` while another client asks for the project's revision ten times a second; the longest it waited. */
async function watched<T>(p: ProjectClient, work: () => Promise<T>): Promise<{ value: T; ms: number; longestWaitMs: number }> {
  let stop = false;
  let longest = 0;
  const probe = (async (): Promise<void> => {
    while (!stop) {
      const t = performance.now();
      await p.query('queryProject');
      longest = Math.max(longest, performance.now() - t);
      await new Promise((ok) => setTimeout(ok, 100));
    }
  })();
  const t0 = performance.now();
  try {
    const value = await work();
    const ms = performance.now() - t0;
    // The query still under way counts: it waited for the end of the work.
    stop = true;
    await probe;
    return { value, ms, longestWaitMs: longest };
  } finally {
    stop = true;
  }
}

/** How many files a folder holds, its subfolders' too (sidecars count). */
function filesUnder(dir: string): number {
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;
}

export async function runBatchCli(argv: readonly string[]): Promise<void> {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const log = (s: string): void => console.log(s);
  const files = Number(get('files') ?? 10_000);
  const textureSize = Number(get('texture-size') ?? 256);
  const batch = Number(get('batch') ?? 5000);
  const sample = Number(get('sample') ?? 30);
  const changed = Number(get('changed') ?? batch);
  const moved = Number(get('moved') ?? batch);
  const encode = Number(get('encode') ?? 60);
  const encodeSize = Number(get('encode-size') ?? 512);
  const seed = Number(get('seed') ?? SCALE_DEFAULT_SEED);
  const steps = (get('steps')?.split(',') ?? [...BATCH_STEPS]) as BatchStep[];
  for (const s of steps) if (!BATCH_STEPS.includes(s)) throw new Error(`--steps: unknown ${s}`);
  const want = (s: BatchStep): boolean => steps.includes(s);
  const spec = batchSpec(files, textureSize);

  const name = `${files}-${textureSize}`;
  const base = join(PERF_ROOT, 'batch', name);
  const dataRoot = join(base, 'data');
  const stamp = join(base, 'generated.json');
  const key = JSON.stringify({ v: SCALE_GENERATOR_VERSION, seed, spec });
  const cached = existsSync(stamp) ? (JSON.parse(readFileSync(stamp, 'utf8')) as { key: string; result: ScaleResult }) : null;
  let made: ScaleResult;
  if (cached !== null && cached.key === key) made = cached.result;
  else {
    made = await generateScaleProject(join(base, 'pristine'), PROJECT, spec, seed, log);
    writeFileSync(stamp, JSON.stringify({ key, result: made }));
  }
  if (want('import')) writeIncoming(join(base, `incoming-${batch}`), batch, textureSize, seed + 1, log);
  rmSync(dataRoot, { recursive: true, force: true });
  cpSync(join(base, 'pristine', 'projects', PROJECT), join(dataRoot, 'projects', PROJECT), { recursive: true });
  const dir = join(dataRoot, 'projects', PROJECT);
  const gameFiles = (readdirSync(dir, { recursive: true, withFileTypes: true }) as { name: string; isFile(): boolean }[]).filter((e) => e.isFile() && !e.name.endsWith('.tlasset')).length;
  log(`batch: ${gameFiles} files (${Object.entries(made.counts).map(([k, v]) => `${v} ${k}`).join(', ')}), ${Math.round(Object.values(made.sourceBytes).reduce((a, b) => a + b, 0) / 2 ** 20)} MiB of sources`);

  const report: Partial<Record<BatchStep, BatchStepReport>> = {};
  const refused: Partial<Record<BatchStep, string>> = {};
  const profile = get('profile');
  if (profile !== undefined) {
    mkdirSync(profile, { recursive: true });
    process.env['NODE_OPTIONS'] = `${process.env['NODE_OPTIONS'] ?? ''} --cpu-prof --cpu-prof-dir=${profile} --cpu-prof-interval=1000`.trim();
  }
  const startedAt = new Date().toISOString();
  const tStart = performance.now();
  const backend: PerfBackend = await startPerfBackend(dataRoot);
  if (profile !== undefined) delete process.env['NODE_OPTIONS'];
  const p = backend.project(PROJECT);
  // The probe has its own client: its reads must not move the commands' revision.
  const other = backend.project(PROJECT);
  const record = (step: BatchStep, r: { ms: number; longestWaitMs: number }, count: number, extra: Partial<BatchStepReport> = {}): void => {
    report[step] = { files: count, ms: Math.round(r.ms), msPerFile: Math.round((r.ms / Math.max(1, count)) * 100) / 100, longestWaitMs: Math.round(r.longestWaitMs), rssMiB: rssMiB(backend.pid), ...extra };
  };
  const EDITS = 20;
  let edits = 0;
  /** The mean time of one of twenty small edits, one after another. */
  const smallEdits = async (edit: (n: number) => Promise<unknown>): Promise<number> => {
    await p.revision();
    const t0 = performance.now();
    for (let i = 0; i < EDITS; i++) await edit(edits++);
    return Math.round(((performance.now() - t0) / EDITS) * 10) / 10;
  };
  const attempt = async (step: BatchStep, run: () => Promise<void>): Promise<void> => {
    if (!want(step)) return;
    try {
      await run();
      const row = report[step];
      if (row === undefined) return;
      row.busyAfterMs = await quiet(backend.pid);
      // An edit in between would be what the undo step takes back.
      if ((step === 'delete' && want('undo')) || (step === 'undo' && want('redo'))) return log(`batch: ${step}: ${JSON.stringify(row)}`);
      row.nextEditMs = await smallEdits((n) => p.command('setTransform', { entityId: 'floor', transform: { position: [0, -0.25 - 0.001 * (1 + (n % 50)), 0] } }));
      row.nextAssetEditMs = await smallEdits((n) => p.command('setLabels', { items: [{ kind: 'asset', id: 'texture-00000' }], add: [`bench-${n}`] }));
      log(`batch: ${step}: ${JSON.stringify(row)}`);
    } catch (e) {
      refused[step] = e instanceof Error ? e.message.slice(0, 600) : String(e);
      log(`batch: ${step} did not finish: ${refused[step]}`);
    }
  };
  /** The file check the editor asks for; its report. */
  const check = async (): Promise<{ relocated: unknown[]; reimported: unknown[]; failed: { code: string; message: string }[] }> => {
    const r = await backend.post(`/api/v1/projects/${PROJECT}/content/files/check`, {});
    if (r.status !== 200) throw new Error(`the file check answered ${r.status}: ${JSON.stringify(r.json).slice(0, 300)}`);
    return r.json['check'] as never;
  };
  try {
    await p.revision();
    const openMs = performance.now() - tStart;
    const checked = await watched(other, check);
    await attempt('open', async () => record('open', { ms: openMs, longestWaitMs: checked.longestWaitMs }, gameFiles, { note: `the first file check then took ${Math.round(checked.ms)} ms` }));
    const unused = unusedAssets(spec);

    await attempt('delete-one', async () => {
      const ids = unused.splice(0, sample);
      const r = await watched(other, async () => {
        for (const assetId of ids) await p.command('deleteAsset', { assetId });
      });
      record('delete-one', r, ids.length, { batchMs: Math.round((r.ms / ids.length) * batch) });
    });
    await attempt('delete', async () => {
      const items = unused.splice(0, batch).map((id) => ({ kind: 'asset', id }));
      const before = filesUnder(join(dir, 'assets'));
      const r = await watched(other, () => p.command('deleteResources', { items }));
      const gone = before - filesUnder(join(dir, 'assets'));
      if (gone !== items.length * 2) throw new Error(`${gone} files went, not ${items.length * 2} (each with its sidecar)`);
      record('delete', r, items.length);
    });
    await attempt('undo', async () => {
      if (report.delete === undefined) throw new Error('needs the delete step');
      const before = filesUnder(join(dir, 'assets'));
      const r = await watched(other, () => p.command('undo', {}));
      const back = filesUnder(join(dir, 'assets')) - before;
      if (back !== report.delete.files * 2) throw new Error(`${back} files came back, not ${report.delete.files * 2}`);
      record('undo', r, report.delete.files);
    });
    await attempt('redo', async () => {
      if (report.undo === undefined) throw new Error('needs the undo step');
      record('redo', await watched(other, () => p.command('redo', {})), report.undo.files);
    });
    await attempt('import', async () => {
      cpSync(join(base, `incoming-${batch}`, 'files'), join(dir, 'assets', 'incoming'), { recursive: true });
      const r = await watched(other, () => p.command('importAssets', { folder: 'assets/incoming', labels: ['incoming'] }));
      const added = ((r.value['change'] as { added?: unknown[] } | undefined)?.added ?? []).length;
      record('import', r, batch, { ...(added !== batch ? { note: `${added} assets added` } : {}) });
    });
    await attempt('update', async () => {
      // Textures and models the project uses, changed in place as an art tool saves them.
      const used = [
        ...Array.from({ length: 3 * spec.materials }, (_, i) => join(dir, 'assets', 'texture', `texture-${pad(i)}.png`)),
        ...Array.from({ length: spec.prefabs }, (_, i) => join(dir, 'assets', 'model', `model-${pad(i)}.glb`)),
        ...readdirSync(join(dir, 'assets', 'texture')).filter((n) => n.endsWith('.png') && Number(n.slice(8, 13)) >= 3 * spec.materials).map((n) => join(dir, 'assets', 'texture', n)),
        ...(existsSync(join(dir, 'assets', 'incoming')) ? readdirSync(join(dir, 'assets', 'incoming', 'textures')).filter((n) => n.endsWith('.png')).map((n) => join(dir, 'assets', 'incoming', 'textures', n)) : []),
      ].slice(0, changed);
      used.forEach((file, i) => writeFileSync(file, file.endsWith('.png') ? touchedPng(readFileSync(file), `edit ${i}`) : sphereGlb(7_000_000 + i, 6 + (i % 6), 8)));
      await new Promise((ok) => setTimeout(ok, 1500));
      const r = await watched(other, check);
      record('update', r, used.length, { ...(used.length < batch ? { batchMs: Math.round((r.ms / used.length) * batch) } : {}), note: `${r.value.reimported.length} imported again, ${r.value.failed.length} failed${r.value.failed.length > 0 ? ` (${r.value.failed[0]!.code}: ${r.value.failed[0]!.message.slice(0, 160)})` : ''}` });
    });
    await attempt('move', async () => {
      const from = join(dir, 'assets', 'voice');
      const to = join(dir, 'assets', 'moved');
      mkdirSync(to, { recursive: true });
      const names: [string, string][] = [];
      for (const folder of ['voice', 'texture', 'sound', 'model']) for (const n of readdirSync(join(dir, 'assets', folder))) if (!n.endsWith('.tlasset') && existsSync(join(dir, 'assets', folder, `${n}.tlasset`))) names.push([folder, n]);
      const picked = names.slice(0, moved);
      for (const [folder, n] of picked) for (const f of [n, `${n}.tlasset`]) renameSync(join(from, '..', folder, f), join(to, f));
      await new Promise((ok) => setTimeout(ok, 1500));
      const r = await watched(other, check);
      record('move', r, picked.length, { ...(picked.length < batch ? { batchMs: Math.round((r.ms / picked.length) * batch) } : {}), note: `${r.value.relocated.length} followed, ${r.value.failed.length} failed` });
    });
    await attempt('encode', async () => {
      const to = join(dir, 'assets', 'encode');
      mkdirSync(to, { recursive: true });
      for (let i = 0; i < encode; i++) writeFileSync(join(to, `encode-${pad(i)}.png`), scalePng(seed * 7 + i, encodeSize));
      record('encode', await watched(other, () => p.command('importAssets', { folder: 'assets/encode', ktx2: 'color' })), encode, { note: `${encodeSize} px each, colour` });
    });
  } finally {
    await backend.stop();
  }
  let commit = 'unknown';
  try {
    commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  } catch {
    /* not a git checkout */
  }
  const reports = join(PERF_ROOT, 'reports');
  mkdirSync(reports, { recursive: true });
  const path = get('out') ?? join(reports, `batch-${name}-${startedAt.replace(/[:.]/g, '-')}.json`);
  writeFileSync(path, `${JSON.stringify({ reportVersion: 1, kind: 'batch', name, startedAt, finishedAt: new Date().toISOString(), commit, machine: { cpu: cpus()[0]?.model ?? 'unknown', cores: cpus().length, memGiB: Math.round(totalmem() / 2 ** 30), node: process.version }, files: gameFiles, counts: made.counts, sourceBytes: made.sourceBytes, batch, steps: report, refused }, null, 1)}\n`);
  log(`batch: report ${path}`);
  if (!argv.includes('--keep')) rmSync(dataRoot, { recursive: true, force: true });
}
