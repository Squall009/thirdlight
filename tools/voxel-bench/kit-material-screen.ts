/**
 * The kit textured by a project material on the made yard's house (picture
 * `kit-material`): a game's case (its kit models carry no images; its sheet
 * is a texture set of its own) rebuilt on neutral bench data. The bench's
 * stone kit (kits/voxel-kit-stone.glb: placeholder pieces with UVs on the
 * draft trim layout and no image, no material) and a placeholder timber
 * sheet's three maps are imported from files as a game's are; a project
 * material wears the maps; the kit names that material and the house's
 * wall, roof and floor materials name the kit. Every step is an ordinary
 * command (the editor's and MCP's), on the yard's project only.
 */
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mustCommand } from '../../tests/support/commands';
import type { E2EBackend } from '../../tests/e2e/backend';
import { placeholderPng, placeholderSet } from './texture-sets';

/** The kit's id, the material its pieces draw, and the folder its files are imported from. */
export const BENCH_KIT_MATERIAL = Object.freeze({ kit: 'bench-kit', material: 'mat-kit-sheet', folder: 'assets/bench-kit', sheet: 'timber', size: 256 } as const);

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
  const dir = join(be.projectDir, k.folder);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(import.meta.dirname, 'kits', 'voxel-kit-stone.glb'), join(dir, 'kit-pieces.glb'));
  const maps = placeholderSet(k.sheet, k.size);
  for (const m of ['albedo', 'normal', 'orm'] as const) writeFileSync(join(dir, `sheet-${m}.png`), placeholderPng(maps[m], k.size));
  await cmd('importAssets', { folder: k.folder });
  const assets = ((await query('queryAssets', { limit: 1000 })) as { assets: Array<{ assetId: string; sourcePath?: string; textures?: Record<string, string> }> }).assets;
  const asset = (file: string): { assetId: string; textures?: Record<string, string> } => {
    const a = assets.find((x) => x.sourcePath === `${k.folder}/${file}`);
    if (a === undefined) throw new Error(`the kit's ${file} was not imported`);
    return a;
  };
  const model = asset('kit-pieces.glb');
  const textures = { map: asset('sheet-albedo.png').assetId, normalMap: asset('sheet-normal.png').assetId, ormMap: asset('sheet-orm.png').assetId };
  await cmd('setMaterial', { material: { materialId: k.material, name: 'Kit sheet', shader: 'standard', params: { roughness: 0.8 }, textures } });
  // The committed stone kit's slots, its meshes pointing at the imported model (the digest is the file's own).
  const stone = JSON.parse(readFileSync(join(import.meta.dirname, 'kits', 'stone.voxelkit.json'), 'utf8')) as { slots: Record<string, { meshes: Array<{ mesh: { assetId: string } }> }>; trimLayout?: string; jitter?: number };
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
