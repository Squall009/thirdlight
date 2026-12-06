/**
 * The kit textured by a project material on the made yard's house (picture
 * `kit-material`): a game's case (its kit models carry no images; its sheet
 * is a texture set of its own) rebuilt on neutral bench data. The bench's
 * stone kit (kits/voxel-kit-stone.glb: placeholder pieces with UVs on the
 * draft trim layout and no image, no material) and a placeholder timber
 * sheet laid out on that layout (kit-sheets.ts: each strip at real size),
 * its three maps, are imported from files as a game's are; a project
 * material wears the maps; the kit names that material and the house's
 * wall, roof and floor materials name the kit. Every step is an ordinary
 * command (the editor's and MCP's), on the yard's project only.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustCommand } from '../../tests/support/commands';
import type { E2EBackend } from '../../tests/e2e/backend';
import { kitTrimLayout } from '@thirdlight/project-model';
import { kitSheetPngs } from './kit-sheets';

/** The kit's id, the material its pieces draw, and the folder its files are imported from. */
export const BENCH_KIT_MATERIAL = Object.freeze({ kit: 'bench-kit', material: 'mat-kit-sheet', folder: 'assets/bench-kit', sheet: 'timber', size: 1024 } as const);

/** The materials of the yard's house that name the kit (wall, roof, floor and foundation). */
const DRESSED = ['mat-brick', 'mat-roof', 'mat-stone'];

/**
 * Makes the kit on the yard's project: imports the image-free GLB and the sheet's maps, sets the material and the
 * kit, and names the kit on the house's materials. Returns what a picture's facts record.
 */
export async function makeBenchKitMaterial(be: E2EBackend): Promise<Record<string, unknown>> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const query = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => be.command({ op, projectId: be.projectId, args });
  const k = BENCH_KIT_MATERIAL;
  // The committed kits, from the repository the bench runs in (the bench itself runs bundled from dist/).
  const kits = join(process.env['TL_VOXEL_BENCH_REPO'] ?? process.cwd(), 'tools', 'voxel-bench', 'kits');
  const dir = join(be.projectDir, k.folder);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(kits, 'voxel-kit-stone.glb'), join(dir, 'kit-pieces.glb'));
  const stone = JSON.parse(readFileSync(join(kits, 'stone.voxelkit.json'), 'utf8')) as { voxelKitId: string; slots: Record<string, { meshes: Array<{ mesh: { assetId: string } }> }>; trimLayout?: string };
  const layout = kitTrimLayout(stone);
  if (layout === undefined) throw new Error('the bench stone kit has no trim layout');
  const pngs = kitSheetPngs(layout, k.size, k.sheet);
  for (const m of ['albedo', 'normal', 'orm'] as const) writeFileSync(join(dir, `sheet-${m}.png`), pngs[m]);
  await cmd('importAssets', { folder: k.folder });
  const assets = ((await query('queryAssets', { limit: 100 })) as { assets: Array<{ assetId: string; sourcePath?: string; textures?: Record<string, string> }> }).assets;
  const asset = (file: string): { assetId: string; textures?: Record<string, string> } => {
    const a = assets.find((x) => x.sourcePath === `${k.folder}/${file}`);
    if (a === undefined) throw new Error(`the kit's ${file} was not imported`);
    return a;
  };
  const model = asset('kit-pieces.glb');
  const textures = { map: asset('sheet-albedo.png').assetId, normalMap: asset('sheet-normal.png').assetId, ormMap: asset('sheet-orm.png').assetId };
  await cmd('setMaterial', { material: { materialId: k.material, name: 'Kit sheet', shader: 'standard', params: { roughness: 0.8 }, textures } });
  // The committed stone kit's slots, its meshes pointing at the imported model (the digest is the file's own).
  for (const s of Object.values(stone.slots)) for (const m of s.meshes) m.mesh.assetId = model.assetId;
  await cmd('setVoxelKit', { kit: { kitFormat: 2, voxelKitId: k.kit, name: 'Bench kit', version: 1, materialType: 'stone', slots: stone.slots, ...(stone.trimLayout !== undefined ? { trimLayout: stone.trimLayout } : {}), material: k.material } });
  const game = (await query('queryGameConfig', { omit: ['dialogues'] })) as { materials?: Array<Record<string, unknown> & { materialId: string; voxel?: Record<string, unknown> }> };
  for (const id of DRESSED) {
    const m = game.materials?.find((x) => x.materialId === id);
    if (m?.voxel === undefined) throw new Error(`the yard has no voxel material ${id}`);
    await cmd('setMaterial', { material: { ...m, voxel: { ...m.voxel, kit: k.kit } } });
  }
  return { kit: k.kit, material: k.material, model: model.assetId, modelImages: Object.keys(model.textures ?? {}).length, textures, dressed: DRESSED, slots: Object.keys(stone.slots).length };
}

/** What a kit look screen changes on the kit-dressed house for its picture: the kit's material glowing, or the house's dressed materials charred. */
export type BenchKitLook = 'glow' | 'burnt';

/** The kit material's glow for its picture (sRGB colour, intensity). */
const GLOW = Object.freeze({ emissive: '#ff8a30', emissiveIntensity: 3 });
/** The colour a charred material takes for its picture (as a burnt material instance's). */
const CHARRED = '#3a3430';

/**
 * Changes the yard's kit-dressed house for a kit look picture (the kit made first when E22 did not run): `glow` sets
 * the kit's material's emissive, `burnt` the dressed materials' colour; gives back what it changed and the restore
 * (the records as they were, by `setMaterial`).
 */
export async function benchKitLook(be: E2EBackend, look: BenchKitLook): Promise<{ readonly facts: Record<string, unknown>; restore(): Promise<void> }> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const materials = async (): Promise<Array<Record<string, unknown> & { materialId: string; params?: Record<string, unknown> }>> => ((await be.command({ op: 'queryGameConfig', projectId: be.projectId, args: { omit: ['dialogues'] } })) as { materials?: Array<Record<string, unknown> & { materialId: string; params?: Record<string, unknown> }> }).materials ?? [];
  let made: Record<string, unknown> | null = null;
  if (!(await materials()).some((m) => m.materialId === BENCH_KIT_MATERIAL.material)) made = await makeBenchKitMaterial(be);
  const ids = look === 'glow' ? [BENCH_KIT_MATERIAL.material] : DRESSED;
  const was = (await materials()).filter((m) => ids.includes(m.materialId));
  for (const m of was) await cmd('setMaterial', { material: { ...m, params: { ...(m.params ?? {}), ...(look === 'glow' ? GLOW : { color: CHARRED }) } } });
  return {
    facts: { look, materials: ids, ...(look === 'glow' ? GLOW : { color: CHARRED }), ...(made !== null ? { made } : {}) },
    restore: async () => {
      for (const m of was) await cmd('setMaterial', { material: m });
    },
  };
}
