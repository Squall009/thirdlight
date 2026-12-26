/**
 * The work of a frame (`node tools/perf/run.mjs frame-work …`): whether a change made a game's frames dearer. The long
 * play's game (long-play-game.ts) is exported and opened at each quality level in the pinned Chromium, and what its
 * frames ask the graphics API for is counted (frame-work.ts): over a lap after a first one, and over frames that stand
 * still once the streaming rests. The frames come at a steady rate of the page's own clock (steady-clock.ts), so on a
 * machine without a graphics card too the game spreads over them what it spreads over a player's.
 *
 *   --levels A,B      the quality levels (default low,medium,high)
 *   --dir EXPORT      play this export of the game instead of building one
 *   --viewport WxH    default 320x180: most counts do not depend on it, the pixels do
 *   --query Q         more page parameters (shadowcache=off: the sun's whole shadow map every frame, which --check must find)
 *   --check           compare with the levels in tests/perf/frame-work: exit 1 where a frame costs more in two plays
 *   --store A,B,…     play nothing: these runs' reports become the levels there (six runs or more, of the machines
 *                     that are to be compared with them: the artifacts of the night's workflow on GitHub)
 *   --gpu             draw on the host's GPU instead of SwiftShader
 *   --keep            keep the project and the export under ~/.cache/thirdlight-perf/runs/
 *
 * The report goes to ~/.cache/thirdlight-perf/reports/frame-work-<time>.json (latest-frame-work.json too).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { PERF_ROOT } from './backend';
import { launch } from './browser';
import { parseViewport, serveStatic } from './frame-run';
import { compareWork, installFrameWork, leastWork, levelOf, recordWork, RUNS_A_LEVEL, takeFrameWork, tellWork, WORK, type PlayedFrames, type RecordedWork, type Work, type WorkLevel, type WorkRow } from './frame-work';
import { atRest, exportLongPlayGame, faultsOf, groundIn, openLongPlay, playLap, REST_MS, sleep } from './long-play-page';
import { installSteadyClock } from './steady-clock';
import { installDrawSwitch } from './undrawn';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Metres a second the character is carried. */
const SPEED = 40;
/** Frames a second of the page's clock, and the share of its own work's time that counts there. */
const HZ = 30;
const WORK_SHARE = 0.25;
/** What a frame does for ground that comes in, for what is new in view and for what is built beside it: a second of frames without any of it is a rest. */
const STREAMS: readonly Work[] = ['bind groups made', 'textures made', 'programs built'];
const REST_FRAMES = HZ;
/** A game that never rests is let go. */
const REST_AT_MOST_MS = 600_000;
/** A page that has drawn nothing for this long has stopped: the slowest frame in software takes some seconds. */
const FRAME_AT_MOST_MS = 300_000;
/** Frames counted while the camera stands. */
const STANDING_FRAMES = 40;

/** Where the levels are stored, a file for each quality level. */
const LEVELS = join(REPO, 'tests', 'perf', 'frame-work');
const levelFile = (level: string): string => join(LEVELS, `${level}.json`);

/** The runs a level is recorded from. */
interface StoredLevel {
  readonly note: string;
  readonly runs: readonly { readonly startedAt: string; readonly commit: string; readonly browser: string }[];
  /** Each count of those runs, in their order. */
  readonly work: RecordedWork;
}

interface Report {
  readonly startedAt: string;
  readonly commit: string;
  readonly levels: Readonly<Record<string, { readonly browser: string; readonly work: WorkLevel }>>;
}

/** What the frames since the last look asked for, once there are `atLeast` of them. */
async function frames(page: Page, atLeast: number): Promise<WorkRow[]> {
  const t0 = Date.now();
  for (;;) {
    const rows = await page.evaluate(takeFrameWork, atLeast);
    if (rows !== null) return rows;
    if (Date.now() - t0 > FRAME_AT_MOST_MS) throw new Error(`the page has drawn nothing for ${FRAME_AT_MOST_MS / 1000} s`);
    await sleep(500);
  }
}

/**
 * The frames until the ground is in, the streaming rests and every program is built: the last `still` of them are at
 * rest. The ground is waited for with the drawing off; the rest is one that lasts with it on.
 */
async function untilRest(page: Page, log: (s: string) => void, still = REST_FRAMES): Promise<WorkRow[]> {
  const streams = STREAMS.map((w) => WORK.indexOf(w));
  await atRest(page);
  const rows = await frames(page, 0);
  let drawn: string | null = null;
  const t0 = Date.now();
  let since = t0;
  for (let quiet = 0; quiet < still || Date.now() - since < REST_MS; ) {
    if (Date.now() - t0 > REST_AT_MOST_MS) {
      log(`still not at rest after ${rows.length} frames`);
      break;
    }
    for (const row of await frames(page, 1)) {
      rows.push(row);
      quiet = streams.some((i) => row[i]! > 0) ? 0 : quiet + 1;
    }
    const now = await groundIn(page);
    if (now === null || now !== drawn) quiet = 0;
    drawn = now;
    if (quiet === 0) since = Date.now();
  }
  return rows;
}

async function play(url: string, o: { readonly viewport: { width: number; height: number }; readonly gpu: boolean }, log: (s: string) => void): Promise<PlayedFrames & { readonly browser: string; readonly errors: string[] }> {
  const browser = await launch('webgpu', o.gpu);
  try {
    const context = await browser.newContext({ viewport: o.viewport });
    await context.addInitScript(installSteadyClock, { hz: HZ, workShare: WORK_SHARE });
    await context.addInitScript(installDrawSwitch);
    await context.addInitScript(installFrameWork, WORK);
    const page = await context.newPage();
    const errors = faultsOf(page, log);
    const t0 = Date.now();
    const told = (what: string, rows: readonly WorkRow[]): readonly WorkRow[] => {
      log(`${what}: ${rows.length} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s since the start`);
      return rows;
    };
    await openLongPlay(page, url);
    const start = told('the start', await untilRest(page, log));
    await playLap(page, 'the first lap');
    const firstLap = told('the first lap', await untilRest(page, log));
    await playLap(page, 'the second lap');
    const lap = told('the second lap', await frames(page, 0));
    // The frames that count are of a rest that lasts.
    const standing = told('standing', (await untilRest(page, log, REST_FRAMES + STANDING_FRAMES)).slice(-STANDING_FRAMES));
    return { start, firstLap, lap, standing, browser: browser.version(), errors };
  } finally {
    await browser.close();
  }
}

/** Store what `files` counted as the levels; a level is written a count a line, its runs side by side. */
function storeLevels(files: readonly string[], log: (s: string) => void): void {
  const reports = files.map((f) => JSON.parse(readFileSync(f, 'utf8')) as Report);
  mkdirSync(LEVELS, { recursive: true });
  for (const level of new Set(reports.flatMap((r) => Object.keys(r.levels)))) {
    const of = reports.filter((r) => r.levels[level] !== undefined);
    if (of.length < RUNS_A_LEVEL) throw new Error(`${level}: a level is stored from ${RUNS_A_LEVEL} runs or more, these are ${of.length}`);
    const runs = of.map((r) => ({ startedAt: r.startedAt, commit: r.commit, browser: r.levels[level]!.browser }));
    const counts = Object.entries(recordWork(of.map((r) => r.levels[level]!.work)));
    const note = `What a frame of the long play's game asks the graphics API for at ${level}, in each of the runs (tools/perf/frame-work-run.ts; recorded with --store).`;
    const list = (lines: readonly string[]): string => lines.map((l) => `  ${l}`).join(',\n');
    writeFileSync(levelFile(level), `{\n "note": ${JSON.stringify(note)},\n "runs": [\n${list(runs.map((r) => JSON.stringify(r)))}\n ],\n "work": {\n${list(counts.map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`))}\n }\n}\n`);
    log(`${level}: stored from ${runs.length} run(s)`);
  }
}

export async function runFrameWorkCli(argv: readonly string[]): Promise<void> {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const log = (s: string): void => console.log(`frame-work: ${s}`);
  const store = get('store');
  if (store !== undefined) return storeLevels(store.split(','), log);
  const levels = (get('levels') ?? 'low,medium,high').split(',');
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const runDir = join(PERF_ROOT, 'runs', `frame-work-${stamp}`);
  const reports = join(PERF_ROOT, 'reports');
  mkdirSync(reports, { recursive: true });
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();

  const dir = get('dir') ?? (await exportLongPlayGame(runDir, SPEED));
  const viewport = parseViewport(get('viewport'), { width: 320, height: 180 });
  const query = get('query') === undefined ? '' : `&${get('query')}`;
  const site = await serveStatic(dir);
  const played: Record<string, unknown> = {};
  try {
    for (const level of levels) {
      const said = (s: string): void => log(`${level}: ${s}`);
      const stored = argv.includes('--check') ? (JSON.parse(readFileSync(levelFile(level), 'utf8')) as StoredLevel) : null;
      // At the size it has: a resolution that follows the frames' times would follow the machine's.
      const once = (): ReturnType<typeof play> => play(`${site.url}?renderer=webgpu&quality=${level}&dynamicResolution=off${query}`, { viewport, gpu: argv.includes('--gpu') }, said);
      const { browser, errors, ...parts } = await once();
      const work = levelOf(parts);
      for (const line of tellWork(work)) said(line);
      const found = stored === null ? null : compareWork(stored.work, work);
      for (const line of found?.cheaper ?? []) said(`cheaper ${line}`);
      let dearer = found?.dearer ?? [];
      let again: Awaited<ReturnType<typeof play>> | null = null;
      if (stored !== null && dearer.length > 0) {
        for (const line of dearer) said(`dearer in this play ${line}`);
        said('played once more: only what is dearer then too comes of the build');
        again = await once();
        dearer = compareWork(stored.work, leastWork([work, levelOf(again)])).dearer;
        for (const line of dearer) said(`DEARER ${line}`);
      }
      if (stored !== null && stored.runs.every((r) => r.browser !== browser)) said(`the level is recorded in Chromium ${stored.runs.at(-1)!.browser}, this is ${browser}`);
      if (errors.length > 0 || (again?.errors.length ?? 0) > 0 || dearer.length > 0) process.exitCode = 1;
      played[level] = { browser, work, found, dearer, errors, frames: parts, again };
    }
  } finally {
    await site.close();
  }
  const out = join(reports, `frame-work-${stamp}.json`);
  writeFileSync(out, JSON.stringify({ reportVersion: 1, startedAt, commit, viewport, hz: HZ, counted: WORK, levels: played }));
  copyFileSync(out, join(reports, 'latest-frame-work.json'));
  log(`report ${out}${argv.includes('--keep') ? `, run folder ${runDir}` : ''}`);
  if (!argv.includes('--keep')) rmSync(runDir, { recursive: true, force: true });
}
