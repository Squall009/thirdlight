/**
 * Material seams on a neutral wainscot wall in the made yard (picture
 * `kit-seams`): a game's case (a wainscot under plaster, a tiled panel
 * beside it) rebuilt on neutral bench data. An L of wall stands free in the
 * yard's far corner: panelling in its lower rows, plaster above, and in the
 * long arm a tiled panel set into the plaster (a vertical seam at its side,
 * a horizontal one over it). A seam kit (one dado-rail mesh made here in
 * code, filling both seam slots, the vertical one by a rotation) is bound to
 * the panelling and the tile, never to the plaster, so every seam is dressed
 * once: by the panelling under the plaster and the tile, by the tile beside
 * and under the plaster, and once where panelling meets tile (one kit). Every
 * step is an ordinary command (the editor's and MCP's), on the yard's
 * project only.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { glbBytes } from '@thirdlight/shared';
import { mustCommand } from '../../tests/support/commands';
import type { E2EBackend } from '../../tests/e2e/backend';
import { VOXEL_ROLE } from '@thirdlight/voxel';
import { MAT } from './world-kit';

/** The wall's materials (voxel ids the yard does not use), the kit and the folder its model is imported from. */
export const BENCH_SEAMS = Object.freeze({ kit: 'bench-seams', folder: 'assets/bench-seams', panel: MAT.plank, plaster: MAT.plaster, tile: MAT.timber } as const);

/** The wall in cells: the long arm along x at z, the return along z at its +x end, rows 0 … top − 1 over the grass. */
const WALL = Object.freeze({ x0: 36, x1: 51, z: 50, z0: 44, top: 7, panelRows: 3, tile: { x0: 46, rows: [3, 5] as const } });

/**
 * The dado rail, 0.5 m along x in the seam slot's own orientation (metres from the anchor cell's centre: the seam on
 * the cell's top front edge, y 0.25, z 0.25): a bevelled profile standing 4.5 cm proud of the face and 7 cm tall, its
 * back 1 cm inside the wall and left open (hidden), its ends closed. 18 triangles, flat-shaded, no image: its look is
 * the model's own dark wood colour.
 */
export function dadoRailGlb(): { bytes: Uint8Array; triangles: number } {
  const profile: [number, number][] = [[0.24, 0.215], [0.275, 0.215], [0.295, 0.235], [0.295, 0.265], [0.275, 0.285], [0.24, 0.285]];
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], n: number[]): void => {
    const o = pos.length / 3;
    for (const [p, t] of [[a, [0, 0]], [b, [1, 0]], [c, [1, 1]], [d, [0, 1]]] as const) {
      pos.push(...p);
      nrm.push(...n);
      uv.push(...t);
    }
    idx.push(o, o + 1, o + 2, o, o + 2, o + 3);
  };
  // The sides between the profile's points (the back, from the last point to the first, stays open inside the wall).
  for (let k = 0; k + 1 < profile.length; k++) {
    const [z0, y0] = profile[k]!;
    const [z1, y1] = profile[k + 1]!;
    const len = Math.hypot(z1 - z0, y1 - y0);
    // Outward: the profile runs anticlockwise seen from +x, so the normal is the edge turned clockwise.
    const n = [0, -(z1 - z0) / len, (y1 - y0) / len];
    quad([-0.25, y0, z0], [0.25, y0, z0], [0.25, y1, z1], [-0.25, y1, z1], n);
  }
  // The two ends: a fan over the profile each, facing out along ∓x.
  for (const [x, sx] of [[-0.25, -1], [0.25, 1]] as const) {
    const o = pos.length / 3;
    for (const [z, y] of profile) {
      pos.push(x, y, z);
      nrm.push(sx, 0, 0);
      uv.push(z * 4, y * 4);
    }
    for (let k = 1; k + 1 < profile.length; k++) idx.push(...(sx > 0 ? [o, o + k + 1, o + k] : [o, o + k, o + k + 1]));
  }
  const f32 = (a: number[]): Uint8Array => new Uint8Array(new Float32Array(a).buffer);
  const parts = [f32(pos), f32(nrm), f32(uv), new Uint8Array(new Uint16Array(idx).buffer)];
  const offsets: number[] = [];
  let at = 0;
  for (const p of parts) {
    offsets.push(at);
    at += Math.ceil(p.byteLength / 4) * 4;
  }
  const bin = new Uint8Array(at);
  parts.forEach((p, k) => bin.set(p, offsets[k]!));
  const min = [0, 1, 2].map((a) => Math.min(...pos.filter((_, i) => i % 3 === a)));
  const max = [0, 1, 2].map((a) => Math.max(...pos.filter((_, i) => i % 3 === a)));
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'seam-horizontal_v0', mesh: 0 }],
    materials: [{ name: 'dado-rail', pbrMetallicRoughness: { baseColorFactor: [0.32, 0.19, 0.1, 1], metallicFactor: 0, roughnessFactor: 0.55 } }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length / 3, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count: pos.length / 3, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count: pos.length / 3, type: 'VEC2' },
      { bufferView: 3, componentType: 5123, count: idx.length, type: 'SCALAR' },
    ],
    bufferViews: parts.map((p, k) => ({ buffer: 0, byteOffset: offsets[k]!, byteLength: p.byteLength })),
    buffers: [{ byteLength: bin.byteLength }],
  };
  return { bytes: glbBytes(JSON.stringify(json), bin), triangles: idx.length / 3 };
}

/** The cube rotation that turns the horizontal seam's mesh into the vertical seam (the slot contract's share). */
const VERTICAL_FROM_HORIZONTAL = 9;

/**
 * Lays the wall in the yard's world (`world`), imports the rail and makes the seam kit, and binds it to the
 * panelling and the tile. Returns what a picture's facts record and the wall's middle in metres (what the view frames).
 */
export async function makeBenchSeams(be: E2EBackend, world: string): Promise<{ facts: Record<string, unknown>; middle: [number, number, number] }> {
  const cmd = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => mustCommand(be, op, args, { clientId: 'pictures' });
  const query = (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => be.command({ op, projectId: be.projectId, args });
  const s = BENCH_SEAMS;
  const rail = dadoRailGlb();
  const dir = join(be.projectDir, s.folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'dado-rail.glb'), rail.bytes);
  await cmd('importAssets', { folder: s.folder });
  const assets = ((await query('queryAssets', { limit: 100 })) as { assets: Array<{ assetId: string; sourcePath?: string }> }).assets;
  const model = assets.find((a) => a.sourcePath === `${s.folder}/dado-rail.glb`);
  if (model === undefined) throw new Error('the dado rail was not imported');
  const mesh = { assetId: model.assetId, digest: createHash('sha256').update(rail.bytes).digest('hex'), node: 'seam-horizontal_v0' };
  await cmd('setVoxelKit', { kit: { kitFormat: 1, voxelKitId: s.kit, name: 'Bench seams', version: 1, materialType: 'trim', slots: { 'seam-horizontal': { meshes: [{ mesh }] }, 'seam-vertical': { meshes: [{ mesh, rotation: VERTICAL_FROM_HORIZONTAL }] } } } });
  const mat = (materialId: string, name: string, color: string, id: number, kit?: string): Promise<unknown> => cmd('setMaterial', { material: { materialId, name, shader: 'standard', params: { color }, textures: {}, voxel: { id, use: 'construction', ...(kit !== undefined ? { kit } : {}) } } });
  await mat('mat-panel', 'Panelling', '#8a6a48', s.panel, s.kit);
  await mat('mat-plaster', 'Plaster', '#e6dfd0', s.plaster);
  await mat('mat-tile', 'Tile', '#6f8fa0', s.tile, s.kit);
  const fill = async (min: number[], max: number[], material: number, mode: 'add' | 'paint' = 'add'): Promise<void> => {
    const voxel = mode === 'add' ? { material, role: VOXEL_ROLE.wall, wetness: 0 } : { material, wetness: 0 };
    const r = await be.command({ op: 'editVoxels', projectId: be.projectId, args: { world, command: { v: 3, grid: 0, kind: 'fill', min, max, mode, voxel } } });
    if (r['ok'] !== true) throw new Error(`the wainscot wall: ${JSON.stringify(r).slice(0, 300)}`);
  };
  const w = WALL;
  const p = w.panelRows;
  // Panelling under plaster along both arms; the tiled panel set into the long arm's plaster.
  await fill([w.x0, 0, w.z], [w.x1, p - 1, w.z], s.panel);
  await fill([w.x0, p, w.z], [w.x1, w.top - 1, w.z], s.plaster);
  await fill([w.x1, 0, w.z0], [w.x1, p - 1, w.z - 1], s.panel);
  await fill([w.x1, p, w.z0], [w.x1, w.top - 1, w.z - 1], s.plaster);
  await fill([w.tile.x0, w.tile.rows[0], w.z], [w.x1, w.tile.rows[1], w.z], s.tile, 'paint');
  const middle: [number, number, number] = [((w.x0 + w.x1 + 1) / 2) * 0.5, (w.top / 2) * 0.5, (w.z + 0.5) * 0.5];
  return { facts: { kit: s.kit, model: model.assetId, railTriangles: rail.triangles, railBytes: rail.bytes.byteLength, wall: w, materials: { panel: s.panel, plaster: s.plaster, tile: s.tile } }, middle };
}
