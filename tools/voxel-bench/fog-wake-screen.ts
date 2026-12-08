/**
 * The fog wake screen (E31) on staging's town: the bench fog's even body (bench-fog.ts `BENCH_FOG_BODIES.edge`, a
 * 12 × 4 × 12 m bank on an empty lot) laid by commands with the bench mist made interactive for the run (a 30 s
 * regrow, so the wake stays while the picture is taken), a walker (a box of a person's size with the 3D character
 * controller) at the bank's west corner and a follow camera on it; Play started with interactive fog on whatever the
 * tier (`&fogInteractive=on`: low runs none by default, and this is what it would draw), settled, the walker walked
 * across the bank (the move key held {@link FOG_WAKE_WALK_MS}) and the picture taken once it stopped (the first
 * angle's view before the walk kept beside it, `-before`). Taken twice,
 * from two angles (the camera low behind the walker, then high over its path), Play started again for each; then
 * everything laid taken out by the project's undo and the bench fog's own undo.
 *
 * A still: the wake's movement and how it fills back are the owner's to judge in motion.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import type { Page } from '@playwright/test';
import { commandEnvelope } from '../../tests/support/commands';
import { BENCH_FOG_MATERIAL, placeBenchFog } from './bench-fog';
import { benchApi } from './flight-camera';
import type { PictureResult } from './picture-pack';

/** How long the walker walks (ms): about 7.5 m across the bank's diagonal at the controller's walk. */
export const FOG_WAKE_WALK_MS = 4000;
/** The bench mist for the wake: interactive, filling back over 30 s. */
export const BENCH_FOG_WAKE_MATERIAL = Object.freeze({ ...BENCH_FOG_MATERIAL, voxel: { ...BENCH_FOG_MATERIAL.voxel, gas: { ...BENCH_FOG_MATERIAL.voxel.gas, interactive: true, regrowSeconds: 30 } } });
/** Where the walker starts: inside the body's corner toward −x and −z, so walking away from the camera (+x, +z) crosses it. */
const WALKER_AT = Object.freeze([-67, 1, -4] as const);
const WALKER = Object.freeze({ size: [0.6, 1.8, 0.6] as const, color: '#c03a20' });
/** The two angles: low behind the walker, then high over its path (the follow rig's distance, yaw and pitch). */
export const FOG_WAKE_ANGLES = Object.freeze([
  Object.freeze({ name: 'behind', distance: 6, yaw: 225, pitch: 25 }),
  Object.freeze({ name: 'above', distance: 10, yaw: 225, pitch: 60 }),
]);

interface Staging {
  readonly origin: string;
  readonly token: string;
  readonly project: string;
  readonly world: string;
}

type Wait = { ok: true; s: number } | { ok: false; what: string };

export interface FogWakeDeps {
  playSettled(page: Page, s: Staging, query: string): Promise<{ readonly opened: boolean; readonly wait: Wait }>;
  stopPlay(page: Page): Promise<void>;
  shoot(page: Page, file: string, wait: Wait, facts: Record<string, unknown>, id: string, waited: string): Promise<PictureResult>;
  facts(screen: string, extra?: Record<string, unknown>): Record<string, unknown>;
}

/** The screen at its first angle into `file`, the second beside it (`-above.png`). */
export async function fogWakeScreen(page: Page, s: Staging, deps: FogWakeDeps, id: string, file: string): Promise<PictureResult> {
  const b = benchApi({ origin: s.origin, token: s.token, project: s.project, clientId: 'voxel-bench-fog-wake' });
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', commandEnvelope(op, b.project, op === 'editVoxels' ? undefined : await b.revision(), args, 'voxel-bench-fog-wake'))).json;
  const settleFar = (): Promise<unknown> => b.api(`voxels/${s.world}/far`, {}, 'GET');
  const laid: Record<string, unknown> = {};
  let made = 0;
  let fog: Awaited<ReturnType<typeof placeBenchFog>> | null = null;
  let cameraId: string | null = null;
  let first: PictureResult | null = null;
  let failed: string | null = null;
  try {
    fog = await placeBenchFog({ command: (op, args) => b.command(op, args), raw, settleFar }, s.world, console.log, ['edge'], BENCH_FOG_WAKE_MATERIAL);
    laid['fog'] = fog.facts;
    const walker = await raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'box', name: 'Bench fog walker', transform: { position: [...WALKER_AT] }, box: { size: [...WALKER.size], material: { color: WALKER.color } }, components: { controller: {} } });
    if (walker['ok'] !== true) throw new Error(`the walker: ${JSON.stringify(walker).slice(0, 300)}`);
    made++;
    const walkerId = String(walker['createdId']);
    const a = FOG_WAKE_ANGLES[0]!;
    const camera = await raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Bench fog wake camera', transform: { position: [WALKER_AT[0] - 5, 3, WALKER_AT[2] - 5] }, components: { virtualCamera: { rig: 'follow', target: walkerId, priority: 1000, distance: a.distance, yaw: a.yaw, pitch: a.pitch } } });
    if (camera['ok'] !== true) throw new Error(`the camera: ${JSON.stringify(camera).slice(0, 300)}`);
    made++;
    cameraId = String(camera['createdId']);
    laid['walker'] = { id: walkerId, at: WALKER_AT, size: WALKER.size, walkMs: FOG_WAKE_WALK_MS };
  } catch (e) {
    failed = String(e).slice(0, 300);
  }
  for (const [k, angle] of FOG_WAKE_ANGLES.entries()) {
    const f = k === 0 ? file : file.replace(/\.png$/, `-${angle.name}.png`);
    let w: Wait = { ok: false, what: failed ?? 'not started' };
    let walked = false;
    const read: Record<string, unknown> = {};
    if (failed === null) {
      try {
        if (k > 0) {
          const r = await raw('setComponent', { entityId: cameraId, component: 'virtualCamera', value: { rig: 'follow', target: (laid['walker'] as { id: string }).id, priority: 1000, distance: angle.distance, yaw: angle.yaw, pitch: angle.pitch } });
          if (r['ok'] !== true) throw new Error(`the camera's second angle: ${JSON.stringify(r).slice(0, 300)}`);
          made++;
        }
        w = (await deps.playSettled(page, s, '&fogInteractive=on')).wait;
        // Away from the follow camera, across the bank, the move key held; the picture once the walker stopped.
        const game = page.frameLocator('iframe.tl-app__preview-frame').locator('canvas').first();
        // What presses, the presence field's state and the gas window as Play holds them (told, never asserted).
        const state = (): Promise<unknown> => game.evaluate(() => { const h = (window as unknown as { __tlVoxelPlay?: { interaction?(): unknown; stats(): { worlds: Record<string, { gas?: unknown }> } } }).__tlVoxelPlay; return { interaction: h?.interaction?.() ?? null, gas: Object.fromEntries(Object.entries(h?.stats().worlds ?? {}).map(([k, v]) => [k, v.gas ?? null])) }; }).catch((e: unknown) => String(e).slice(0, 200));
        read['before'] = await state();
        if (k === 0 && w.ok) await page.screenshot({ path: file.replace(/\.png$/, '-before.png') });
        walked = w.ok ? await game.focus().then(() => true).catch(() => false) : false;
        if (walked) {
          await page.keyboard.down('KeyW');
          await page.waitForTimeout(FOG_WAKE_WALK_MS);
          await page.keyboard.up('KeyW');
          await page.waitForTimeout(500);
        }
        read['after'] = await state();
        console.log(`pictures: fog-wake ${angle.name}: ${JSON.stringify(read).slice(0, 1500)}`);
      } catch (e) {
        w = { ok: false, what: String(e).slice(0, 300) };
      }
    }
    const shot = await deps.shoot(page, f, w, deps.facts('fog-wake', { laid, angle, walked, read, query: '&fogInteractive=on' }), id, `Play drawing the bench fog body with the walker in its corner, its streaming counts still for 3 s and the light volume settled, then the walker walked across it for ${FOG_WAKE_WALK_MS / 1000} s and stood 0.5 s (camera ${angle.name})`);
    first ??= shot;
    await deps.stopPlay(page);
  }
  for (let k = 0; k < made; k++) {
    const r = await raw('undo', {}).catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (r['ok'] !== true) console.log(`pictures: fog-wake: NOT TAKEN OUT: undo ${k + 1} of ${made} answered ${JSON.stringify(r).slice(0, 300)}`);
  }
  await fog?.undo().catch((e: unknown) => console.log(`pictures: fog-wake: the bench fog not taken out: ${String(e)}`));
  return first!;
}
