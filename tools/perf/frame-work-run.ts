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
 *   --query Q         more page parameters (shadowView=off: the sun's whole shadow map every frame, which --check must find)
 *   --check DIR       compare with the levels stored there (tests/perf/frame-work): exit 1 where a count is over its own
 *   --write-level DIR store this run's counts there as the levels, a file for each quality level
 *   --gpu             draw on the host's GPU instead of SwiftShader
 *   --keep            keep the project and the export under ~/.cache/thirdlight-perf/runs/
 *
 * The report goes to ~/.cache/thirdlight-perf/reports/frame-work-<time>.json (latest-frame-work.json too).
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { Page } from '@playwright/test';

import { PERF_ROOT } from './backend';
import { launch } from './browser';
import { parseViewport, serveStatic } from './frame-run';
import { compareWork, installFrameWork, levelOf, takeFrameWork, tellWork, WORK, type PlayedFrames, type WorkLevel, type WorkRow } from './frame-work';
import { exportLongPlayGame, faultsOf, openLongPlay, playLap, sleep } from './long-play-page';
import { installSteadyClock } from './steady-clock';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Metres a second the character is carried. */
const SPEED = 40;
/** Frames a second of the page's clock, and the share of its own work's time that counts there. */
const HZ = 30;
const WORK_SHARE = 0.25;
/** Nothing streams in or is built any more once so many frames in a row made no texture and no program; one that never rests is let go. */
const REST_FRAMES = 30;
const REST_AT_MOST_MS = 600_000;
/** Frames counted while the camera stands. */
const STANDING_FRAMES = 40;

/** A level as it is stored. */
interface StoredLevel {
  readonly note: string;
  readonly recordedAt: string;
  readonly commit: string;
  readonly browser: string;
  readonly work: WorkLevel;
}

async function frames(page: Page, atLeast: number): Promise<WorkRow[]> {
  for (;;) {
    const rows = await page.evaluate(takeFrameWork, atLeast);
    if (rows !== null) return rows;
    await sleep(500);
  }
}

/** The frames until the streaming rests and every program is built. */
async function untilRest(page: Page): Promise<WorkRow[]> {
  const made = [WORK.indexOf('textures made'), WORK.indexOf('programs built')];
  const rows: WorkRow[] = [];
  const t0 = Date.now();
  for (let quiet = 0; quiet < REST_FRAMES && Date.now() - t0 < REST_AT_MOST_MS; ) {
    for (const row of await frames(page, 1)) {
      rows.push(row);
      quiet = made.some((i) => row[i]! > 0) ? 0 : quiet + 1;
    }
  }
  return rows;
}

async function play(url: string, o: { readonly viewport: { width: number; height: number }; readonly gpu: boolean }, log: (s: string) => void): Promise<PlayedFrames & { readonly browser: string; readonly errors: string[] }> {
  const browser = await launch('webgpu', o.gpu);
  try {
    const context = await browser.newContext({ viewport: o.viewport });
    await context.addInitScript(installSteadyClock, { hz: HZ, workShare: WORK_SHARE });
    await context.addInitScript(installFrameWork, WORK);
    const page = await context.newPage();
    const errors = faultsOf(page, log);
    const t0 = Date.now();
    const told = (what: string, rows: readonly WorkRow[]): readonly WorkRow[] => {
      log(`${what}: ${rows.length} frames, ${((Date.now() - t0) / 1000).toFixed(0)} s since the start`);
      return rows;
    };
    await openLongPlay(page, url);
    const start = told('the start', await untilRest(page));
    await playLap(page, 'the first lap');
    const firstLap = told('the first lap', await untilRest(page));
    await playLap(page, 'the second lap');
    const lap = told('the second lap', await frames(page, 0));
    await untilRest(page);
    const standing = told('standing', await frames(page, STANDING_FRAMES));
    return { start, firstLap, lap, standing, browser: browser.version(), errors };
  } finally {
    await browser.close();
  }
}

export async function runFrameWorkCli(argv: readonly string[]): Promise<void> {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const log = (s: string): void => console.log(`frame-work: ${s}`);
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
      // At the size it has: a resolution that follows the frames' times would follow the machine's.
      const { browser, errors, ...parts } = await play(`${site.url}?renderer=webgpu&quality=${level}&dynamicResolution=off${query}`, { viewport, gpu: argv.includes('--gpu') }, said);
      const work = levelOf(parts);
      for (const line of tellWork(work)) said(line);
      const check = get('check');
      const file = check === undefined ? undefined : join(check, `${level}.json`);
      const stored = file !== undefined && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as StoredLevel) : null;
      if (file !== undefined && stored === null) said(`no level is stored for it (${file})`);
      const found = stored === null ? null : compareWork(stored.work, work);
      if (stored !== null && stored.browser !== browser) said(`the stored level is of Chromium ${stored.browser}, this is ${browser}`);
      for (const line of found?.lines ?? []) said(line);
      if (errors.length > 0 || (file !== undefined && (found === null || found.dearer.length > 0))) process.exitCode = 1;
      const write = get('write-level');
      if (write !== undefined) {
        mkdirSync(write, { recursive: true });
        const note = `what a frame of the long play's game asks the graphics API for at ${level} (tools/perf/frame-work-run.ts); record it again with tools/perf/run.mjs frame-work --levels ${level} --write-level tests/perf/frame-work, or take it from a night's report on GitHub`;
        writeFileSync(join(write, `${level}.json`), `${JSON.stringify({ note, recordedAt: startedAt, commit, browser, work } satisfies StoredLevel, null, 1)}\n`);
      }
      played[level] = { browser, work, found, errors, frames: parts };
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
