/**
 * The impostor look check (picture E30): one tree of the yard's stand, the Basic Kit's Woodland tree, seen from a
 * fixed place first as its model and then, the species given an `impostorSize` whose switch lies just short of the
 * camera, as its impostor: the two crops side by side in one picture, the full views kept in the raw folder. The
 * dressing is set back after it. What was drawn (the impostors' bake, its waits and steps) is told, never asserted.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { LOD_REFERENCE_FOV_DEG, type DressingDef } from '@thirdlight/project-model';
import { mustCommand } from '../../tests/support/commands';
import type { E2EBackend } from '../../tests/e2e/backend';
import { basicKitDressings } from './bench-cover';
import type { PictureResult } from './picture-pack';

type Wait = { ok: true; s: number } | { ok: false; what: string };
type StandPlant = { id: string; at: number[]; dressing: string; species: number; scale?: number };

/** What the screen borrows from the editor screens' module. */
export interface ImpostorScreenDeps {
  until(page: Page, ready: () => Promise<string | null>, ms?: number): Promise<Wait>;
  settled(page: Page): Promise<string | null>;
  select(page: Page, id: string): Promise<void>;
  shoot(page: Page, file: string, wait: Wait, facts: Record<string, unknown>, id: string, waited: string): Promise<PictureResult>;
  /** The stand grown (the kit, the woodland ground painted) unless an earlier screen grew it. */
  grow(): Promise<Record<string, unknown>>;
  plants(): Promise<StandPlant[]>;
  facts(screen: string, extra?: Record<string, unknown>): Record<string, unknown>;
}

const REPO = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
/** The camera's distance from the tree (m): about where the tree's height covers the atlas frame's 128 px at the editor's view. */
const VIEW_M = 35;
/** The switch put at this share of the camera's distance (past the copies' level hysteresis). */
const SWITCH_SHARE = 0.85;

/** The tree's level-0 bounding sphere's radius (m) from its file: the radius the copies' levels switch by. */
function treeRadius(): number {
  const b = readFileSync(join(REPO, 'packs', 'basic-kit', 'assets', 'models', 'basic-tree.glb'));
  const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString('utf8')) as { nodes: { name?: string; mesh?: number }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: { min: number[]; max: number[] }[] };
  const node = j.nodes.find((n) => n.name?.endsWith('_LOD0') === true)!;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of j.meshes[node.mesh!]!.primitives) {
    const a = j.accessors[p.attributes.POSITION]!;
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, a.min[k]!);
      max[k] = Math.max(max[k]!, a.max[k]!);
    }
  }
  return Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!) / 2;
}

const viewProj = async (page: Page): Promise<number[] | null> => JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-view-proj')) ?? 'null') as number[] | null;

/** A world point's depth along the view (m) and its place on the canvas (0–1 from the left and the top; null: behind). */
function project(m: number[], p: readonly number[]): { w: number; u: number; v: number } | null {
  const w = m[3]! * p[0]! + m[7]! * p[1]! + m[11]! * p[2]! + m[15]!;
  if (w <= 0) return null;
  const x = (m[0]! * p[0]! + m[4]! * p[1]! + m[8]! * p[2]! + m[12]!) / w;
  const y = (m[1]! * p[0]! + m[5]! * p[1]! + m[9]! * p[2]! + m[13]!) / w;
  return { w, u: (x + 1) / 2, v: (1 - y) / 2 };
}

/** The selected object framed (F keeps the view's turn) and the view wheeled back or in until `point` lies `metres` deep. */
async function backTo(page: Page, point: readonly number[], metres: number): Promise<{ w: number; u: number; v: number } | null> {
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  await page.keyboard.press('f');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  let at: { w: number; u: number; v: number } | null = null;
  for (let k = 0; k < 60; k++) {
    await page.waitForTimeout(120);
    const m = await viewProj(page);
    at = m === null ? null : project(m, point);
    if (at !== null && Math.abs(at.w - metres) < 1.5) break;
    await page.mouse.wheel(0, at === null || at.w < metres ? 120 : -120);
  }
  return at;
}

const plantsStamp = async (page: Page): Promise<{ plants?: number; drawn?: number; impostors?: Record<string, unknown> } | null> =>
  ((JSON.parse((await page.locator('canvas.tl-viewport').getAttribute('data-voxels')) ?? 'null') as { plants?: Record<string, unknown> } | null)?.plants ?? null) as never;

export async function impostorHandoverScreen(page: Page, be: E2EBackend, deps: ImpostorScreenDeps, id: string, file: string): Promise<PictureResult> {
  const grown = await deps.grow();
  const box = (await page.locator('canvas.tl-viewport').boundingBox())!;
  const plants = (await deps.plants()).filter((q) => q.dressing === 'basic-woodland');
  const woodland = basicKitDressings().find((d) => d.dressingId === 'basic-woodland')!;
  const treeSpecies = woodland.species.findIndex((s) => s.model === 'basic-tree');
  const trees = plants.filter((q) => q.species === treeSpecies);
  // The tree in front: of the trees in the middle of the opening view, the nearest the eye.
  const m0 = await viewProj(page);
  const front = trees
    .map((q) => ({ q, p: m0 === null ? null : project(m0, q.at) }))
    .filter((x) => x.p !== null && x.p.u > 0.15 && x.p.u < 0.85 && x.p.v > 0.1 && x.p.v < 0.9)
    .sort((a, b) => a.p!.w - b.p!.w)[0]?.q ?? trees[0];
  if (front === undefined) return deps.shoot(page, file, { ok: false, what: `no tree of the Woodland grown (${plants.length} plants)` }, deps.facts('impostor-handover', { grown }), id, '');
  const radius = treeRadius();
  const scale = front.scale ?? 1;
  const centre = [front.at[0]!, front.at[1]! + radius * scale * 0.72, front.at[2]!];
  // A group at the crown's middle, framed (F keeps the view's turn), the view backed off until the tree stands VIEW_M away.
  const target = String((await mustCommand(be, 'createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Impostor tree', transform: { position: centre } }, { clientId: 'pictures' }))['createdId']);
  await deps.select(page, target);
  const at = await backTo(page, centre, VIEW_M);
  // The group goes (its gizmo would stand over the tree); the view stays where it was framed.
  await mustCommand(be, 'deleteEntity', { entityId: target }, { clientId: 'pictures' }).catch(() => undefined);
  const drawnModel = await deps.until(page, async () => ((await plantsStamp(page))?.drawn ?? 0) > 0 ? deps.settled(page) : 'no large plant drawn');
  const modelFile = file.replace(/\.png$/, '-model.png');
  await page.screenshot({ path: modelFile });
  const before = await plantsStamp(page);
  // The species given its impostor size: the switch at SWITCH_SHARE of the camera's distance, for this copy's size.
  const tanHalf = Math.tan((LOD_REFERENCE_FOV_DEG * Math.PI) / 360);
  const size = (radius * scale) / (tanHalf * SWITCH_SHARE * (at?.w ?? VIEW_M));
  const withSize: DressingDef = { ...woodland, species: woodland.species.map((s, i) => (i === treeSpecies ? { ...s, impostorSize: Number(size.toFixed(4)) } : s)) };
  await mustCommand(be, 'setDressing', { dressing: withSize }, { clientId: 'pictures' });
  const baked = await deps.until(page, async () => {
    const st = await plantsStamp(page);
    const imp = st?.impostors as { baked?: number; waiting?: number } | undefined;
    if ((imp?.baked ?? 0) === 0) return `the impostor not baked (${JSON.stringify(imp ?? null)})`;
    return deps.settled(page);
  });
  // The copies' cross-fade to the new level done.
  await page.waitForTimeout(1500);
  const impostorFile = file.replace(/\.png$/, '-impostor.png');
  await page.screenshot({ path: impostorFile });
  const after = await plantsStamp(page);
  // The two crops side by side: a square round the tree, about twice its height on the canvas.
  const m = await viewProj(page);
  const p = m === null ? null : project(m, centre);
  const treeShare = m === null ? 0.25 : (Math.abs(m[5]!) * radius * scale) / (p?.w ?? VIEW_M);
  const side = Math.round(Math.min(box.height, Math.max(240, 1.8 * treeShare * box.height)));
  const cx = box.x + (p?.u ?? 0.5) * box.width;
  const cy = box.y + (p?.v ?? 0.5) * box.height;
  const crop = { x: Math.round(Math.max(0, cx - side / 2)), y: Math.round(Math.max(0, cy - side / 2)), side };
  const data = (f: string): string => `data:image/png;base64,${readFileSync(f).toString('base64')}`;
  // Shown at least 560 px a side, each canvas pixel a block of pixels (the impostor's own resolution is what is judged).
  const k = Math.max(1, Math.ceil(560 / side));
  const page0 = page.viewportSize() ?? { width: 1600, height: 900 };
  const shown = side * k;
  const cell = (f: string, label: string): string => `<figure style="margin:0 8px;"><div style="width:${shown}px;height:${shown}px;image-rendering:pixelated;background:url(${data(f)}) -${crop.x * k}px -${crop.y * k}px / ${page0.width * k}px ${page0.height * k}px no-repeat;"></div><figcaption style="font:16px sans-serif;color:#eee;text-align:center;padding:6px">${label}</figcaption></figure>`;
  const composer = await page.context().newPage();
  await composer.setViewportSize({ width: shown * 2 + 48, height: shown + 60 });
  await composer.setContent(`<body style="margin:0;background:#222;display:flex;justify-content:center;padding-top:12px">${cell(modelFile, `model, ${Math.round(p?.w ?? VIEW_M)} m`)}${cell(impostorFile, `impostor (size ${size.toFixed(3)}), same place`)}</body>`);
  const wait: Wait = !drawnModel.ok ? drawnModel : baked;
  const shot = await deps.shoot(composer, file, wait, deps.facts('impostor-handover', { grown, tree: { id: front.id, at: front.at, scale }, radius, viewM: p?.w ?? null, impostorSize: size, switchShare: SWITCH_SHARE, crop, plantsBefore: before, plantsAfter: after, files: { model: modelFile, impostor: impostorFile } }), id, 'the tree drawn as its model, then the impostor baked and drawn at the same place, the Scene view settled');
  await composer.close();
  // The page opened again with the species already asking for its impostor: the bake is asked for as the page loads,
  // with the models' textures on their way (where the bake drawn at once kept them white); kept in the raw folder.
  await page.reload();
  // Framed on the stand from 10 m farther than the tree was: every tree of it past the switch.
  const mid = [0, 1, 2].map((k) => trees.reduce((n, q) => n + q.at[k]!, 0) / trees.length);
  await deps.until(page, async () => ((await page.locator('.tl-hierarchy__list li', { hasText: 'Stand view' }).count()) > 0 ? null : 'the stand\'s view not listed'), 30_000);
  await page.locator('.tl-hierarchy__list li', { hasText: 'Stand view' }).first().click();
  await backTo(page, mid, VIEW_M + 10);
  const reloaded = await deps.until(page, async () => {
    const imp = (await plantsStamp(page))?.impostors as { baked?: number } | undefined;
    return (imp?.baked ?? 0) === 0 ? 'the impostor not baked after the reload' : deps.settled(page);
  });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: file.replace(/\.png$/, '-reloaded.png') });
  (shot.facts as Record<string, unknown>)['reloaded'] = { settled: reloaded.ok, plants: await plantsStamp(page) };
  // The Woodland as the kit gave it.
  await mustCommand(be, 'setDressing', { dressing: woodland }, { clientId: 'pictures' }).catch(() => undefined);
  return shot;
}
