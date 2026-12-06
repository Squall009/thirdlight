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

import { makePng } from '../../tests/support/png-make';
import { boxMesh, cylinderMesh, rockGlb, sphereMesh, testModelGlb, testTreeGlb } from './prop-stamp-models';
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
 * A set of stamped objects the bench places (the stand, the Static props): its models made by code, written into
 * `folder` and imported; its stamp materials (`setMaterial`, then `setAssetOptions` `voxelStamp`) at voxel ids no cell
 * of the bench's world uses (the town's world holds cells of ids no material record names, its water is 5, which a
 * model's first stamp would otherwise take as free and repaint); its objects made Static by `createEntity`, named
 * from `prefix`.
 */
export interface StampedSet {
  readonly folder: string;
  readonly prefix: string;
  readonly models: Readonly<Record<string, () => Uint8Array>>;
  readonly materials: ReadonlyArray<{ readonly materialId: string; readonly name: string; readonly id: number; readonly colour: readonly [number, number, number] }>;
  /** Each model's two stamp materials (voxel ids of `materials`). */
  readonly stamps: Readonly<Record<string, { readonly solid: number; readonly cover: number }>>;
  readonly objects: ReadonlyArray<{ readonly model: string; readonly at: readonly [number, number, number]; readonly yaw: number; readonly scale: number }>;
  /**
   * A project material every model of the set draws with (`setAssetOptions` `materials` `*`), its textures images
   * made by code and imported with the models (absent: each model draws its own imported materials).
   */
  readonly material?: { readonly materialId: string; readonly name: string; readonly textures: Readonly<Record<string, { readonly file: string; readonly make: () => Uint8Array }>> };
}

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

/** The stand as a stamped set: the stamp materials bark and leaves for the trees, stone for the rocks. */
const STAND_SET: StampedSet = {
  folder: BENCH_STAND_FOLDER,
  prefix: BENCH_STAND_PREFIX,
  models: MODELS,
  materials: [
    { materialId: 'mat-bench-stand-bark', name: 'Bench stand bark', id: 200, colour: [0.35, 0.22, 0.12] },
    { materialId: 'mat-bench-stand-leaves', name: 'Bench stand leaves', id: 201, colour: [0.2, 0.5, 0.2] },
    { materialId: 'mat-bench-stand-stone', name: 'Bench stand stone', id: 202, colour: [0.5, 0.5, 0.5] },
  ],
  stamps: { 'stand-tree.glb': { solid: 200, cover: 201 }, 'stand-leafy.glb': { solid: 200, cover: 201 }, 'stand-rock.glb': { solid: 202, cover: 202 } },
  objects: BENCH_STAND.objects,
};

/**
 * A model of several parts in one material (a stack of three crates; a stall of four posts, a counter and a roof
 * board): each part its own node, so the page draws them as several meshes of one material, which static batching
 * merges into one draw when the object is Static. `_COL` its box.
 */
function partsGlb(name: string, colour: readonly [number, number, number], parts: ReadonlyArray<{ readonly mesh: ReturnType<typeof boxMesh> }>, col: { readonly min: readonly number[]; readonly max: readonly number[] }): Uint8Array {
  return testModelGlb([...parts.map((p, k) => ({ name: `${name}${k + 1}_LOD0`, mesh: p.mesh, material: 0 })), { name: `${name}_COL`, mesh: boxMesh(col.min, col.max) }], [{ name, colour }]);
}

/**
 * The Static props (the `static-props` camera's bench data, a run of its own): a crate stack and a market stall made
 * by code, each of several parts in one material, one object of each, Static and stamped, on the stand's lot (the
 * stand is not placed in that run). One object of a model each: two objects of one model would be drawn instanced,
 * not merged.
 */
export const BENCH_STATIC_PROPS: StampedSet = {
  folder: 'assets/bench-static-props',
  prefix: 'Bench static props ',
  models: {
    'props-crates.glb': () => partsGlb('crate', [0.55, 0.38, 0.2], [{ mesh: boxMesh([-1, 0, -0.5], [0, 1, 0.5]) }, { mesh: boxMesh([0.05, 0, -0.45], [0.95, 0.9, 0.45]) }, { mesh: boxMesh([-0.6, 1, -0.4], [0.2, 1.8, 0.4]) }], { min: [-1, 0, -0.5], max: [0.95, 1.8, 0.5] }),
    // Round posts and two melons on the counter dense enough that the import makes their levels of detail.
    'props-stall.glb': () => partsGlb('stall', [0.3, 0.42, 0.6], [...[[-1.4, -0.7], [1.4, -0.7], [-1.4, 0.7], [1.4, 0.7]].map(([x, z]) => ({ mesh: cylinderMesh(x!, z!, 0.08, 0, 2.4, 64) })), { mesh: boxMesh([-1.5, 0.9, -0.8], [1.5, 1.05, 0.8]) }, { mesh: boxMesh([-1.6, 2.4, -0.9], [1.6, 2.5, 0.9]) }, { mesh: sphereMesh([-0.6, 1.3, 0], 0.25, 24, 48) }, { mesh: sphereMesh([0.4, 1.28, 0.2], 0.22, 24, 48) }], { min: [-1.5, 0, -0.8], max: [1.5, 2.5, 0.8] }),
  },
  materials: [
    { materialId: 'mat-bench-props-crate', name: 'Bench props crate', id: 206, colour: [0.55, 0.38, 0.2] },
    { materialId: 'mat-bench-props-stall', name: 'Bench props stall', id: 207, colour: [0.3, 0.42, 0.6] },
  ],
  stamps: { 'props-crates.glb': { solid: 206, cover: 206 }, 'props-stall.glb': { solid: 207, cover: 207 } },
  // One textured project material for both (a shared trim's case: both models' parts in one merged draw).
  material: {
    materialId: 'mat-bench-props-trim',
    name: 'Bench props trim',
    textures: {
      map: { file: 'props-trim-colour.png', make: () => makePng(64, 64, (x, y) => (((x >> 3) + (y >> 3)) % 2 === 0 ? [150, 105, 60, 255] : [110, 80, 50, 255])) },
      normalMap: { file: 'props-trim-normal.png', make: () => makePng(64, 64, () => [128, 128, 255, 255]) },
      ormMap: { file: 'props-trim-orm.png', make: () => makePng(64, 64, () => [255, 200, 0, 255]) },
    },
  },
  objects: [
    { model: 'props-stall.glb', at: [-18, 0, 1], yaw: 15, scale: 1 },
    { model: 'props-crates.glb', at: [-15, 0, 3.5], yaw: 200, scale: 1 },
  ],
};

/** What the bench's backend calls answer (bench-cover.ts's api, less the pack). */
export interface BenchStandApi {
  raw(op: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  readonly projectDir: string;
}

const codeOf = (r: Record<string, unknown>): string | undefined => (r['error'] as { code?: string } | undefined)?.code;

/** A yaw (degrees) as a unit quaternion about the vertical. */
const yawQuat = (deg: number): [number, number, number, number] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];

/** The asset id an imported file was given (its sidecar's record). */
export function assetIdOf(projectDir: string, folder: string, file: string): string {
  const side = JSON.parse(readFileSync(join(projectDir, ...folder.split('/'), `${file}.tlasset`), 'utf8')) as { record?: { assetId?: string } };
  const id = side.record?.assetId;
  if (typeof id !== 'string') throw new Error(`the bench's ${file} has no asset id after its import`);
  return id;
}

/**
 * Places a stamped set (the bench stand by default); returns what was placed and the undo. A run before this one that
 * left its folder is refused (its files may be another run's assets): the folder is the set's alone.
 */
export async function placeBenchStand(b: BenchStandApi, log: (s: string) => void = console.log, set: StampedSet = STAND_SET): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const folder = join(b.projectDir, ...set.folder.split('/'));
  const what = set.prefix.trim().toLowerCase();
  if (existsSync(folder)) throw new Error(`the ${what}'s folder ${set.folder} is there already (a stopped run's?): take it out first`);
  mkdirSync(folder, { recursive: true });
  const sizes: Record<string, number> = {};
  const files: Array<[string, () => Uint8Array]> = [...Object.entries(set.models), ...Object.values(set.material?.textures ?? {}).map((t): [string, () => Uint8Array] => [t.file, t.make])];
  for (const [file, make] of files) {
    const bytes = make();
    writeFileSync(join(folder, file), bytes);
    sizes[file] = bytes.byteLength;
  }
  const steps: ('import' | 'material' | 'options' | 'object')[] = [];
  const out = async (): Promise<void> => {
    for (let k = steps.length - 1; k >= 0; k--) {
      const r = await b.raw('undo', {});
      if (r['ok'] !== true) {
        log(`${what}: NOT TAKEN OUT: undo of ${steps[k]!} ${k + 1} of ${steps.length} (${JSON.stringify(r).slice(0, 300)}); ${steps.slice(0, k + 1).join(', ')} still in the project`);
        return;
      }
    }
    rmSync(folder, { recursive: true, force: true });
    log(`${what}: taken out`);
  };
  try {
    const imp = await b.raw('importAssets', { folder: set.folder });
    if (imp['ok'] !== true) throw new Error(`the ${what}'s import: ${JSON.stringify(imp).slice(0, 400)}`);
    steps.push('import');
    const ids = Object.fromEntries(Object.keys(set.models).map((f) => [f, assetIdOf(b.projectDir, set.folder, f)])) as Record<string, string>;
    for (const m of set.materials) {
      const r = await b.raw('setMaterial', { material: stampMaterialRecord(m.materialId, m.name, m.id, m.colour) });
      if (r['ok'] !== true) throw new Error(`the ${what}'s ${m.materialId}: ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('material');
    }
    if (set.material !== undefined) {
      const textures = Object.fromEntries(Object.entries(set.material.textures).map(([slot, t]) => [slot, assetIdOf(b.projectDir, set.folder, t.file)]));
      const r = await b.raw('setMaterial', { material: { materialId: set.material.materialId, name: set.material.name, shader: 'standard', params: {}, textures } });
      if (r['ok'] !== true) throw new Error(`the ${what}'s ${set.material.materialId}: ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('material');
      for (const file of Object.keys(set.models)) {
        const o = await b.raw('setAssetOptions', { assetId: ids[file], materials: { '*': set.material.materialId } });
        if (o['ok'] !== true) throw new Error(`the ${what}'s ${file} material: ${JSON.stringify(o).slice(0, 400)}`);
        steps.push('options');
      }
    }
    for (const [file, stamp] of Object.entries(set.stamps)) {
      const r = await b.raw('setAssetOptions', { assetId: ids[file], voxelStamp: stamp });
      if (r['ok'] !== true) throw new Error(`the ${what}'s ${file} stamp materials: ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('options');
    }
    const stamped: Record<string, unknown>[] = [];
    for (const [n, o] of set.objects.entries()) {
      const r = await b.raw('createEntity', { sceneId: 'scene-main', kind: 'model', name: `${set.prefix}${n + 1}`, static: true, transform: { position: [...o.at], rotation: yawQuat(o.yaw), scale: [o.scale, o.scale, o.scale] }, model: { asset: { assetId: ids[o.model] } } });
      if (r['ok'] !== true) throw new Error(`the ${what}'s object ${n + 1}: ${codeOf(r) ?? ''} ${JSON.stringify(r).slice(0, 400)}`);
      steps.push('object');
      stamped.push({ model: o.model, props: r['props'] ?? null, followed: Array.isArray(r['followed']) ? (r['followed'] as unknown[]).length : 0 });
    }
    log(`${what}: ${set.objects.length} objects placed (${Object.keys(set.models).length} models imported)`);
    return { facts: { models: sizes, materials: set.materials, stamps: set.stamps, objects: set.objects, stamped }, undo: out };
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
