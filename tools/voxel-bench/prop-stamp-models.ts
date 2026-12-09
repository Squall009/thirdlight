/**
 * Test models for the prop stamp, made in code as GLB files: closed parts
 * (boxes, capped cylinders, spheres), open leaf cards, `_COL` parts, and
 * materials opaque or cut out by an alpha texture. Synthetic shapes for the
 * stamp's proofs, not art.
 */
import { glbBytes } from '@thirdlight/shared';
import { makePng } from '../../tests/support/png-make';

/** A mesh: positions (x, y, z flat) and triangles (index triples flat). */
export interface TestMesh {
  readonly pos: readonly number[];
  readonly idx: readonly number[];
  /** Texture coordinates a vertex (u, v flat; absent: planar, x + z and y, in metres). */
  readonly uv?: readonly number[];
}

/** A closed box from `min` to `max` (8 corners, 12 triangles, faces outward). */
export function boxMesh(min: readonly number[], max: readonly number[]): TestMesh {
  const pos: number[] = [];
  for (let k = 0; k < 8; k++) pos.push(k & 1 ? max[0]! : min[0]!, k & 2 ? max[1]! : min[1]!, k & 4 ? max[2]! : min[2]!);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a!, b!, c!, a!, c!, d!);
  return { pos, idx };
}

/** A closed cylinder about the vertical through (x, z), radius `r`, from y0 to y1, `sides` around, capped. */
export function cylinderMesh(x: number, z: number, r: number, y0: number, y1: number, sides = 12): TestMesh {
  const pos: number[] = [];
  for (const y of [y0, y1]) for (let s = 0; s < sides; s++) {
    const a = (s / sides) * Math.PI * 2;
    pos.push(x + r * Math.cos(a), y, z + r * Math.sin(a));
  }
  pos.push(x, y0, z, x, y1, z);
  const bottom = sides * 2, top = sides * 2 + 1;
  const idx: number[] = [];
  for (let s = 0; s < sides; s++) {
    const n = (s + 1) % sides;
    idx.push(s, sides + s, sides + n, s, sides + n, n, bottom, s, n, top, sides + n, sides + s);
  }
  return { pos, idx };
}

/** A closed sphere of radius `r` about `c` (`rings` latitudes, `sides` around; one vertex a pole). */
export function sphereMesh(c: readonly number[], r: number, rings = 10, sides = 16): TestMesh {
  const pos: number[] = [c[0]!, c[1]! - r, c[2]!];
  for (let i = 1; i < rings; i++) {
    const t = Math.PI * (i / rings) - Math.PI / 2;
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      pos.push(c[0]! + r * Math.cos(t) * Math.cos(a), c[1]! + r * Math.sin(t), c[2]! + r * Math.cos(t) * Math.sin(a));
    }
  }
  pos.push(c[0]!, c[1]! + r, c[2]!);
  const top = 1 + (rings - 1) * sides;
  const ring = (i: number, s: number): number => 1 + i * sides + (s % sides);
  const idx: number[] = [];
  for (let s = 0; s < sides; s++) idx.push(0, ring(0, s + 1), ring(0, s));
  for (let i = 0; i + 1 < rings - 1; i++) for (let s = 0; s < sides; s++) idx.push(ring(i, s), ring(i, s + 1), ring(i + 1, s + 1), ring(i, s), ring(i + 1, s + 1), ring(i + 1, s));
  for (let s = 0; s < sides; s++) idx.push(top, ring(rings - 2, s), ring(rings - 2, s + 1));
  return { pos, idx };
}

/** Upright leaf cards: planes x = const every `spacing` m across the box `min` … `max` (an open surface, two triangles a card). */
export function cardsMesh(min: readonly number[], max: readonly number[], spacing: number): TestMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  for (let x = min[0]! + spacing / 2; x < max[0]!; x += spacing) {
    const b = pos.length / 3;
    pos.push(x, min[1]!, min[2]!, x, max[1]!, min[2]!, x, max[1]!, max[2]!, x, min[1]!, max[2]!);
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
  }
  return { pos, idx };
}

/** Meshes joined into one primitive. */
export function joinMeshes(...ms: readonly TestMesh[]): TestMesh {
  const pos: number[] = [];
  const idx: number[] = [];
  const uv: number[] = [];
  for (const m of ms) {
    const b = pos.length / 3;
    pos.push(...m.pos);
    for (const i of m.idx) idx.push(b + i);
    if (m.uv !== undefined) uv.push(...m.uv);
  }
  // Texture coordinates kept only when every part has its own.
  return ms.every((m) => m.uv !== undefined) && ms.length > 0 ? { pos, idx, uv } : { pos, idx };
}

/** A material of a test model: a colour, opaque or cut out (`mask`: the share of its texture's texels that are opaque). */
export interface TestMaterial {
  readonly name: string;
  readonly colour: readonly [number, number, number];
  readonly mask?: number;
  /** The colour (sRGB bytes) of a cut-out texture's clear texels (default: the opaque texels' own). */
  readonly clear?: readonly [number, number, number];
  /** Which texels are opaque: the first rows' (default) or a fixed scatter over the whole texture (leaves seen at a distance). */
  readonly pattern?: 'rows' | 'speckle';
  /** The opaque texels' colour (sRGB bytes; default a leaf green). */
  readonly opaque?: readonly [number, number, number];
  /**
   * The clear texels' alpha (0 … 255, under the cutoff; default 0). The imported texture's mips average alpha, so a
   * mask under half opaque falls under the cutoff a few mips down and the cards vanish with distance; a clear alpha
   * that lifts the mean over the cutoff keeps them drawn there, while the stamp and the near draw still cut them out.
   */
  readonly clearAlpha?: number;
}

/** A node of a test model: its name (`trunk_LOD0`, `trunk_COL`), its mesh and its material's index. */
export interface TestNode {
  readonly name: string;
  readonly mesh: TestMesh;
  readonly material?: number;
  /** More primitives of the node's one mesh, each with its own material (a level of bark and leaves). */
  readonly more?: readonly { readonly mesh: TestMesh; readonly material: number }[];
}

/**
 * A cut-out texture 20 × 20 whose first `share` × 400 texels are opaque (alpha 255), the rest clear. Its sides are a
 * multiple of 4, the block of the compressed formats a page's GPU takes the imported texture in.
 */
function maskPng(share: number, clear: readonly [number, number, number] = [60, 140, 60], pattern: 'rows' | 'speckle' = 'rows', colour: readonly [number, number, number] = [60, 140, 60], clearAlpha = 0): Buffer {
  const opaque = Math.round(share * 400);
  // A speckle keeps exactly `opaque` texels too: the texels ranked by a fixed hash, the first `opaque` of them.
  const rank = new Map<number, number>();
  if (pattern === 'speckle') {
    const hash = (i: number): number => (Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) >>> 0) ^ (i * 2654435761);
    Array.from({ length: 400 }, (_, i) => i).sort((a, b) => (hash(a) >>> 0) - (hash(b) >>> 0)).forEach((i, k) => rank.set(i, k));
  }
  return makePng(20, 20, (x, y) => ((pattern === 'speckle' ? rank.get(y * 20 + x)! : y * 20 + x) < opaque ? [colour[0], colour[1], colour[2], 255] : [clear[0], clear[1], clear[2], clearAlpha]));
}

/** A mesh's vertex normals (each the sum of its triangles' normals, unit length) and planar coordinates (x + z, y). */
function drawnAttributes(m: TestMesh): { normals: Float32Array; uvs: Float32Array } {
  const n = m.pos.length / 3;
  const normals = new Float32Array(n * 3);
  for (let t = 0; t < m.idx.length; t += 3) {
    const [a, b, c] = [m.idx[t]!, m.idx[t + 1]!, m.idx[t + 2]!];
    const e1 = [0, 1, 2].map((k) => m.pos[b * 3 + k]! - m.pos[a * 3 + k]!);
    const e2 = [0, 1, 2].map((k) => m.pos[c * 3 + k]! - m.pos[a * 3 + k]!);
    const f = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) normals[v * 3 + k]! += f[k]!;
  }
  const uvs = new Float32Array(n * 2);
  for (let v = 0; v < n; v++) {
    const len = Math.hypot(normals[v * 3]!, normals[v * 3 + 1]!, normals[v * 3 + 2]!) || 1;
    for (let k = 0; k < 3; k++) normals[v * 3 + k]! /= len;
    if (len === 1 && normals[v * 3]! === 0 && normals[v * 3 + 1]! === 0 && normals[v * 3 + 2]! === 0) normals[v * 3 + 1] = 1;
    uvs[v * 2] = m.uv?.[v * 2] ?? m.pos[v * 3]! + m.pos[v * 3 + 2]!;
    uvs[v * 2 + 1] = m.uv?.[v * 2 + 1] ?? m.pos[v * 3 + 1]!;
  }
  return { normals, uvs };
}

/** A GLB of the nodes (each at the scene's top level) and materials. */
export function testModelGlb(nodes: readonly TestNode[], materials: readonly TestMaterial[]): Uint8Array {
  const parts: Buffer[] = [];
  let offset = 0;
  const views: Record<string, unknown>[] = [];
  const accessors: Record<string, unknown>[] = [];
  const view = (data: Buffer, target?: number): number => {
    views.push({ buffer: 0, byteOffset: offset, byteLength: data.length, ...(target !== undefined ? { target } : {}) });
    const pad = (4 - (data.length % 4)) % 4;
    parts.push(data, Buffer.alloc(pad));
    offset += data.length + pad;
    return views.length - 1;
  };
  const primitive = (mesh: TestMesh, drawn: boolean, material: number | undefined): Record<string, unknown> => {
    const p = new Float32Array(mesh.pos);
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i++) {
      min[i % 3] = Math.min(min[i % 3]!, p[i]!);
      max[i % 3] = Math.max(max[i % 3]!, p[i]!);
    }
    accessors.push({ bufferView: view(Buffer.from(p.buffer), 34962), componentType: 5126, count: p.length / 3, type: 'VEC3', min, max });
    const pa = accessors.length - 1;
    // Normals (the faces' summed at each vertex) and planar texture coordinates, as a drawn model has them: a page's
    // materials read both (without them its shaders take screen-space derivatives where a vertex stage cannot).
    const { normals, uvs } = drawnAttributes(mesh);
    accessors.push({ bufferView: view(Buffer.from(normals.buffer), 34962), componentType: 5126, count: normals.length / 3, type: 'VEC3' });
    const na = accessors.length - 1;
    accessors.push({ bufferView: view(Buffer.from(uvs.buffer), 34962), componentType: 5126, count: uvs.length / 2, type: 'VEC2' });
    const ua = accessors.length - 1;
    accessors.push({ bufferView: view(Buffer.from(new Uint32Array(mesh.idx).buffer), 34963), componentType: 5125, count: mesh.idx.length, type: 'SCALAR' });
    return { attributes: { POSITION: pa, ...(drawn ? { NORMAL: na, TEXCOORD_0: ua } : {}) }, indices: accessors.length - 1, ...(material !== undefined ? { material } : {}) };
  };
  const meshes = nodes.map((n) => {
    // A `_COL` part is collision geometry, never drawn: positions alone.
    const drawn = !n.name.endsWith('_COL');
    return { primitives: [primitive(n.mesh, drawn, n.material), ...(n.more ?? []).map((m) => primitive(m.mesh, drawn, m.material))] };
  });
  const images: Record<string, unknown>[] = [];
  const textures: Record<string, unknown>[] = [];
  const mats = materials.map((m) => {
    const pbr: Record<string, unknown> = { baseColorFactor: [...m.colour, 1], metallicFactor: 0, roughnessFactor: 1 };
    if (m.mask === undefined) return { name: m.name, pbrMetallicRoughness: pbr };
    images.push({ bufferView: view(maskPng(m.mask, m.clear, m.pattern, m.opaque, m.clearAlpha)), mimeType: 'image/png' });
    textures.push({ source: images.length - 1, sampler: 0 });
    return { name: m.name, pbrMetallicRoughness: { ...pbr, baseColorTexture: { index: textures.length - 1 } }, alphaMode: 'MASK', alphaCutoff: 0.5, doubleSided: true };
  });
  const bin = Buffer.concat(parts);
  const json = {
    asset: { version: '2.0', generator: 'thirdlight prop stamp tests' },
    scene: 0,
    scenes: [{ nodes: nodes.map((_, i) => i) }],
    nodes: nodes.map((n, i) => ({ name: n.name, mesh: i })),
    meshes,
    materials: mats,
    ...(images.length > 0 ? { images, textures, samplers: [{ magFilter: 9729, minFilter: 9729 }] } : {}),
    accessors,
    bufferViews: views,
    buffers: [{ byteLength: bin.length }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

const BARK: TestMaterial = { name: 'bark', colour: [0.35, 0.22, 0.12] };
const LEAVES: TestMaterial = { name: 'leaves', colour: [0.2, 0.5, 0.2] };

/**
 * The thin trunk: a drawn trunk 0.15 m across and 3 m tall, its `_COL` a box
 * as wide, and a crown (a closed sphere of 1 m radius) on top. Its foot at the
 * model's origin.
 */
export function thinTrunkGlb(): Uint8Array {
  return testModelGlb([
    { name: 'tree_LOD0', mesh: joinMeshes(cylinderMesh(0, 0, 0.075, 0, 3), sphereMesh([0, 3.9, 0], 1)), material: 0 },
    { name: 'tree_COL', mesh: boxMesh([-0.075, 0, -0.075], [0.075, 3, 0.075]) },
  ], [BARK]);
}

/** Where the thin trunk's crown begins (m, model frame): the sphere's lowest point. */
export const THIN_TRUNK_TOP_M = 2.9;

/**
 * The test tree: a trunk 0.6 m across and 4 m tall (bark, `_COL` a box as
 * wide) and a crown on it from 4 m to 7 m: a closed opaque sphere (`dense`)
 * or upright leaf cards every 0.125 m cut out to `mask` of their texels.
 */
export function testTreeGlb(crown: { readonly kind: 'dense' } | { readonly kind: 'cards'; readonly mask: number }): Uint8Array {
  const crownMesh = crown.kind === 'dense' ? sphereMesh([0, 5.5, 0], 1.5) : cardsMesh([-1.5, 4, -1.5], [1.5, 7, 1.5], 0.125);
  return testModelGlb([
    { name: 'trunk_LOD0', mesh: cylinderMesh(0, 0, 0.3, 0, 4), material: 0 },
    { name: 'crown_LOD0', mesh: crownMesh, material: 1 },
    { name: 'trunk_COL', mesh: boxMesh([-0.3, 0, -0.3], [0.3, 4, 0.3]) },
  ], [BARK, crown.kind === 'cards' ? { ...LEAVES, mask: crown.mask } : LEAVES]);
}

/** The test tree's sizes (m): its trunk's side and height, its crown's top. */
export const TEST_TREE = Object.freeze({ trunkSide: 0.6, trunkHeight: 4, top: 7 });

/**
 * A rock: a closed box from `min` to `max`; with `card`, a leaf card hanging beside it (open); with `col`, a `_COL`
 * box from `col.min` to `col.max` (else it has none).
 */
export function rockGlb(min: readonly number[], max: readonly number[], card = false, col?: { readonly min: readonly number[]; readonly max: readonly number[] }): Uint8Array {
  const nodes: TestNode[] = [{ name: 'rock_LOD0', mesh: boxMesh(min, max), material: 0 }];
  if (col !== undefined) nodes.push({ name: 'rock_COL', mesh: boxMesh(col.min, col.max) });
  if (card) nodes.push({ name: 'fern_LOD0', mesh: cardsMesh([max[0]! + 0.2, min[1]!, min[2]!], [max[0]! + 0.45, max[1]!, max[2]!], 0.25), material: 0 });
  return testModelGlb(nodes, [{ name: 'stone', colour: [0.5, 0.5, 0.5] }]);
}
