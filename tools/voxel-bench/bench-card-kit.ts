/**
 * A card kit dressing kept off a box as bench data (the `cards-box` camera's, run `cards`): one model file of three
 * foliage card pieces made by code (`fern`, `tuft` and `bloom`: upright cards, a low wide green clump, a small yellow
 * one and a tall pink one, each at the file's origin, opaque so each shows its own colour), imported into the project, a dressing whose one cover species names the `bloom` piece
 * alone and an `outside` area box over a patch of an empty lot, and the town's grass naming that dressing. The
 * picture shows a species naming one piece of a many-piece file and an area box: only the pink cards grow (never the kit's other pieces planted on the same spot),
 * and none inside the box. Placed through the commands before Play and taken out after by the project's undo (the
 * folder removed).
 *
 * Engine-owned test data for the picture set, not a product feature.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { assetIdOf } from './bench-stand';
import { cardsMesh, joinMeshes, testModelGlb } from './prop-stamp-models';

/** The kit's folder and file, the dressing, the piece its species names, the material given the dressing and the box kept out of. */
export const BENCH_CARD_KIT = Object.freeze({
  folder: 'assets/bench-card-kit',
  file: 'card-kit.glb',
  dressingId: 'bench-card-kit',
  piece: 'bloom',
  materialId: 'voxel-grass',
  box: Object.freeze({ grow: 'outside', min: Object.freeze([-63, -6, 1.5] as const), max: Object.freeze([-55, 6, 8.5] as const) }),
} as const);

/** A clump of crossed cards `w` wide and `h` tall round the origin. */
const clump = (w: number, h: number, spacing: number): ReturnType<typeof cardsMesh> => {
  const a = cardsMesh([-w / 2, 0, -w / 4], [w / 2, h, w / 4], spacing);
  // The same cards turned a quarter about up (x and z swapped, winding kept by reversing each card's triangles).
  const b = { pos: [] as number[], idx: [] as number[] };
  for (let i = 0; i < a.pos.length; i += 3) b.pos.push(a.pos[i + 2]!, a.pos[i + 1]!, a.pos[i]!);
  for (let t = 0; t < a.idx.length; t += 3) b.idx.push(a.idx[t]!, a.idx[t + 2]!, a.idx[t + 1]!);
  return joinMeshes(a, b);
};

/** The kit: three pieces of cut-out cards, each its own `<piece>_LOD0` node at the file's origin. */
export function cardKitGlb(): Uint8Array {
  return testModelGlb([
    { name: 'fern_LOD0', mesh: clump(0.6, 0.35, 0.12), material: 0 },
    { name: 'tuft_LOD0', mesh: clump(0.25, 0.2, 0.08), material: 1 },
    { name: 'bloom_LOD0', mesh: clump(0.3, 0.55, 0.1), material: 2 },
  ], [
    { name: 'fern', colour: [0.15, 0.45, 0.12] },
    { name: 'tuft', colour: [0.75, 0.7, 0.15] },
    { name: 'bloom', colour: [0.95, 0.25, 0.6] },
  ]);
}

/** The bench's dressing: one cover species, the kit's bloom piece alone, kept out of the box. */
export function cardKitDressing(model: string): Record<string, unknown> {
  const k = BENCH_CARD_KIT;
  return { dressingFormat: 1, dressingId: k.dressingId, name: 'Bench card kit', species: [{ model, piece: k.piece, class: 'cover', density: 3, scale: [0.8, 1.3], conditions: { waterDepth: { max: 0 }, area: [{ grow: k.box.grow, min: [...k.box.min], max: [...k.box.max] }] } }] };
}

/**
 * Places the kit, the dressing and the grass naming it through `raw` (a command answered as JSON); returns what was
 * placed and the undo. A folder left by a stopped run is refused (its files may be another run's assets).
 */
export async function placeBenchCardKit(b: { readonly raw: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>; readonly projectDir: string }): Promise<{ readonly facts: Record<string, unknown>; undo(): Promise<void> }> {
  const k = BENCH_CARD_KIT;
  const folder = join(b.projectDir, ...k.folder.split('/'));
  if (existsSync(folder)) throw new Error(`the bench card kit's folder ${k.folder} is there already (a stopped run's?): take it out first`);
  mkdirSync(folder, { recursive: true });
  const glb = cardKitGlb();
  writeFileSync(join(folder, k.file), glb);
  let steps = 0;
  const undo = async (): Promise<void> => {
    for (; steps > 0; steps--) {
      const r = await b.raw('undo', {});
      if (r['ok'] !== true) throw new Error(`the bench card kit: undo ${steps} not taken (${JSON.stringify(r).slice(0, 300)})`);
    }
    rmSync(folder, { recursive: true, force: true });
  };
  try {
    const must = async (op: string, args: Record<string, unknown>): Promise<void> => {
      const r = await b.raw(op, args);
      if (r['ok'] !== true) throw new Error(`the bench card kit's ${op}: ${JSON.stringify(r).slice(0, 400)}`);
      steps += 1;
    };
    await must('importAssets', { folder: k.folder });
    const model = assetIdOf(b.projectDir, k.folder, k.file);
    const dressing = cardKitDressing(model);
    await must('setDressing', { dressing });
    const file = join(b.projectDir, 'assets', 'materials', `${k.materialId}.material.json`);
    const record = (JSON.parse(readFileSync(file, 'utf8')) as { data: Record<string, unknown> & { voxel?: Record<string, unknown> } }).data;
    await must('setMaterial', { material: { ...record, voxel: { ...record.voxel, dressing: k.dressingId } } });
    return { facts: { model, piece: k.piece, pieces: ['fern', 'tuft', 'bloom'], glbBytes: glb.byteLength, box: k.box, material: k.materialId }, undo };
  } catch (e) {
    await undo().catch(() => undefined);
    throw e;
  }
}
