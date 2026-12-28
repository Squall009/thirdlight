/**
 * Walls carved to their materials' heights, beside the same walls flat (`node tools/perf/run.mjs relief …`): pictures of
 * the square relief-game.ts builds, corner by corner, and with `--gpu` what the carving costs there.
 *
 *   --levels A,B      the quality levels (default medium,high)
 *   --views A,B       the views (default all of relief-game.ts's)
 *   --steps N         points along 16 pixels (default the level's: 2 at medium, 4 at high)
 *   --size N          the walls' textures, pixels a 4 m tile (default 2048)
 *   --viewport WxH    default 1920x1080
 *   --shots DIR       where the pictures go (default the run folder): <level>-<view>-on.png and -off.png
 *   --dir EXPORT      open this export instead of building one
 *   --gpu             the host's GPU instead of SwiftShader, and what the carving costs it in each view (the page's own
 *                     GPU measurement, `relief`: about a minute a view)
 *   --keep            keep the project and the export under ~/.cache/thirdlight-perf/runs/
 *
 * The report goes to ~/.cache/thirdlight-perf/reports/relief-<time>.json.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from '@playwright/test';
import { VOXEL_RELIEF_URL_PARAM } from '@thirdlight/voxel';

import { PERF_ROOT, REPO, startPerfBackend } from './backend';
import { launch } from './browser';
import { parseViewport, serveStatic, FRAME_VIEWPORT } from './frame-run';
import { gpuMeasureOnPage, measureGpuOnPage } from './gpu-measure-page';
import { faultsOf, groundIn, sleep } from './long-play-page';
import { buildReliefGame, RELIEF_VIEWS, VIEW_COUNTER, VIEW_KEY } from './relief-game';

const PROJECT = 'carved-walls';
/** Points along 16 pixels at a quality level that names none itself. */
const STEPS: Readonly<Record<string, number>> = { medium: 2, high: 4 };
/** The ground is in once nothing of it has come for this long and this many frames; frames a picture waits after a switch (the picture gathers over several). */
const QUIET_MS = 4000;
const QUIET_FRAMES = 12;
const SETTLE_FRAMES = 24;
const WAIT_AT_MOST_MS = 540_000;

/** The carving as the page's hook tells it. */
interface Carved {
  readonly n: number;
  readonly displace: boolean;
  readonly carved: { readonly ready: boolean; readonly surfaces: number; readonly inView: number; readonly patches: number } | null;
}

interface Hooked {
  __tlVoxelPlay?: { stats(): { worlds: Record<string, { relief?: Carved | null }> }; setRelief(o: { displace: boolean }): void; carvedTriangles(): Promise<number> };
  __thirdlightObserve?: () => { stepIndex?: number; counters?: Record<string, number> } | null;
  __tlFrames?: number;
}

const carvedNow = (page: Page): Promise<Carved | null> => page.evaluate(() => Object.values((window as unknown as Hooked).__tlVoxelPlay?.stats().worlds ?? {}).map((w) => w.relief ?? null)[0] ?? null);
const viewNow = (page: Page): Promise<number | null> =>
  page.evaluate((counter) => {
    const o = (window as unknown as Hooked).__thirdlightObserve?.();
    return o == null || (o.stepIndex ?? 0) === 0 ? null : (o.counters?.[counter] ?? 0);
  }, VIEW_COUNTER);

async function until(what: string, done: () => Promise<boolean>): Promise<void> {
  const t0 = Date.now();
  while (!(await done())) {
    if (Date.now() - t0 > WAIT_AT_MOST_MS) throw new Error(`${what} did not come within ${WAIT_AT_MOST_MS / 1000} s`);
    await sleep(200);
  }
}

/** Counts the page's frames (an animation frame each). */
function installFrameCount(): void {
  const w = window as unknown as Hooked;
  w.__tlFrames = 0;
  const tick = (): void => {
    w.__tlFrames! += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

const framesNow = (page: Page): Promise<number> => page.evaluate(() => (window as unknown as Hooked).__tlFrames ?? 0);

async function framesPass(page: Page, n: number): Promise<void> {
  const from = await framesNow(page);
  await until(`${n} frames`, async () => (await framesNow(page)) >= from + n);
}

/** Until the ground is in and nothing of it has changed for a while. */
async function groundRests(page: Page): Promise<void> {
  let last: string | null = null;
  let since = Date.now();
  let frame = 0;
  await until('the ground', async () => {
    const [now, frames] = [await groundIn(page), await framesNow(page)];
    if (now === null || now !== last) [since, frame] = [Date.now(), frames];
    last = now;
    return Date.now() - since > QUIET_MS && frames >= frame + QUIET_FRAMES;
  });
}

/** What a view was seen and measured as. */
interface ViewResult {
  readonly carved: Carved | null;
  /** Triangles the carved faces took. */
  readonly triangles: number;
  /** What the carving costs the GPU (ms a frame, with its spread; null: too little to tell), and the whole frame with it. */
  readonly gpu?: { readonly ms: number | null; readonly spreadMs: number; readonly resolutionMs: number; readonly frameMs: number | null };
}

export async function runReliefCli(argv: readonly string[]): Promise<void> {
  const get = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const log = (s: string): void => console.log(`relief: ${s}`);
  const levels = (get('levels') ?? 'medium,high').split(',');
  const views = (get('views') ?? RELIEF_VIEWS.map((v) => v.name).join(',')).split(',');
  for (const v of views) if (!RELIEF_VIEWS.some((r) => r.name === v)) throw new Error(`relief: no view ${v} (${RELIEF_VIEWS.map((r) => r.name).join(', ')})`);
  const viewport = parseViewport(get('viewport'), FRAME_VIEWPORT);
  const gpu = argv.includes('--gpu');
  const startedAt = new Date().toISOString();
  const stamp = startedAt.replace(/[:.]/g, '-');
  const runDir = join(PERF_ROOT, 'runs', `relief-${stamp}`);
  const shots = get('shots') ?? runDir;
  mkdirSync(runDir, { recursive: true });
  mkdirSync(shots, { recursive: true });

  let dir = get('dir');
  if (dir === undefined) {
    const be = await startPerfBackend(join(runDir, 'data'), join(runDir, 'exports'));
    try {
      await buildReliefGame(be, PROJECT, Number(get('size') ?? 2048), log);
      const res = await be.post(`/api/v1/admin/projects/${PROJECT}/export`, {});
      if (res.status !== 200) throw new Error(`export failed: ${JSON.stringify(res.json).slice(0, 400)}`);
      dir = join(be.exportRoot, String(res.json['outputDir']));
    } finally {
      await be.stop();
    }
    log(`the square is built: ${dir}`);
  }

  const results: Record<string, Record<string, ViewResult>> = {};
  const site = await serveStatic(dir);
  try {
    for (const level of levels) {
      const steps = Number(get('steps') ?? STEPS[level] ?? 2);
      const browser = await launch('webgpu', gpu);
      try {
        const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
        await context.addInitScript(installFrameCount);
        const page = await context.newPage();
        const errors = faultsOf(page, (s) => log(`${level}: ${s}`));
        const t0 = Date.now();
        await page.goto(`${site.url}?renderer=webgpu&quality=${level}&dynamicResolution=off&${VOXEL_RELIEF_URL_PARAM}=${steps}`);
        await until('the game', async () => (await viewNow(page)) !== null);
        await page.locator('canvas').first().click();
        for (const [k, view] of RELIEF_VIEWS.entries()) {
          if (k > 0) {
            // Two frames each way: the game reads its keys once a frame, and misses one let go and pressed again in between.
            await page.keyboard.down(VIEW_KEY);
            await framesPass(page, 2);
            await page.keyboard.up(VIEW_KEY);
            await framesPass(page, 2);
            await until(`the view ${view.name}`, async () => (await viewNow(page)) === k);
          }
          if (!views.includes(view.name)) continue;
          await groundRests(page);
          await until('the carving', async () => (await carvedNow(page))?.carved?.ready === true);
          const shown = async (on: boolean): Promise<void> => {
            await page.evaluate((displace) => (window as unknown as Hooked).__tlVoxelPlay!.setRelief({ displace }), on);
            await framesPass(page, SETTLE_FRAMES);
            await page.screenshot({ path: join(shots, `${level}-${view.name}-${on ? 'on' : 'off'}.png`), timeout: WAIT_AT_MOST_MS });
          };
          await shown(false);
          await shown(true);
          const carved = await carvedNow(page);
          const triangles = await page.evaluate(() => (window as unknown as Hooked).__tlVoxelPlay!.carvedTriangles());
          const measured = gpu ? await measureGpuOnPage((call, options) => page.evaluate(gpuMeasureOnPage, { call, ...(options !== undefined ? { options } : {}) }), sleep, { only: ['relief'] }) : null;
          const relief = measured?.categories.find((c) => c.category === 'relief');
          const cost = measured === null || relief === undefined ? null : { ms: relief.ms, spreadMs: relief.spreadMs, resolutionMs: measured.resolutionMs, frameMs: measured.frameMs };
          (results[level] ??= {})[view.name] = { carved, triangles, ...(cost !== null ? { gpu: cost } : {}) };
          log(`${level} ${view.name}: ${carved?.carved?.inView ?? 0} surfaces, ${carved?.carved?.patches ?? 0} faces, ${triangles} triangles${cost === null ? '' : `, ${cost.ms === null ? `under ${cost.resolutionMs}` : cost.ms} ms of the GPU's ${String(cost.frameMs)} ms a frame`} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
        }
        if (errors.length > 0) process.exitCode = 1;
      } finally {
        await browser.close();
      }
    }
  } finally {
    await site.close();
  }
  const reports = join(PERF_ROOT, 'reports');
  mkdirSync(reports, { recursive: true });
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO, encoding: 'utf8' }).trim();
  const out = join(reports, `relief-${stamp}.json`);
  writeFileSync(out, JSON.stringify({ reportVersion: 1, startedAt, commit, viewport, gpu, levels: results }, null, 1));
  log(`report ${out}, pictures in ${shots}`);
  if (!argv.includes('--keep') && shots !== runDir) rmSync(runDir, { recursive: true, force: true });
}
