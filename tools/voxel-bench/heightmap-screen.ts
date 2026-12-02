/**
 * Pictures E19 and E20 on staging (picture-list.ts `heightmap-world`, `heightmap-dialog`): a world made from a
 * heightmap, and the Inspector's Import heightmap… form reading the same image.
 *
 * The bench writes a neutral heightmap (rolling hills, `BENCH_HEIGHTMAP`: a 16-bit PNG of crossed waves, 512 pixels
 * of 1 m a side, black 0 m and white 60 m) into a folder of its own in staging's project, makes a new world from it
 * with `createVoxelWorld {start: {kind: 'heightmap'}}` in the town ground's terrain material, waits for its far cache,
 * and shows it on the voxel world page from above its middle (E19) and close on its ground (E21). Then the editor on the town: its voxel world
 * object selected, Import heightmap… opened and filled with the same image and placement, the preview read (E20; the
 * form is not sent). After both, the world is taken out by the project's undo (its folder removed), the image's folder
 * and the caches made of the world by its name deleted, so staging's files end as they were.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { pngBytes } from '@thirdlight/shared';
import { commandEnvelope } from '../../tests/support/commands';
import { benchApi } from './flight-camera';
import type { PictureResult } from './picture-pack';

interface Staging {
  readonly origin: string;
  readonly token: string;
  readonly project: string;
  /** The world the town's voxel world object names (E20's "this world"). */
  readonly world: string;
  readonly root: string;
}

/** The bench heightmap: its world, folder, size (pixels), metres a pixel, heights (black, white) and where it lies. */
export const BENCH_HEIGHTMAP = Object.freeze({ world: 'bench-heightmap', folder: 'bench-heightmap', file: 'hills.png', size: 512, metresPerPixel: 1, black: 0, white: 60, origin: [-256, -256] as const });

/** The page's look over the imported world: its middle at about half its height, from the south-west, 420 m off. */
const LOOK = Object.freeze({ cell: [0, 60, 0], yaw: -0.8, pitch: 0.5, distM: 420 });
/** The close look (E21): the ground at the image's middle (about 22 m high there) from the same side, 30 m off, so the near surface can be judged. */
const CLOSE = Object.freeze({ cell: [0, 45, 0], yaw: -0.8, pitch: 0.45, distM: 30 });
const SETTLE_MS = 120_000;

type Wait = { ok: true; s: number } | { ok: false; what: string };

async function until(page: Page, ready: () => Promise<string | null>, ms = SETTLE_MS): Promise<Wait> {
  const t0 = Date.now();
  let what = 'never read';
  for (;;) {
    const r = await ready().catch((e: unknown) => `could not read: ${String(e).slice(0, 120)}`);
    if (r === null) return { ok: true, s: Number(((Date.now() - t0) / 1000).toFixed(1)) };
    what = r;
    if (Date.now() - t0 > ms) return { ok: false, what };
    await page.waitForTimeout(250);
  }
}

/** The bench heightmap as a grey 16-bit PNG: two crossed waves and a slow rise, in 0 … 1 of its range. */
export function benchHeightmapPng(): Uint8Array {
  const n = BENCH_HEIGHTMAP.size;
  const raw = new Uint8Array(n * (1 + n * 2));
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const v = 0.45 + 0.2 * Math.sin(i / 37) * Math.cos(j / 53) + 0.15 * Math.sin((i + j) / 91) + 0.15 * (j / n - 0.5);
      const u = Math.round(Math.min(1, Math.max(0, v)) * 65535);
      raw[j * (1 + n * 2) + 1 + i * 2] = u >> 8;
      raw[j * (1 + n * 2) + 2 + i * 2] = u & 0xff;
    }
  return pngBytes({ width: n, height: n, bitDepth: 16, colorType: 0, idat: new Uint8Array(deflateSync(raw)) });
}

/** The id of the main scene's object whose voxel world component names `world` (null: none). */
function worldObjectId(projectDir: string, world: string): string | null {
  let found: string | null = null;
  const walk = (o: unknown): void => {
    if (found !== null || typeof o !== 'object' || o === null) return;
    if (Array.isArray(o)) return o.forEach(walk);
    const r = o as Record<string, unknown>;
    const c = r['components'] as Record<string, { world?: unknown }> | undefined;
    if (typeof r['id'] === 'string' && c?.['voxelWorld']?.world === world) found = r['id'];
    for (const v of Object.values(r)) walk(v);
  };
  walk(JSON.parse(readFileSync(join(projectDir, 'scenes', 'scene-main.json'), 'utf8')));
  return found;
}

/** The heightmap's fields as the start and the form send them. */
const fields = (material: number): Record<string, unknown> => ({
  image: `${BENCH_HEIGHTMAP.folder}/${BENCH_HEIGHTMAP.file}`,
  metresPerPixel: BENCH_HEIGHTMAP.metresPerPixel,
  heights: { black: BENCH_HEIGHTMAP.black, white: BENCH_HEIGHTMAP.white },
  origin: [...BENCH_HEIGHTMAP.origin],
  material,
});

/**
 * E19 and E20 (as `want` asks), on staging. `shoot` takes a picture with its wait and facts; `facts` the screen's
 * common facts. Answers each screen's result by name.
 */
export async function heightmapScreens(
  page: Page,
  s: Staging,
  want: { world: boolean; dialog: boolean; close: boolean },
  shoot: (file: string, wait: Wait, facts: Record<string, unknown>, id: string, waited: string) => Promise<PictureResult>,
  files: { world: string; dialog: string; close: string },
  ids: { world: string; dialog: string; close: string },
  facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>,
): Promise<{ world?: PictureResult; dialog?: PictureResult; close?: PictureResult }> {
  const b = benchApi({ origin: s.origin, token: s.token, project: s.project, clientId: 'voxel-bench-heightmap' });
  const projectDir = join(s.root, 'projects', s.project);
  const out: { world?: PictureResult; dialog?: PictureResult; close?: PictureResult } = {};
  const laid: Record<string, unknown> = {};
  let made = false;
  try {
    mkdirSync(join(projectDir, BENCH_HEIGHTMAP.folder), { recursive: true });
    writeFileSync(join(projectDir, BENCH_HEIGHTMAP.folder, BENCH_HEIGHTMAP.file), benchHeightmapPng());
    // The town ground's material: the first natural ground on top along a line across the town (streets and houses skipped).
    const line = Array.from({ length: 32 }, (_, k) => [-3000 + k * 193, -2500 + k * 157]);
    const q = await b.api('commands', { op: 'queryVoxels', projectId: b.project, args: { world: s.world, points: line } });
    const ground = (q.json['points'] as Array<{ surface?: { material?: number; roleName?: string } | null }> | undefined)?.find((p) => p.surface?.roleName === 'terrain');
    const material = ground?.surface?.material ?? null;
    if (material === null) throw new Error(`no natural ground read across the town: ${JSON.stringify(q.json).slice(0, 200)}`);
    laid['material'] = material;
    const r = await b.api('commands', { op: 'createVoxelWorld', projectId: b.project, requestId: `req-${Date.now().toString(16).padStart(32, '0')}`, origin: { kind: 'mcp', clientId: 'voxel-bench-heightmap' }, args: { world: BENCH_HEIGHTMAP.world, start: { kind: 'heightmap', ...fields(material) } } });
    if (r.json['ok'] !== true) throw new Error(`the heightmap world: ${JSON.stringify(r.json).slice(0, 300)}`);
    made = true;
    laid['create'] = { box: r.json['box'], cells: r.json['cells'], files: (r.json['files'] as unknown[]).length, heightmap: r.json['heightmap'], ms: r.json['ms'] };
    // Its far cache built (asked until it answers: the page draws no far field before it).
    const t0 = Date.now();
    let far = await b.api(`voxels/${BENCH_HEIGHTMAP.world}/far`, {}, 'GET');
    while (far.status !== 200 && Date.now() - t0 < SETTLE_MS) {
      await page.waitForTimeout(1000);
      far = await b.api(`voxels/${BENCH_HEIGHTMAP.world}/far`, {}, 'GET');
    }
    laid['far'] = { status: far.status, s: Number(((Date.now() - t0) / 1000).toFixed(1)) };
    if (want.world || want.close) {
      await page.goto(`${s.origin}/voxel-world.html?project=${s.project}&world=${BENCH_HEIGHTMAP.world}&at=${LOOK.cell.join(',')}&renderer=webgpu#token=${s.token}`);
      type PageHook = { ready?: boolean; failed?: string; look?(...a: number[]): void; settle?(): Promise<void> };
      const ready = await until(page, async () => {
        const h = await page.evaluate(() => {
          const x = (window as unknown as { __tlVoxelWorld?: PageHook }).__tlVoxelWorld;
          return { ready: x?.ready === true, failed: x?.failed ?? null };
        });
        return h.failed !== null ? `failed: ${h.failed}` : h.ready ? null : 'the page not ready';
      });
      // The page looked from `look` and settled (streaming, far field, near ring).
      const settleAt = async (look: { readonly cell: readonly number[]; readonly yaw: number; readonly pitch: number; readonly distM: number }): Promise<Wait> => {
        if (!ready.ok) return ready;
        const t1 = Date.now();
        const settled = await page
          .evaluate(async (a) => {
            const h = (window as unknown as { __tlVoxelWorld: PageHook }).__tlVoxelWorld;
            h.look!(a.cell[0]!, a.cell[1]!, a.cell[2]!, a.yaw, a.pitch, a.distM);
            return Promise.race([h.settle!().then(() => true), new Promise<string>((ok) => setTimeout(() => ok(`not done in ${a.ms / 1000} s`), a.ms))]);
          }, { ...look, cell: [...look.cell], ms: SETTLE_MS })
          .catch((e: unknown) => String(e));
        await page.waitForTimeout(1000);
        return settled === true ? { ok: true, s: Number((ready.s + (Date.now() - t1) / 1000).toFixed(1)) } : { ok: false, what: `the page's settle: ${String(settled)}` };
      };
      if (want.world) out.world = await shoot(files.world, await settleAt(LOOK), facts('heightmap-world', { laid, look: LOOK, heightmap: BENCH_HEIGHTMAP }), ids.world, 'the page ready on the imported world and its settle done (streaming, far field, near ring)');
      if (want.close) out.close = await shoot(files.close, await settleAt(CLOSE), facts('heightmap-close', { laid, look: CLOSE, heightmap: BENCH_HEIGHTMAP }), ids.close, 'the page ready on the imported world, looked close at its ground and its settle done');
    }
    if (want.dialog) {
      await page.goto(`${s.origin}/?project=${s.project}&renderer=webgpu#token=${s.token}`);
      let w = await until(page, async () => (((await page.locator('.tl-statusbar').textContent()) ?? '').includes('connected') ? null : 'the editor not connected'));
      if (w.ok) {
        // The town's voxel world object (the one naming the staging world), found in its scene's file.
        const id = worldObjectId(projectDir, s.world);
        if (id === null) throw new Error(`no object of scene-main names ${s.world}`);
        laid['object'] = id;
        await page.locator(`.tl-hierarchy__list li[data-entity-id="${id}"]`).click();
        await page.getByRole('button', { name: 'Import heightmap…' }).click();
        const form = page.getByLabel('import heightmap');
        await form.getByLabel('heightmap image').fill(`${BENCH_HEIGHTMAP.folder}/${BENCH_HEIGHTMAP.file}`);
        await form.getByLabel('heightmap world name').fill('valley');
        await form.getByLabel('heightmap metres per pixel').fill(String(BENCH_HEIGHTMAP.metresPerPixel));
        await form.getByLabel('heightmap white').fill(String(BENCH_HEIGHTMAP.white));
        await form.getByLabel('heightmap origin x').fill(String(BENCH_HEIGHTMAP.origin[0]));
        await form.getByLabel('heightmap origin z').fill(String(BENCH_HEIGHTMAP.origin[1]));
        const preview = page.getByLabel('heightmap preview');
        w = await until(page, async () => (((await preview.textContent().catch(() => '')) ?? '').includes('heights') ? null : 'the preview not read'), 30_000);
        if (w.ok) await form.scrollIntoViewIfNeeded();
        laid['preview'] = await preview.textContent().catch(() => null);
      }
      out.dialog = await shoot(files.dialog, w, facts('heightmap-dialog', { laid, sent: false }), ids.dialog, 'the editor connected, the voxel world object selected, the form filled and its preview read');
    }
  } catch (e) {
    const w: Wait = { ok: false, what: String(e).slice(0, 300) };
    if (want.world && out.world === undefined) out.world = await shoot(files.world, w, facts('heightmap-world', { laid }), ids.world, 'not reached');
    if (want.dialog && out.dialog === undefined) out.dialog = await shoot(files.dialog, w, facts('heightmap-dialog', { laid }), ids.dialog, 'not reached');
    if (want.close && out.close === undefined) out.close = await shoot(files.close, w, facts('heightmap-close', { laid }), ids.close, 'not reached');
  }
  // Taken out: the world by the project's undo (its folder removed), the image's folder deleted.
  if (made) {
    const r = await b.api('commands', commandEnvelope('undo', b.project, await b.revision(), {}, 'voxel-bench-heightmap')).catch((e: unknown) => ({ json: { ok: false, error: String(e) } }));
    if (r.json['ok'] !== true) console.log(`pictures: heightmap: NOT TAKEN OUT: undo answered ${JSON.stringify(r.json).slice(0, 300)}`);
  }
  rmSync(join(projectDir, BENCH_HEIGHTMAP.folder), { recursive: true, force: true });
  // A new world's undo removes its folder only: the caches the backend made of it by name go too.
  for (const d of ['voxel-far', 'voxel-undo']) rmSync(join(projectDir, 'cache', d, BENCH_HEIGHTMAP.world), { recursive: true, force: true });
  return out;
}
