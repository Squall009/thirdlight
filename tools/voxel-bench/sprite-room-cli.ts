/**
 * Pictures of flat pattern figures in a small lit room, frame by frame, drawn in software (`node
 * tools/voxel-bench/run.mjs sprite-room …`): how a sprite looks standing, walking and changing its frame, under a
 * moving camera, with the sun from the side, with a blurred background. It needs no graphics card and no running
 * backend: each shot starts its own backend with a throwaway project, builds the room by commands, exports it and opens
 * the export with the page's clock held (held-clock.ts), one drawn frame for each 1/60 s of game time.
 *
 * What it answers: whether texels are even, whether an old frame stays, whether an edge tears, where a shadow stands,
 * and the draws, programs and textures a scene takes. It answers **nothing about speed**: every picture is marked as
 * software rendering, and its colours stand for no product look.
 *
 *   --only LIST       shots by name (default: all; `--list` prints them)
 *   --variants LIST   how they are drawn, by name (default: every way a shot has)
 *   --out DIR         where the pictures and report.json go (default ~/.cache/thirdlight-voxel-bench/sprite-room/<time>)
 *   --keep            keeps every frame's picture beside the sheets
 *
 * Needs the built backend and export engine (`npm run build`). Not part of `npm test`.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { chromium, type Browser, type Page } from '@playwright/test';

import { publishBytes, serveDir, startBackend, type E2EBackend } from '../../tests/e2e/backend';
import { browserLaunchEnv, SOFTWARE_GL_ARGS, SOFTWARE_WEBGPU_ARGS } from '../../tests/e2e/browser-env.mjs';
import { decodePng } from '../../tests/e2e/png';
import { mustCommand } from '../../tests/support/commands';
import { benchDir } from './bench-dirs';
import { FRAME_MS, installHeldClock, type HeldClockWindow } from './held-clock';
import { makeRoom, makeRoomMaterials, type Run } from './sprite-room';
import { SPRITE_SHOTS, type SpriteShot, type SpriteVariant } from './sprite-shots';
import { blendedShare, mainColours } from './texel-count';

const argv = process.argv.slice(2);
const arg = (name: string, fallback: string): string => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1]! : fallback;
};
const list = (name: string): string[] => arg(name, '').split(',').filter((x) => x !== '');
const ONLY = list('only');
const VARIANTS = list('variants');
const KEEP = argv.includes('--keep');
const OUT = resolve(arg('out', benchDir('sprite-room', new Date().toISOString().slice(0, 16).replace(/[:T]/g, ''))));
/** The picture's size, unless a variant says otherwise. */
const VIEW = { width: 1280, height: 720 };
/** Drawn frames before the first one kept: the temporal upscale has its history and every program is built. */
const SETTLE_FRAMES = 40;

interface Cell {
  /** `data:` URL of the cell's picture. */
  src: string;
  width: number;
  height: number;
  note: string;
}
interface Row {
  name: string;
  note: string;
  cells: Cell[];
}

type Observation = { state?: string } & Record<string, unknown>;
const observe = (p: Page): Promise<Observation | null> => p.evaluate(() => ((window as unknown as { __thirdlightObserve?: () => Observation }).__thirdlightObserve?.() ?? null));

/** Opens the export, holds its clock and draws until the picture has settled. */
async function open(browser: Browser, url: string, v: SpriteVariant): Promise<Page> {
  const context = await browser.newContext({ viewport: v.view ?? VIEW, deviceScaleFactor: v.displayScale ?? 1 });
  const p = await context.newPage();
  const problems: string[] = [];
  p.on('console', (m) => (m.type() === 'error' ? problems.push(m.text().slice(0, 300)) : undefined));
  p.on('pageerror', (e) => problems.push(e.message.slice(0, 300)));
  await p.addInitScript(installHeldClock);
  await p.goto(`${url}?${v.query}`);
  const until = Date.now() + 120_000;
  while ((await observe(p))?.state !== 'running') {
    if (Date.now() > until) throw new Error(`the export did not start: ${problems.join(' | ')}`);
    await p.waitForTimeout(100);
  }
  // Models, textures and programs arrive on the wall clock: give them it before time stands still.
  await p.waitForTimeout(v.waitMs ?? 2500);
  await p.evaluate(() => (window as unknown as HeldClockWindow).__holdClock());
  await step(p, SETTLE_FRAMES);
  if (problems.length > 0) console.log(`  problems: ${[...new Set(problems)].slice(0, 4).join(' | ')}`);
  return p;
}

/** Draws `n` frames, one per 1/60 s of game time; the simulation worker gets the wall time to answer each. */
async function step(p: Page, n: number): Promise<void> {
  for (let i = 0; i < n; i += 1) {
    await p.evaluate((ms) => (window as unknown as HeldClockWindow).__stepClock(ms), FRAME_MS);
    await p.waitForTimeout(15);
  }
}

async function shoot(browser: Browser, shot: SpriteShot): Promise<{ rows: Row[]; facts: Record<string, unknown> }> {
  const be: E2EBackend = await startBackend('sprite-room');
  const rows: Row[] = [];
  const facts: Record<string, unknown> = {};
  try {
    const run: Run = (op, args) => mustCommand(be, op, args, { clientId: 'sprite-room', noChangeIsDone: true });
    await makeRoomMaterials(run, (bytes, name) => publishBytes(be, bytes, 'texture', name));
    await makeRoom(run);
    const built = await shot.build(run);
    for (const v of shot.variants) {
      if (VARIANTS.length > 0 && !VARIANTS.includes(v.name)) continue;
      await run('setEnvironment', { sceneId: 'scene-main', environment: { sky: { mode: 'procedural', environmentIntensity: 0.1 }, post: v.post ?? {} } });
      if (v.settings !== undefined) await run('setSettings', { settings: v.settings });
      if (v.change !== undefined) await v.change(run, built);
      const res = await be.admin(`projects/${be.projectId}/export`);
      if (res.status !== 200) throw new Error(`export refused: ${JSON.stringify(res.json).slice(0, 400)}`);
      const site = await serveDir(join(be.exportRoot, String(res.json['outputDir'])), { isolated: true });
      const p = await open(browser, site.url, v);
      const dir = join(OUT, shot.name, v.name);
      if (KEEP) mkdirSync(dir, { recursive: true });
      const cells: Cell[] = [];
      const shares: number[] = [];
      for (let i = 0; i < shot.frames; i += 1) {
        await step(p, i === 0 ? 1 : (shot.every ?? 1));
        const png = await p.screenshot({ clip: shot.crop(v.view ?? VIEW) });
        if (KEEP) writeFileSync(join(dir, `f-${String(i).padStart(2, '0')}.png`), png);
        const img = decodePng(png);
        let note = '';
        if (shot.pattern !== undefined) {
          const at = shot.pattern({ width: img.width, height: img.height });
          const share = blendedShare(img, at, mainColours(img, at, 2));
          shares.push(Number((100 * share).toFixed(1)));
          note = `${Math.round(100 * share)} % mixed`;
        }
        cells.push({ src: `data:image/png;base64,${png.toString('base64')}`, width: img.width, height: img.height, note });
      }
      const seen = await observe(p);
      facts[v.name] = { ...(shares.length > 0 ? { mixedPercent: shares } : {}), ...(await counts(p)), step: seen?.['stepIndex'] ?? null };
      console.log(`  ${v.name}: ${JSON.stringify(facts[v.name])}`);
      rows.push({ name: v.name, note: v.note, cells });
      await p.context().close();
      await site.close();
    }
  } finally {
    await be.stop();
  }
  return { rows, facts };
}

/** The draws, programs and textures of the last frame, from the page's own profile. */
async function counts(p: Page): Promise<Record<string, unknown>> {
  return p.evaluate(() => {
    const r = (window as unknown as { __tlProfiler?: { read(): { counters: Record<string, unknown> } } }).__tlProfiler?.read();
    const c = r?.counters as { gpuResources?: unknown; frames?: { drawCalls: number; triangles: number }[] } | undefined;
    const last = c?.frames?.[c.frames.length - 1];
    return { draws: last?.drawCalls ?? null, triangles: last?.triangles ?? null, gpu: c?.gpuResources ?? null };
  });
}

/** One picture of a shot's rows: its question, a row a variant, a cell a frame, enlarged without smoothing. */
async function sheet(browser: Browser, shot: SpriteShot, rows: Row[], file: string): Promise<void> {
  const zoom = shot.zoom ?? 1;
  const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = `<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:16px;background:#14161a;color:#e8e8e8;font:14px system-ui,sans-serif;width:max-content}
    h1{font-size:18px;margin:0 0 4px} p{margin:0 0 12px;color:#aab} .row{margin:0 0 14px} .name{margin:0 0 4px} .name b{color:#fff}
    .cells{display:flex;gap:6px} figure{margin:0} img{display:block;image-rendering:pixelated} figcaption{font-size:11px;color:#99a;padding-top:2px}
  </style><h1>${esc(shot.question)}</h1><p>Software rendering, one drawn frame for each 1/60 s of game time${shot.every !== undefined && shot.every > 1 ? `, every ${shot.every}th shown` : ''}. Not the product's look, and nothing about speed.</p>
  ${rows.map((r) => `<div class="row"><div class="name"><b>${esc(r.name)}</b> ${esc(r.note)}</div><div class="cells">${r.cells.map((c) => `<figure><img src="${c.src}" width="${c.width * zoom}" height="${c.height * zoom}"><figcaption>${esc(c.note)}</figcaption></figure>`).join('')}</div></div>`).join('')}`;
  const p = await browser.newPage({ viewport: { width: 800, height: 600 } });
  await p.setContent(html, { waitUntil: 'load' });
  await p.screenshot({ path: file, fullPage: true });
  await p.close();
}

if (argv.includes('--list')) {
  for (const s of SPRITE_SHOTS) console.log(`${s.name}: ${s.question}`);
  process.exit(0);
}
const shots = ONLY.length === 0 ? SPRITE_SHOTS : SPRITE_SHOTS.filter((s) => ONLY.includes(s.name));
if (shots.length === 0) throw new Error(`no shot named ${ONLY.join(', ')} (${SPRITE_SHOTS.map((s) => s.name).join(', ')})`);
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ env: browserLaunchEnv() as Record<string, string>, args: [...SOFTWARE_GL_ARGS, ...SOFTWARE_WEBGPU_ARGS] });
const report: Record<string, unknown> = {};
try {
  for (const shot of shots) {
    console.log(`${shot.name}: ${shot.question}`);
    rmSync(join(OUT, shot.name), { recursive: true, force: true });
    const { rows, facts } = await shoot(browser, shot);
    report[shot.name] = facts;
    await sheet(browser, shot, rows, join(OUT, `${shot.name}.png`));
    writeFileSync(join(OUT, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  }
} finally {
  await browser.close();
}
console.log(`pictures in ${OUT}`);
