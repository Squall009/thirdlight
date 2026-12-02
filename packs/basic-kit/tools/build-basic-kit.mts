/**
 * The Basic Kit: the engine's neutral starter content. It holds a
 * placeholder door, starter ground cover for voxel worlds and starter large
 * plants. A project gets it as ordinary items (`POST …/packs/basic-kit`, the
 * editor's Create → Basic Kit): `pack.json` lists its asset files and the
 * commands that make the rest.
 *
 * The script (1) builds the door's GLB (render levels LOD0–2 and a `_COL`
 * collision mesh, UV'd in strip space against the rows of
 * `source/layout.json`, the trim sheet the door was drawn for; the door wears
 * its own grey material), (2) takes the starter cover plants from the Blender
 * output of `cover-plants.py` when its folder is given (`--cover <dir>`: the
 * four models are copied, their one colour atlas encoded to KTX2, the
 * script's manifest kept as `source/cover-plants.json`), (3) takes the
 * starter large plants from `large-plants.py`'s output when its folder is
 * given (`--large <dir>`: a tree, a bush and a rock with `_COL` collision,
 * the plants' atlas and the rock's baked maps encoded to KTX2, the manifest
 * kept as `source/large-plants.json`), and (4) writes `pack.json`, with the
 * cover's two materials, the large plants' three, the three starter
 * dressings (Meadow, Shore, Gravel) that name the cover plants, the
 * Woodland that grows the large ones, and the fluids' effects (splash, wake,
 * mist: project-model `FLUID_EFFECTS`, which the engine plays by id) with
 * the soft round sprite their particles draw (made here, encoded to KTX2).
 * Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild packs/basic-kit/tools/build-basic-kit.mts --bundle --platform=node \
 *     --format=esm --external:ktx2-encoder --outfile=node_modules/.cache/tl-basic-kit.mjs \
 *     && node node_modules/.cache/tl-basic-kit.mjs [--cover <dir>] [--large <dir>]
 * The plants first: `bpipe packs/basic-kit/tools/cover-plants.py --out <dir>` and
 * `bpipe packs/basic-kit/tools/large-plants.py --out <dir>`.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';

import * as ktx2 from 'ktx2-encoder';
import { FLUID_EFFECT_SPRITE, FLUID_EFFECTS, FOLIAGE_NEAR_METRES, type DressingDef, type MaterialDef } from '@thirdlight/project-model';
import { decodePngRgba } from '@thirdlight/project-model/png';
import { trimRowOf, trimRowV, trimSheetFromLayout, type TrimSheet } from '@thirdlight/project-model/trim-sheet';

// Bundled elsewhere, so the pack folder comes from the working directory (the repo root).
const ROOT = resolve('packs', 'basic-kit');
const ASSETS = join(ROOT, 'assets');

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/* --------------------------------------------------------------- ids --- */

/** Every item the kit adds; `basic-` keeps them clear of a project's own names. */
export const IDS = {
  kit: 'basic-kit',
  door: 'basic-door',
  cover: 'basic-cover',
  coverStone: 'basic-cover-stone',
  coverAlbedo: 'basic-cover-albedo',
  grass: 'basic-grass',
  flower: 'basic-flower',
  reed: 'basic-reed',
  pebbles: 'basic-pebbles',
  meadow: 'basic-meadow',
  shore: 'basic-shore',
  gravel: 'basic-gravel',
  tree: 'basic-tree',
  bush: 'basic-bush',
  rock: 'basic-rock',
  bark: 'basic-bark',
  leaves: 'basic-leaves',
  rockMaterial: 'basic-rock-stone',
  plantsAlbedo: 'basic-plants-albedo',
  plantsNormal: 'basic-plants-normal',
  rockAlbedo: 'basic-rock-albedo',
  rockNormal: 'basic-rock-normal',
  woodland: 'basic-woodland',
} as const;

/** Where the kit's own files come from (no downloaded or third-party content). */
const SOURCE = {
  note: 'Original content: the door built by this script, the plants modelled by cover-plants.py and large-plants.py in Blender (the art-factory pipeline, bpipe).',
};

/* --------------------------------------------------------------- GLB --- */

class BinWriter {
  bytes: number[] = [];
  push(data: Uint8Array): { offset: number; length: number } {
    const offset = Math.ceil(this.bytes.length / 4) * 4;
    while (this.bytes.length < offset) this.bytes.push(0);
    for (const b of data) this.bytes.push(b);
    return { offset, length: data.length };
  }
  padded(): Uint8Array {
    const out = new Uint8Array(Math.ceil(this.bytes.length / 4) * 4);
    out.set(this.bytes, 0);
    return out;
  }
}

function packGlb(jsonText: string, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(jsonText);
  const jsonPadded = new Uint8Array(Math.ceil(jsonBytes.length / 4) * 4);
  jsonPadded.set(jsonBytes, 0);
  jsonPadded.fill(0x20, jsonBytes.length);
  const total = 12 + 8 + jsonPadded.length + 8 + bin.length;
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true);
  v.setUint32(4, 2, true);
  v.setUint32(8, total, true);
  v.setUint32(12, jsonPadded.length, true);
  v.setUint32(16, 0x4e4f534a, true);
  out.set(jsonPadded, 20);
  const binHeader = 20 + jsonPadded.length;
  v.setUint32(binHeader, bin.length, true);
  v.setUint32(binHeader + 4, 0x004e4942, true);
  out.set(bin, binHeader + 8);
  return out;
}

type V3 = [number, number, number];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The sheet's row table, imported from the Texture Designer's layout as the editor imports one: pieces are UV'd against it. */
function readSheet(): TrimSheet {
  const layout = JSON.parse(readFileSync(join(ROOT, 'source', 'layout.json'), 'utf8')) as unknown;
  const r = trimSheetFromLayout(layout);
  if (!r.ok) throw new Error(`layout.json: ${r.message}`);
  return r.sheet;
}
/** Set in main (after the layout may have been written). */
let SPEC: TrimSheet;

/** One primitive's triangles, built a quad at a time. */
class Prim {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  idx: number[] = [];
  get triangles(): number {
    return this.idx.length / 3;
  }
  /**
   * A rectangle from `corner` spanning `a` (u: along) and `b` (v: across) metres, facing `normal`. On the trim
   * material it wears `slot`'s row: u = metres along ÷ 4 from `u0`, v down from the row's top edge, a part
   * `|b|` metres across taking `|b|` ÷ the row's metres of it (a part as tall as the row spans it exactly;
   * a taller one is stretched within the row). Upright: `b` runs from the top edge (corner) downwards.
   */
  quad(corner: V3, a: V3, b: V3, normal: V3, slot: string | null, u0 = 0): void {
    const base = this.pos.length / 3;
    const la = Math.hypot(...a);
    const lb = Math.hypot(...b);
    let v0 = 0;
    let v1 = 1;
    if (slot !== null) {
      const row = trimRowOf(SPEC, slot);
      if (row === null) throw new Error(`no row ${slot}`);
      const [vt, vb] = trimRowV(SPEC, row);
      const metres = (row.bottom - row.top) / SPEC.texelDensity;
      v0 = vt;
      v1 = vt + (vb - vt) * Math.min(1, lb / metres);
    }
    const uOf = (m: number): number => (u0 + m) / (SPEC.size[0] / SPEC.texelDensity);
    const corners: [V3, number, number][] = [
      [corner, uOf(0), v0],
      [add(corner, a), uOf(la), v0],
      [add(add(corner, a), b), uOf(la), v1],
      [add(corner, b), uOf(0), v1],
    ];
    for (const [p, u, v] of corners) {
      this.pos.push(...p);
      this.nor.push(...normal);
      // Without a row (the glass): 0–1 across the quad.
      this.uv.push(slot === null ? (u * (SPEC.size[0] / SPEC.texelDensity)) / la : u, v);
    }
    // Counter-clockwise seen from the side the normal points to.
    const ccw = dot(cross(a, b), normal) > 0;
    if (ccw) this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else this.idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
}

/** A box's faces: which ones are drawn (hidden ones left out) and the row each wears. */
interface BoxFaces {
  px?: string | null;
  nx?: string | null;
  py?: string | null;
  ny?: string | null;
  pz?: string | null;
  nz?: string | null;
}

/**
 * The visible faces of the box `min`–`max` as quads, u along each face's longer side (a frame member's strip
 * runs along the member), v across it from the top (vertical faces) or the outer edge.
 */
function box(prim: Prim, min: V3, max: V3, faces: BoxFaces): void {
  const size: V3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  const axes: V3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const sides: [keyof BoxFaces, number, 1 | -1][] = [['px', 0, 1], ['nx', 0, -1], ['py', 1, 1], ['ny', 1, -1], ['pz', 2, 1], ['nz', 2, -1]];
  for (const [key, axis, sign] of sides) {
    if (!(key in faces)) continue;
    const slot = faces[key] ?? null;
    const normal = mul(axes[axis]!, sign);
    const others = [0, 1, 2].filter((k) => k !== axis);
    // u along the longer side; on a vertical face whose longer side is horizontal, v runs down from the top.
    const [ua, va] = size[others[0]!]! >= size[others[1]!]! ? [others[0]!, others[1]!] : [others[1]!, others[0]!];
    const at = (k: number, high: boolean): number => (high ? max[k]! : min[k]!);
    const corner: V3 = [0, 0, 0];
    corner[axis] = at(axis, sign > 0);
    corner[ua] = min[ua]!;
    // v starts at the top (y) or at the high side, so a row's top pixels sit at the top of a vertical part.
    corner[va] = max[va]!;
    const a = mul(axes[ua]!, size[ua]!);
    const b = mul(axes[va]!, -size[va]!);
    prim.quad(corner, a, b, normal, slot);
  }
}

interface Level {
  trim: Prim;
  glass?: Prim;
}
interface PieceModel {
  name: string;
  levels: Level[];
  /** Collision boxes (each its own primitive: one convex part). */
  collision: [V3, V3][];
}

/** The GLB of one piece: `<name>_LOD0..2` and `<name>_COL` top-level nodes at the origin; materials `trim` and `glass`. */
function pieceGlb(piece: PieceModel): Uint8Array {
  const bin = new BinWriter();
  const bufferViews: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const meshes: Record<string, unknown>[] = [];
  const nodes: Record<string, unknown>[] = [];
  const view = (bytes: Uint8Array, target: number): number => {
    const r = bin.push(bytes);
    bufferViews.push({ buffer: 0, byteOffset: r.offset, byteLength: r.length, target });
    return bufferViews.length - 1;
  };
  const f32 = (v: number[]): Uint8Array => new Uint8Array(new Float32Array(v).buffer);
  const u16 = (v: number[]): Uint8Array => new Uint8Array(new Uint16Array(v).buffer);
  const primitive = (p: Prim, material: number | null, uv: boolean): Record<string, unknown> => {
    const n = p.pos.length / 3;
    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p.pos[i * 3 + k]!);
      max[k] = Math.max(max[k]!, p.pos[i * 3 + k]!);
    }
    const round = (v: V3): number[] => v.map((x) => Math.fround(x));
    const attributes: Record<string, number> = {};
    accessors.push({ bufferView: view(f32(p.pos), 34962), componentType: 5126, count: n, type: 'VEC3', min: round(min), max: round(max) });
    attributes['POSITION'] = accessors.length - 1;
    accessors.push({ bufferView: view(f32(p.nor), 34962), componentType: 5126, count: n, type: 'VEC3' });
    attributes['NORMAL'] = accessors.length - 1;
    if (uv) {
      accessors.push({ bufferView: view(f32(p.uv), 34962), componentType: 5126, count: n, type: 'VEC2' });
      attributes['TEXCOORD_0'] = accessors.length - 1;
    }
    accessors.push({ bufferView: view(u16(p.idx), 34963), componentType: 5123, count: p.idx.length, type: 'SCALAR' });
    return { attributes, indices: accessors.length - 1, mode: 4, ...(material !== null ? { material } : {}) };
  };
  piece.levels.forEach((level, i) => {
    const prims = [primitive(level.trim, 0, true)];
    if (level.glass !== undefined) prims.push(primitive(level.glass, 1, true));
    meshes.push({ name: `${piece.name}_LOD${i}`, primitives: prims });
    nodes.push({ name: `${piece.name}_LOD${i}`, mesh: meshes.length - 1 });
  });
  // Collision: one primitive per box, so each is a convex part.
  const colPrims = piece.collision.map(([min, max]) => {
    const p = new Prim();
    box(p, min, max, { px: null, nx: null, py: null, ny: null, pz: null, nz: null });
    return primitive(p, null, false);
  });
  meshes.push({ name: `${piece.name}_COL`, primitives: colPrims });
  nodes.push({ name: `${piece.name}_COL`, mesh: meshes.length - 1 });
  const json = {
    asset: { version: '2.0', generator: 'thirdlight-basic-kit' },
    scene: 0,
    scenes: [{ name: piece.name, nodes: nodes.map((_, i) => i) }],
    nodes,
    meshes,
    // `trim` is mapped to the kit's trim sheet material (the asset's material mapping); `glass` keeps its own look.
    materials: [
      { name: 'trim', pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: 0.8 } },
      { name: 'glass', pbrMetallicRoughness: { baseColorFactor: [0.32, 0.38, 0.43, 1], metallicFactor: 0, roughnessFactor: 0.12 } },
    ],
    accessors,
    bufferViews,
    buffers: [{ byteLength: bin.padded().length }],
  };
  return packGlb(JSON.stringify(json), bin.padded());
}

/*
 * Both pieces follow the spec's placement: origin at the bottom centre, +X along the wall, +Z facing out, +Y up,
 * metres, one block cell (1 m) wide. Frame members are 0.125 m wide on their faces, the `frame` row's height, so
 * the row's chamfered edges outline them at the painted scale; the reveal faces (0.2 m deep, a wall's thickness)
 * wear the `column` field row; a door leaf is fifteen 0.125 m slats of the `crown` row on each side.
 */
const W = 0.5; // half the cell
const F = 0.125; // frame member width (the frame row)
const D = 0.1; // half the frame's depth (a 0.2 m wall)

function door(): PieceModel {
  const H = 2;
  const leafT = 0.02;
  const lod0 = new Prim();
  const lod1 = new Prim();
  const lod2 = new Prim();
  for (const s of [-1, 1] as const) {
    const x0 = s < 0 ? -W : W - F;
    const x1 = s < 0 ? -W + F : W;
    // Jambs: the outer side shows where the door stands free on a cell edge; the inner side up to the head.
    const outer = s < 0 ? 'nx' : 'px';
    const inner = s < 0 ? 'px' : 'nx';
    box(lod0, [x0, 0, -D], [x1, H, D], { pz: 'frame', nz: 'frame', py: 'column', [outer]: 'column' });
    box(lod0, [x0, 0, -D], [x1, H - F, D], { [inner]: 'column' });
    box(lod1, [x0, 0, -D], [x1, H, D], { pz: 'frame', nz: 'frame', py: 'column', [outer]: 'column', [inner]: 'column' });
    box(lod2, [x0, 0, -D], [x1, H, D], { pz: 'frame', nz: 'frame' });
  }
  // The head between the jambs.
  for (const p of [lod0, lod1]) box(p, [-W + F, H - F, -D], [W - F, H, D], { pz: 'frame', nz: 'frame', py: 'column', ny: 'column' });
  box(lod2, [-W + F, H - F, -D], [W - F, H, D], { pz: 'frame', nz: 'frame' });
  // The leaf: slats of the crown row on both faces (LOD0), one stretched strip each (LOD1, LOD2), its edges in the frame row.
  const lw = 2 * (W - F);
  const lh = H - F;
  const slats = Math.round(lh / F);
  for (const z of [leafT, -leafT]) {
    const normal: V3 = [0, 0, Math.sign(z)];
    for (let i = 0; i < slats; i++) lod0.quad([-W + F, lh - i * F, z], [lw, 0, 0], [0, -F, 0], normal, 'crown');
    for (const p of [lod1, lod2]) p.quad([-W + F, lh, z], [lw, 0, 0], [0, -lh, 0], normal, 'crown');
  }
  box(lod0, [-W + F, 0, -leafT], [W - F, lh, leafT], { px: 'frame', nx: 'frame' });
  // Handles, one each side (LOD0 only).
  for (const s of [1, -1] as const) {
    const z0 = s > 0 ? leafT : -leafT - 0.04;
    const z1 = s > 0 ? leafT + 0.04 : -leafT;
    box(lod0, [0.18, 0.98, z0], [0.3, 1.02, z1], { py: 'frame', ny: 'frame', px: 'frame', nx: 'frame', [s > 0 ? 'pz' : 'nz']: 'frame' });
  }
  // Collision: the frame only — a placeholder door does not block the way (a game opens and closes its own doors).
  return {
    name: 'door',
    levels: [{ trim: lod0 }, { trim: lod1 }, { trim: lod2 }],
    collision: [
      [[-W, 0, -D], [-W + F, H, D]],
      [[W - F, 0, -D], [W, H, D]],
      [[-W + F, H - F, -D], [W - F, H, D]],
    ],
  };
}

/* -------------------------------------------------------------- pack --- */

/* ------------------------------------------------------------- cover --- */

/** The starter cover plants (cover-plants.py's output): four models of three levels each, one colour atlas. */
const COVER_ATLAS = { png: 'cover_albedo.png', file: 'textures/basic-cover-albedo.ktx2', name: 'Basic cover: colour' } as const;
const COVER_MODELS = [
  { assetId: IDS.grass, file: 'models/basic-grass.glb', name: 'Grass clump (Basic Kit)', materials: { cover: IDS.cover } },
  { assetId: IDS.flower, file: 'models/basic-flower.glb', name: 'Flowers (Basic Kit)', materials: { cover: IDS.cover } },
  { assetId: IDS.reed, file: 'models/basic-reed.glb', name: 'Reeds (Basic Kit)', materials: { cover: IDS.cover } },
  { assetId: IDS.pebbles, file: 'models/basic-pebbles.glb', name: 'Pebbles (Basic Kit)', materials: { stone: IDS.coverStone } },
] as const;

async function takeCover(dir: string): Promise<void> {
  mkdirSync(join(ASSETS, 'models'), { recursive: true });
  mkdirSync(join(ASSETS, 'textures'), { recursive: true });
  for (const m of COVER_MODELS) copyFileSync(join(dir, m.file.slice('models/'.length)), join(ASSETS, m.file));
  const r = decodePngRgba(new Uint8Array(readFileSync(join(dir, COVER_ATLAS.png))), { maxPixels: 4096 * 4096, inflate: (d, max) => new Uint8Array(inflateSync(d, { maxOutputLength: max })) });
  if (!r.ok) throw new Error(`${COVER_ATLAS.png}: ${r.message}`);
  const { width, height, rgba } = r.png;
  // Colour in sRGB: ETC1S, the engine's colour encoding (the atlas's columns are whole blocks wide).
  const out = await ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width, height, data: rgba }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: false, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, qualityLevel: 128, enableDebug: false });
  writeFileSync(join(ASSETS, COVER_ATLAS.file), out);
  console.log(`  ${COVER_ATLAS.file}: ${width}×${height}, ${out.byteLength} B`);
  // What the script made, as it reported it (triangles a level, budgets, bounds): the source of the asset report.
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { texture: Record<string, unknown> };
  writeFileSync(join(ROOT, 'source', 'cover-plants.json'), `${JSON.stringify({ ...manifest, texture: { ...manifest.texture, ktx2: { file: COVER_ATLAS.file, bytes: out.byteLength, encoding: 'ETC1S, sRGB, mipmapped' } } }, null, 1)}\n`);
}

/* ------------------------------------------------------------- large --- */

/** The starter large plants (large-plants.py's output): three models of three levels and a `_COL` each, four maps. */
const LARGE_MAPS = [
  { assetId: IDS.plantsAlbedo, png: 'plants_albedo.png', file: 'textures/basic-plants-albedo.ktx2', name: 'Basic plants: colour', mode: 'color' },
  { assetId: IDS.plantsNormal, png: 'plants_normal.png', file: 'textures/basic-plants-normal.ktx2', name: 'Basic plants: normal', mode: 'normal' },
  { assetId: IDS.rockAlbedo, png: 'rock_albedo.png', file: 'textures/basic-rock-albedo.ktx2', name: 'Basic rock: colour', mode: 'color' },
  { assetId: IDS.rockNormal, png: 'rock_normal.png', file: 'textures/basic-rock-normal.ktx2', name: 'Basic rock: normal', mode: 'normal' },
] as const;
const LARGE_MODELS = [
  { assetId: IDS.tree, file: 'models/basic-tree.glb', name: 'Tree (Basic Kit)', materials: { bark: IDS.bark, leaves: IDS.leaves } },
  { assetId: IDS.bush, file: 'models/basic-bush.glb', name: 'Bush (Basic Kit)', materials: { bark: IDS.bark, leaves: IDS.leaves } },
  { assetId: IDS.rock, file: 'models/basic-rock.glb', name: 'Rock (Basic Kit)', materials: { rock: IDS.rockMaterial } },
] as const;

async function takeLarge(dir: string): Promise<void> {
  mkdirSync(join(ASSETS, 'models'), { recursive: true });
  mkdirSync(join(ASSETS, 'textures'), { recursive: true });
  for (const m of LARGE_MODELS) copyFileSync(join(dir, m.file.slice('models/'.length)), join(ASSETS, m.file));
  const ktx: Record<string, { file: string; bytes: number; encoding: string }> = {};
  for (const m of LARGE_MAPS) {
    const r = decodePngRgba(new Uint8Array(readFileSync(join(dir, m.png))), { maxPixels: 4096 * 4096, inflate: (d, max) => new Uint8Array(inflateSync(d, { maxOutputLength: max })) });
    if (!r.ok) throw new Error(`${m.png}: ${r.message}`);
    const { width, height, rgba } = r.png;
    const colour = m.mode === 'color';
    // Colour in sRGB ETC1S (the engine's colour encoding); a normal map needs UASTC's precision.
    const out = await ktx2.encodeToKTX2(new Uint8Array(0), {
      imageDecoder: async () => ({ width, height, data: rgba }),
      isUASTC: !colour,
      generateMipmap: true,
      isKTX2File: true,
      isNormalMap: !colour,
      isPerceptual: colour,
      isSetKTX2SRGBTransferFunc: colour,
      ...(colour ? { qualityLevel: 128 } : { needSupercompression: true, enableRDO: true, rdoQualityLevel: 4 }),
      enableDebug: false,
    });
    writeFileSync(join(ASSETS, m.file), out);
    ktx[m.png] = { file: m.file, bytes: out.byteLength, encoding: colour ? 'ETC1S, sRGB, mipmapped' : 'UASTC, RDO + zstd, mipmapped, normal map' };
    console.log(`  ${m.file}: ${width}×${height}, ${out.byteLength} B`);
  }
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { textures: Record<string, { file: string }> };
  const textures = Object.fromEntries(Object.entries(manifest.textures).map(([k, t]) => [k, { ...t, ktx2: ktx[t.file] }]));
  writeFileSync(join(ROOT, 'source', 'large-plants.json'), `${JSON.stringify({ ...manifest, textures }, null, 1)}\n`);
}

/* ------------------------------------------------------------- sprite --- */

/** The fluid effects' particle sprite: made here (no source image), white with a round alpha falloff. */
const SPRITE = { file: 'textures/basic-soft-dot.ktx2', name: 'Basic soft dot', size: 64 } as const;

/**
 * The sprite's pixels: white, alpha (1 − r²)² from the middle (1) to the rim (0) and 0 past it, r the distance from
 * the middle over half the side: a soft round dot whose edge never shows as a square's.
 */
function softDotRgba(size: number): Uint8Array {
  const out = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const r2 = ((x + 0.5 - half) ** 2 + (y + 0.5 - half) ** 2) / (half * half);
    const a = r2 >= 1 ? 0 : (1 - r2) ** 2;
    const i = (y * size + x) * 4;
    out[i] = out[i + 1] = out[i + 2] = 255;
    out[i + 3] = Math.round(a * 255);
  }
  return out;
}

async function writeSprite(): Promise<void> {
  mkdirSync(join(ASSETS, 'textures'), { recursive: true });
  const { size } = SPRITE;
  const data = softDotRgba(size);
  // ETC1S keeps the alpha in its own slice: a few KB, mipmapped so the dot stays round when small on screen.
  const out = await ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width: size, height: size, data }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: false, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, qualityLevel: 128, enableDebug: false });
  writeFileSync(join(ASSETS, SPRITE.file), out);
  console.log(`  ${SPRITE.file}: ${size}×${size}, ${out.byteLength} B`);
}

/**
 * The large plants' materials: bark (standard, its grooves in the atlas's
 * normal map), leaves (the foliage shader, as the cover's, swaying near the
 * camera) on the plants' atlas, and the rock's stone on its baked maps.
 */
function largeMaterials(): MaterialDef[] {
  return [
    { materialId: IDS.bark, name: 'Basic bark', shader: 'standard', params: { color: '#ffffff', roughness: 0.85, metalness: 0 }, textures: { map: IDS.plantsAlbedo, normalMap: IDS.plantsNormal } },
    { materialId: IDS.leaves, name: 'Basic leaves', shader: 'foliage', params: { color: '#ffffff', roughness: 0.7, metalness: 0, subsurface: 0.15, windDistance: FOLIAGE_NEAR_METRES }, textures: { map: IDS.plantsAlbedo } },
    { materialId: IDS.rockMaterial, name: 'Basic rock', shader: 'standard', params: { color: '#ffffff', roughness: 0.85, metalness: 0 }, textures: { map: IDS.rockAlbedo, normalMap: IDS.rockNormal } },
  ];
}

/**
 * **Woodland** (for a grass ground under trees): grass as the Meadow's, and
 * the large species the editor places and stamps: trees kept 7 m apart, bushes
 * between them, a rock here and there; none in water, on steep ground or near
 * construction (a path's edge, a wall's foot).
 */
function largeDressings(): DressingDef[] {
  const dry = { waterDepth: { max: 0 } };
  return [
    {
      dressingFormat: 1,
      dressingId: IDS.woodland,
      name: 'Woodland',
      species: [
        { model: IDS.grass, class: 'cover', density: 5, scale: [0.7, 1.2], align: 0.3, conditions: { slope: { max: 40, fade: 10 }, sky: true, ...dry } },
        { model: IDS.tree, class: 'large', density: 0.012, spacing: 7, scale: [0.8, 1.25], seed: 1, conditions: { slope: { max: 25, fade: 5 }, sky: true, ...dry, construction: { min: 3 } } },
        { model: IDS.bush, class: 'large', density: 0.03, spacing: 2.5, scale: [0.7, 1.2], seed: 2, conditions: { slope: { max: 30 }, sky: true, ...dry, construction: { min: 2 }, noise: { min: 0.4, fade: 0.1, scale: 12, seed: 3 } } },
        { model: IDS.rock, class: 'large', density: 0.004, spacing: 5, scale: [0.6, 1.4], seed: 3, conditions: { ...dry, construction: { min: 2 } } },
      ],
    },
  ];
}

/**
 * The plants' materials: the foliage shader for the three that sway (the
 * colour is the atlas's; a leaf's roughness, a little light through it, wind
 * near the camera only) and a standard one for the stones. Both read the one
 * atlas.
 */
function coverMaterials(): MaterialDef[] {
  return [
    { materialId: IDS.cover, name: 'Basic cover plants', shader: 'foliage', params: { color: '#ffffff', roughness: 0.75, metalness: 0, subsurface: 0.15, windDistance: FOLIAGE_NEAR_METRES }, textures: { map: IDS.coverAlbedo } },
    { materialId: IDS.coverStone, name: 'Basic cover stones', shader: 'standard', params: { color: '#ffffff', roughness: 0.85, metalness: 0 }, textures: { map: IDS.coverAlbedo } },
  ];
}

/**
 * The starter dressings. A species grows on the materials that name its
 * dressing, so none lists a material id (a kit cannot know a project's
 * voxel ids): the conditions are the ones a surface answers by itself.
 * - **Meadow** (for a grass ground): grass under open sky on dry ground;
 *   flowers in soft patches and along the edge of another material (a
 *   path's verge), not at a wall's foot; reeds where water stands shallow.
 * - **Shore** (for a bank of sand or mud): reeds in the shallows, pebbles
 *   in patches at the waterline, thin grass on the dry part.
 * - **Gravel** (for a road or a yard): pebbles in patches, grass tufts
 *   creeping in at its edge.
 * A water depth range has no fade: a faded lower end would put reeds on the
 * dry bank.
 */
function coverDressings(): DressingDef[] {
  const dry = { waterDepth: { max: 0 } };
  const shallows = { waterDepth: { min: 0.05, max: 0.7 } };
  return [
    {
      dressingFormat: 1,
      dressingId: IDS.meadow,
      name: 'Meadow',
      species: [
        { model: IDS.grass, class: 'cover', density: 7, scale: [0.75, 1.3], align: 0.3, conditions: { slope: { max: 40, fade: 10 }, sky: true, ...dry } },
        { model: IDS.flower, class: 'cover', density: 1.2, spacing: 0.35, scale: [0.8, 1.2], seed: 3, conditions: { slope: { max: 30, fade: 5 }, sky: true, ...dry, construction: { min: 2 }, noise: { min: 0.62, fade: 0.08, scale: 9, seed: 4 } } },
        { model: IDS.flower, class: 'cover', density: 2, spacing: 0.35, scale: [0.8, 1.2], seed: 5, conditions: { sky: true, ...dry, materialEdge: { max: 1.5, fade: 0.5 }, construction: { min: 2 } } },
        { model: IDS.reed, class: 'cover', density: 3, spacing: 0.3, scale: [0.75, 1.25], seed: 7, conditions: shallows },
      ],
    },
    {
      dressingFormat: 1,
      dressingId: IDS.shore,
      name: 'Shore',
      species: [
        { model: IDS.reed, class: 'cover', density: 4, spacing: 0.25, scale: [0.75, 1.3], conditions: shallows },
        { model: IDS.pebbles, class: 'cover', density: 1.5, scale: [0.6, 1.4], seed: 2, conditions: { waterDepth: { max: 0.1 }, noise: { min: 0.45, fade: 0.15, scale: 4, seed: 9 } } },
        { model: IDS.grass, class: 'cover', density: 1.5, scale: [0.6, 1], seed: 4, conditions: { sky: true, ...dry, noise: { min: 0.55, fade: 0.1, scale: 6, seed: 11 } } },
      ],
    },
    {
      dressingFormat: 1,
      dressingId: IDS.gravel,
      name: 'Gravel',
      species: [
        { model: IDS.pebbles, class: 'cover', density: 3, scale: [0.5, 1.4], conditions: { waterDepth: { max: 0.3 }, noise: { min: 0.3, fade: 0.2, scale: 5, seed: 6 } } },
        { model: IDS.grass, class: 'cover', density: 2, scale: [0.5, 0.9], seed: 8, conditions: { sky: true, ...dry, materialEdge: { max: 0.75, fade: 0.25 } } },
      ],
    },
  ];
}

async function main(): Promise<void> {
  const coverAt = process.argv.indexOf('--cover');
  if (coverAt >= 0) await takeCover(resolve(process.argv[coverAt + 1] ?? '.'));
  const largeAt = process.argv.indexOf('--large');
  if (largeAt >= 0) await takeLarge(resolve(process.argv[largeAt + 1] ?? '.'));
  SPEC = readSheet();
  for (const f of [COVER_ATLAS.file, ...COVER_MODELS.map((m) => m.file)]) if (!existsSync(join(ASSETS, f))) throw new Error(`${f} is missing: run with --cover <dir of cover-plants.py's output>`);
  for (const f of [...LARGE_MAPS.map((m) => m.file), ...LARGE_MODELS.map((m) => m.file)]) if (!existsSync(join(ASSETS, f))) throw new Error(`${f} is missing: run with --large <dir of large-plants.py's output>`);
  await writeSprite();
  mkdirSync(join(ASSETS, 'models'), { recursive: true });
  const pieces = [{ assetId: IDS.door, model: door(), file: 'models/basic-door.glb', name: 'Door (Basic Kit)' }];
  for (const p of pieces) writeFileSync(join(ASSETS, p.file), pieceGlb(p.model));

  const file = (f: string): { file: string; sha256: string; bytes: number } => {
    const b = new Uint8Array(readFileSync(join(ASSETS, f)));
    return { file: f, sha256: sha256Hex(b), bytes: b.byteLength };
  };
  const pack = {
    format: 1,
    packId: IDS.kit,
    name: 'Basic Kit',
    description: 'The engine’s neutral starter content: a placeholder door, starter ground cover for voxel worlds (a grass clump, flowers, reeds and pebbles, with the dressings Meadow, Shore and Gravel that grow them), starter large plants (a tree, a bush and a rock, with the dressing Woodland that grows them), and the effects the engine plays on fluids (a splash, a wake and a fall\'s mist). Change the copies freely.',
    source: SOURCE,
    folder: 'assets/basic-kit',
    assets: [
      // The door wears the grey material its file carries (it was drawn for a trim sheet the kit no longer has).
      ...pieces.map((p) => ({ assetId: p.assetId, kind: 'model', displayName: p.name, ...file(p.file) })),
      { assetId: IDS.coverAlbedo, kind: 'texture', displayName: COVER_ATLAS.name, ...file(COVER_ATLAS.file) },
      ...COVER_MODELS.map((m) => ({ assetId: m.assetId, kind: 'model', displayName: m.name, ...file(m.file), materials: m.materials })),
      ...LARGE_MAPS.map((m) => ({ assetId: m.assetId, kind: 'texture', displayName: m.name, ...file(m.file) })),
      ...LARGE_MODELS.map((m) => ({ assetId: m.assetId, kind: 'model', displayName: m.name, ...file(m.file), materials: m.materials })),
      { assetId: FLUID_EFFECT_SPRITE, kind: 'texture', displayName: SPRITE.name, ...file(SPRITE.file) },
    ],
    commands: [
      ...coverMaterials().map((m) => ({ op: 'setMaterial', args: { material: m } })),
      ...coverDressings().map((dressing) => ({ op: 'setDressing', args: { dressing } })),
      ...largeMaterials().map((m) => ({ op: 'setMaterial', args: { material: m } })),
      ...largeDressings().map((dressing) => ({ op: 'setDressing', args: { dressing } })),
      // The fluids' splash, wake and fall mist: the engine plays them by these ids (project-model fluid-effects.ts).
      ...FLUID_EFFECTS.map((effect) => ({ op: 'setEffect', args: { effect } })),
    ],
  };
  writeFileSync(join(ROOT, 'pack.json'), JSON.stringify(pack, null, 2) + '\n');
  let total = 0;
  for (const a of pack.assets) {
    total += a.bytes;
    console.log(`  ${a.file}: ${a.bytes} B`);
  }
  for (const p of pieces) console.log(`  ${p.file}: tris per level ${p.model.levels.map((l) => l.trim.triangles + (l.glass?.triangles ?? 0)).join(' / ')}, collision boxes ${p.model.collision.length}`);
  console.log(`basic-kit: ${pack.assets.length} files, ${total} B; ${pack.commands.length} commands`);
}

await main();
