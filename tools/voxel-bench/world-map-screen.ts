/**
 * Picture E12, the world map, and its bench readings, on staging's 8 km town (picture-list.ts `world-map`): the
 * editor on the town's scene at the low tier, three marker objects laid by the commands a designer's tools send (a
 * house, a fog body in the bench mist, a water body whose level stands under the ground, so it writes nothing), the
 * Map switched on with its key, settled (the far field's counts still), and the picture taken with the whole town in
 * view. Then a drag with the real pointer across the map, timed frame by frame (the view's frame time at the
 * display's cap while it pans), one click with the real pointer on the far side of the town, and the view settled
 * where it landed (`screen-world-map-jumped.png` in the raw folder). After the pictures, three dig strokes 4 km
 * apart read the backend's residency (a listing a step), and everything laid is taken out by the project's undo,
 * newest first, with the far cache read once so its rebuild lands before the backend stops.
 *
 * Engine-owned test data for pictures and measuring, not a product feature; recorded, never asserted.
 */
import type { Page } from '@playwright/test';
import { commandEnvelope } from '../../tests/support/commands';
import { BENCH_FOG_MATERIAL } from './bench-fog';
import { benchApi, type BenchApi } from './flight-camera';
import type { PictureResult } from './picture-pack';

interface Staging {
  readonly origin: string;
  readonly token: string;
  readonly project: string;
  readonly world: string;
}

/** The bench's water: a liquid with a voxel id the town does not use (the water body writes none of it: its level is under the ground). */
const BENCH_WATER_MATERIAL = Object.freeze({ materialId: 'bench-map-water', name: 'Bench map water', shader: 'standard', params: { color: '#2a5fc0' }, textures: {}, voxel: { id: 4011, use: 'liquid' } });
/** Where the markers stand (x, z metres), spread over the town so the map shows them apart. */
const MARKS = Object.freeze({ house: [-1500, 1200], fog: [2400, 2400], water: [800, -900] } as const);
/** The three places the residency's strokes dig, 4 km apart along two sides of a square. */
const EDITS = Object.freeze([[-2000, -2000], [2000, -2000], [2000, 2000]] as const);
/** Where the jump's click is aimed (metres): the town's far side, at about its ground's height. */
const FAR_SIDE = Object.freeze([0, 300, -3300] as const);
const SETTLE_MS = 120_000;
const POLL_MS = 250;
const CELL = 0.5;

type Wait = { ok: true; s: number } | { ok: false; what: string };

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

const attr = async (page: Page, name: string): Promise<unknown> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute(name)) ?? 'null') as unknown;

type Drawn = { worlds: Record<string, { chunks: number; far: { nodes: number; bricks: number; gpuBytes: number; draws: number } }>; states: Record<string, { settled: boolean; resident: number; extent?: unknown; farWalk?: { nodes: number; bytes: number } }> };

/** The Scene view's town drawn and still: settled, its far counts unchanged for 3 s, no frame wanted (`near`: chunks drawn too). */
async function townStill(page: Page, world: string, near: boolean): Promise<Wait> {
  let last = '';
  let still = 0;
  return until(page, async () => {
    const v = (await attr(page, 'data-voxels')) as Drawn | null;
    const w = v?.worlds[world];
    const st = v?.states[world];
    if (w === undefined || st === undefined) return 'the town not in the Scene view';
    if (near && w.chunks === 0) return 'no near chunk drawn';
    if (w.far.nodes === 0) return 'no far node drawn';
    const now = `${w.chunks}/${w.far.nodes}/${w.far.bricks}/${st.resident}`;
    still = now === last ? still + 1 : 0;
    last = now;
    if (still < 12) return `drawing (chunks/far nodes/bricks/resident ${now})`;
    if (!st.settled) return 'the town streaming';
    if ((await page.locator('canvas.tl-viewport').getAttribute('data-frame-wanted')) !== '0') return 'the Scene view still drawing';
    return null;
  });
}

/** Where a world point stands on the page (pixels), from the Scene view's view-projection (`data-view-proj`); null: not drawn. */
async function screenOf(page: Page, p: readonly number[]): Promise<readonly [number, number] | null> {
  return page
    .evaluate((q) => {
      const c = document.querySelector('canvas.tl-viewport') as HTMLCanvasElement;
      const m = JSON.parse(c.getAttribute('data-view-proj') ?? 'null') as number[] | null;
      if (m === null) return null;
      const [x, y, z] = q as [number, number, number];
      const w = m[3]! * x + m[7]! * y + m[11]! * z + m[15]!;
      const r = c.getBoundingClientRect();
      return [r.left + (((m[0]! * x + m[4]! * y + m[8]! * z + m[12]!) / w + 1) / 2) * r.width, r.top + ((1 - (m[1]! * x + m[5]! * y + m[9]! * z + m[13]!) / w) / 2) * r.height] as const;
    }, [...p])
    .catch(() => null);
}

/** The ground's height at (x, z) as the backend reads its top surface. */
async function groundAt(b: BenchApi, world: string, pts: ReadonlyArray<readonly [number, number]>): Promise<number[]> {
  const r = await b.api('commands', { op: 'queryVoxels', projectId: b.project, args: { world, points: pts.map((p) => [p[0], p[1]]) } });
  const got = (r.json['points'] as Array<{ surface?: { height?: number } | null }> | undefined) ?? [];
  return pts.map((_, i) => got[i]?.surface?.height ?? 0);
}

/** What the backend holds of the world (`queryVoxels` with no world: the listing's residency). */
async function residency(b: BenchApi, world: string): Promise<unknown> {
  const r = await b.api('commands', { op: 'queryVoxels', projectId: b.project, args: {} });
  return ((r.json['worlds'] as Array<{ world: string; residency?: unknown }> | undefined) ?? []).find((w) => w.world === world)?.residency ?? null;
}

/**
 * Waits (at most `ms`) for the world's far cache to be current with its files, asking the far route each time so the
 * backend builds what is behind: a backend stopped before its rebuild lands leaves the cache behind, and a
 * view opened on a cache behind its world draws no far field until it is rebuilt. Answers the last state read.
 */
async function farCurrent(b: BenchApi, world: string, ms: number): Promise<{ current: boolean; s: number; why?: unknown }> {
  const t0 = Date.now();
  for (;;) {
    await b.api(`voxels/${world}/far`, {}, 'GET').catch(() => undefined);
    const r = await b.api('commands', { op: 'queryVoxels', projectId: b.project, args: {} });
    const far = ((r.json['worlds'] as Array<{ world: string; far?: { current?: boolean; why?: unknown } }> | undefined) ?? []).find((w) => w.world === world)?.far;
    const s = Number(((Date.now() - t0) / 1000).toFixed(1));
    if (far?.current === true) return { current: true, s };
    if (Date.now() - t0 > ms) return { current: false, s, why: far?.why ?? null };
    await new Promise((ok) => setTimeout(ok, 2000));
  }
}

/** The project's Problems as the backend lists them (the badge's count; source, code and the message's start), or why not read. */
export async function problemLines(s: Pick<Staging, 'origin' | 'token' | 'project'>): Promise<Array<{ source?: string; code?: string; message: string }> | string> {
  try {
    const r = (await fetch(`${s.origin}/api/v1/projects/${s.project}/problems`, { headers: { authorization: `Bearer ${s.token}`, origin: s.origin } }).then((x) => x.json())) as { problems?: Array<{ source?: string; code?: string; message?: string }> };
    return (r.problems ?? []).map((p) => ({ source: p.source, code: p.code, message: String(p.message ?? '').slice(0, 160) }));
  } catch (e) {
    return String(e);
  }
}

/** A command at the project's revision (a voxel stroke without one), answered as it came. */
async function raw(b: BenchApi, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return (await b.api('commands', commandEnvelope(op, b.project, op === 'editVoxels' ? undefined : await b.revision(), args, 'voxel-bench-world-map'))).json;
}

/** The quantiles of a sample (ms). */
function spread(a: readonly number[]): { n: number; p50: number; p95: number; max: number } {
  const s = [...a].sort((x, y) => x - y);
  const q = (f: number): number => Number((s[Math.min(s.length - 1, Math.floor(f * s.length))] ?? 0).toFixed(1));
  return { n: s.length, p50: q(0.5), p95: q(0.95), max: q(1) };
}

/**
 * E12 on staging's town: the map picture (`file`), the jumped picture beside it (`jumpedFile`), and the bench's
 * readings in its facts.
 */
export async function worldMapScreen(page: Page, s: Staging, id: string, file: string, jumpedFile: string, log: (t: string) => void = console.log): Promise<PictureResult> {
  const b = benchApi({ origin: s.origin, token: s.token, project: s.project, clientId: 'voxel-bench-world-map' });
  const facts: Record<string, unknown> = { screen: 'world-map', backend: `staging, project ${s.project}, world ${s.world} (the 8 km town)`, quality: 'low (the page\'s ?quality=low)' };
  const steps: string[] = [];
  let wait: Wait = { ok: false, what: 'not started' };
  try {
    // The far cache current before anything is laid (a run cut short leaves it behind).
    facts['farAtStart'] = await farCurrent(b, s.world, 240_000);
    facts['residencyAtStart'] = await residency(b, s.world);
    // The marker objects, laid by commands (each one step on the project's undo line).
    const [hHouse, hFog, hWater] = await groundAt(b, s.world, [MARKS.house, MARKS.fog, MARKS.water]);
    const step = async (what: string, op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const r = await raw(b, op, args);
      if (r['ok'] !== true) throw new Error(`${what}: ${JSON.stringify(r).slice(0, 300)}`);
      steps.push(what);
      return r;
    };
    await step('the bench mist', 'setMaterial', { material: BENCH_FOG_MATERIAL });
    await step('the bench map water', 'setMaterial', { material: BENCH_WATER_MATERIAL });
    const make = (what: string, name: string, position: number[], components: Record<string, unknown>): Promise<Record<string, unknown>> => step(what, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name, transform: { position }, components });
    await make('the map house', 'Map house', [MARKS.house[0], hHouse!, MARKS.house[1]], { voxelStructure: { world: s.world, footprint: [{ id: 'main', points: [[0, 0], [24, 0], [24, 16], [0, 16]] }], storeys: 2, storeyHeight: 6, foundationDepth: 2, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 15, floor: 10, roof: 13, foundation: 10, stair: 10 }, openings: [], stairs: [] } });
    await make('the map mist', 'Map mist', [MARKS.fog[0], hFog!, MARKS.fog[1]], { fogBody: { world: s.world, size: [24, 4, 16], material: BENCH_FOG_MATERIAL.voxel.id, density: 8, fade: 1 } });
    await make('the map lake', 'Map lake', [MARKS.water[0], hWater! + 1, MARKS.water[1]], { waterBody: { world: s.world, level: hWater! - 2, material: BENCH_WATER_MATERIAL.voxel.id, reach: 64 } });
    facts['laid'] = { house: [MARKS.house[0], hHouse, MARKS.house[1]], fog: [MARKS.fog[0], hFog, MARKS.fog[1]], water: [MARKS.water[0], hWater, MARKS.water[1]] };
    log(`world map: laid ${steps.join(', ')}`);

    await page.goto(`${s.origin}/?project=${s.project}&renderer=webgpu&quality=low#token=${s.token}`);
    const connected = await until(page, async () => (((await page.locator('.tl-statusbar').textContent()) ?? '').includes('connected') ? null : 'the editor not connected'));
    if (!connected.ok) throw new Error(connected.what);
    const opened = await townStill(page, s.world, true);
    facts['openView'] = { settled: opened, voxels: (await attr(page, 'data-voxels')) as unknown };
    // The map on by its key, with the pointer over the view.
    const view = page.locator('canvas.tl-viewport');
    const box = (await view.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('m');
    const t0 = Date.now();
    wait = await until(page, async () => (((await attr(page, 'data-world-map')) as { open?: boolean } | null)?.open === true ? null : 'the map not open'), 30_000);
    if (wait.ok) wait = await townStill(page, s.world, false);
    facts['mapSettleS'] = Number(((Date.now() - t0) / 1000).toFixed(1));
    const drawn = (await attr(page, 'data-voxels')) as Drawn | null;
    facts['map'] = await attr(page, 'data-world-map');
    facts['far'] = drawn?.worlds[s.world]?.far ?? null;
    facts['nearChunksInMap'] = drawn?.worlds[s.world]?.chunks ?? null;
    facts['stateInMap'] = drawn?.states[s.world] ?? null;
    facts['hoverHouse'] = null;
    facts['problems'] = await problemLines(s);
    await page.screenshot({ path: file });
    log(`world map: picture taken (${wait.ok ? `settled in ${wait.s} s` : wait.what})`);

    // The house's marker under the pointer: its name shown (the hover read, kept as a fact).
    const housePx = await screenOf(page, [MARKS.house[0] + 6, (facts['laid'] as { house: number[] }).house[1]!, MARKS.house[1] + 4]);
    if (housePx !== null) {
      await page.mouse.move(housePx[0], housePx[1]);
      await page.waitForTimeout(300);
      facts['hoverHouse'] = { at: housePx, label: (await page.locator('.tl-world-map__label').textContent().catch(() => null)) ?? null };
    }

    // A drag with the real pointer across the map, each frame's interval timed on the page.
    const timing = page.evaluate(
      (ms) =>
        new Promise<number[]>((ok) => {
          const out: number[] = [];
          let last = performance.now();
          const end = last + ms;
          const tick = (now: number): void => {
            out.push(now - last);
            last = now;
            if (now < end) requestAnimationFrame(tick);
            else ok(out);
          };
          requestAnimationFrame(tick);
        }),
      3000,
    );
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.55);
    await page.mouse.down();
    for (let k = 1; k <= 60; k++) {
      await page.mouse.move(box.x + box.width * (0.35 + 0.3 * (k / 60)), box.y + box.height * 0.55);
      await page.waitForTimeout(40);
    }
    await page.mouse.up();
    const frames = await timing;
    facts['panFrames'] = { intervalsMs: spread(frames.slice(1)), renderMs: await view.getAttribute('data-render-ms') };
    facts['mapAfterPan'] = await attr(page, 'data-world-map');
    facts['residencyAfterFlight'] = await residency(b, s.world);
    // Back to the whole town (the drag moved it), then one click with the real pointer on its far side.
    await page.keyboard.press('m');
    await page.keyboard.press('m');
    await townStill(page, s.world, false);
    const before = await attr(page, 'data-world-map');
    // On the town's far side: 3.3 km north of its middle, at about the height of its ground there.
    const farSide = (await screenOf(page, FAR_SIDE)) ?? [box.x + box.width / 2, box.y + box.height * 0.3];
    await page.mouse.click(farSide[0], farSide[1]);
    const landed = await until(page, async () => (((await attr(page, 'data-world-map')) as { open?: boolean } | null)?.open === false ? null : 'the map still open'), 30_000);
    const near = landed.ok ? await townStill(page, s.world, true) : landed;
    facts['jump'] = { clicked: { aimedAt: FAR_SIDE, page: farSide }, before, after: await attr(page, 'data-world-map'), settled: near, voxels: ((await attr(page, 'data-voxels')) as Drawn | null)?.worlds[s.world] ?? null };
    await page.screenshot({ path: jumpedFile });
    facts['jumpedFile'] = jumpedFile;
    log(`world map: jumped (${near.ok ? `settled in ${near.s} s` : near.what})`);
    if (wait.ok && !near.ok) wait = { ok: false, what: `after the jump: ${near.what}` };

    // The backend's residency: three dig strokes 4 km apart, a listing after each, then taken out.
    const hs = await groundAt(b, s.world, EDITS);
    const edits: unknown[] = [];
    for (let i = 0; i < EDITS.length; i++) {
      const [x, z] = EDITS[i]!;
      const cell = [Math.floor(x / CELL), Math.floor((hs[i]! - 0.25) / CELL), Math.floor(z / CELL)];
      const r = await raw(b, 'editVoxels', { world: s.world, command: { v: 4, grid: 0, kind: 'brush', shape: 'sphere', size: [2, 2, 2], points: cell, mode: 'dig', smooth: false } });
      if (r['ok'] === true) steps.push(`stroke ${i + 1}`);
      edits.push({ at: [x, hs[i], z], ok: r['ok'] === true, cells: r['cells'] ?? null, residency: await residency(b, s.world) });
    }
    facts['edits'] = edits;
  } finally {
    // Everything this run laid, newest first, by the project's undo; then the far cache read so its rebuild lands.
    const undone: string[] = [];
    for (const what of [...steps].reverse()) {
      const r = await raw(b, 'undo', {}).catch((e: unknown) => ({ ok: false, error: String(e) }));
      if ((r as Record<string, unknown>)['ok'] !== true) {
        log(`world map: NOT TAKEN OUT: the undo of ${what} answered ${JSON.stringify(r).slice(0, 300)}`);
        break;
      }
      undone.push(what);
    }
    facts['undone'] = undone;
    facts['residencyAfterUndo'] = await residency(b, s.world).catch(() => null);
    // The far follow lands before the backend stops: a stop before it leaves the cache to be built whole at the next start.
    facts['farAtEnd'] = await farCurrent(b, s.world, 120_000).catch((e: unknown) => ({ current: false, why: String(e) }));
    log(`world map: took out ${undone.length} of ${steps.length} steps`);
  }
  return { id, source: file, settled: wait.ok, settle: wait.ok ? `the map open, the town's far counts still for 3 s, no frame wanted, after ${wait.s} s` : `did not settle: ${wait.what}`, specks: null, facts };
}
