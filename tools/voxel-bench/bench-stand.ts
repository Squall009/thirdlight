/**
 * The bench stand (the stand cameras of light-shots' cover run): stamped trees and rocks on an empty lot of the
 * town, placed through the commands a designer's tools send, so their cells are the world's prop overlay, their
 * models are drawn to the detail reach and the cover grows round their feet. The models are made by code with
 * `_COL` parts (prop-stamp-models.ts: the test tree with a dense crown and with leaf cards cut to 40 %, and a rock),
 * written into a folder of the game folder and imported (`importAssets`, one undo step), given their stamp materials
 * (three `setMaterial`, three `setAssetOptions`), then each object is made Static by `createEntity` (one undo step
 * each). Taken out after the run by the project's undo, newest first, and the written files removed.
 *
 * Engine-owned test data for pictures, not a product feature (the starter art is the Basic Kit's).
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { stampMaterialRecord } from '@thirdlight/project-model';

import { VOXEL_SIZE_M } from '@thirdlight/voxel';

import { rockGlb, testTreeGlb } from './prop-stamp-models';
import { MAT } from './world-kit';

/** The folder of the game folder the stand's models are written into and imported from. */
export const BENCH_STAND_FOLDER = 'assets/bench-stand';

/** The stand's models: file name → its bytes' maker. */
const MODELS = Object.freeze({
  'stand-tree.glb': () => testTreeGlb({ kind: 'dense' }),
  'stand-leafy.glb': () => testTreeGlb({ kind: 'cards', mask: 0.4 }),
  'stand-rock.glb': () => rockGlb([-0.8, 0, -0.6], [0.8, 1.2, 0.6], false, { min: [-0.8, 0, -0.6], max: [0.8, 1.2, 0.6] }),
});
type StandModel = keyof typeof MODELS;

/**
 * The stand's stamp materials, set on each model before its first object (`setMaterial`, then `setAssetOptions`
 * `voxelStamp`) at voxel ids no cell of the bench's world uses: the town's world holds cells of ids no material
 * record names (its water is 5), which a model's first stamp would otherwise take as free and repaint.
 */
const STAND_MATERIALS = Object.freeze([
  { materialId: 'mat-bench-stand-bark', name: 'Bench stand bark', id: 200, colour: [0.35, 0.22, 0.12] },
  { materialId: 'mat-bench-stand-leaves', name: 'Bench stand leaves', id: 201, colour: [0.2, 0.5, 0.2] },
  { materialId: 'mat-bench-stand-stone', name: 'Bench stand stone', id: 202, colour: [0.5, 0.5, 0.5] },
] as const);
/** Each model's two stamp materials (voxel ids of {@link STAND_MATERIALS}). */
const STAMPS: Readonly<Record<StandModel, { readonly solid: number; readonly cover: number }>> = Object.freeze({
  'stand-tree.glb': { solid: 200, cover: 201 },
  'stand-leafy.glb': { solid: 200, cover: 201 },
  'stand-rock.glb': { solid: 202, cover: 202 },
});

/**
 * The stand on lot (5, 6) of the town (x −28 … −8 m, z −8 … 12 m: its house is turned, so the world grid holds
 * grass there; no fence, no pond), on the ground's top (0 m): six trees and four rocks at their own scales and yaws.
 */
export const BENCH_STAND = Object.freeze({
  lot: Object.freeze({ i: 5, j: 6 }),
  objects: Object.freeze([
    { model: 'stand-tree.glb', at: [-22, 0, -3], yaw: 0, scale: 1 },
    { model: 'stand-tree.glb', at: [-17.5, 0, 0.5], yaw: 40, scale: 1.25 },
    { model: 'stand-tree.glb', at: [-13, 0, -2.5], yaw: 75, scale: 0.8 },
    { model: 'stand-leafy.glb', at: [-20.5, 0, 5], yaw: 130, scale: 1.1 },
    { model: 'stand-leafy.glb', at: [-15, 0, 6.5], yaw: 200, scale: 0.9 },
    { model: 'stand-tree.glb', at: [-24.5, 0, 2.5], yaw: 260, scale: 1.4 },
    { model: 'stand-rock.glb', at: [-18.5, 0, -4.5], yaw: 20, scale: 1 },
    { model: 'stand-rock.glb', at: [-16, 0, -2.8], yaw: 65, scale: 1.5 },
    { model: 'stand-rock.glb', at: [-23, 0, 7.5], yaw: 110, scale: 0.8 },
    { model: 'stand-rock.glb', at: [-11.5, 0, 4], yaw: 160, scale: 1.2 },
  ] as ReadonlyArray<{ readonly model: StandModel; readonly at: readonly [number, number, number]; readonly yaw: number; readonly scale: number }>),
});

/** The name each stand object is made with (a stopped run's leftovers are found by it). */
export const BENCH_STAND_PREFIX = 'Bench stand ';

/** What the bench's backend calls answer (bench-cover.ts's api, less the pack). */
export interface BenchStandApi {
  raw(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  readonly projectDir: string;
}

const codeOf = (r: Record<string, unknown>): string | undefined => (r['error'] as { code?: string } | undefined)?.code;

/** A yaw (degrees) as a unit quaternion about the vertical. */
const yawQuat = (deg: number): [number, number, number, number] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];

/** The asset id an imported file was given (its sidecar's record). */
function assetIdOf(projectDir: string, file: string): string {
  const side = JSON.parse(readFileSync(join(projectDir, ...BENCH_STAND_FOLDER.split('/'), `${file}.tlasset`), 'utf8')) as { record?: { assetId?: string } };
  const id = side.record?.assetId;
  if (typeof id !== 'string') throw new Error(`the bench stand's ${file} has no asset id after its import`);
  return id;
}

/**
 * Places the bench stand; returns what was placed and the undo. A run before this one that left its folder is
 * refused (its files may be another run's assets): the folder is the stand's alone.
 */
export async function placeBenchStand(b: BenchStandApi, log: (s: string) => void = console.log): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const folder = join(b.projectDir, ...BENCH_STAND_FOLDER.split('/'));
  if (existsSync(folder)) throw new Error(`the bench stand's folder ${BENCH_STAND_FOLDER} is there already (a stopped run's?): take it out first`);
  mkdirSync(folder, { recursive: true });
  const sizes: Record<string, number> = {};
  for (const [file, make] of Object.entries(MODELS)) {
    const bytes = make();
    writeFileSync(join(folder, file), bytes);
    sizes[file] = bytes.byteLength;
  }
  const steps: ('import' | 'material' | 'options' | 'object')[] = [];
  const out = async (): Promise<void> => {
    for (let k = steps.length - 1; k >= 0; k--) {
      const r = await b.raw('undo', {});
      if (r['ok'] !== true) {
        log(`bench stand: NOT TAKEN OUT: undo of ${steps[k]!} ${k + 1} of ${steps.length} (${JSON.stringify(r).slice(0, 300)}); ${steps.slice(0, k + 1).join(', ')} still in the project`);
        return;
      }
    }
    rmSync(folder, { recursive: true, force: true });
    log('bench stand: taken out');
  };
  try {
    const imp = await b.raw('importAssets', { folder: BENCH_STAND_FOLDER });
    if (imp['ok'] !== true) throw new Error(`the bench stand's import: ${JSON.stringify(imp).slice(0, 400)}`);
    steps.push('import');
    const ids = Object.fromEntries(Object.keys(MODELS).map((f) => [f, assetIdOf(b.projectDir, f)])) as Record<StandModel, string>;
    for (const m of STAND_MATERIALS) {
      const r = await b.raw('setMaterial', { material: stampMaterialRecord(m.materialId, m.name, m.id, m.colour) });
      if (r['ok'] !== true) throw new Error(`the bench stand's ${m.materialId}: ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('material');
    }
    for (const [file, stamp] of Object.entries(STAMPS)) {
      const r = await b.raw('setAssetOptions', { assetId: ids[file as StandModel], voxelStamp: stamp });
      if (r['ok'] !== true) throw new Error(`the bench stand's ${file} stamp materials: ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('options');
    }
    const stamped: Record<string, unknown>[] = [];
    for (const [n, o] of BENCH_STAND.objects.entries()) {
      const r = await b.raw('createEntity', { sceneId: 'scene-main', kind: 'model', name: `${BENCH_STAND_PREFIX}${n + 1}`, static: true, transform: { position: [...o.at], rotation: yawQuat(o.yaw), scale: [o.scale, o.scale, o.scale] }, model: { asset: { assetId: ids[o.model] } } });
      if (r['ok'] !== true) throw new Error(`the bench stand's object ${n + 1}: ${codeOf(r) ?? ''} ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('object');
      stamped.push({ model: o.model, props: r['props'] ?? null, followed: Array.isArray(r['followed']) ? (r['followed'] as unknown[]).length : 0 });
    }
    log(`bench stand: ${BENCH_STAND.objects.length} objects placed (${Object.keys(MODELS).length} models imported)`);
    return { facts: { lot: BENCH_STAND.lot, models: sizes, materials: STAND_MATERIALS, stamps: STAMPS, objects: BENCH_STAND.objects, stamped }, undo: out };
  } catch (e) {
    await out();
    throw e;
  }
}

// ---- the rule-grown woods beside the stand (placed by the cover run, or by hand with stand-woods-cli.ts) --------

/**
 * The patch (world metres, its cells from the least corner up to the greatest; on the stand's lot round its west half,
 * ahead of the near camera), the folder the tree is imported from, its stamp materials, the dressing, the instance of
 * the town's grass painted over the patch's top cells, and the large species. The species is sparse on purpose (a
 * candidate costs its column's read wherever it stands, over every tile); its seed puts four candidates in
 * the patch.
 */
export const STAND_WOODS = Object.freeze({
  patch: Object.freeze({ x0: -28, x1: -16, z0: -8, z1: 2 }),
  folder: 'assets/bench-woods',
  file: 'woods-tree.glb',
  stamp: Object.freeze([
    { materialId: 'mat-bench-woods-bark', name: 'Bench woods bark', id: 204, colour: [0.35, 0.22, 0.12] as const },
    { materialId: 'mat-bench-woods-leaves', name: 'Bench woods leaves', id: 205, colour: [0.2, 0.5, 0.2] as const },
  ]),
  dressing: 'bench-woods',
  material: Object.freeze({ materialId: 'mat-bench-woods-floor', name: 'Bench woods floor', id: 203, instanceOf: 'voxel-grass' }),
  species: Object.freeze({ class: 'large', density: 0.015, spacing: 3, scale: [0.55, 0.85] as const, seed: 26 }),
});

/** The paint of the patch's top cells with `material` (one stroke; each cell keeps its role). */
export function standWoodsPaint(material: number): Record<string, unknown> {
  const c = (v: number): number => Math.round(v / VOXEL_SIZE_M);
  const p = STAND_WOODS.patch;
  return { v: 3, grid: 0, kind: 'fill', min: [c(p.x0), -1, c(p.z0)], max: [c(p.x1) - 1, -1, c(p.z1) - 1], mode: 'paint', voxel: { material, wetness: 0 } };
}

/** What the woods' calls answer: bench-cover.ts's api, less the pack (`settleFar`: the world's far cache read). */
export interface StandWoodsApi extends BenchStandApi {
  settleFar?(): Promise<unknown>;
}

/** A woods command: its answer, or a throw naming the step (`no_change`: done already). */
const woodsCommand = (b: StandWoodsApi) => async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await b.raw(op, args);
  if (r['ok'] !== true && codeOf(r) !== 'no_change') throw new Error(`the stand woods' ${op}: ${JSON.stringify(r).slice(0, 400)}`);
  return r;
};

/**
 * Takes the stand's woods out of `world` ({@link placeStandWoods}'s removal; also what a stopped run left): the patch
 * painted back to grass, then the material, the dressing, the tree and its two stamp materials deleted, newest first,
 * the folder removed, and the far cache read once so the backend builds what changed before it is stopped.
 */
export async function removeStandWoods(b: StandWoodsApi, world: string, log: (s: string) => void = console.log): Promise<void> {
  const W = STAND_WOODS;
  const command = woodsCommand(b);
  const folder = join(b.projectDir, ...W.folder.split('/'));
  const sidecar = join(folder, `${W.file}.tlasset`);
  const tree = existsSync(sidecar) ? (JSON.parse(readFileSync(sidecar, 'utf8')) as { record?: { assetId?: string } }).record?.assetId : undefined;
  await command('editVoxels', { world, command: standWoodsPaint(MAT.grass) });
  await command('deleteMaterial', { materialId: W.material.materialId });
  await command('deleteDressing', { dressingId: W.dressing });
  if (tree !== undefined) await command('deleteAsset', { assetId: tree });
  for (const m of [...W.stamp].reverse()) await command('deleteMaterial', { materialId: m.materialId });
  rmSync(folder, { recursive: true, force: true });
  await b.settleFar?.().catch((e: unknown) => log(`stand woods: the far cache was not read after the removal: ${String(e)}`));
  log('stand woods: taken out');
}

/**
 * Places the stand's rule-grown woods in `world`: the tree made by code with `_COL` parts (the dense test tree)
 * imported into {@link STAND_WOODS}' folder with its two stamp materials, a dressing whose one large species is that
 * tree, an instance of the town's grass naming it, and one paint of the patch with that instance; the large-plant
 * set grows its trees there, stamped into the overlay and drawn as stored copies, never scene objects.
 *
 * Taken out by `remove`, not by the undo: it paints the patch back to grass and deletes what was made (a table with no
 * large species writes no tile job), each a command of its own, newest first, so it is placed before the bench's
 * undo-taken parts and removed after them. Then the far cache is read once, so the backend builds what changed
 * before it is stopped. A folder a stopped run left is refused before anything is written.
 */
export async function placeStandWoods(b: StandWoodsApi, world: string, log: (s: string) => void = console.log): Promise<{ readonly facts: Record<string, unknown>; remove(): Promise<void> }> {
  const W = STAND_WOODS;
  const folder = join(b.projectDir, ...W.folder.split('/'));
  if (existsSync(folder)) throw new Error(`the stand woods' folder ${W.folder} is there already (a stopped run's?): take it out first`);
  const command = woodsCommand(b);
  const remove = (): Promise<void> => removeStandWoods(b, world, log);
  mkdirSync(folder, { recursive: true });
  try {
    return await growStandWoods(b, world, folder, command, remove, log);
  } catch (e) {
    // What a failed step left is taken out as far as it goes (a step not made refuses its removal: that stops it).
    await remove().catch((err: unknown) => log(`stand woods: not all taken out after a failed placing: ${String(err)}`));
    throw e;
  }
}

/** The woods' placing steps after their folder is made (placeStandWoods). */
async function growStandWoods(b: StandWoodsApi, world: string, folder: string, command: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>, remove: () => Promise<void>, log: (s: string) => void): Promise<{ readonly facts: Record<string, unknown>; remove(): Promise<void> }> {
  const W = STAND_WOODS;
  writeFileSync(join(folder, W.file), testTreeGlb({ kind: 'dense' }));
  await command('importAssets', { folder: W.folder });
  const side = JSON.parse(readFileSync(join(folder, `${W.file}.tlasset`), 'utf8')) as { record?: { assetId?: string } };
  const tree = side.record?.assetId;
  if (typeof tree !== 'string') throw new Error('the stand woods\' tree has no asset id after its import');
  for (const m of W.stamp) await command('setMaterial', { material: stampMaterialRecord(m.materialId, m.name, m.id, m.colour) });
  await command('setAssetOptions', { assetId: tree, voxelStamp: { solid: W.stamp[0]!.id, cover: W.stamp[1]!.id } });
  await command('setDressing', { dressing: { dressingFormat: 1, dressingId: W.dressing, name: 'Bench woods', species: [{ model: tree, ...W.species, scale: [...W.species.scale] }] } });
  const t0 = performance.now();
  const named = await command('setMaterial', { material: { materialId: W.material.materialId, name: W.material.name, shader: 'standard', params: {}, textures: {}, instanceOf: W.material.instanceOf, voxel: { id: W.material.id, dressing: W.dressing } } });
  const table = ((named['plants'] as Array<{ tiles: number; ms: number }> | undefined) ?? [])[0];
  log(`stand woods: the material named in ${((performance.now() - t0) / 1000).toFixed(1)} s, ${table?.tiles ?? 0} tiles made again`);
  const painted = await command('editVoxels', { world, command: standWoodsPaint(W.material.id) });
  const grown = ((painted['plants'] as Array<{ plants: number; written: string[] }> | undefined) ?? [])[0];
  log(`stand woods: patch painted, ${grown?.plants ?? 0} plants in the world, tiles written ${JSON.stringify(grown?.written ?? [])}`);
  return { facts: { tree, named: table ?? null, grown: grown ?? null }, remove };
}
