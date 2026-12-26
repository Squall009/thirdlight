/**
 * The long play's game (long-play-game.ts) for the benches that play it: built through a private backend and exported,
 * opened in the browser until it has drawn, asked for its laps one by one, and waited for until its streaming rests.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import type { Page } from '@playwright/test';
import type { ProfileReport } from '@thirdlight/game-host';

import { startPerfBackend } from './backend';
import { buildLongPlayGame, LAP_KEY, LAPS_COUNTER } from './long-play-game';
import { switchDraws } from './undrawn';

const PROJECT = 'long-play';
/** A lap (or the game's start) that takes longer than this has stopped; one drawn in software at High takes many minutes. */
const LAP_TIMEOUT_MS = 1_800_000;
/**
 * The ground is in once nothing of it has come or gone for this long; a game that never rests is let go after
 * `REST_AT_MOST_MS`. What comes last comes over some two thousand frames, seven minutes at High on a slow machine.
 */
export const REST_MS = 10_000;
const REST_AT_MOST_MS = 900_000;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Builds the game in `runDir` and exports it: the export's folder. `speed`: how fast the character is carried (m/s). */
export async function exportLongPlayGame(runDir: string, speed: number): Promise<string> {
  mkdirSync(runDir, { recursive: true });
  const be = await startPerfBackend(join(runDir, 'data'), join(runDir, 'exports'));
  try {
    await buildLongPlayGame(be, PROJECT, speed);
    const res = await be.post(`/api/v1/admin/projects/${PROJECT}/export`, {});
    if (res.status !== 200) throw new Error(`export failed: ${JSON.stringify(res.json).slice(0, 400)}`);
    return join(be.exportRoot, String(res.json['outputDir']));
  } finally {
    await be.stop();
  }
}

/** The laps the game has done (null: the page shows no game yet). */
export const lapsDone = (page: Page): Promise<number | null> =>
  page.evaluate((counter) => {
    const o = (window as unknown as { __thirdlightObserve?: () => { stepIndex?: number; counters?: Record<string, number> } | null }).__thirdlightObserve?.();
    return o == null || (o.stepIndex ?? 0) === 0 ? null : (o.counters?.[counter] ?? 0);
  }, LAPS_COUNTER);

export async function until(page: Page, what: string, done: () => Promise<boolean>): Promise<void> {
  const t0 = Date.now();
  while (!(await done())) {
    if (Date.now() - t0 > LAP_TIMEOUT_MS) throw new Error(`${what} did not come within ${LAP_TIMEOUT_MS / 1000} s: ${JSON.stringify(await page.evaluate(() => (window as unknown as { __thirdlightObserve?: () => unknown }).__thirdlightObserve?.() ?? null)).slice(0, 600)}`);
    await sleep(250);
  }
}

/** Opens the game and waits until it runs and has the keys. */
export async function openLongPlay(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await until(page, 'the game', async () => (await lapsDone(page)) !== null);
  // The keys go to the page with the focus; the browser plays sound only after a press.
  await page.locator('canvas').first().click();
}

/** The errors of the page from now on, told as they come; its warnings are only told, and not those that `expected` knows. */
export function faultsOf(page: Page, log: (s: string) => void, expected: (warning: string) => boolean = () => false): string[] {
  const errors: string[] = [];
  const fault = (s: string): void => {
    errors.push(s.slice(0, 600));
    log(`error in the page: ${s.slice(0, 300)}`);
  };
  page.on('console', (m) => {
    if (m.type() === 'error') fault(m.text());
    else if (m.type() === 'warning' && !expected(m.text())) log(`the page warns: ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', (e) => fault(e.message));
  page.on('crash', () => fault('the page crashed'));
  return errors;
}

/** One lap from its key to its end; `meanwhile` runs beside its start. */
export async function playLap(page: Page, what: string, meanwhile?: () => Promise<void>): Promise<void> {
  const done = (await lapsDone(page)) ?? 0;
  await page.keyboard.press(LAP_KEY, { delay: 120 });
  await meanwhile?.();
  await until(page, `the end of ${what}`, async () => ((await lapsDone(page)) ?? 0) > done);
}

/**
 * What the page has of the ground now, as text to compare (null: its workers still make some, or some of what they
 * made waits to be drawn): what it draws, how many batches it has taken, and how far the sun's shadows over it are
 * worked out. Most of what comes after a walk draws nothing (chunks of rock or air, the heights of ground far off),
 * and has those shadows worked out again.
 */
export function groundIn(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    type Play = { stats(): { applied: number }; sun?(): { stats: { rows?: number } } | null };
    const w = window as unknown as { __tlProfiler?: { read(): { counters: Pick<ProfileReport['counters'], 'queues' | 'voxels'> } }; __tlVoxelPlay?: Play };
    const { queues, voxels } = w.__tlProfiler?.read().counters ?? {};
    const busy = queues != null && queues.queued + queues.backgroundQueued + queues.inFlight > 0;
    return busy || (voxels?.batchesWaiting ?? 0) > 0 ? null : JSON.stringify([voxels ?? {}, w.__tlVoxelPlay?.stats().applied, w.__tlVoxelPlay?.sun?.()?.stats.rows]);
  });
}

/** Until the ground is in and stays as it is for a while. Nothing is drawn meanwhile, on a page that has the switch for it (undrawn.ts). */
export async function atRest(page: Page): Promise<void> {
  await page.evaluate(switchDraws, false);
  const t0 = Date.now();
  let last: string | null = null;
  let since = t0;
  while (Date.now() - since < REST_MS && Date.now() - t0 < REST_AT_MOST_MS) {
    const now = await groundIn(page);
    if (now === null || now !== last) since = Date.now();
    last = now;
    await sleep(500);
  }
  await page.evaluate(switchDraws, true);
}
