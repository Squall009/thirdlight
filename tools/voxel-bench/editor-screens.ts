/**
 * The picture set's editor screens (picture-list.ts `screen` entries), taken by driving the real editor against a
 * real backend with Playwright as a library, one browser for all of them.
 *
 * The authoring screens (the editor with a scene, structure mode, a water body, a spline road) are taken on a fresh
 * backend (tests/e2e/backend.ts: its own data root, removed after) whose project holds a made yard: 64 m of flat
 * grass in a voxel world, a two-storey house with a door and windows, a lake in a dug hollow and a spline that
 * writes a road, every one made by the same commands the editor sends. The world mode's screen comes last on that
 * yard: a hill is raised, smoothed and painted by the strokes the mode's brush sends (`voxelStrokeCommand`), sent
 * through the backend while the editor is open, and then one stroke is dragged with the real pointer. After it the
 * Fill rail's screen: two hollows dug by commands, one filled with fog and the other, breached by a trench, refused,
 * both by the real pointer on the Fill rail's Fog tool. Last on the yard, the Dressing card: the Basic Kit is added
 * (its starter plants and dressings), the yard's grass names the kit's Meadow, and the grass material is chosen in
 * the Project window, so its Inspector's Dressing card stands beside the Scene view with the meadow grown; then the
 * world mode's Rules rail reads a point of that meadow (kept beside it in the raw folder). Each of those three
 * opens the editor anew, in a browser context of its own, so its view is the same whichever screens were taken
 * before it: F keeps the view's distance, and on a page the earlier screens had backed away on, the Fill rail's
 * hollows stood too small for the pointer to find their floors. After them, a cut-away house: a flight of stairs
 * drawn in the house's structure mode with the real pointer, then the ground-floor room under the Cut-away preview
 * with a box standing in it as its subject (its Regions view beside it in the raw folder). The voxel world
 * page and Play are taken on staging's 8 km town (what the world pictures show), which they only read; the world map
 * after them on the same town (world-map-screen.ts), whose marker objects and strokes its undo takes out.
 *
 * Each screen waits for the editor's own settle signals (the Scene view's voxel worlds settled and no frame wanted,
 * the page's `settle`, Play's streaming counts and light volume), never a fixed sleep; a screen that does not settle
 * within its timeout is saved but reported "did not settle: <what>".
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { FLUID_EFFECT_SPRITE, FLUID_EFFECTS } from '@thirdlight/project-model';
import { chunkGrid, createWorldStore, VOXEL_ROLE, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { VOXEL_WORLDS_FOLDER, writeVoxelWorld } from '@thirdlight/workspace';
import { voxelStrokeCommand, type VoxelStroke } from '../../packages/editor/src/session/voxel-brush';
import { startBackend, type E2EBackend } from '../../tests/e2e/backend';
import { commandEnvelope, mustCommand } from '../../tests/support/commands';
import { BENCH_COVER_PACK, BENCH_MEADOW_DRESSING, BENCH_ROAD_DRESSING, benchCoverModels } from './bench-cover';
import { placeBenchWater, WADER_AT } from './bench-water';
import { benchApi } from './flight-camera';
import type { ScreenName } from './picture-list';
import type { PictureResult } from './picture-pack';
import { flatGround } from './scenes';
import { TEST_WORLD_ID } from './test-world-id';
import { problemLines, worldMapScreen } from './world-map-screen';
import { heightmapScreens } from './heightmap-screen';
import { BENCH_KIT_MATERIAL, benchKitLook, makeBenchKitMaterial, type BenchKitLook } from './kit-material-screen';
import { makeBenchSeams } from './kit-seam-screen';
import { impostorHandoverScreen } from './impostor-screen';
import { fogWakeScreen } from './fog-wake-screen';
import { MAT } from './world-kit';

/** The editor window's size for every screen (the world pictures' 1280 × 720 plus room for the editor's docks). */
export const SCREEN_VIEWPORT = Object.freeze({ width: 1600, height: 900 });
/** The longest a screen waits for its settle signals (a cold backend, a first WebGPU pipeline build, a loaded host). */
const SETTLE_MS = 120_000;
const POLL_MS = 250;

const YARD = 'yard';
/** The yard's half side in cells (0.5 m): 64 m across. */
const YARD_HALF = 64;
const YARD_MAT = { road: 21, dryGrass: 22, woodland: 23, water: 30, mist: 31 } as const;

type Results = Map<ScreenName, PictureResult>;
type Wait = { ok: true; s: number } | { ok: false; what: string };

/** Polls `ready` (null: settled; a string: what it still waits for) until settled or the timeout. */
async function until(page: Page, ready: () => Promise<string | null>, ms = SETTLE_MS): Promise<Wait> {
  const t0 = Date.now();
  let what = 'never read';
  for (;;) {
    const r = await ready().catch((e: unknown) => `could not read: ${String(e).slice(0, 120)}`);
    if (r === null) return { ok: true, s: Number(((Date.now() - t0) / 1000).toFixed(1)) };
    what = r;
    if (Date.now() - t0 > ms) return { ok: false, what };
    await page.waitForTimeout(POLL_MS);
  }
}

interface SceneVoxels {
  readonly worlds: Record<string, { chunks: number; gas?: { eyeInside: boolean; overlay: boolean } }>;
  readonly states: Record<string, { settled: boolean; revision?: number; grids?: Record<string, { settled: boolean }> }>;
  readonly problems: Record<string, string>;
}
const sceneVoxels = async (page: Page): Promise<SceneVoxels | null> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-voxels')) ?? 'null') as SceneVoxels | null;

/** The Scene view settled: the yard and every structure grid in it settled, chunks drawn, no frame wanted. */
async function sceneSettled(page: Page): Promise<string | null> {
  const v = await sceneVoxels(page);
  const st = v?.states[YARD];
  if (st === undefined) return 'the yard not in the Scene view';
  const grids = Object.entries(st.grids ?? {}).filter(([, g]) => !g.settled).map(([k]) => k);
  if (!st.settled) return 'the yard streaming';
  // The house's own grid: known to the view once its structure is read (before that the yard alone can look settled).
  if (Object.keys(st.grids ?? {}).length === 0) return 'the house grid not in the Scene view';
  if (grids.length > 0) return `structure grids streaming (${grids.join(', ')})`;
  if ((v?.worlds[YARD]?.chunks ?? 0) === 0) return 'no yard chunk drawn';
  if ((await page.locator('canvas.tl-viewport').getAttribute('data-frame-wanted')) !== '0') return 'the Scene view still drawing';
  return null;
}

/**
 * The world mode's fog view switched to Density (the overlay), a picture of it taken into `file`, and switched back:
 * what the Scene view says it draws (`data-gas-overlay`) and its gas as drawn then.
 */
async function densityView(page: Page, mode: Locator, file: string): Promise<Record<string, unknown>> {
  const group = mode.getByRole('radiogroup', { name: 'world fog view', exact: true });
  if ((await group.count()) === 0) return { switched: false, why: 'no fog view switch on the panel' };
  const drawn = async (): Promise<string | null> => page.locator('[data-gas-overlay]').first().getAttribute('data-gas-overlay').catch(() => null);
  await group.getByRole('radio', { name: 'Density', exact: true }).click();
  const on = await until(page, async () => ((await drawn()) === 'density' ? sceneSettled(page) : 'the Scene view not drawing fog by density'), 20_000);
  await page.screenshot({ path: file });
  const gas = (await sceneVoxels(page))?.worlds[YARD]?.gas ?? null;
  await group.getByRole('radio', { name: 'As drawn', exact: true }).click();
  const off = await until(page, async () => ((await drawn()) === 'off' ? sceneSettled(page) : 'the Scene view still drawing fog by density'), 20_000);
  return { switched: on.ok, file, gas, back: off.ok };
}

/** What the Scene view says it holds of ground cover (null: none told). */
const sceneCover = async (page: Page): Promise<{ species?: number; points?: number; pending?: number } | null> => ((await sceneVoxels(page)) as unknown as { cover?: { species: number; points: number; pending: number } } | null)?.cover ?? null;

/** The Scene view's cover grown and at rest (`points`: how many it must differ from, when a change is waited for). */
async function coverGrown(page: Page, not: number | null = null, ms = 60_000): Promise<Wait> {
  return until(page, async () => {
    const c = await sceneCover(page);
    if ((c?.points ?? 0) === 0) return 'no cover in the Scene view';
    if ((c?.pending ?? 0) > 0) return 'cover sets waiting';
    if (not !== null && c?.points === not) return `the cover still at ${not} points`;
    return sceneSettled(page);
  }, ms);
}

/**
 * The yard given the engine's starter cover as a project gets it: the Basic Kit added (one call), the grass naming
 * the kit's Meadow and the road its Gravel (`setMaterial`). What the kit's add answered.
 */
async function yardMeadow(be: E2EBackend): Promise<Record<string, unknown>> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const r = await fetch(`${be.origin}/api/v1/projects/${be.projectId}/packs/${BENCH_COVER_PACK}`, { method: 'POST', headers: { authorization: `Bearer ${be.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ origin: { kind: 'mcp', clientId: 'pictures' } }) });
  const added = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (added['ok'] !== true) throw new Error(`the Basic Kit was not added: ${JSON.stringify(added).slice(0, 300)}`);
  await cmd('setMaterial', { material: { materialId: 'mat-grass', name: 'Grass', shader: 'standard', params: { color: '#4d7a3a' }, textures: {}, voxel: { id: MAT.grass, use: 'terrain', dressing: BENCH_MEADOW_DRESSING } } });
  await cmd('setMaterial', { material: { materialId: 'mat-road', name: 'Road', shader: 'standard', params: { color: '#8a8070' }, textures: {}, voxel: { id: YARD_MAT.road, use: 'terrain', dressing: BENCH_ROAD_DRESSING } } });
  return { pack: BENCH_COVER_PACK, commands: (added['added'] as unknown[] | undefined)?.length ?? null, grass: BENCH_MEADOW_DRESSING, road: BENCH_ROAD_DRESSING, models: benchCoverModels() };
}

/** The grass material chosen in the Project window: its Inspector, with the Dressing card, takes the right dock. */
async function showGrassMaterial(page: Page): Promise<Wait> {
  await page.locator('.tl-dock--bottom > [role=tablist] [role=tab]', { hasText: 'Project' }).click().catch(() => undefined);
  await page.getByLabel('search the project', { exact: true }).fill('t:material Grass');
  const tile = page.locator('li[data-item-kind="material"][data-item-id="mat-grass"]');
  const card = page.locator('[aria-label="dressing card"]');
  return until(page, async () => {
    if ((await card.count()) === 0) {
      if ((await tile.count()) === 0) return 'the grass material not listed in the Project window';
      await tile.first().click();
      return 'the material\'s Inspector not showing its Dressing card';
    }
    return (await card.getAttribute('data-dressing')) === BENCH_MEADOW_DRESSING ? null : 'the card not on the Meadow';
  }, 30_000);
}

/**
 * The card driven with the real pointer after its picture: the grass species' density typed lower (the Scene view's
 * cover is made again with fewer points), then the material's dressing cleared in the card's picker (the cover goes)
 * and picked again (it grows again). What happened is told, never asserted.
 */
async function driveCard(page: Page): Promise<Record<string, unknown>> {
  const card = page.locator('[aria-label="dressing card"]');
  const before = (await sceneCover(page))?.points ?? 0;
  const density = card.getByLabel('species 1 density', { exact: true });
  if ((await density.count()) === 0) return { driven: false, why: 'no density field on the card' };
  const was = await density.inputValue();
  await density.fill('2');
  await density.press('Enter');
  const thinned = await coverGrown(page, before, 45_000);
  const thin = (await sceneCover(page))?.points ?? 0;
  const pick = card.getByLabel('voxel dressing', { exact: true });
  await pick.selectOption('');
  // The grass grows nothing now; what is left is the road's own cover (its Gravel).
  const gone = await until(page, async () => (((await sceneCover(page))?.points ?? 0) < thin / 2 ? sceneSettled(page) : 'the meadow still in the Scene view'), 45_000);
  const left = (await sceneCover(page))?.points ?? 0;
  await pick.selectOption(BENCH_MEADOW_DRESSING);
  const back = await until(page, async () => (((await sceneCover(page))?.points ?? 0) > left && ((await sceneCover(page))?.pending ?? 0) === 0 ? sceneSettled(page) : 'the meadow not grown again'), 45_000);
  // The density as the kit has it again (what the picture after this one shows). The card's entries fold when its
  // dressing is cleared and picked again: the first one's fields are opened first.
  const fields = card.getByRole('button', { name: 'species 1 fields', exact: true });
  if ((await fields.getAttribute('aria-expanded').catch(() => null)) !== 'true') await fields.click({ timeout: 5000 }).catch(() => undefined);
  const restored = await density.fill(was, { timeout: 5000 }).then(() => density.press('Enter')).then(() => true, () => false);
  if (restored) await coverGrown(page, thin, 45_000);
  return { driven: true, densityWas: was, pointsBefore: before, densityTyped: 2, pointsAfter: thin, remade: thinned.ok, cleared: gone.ok, pointsCleared: left, pickedAgain: back.ok, densityRestored: restored, pointsAgain: (await sceneCover(page))?.points ?? 0 };
}

/** What the Rules column says it reads (its `data-rules-probe`). */
const rulesProbe = async (mode: Locator): Promise<{ at: number[]; pinned: boolean; state: string; grows: number[] } | null> => {
  const text = await mode.locator('[aria-label="world rules"]').getAttribute('data-rules-probe').catch(() => null);
  return text === null || text === '' ? null : (JSON.parse(text) as { at: number[]; pinned: boolean; state: string; grows: number[] });
};

/**
 * The world mode's Rules rail on the yard's meadow, with the real pointer: the Read tool armed, the pointer moved
 * over the view until it reads a surface where some species grows and some does not, a click to hold the read, a
 * picture into `file`. What the column listed is told.
 */
async function rulesRead(page: Page, yard: string, file: string): Promise<Record<string, unknown>> {
  await select(page, yard);
  await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
  const mode = page.getByRole('region', { name: 'edit mode', exact: true });
  const tile = mode.locator('button.tl-tool', { hasText: 'Read' });
  const armed = await until(page, async () => {
    if ((await mode.getAttribute('data-edit-mode')) !== 'world') return 'world mode not open';
    const rail = mode.getByRole('tab', { name: /Rules/ });
    if ((await rail.getAttribute('aria-selected')) !== 'true') {
      await rail.click();
      return 'the Rules rail not shown';
    }
    if ((await tile.getAttribute('aria-pressed')) !== 'true') {
      await tile.click();
      return 'the Read tool not armed';
    }
    return (await brushStamp(page))?.navigate === false ? sceneSettled(page) : 'the probe not armed in the Scene view';
  }, 30_000);
  if (!armed.ok) return { read: false, why: armed.what };
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  let held: Awaited<ReturnType<typeof rulesProbe>> = null;
  let at: { x: number; y: number } | null = null;
  const tried: Record<string, unknown>[] = [];
  // Over the view's ground: the first point whose read has a species that grows and one that does not (else the last surface read).
  const points = [[0.3, 0.8], [0.5, 0.85], [0.7, 0.8], [0.2, 0.65], [0.8, 0.65], [0.4, 0.7], [0.6, 0.9], [0.5, 0.5], [0.15, 0.9]] as const;
  for (let i = 0; i < points.length && held === null; i++) {
    const p = { x: box.x + box.width * points[i]![0], y: box.y + box.height * points[i]![1] };
    await page.mouse.move(p.x - 6, p.y);
    await page.mouse.move(p.x, p.y);
    const moved = (await rulesProbe(mode))?.at.join(',') ?? '';
    const got = await until(page, async () => {
      const r = await rulesProbe(mode);
      return r !== null && r.state === 'surface' ? null : 'no surface read under the pointer';
    }, 4000);
    const r = got.ok ? await rulesProbe(mode) : null;
    tried.push({ at: points[i], read: r?.state ?? null, grows: r?.grows ?? null, was: moved });
    const mixed = r !== null && r.grows.includes(1) && r.grows.includes(0);
    if (r !== null && (mixed || i === points.length - 1)) {
      at = p;
      await page.mouse.down();
      await page.mouse.up();
      await until(page, async () => ((await rulesProbe(mode))?.pinned === true ? null : 'the read not held'), 4000);
      held = await rulesProbe(mode);
    }
  }
  const listed = await mode.locator('ul[aria-label="species at the cursor"] li').allTextContents().catch(() => [] as string[]);
  const fields = await mode.locator('dl[aria-label="surface fields at the cursor"] > div').allTextContents().catch(() => [] as string[]);
  await page.screenshot({ path: file });
  await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
  return { read: held !== null, file, pointer: at, probe: held, species: listed, fields, tried };
}

async function shoot(page: Page, file: string, wait: Wait, facts: Record<string, unknown>, id: string, waited: string): Promise<PictureResult> {
  await page.screenshot({ path: file });
  return { id, source: file, settled: wait.ok, settle: wait.ok ? `${waited} after ${wait.s} s` : `did not settle: ${wait.what}`, specks: null, facts };
}

/** The made yard's project: materials, the world, and the objects the screens show. */
async function makeYard(be: E2EBackend): Promise<Record<string, string>> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const store = createWorldStore(chunkGrid(32));
  flatGround(store, -YARD_HALF, YARD_HALF, -YARD_HALF, YARD_HALF, 6, 0);
  const hex = [...TEST_WORLD_ID].map((b) => b.toString(16).padStart(2, '0')).join('');
  writeVoxelWorld(join(be.projectDir, VOXEL_WORLDS_FOLDER, YARD), { worldId: hex, edge: 32, layout: 'stacked', footprint: 512 }, store);
  const mat = (materialId: string, name: string, color: string, id: number, use: 'construction' | 'terrain' | 'liquid'): Promise<unknown> => cmd('setMaterial', { material: { materialId, name, shader: 'standard', params: { color }, textures: {}, voxel: { id, use } } });
  await mat('mat-grass', 'Grass', '#4d7a3a', MAT.grass, 'terrain');
  await mat('mat-stone', 'Stone', '#a8a39a', MAT.stone, 'construction');
  await mat('mat-roof', 'Roof tile', '#9a3b2a', MAT.roofTile, 'construction');
  await mat('mat-brick', 'Brick', '#c0603a', MAT.brick, 'construction');
  await mat('mat-road', 'Road', '#8a8070', YARD_MAT.road, 'terrain');
  await mat('mat-water', 'Water', '#2a5fc0', YARD_MAT.water, 'liquid');
  const made = async (name: string, position: number[], components: Record<string, unknown> = {}): Promise<string> => String((await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name, transform: { position }, components }))['createdId']);
  const ids: Record<string, string> = {};
  ids['yard'] = await made('Yard', [0, 0, 0], { voxelWorld: { world: YARD } });
  // 10 × 8 m, two storeys of 3 m, a gable roof: a door and a window on its front, a window over the door.
  ids['house'] = await made('House', [4, 0, 4], {
    voxelStructure: {
      world: YARD,
      footprint: [{ id: 'main', points: [[0, 0], [20, 0], [20, 16], [0, 16]] }],
      storeys: 2,
      storeyHeight: 6,
      foundationDepth: 1,
      roof: { shape: 'gable', overhang: 1, axis: 'x' },
      materials: { wall: MAT.brick, floor: MAT.stone, roof: MAT.roofTile, foundation: MAT.stone, stair: MAT.stone },
      // On every side, so whichever two the view sees show a door or windows.
      openings: [
        { id: 'door-1', polygon: 'main', edge: 2, storey: 0, at: 4, width: 2, height: 4, sill: 0 },
        { id: 'window-1', polygon: 'main', edge: 2, storey: 0, at: 12, width: 3, height: 2, sill: 2 },
        { id: 'window-2', polygon: 'main', edge: 2, storey: 1, at: 8, width: 2, height: 2, sill: 2 },
        { id: 'window-3', polygon: 'main', edge: 0, storey: 1, at: 8, width: 2, height: 2, sill: 2 },
        { id: 'window-4', polygon: 'main', edge: 1, storey: 0, at: 6, width: 2, height: 2, sill: 2 },
        { id: 'window-5', polygon: 'main', edge: 3, storey: 1, at: 6, width: 2, height: 2, sill: 2 },
      ],
      stairs: [],
    },
  });
  // The hollow, 8 × 8 m and 2 m deep, in the yard's far corner; the lake fills it to a metre under the grass.
  const dug = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world: YARD, command: { v: 2, grid: 0, kind: 'fill', min: [-56, -4, 40], max: [-41, -1, 55], mode: 'dig' } } });
  if (dug['ok'] !== true) throw new Error(`the hollow: ${JSON.stringify(dug).slice(0, 300)}`);
  ids['lake'] = await made('Lake', [-24, -1, 24], { waterBody: { world: YARD, level: -1, material: YARD_MAT.water, reach: 256 } });
  // A bent lane across the yard's near side, half a metre under the grass: a road cut with a metre of air over it.
  ids['lane'] = await made('Lane', [0, 0, -20], { spline: { points: [{ at: [-16, -0.5, 0] }, { at: [0, -0.5, 6] }, { at: [16, -0.5, 0] }], width: 4, voxels: { kind: 'road', material: YARD_MAT.road, clear: 1 } } });
  // An object far off that draws nothing: selected before a picture whose subject is not a selection.
  ids['marker'] = await made('Marker', [400, 0, 0]);
  return ids;
}

/** The world mode's hill: its middle in the yard's open corner (cells; the ground's top is y = 0). */
const HILL = Object.freeze({ x: -28, z: -12 });

/**
 * The world mode's hill: raised with Add strokes of grass, evened with Smooth strokes and painted on its top, each
 * the command the mode's brush sends for such a stroke. Returns what was sent, the material painted (a variant of
 * Grass when the project took the instance, else the road's, with why) and the object the view is framed on.
 */
async function makeHill(be: E2EBackend): Promise<{ strokes: number; painted: string; variant: string; view: string | null }> {
  const refusal = (e: unknown): string => String(e).slice(0, 300);
  const variant = await mustCommand(be, 'setMaterial', { material: { materialId: 'mat-grass-dry', name: 'Dry grass', shader: 'standard', instanceOf: 'mat-grass', params: { color: '#b8a24a' }, textures: {}, voxel: { id: YARD_MAT.dryGrass } } }, { clientId: 'pictures' }).then(() => 'made', refusal);
  const painted = variant === 'made' ? { id: YARD_MAT.dryGrass, name: 'Dry grass (a variant of Grass)' } : { id: YARD_MAT.road, name: 'Road' };
  const base = { grid: 0, shape: 'sphere', soft: true } as const;
  const grass = { material: MAT.grass, role: VOXEL_ROLE.terrain, wetness: 0 };
  const row = (y: number, dxs: readonly number[], dz: number): [number, number, number][] => dxs.map((dx) => [HILL.x + dx, y, HILL.z + dz]);
  const strokes: VoxelStroke[] = [
    { ...base, kind: 'add', across: 17, voxel: grass, cells: [...row(0, [-6, -2, 2, 6], 0), ...row(0, [-2, 2], -4), ...row(0, [-2, 2], 4)] },
    { ...base, kind: 'add', across: 11, voxel: grass, cells: row(7, [-2, 0, 2], 0) },
    ...Array.from({ length: 6 }, (): VoxelStroke => ({ ...base, kind: 'smooth', across: 25, cells: [...row(4, [-8, -4, 0, 4, 8], 0), ...row(4, [-4, 0, 4], -6), ...row(4, [-4, 0, 4], 6)] })),
    { ...base, kind: 'paint', soft: false, across: 11, voxel: { material: painted.id, wetness: 0 }, cells: row(8, [-1, 1], 0) },
  ];
  for (const s of strokes) {
    const r = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world: YARD, command: voxelStrokeCommand(s) } });
    if (r['ok'] !== true) throw new Error(`the hill's ${s.kind} stroke: ${JSON.stringify(r).slice(0, 300)}`);
  }
  // A curve over the hill that draws nothing by itself: F frames a curve by its bounds, so the view fits the hill.
  const cx = HILL.x / 2;
  const cz = HILL.z / 2;
  const view = await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Hill view', transform: { position: [cx, 0, cz] }, components: { spline: { points: [{ at: [-9, 0, 0] }, { at: [0, 6, 0] }, { at: [9, 0, 0] }], width: 12 } } }, { clientId: 'pictures' }).then((r) => String(r['createdId']), () => null);
  return { strokes: strokes.length, painted: painted.name, variant, view };
}

interface BrushStamp {
  readonly navigate: boolean;
  readonly cursor: boolean;
  readonly stroke: { dabs: number } | null;
  readonly hover: { mine: boolean; at: [number, number] | null; cell: [number, number, number] } | null;
  readonly last: { stroke: string; dabs?: number; cells?: number; ok: boolean | null; error?: string; refused?: string } | null;
  /** The Fill rail's gesture (absent: a brush is armed). */
  readonly fill?: { readonly kind: string; readonly gesture: { seed: number[]; level: number } | null; readonly ring: boolean; readonly leaks: number[][]; readonly last: { fill: string; level?: number; ok: boolean | null; error?: string; leaks?: number; created?: string } | null; readonly arrows?: { arrows: number; at: number[] | null } };
}
const brushStamp = async (page: Page): Promise<BrushStamp | null> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-voxel-brush')) ?? 'null') as BrushStamp | null;

/**
 * One stroke with the real pointer on the world's ground: the pointer moved over the view until the brush is over
 * the world's own cells, pressed, dragged and released. What happened is told, never asserted: whether the tool
 * took the drag, what its command's answer was, and whether the view's world moved to a new revision.
 */
async function dragStroke(page: Page, beforeFile: string): Promise<Record<string, unknown>> {
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  const revision = async (): Promise<number | null> => (await sceneVoxels(page))?.states[YARD]?.revision ?? null;
  const before = await revision();
  let from: { x: number; y: number } | null = null;
  // The view's left half, under its middle: clear of the docked panels on its right edge.
  for (const [fx, fy] of [[0.36, 0.62], [0.3, 0.72], [0.22, 0.8], [0.4, 0.8], [0.3, 0.5], [0.5, 0.7]] as const) {
    const p = { x: Math.round(box.x + box.width * fx), y: Math.round(box.y + box.height * fy) };
    await page.mouse.move(p.x - 6, p.y);
    await page.mouse.move(p.x, p.y);
    const over = await until(page, async () => ((await brushStamp(page))?.hover?.mine === true ? null : 'the brush not over the world\'s ground'), 3000);
    if (over.ok) {
      from = p;
      break;
    }
  }
  if (from === null) return { dragged: false, why: 'no point of the view had the brush over the world\'s ground' };
  // The view as it is before the stroke, beside the picture (the raw folder): what the drag changed is seen by comparing.
  await page.screenshot({ path: beforeFile });
  await page.mouse.down();
  let dabs = 0;
  for (let i = 1; i <= 16; i++) {
    await page.mouse.move(from.x + i * 8, from.y);
    await page.waitForTimeout(40);
    dabs = Math.max(dabs, (await brushStamp(page))?.stroke?.dabs ?? 0);
  }
  await page.mouse.up();
  const answered = await until(page, async () => ((await brushStamp(page))?.last?.ok != null ? null : 'the stroke\'s command not answered'), 30_000);
  const last = (await brushStamp(page))?.last ?? null;
  const moved = await until(page, async () => ((await revision()) !== before ? null : 'the view\'s world still at the revision before the stroke'), 30_000);
  return { dragged: true, from, toX: from.x + 128, dabsWhileDragging: dabs, answered: answered.ok, last, revisionBefore: before, revisionAfter: await revision(), viewTookTheChange: moved.ok };
}

/**
 * The Fill rail's two hollows in the yard's open side (cells; the ground's top is y = 0), each 6 m square and 2 m
 * deep: one whole, one whose far bank is cut by a trench of the same depth running 14 m away, so a fill of it
 * passes an 8 m reach in the trench.
 */
const HOLLOW = Object.freeze({ x0: 36, x1: 47, whole: { z0: -24, z1: -13 }, breached: { z0: 0, z1: 11 }, trench: { x0: 41, x1: 42, z1: 40 }, floor: -5 });
const FILL_REACH_M = 8;

/** The hollows dug, a mist material made, and a curve over both that the view is framed on. */
async function makeHollows(be: E2EBackend): Promise<{ view: string | null }> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  await cmd('setMaterial', { material: { materialId: 'mat-mist', name: 'Mist', shader: 'standard', params: { color: '#dfe6ea' }, textures: {}, voxel: { id: YARD_MAT.mist, use: 'gas', gas: { color: '#dfe6ea' } } } });
  const dig = async (min: number[], max: number[]): Promise<void> => {
    const r = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world: YARD, command: { v: 2, grid: 0, kind: 'fill', min, max, mode: 'dig' } } });
    if (r['ok'] !== true) throw new Error(`a hollow: ${JSON.stringify(r).slice(0, 300)}`);
  };
  const h = HOLLOW;
  await dig([h.x0, h.floor + 1, h.whole.z0], [h.x1, -1, h.whole.z1]);
  await dig([h.x0, h.floor + 1, h.breached.z0], [h.x1, -1, h.breached.z1]);
  await dig([h.trench.x0, h.floor + 1, h.breached.z1 + 1], [h.trench.x1, -1, h.trench.z1]);
  const view = await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Hollows view', transform: { position: [21, 0, 0] }, components: { spline: { points: [{ at: [0, 0, -13] }, { at: [0, 4, 2] }, { at: [0, 0, 19] }], width: 10 } } }).then((r) => String(r['createdId']), () => null);
  return { view };
}

type ViewPoint = { x: number; y: number };

/**
 * Where the pointer is over each hollow's floor (`z0` … `z1`): the view's left three quarters (the docked panels are
 * on its right edge) scanned once, row by row, until every hollow has a point (a far hollow's floor shows as a strip
 * a few dozen pixels high behind its near bank, so the rows are close).
 */
async function floorPoints(page: Page, hollows: readonly { z0: number; z1: number }[]): Promise<(ViewPoint | null)[]> {
  const inFloor = (c: readonly number[], h: { z0: number; z1: number }): boolean => c[1] === HOLLOW.floor && c[0]! >= HOLLOW.x0 + 1 && c[0]! <= HOLLOW.x1 - 1 && c[2]! >= h.z0 + 1 && c[2]! <= h.z1 - 1;
  return pointsWhere(page, hollows.map((h) => (c: readonly number[]) => inFloor(c, h)));
}

/** Where the pointer is over a cell of the world each test takes (the view's left three quarters, scanned row by row until every test has a point). */
async function pointsWhere(page: Page, tests: readonly ((cell: readonly number[]) => boolean)[]): Promise<(ViewPoint | null)[]> {
  return (await pointsWhereAll(page, tests, 1)).map((ps) => ps[0] ?? null);
}

/** Up to `most` points a test, in the scan's order (row by row from the top), for a gesture that tries them in turn. */
async function pointsWhereAll(page: Page, tests: readonly ((cell: readonly number[]) => boolean)[], most: number): Promise<ViewPoint[][]> {
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  const found: ViewPoint[][] = tests.map(() => []);
  const open = (): boolean => found.some((ps) => ps.length < most);
  for (let fy = 0.2; fy <= 0.9 && open(); fy += 0.025) {
    for (let fx = 0.1; fx <= 0.76 && open(); fx += 0.025) {
      const p = { x: Math.round(box.x + box.width * fx), y: Math.round(box.y + box.height * fy) };
      await page.mouse.move(p.x, p.y);
      // The pick for this point answered (the tool publishes where its hover was picked).
      let hover: BrushStamp['hover'] = null;
      for (let k = 0; k < 20; k++) {
        hover = (await brushStamp(page))?.hover ?? null;
        if (hover?.at != null && Math.abs(hover.at[0] - p.x) <= 1 && Math.abs(hover.at[1] - p.y) <= 1) break;
        hover = null;
        await page.waitForTimeout(15);
      }
      if (hover?.mine !== true) continue;
      tests.forEach((t, i) => {
        if (found[i]!.length < most && t(hover!.cell)) found[i]!.push(p);
      });
    }
  }
  return found;
}

/**
 * One fill with the real pointer: moved onto a hollow's floor, pressed, dragged down until the level is `downM`
 * under where it began (0: no drag), and released. What happened is told, never asserted: where it clicked, the
 * level sent, the command's answer, the leaks marked.
 */
async function fillClick(page: Page, from: ViewPoint | null, downM: number): Promise<Record<string, unknown>> {
  if (from === null) return { clicked: false, why: 'no point of the view had the pointer over the hollow\'s floor' };
  await page.mouse.move(from.x - 3, from.y);
  await page.mouse.move(from.x, from.y);
  const over = await until(page, async () => {
    const at = (await brushStamp(page))?.hover?.at;
    return at != null && Math.abs(at[0] - from.x) <= 1 && Math.abs(at[1] - from.y) <= 1 ? null : 'the pick not answered';
  }, 3000);
  const floorCell = (await brushStamp(page))?.hover?.cell ?? null;
  // The answer of the fill before this one: this one's is the next that differs from it.
  const earlier = JSON.stringify((await brushStamp(page))?.fill?.last ?? null);
  await page.mouse.down();
  await until(page, async () => ((await brushStamp(page))?.fill?.gesture != null ? null : 'the press not taken'), 3000);
  const start = (await brushStamp(page))?.fill?.gesture?.level ?? null;
  let level = start;
  for (let dy = 4; downM > 0 && start !== null && level !== null && level > start - downM && dy <= 400; dy += 4) {
    await page.mouse.move(from.x, from.y + dy);
    await page.waitForTimeout(30);
    level = (await brushStamp(page))?.fill?.gesture?.level ?? level;
  }
  await page.mouse.up();
  const answered = await until(page, async () => {
    const last = (await brushStamp(page))?.fill?.last ?? null;
    return last !== null && last.ok != null && JSON.stringify(last) !== earlier ? null : 'the fill\'s command not answered';
  }, 30_000);
  const fill = (await brushStamp(page))?.fill ?? null;
  return { clicked: true, pickAnswered: over.ok, from, floorCell, levelAtPress: start, levelSent: level, answered: answered.ok, last: answered.ok ? (fill?.last ?? null) : null, leaksMarked: fill?.leaks ?? [] };
}

/**
 * One fog stroke with the real pointer on the Paint rail (the Mist picked, the fog brush's Fog tool): pressed on
 * `from`, dragged 96 px to the right, released: one gas brush command, its dabs the points, at the panel's
 * density and rim (soft to start), with no read of the view's cells. Told, never asserted.
 */
async function fogStroke(page: Page, mode: ReturnType<Page['getByRole']>, from: ViewPoint | null): Promise<Record<string, unknown>> {
  if (from === null) return { dragged: false, why: 'no point on a hollow\'s floor to start from' };
  await mode.getByRole('tab', { name: /Paint/ }).click();
  const mist = mode.getByRole('radio', { name: 'voxel material Mist', exact: true });
  const tile = mode.locator('button.tl-tool', { hasText: 'Fog' });
  const armed = await until(page, async () => {
    if ((await mist.getAttribute('aria-checked')) !== 'true') {
      await mist.click();
      return 'the Mist not picked';
    }
    if ((await tile.getAttribute('aria-pressed')) !== 'true') {
      await tile.click();
      return 'the fog brush not armed';
    }
    const stamp = await brushStamp(page);
    return stamp?.navigate === false && (stamp as { kind?: string }).kind === 'fog' && stamp.fill === undefined ? null : 'the fog brush not armed in the Scene view';
  }, 20_000);
  if (!armed.ok) return { dragged: false, why: armed.what };
  await page.mouse.move(from.x - 3, from.y);
  await page.mouse.move(from.x, from.y);
  await until(page, async () => ((await brushStamp(page))?.hover?.mine === true ? null : 'the brush not over the ground'), 3000);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(from.x + i * 8, from.y);
    await page.waitForTimeout(40);
  }
  await page.mouse.up();
  const answered = await until(page, async () => {
    const last = (await brushStamp(page))?.last ?? null;
    return last !== null && last.stroke === 'fog' && last.ok != null ? null : 'the fog stroke not answered';
  }, 30_000);
  return { dragged: true, from, toX: from.x + 96, answered: answered.ok, last: (await brushStamp(page))?.last ?? null };
}

/** A mode's tool tile by its label exactly (Fog is not Fog body). */
const toolTile = (mode: Locator, label: string): Locator => mode.locator('button.tl-tool').filter({ has: mode.page().locator('span', { hasText: new RegExp(`^${label}$`) }) });

/**
 * The fog body's hollow in the yard's open side (cells; the ground's top is y = 0): 6 m square and 2 m deep, clear
 * of the house, the hill, the lake and the Fill rail's hollows; the drag runs from its floor to the grass beyond.
 */
const FOG_HOLLOW = Object.freeze({ x0: -40, x1: -29, z0: 8, z1: 19, floor: -5, beyond: { x0: -22, x1: -18, z0: 25, z1: 29 } });
const FOG_BODY = Object.freeze({ heightM: 3, fadeM: 1.5, density: 10 });

/** The fog body's hollow dug, a mist material made if the project has none, and a curve over the box to be that the view is framed on. */
async function makeFogHollow(be: E2EBackend): Promise<{ view: string | null }> {
  // The Fill rail's screen may have made the mist already.
  await be.command({ op: 'setMaterial', projectId: be.projectId, args: { material: { materialId: 'mat-mist', name: 'Mist', shader: 'standard', params: { color: '#dfe6ea' }, textures: {}, voxel: { id: YARD_MAT.mist, use: 'gas', gas: { color: '#dfe6ea' } } } } });
  const h = FOG_HOLLOW;
  const r = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world: YARD, command: { v: 2, grid: 0, kind: 'fill', min: [h.x0, h.floor + 1, h.z0], max: [h.x1, -1, h.z1], mode: 'dig' } } });
  if (r['ok'] !== true) throw new Error(`the fog body's hollow: ${JSON.stringify(r).slice(0, 300)}`);
  const view = await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Fog view', transform: { position: [-14, 0, 9] }, components: { spline: { points: [{ at: [-8, 0, -5] }, { at: [0, 3, 0] }, { at: [8, 0, 5] }], width: 10 } } }, { clientId: 'pictures' }).then((x) => String(x['createdId']), () => null);
  return { view };
}

/**
 * The fog body laid with the real pointer on the Fill rail (the Mist picked, the Fog body tool, its height, density
 * and fade typed into the panel): pressed on the hollow's floor, dragged in steps to the grass beyond, released:
 * one createEntity. Told, never asserted: where it pressed and released, the answer, the object made.
 */
async function fogBodyDrag(page: Page, mode: Locator): Promise<Record<string, unknown>> {
  const rail = mode.getByRole('tab', { name: /Fill/ });
  const tile = toolTile(mode, 'Fog body');
  const mist = mode.getByRole('radio', { name: 'voxel material Mist', exact: true });
  const armed = await until(page, async () => {
    if ((await rail.getAttribute('aria-selected')) !== 'true') {
      await rail.click();
      return 'the Fill rail not shown';
    }
    if ((await tile.getAttribute('aria-pressed')) !== 'true') {
      await tile.click();
      return 'the Fog body tool not armed';
    }
    if ((await mist.getAttribute('aria-checked')) !== 'true') {
      await mist.click();
      return 'the Mist not picked';
    }
    const stamp = await brushStamp(page);
    return stamp?.navigate === false && stamp.fill?.kind === 'fogBody' ? null : 'the fog body not armed in the Scene view';
  }, 30_000);
  if (!armed.ok) return { dragged: false, why: armed.what };
  const typed: Record<string, string | null> = {};
  for (const [aria, v] of [['world fog body height', FOG_BODY.heightM], ['world fog body density', FOG_BODY.density], ['world fill fade', FOG_BODY.fadeM]] as const) {
    const field = mode.getByLabel(aria, { exact: true });
    await field.fill(String(v));
    await field.press('Enter');
    typed[aria] = await field.inputValue().catch(() => null);
  }
  const h = FOG_HOLLOW;
  const [from, to] = await pointsWhere(page, [
    (c) => c[1] === h.floor && c[0]! >= h.x0 + 1 && c[0]! <= h.x0 + 3 && c[2]! >= h.z0 + 1 && c[2]! <= h.z0 + 3,
    (c) => c[1] === -1 && c[0]! >= h.beyond.x0 && c[0]! <= h.beyond.x1 && c[2]! >= h.beyond.z0 && c[2]! <= h.beyond.z1,
  ]);
  if (from == null || to == null) return { dragged: false, typed, why: `no point of the view over the ${from == null ? 'hollow\'s floor corner' : 'grass beyond'}` };
  await page.mouse.move(from.x - 3, from.y);
  await page.mouse.move(from.x, from.y);
  await until(page, async () => ((await brushStamp(page))?.hover?.mine === true ? null : 'the pointer not over the world'), 3000);
  const pressCell = (await brushStamp(page))?.hover?.cell ?? null;
  await page.mouse.down();
  await until(page, async () => ((await brushStamp(page))?.fill?.gesture != null ? null : 'the press not taken'), 3000);
  for (let i = 1; i <= 16; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 16, from.y + ((to.y - from.y) * i) / 16);
    await page.waitForTimeout(40);
  }
  const releaseCell = (await brushStamp(page))?.hover?.cell ?? null;
  await page.mouse.up();
  const answered = await until(page, async () => {
    const last = (await brushStamp(page))?.fill?.last ?? null;
    return last !== null && last.fill === 'fogBody' && last.ok != null ? null : 'the fog body\'s createEntity not answered';
  }, 30_000);
  const last = ((await brushStamp(page))?.fill?.last ?? null) as Record<string, unknown> | null;
  return { dragged: true, typed, from, to, pressCell, releaseCell, answered: answered.ok, last, created: last?.['created'] ?? null };
}

async function editorOpen(page: Page, url: string): Promise<Wait> {
  await page.goto(url);
  return until(page, async () => ((await page.locator('.tl-statusbar').textContent()) ?? '').includes('connected') ? null : 'the editor not connected');
}

async function select(page: Page, id: string): Promise<void> {
  await page.locator(`.tl-hierarchy__list li[data-entity-id="${id}"]`).click();
}

/** Frames the selected object (F) and backs off `notches` wheel steps over the view's middle (negative: moves in). */
async function frame(page: Page, notches: number): Promise<void> {
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  await page.keyboard.press('f');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let k = 0; k < Math.abs(notches); k++) await page.mouse.wheel(0, notches < 0 ? -300 : 300);
}

/** The 3D starter's world (templates/starter-3d/tools/build-template.mts) and its player's id. */
const STARTER_WORLD = 'ground';
const STARTER_PLAYER = 'model-000001';

/** A Scene view world settled with no grid of its own: streamed, chunks drawn, no frame wanted. */
async function worldSettled(page: Page, world: string): Promise<string | null> {
  const v = await sceneVoxels(page);
  const st = v?.states[world];
  if (st === undefined) return `world ${world} not in the Scene view`;
  if (!st.settled) return `world ${world} streaming`;
  if ((v?.worlds[world]?.chunks ?? 0) === 0) return `no chunk of ${world} drawn`;
  if ((await page.locator('canvas.tl-viewport').getAttribute('data-frame-wanted')) !== '0') return 'the Scene view still drawing';
  return null;
}

/**
 * E14: a project just made from the 3D starter (a fresh backend of its own), opened in the editor as a user first
 * sees it: the player selected and framed, backed off until the whole square of grass with the Meadow grown on it
 * is in view.
 */
async function starterScreen(browser: Browser, id: string, file: string): Promise<PictureResult> {
  const be = await startBackend('pictures-starter', 'starter-3d');
  const context = await browser.newContext({ viewport: SCREEN_VIEWPORT, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 200))));
    page.on('pageerror', (e) => void errors.push(e.message.slice(0, 200)));
    const opened = await editorOpen(page, `${be.origin}/?project=${be.projectId}&renderer=webgpu#token=${be.token}`);
    if (!opened.ok) throw new Error(`the editor did not open: ${opened.what}`);
    await select(page, STARTER_PLAYER);
    await frame(page, 12);
    const w = await until(page, async () => {
      const c = await sceneCover(page);
      if ((c?.points ?? 0) === 0) return 'no cover in the Scene view';
      if ((c?.pending ?? 0) > 0) return 'cover sets waiting';
      return worldSettled(page, STARTER_WORLD);
    });
    const problems = (await fetch(`${be.origin}/api/v1/projects/${be.projectId}/problems`, { headers: { authorization: `Bearer ${be.token}`, origin: be.origin } }).then((r) => r.json()).catch(() => null)) as { problems?: unknown[] } | null;
    const hierarchy = await page.locator('.tl-hierarchy__list li').allTextContents().catch(() => [] as string[]);
    const facts = { screen: 'starter', backend: 'fresh backend, a project made from the 3D starter template', viewport: SCREEN_VIEWPORT, consoleErrors: errors.slice(0, 5), hierarchy, cover: await sceneCover(page), problems: problems?.problems ?? null, selected: 'Player' };
    return await shoot(page, file, w, facts, id, 'the editor open on the new project, the player framed, the Meadow grown on the grass, the Scene view settled');
  } finally {
    await context.close();
    await be.stop();
  }
}

/** The project holding the retired level systems (tests/fixtures/retired-systems, made by the engine's own commands) and its id. */
const RETIRED_FIXTURE = join(dirname(new URL(import.meta.url).pathname), '..', '..', 'tests', 'fixtures', 'retired-systems');
const RETIRED_PROJECT = 'retired-0001';

/**
 * E15: a copy of the retired-systems fixture opened in the editor, the Problems tab showing its
 * `retired-systems` lines. The copy replaces a fresh project of the same id while the backend is stopped, so the
 * backend opens it as it would open a user's project.
 */
async function retiredScreen(browser: Browser, id: string, file: string): Promise<PictureResult> {
  const be = await startBackend(RETIRED_PROJECT);
  const context = await browser.newContext({ viewport: SCREEN_VIEWPORT, deviceScaleFactor: 1 });
  try {
    await be.halt();
    rmSync(be.projectDir, { recursive: true, force: true });
    cpSync(RETIRED_FIXTURE, be.projectDir, { recursive: true });
    await be.restart();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 200))));
    page.on('pageerror', (e) => void errors.push(e.message.slice(0, 200)));
    const opened = await editorOpen(page, `${be.origin}/?project=${be.projectId}&renderer=webgpu#token=${be.token}`);
    if (!opened.ok) throw new Error(`the editor did not open: ${opened.what}`);
    await page.locator('.tl-dock--bottom > [role=tablist] [role=tab]', { hasText: 'Problems' }).click();
    const lines = page.locator('.tl-dock--bottom').getByText('removed with the voxel world');
    const w = await until(page, async () => ((await lines.count()) > 0 && (await lines.first().isVisible()) ? null : 'no retired-systems line in the Problems tab'), 30_000);
    const problems = (await fetch(`${be.origin}/api/v1/projects/${be.projectId}/problems`, { headers: { authorization: `Bearer ${be.token}`, origin: be.origin } }).then((r) => r.json()).catch(() => null)) as { problems?: { source?: string; message?: string }[] } | null;
    const retired = (problems?.problems ?? []).filter((p) => p.source === 'retired-systems').map((p) => String(p.message).slice(0, 120));
    const hierarchy = await page.locator('.tl-hierarchy__list li').allTextContents().catch(() => [] as string[]);
    const facts = { screen: 'retired', backend: 'fresh backend, a copy of tests/fixtures/retired-systems', viewport: SCREEN_VIEWPORT, consoleErrors: errors.slice(0, 5), hierarchy, retiredLines: retired.length, retired, linesShown: await lines.count() };
    return await shoot(page, file, w, facts, id, 'the editor open on the fixture, the Problems tab showing its retired-systems lines');
  } finally {
    await context.close();
    await be.stop();
  }
}

/** The authoring screens on a fresh backend's yard (the 3D starter's and the retired fixture's screens on backends of their own). */
export async function yardScreens(browser: Browser, want: readonly ScreenName[], idOf: (s: ScreenName) => string, files: (s: ScreenName) => string): Promise<Results> {
  const out: Results = new Map();
  if (want.includes('starter')) out.set('starter', await starterScreen(browser, idOf('starter'), files('starter')));
  if (want.includes('retired')) out.set('retired', await retiredScreen(browser, idOf('retired'), files('retired')));
  if (want.every((s) => s === 'starter' || s === 'retired')) return out;
  const be = await startBackend('pictures-yard');
  try {
    const ids = await makeYard(be);
    const errors: string[] = [];
    const url = `${be.origin}/?project=${be.projectId}&renderer=webgpu#token=${be.token}`;
    const facts = (screen: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ screen, backend: 'fresh backend, made yard (64 m of grass, a house, a lake, a lane)', viewport: SCREEN_VIEWPORT, consoleErrors: errors.slice(0, 5), ...extra });
    let context: BrowserContext | null = null;
    /**
     * The editor opened anew on the yard's project, in a browser context of its own: the opening view and nothing an
     * earlier screen left (F keeps the view's distance, so a screen framed after others stands as far off as they
     * backed away; a context also keeps the brush's settings and the panels' places).
     */
    const open = async (): Promise<Page> => {
      await context?.close();
      context = await browser.newContext({ viewport: SCREEN_VIEWPORT, deviceScaleFactor: 1 });
      const fresh = await context.newPage();
      errors.length = 0;
      fresh.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 200))));
      fresh.on('pageerror', (e) => void errors.push(e.message.slice(0, 200)));
      const opened = await editorOpen(fresh, url);
      if (!opened.ok) throw new Error(`the editor did not open: ${opened.what}`);
      return fresh;
    };
    // The first four screens share a page: each is framed from the one before, as they have been from phase to phase.
    let page = await open();
    if (want.includes('editor')) {
      // The lane framed (F frames a curve by its bounds; a world or structure object by its origin) and backed off to
      // see the yard, then the house selected: its gizmo over the overview.
      await select(page, ids['lane']!);
      await frame(page, 13);
      await select(page, ids['house']!);
      const w = await until(page, () => sceneSettled(page));
      out.set('editor', await shoot(page, files('editor'), w, facts('editor', { selected: 'House' }), idOf('editor'), 'the Scene view settled (the yard and the house grid, no frame wanted)'));
    }
    if (want.includes('structure')) {
      await select(page, ids['house']!);
      await frame(page, 2);
      await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit structure', exact: true }).click();
      const mode = page.getByRole('region', { name: 'edit mode', exact: true });
      const tile = mode.locator('button.tl-tool', { hasText: 'Shape' });
      const w = await until(page, async () => {
        if ((await mode.getAttribute('data-edit-mode')) !== 'structure') return 'structure mode not open';
        if ((await tile.getAttribute('aria-pressed')) !== 'true') {
          await tile.click();
          return 'the Shape tool not armed';
        }
        const stamp = JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-structure-tool')) ?? 'null') as { handles?: unknown[] } | null;
        if ((stamp?.handles?.length ?? 0) === 0) return 'no Shape handle on screen';
        return sceneSettled(page);
      });
      out.set('structure', await shoot(page, files('structure'), w, facts('structure', { tool: 'Shape' }), idOf('structure'), 'structure mode open, the Shape tool\'s handles on screen, the Scene view settled'));
      await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
    }
    if (want.includes('water')) {
      await select(page, ids['lake']!);
      await frame(page, 2);
      await select(page, ids['lake']!);
      const view = page.locator('canvas.tl-viewport');
      const w = await until(page, async () => {
        const grips = JSON.parse((await view.getAttribute('data-size-handles')) ?? '[]') as Array<{ component: string }>;
        if (!grips.some((g) => g.component === 'waterBody')) return 'no level handle on screen';
        if (Number((await page.locator('[data-tl-inspector]').getByLabel('water state').getAttribute('data-cells')) ?? '0') <= 0) return 'the Inspector shows no water held';
        return sceneSettled(page);
      });
      out.set('water', await shoot(page, files('water'), w, facts('water', { selected: 'Lake' }), idOf('water'), 'the lake selected, its level handle on screen and its water held, the Scene view settled'));
    }
    if (want.includes('spline')) {
      await select(page, ids['lane']!);
      await frame(page, 3);
      await select(page, ids['lane']!);
      const w = await until(page, async () => {
        if (Number((await page.locator('[data-tl-inspector]').getByLabel('spline voxels state').getAttribute('data-written')) ?? '0') <= 0) return 'the Inspector shows no road written';
        return sceneSettled(page);
      });
      out.set('spline', await shoot(page, files('spline'), w, facts('spline', { selected: 'Lane' }), idOf('spline'), 'the lane selected, its road written, the Scene view settled'));
    }
    if (want.includes('world-mode')) {
      // After the other screens: the hill is not part of their yard.
      // A page of its own: the view this screen frames starts from the editor's opening view, whatever was taken before.
      page = await open();
      const hill = await makeHill(be);
      // The view on the hill (the curve over it framed by its bounds; without it, the lane and back off).
      await select(page, hill.view ?? ids['lane']!);
      await frame(page, hill.view !== null ? 5 : 8);
      await select(page, ids['yard']!);
      await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
      const mode = page.getByRole('region', { name: 'edit mode', exact: true });
      const tile = mode.locator('button.tl-tool', { hasText: 'Add' });
      const armed = await until(page, async () => {
        if ((await mode.getAttribute('data-edit-mode')) !== 'world') return 'world mode not open';
        if ((await tile.getAttribute('aria-pressed')) !== 'true') {
          await tile.click();
          return 'the Add tool not armed';
        }
        if ((await brushStamp(page))?.navigate !== false) return 'the voxel brush not armed in the Scene view';
        return sceneSettled(page);
      });
      const drag = armed.ok ? await dragStroke(page, files('world-mode').replace(/\.png$/, '-before-drag.png')) : { dragged: false, why: 'the mode did not open' };
      // The pointer back on the ground where the stroke began: the cursor is in the picture.
      const at = drag['from'] as { x: number; y: number } | undefined;
      if (at !== undefined) {
        await page.mouse.move(at.x + 40, at.y);
        await page.mouse.move(at.x + 48, at.y);
      }
      const w = await until(page, async () => {
        if ((await brushStamp(page))?.cursor !== true) return 'the brush cursor not on the ground';
        return sceneSettled(page);
      });
      out.set('world-mode', await shoot(page, files('world-mode'), armed.ok ? w : armed, facts('world-mode', { tool: 'Add', hill, pointerDrag: drag }), idOf('world-mode'), 'world mode open, the Add tool armed, the brush cursor on the ground, the Scene view settled'));
      await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
    }
    if (want.includes('world-fill')) {
      // After the other screens: the hollows are not part of their yard.
      // A page of its own: the view this screen frames starts from the editor's opening view, whatever was taken before.
      page = await open();
      const hollows = await makeHollows(be);
      await select(page, hollows.view ?? ids['lane']!);
      await frame(page, hollows.view !== null ? 4 : 8);
      await select(page, ids['yard']!);
      await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
      const mode = page.getByRole('region', { name: 'edit mode', exact: true });
      const tile = toolTile(mode, 'Fog');
      const revision = async (): Promise<number | null> => (await sceneVoxels(page))?.states[YARD]?.revision ?? null;
      const armed = await until(page, async () => {
        if ((await mode.getAttribute('data-edit-mode')) !== 'world') return 'world mode not open';
        const rail = mode.getByRole('tab', { name: /Fill/ });
        if ((await rail.getAttribute('aria-selected')) !== 'true') {
          await rail.click();
          return 'the Fill rail not shown';
        }
        if ((await tile.getAttribute('aria-pressed')) !== 'true') {
          await tile.click();
          return 'the Fog tool not armed';
        }
        const stamp = await brushStamp(page);
        if (stamp?.navigate !== false || stamp.fill?.kind !== 'fog') return 'the fill not armed in the Scene view';
        return sceneSettled(page);
      });
      let reach: string | null = null;
      let whole: Record<string, unknown> = { clicked: false, why: 'the mode did not open' };
      let breached: Record<string, unknown> = whole;
      let fog: Record<string, unknown> = whole;
      const before = await revision();
      let afterFog: number | null = null;
      let afterWhole: number | null = null;
      if (armed.ok) {
        // An 8 m reach: the trench runs past it.
        const field = mode.getByLabel('world fill reach', { exact: true });
        await field.fill(String(FILL_REACH_M));
        await field.press('Enter');
        reach = await field.inputValue().catch(() => null);
        // The whole hollow: its level dragged half a metre down from the brim, so the fog stays under the grass.
        const [far, near] = await floorPoints(page, [HOLLOW.whole, HOLLOW.breached]);
        // First a stroke of the fog brush in the near hollow (the Paint rail), then back to the Fill rail.
        fog = await fogStroke(page, mode, near ?? null);
        await mode.getByRole('tab', { name: /Fill/ }).click();
        await until(page, async () => ((await brushStamp(page))?.fill?.kind === 'fog' ? null : 'the fill not armed again'), 20_000);
        if (fog['answered'] === true && (fog['last'] as { ok?: boolean } | null)?.ok === true) await until(page, async () => ((await revision()) !== before ? null : 'the view\'s world still at the revision before the fog stroke'), 30_000);
        afterFog = await revision();
        whole = await fillClick(page, far ?? null, 0.5);
        await until(page, async () => ((await revision()) !== afterFog ? null : 'the view\'s world still at the revision before the fill'), 30_000);
        afterWhole = await revision();
        // The breached one, to the same depth over its floor: the fog would run down the trench past the reach.
        breached = await fillClick(page, near ?? null, 0);
        // The pointer nudged where it clicked: the level ring is in the picture.
        const at = breached['from'] as { x: number; y: number } | undefined;
        if (at !== undefined) {
          await page.mouse.move(at.x + 3, at.y);
          await page.mouse.move(at.x, at.y);
        }
      }
      const w = await until(page, async () => {
        const stamp = await brushStamp(page);
        if (stamp?.fill?.ring !== true) return 'the level ring not on the ground';
        if ((stamp.fill.leaks.length ?? 0) === 0) return 'no leak marked';
        return sceneSettled(page);
      });
      const status = await page.locator('.tl-hints__text').first().textContent().catch(() => null);
      const gasDrawn = (await sceneVoxels(page))?.worlds[YARD]?.gas ?? null;
      // The fog view switched to Density for a second picture kept beside this one (the raw folder), then back.
      const density = armed.ok ? await densityView(page, mode, files('world-fill').replace(/\.png$/, '-density.png')) : { switched: false, why: 'the mode did not open' };
      out.set('world-fill', await shoot(page, files('world-fill'), armed.ok ? w : armed, facts('world-fill', { gasDrawn, densityView: density, tool: 'Fog', reachField: reach, fogBrushStroke: fog, wholeHollow: whole, breachedHollow: breached, revisionBefore: before, revisionAfterTheFogStroke: afterFog, revisionAfterTheFirstFill: afterWhole, revisionAtTheEnd: await revision(), status: status?.slice(0, 300) ?? null, note: 'the far hollow\'s fill and the fog brush\'s stroke in the near one are drawn as fog (gasDrawn: the Scene view\'s gas triangles); densityView: the same view with the fog view switched to Density, kept beside this picture' }), idOf('world-fill'), 'world mode\'s Fill rail open, the Fog tool armed, a leak marked, the level ring on the ground, the Scene view settled'));
      await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
    }
    if (want.includes('dressing-card')) {
      // Last on the yard: the kit and the meadow stay in its project.
      // A page of its own: the view this screen frames starts from the editor's opening view, whatever was taken before.
      page = await open();
      const meadow = await yardMeadow(be);
      // The lane from close by (F frames a curve by its bounds: the view looks at its middle, where cover is made
      // round): the meadow up to its verge, the gravel's own cover, the house's corner for the plants' scale.
      await select(page, ids['lane']!);
      await frame(page, -3);
      await select(page, ids['house']!);
      const grown = await coverGrown(page);
      const shown = await showGrassMaterial(page);
      const card = page.locator('[aria-label="dressing card"]');
      // The first species' fields opened (the grass: its placement and its conditions).
      const fields = card.getByRole('button', { name: 'species 1 fields', exact: true });
      if (shown.ok && (await fields.getAttribute('aria-expanded')) !== 'true') await fields.click();
      await card.scrollIntoViewIfNeeded().catch(() => undefined);
      const w = await until(page, async () => {
        if ((await card.getByLabel('species 1 density', { exact: true }).count()) === 0) return 'the species\' fields not open on the card';
        return sceneSettled(page);
      }, 30_000);
      const wait: Wait = !grown.ok ? grown : !shown.ok ? shown : w;
      const cover = await sceneCover(page);
      const users = await card.locator('[aria-label="dressing users"]').textContent().catch(() => null);
      const species = await card.locator('[data-species]').count().catch(() => 0);
      const shot = await shoot(page, files('dressing-card'), wait, facts('dressing-card', { meadow, cover, card: { dressing: await card.getAttribute('data-dressing').catch(() => null), species, users } }), idOf('dressing-card'), 'the Basic Kit added, the Meadow grown in the Scene view, the grass material\'s Dressing card open with its first species\' fields, the Scene view settled');
      out.set('dressing-card', shot);
      const f = shot.facts as Record<string, unknown>;
      f['cardDriven'] = shown.ok ? await driveCard(page).catch((e: unknown) => ({ driven: false, why: String(e).slice(0, 300) })) : { driven: false, why: 'the card was not shown' };
      f['rules'] = await rulesRead(page, ids['yard']!, files('dressing-card').replace(/\.png$/, '-rules.png')).catch((e: unknown) => ({ read: false, why: String(e).slice(0, 300) }));
    }
    if (want.includes('fog-body')) out.set('fog-body', await fogBodyScreen(await open(), be, ids, idOf('fog-body'), files('fog-body'), facts));
    if (want.includes('large-plants')) out.set('large-plants', await largePlantsScreen(await open(), be, want.includes('dressing-card'), idOf('large-plants'), files('large-plants'), facts));
    if (want.includes('impostor-handover')) {
      // On the stand the large plants' screen grew (grown here when it was not taken).
      const grow = want.includes('large-plants') ? async (): Promise<Record<string, unknown>> => ({ stand: 'grown before' }) : async (): Promise<Record<string, unknown>> => (await growStand(be, want.includes('dressing-card'))) as unknown as Record<string, unknown>;
      out.set('impostor-handover', await impostorHandoverScreen(await open(), be, { until, settled: sceneSettled, select, shoot, grow, plants: () => yardPlants(be), facts }, idOf('impostor-handover'), files('impostor-handover')));
    }
    if (want.includes('cutaway')) out.set('cutaway', await cutawayScreen(await open(), be, ids, idOf('cutaway'), files('cutaway'), facts));
    if (SEE_THROUGH_SCREENS.some((n) => want.includes(n))) for (const [n, r] of await seeThroughScreens(await open(), be, ids, want, idOf, files, facts)) out.set(n, r);
    if (want.includes('fluid-card')) out.set('fluid-card', await fluidCardScreen(await open(), ids, idOf('fluid-card'), files('fluid-card'), facts));
    if (want.includes('flow-rail')) out.set('flow-rail', await flowRailScreen(await open(), be, ids, idOf('flow-rail'), files('flow-rail'), facts));
    // Last: the kit stays on the yard's house.
    if (want.includes('kit-material')) out.set('kit-material', await kitMaterialScreen(await open(), be, ids, idOf('kit-material'), files('kit-material'), facts));
    // The kit's looks after it (each changed for its picture and set back): glowing, and the dressed materials charred.
    for (const n of ['kit-glow', 'kit-burnt'] as const) if (want.includes(n)) out.set(n, await kitLookScreen(open, be, ids, n === 'kit-glow' ? 'glow' : 'burnt', idOf(n), files(n), facts));
    // After it: the wainscot wall and its seam kit stay in the yard (on materials of their own, never the house's).
    if (want.includes('kit-seams')) out.set('kit-seams', await kitSeamsScreen(await open(), be, ids, idOf('kit-seams'), files('kit-seams'), facts));
    // Last: its turned house stays in the yard's south-west corner.
    if (want.includes('fog-body-house')) out.set('fog-body-house', await fogBodyHouseScreen(await open(), be, idOf('fog-body-house'), files('fog-body-house'), facts));
    await (context as BrowserContext | null)?.close();
  } finally {
    await be.stop();
  }
  return out;
}

/**
 * The kit textured by a project material on the yard's house (kit-material-screen.ts makes it): the house framed
 * close, the view waiting until the kit's material has loaded its sheet and the Scene view settled.
 */
async function kitMaterialScreen(page: Page, be: E2EBackend, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const made = await makeBenchKitMaterial(be);
  await select(page, ids['house']!);
  await frame(page, 3);
  await select(page, ids['marker']!);
  const key = `material:${BENCH_KIT_MATERIAL.material}`;
  const w = await until(page, async () => {
    const kits = ((await sceneVoxels(page)) as unknown as { kits?: Record<string, string> } | null)?.kits;
    const state = kits?.[key];
    if (state === undefined) return 'the kit\'s material not read by the Scene view';
    if (!state.startsWith('ready, sheet')) return `the kit's material ${state}`;
    return sceneSettled(page);
  });
  const kits = ((await sceneVoxels(page)) as unknown as { kits?: Record<string, string> } | null)?.kits ?? null;
  return shoot(page, file, w, facts('kit-material', { made, kits }), id, 'the kit\'s material loaded with its sheet, the Scene view settled');
}

/**
 * A kit look on the yard's house (E22's view): the kit's material glowing, or the dressed materials charred
 * (`benchKitLook`), taken once the Scene view settled with the kit's material loaded, then set back. The change is
 * made before the editor opens: a Scene view draws a kit's pieces with the look they were built with until their
 * chunks are derived again.
 */
async function kitLookScreen(open: () => Promise<Page>, be: E2EBackend, ids: Record<string, string>, look: BenchKitLook, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const name = look === 'glow' ? 'kit-glow' : 'kit-burnt';
  const changed = await benchKitLook(be, look);
  try {
    const page = await open();
    await select(page, ids['house']!);
    await frame(page, 3);
    await select(page, ids['marker']!);
    const key = `material:${BENCH_KIT_MATERIAL.material}`;
    const w = await until(page, async () => {
      const state = ((await sceneVoxels(page)) as unknown as { kits?: Record<string, string> } | null)?.kits?.[key];
      if (state === undefined || !state.startsWith('ready, sheet')) return `the kit's material ${state ?? 'not read by the Scene view'}`;
      return sceneSettled(page);
    });
    return await shoot(page, file, w, facts(name, { changed: changed.facts }), id, 'the kit\'s material loaded with its sheet, the Scene view settled');
  } finally {
    await changed.restore();
  }
}

/**
 * Material seams on the yard's wainscot wall (kit-seam-screen.ts lays it): an object made at the wall's middle is
 * framed, then the far marker selected (no gizmo on the wall), the view waiting until the Scene view settled.
 */
async function kitSeamsScreen(page: Page, be: E2EBackend, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const made = await makeBenchSeams(be, YARD);
  const at = String((await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Wainscot', transform: { position: made.middle } }, { clientId: 'pictures' }))['createdId']);
  await page.locator(`.tl-hierarchy__list li[data-entity-id="${at}"]`).waitFor({ timeout: 30_000 }).catch(() => undefined);
  await select(page, at);
  // Moved in from where F puts the view: the rails are a few centimetres across.
  await frame(page, -3);
  await select(page, ids['marker']!);
  const w = await until(page, async () => sceneSettled(page));
  return shoot(page, file, w, facts('kit-seams', { made: made.facts }), id, 'the seam kit\'s wall in view, the Scene view settled');
}

/** The yard's lake (metres): the middle of its hollow at its surface, and the hollow's west and east ends on it. */
const LAKE = Object.freeze({ middle: [-24, -1, 24] as const, west: [-27.5, -1, 24.25] as const, east: [-20.5, -1, 24.25] as const });

/**
 * The Fluid card's screen: the lake framed, its water material shown in the Inspector, the Lake preset applied with
 * the real pointer (the picker and Apply), the Waves group opened beside Look.
 */
async function fluidCardScreen(page: Page, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  await select(page, ids['lake']!);
  await frame(page, 1);
  await select(page, ids['marker']!);
  await page.locator('.tl-dock--bottom > [role=tablist] [role=tab]', { hasText: 'Project' }).click().catch(() => undefined);
  await page.getByLabel('search the project', { exact: true }).fill('t:material Water');
  const tile = page.locator('li[data-item-kind="material"][data-item-id="mat-water"]');
  const card = page.locator('[aria-label="fluid card"]');
  const shown = await until(page, async () => {
    if ((await card.count()) > 0) return null;
    if ((await tile.count()) === 0) return 'the water material not listed in the Project window';
    await tile.first().click();
    return 'the material\'s Inspector not showing its Fluid card';
  }, 30_000);
  let applied: Record<string, unknown> = { applied: false, why: shown.ok ? 'not tried' : shown.what };
  if (shown.ok) {
    await card.getByLabel('fluid preset', { exact: true }).selectOption('lake');
    await card.getByRole('button', { name: 'apply the fluid preset', exact: true }).click();
    const took = await until(page, async () => ((await card.getAttribute('data-preset')) === 'lake' ? null : 'the preset not on the record yet'), 30_000);
    const waves = card.getByRole('button', { name: 'fluid waves', exact: true });
    if ((await waves.getAttribute('aria-expanded')) !== 'true') await waves.click();
    applied = { applied: took.ok, fieldsSet: await card.locator('[data-fluid-field][data-set="1"]').count(), fieldsShown: await card.locator('[data-fluid-field]').count() };
  }
  // The card's top (its preset and look) at the Inspector's top.
  await card.evaluate((el) => el.scrollIntoView({ block: 'start' })).catch(() => undefined);
  const w = await until(page, async () => ((await card.count()) === 0 ? 'the Fluid card not shown' : sceneSettled(page)), 60_000);
  const wait: Wait = !shown.ok ? shown : w;
  const drawn = (await sceneVoxels(page))?.worlds[YARD] ?? null;
  return shoot(page, file, wait, facts('fluid-card', { card: applied, liquidDrawn: drawn === null ? null : { chunks: drawn.chunks } }), id, 'the water material\'s Fluid card shown after the Lake preset was applied, the Scene view settled but for the moving fluid');
}

/**
 * The Flow rail's screen: the world mode opened on the lake, the Flow rail's Guide tool, a guide dragged with the real
 * pointer across the water west to east, then the pointer over the water until the arrows round it are drawn.
 */
async function flowRailScreen(page: Page, be: E2EBackend, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  await select(page, ids['lake']!);
  await frame(page, 1);
  await select(page, ids['yard']!);
  await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
  const mode = page.getByRole('region', { name: 'edit mode', exact: true });
  const armed = await until(page, async () => {
    if ((await mode.getAttribute('data-edit-mode')) !== 'world') return 'world mode not open';
    const rail = mode.getByRole('tab', { name: /Flow/ });
    if ((await rail.getAttribute('aria-selected')) !== 'true') {
      await rail.click();
      return 'the Flow rail not shown';
    }
    const tile = toolTile(mode, 'Guide');
    if ((await tile.getAttribute('aria-pressed')) !== 'true') {
      await tile.click();
      return 'the Guide tool not armed';
    }
    const stamp = await brushStamp(page);
    return stamp?.navigate === false && stamp.fill?.kind === 'flow' ? sceneSettled(page) : 'the Guide tool not armed in the Scene view';
  });
  let drag: Record<string, unknown> = { dragged: false, why: armed.ok ? 'not tried' : armed.what };
  let stored: unknown = null;
  if (armed.ok) {
    const from = await worldPx(page, LAKE.west);
    const to = await worldPx(page, LAKE.east);
    if (from === null || to === null) drag = { dragged: false, why: 'the lake\'s ends not on screen' };
    else {
      await page.mouse.move(from.x - 3, from.y);
      await page.mouse.move(from.x, from.y);
      await until(page, async () => ((await brushStamp(page))?.hover?.mine === true ? null : 'the pointer not over the world'), 3000);
      await page.mouse.down();
      for (let i = 1; i <= 16; i++) {
        await page.mouse.move(from.x + ((to.x - from.x) * i) / 16, from.y + ((to.y - from.y) * i) / 16);
        await page.waitForTimeout(40);
      }
      await page.mouse.up();
      const answered = await until(page, async () => {
        const last = (await brushStamp(page))?.fill?.last ?? null;
        return last !== null && last.fill === 'flow' && last.ok != null ? null : 'the guide\'s createEntity not answered';
      }, 30_000);
      const last = (await brushStamp(page))?.fill?.last ?? null;
      drag = { dragged: true, from, to, answered: answered.ok, last };
      const created = typeof last?.created === 'string' ? last.created : null;
      if (created !== null) stored = ((await be.command({ op: 'queryEntity', projectId: be.projectId, args: { entityId: created } }))['entity'] as { components?: Record<string, unknown> } | undefined)?.components?.['spline'] ?? null;
    }
  }
  // The pointer over the water, moved two and a half metres back and forth until the arrows round it are drawn (each
  // move far enough asks the view's worker again; the guide reaches it with the scene).
  const middle = await worldPx(page, LAKE.middle);
  const aside = await worldPx(page, [LAKE.middle[0] + 2.5, LAKE.middle[1], LAKE.middle[2]]);
  let flip = false;
  const w = await until(page, async () => {
    if (middle === null || aside === null) return 'the lake not on screen';
    // Once drawn the pointer stays (a move draws a frame: the view would never settle).
    if (((await brushStamp(page))?.fill?.arrows?.arrows ?? 0) > 0) return sceneSettled(page);
    const p = flip ? aside : middle;
    flip = !flip;
    await page.mouse.move(p.x, p.y);
    return 'no flow arrow drawn round the pointer';
  }, 60_000);
  const status = await page.locator('.tl-hints__text').first().textContent().catch(() => null);
  const wait: Wait = !armed.ok ? armed : w;
  return shoot(page, file, wait, facts('flow-rail', { guide: drag, stored, arrows: (await brushStamp(page))?.fill?.arrows ?? null, status: status?.slice(0, 300) ?? null }), id, 'the Flow rail open, a guide laid by a real drag across the lake, arrows drawn round the pointer, the Scene view settled but for the moving fluid');
}

/**
 * The fog body's screen, after the yard's others on a page of its own: the box laid by a real drag on the Fill rail
 * from a hollow's floor to the grass beyond, the mode closed, the body selected: its fog in the view (thinning toward
 * the box's sides and top) and the Inspector's fog body section beside it.
 */
async function fogBodyScreen(page: Page, be: E2EBackend, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const revision = async (): Promise<number | null> => (await sceneVoxels(page))?.states[YARD]?.revision ?? null;
  const made = await makeFogHollow(be);
  await select(page, made.view ?? ids['lane']!);
  await frame(page, made.view !== null ? 3 : 8);
  await select(page, ids['yard']!);
  await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
  const mode = page.getByRole('region', { name: 'edit mode', exact: true });
  const opened = await until(page, async () => ((await mode.getAttribute('data-edit-mode')) === 'world' ? sceneSettled(page) : 'world mode not open'));
  const before = await revision();
  const drag = opened.ok ? await fogBodyDrag(page, mode) : { dragged: false, why: opened.what };
  if (drag['answered'] === true) await until(page, async () => ((await revision()) !== before ? null : 'the view\'s world still at the revision before the fog body'), 30_000);
  // The fog view switched to Density for a second picture kept beside this one (the raw folder): where the march finds the body's gas.
  const density = opened.ok ? await densityView(page, mode, file.replace(/\.png$/, '-density.png')) : { switched: false, why: 'the mode did not open' };
  await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
  const created = typeof drag['created'] === 'string' ? drag['created'] : null;
  if (created !== null) await select(page, created);
  const section = page.locator('[aria-label="fog body settings"]');
  await section.scrollIntoViewIfNeeded().catch(() => undefined);
  const w = await until(page, async () => ((await section.count()) === 0 ? 'the fog body section not in the Inspector' : sceneSettled(page)));
  const stored = created === null ? null : ((await be.command({ op: 'queryEntity', projectId: be.projectId, args: { entityId: created } }))['entity'] as { components?: Record<string, unknown> } | undefined)?.components ?? null;
  const gasDrawn = (await sceneVoxels(page))?.worlds[YARD]?.gas ?? null;
  const wait: Wait = !opened.ok ? opened : w;
  return shoot(page, file, wait, facts('fog-body', { fogBody: drag, densityView: density, stored: stored === null ? null : { transform: stored['transform'] ?? null, fogBody: stored['fogBody'] ?? null }, gasDrawn, revisionBefore: before, revisionAfter: await revision() }), id, 'the fog body laid by a drag on the Fill rail, the mode closed, the body selected with its Inspector section, the Scene view settled');
}

/** E32's house: 8 × 6 m, one storey, turned 30° about up, on open grass in the yard's south-west corner; its room's middle (its frame's metres) and the fog body standing there. */
const TURNED_HOUSE = Object.freeze({ position: [-27, 0, -25] as const, yawDeg: 30, room: [4, 0, 3] as const, fog: { size: [4, 2, 3], density: 12, fade: 0.5 } });

/**
 * A fog body in a turned house (E32): the house made turned 30°, the Mist made if the project has none, a fog body
 * made as a root object standing in its room (so it writes the house's grid), selected and framed: its outline (the
 * cells it writes, on the house's axes) and the Inspector's lattice line. Told: the line's text, the stored places.
 */
async function fogBodyHouseScreen(page: Page, be: E2EBackend, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  await cmd('setMaterial', { material: { materialId: 'mat-mist', name: 'Mist', shader: 'standard', params: { color: '#dfe6ea' }, textures: {}, voxel: { id: YARD_MAT.mist, use: 'gas', gas: { color: '#dfe6ea' } } } }).catch(() => undefined);
  const h = TURNED_HOUSE;
  const half = (h.yawDeg * Math.PI) / 360;
  const house = String((await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Turned house', transform: { position: [...h.position], rotation: [0, Math.sin(half), 0, Math.cos(half)] }, components: { voxelStructure: { world: YARD, footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }], storeys: 1, storeyHeight: 6, foundationDepth: 1, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: MAT.brick, floor: MAT.stone, roof: MAT.roofTile, foundation: MAT.stone, stair: MAT.stone }, openings: [{ id: 'door-1', polygon: 'main', edge: 0, storey: 0, at: 6, width: 3, height: 4, sill: 0 }], stairs: [] } } }))['createdId']);
  // The room's middle in the world: the house's frame turned by its yaw about up, then moved to its place.
  const a = (h.yawDeg * Math.PI) / 180;
  const at = [h.position[0] + Math.cos(a) * h.room[0] + Math.sin(a) * h.room[2], h.position[1] + h.room[1], h.position[2] - Math.sin(a) * h.room[0] + Math.cos(a) * h.room[2]];
  const body = String((await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Room fog', transform: { position: at }, components: { fogBody: { world: YARD, size: [...h.fog.size], material: YARD_MAT.mist, density: h.fog.density, fade: h.fog.fade } } }))['createdId']);
  await select(page, body);
  await frame(page, 5);
  // The pointer off the gizmo (framing leaves it over the view's middle, where the move gizmo's hover draws its lines).
  const view = (await page.locator('canvas.tl-viewport').boundingBox())!;
  await page.mouse.move(view.x + view.width - 20, view.y + view.height - 20);
  const section = page.locator('[aria-label="fog body settings"]');
  await section.scrollIntoViewIfNeeded().catch(() => undefined);
  const line = section.locator('[aria-label="fog body lattice"]');
  const w = await until(page, async () => ((await line.count()) === 0 ? 'the lattice line not in the fog body section' : sceneSettled(page)));
  const lattice = { writes: await line.textContent().catch(() => null), follows: await section.locator('[aria-label="fog body follows"]').textContent().catch(() => null) };
  const stored = async (entityId: string): Promise<unknown> => ((await be.command({ op: 'queryEntity', projectId: be.projectId, args: { entityId } }))['entity'] as { components?: Record<string, unknown> } | undefined)?.components?.['transform'] ?? null;
  return shoot(page, file, w, facts('fog-body-house', { house: { id: house, transform: await stored(house) }, body: { id: body, transform: await stored(body), fogBody: h.fog }, lattice }), id, 'a fog body made in a house turned 30° (commands), selected and framed, the Inspector\'s fog body section showing its lattice line, the Scene view settled');
}

/** The stand's patch of the yard (cells; the ground's top row is y = -1): open grass north of the house, clear of the hollows. */
const STAND = Object.freeze({ x0: 0, x1: 31, z0: 30, z1: 57 });

type RoutePlant = { at: number[]; dressing: string; species: number };
type RouteTile = { tile: number[]; plants: RoutePlant[]; ids?: string[]; erased?: { id: string }[] };

/** The yard's plants as the editor's route answers them: each with its name. */
async function yardPlants(be: E2EBackend): Promise<Array<RoutePlant & { id: string }>> {
  const r = await fetch(`${be.origin}/api/v1/projects/${be.projectId}/voxels/${YARD}/plants`, { headers: { authorization: `Bearer ${be.token}` } });
  const j = (await r.json().catch(() => ({}))) as { tiles?: RouteTile[] };
  return (j.tiles ?? []).flatMap((t) => t.plants.map((q, i) => ({ ...q, id: t.ids?.[i] ?? '' })));
}

/**
 * The stand the large plants' screens frame: the Basic Kit's Woodland named by a ground material and the stand's patch
 * of the yard painted with it (the commands the editor sends), so the large set grows trees, bushes and a rock there;
 * a group in its middle to frame. The kit is added unless an earlier screen did.
 */
async function growStand(be: E2EBackend, kitAdded: boolean): Promise<{ kit: string; painted: Record<string, unknown>; view: string | null }> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const kit = kitAdded ? 'added before' : await yardMeadow(be).then(() => 'added here', (e: unknown) => `not added: ${String(e).slice(0, 200)}`);
  await cmd('setMaterial', { material: { materialId: 'mat-woodland', name: 'Woodland ground', shader: 'standard', params: { color: '#4a6e33' }, textures: {}, voxel: { id: YARD_MAT.woodland, use: 'terrain', dressing: 'basic-woodland' } } });
  const painted = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world: YARD, command: { v: 3, grid: 0, kind: 'fill', min: [STAND.x0, -1, STAND.z0], max: [STAND.x1, -1, STAND.z1], mode: 'paint', voxel: { material: YARD_MAT.woodland, wetness: 0 } } } });
  const view = await cmd('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Stand view', transform: { position: [((STAND.x0 + STAND.x1) / 4), 0, ((STAND.z0 + STAND.z1) / 4)] } }).then((x) => String(x['createdId']), () => null);
  return { kit, painted, view };
}

/**
 * The large plants' screen, after the yard's others on a page of its own: the Basic Kit's Woodland named by a ground
 * material and a patch of the yard painted with it (the commands the editor sends), so the large set grows a stand
 * there; the view framed on it and the material's Dressing card beside it with its tree species open. After the
 * picture, with the real pointer on the world mode's Plants rail: one plant picked and deleted (the Delete key), one
 * pressed and dragged a few metres over the ground; kept in the raw folder. What each did is told, never asserted.
 */
async function largePlantsScreen(page: Page, be: E2EBackend, kitAdded: boolean, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const { kit, painted, view } = await growStand(be, kitAdded);
  const grown = await yardPlants(be);
  if (view !== null) {
    await select(page, view);
    await frame(page, 3);
  }
  await page.locator('.tl-dock--bottom > [role=tablist] [role=tab]', { hasText: 'Project' }).click().catch(() => undefined);
  await page.getByLabel('search the project', { exact: true }).fill('t:material Woodland');
  const tile = page.locator('li[data-item-kind="material"][data-item-id="mat-woodland"]');
  const card = page.locator('[aria-label="dressing card"]');
  const shown = await until(page, async () => {
    if ((await card.count()) === 0) {
      if ((await tile.count()) === 0) return 'the woodland material not listed in the Project window';
      await tile.first().click();
      return 'the material\'s Inspector not showing its Dressing card';
    }
    return (await card.getAttribute('data-dressing')) === 'basic-woodland' ? null : 'the card not on the Woodland';
  }, 30_000);
  // The tree's entry opened: its class (large), density, spacing to 100 m, size range and conditions.
  const fields = card.getByRole('button', { name: 'species 2 fields', exact: true });
  if (shown.ok && (await fields.getAttribute('aria-expanded').catch(() => null)) !== 'true') await fields.click().catch(() => undefined);
  await card.scrollIntoViewIfNeeded().catch(() => undefined);
  const w = await until(page, async () => ((await card.getByLabel('species 2 class', { exact: true }).count()) === 0 ? 'the tree\'s fields not open on the card' : sceneSettled(page)), 60_000);
  const wait: Wait = !shown.ok ? shown : w;
  const shot = await shoot(page, file, wait, facts('large-plants', { kit, paint: { ok: painted['ok'] ?? null, cells: (STAND.x1 - STAND.x0 + 1) * (STAND.z1 - STAND.z0 + 1) }, plants: grown.map((q) => ({ id: q.id, species: q.species, at: q.at })), card: { dressing: await card.getAttribute('data-dressing').catch(() => null), species: await card.locator('[data-species]').count().catch(() => 0) } }), id, 'the Woodland grown on the painted patch, the Dressing card open on its tree species, the Scene view settled');
  const f = shot.facts as Record<string, unknown>;
  f['plantsRail'] = await plantsRail(page, be, grown, file.replace(/\.png$/, '-edited.png')).catch((e: unknown) => ({ driven: false, why: String(e).slice(0, 300) }));
  return shot;
}

/** What the Plants rail's gesture publishes on the view (`data-voxel-brush`'s `plants`). */
const plantsStamp = async (page: Page): Promise<{ picked: { id: string; erased: boolean; moved: boolean; at: number[] } | null; dragging: number[] | null } | null> => ((await brushStamp(page)) as unknown as { plants?: { picked: { id: string; erased: boolean; moved: boolean; at: number[] } | null; dragging: number[] | null } } | null)?.plants ?? null;

/**
 * The world mode's Plants rail with the real pointer on the stand: the Pick tool armed, one plant found under the
 * pointer (the pick meets its trunk's cells or the ground under its crown), clicked and deleted with the Delete key;
 * another pressed and dragged a few metres over the ground and released. A picture after both, into `file`.
 */
async function plantsRail(page: Page, be: E2EBackend, grown: Array<RoutePlant & { id: string }>, file: string): Promise<Record<string, unknown>> {
  if (grown.length < 2) return { driven: false, why: `${grown.length} plants grown: two are needed` };
  await page.locator('.tl-hierarchy__list li', { hasText: 'Yard' }).first().click();
  await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit world', exact: true }).click();
  const mode = page.getByRole('region', { name: 'edit mode', exact: true });
  const rail = mode.getByRole('tab', { name: /Plants/ });
  const pick = toolTile(mode, 'Pick');
  const armed = await until(page, async () => {
    if ((await mode.getAttribute('data-edit-mode')) !== 'world') return 'world mode not open';
    if ((await rail.getAttribute('aria-selected')) !== 'true') {
      await rail.click();
      return 'the Plants rail not shown';
    }
    if ((await pick.getAttribute('aria-pressed')) !== 'true') {
      await pick.click();
      return 'the Pick tool not armed';
    }
    return (await brushStamp(page))?.navigate === false ? sceneSettled(page) : 'the plants gesture not armed in the Scene view';
  }, 30_000);
  if (!armed.ok) return { driven: false, why: armed.what };
  const cell = (q: RoutePlant): [number, number] => [Math.floor(q.at[0]! / 0.5), Math.floor(q.at[2]! / 0.5)];
  const near = (c: readonly number[], q: RoutePlant, r: number): boolean => Math.max(Math.abs(c[0]! - cell(q)[0]), Math.abs(c[2]! - cell(q)[1])) <= r;
  // Two plants, the nearest the view's middle first; the second's new place 3 to 5 m off it on open ground of the patch.
  // The scan finds points by the solid pick, which passes a trunk the plants' pick meets: a point over the ground by
  // one plant can be over another's trunk in front of it. So each plant's points are pressed in turn until the press
  // takes that plant (one let go with Esc otherwise); the scan's first point alone picked whichever tree stood in front.
  const [a, b] = grown;
  const [pas, pbs, tos] = await pointsWhereAll(page, [
    (c) => near(c, a!, 2),
    (c) => near(c, b!, 2),
    (c) => c[1] === -1 && !near(c, b!, 5) && near(c, b!, 10) && c[0]! >= STAND.x0 && c[0]! <= STAND.x1 && c[2]! >= STAND.z0 && c[2]! <= STAND.z1,
  ], 4);
  const to = tos![0] ?? null;
  // Esc only while a plant is picked: with none it would close the mode.
  const letGo = async (): Promise<void> => {
    if ((await plantsStamp(page))?.picked != null) await page.keyboard.press('Escape');
  };
  // Pressed at each point until the press takes `want` (held when `hold`, else released); the tries told.
  const pressOn = async (points: readonly ViewPoint[], want: string, hold: boolean): Promise<{ at: ViewPoint | null; tries: string[] }> => {
    const tries: string[] = [];
    for (const p of points) {
      await page.mouse.move(p.x - 3, p.y);
      await page.mouse.move(p.x, p.y);
      await until(page, async () => ((await brushStamp(page))?.hover?.mine === true ? null : 'the pointer not over the world'), 3000);
      await page.mouse.down();
      const took = await until(page, async () => ((await plantsStamp(page))?.picked != null ? null : 'no plant picked'), 4000);
      const id = took.ok ? ((await plantsStamp(page))?.picked?.id ?? '') : '';
      tries.push(id === '' ? 'none' : id);
      if (id === want) {
        if (!hold) await page.mouse.up();
        return { at: p, tries };
      }
      await page.mouse.up();
      await letGo();
    }
    return { at: null, tries };
  };
  const out: Record<string, unknown> = { first: a!.id, second: b!.id, points: { first: pas!.length, second: pbs!.length, to } };
  if (pas!.length > 0) {
    const pressed = await pressOn(pas!, a!.id, false);
    const was = (await plantsStamp(page))?.picked ?? null;
    if (pressed.at !== null) await page.keyboard.press('Delete');
    const erased = pressed.at !== null ? await until(page, async () => ((await plantsStamp(page))?.picked?.erased === true ? null : 'the pick not erased'), 15_000) : { ok: false };
    out['deleted'] = { at: pressed.at, tries: pressed.tries, picked: was, erased: erased.ok };
    await letGo();
  }
  if (pbs!.length > 0 && to != null) {
    const pressed = await pressOn(pbs!, b!.id, true);
    const pb = pressed.at;
    if (pb !== null) {
      const took = await until(page, async () => ((await plantsStamp(page))?.dragging != null ? null : 'the press took no plant'), 4000);
      const was = (await plantsStamp(page))?.picked ?? null;
      for (let i = 1; i <= 16; i++) {
        await page.mouse.move(pb.x + ((to.x - pb.x) * i) / 16, pb.y + ((to.y - pb.y) * i) / 16);
        await page.waitForTimeout(40);
      }
      await page.mouse.up();
      const moved = await until(page, async () => ((await plantsStamp(page))?.picked?.moved === true ? null : 'the plant not moved'), 15_000);
      out['moved'] = { at: pb, tries: pressed.tries, picked: was, took: took.ok, now: (await plantsStamp(page))?.picked ?? null, ok: moved.ok };
    } else out['moved'] = { at: null, tries: pressed.tries, ok: false };
  }
  const after = await yardPlants(be);
  out['plantsAfter'] = after.length;
  out['erasedGone'] = !after.some((q) => q.id === a!.id);
  out['movedTo'] = after.find((q) => q.id === b!.id)?.at ?? null;
  const settled = await until(page, () => sceneSettled(page), 60_000);
  await page.screenshot({ path: file });
  out['file'] = file;
  out['settled'] = settled.ok;
  await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
  return out;
}

/** Staging's town: where its pictures look from (the town's middle, metres; cells are 0.5 m). */
const TOWN_PAGE_LOOK = Object.freeze({ cell: [0, 8, 0], yaw: -0.6, pitch: 0.45, distM: 90 });

interface Staging {
  readonly origin: string;
  readonly token: string;
  readonly project: string;
  readonly world: string;
  /** Staging's data root (its projects' folders under `projects/`). */
  readonly root: string;
}

/** The voxel world page and Play with the Profiler on staging's town (read only). */
/**
 * The editor opened on staging's project and Play started: settled once Play draws chunks, its streaming counts are
 * unchanged for 3 s and the light volume is settled.
 */
/** Play started in the editor on staging's town and settled; `query`: more of the editor page's query (page flags Play is passed). */
async function playSettled(page: Page, s: Staging, query = ''): Promise<{ readonly opened: boolean; readonly wait: Wait }> {
  const w0 = await editorOpen(page, `${s.origin}/?project=${s.project}&renderer=webgpu${query}#token=${s.token}`);
  if (!w0.ok) return { opened: false, wait: w0 };
  await page.getByTitle('Start an isolated play preview').click();
  const game = page.frameLocator('iframe.tl-app__preview-frame').locator('canvas').first();
  type Play = { stats(): { worlds: Record<string, { chunks: number; far: { bricks: number } }> }; light?: { progress(): { settled?: boolean; waiting: number; staleUnits?: number } | null; volume?(): { newBricks?: number; newCoarse?: number; staleAdds?: number; bricksUpdated?: number; levels?: Array<{ stale: number }>; staleWaits?: { longest: number; median: number; atEdge: number }; updates?: number } | null } };
  let last = '';
  let still = 0;
  // What the light volume made stale over the last 10 s while it settles (new level-0 and coarse bricks as the windows
  // follow the eye, all stale adds, bricks updated, stale by level): an unsettled Play says what keeps it so.
  const seen: Array<{ t: number; v: readonly number[] }> = [];
  let polls = 0;
  const wait = await until(page, async () => {
    const r = await game.evaluate((_c, world) => {
      const h = (window as unknown as { __tlVoxelPlay?: Play }).__tlVoxelPlay;
      if (h === undefined) return null;
      const st = h.stats().worlds[world];
      const p = h.light?.progress() ?? null;
      const v = h.light?.volume?.() ?? null;
      const counts = v === null ? null : [v.newBricks ?? 0, v.newCoarse ?? 0, v.staleAdds ?? 0, v.bricksUpdated ?? 0];
      return { chunks: st?.chunks ?? 0, bricks: st?.far.bricks ?? 0, lit: p === null ? null : p.settled === true && p.waiting === 0, light: p === null ? '' : `settled ${String(p.settled)}, ${p.staleUnits ?? 0} stale, ${p.waiting} waiting`, counts, byLevel: v?.levels?.map((l) => l.stale) ?? null, waits: v?.staleWaits ?? null, dispatches: v?.updates ?? null };
    }, s.world).catch(() => null);
    if (r === null) return 'Play not drawing yet';
    if (r.counts !== null) {
      seen.push({ t: Date.now(), v: r.counts });
      while (seen.length > 1 && seen[0]!.t < Date.now() - 10_000) seen.shift();
    }
    const d = seen.length < 2 ? null : seen[seen.length - 1]!.v.map((x, i) => x - seen[0]!.v[i]!);
    polls++;
    const why = d === null ? '' : `; last 10 s: new level-0 ${d[0]}, new coarse ${d[1]}, stale adds ${d[2]}, updated ${d[3]}; stale by level ${JSON.stringify(r.byLevel)}, waits ${JSON.stringify(r.waits)} at dispatch ${String(r.dispatches)}`;
    if (r.chunks === 0) return 'no chunk drawn in Play';
    const now = `${r.chunks}/${r.bricks}`;
    still = now === last ? still + 1 : 0;
    last = now;
    // Counts unchanged for 3 s (12 polls) and the light volume settled.
    const state = still < 12 ? `streaming (chunks/bricks ${now}; light ${r.light}${why})` : r.lit === false ? `the light volume settling (${r.light}${why})` : null;
    // A line every 5 s to the run's log: how the settle went, not only where it stopped.
    if (polls % 20 === 0) console.log(`play-profiler ${(polls / 4).toFixed(0)} s: ${state ?? 'settled'}`);
    return state;
  });
  return { opened: true, wait };
}

async function stopPlay(page: Page): Promise<void> {
  await page.getByTitle('Stop the play preview').click().catch(() => undefined);
  await page.locator('iframe.tl-app__preview-frame').waitFor({ state: 'detached', timeout: 30_000 }).catch(() => undefined);
}

/** The wading screen's walker: a box of a person's size with the 3D character controller. */
const WADER = Object.freeze({ size: [0.6, 1.8, 0.6] as const, color: '#c03a20' });

/** `folder` under `projectDir`, made (a folder a cut run left is used as it is). */
function mkdirFolder(projectDir: string, folder: string): string {
  const dir = join(projectDir, ...folder.split('/'));
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/** The Basic Kit's particle sprite the fluid effects draw, and the folder the wading screen imports it from on staging. */
const KIT_SPRITE = join(dirname(new URL(import.meta.url).pathname), '..', '..', 'packs', 'basic-kit', 'assets', 'textures', `${FLUID_EFFECT_SPRITE}.ktx2`);
const WADING_SPRITE_FOLDER = 'assets/bench-wading';

/** How long the wading screen's walker walks (the move key held) before and while its picture is taken (ms). */
const WADE_WALK_MS = 1500;

/**
 * E16 on staging's town: the bench lake (bench-water.ts) laid by commands, the fluids' engine effects set (the Basic
 * Kit's splash, wake and mist, where the project lacks them) with the kit's sprite they draw (imported from a folder
 * of its own when the project lacks it, its folder removed after), a walker (a box with the 3D character controller)
 * standing in its west shallows and a follow camera on it above any other, Play started and settled, then the walker
 * walked forward into the lake (the move key held {@link WADE_WALK_MS}) and the picture taken while it walks, so its
 * ripples and wake are in it; then Play stopped and everything laid taken out by the project's undo, newest first, the
 * far cache read so its rebuild lands.
 */
async function wadingScreen(page: Page, s: Staging, file: string, id: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const b = benchApi({ origin: s.origin, token: s.token, project: s.project, clientId: 'voxel-bench-wading' });
  const raw = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => (await b.api('commands', commandEnvelope(op, b.project, op === 'editVoxels' ? undefined : await b.revision(), args, 'voxel-bench-wading'))).json;
  const settleFar = (): Promise<unknown> => b.api(`voxels/${s.world}/far`, {}, 'GET');
  const projectDir = join(s.root, 'projects', s.project);
  const laid: Record<string, unknown> = {};
  let made = 0;
  let w: Wait = { ok: false, what: 'not started' };
  let water: Awaited<ReturnType<typeof placeBenchWater>> | null = null;
  try {
    water = await placeBenchWater({ command: (op, args) => b.command(op, args), raw, settleFar, query: async (op, args) => (await b.api('commands', { op, projectId: b.project, args })).json }, s.world, ['lake']);
    laid['lake'] = water.facts;
    // The sprite the effects' particles draw, under the kit's id (a folder import names it after its file).
    copyFileSync(KIT_SPRITE, join(mkdirFolder(projectDir, WADING_SPRITE_FOLDER), `${FLUID_EFFECT_SPRITE}.ktx2`));
    const sprite = await raw('importAssets', { folder: WADING_SPRITE_FOLDER });
    if (sprite['ok'] === true) made++;
    else if ((sprite['error'] as { code?: string } | undefined)?.code !== 'no_change') throw new Error(`the effects' sprite: ${JSON.stringify(sprite).slice(0, 300)}`);
    const spriteId = (JSON.parse(readFileSync(join(projectDir, WADING_SPRITE_FOLDER, `${FLUID_EFFECT_SPRITE}.ktx2.tlasset`), 'utf8')) as { record?: { assetId?: string } }).record?.assetId ?? null;
    laid['sprite'] = spriteId;
    if (spriteId !== FLUID_EFFECT_SPRITE) throw new Error(`the effects' sprite came in as ${String(spriteId)}, not ${FLUID_EFFECT_SPRITE}`);
    const effects: string[] = [];
    for (const effect of FLUID_EFFECTS) {
      const r = await raw('setEffect', { effect });
      if (r['ok'] === true) {
        made++;
        effects.push(effect.effectId);
      } else if ((r['error'] as { code?: string } | undefined)?.code !== 'no_change') throw new Error(`the effect ${effect.effectId}: ${JSON.stringify(r).slice(0, 300)}`);
    }
    laid['effects'] = effects;
    const walker = await raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'box', name: 'Bench wader', transform: { position: [...WADER_AT] }, box: { size: [...WADER.size], material: { color: WADER.color } }, components: { controller: {} } });
    if (walker['ok'] !== true) throw new Error(`the walker: ${JSON.stringify(walker).slice(0, 300)}`);
    made++;
    const walkerId = String(walker['createdId']);
    const camera = await raw('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Bench wading camera', transform: { position: [WADER_AT[0] - 5, 2, WADER_AT[2] + 5] }, components: { virtualCamera: { rig: 'follow', target: walkerId, priority: 1000, distance: 5, yaw: 225, pitch: 15 } } });
    if (camera['ok'] !== true) throw new Error(`the camera: ${JSON.stringify(camera).slice(0, 300)}`);
    made++;
    laid['walker'] = { id: walkerId, at: WADER_AT, size: WADER.size, walkMs: WADE_WALK_MS };
    w = (await playSettled(page, s)).wait;
  } catch (e) {
    w = { ok: false, what: String(e).slice(0, 300) };
  }
  // Forward (away from the follow camera: into the lake) with the move key held, the picture taken while it walks.
  const game = page.frameLocator('iframe.tl-app__preview-frame').locator('canvas').first();
  const walking = w.ok ? await game.focus().then(() => true).catch(() => false) : false;
  if (walking) {
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(WADE_WALK_MS);
  }
  const shot = await shoot(page, file, w, facts('wading', { laid, walking, problems: await problemLines(s) }), id, `Play drawing on the bench lake with the walker in its shallows, its streaming counts still for 3 s and the light volume settled, then the walker walking forward for ${WADE_WALK_MS / 1000} s`);
  if (walking) await page.keyboard.up('KeyW');
  await stopPlay(page);
  for (let k = 0; k < made; k++) {
    const r = await raw('undo', {}).catch((e: unknown) => ({ ok: false, error: String(e) }));
    if (r['ok'] !== true) console.log(`pictures: wading: NOT TAKEN OUT: undo ${k + 1} of ${made} answered ${JSON.stringify(r).slice(0, 300)}`);
  }
  rmSync(join(projectDir, WADING_SPRITE_FOLDER), { recursive: true, force: true });
  await water?.undo().catch((e: unknown) => console.log(`pictures: wading: the lake not taken out: ${String(e)}`));
  return shot;
}

export async function stagingScreens(browser: Browser, want: readonly ScreenName[], s: Staging, idOf: (s: ScreenName) => string, files: (s: ScreenName) => string): Promise<Results> {
  const out: Results = new Map();
  const context = await browser.newContext({ viewport: SCREEN_VIEWPORT, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on('console', (m) => void (m.type() === 'error' && errors.push(m.text().slice(0, 200))));
    // An uncaught throw (one that stops a page's frame loop) is no console message: it is listed with them.
    page.on('pageerror', (e) => void errors.push(`pageerror ${e.message}`.slice(0, 200)));
    const facts = (screen: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ screen, backend: `staging, project ${s.project}, world ${s.world} (the 8 km town)`, viewport: SCREEN_VIEWPORT, consoleErrors: errors.slice(0, 5), ...extra });
    if (want.includes('voxel-world-page')) {
      const l = TOWN_PAGE_LOOK;
      await page.goto(`${s.origin}/voxel-world.html?project=${s.project}&world=${s.world}&at=${l.cell.join(',')}&renderer=webgpu#token=${s.token}`);
      type PageHook = { ready?: boolean; failed?: string; look?(...a: number[]): void; settle?(): Promise<void> };
      const hook = (): Promise<{ ready: boolean; failed: string | null }> => page.evaluate(() => { const h = (window as unknown as { __tlVoxelWorld?: PageHook }).__tlVoxelWorld; return { ready: h?.ready === true, failed: h?.failed ?? null }; });
      let w = await until(page, async () => { const h = await hook(); return h.failed !== null ? `failed: ${h.failed}` : h.ready ? null : 'the page not ready'; });
      if (w.ok) {
        const t0 = Date.now();
        // The page's own settle: kits loaded, the streamer and its far field at rest, the near ring settled.
        const settled = await page.evaluate(async (a) => {
          const h = (window as unknown as { __tlVoxelWorld: PageHook }).__tlVoxelWorld;
          h.look!(a.cell[0]!, a.cell[1]!, a.cell[2]!, a.yaw, a.pitch, a.distM);
          return Promise.race([h.settle!().then(() => true), new Promise<string>((r) => setTimeout(() => r(`not done in ${a.ms / 1000} s`), a.ms))]);
        }, { ...l, cell: [...l.cell], ms: SETTLE_MS }).catch((e: unknown) => String(e));
        w = settled === true ? { ok: true, s: Number((w.s + (Date.now() - t0) / 1000).toFixed(1)) } : { ok: false, what: `the page's settle: ${String(settled)}` };
        await page.waitForTimeout(1000);
      }
      // The frames the page drew and its status line's first row as the picture is taken: a status that still says
      // 'streaming…' then shows whether the frame loop ran.
      // With the far palette's recolour as it stands: nothing left to bake, and the coarse bricks baked from it.
      const status = await page.evaluate(() => {
        const h = (window as unknown as { __tlVoxelWorld?: { state?(): Record<string, unknown> } }).__tlVoxelWorld;
        const st = h?.state?.();
        const far = (st?.['far'] ?? null) as Record<string, unknown> | null;
        return { frames: st?.['frames'] ?? null, status: (document.body.innerText ?? '').split('\n')[0] ?? '', farPalette: far === null ? null : { recolourPending: far['recolourPending'], recoloured: far['recoloured'], coarseBricks: far['coarseBricks'] } };
      }).catch((e: unknown) => ({ frames: null, status: String(e).slice(0, 120), farPalette: null }));
      out.set('voxel-world-page', await shoot(page, files('voxel-world-page'), w, facts('voxel-world-page', { look: l, ...status }), idOf('voxel-world-page'), 'the page ready and its settle done (kits, streaming, far field, near ring)'));
    }
    // E6, and the same with the light volume on at low (the tier draws direct light only; medium and high draw the volume).
    for (const [name, query] of [['play-profiler', ''], ['play-profiler-volume', '&voxelLight=volume']] as const) {
      if (!want.includes(name)) continue;
      const play = await playSettled(page, s, query);
      let w = play.wait;
      if (play.opened) {
        // The Profiler opened on a Play that has run for a while: its first read is then the page's full rings, the
        // largest answer the panel ever asks for.
        await page.locator('.tl-dock--bottom > [role=tablist] [role=tab]', { hasText: 'Profiler' }).click();
        const panel = page.getByTestId('profiler-timeline');
        const p = await until(page, async () => ((await panel.count()) > 0 && (await panel.isVisible()) ? null : 'the Profiler timeline not shown'), 30_000);
        if (w.ok && !p.ok) w = p;
        // The timeline drawn with frames in it: columns, and the page's bars among them (what the picture shows).
        const bars = await until(page, async () => {
          const a = await panel.evaluate((el) => ({ columns: Number(el.dataset['columns'] ?? 0), page: Number(el.dataset['pageBars'] ?? 0) })).catch(() => null);
          if (a === null || a.columns === 0) return 'the Profiler timeline holds no frame';
          return a.page > 0 ? null : 'the Profiler timeline has no page bar drawn';
        }, 30_000);
        if (w.ok && !bars.ok) w = bars;
      }
      out.set(name, await shoot(page, files(name), w, facts(name, { camera: 'the project\'s Perf far camera as its behaviour holds it', query }), idOf(name), 'Play drawing, its streaming counts still for 3 s and the light volume settled, the Profiler timeline shown with frames and page bars'));
      await stopPlay(page);
    }
    if (want.includes('wading')) out.set('wading', await wadingScreen(page, s, files('wading'), idOf('wading'), facts));
    if (want.includes('fog-wake')) out.set('fog-wake', await fogWakeScreen(page, s, { playSettled, stopPlay, shoot, facts }, idOf('fog-wake'), files('fog-wake')));
    if (want.includes('heightmap-world') || want.includes('heightmap-dialog') || want.includes('heightmap-close')) {
      const [hw, hd, hc] = [want.includes('heightmap-world'), want.includes('heightmap-dialog'), want.includes('heightmap-close')];
      // A screen not asked has no id or file in the run: only the asked ones are named.
      const r = await heightmapScreens(page, s, { world: hw, dialog: hd, close: hc }, (f, w, x, id, waited) => shoot(page, f, w, x, id, waited), { world: hw ? files('heightmap-world') : '', dialog: hd ? files('heightmap-dialog') : '', close: hc ? files('heightmap-close') : '' }, { world: hw ? idOf('heightmap-world') : '', dialog: hd ? idOf('heightmap-dialog') : '', close: hc ? idOf('heightmap-close') : '' }, facts);
      if (r.world !== undefined) out.set('heightmap-world', r.world);
      if (r.dialog !== undefined) out.set('heightmap-dialog', r.dialog);
      if (r.close !== undefined) out.set('heightmap-close', r.close);
    }
    if (want.includes('world-map')) {
      const f = files('world-map');
      const r = await worldMapScreen(page, s, idOf('world-map'), f, f.replace(/screen-world-map\.png$/, 'screen-world-map-jumped.png'), (t) => console.log(`pictures: ${t}`));
      out.set('world-map', { ...r, facts: { ...facts('world-map'), ...r.facts } });
    }
  } finally {
    await context.close();
  }
  return out;
}

/** The cut-away screen's subject: a box of a person's size standing in the house's ground-floor room (feet on its floor). */
const VISITOR = Object.freeze({ size: [0.6, 1.8, 0.6] as const, color: '#2050f0' });

type StructureStamp = { tool?: string; navigate?: boolean; last?: Record<string, unknown> | null; stairs?: { storey: number; selected: string | null; hover: { cell: number[]; at: number[] } | null; ghost: { stair: Record<string, unknown>; problem: string | null } | null } };
const structureStamp = async (page: Page): Promise<StructureStamp | null> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-structure-tool')) ?? 'null') as StructureStamp | null;

/** Client px of a world point through the Scene view's view-projection (null: behind the camera or not stamped yet). */
async function worldPx(page: Page, p: readonly [number, number, number]): Promise<ViewPoint | null> {
  const view = page.locator('canvas.tl-viewport');
  const m = JSON.parse((await view.getAttribute('data-view-proj')) ?? 'null') as number[] | null;
  const box = await view.boundingBox();
  if (m === null || box === null) return null;
  const w = m[3]! * p[0] + m[7]! * p[1] + m[11]! * p[2] + m[15]!;
  if (w <= 0) return null;
  const x = (m[0]! * p[0] + m[4]! * p[1] + m[8]! * p[2] + m[12]!) / w;
  const y = (m[1]! * p[0] + m[5]! * p[1] + m[9]! * p[2] + m[13]!) / w;
  return { x: Math.round(box.x + ((x + 1) / 2) * box.width), y: Math.round(box.y + ((1 - y) / 2) * box.height) };
}

/** A View menu entry clicked with the real pointer (`sub`: the submenu it is in); the entry's label as it read. */
async function viewMenu(page: Page, label: RegExp, sub?: string): Promise<string | null> {
  const bar = page.getByRole('menubar');
  await bar.getByRole('menuitem', { name: 'View', exact: true }).click();
  if (sub !== undefined) await bar.getByRole('menuitem', { name: sub, exact: true }).hover();
  const item = bar.getByRole('menuitem', { name: label });
  const text = await item.first().getAttribute('aria-label').catch(() => null);
  await item.first().click();
  return text;
}

/**
 * The flight drawn with the real pointer on the house's Stairs tool, on the ground floor: pressed over the foot's cell,
 * dragged to the head's, released. What the tool said at each step and what its gesture sent are told, never asserted.
 */
async function stairsDrag(page: Page, mode: Locator, house: { position: number[]; def: { footprint: { points: number[][] }[]; storeyHeight: number } }, dragFile: string): Promise<Record<string, unknown>> {
  const rail = mode.getByRole('tab', { name: /^Stairs/ });
  const tile = toolTile(mode, 'Draw');
  const armed = await until(page, async () => {
    if ((await rail.getAttribute('aria-selected')) !== 'true') {
      await rail.click();
      return 'the Stairs rail not shown';
    }
    if ((await tile.getAttribute('aria-pressed')) !== 'true') {
      await tile.click();
      return 'the Draw tool not armed';
    }
    const st = await structureStamp(page);
    return st?.tool === 'stairs' && st.navigate === false && st.stairs !== undefined ? sceneSettled(page) : 'the Stairs tool not armed in the Scene view';
  }, 30_000);
  if (!armed.ok) return { dragged: false, why: armed.what };
  const pts = house.def.footprint[0]!.points;
  const mid = [0, 1].map((k) => Math.floor((Math.min(...pts.map((q) => q[k]!)) + Math.max(...pts.map((q) => q[k]!))) / 2));
  // Across the room's middle, climbing five cells toward +x (clear of the house's icon at its corner and of the box).
  const foot = [mid[0]! - 3, mid[1]!] as const;
  const head = [foot[0] + 5, foot[1]] as const;
  const floorY = house.position[1]! + VOXEL_SIZE_M;
  const at = (c: readonly [number, number]): [number, number, number] => [house.position[0]! + (c[0] + 0.5) * VOXEL_SIZE_M, floorY, house.position[2]! + (c[1] + 0.5) * VOXEL_SIZE_M];
  const from = await worldPx(page, at(foot));
  const to = await worldPx(page, at(head));
  if (from === null || to === null) return { dragged: false, why: 'the foot or the head is not in front of the camera', foot, head };
  await page.mouse.move(from.x - 4, from.y);
  await page.mouse.move(from.x, from.y);
  await until(page, async () => ((await structureStamp(page))?.stairs?.hover?.at?.[0] === from.x ? null : 'the tool has not read the pointer'), 3000);
  const pressCell = (await structureStamp(page))?.stairs?.hover?.cell ?? null;
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
    await page.waitForTimeout(40);
  }
  const before = await structureStamp(page);
  const ghost = before?.stairs?.ghost ?? null;
  const releaseCell = before?.stairs?.hover?.cell ?? null;
  // The ghost under the real pointer before the release (kept in the raw folder).
  await page.screenshot({ path: dragFile }).catch(() => undefined);
  await page.mouse.up();
  const answered = await until(page, async () => {
    const last = (await structureStamp(page))?.last ?? null;
    return last !== null && last['gesture'] === 'stair' && last['ok'] != null ? null : 'the flight\'s setComponent not answered';
  }, 30_000);
  const last = (await structureStamp(page))?.last ?? null;
  const status = await page.locator('.tl-hints__text').first().textContent().catch(() => null);
  return { dragged: true, foot, head, from, to, pressCell, releaseCell, ghostWhileDragging: ghost, answered: answered.ok, last, status: status?.slice(0, 300) ?? null };
}

type SeeThroughStamp = { enabled: boolean; armed: boolean; cutAway?: boolean; subjects: { id: string; fade: number; inRoom?: boolean; cells?: { see: number; cut: number; cutFade: number } }[] };
const seeThroughStamp = async (page: Page): Promise<SeeThroughStamp | null> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-see-through')) ?? 'null') as SeeThroughStamp | null;

const SEE_THROUGH_SCREENS = ['see-through-storeys', 'see-through-steep', 'see-through-level'] as const;

/** A placed model standing on the storey above the box (a lamp's size, orange): cut-away leaves it out with its floor. */
const UPSTAIRS = Object.freeze({ size: [0.6, 1.2, 0.6] as const, color: '#f08020' });

/** Lays the placed model on the floor of the storey over the box, a metre and a half toward the room's middle, by a command; its id. */
async function upstairsModel(be: E2EBackend, position: readonly number[], far: readonly number[], storeyHeight: number): Promise<{ id: string; at: number[] }> {
  const at = [position[0]! + far[0]! * VOXEL_SIZE_M - 1.5, position[1]! + (1 + storeyHeight) * VOXEL_SIZE_M + UPSTAIRS.size[1] / 2, position[2]! + far[1]! * VOXEL_SIZE_M - 1.5];
  const id = String((await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'box', name: 'Upstairs lamp', transform: { position: at }, box: { size: [...UPSTAIRS.size], material: { color: UPSTAIRS.color } } }, { clientId: 'pictures' }))['createdId']);
  return { id, at };
}

/** The view's pitch below level (degrees) from its view-projection's depth row (the camera's forward). */
async function viewPitch(page: Page): Promise<number | null> {
  const m = JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-view-proj')) ?? 'null') as number[] | null;
  if (m === null) return null;
  const l = Math.hypot(m[3]!, m[7]!, m[11]!);
  return l > 0 ? (Math.asin(-m[7]! / l) * 180) / Math.PI : null;
}

/** Orbit the view with the real pointer (left drags on the view's lower left, clear of the gizmo) until it looks down at about `pitch` degrees. */
async function orbitTo(page: Page, pitch: number): Promise<number | null> {
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  const x = box.x + box.width * 0.2;
  const y = box.y + box.height * 0.6;
  const drag = async (px: number): Promise<number | null> => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let k = 1; k <= 6; k++) await page.mouse.move(x + 1, y + (px * k) / 6);
    await page.mouse.up();
    await page.waitForTimeout(150);
    return viewPitch(page);
  };
  let now = await viewPitch(page);
  if (now === null) return null;
  // Degrees a pixel of drag tips the view, read from a first drag toward level (the view may stand at its limit).
  let probe = now > 45 ? 40 : -40;
  let next = await drag(probe);
  if (next !== null && Math.abs(next - now) < 0.5) (probe = -probe), (next = await drag(probe));
  if (next === null || Math.abs(next - now) < 0.5) return next;
  const gain = (next - now) / probe;
  now = next;
  for (let i = 0; i < 10 && Math.abs(now - pitch) > 2; i++) {
    const n = await drag(Math.max(-150, Math.min(150, (pitch - now) / gain)));
    if (n === null) return null;
    now = n;
  }
  return now;
}

/**
 * The see-through screens, on a page of their own on the yard: a box of a person's size laid in the house's ground-floor
 * room by a command, selected, framed and the view backed off over the house, the toolbar's see-through preview switched
 * on with the real pointer: the view as framed (the two-storey house), then orbited with the real pointer to a steep and a level
 * look. The facts hold each view's pitch and the cells the view's world chose for the box.
 */
async function seeThroughScreens(page: Page, be: E2EBackend, ids: Record<string, string>, want: readonly ScreenName[], idOf: (s: ScreenName) => string, files: (s: ScreenName) => string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<Results> {
  const out: Results = new Map();
  const stored = ((await be.command({ op: 'queryEntity', projectId: be.projectId, args: { entityId: ids['house']! } }))['entity'] as { components?: Record<string, unknown> } | undefined)?.components ?? null;
  const position = ((stored?.['transform'] as { position?: number[] } | undefined)?.position ?? [0, 0, 0]).slice(0, 3);
  const def = stored?.['voxelStructure'] as { footprint: { points: number[][] }[]; storeyHeight: number } | undefined;
  if (def === undefined) throw new Error('the house has no structure');
  const pts = def.footprint[0]!.points;
  const far = [0, 1].map((k) => Math.max(...pts.map((q) => q[k]!)) - 4);
  const visitorAt = [position[0]! + far[0]! * VOXEL_SIZE_M, position[1]! + VOXEL_SIZE_M + VISITOR.size[1] / 2, position[2]! + far[1]! * VOXEL_SIZE_M];
  const visitor = String((await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'box', name: 'Visitor', transform: { position: visitorAt }, box: { size: [...VISITOR.size], material: { color: VISITOR.color } } }, { clientId: 'pictures' }))['createdId']);
  const upstairs = await upstairsModel(be, position, far, def.storeyHeight);
  await until(page, async () => ((await page.locator(`.tl-hierarchy__list li[data-entity-id="${visitor}"]`).count()) > 0 ? null : 'the box not in the Hierarchy'), 30_000);
  // The box framed (the view's pivot on it) and backed off over the house.
  await select(page, visitor);
  await frame(page, 4);
  await page.getByRole('button', { name: /^see-through: off/ }).click();
  const subject = async (): Promise<SeeThroughStamp['subjects'][number] | undefined> => (await seeThroughStamp(page))?.subjects.find((x) => x.id === visitor);
  const eased = async (): Promise<string | null> => {
    const sub = await subject();
    if (sub === undefined) return 'the box not the preview\'s subject';
    return sub.fade < 1 ? 'the fade not eased in' : sceneSettled(page);
  };
  for (const name of SEE_THROUGH_SCREENS) {
    if (!want.includes(name)) continue;
    const pitch = name === 'see-through-steep' ? await orbitTo(page, 55) : name === 'see-through-level' ? await orbitTo(page, 10) : await viewPitch(page);
    const w = await until(page, eased, 60_000);
    // The cells the world chose come a few frames after the view moved: waited for, told, never required (none may hide the box).
    const cells = await until(page, async () => ((await subject())?.cells?.see ?? 0) > 0 ? sceneSettled(page) : 'no cells chosen for the box', 15_000);
    out.set(name, await shoot(page, files(name), w, facts(name, { visitor: { id: visitor, at: visitorAt, size: VISITOR.size }, upstairs: { ...upstairs, size: UPSTAIRS.size }, pitchDeg: pitch, cellsWait: cells.ok ? `after ${cells.s} s` : cells.what, seeThrough: await seeThroughStamp(page) }), idOf(name), 'the box selected, the see-through preview\'s fade eased in, the Scene view settled'));
  }
  return out;
}

/**
 * The cut-away screen, last on the yard on a page of its own: a box of a person's size laid in the house's ground-floor
 * room by a command; the house framed and its structure mode opened, a flight of stairs drawn with the real pointer on
 * the Stairs tool; the mode closed, the box selected and the View menu's Cut-away preview switched on with the real
 * pointer: the room seen with the storey above it left out round the box. Then the menu's Voxels → Regions, kept in
 * the raw folder as `screen-voxel-regions.png`. The facts hold the drag's command and answer, the stairs as stored and
 * the cut boxes the view holds.
 */
async function cutawayScreen(page: Page, be: E2EBackend, ids: Record<string, string>, id: string, file: string, facts: (screen: string, extra?: Record<string, unknown>) => Record<string, unknown>): Promise<PictureResult> {
  const raw = dirname(file);
  const query = async (entityId: string): Promise<Record<string, unknown> | null> => ((await be.command({ op: 'queryEntity', projectId: be.projectId, args: { entityId } }))['entity'] as { components?: Record<string, unknown> } | undefined)?.components ?? null;
  const stored = await query(ids['house']!);
  const position = ((stored?.['transform'] as { position?: number[] } | undefined)?.position ?? [0, 0, 0]).slice(0, 3);
  const def = stored?.['voxelStructure'] as { footprint: { points: number[][] }[]; storeyHeight: number } | undefined;
  if (def === undefined) throw new Error('the house has no structure');
  // In the room's corner across from where the flight is drawn (so neither hides the other), its feet on the ground
  // floor (the slab's top, a cell over the house's origin).
  const pts = def.footprint[0]!.points;
  const far = [0, 1].map((k) => Math.max(...pts.map((q) => q[k]!)) - 4);
  const visitorAt = [position[0]! + far[0]! * VOXEL_SIZE_M, position[1]! + VOXEL_SIZE_M + VISITOR.size[1] / 2, position[2]! + far[1]! * VOXEL_SIZE_M];
  const visitor = String((await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'box', name: 'Visitor', transform: { position: visitorAt }, box: { size: [...VISITOR.size], material: { color: VISITOR.color } } }, { clientId: 'pictures' }))['createdId']);
  const upstairs = await upstairsModel(be, position, far, def.storeyHeight);
  await until(page, async () => ((await page.locator(`.tl-hierarchy__list li[data-entity-id="${visitor}"]`).count()) > 0 ? null : 'the box not in the Hierarchy'), 30_000);
  await select(page, ids['house']!);
  await frame(page, 2);
  await page.locator('[data-tl-inspector]').getByRole('button', { name: 'Edit structure', exact: true }).click();
  const mode = page.getByRole('region', { name: 'edit mode', exact: true });
  const opened = await until(page, async () => ((await mode.getAttribute('data-edit-mode')) === 'structure' ? sceneSettled(page) : 'structure mode not open'));
  const drag = opened.ok ? await stairsDrag(page, mode, { position, def }, join(raw, 'screen-stairs-drag.png')) : { dragged: false, why: opened.what };
  const stairsStored = async (): Promise<unknown> => ((await query(ids['house']!))?.['voxelStructure'] as { stairs?: unknown } | undefined)?.stairs ?? null;
  await until(page, async () => (Array.isArray(await stairsStored()) && ((await stairsStored()) as unknown[]).length > 0 ? sceneSettled(page) : 'no flight stored'), 30_000);
  const stairs = await stairsStored();
  await mode.getByRole('button', { name: /^Done/ }).click().catch(() => undefined);
  // The room from nearer: the view the mode framed the house in, moved in two wheel steps over its middle.
  await select(page, visitor);
  const vb = (await page.locator('canvas.tl-viewport').boundingBox())!;
  await page.mouse.move(vb.x + vb.width / 2, vb.y + vb.height / 2);
  for (let k = 0; k < 2; k++) await page.mouse.wheel(0, -300);
  const cutLabel = await viewMenu(page, /^Cut-away preview: off/).catch((e: unknown) => `could not switch: ${String(e).slice(0, 200)}`);
  const cut = await until(page, async () => {
    const st = await seeThroughStamp(page);
    if (st?.cutAway !== true) return 'the Cut-away preview not on';
    const sub = st.subjects.find((x) => x.id === visitor);
    if (sub === undefined) return 'the box not the preview\'s subject';
    if (sub.inRoom !== true) return 'the box not in a room';
    if ((sub.cells?.cut ?? 0) === 0 || sub.cells!.cutFade < 1) return 'the cut not eased in';
    return sceneSettled(page);
  }, 60_000);
  const seeThrough = await seeThroughStamp(page);
  const shot = await shoot(page, file, cut, facts('cutaway', { visitor: { id: visitor, at: visitorAt, size: VISITOR.size }, upstairs: { ...upstairs, size: UPSTAIRS.size }, stairsDrag: drag, stairsStored: stairs, cutAwayMenu: cutLabel, seeThrough }), id, 'the flight drawn and stored, the mode closed, the box in the ground-floor room selected, the Cut-away preview\'s cut eased in, the Scene view settled');
  // The Regions view of the same, kept beside it.
  const regionsLabel = await viewMenu(page, /^Regions: off/, 'Voxels').catch((e: unknown) => `could not switch: ${String(e).slice(0, 200)}`);
  const regions = await until(page, async () => {
    const v = JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-voxel-views')) ?? 'null') as { on?: { regions?: boolean }; worlds?: Record<string, { regions?: { faces: number } }> } | null;
    if (v?.on?.regions !== true) return 'the Regions view not on';
    if ((v.worlds?.[YARD]?.regions?.faces ?? 0) === 0) return 'no region face drawn';
    return sceneSettled(page);
  }, 60_000);
  await page.screenshot({ path: join(raw, 'screen-voxel-regions.png') });
  const f = shot.facts as Record<string, unknown>;
  f['regions'] = { menu: regionsLabel, settled: regions.ok ? `after ${regions.s} s` : `did not settle: ${regions.what}`, drawn: JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-voxel-views')) ?? 'null') as unknown, file: join(raw, 'screen-voxel-regions.png') };
  return shot;
}
