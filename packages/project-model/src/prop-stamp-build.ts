/**
 * A model file voxelized into its prop stamp (`@thirdlight/voxel`
 * `PropStamp`): a box of 0.125 m cells in the model's own frame, made once
 * after the model is imported.
 *
 * - **Cover** is the drawn geometry's (LOD0, no `_COL` or `_OCC` nodes). A
 *   closed part (every edge shared by exactly two of its triangles, once its
 *   vertices are welded by place: a rock, a trunk) is filled inside: a cell's
 *   share is the share of its 4³ sub-points inside the part. An open surface
 *   (a leaf card, a plane) covers a cell by the area of its triangles inside
 *   the cell over the cell's face, so one card spanning a cell covers it
 *   whole, as it does for light crossing it. Each is weighed by its
 *   material's mean alpha (the share a cut-out keeps, the mean of a blend),
 *   summed and held to 1, then put in 15 steps.
 * - **Solid** is what collides: with `_COL` parts, every cell they touch at
 *   all (a triangle of the part crosses it, or it lies inside a closed one),
 *   so a part thinner than a cell still holds its cells; without them, the
 *   cells the closed render parts fill to half or more (an open surface
 *   never makes a cell solid).
 * - **The part bit** says which of the object's two materials a cell takes:
 *   the cover material where open surfaces give it more cover than closed
 *   parts, else the solid material.
 *
 * Pure: geometry and alphas in, a stamp out; no I/O.
 */
import { MATERIAL_ALPHA_CUTOFF_DEFAULT, projectMaterialAlpha } from './material-alpha';
import { decodePngRgba } from './png-decode';
import { modelCollisionPrimitives, modelRenderPrimitives, type ModelGeometry, type ModelGeometryPrimitive } from './model-collision';
import { isPlainObject, readGlb } from '@thirdlight/shared';
import { PROP_STAMP_CELL_M, PROP_STAMP_CELLS_MAX, PROP_STAMP_COVER_MASK, propStampCell, type PropStamp } from '@thirdlight/voxel';

/** Sub-points a stamp cell is filled by along each axis. */
const SUB = 4;
/** Sub-points a stamp cell holds. */
const SUBS = SUB * SUB * SUB;
/** A cell is pulled in by this (metres) before a `_COL` triangle is tested against it, so a face lying on a cell's face touches only its own side. */
const TOUCH_M = 1e-6;
/** Vertices closer than this (metres, per axis) are one when a part is tested for being closed. */
const WELD_M = 1e-5;

/** What a file's material says of its opacity: what its mean alpha is made from. */
export interface ModelAlphaSource {
  readonly alphaMode: 'OPAQUE' | 'MASK' | 'BLEND';
  /** baseColorFactor's alpha. */
  readonly factor: number;
  /** alphaCutoff (MASK). */
  readonly cutoff: number;
  /** The base colour texture's image (its bytes and media type), null: none. */
  readonly image: { readonly bytes: Uint8Array; readonly mimeType: string } | null;
}

/** How a material's alpha decides how much of each texel is drawn: its mode, its factor's alpha and its cutoff. */
export type TexelAlpha = Pick<ModelAlphaSource, 'alphaMode' | 'factor' | 'cutoff'>;

/**
 * How much of a texel of alpha byte `alpha` a material draws (0 … 1): opaque, all of it; cut out, all or none by its
 * alpha × the factor against the cutoff; blended, its alpha × the factor.
 */
export function texelOpacity(a: TexelAlpha, alpha: number): number {
  if (a.alphaMode === 'OPAQUE') return 1;
  const v = (a.factor * alpha) / 255;
  return a.alphaMode === 'MASK' ? (v >= a.cutoff ? 1 : 0) : v;
}

/** What a file's material says of its colour: its base colour factor (linear RGB) and texture, its alpha, its name and the texture's image index. */
export interface ModelColourSource {
  readonly factor: readonly [number, number, number];
  /** How much of each texel it draws, whatever texture it reads (a mapped project material may say otherwise). */
  readonly alpha: TexelAlpha;
  readonly image: ModelAlphaSource['image'];
  /** The material's name in the file (null: none): what a material mapping's slot names. */
  readonly name: string | null;
  /** The base colour texture's image index (null: none): what a model's extracted images are keyed by. */
  readonly imageIndex: number | null;
}

/** Each material of a GLB (by its index) as a {@link ModelAlphaSource}, or why the file cannot be read. */
export function modelAlphaSources(glb: Uint8Array): ModelAlphaSource[] | string {
  const both = modelMaterialSources(glb);
  return typeof both === 'string' ? both : both.map((m) => m.alpha);
}

/** Each material of a GLB (by its index) as its colour's source (the texture whatever its alpha mode), or why the file cannot be read. */
export function modelColourSources(glb: Uint8Array): ModelColourSource[] | string {
  const both = modelMaterialSources(glb);
  return typeof both === 'string' ? both : both.map((m) => m.colour);
}

function modelMaterialSources(glb: Uint8Array): Array<{ alpha: ModelAlphaSource; colour: ModelColourSource }> | string {
  const parts = readGlb(glb);
  if (typeof parts === 'string') return parts;
  const { json, bin } = parts;
  const list = (k: string): unknown[] => (Array.isArray(json[k]) ? (json[k] as unknown[]) : []);
  const textures = list('textures');
  const images = list('images');
  const views = list('bufferViews');
  const sourceOf = (texIndex: unknown): number | null => {
    const tex = typeof texIndex === 'number' ? textures[texIndex] : undefined;
    if (!isPlainObject(tex)) return null;
    const ext = isPlainObject(tex['extensions']) ? (tex['extensions'] as Record<string, unknown>) : {};
    let source: unknown = tex['source'];
    for (const name of ['KHR_texture_basisu', 'EXT_texture_webp']) {
      const e = ext[name];
      if (isPlainObject(e) && typeof e['source'] === 'number') source = e['source'];
    }
    return typeof source === 'number' ? source : null;
  };
  const imageOf = (texIndex: unknown): ModelAlphaSource['image'] => {
    const source = sourceOf(texIndex);
    const img = source !== null ? images[source] : undefined;
    if (!isPlainObject(img) || typeof img['bufferView'] !== 'number' || bin === null) return null;
    const view = views[img['bufferView']];
    if (!isPlainObject(view) || (view['buffer'] ?? 0) !== 0) return null;
    const off = typeof view['byteOffset'] === 'number' ? view['byteOffset'] : 0;
    const len = typeof view['byteLength'] === 'number' ? view['byteLength'] : -1;
    if (off < 0 || len < 0 || off + len > bin.byteLength) return null;
    return { bytes: bin.subarray(off, off + len), mimeType: typeof img['mimeType'] === 'string' ? img['mimeType'] : '' };
  };
  return list('materials').map((m): { alpha: ModelAlphaSource; colour: ModelColourSource } => {
    const mat = isPlainObject(m) ? m : {};
    const pbr = isPlainObject(mat['pbrMetallicRoughness']) ? (mat['pbrMetallicRoughness'] as Record<string, unknown>) : {};
    const f = Array.isArray(pbr['baseColorFactor']) && typeof pbr['baseColorFactor'][3] === 'number' ? (pbr['baseColorFactor'][3] as number) : 1;
    const mode = mat['alphaMode'] === 'MASK' || mat['alphaMode'] === 'BLEND' ? mat['alphaMode'] : 'OPAQUE';
    const tex = isPlainObject(pbr['baseColorTexture']) ? pbr['baseColorTexture']['index'] : undefined;
    const rgb = Array.isArray(pbr['baseColorFactor']) ? (pbr['baseColorFactor'] as unknown[]) : [];
    const channel = (i: number): number => (typeof rgb[i] === 'number' ? Math.min(1, Math.max(0, rgb[i] as number)) : 1);
    const image = imageOf(tex);
    return {
      alpha: { alphaMode: mode, factor: Math.min(1, Math.max(0, f)), cutoff: typeof mat['alphaCutoff'] === 'number' ? mat['alphaCutoff'] : MATERIAL_ALPHA_CUTOFF_DEFAULT, image: mode === 'OPAQUE' ? null : image },
      colour: { factor: [channel(0), channel(1), channel(2)], alpha: { alphaMode: mode, factor: Math.min(1, Math.max(0, f)), cutoff: typeof mat['alphaCutoff'] === 'number' ? mat['alphaCutoff'] : MATERIAL_ALPHA_CUTOFF_DEFAULT }, image, name: typeof mat['name'] === 'string' ? mat['name'] : null, imageIndex: sourceOf(tex) },
    };
  });
}

/**
 * A material's mean albedo (linear RGB 0 … 1): its factor times its texture's mean texel (sRGB decoded; null texels:
 * the factor alone), each texel weighed by how much of it the material draws ({@link texelOpacity}): a leaf card's
 * cut-out texels, often black or a bled colour, are never seen, so they must not darken or tint the far colour. A
 * texture the material draws none of is read whole, as an opaque one.
 */
export function materialMeanAlbedo(src: Pick<StampColourPick, 'factor' | 'alpha'>, rgba: Uint8Array | null): [number, number, number] {
  if (rgba === null || rgba.length < 4) return [src.factor[0], src.factor[1], src.factor[2]];
  const n = rgba.length >>> 2;
  const mean = (weighed: boolean): [number, number, number] | null => {
    const sum = [0, 0, 0];
    let weight = 0;
    for (let i = 0; i < n; i++) {
      const w = weighed ? texelOpacity(src.alpha, rgba[i * 4 + 3]!) : 1;
      if (w === 0) continue;
      weight += w;
      for (let k = 0; k < 3; k++) sum[k]! += w * srgbByteLinear(rgba[i * 4 + k]!);
    }
    return weight > 0 ? ([0, 1, 2].map((k) => (src.factor[k]! * sum[k]!) / weight) as [number, number, number]) : null;
  };
  return mean(true) ?? mean(false)!;
}

/** An sRGB byte (0 … 255) as linear light (0 … 1). */
function srgbByteLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Where a stamp reads a model material's mean colour: a factor (linear RGB) times its texture's mean texel (none: the factor). */
export interface StampColourPick {
  readonly factor: readonly [number, number, number];
  /** How much of each texel the material the page draws draws: the mapped project material's alpha, else the file's. */
  readonly alpha: TexelAlpha;
  readonly texture: { readonly kind: 'embedded'; readonly bytes: Uint8Array } | { readonly kind: 'asset'; readonly assetId: string } | null;
}

/** What a stamp's colour reads of a project material (`MaterialDef`, instances resolved, fits it). */
export interface StampMaterialLike {
  readonly materialId: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly textures: Readonly<Record<string, string>>;
}

/**
 * Where each of a model's materials (by index, {@link modelColourSources}) takes its stamp colour from, as the page
 * draws it: the project material the asset's mapping gives its slot (its name, else `*`), taking its colour and `map`
 * texture asset where it sets them and otherwise inheriting the model file's own (matching `material-library.ts`);
 * else the texture asset its image was extracted into (the file's own image is a one-texel stand-in then), times the
 * file's factor; else the file's own image and factor.
 */
export function stampColourPicks(sources: readonly ModelColourSource[], asset: { readonly materials?: Readonly<Record<string, string>>; readonly textures?: Readonly<Record<string, string>> }, materials: readonly StampMaterialLike[]): StampColourPick[] {
  const byId = new Map(materials.map((m) => [m.materialId, m]));
  return sources.map((src) => {
    const extracted = src.imageIndex === null ? undefined : asset.textures?.[String(src.imageIndex)];
    const fileTexture: StampColourPick['texture'] = extracted !== undefined ? { kind: 'asset', assetId: extracted } : src.image === null ? null : { kind: 'embedded', bytes: src.image.bytes };
    const mapped = asset.materials === undefined ? undefined : (src.name !== null ? asset.materials[src.name] : undefined) ?? asset.materials['*'];
    const m = mapped === undefined ? undefined : byId.get(mapped);
    if (m !== undefined) {
      const factor = typeof m.params['color'] === 'string' ? hexLinear(m.params['color']) : src.factor;
      const map = m.textures['map'];
      return { factor, alpha: stampMaterialAlpha(m.params, src.alpha), texture: map !== undefined ? { kind: 'asset', assetId: map } : fileTexture };
    }
    return { factor: src.factor, alpha: src.alpha, texture: fileTexture };
  });
}

/**
 * A project material's alpha as the page builds it over the file's material (the material library's rule): a mode
 * it sets with that mode's cutoff (a cut-out's own, else the default, never the file's), its opacity; else the file's.
 */
function stampMaterialAlpha(params: Readonly<Record<string, unknown>>, file: TexelAlpha): TexelAlpha {
  const a = projectMaterialAlpha(params);
  return {
    alphaMode: a.mode === 'cutout' ? 'MASK' : a.mode === 'blend' ? 'BLEND' : a.mode === 'opaque' ? 'OPAQUE' : file.alphaMode,
    factor: a.opacity !== null ? Math.min(1, Math.max(0, a.opacity)) : file.factor,
    cutoff: a.mode === 'cutout' ? a.alphaTest! : file.cutoff,
  };
}

/** A `#rrggbb` colour as linear RGB (white where it does not parse). */
function hexLinear(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (m === null) return [1, 1, 1];
  const v = parseInt(m[1]!, 16);
  return [srgbByteLinear((v >> 16) & 255), srgbByteLinear((v >> 8) & 255), srgbByteLinear(v & 255)];
}

/**
 * The mean albedo of a model's solid and cover parts (linear RGB), each
 * weighed by triangle count: the closed render parts give the solid
 * material's colour and the open surfaces (cards) the cover's, as the stamp's
 * part bit tells its cells apart. A model with only one kind gives both its
 * colour; `albedos` by material index (a primitive without one is mid grey).
 */
export function modelStampAlbedo(g: ModelGeometry, albedos: ReadonlyArray<readonly [number, number, number]>): { solid: [number, number, number]; cover: [number, number, number] } {
  const render = modelRenderPrimitives(g, null).filter((p) => p.triangles.length > 0);
  const sums = { solid: [0, 0, 0, 0], cover: [0, 0, 0, 0] };
  for (const p of render) {
    const c = typeof p.materialIndex === 'number' ? (albedos[p.materialIndex] ?? [0.5, 0.5, 0.5]) : [0.5, 0.5, 0.5];
    const into = isClosed(p) ? sums.solid : sums.cover;
    const w = p.triangles.length;
    for (let k = 0; k < 3; k++) into[k]! += c[k]! * w;
    into[3]! += w;
  }
  const mean = (a: number[], other: number[]): [number, number, number] => {
    const from = a[3]! > 0 ? a : other[3]! > 0 ? other : [0.5, 0.5, 0.5, 1];
    return [from[0]! / from[3]!, from[1]! / from[3]!, from[2]! / from[3]!];
  };
  return { solid: mean(sums.solid, sums.cover), cover: mean(sums.cover, sums.solid) };
}

/**
 * A material's mean alpha (0 … 1) from its source and its base colour
 * texture's RGBA (null: none, or not decoded: the factor alone): 1 opaque;
 * a cut-out the share of texels it keeps (factor × alpha at its cutoff or
 * over); a blend the mean of factor × alpha.
 */
export function materialMeanAlpha(src: ModelAlphaSource, rgba: Uint8Array | null): number {
  if (src.alphaMode === 'OPAQUE') return 1;
  if (rgba === null || rgba.length < 4) return texelOpacity(src, 255);
  const n = rgba.length >>> 2;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += texelOpacity(src, rgba[i * 4 + 3]!);
  return sum / n;
}

/** The PNG base colour textures of a file's materials decoded here (the pure path); another image gives null. */
export function pngAlphaTexels(image: ModelAlphaSource['image']): Uint8Array | null {
  if (image === null) return null;
  const r = decodePngRgba(image.bytes);
  return r.ok ? r.png.rgba : null;
}

type V3 = readonly [number, number, number];

/** Whether a primitive's triangles close a volume: every edge (vertices welded by place) shared by exactly two. */
function isClosed(p: ModelGeometryPrimitive): boolean {
  if (p.triangles.length < 4) return false;
  const ids = new Map<string, number>();
  const id = (q: V3): number => {
    const k = `${Math.round(q[0] / WELD_M)},${Math.round(q[1] / WELD_M)},${Math.round(q[2] / WELD_M)}`;
    let i = ids.get(k);
    if (i === undefined) {
      i = ids.size;
      ids.set(k, i);
    }
    return i;
  };
  const vid = p.positions.map(id);
  const edges = new Map<number, number>();
  const n = ids.size + 1;
  for (const t of p.triangles) {
    const a = vid[t[0]]!, b = vid[t[1]]!, c = vid[t[2]]!;
    if (a === b || b === c || a === c) continue;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = Math.min(u, v) * n + Math.max(u, v);
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  if (edges.size === 0) return false;
  for (const c of edges.values()) if (c !== 2) return false;
  return true;
}

/** The stamp's box in cells and its cell index. */
interface Box {
  readonly lo: [number, number, number];
  readonly size: [number, number, number];
}

const cellIndex = (b: Box, x: number, y: number, z: number): number => (x * b.size[2] + z) * b.size[1] + y;

/**
 * Whether point (px, pz) is inside triangle a, b, c projected on xz, with a
 * tie rule on shared edges (a point on an edge belongs to one of the two
 * triangles), so a column crosses a closed surface an even number of times.
 */
function insideXz(px: number, pz: number, a: V3, b: V3, c: V3): boolean {
  const ax = a[0], az = a[2];
  const area = (b[0] - ax) * (c[2] - az) - (b[2] - az) * (c[0] - ax);
  if (area === 0) return false;
  // Counter-clockwise on xz, so "inside" is the same side of every edge.
  const [bx, bz, cx, cz] = area > 0 ? [b[0], b[2], c[0], c[2]] : [c[0], c[2], b[0], b[2]];
  const edge = (x0: number, z0: number, x1: number, z1: number): boolean => {
    const w = (x1 - x0) * (pz - z0) - (z1 - z0) * (px - x0);
    if (w !== 0) return w > 0;
    // On the edge: it is this triangle's when the edge is a "top" or "left" one.
    return z1 < z0 || (z1 === z0 && x1 > x0);
  };
  return edge(ax, az, bx, bz) && edge(bx, bz, cx, cz) && edge(cx, cz, ax, az);
}

/**
 * Fills cells by closed parts: for each column of sub-points (x, z) the
 * crossings of each part along y give its inside runs; a sub-point inside
 * any part counts in `inside` (sub-points of 64 a cell) and adds the most
 * alpha of the parts holding it to `alpha`.
 */
function fillClosed(b: Box, parts: readonly { prim: ModelGeometryPrimitive; alpha: number }[], inside: Uint8Array, alpha: Float32Array | null): void {
  if (parts.length === 0) return;
  const h = PROP_STAMP_CELL_M / SUB;
  const nx = b.size[0] * SUB, ny = b.size[1] * SUB, nz = b.size[2] * SUB;
  const x0 = b.lo[0] * SUB, y0 = b.lo[1] * SUB, z0 = b.lo[2] * SUB;
  // Crossings per column: (y, part) pairs.
  const cols = new Map<number, number[]>();
  parts.forEach(({ prim }, pi) => {
    for (const t of prim.triangles) {
      const a = prim.positions[t[0]]!, bb = prim.positions[t[1]]!, c = prim.positions[t[2]]!;
      const i0 = Math.max(0, Math.ceil(Math.min(a[0], bb[0], c[0]) / h - 0.5) - x0), i1 = Math.min(nx - 1, Math.floor(Math.max(a[0], bb[0], c[0]) / h - 0.5) - x0);
      const k0 = Math.max(0, Math.ceil(Math.min(a[2], bb[2], c[2]) / h - 0.5) - z0), k1 = Math.min(nz - 1, Math.floor(Math.max(a[2], bb[2], c[2]) / h - 0.5) - z0);
      const e1 = [bb[0] - a[0], bb[1] - a[1], bb[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const ny_ = e1[2]! * e2[0]! - e1[0]! * e2[2]!;
      if (ny_ === 0) continue;
      const nxn = e1[1]! * e2[2]! - e1[2]! * e2[1]!, nzn = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
      for (let i = i0; i <= i1; i++) for (let k = k0; k <= k1; k++) {
        const px = (x0 + i + 0.5) * h, pz = (z0 + k + 0.5) * h;
        if (!insideXz(px, pz, a, bb, c)) continue;
        // The plane's height at (px, pz).
        const y = a[1] - (nxn * (px - a[0]) + nzn * (pz - a[2])) / ny_;
        const key = i * nz + k;
        let list = cols.get(key);
        if (list === undefined) cols.set(key, (list = []));
        list.push(y, pi);
      }
    }
  });
  const best = new Float32Array(ny);
  for (const [key, list] of cols) {
    const i = Math.floor(key / nz), k = key % nz;
    best.fill(-1);
    for (let pi = 0; pi < parts.length; pi++) {
      const ys: number[] = [];
      for (let q = 0; q < list.length; q += 2) if (list[q + 1] === pi) ys.push(list[q]!);
      if (ys.length < 2) continue;
      ys.sort((u, v) => u - v);
      const a = parts[pi]!.alpha;
      for (let q = 0; q + 1 < ys.length; q += 2) {
        const j0 = Math.max(0, Math.ceil(ys[q]! / h - 0.5) - y0), j1 = Math.min(ny - 1, Math.ceil(ys[q + 1]! / h - 0.5) - y0 - 1);
        for (let j = j0; j <= j1; j++) if (a > best[j]!) best[j] = a;
      }
    }
    const cx = i >> 2, cz = k >> 2;
    for (let j = 0; j < ny; j++) {
      if (best[j]! < 0) continue;
      const ci = cellIndex(b, cx, j >> 2, cz);
      inside[ci]! += 1;
      if (alpha !== null) alpha[ci]! += best[j]!;
    }
  }
}

/** The area of triangle a, b, c clipped to the box lo … hi (Sutherland–Hodgman against its six planes). */
function clippedArea(a: V3, b: V3, c: V3, lo: V3, hi: V3): number {
  let poly: number[][] = [[...a], [...b], [...c]];
  for (let axis = 0; axis < 3 && poly.length > 0; axis++) for (const side of [0, 1]) {
    const bound = side === 0 ? lo[axis]! : hi[axis]!;
    const keep = (p: number[]): boolean => (side === 0 ? p[axis]! >= bound : p[axis]! <= bound);
    const next: number[][] = [];
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!, q = poly[(i + 1) % poly.length]!;
      const kp = keep(p), kq = keep(q);
      if (kp) next.push(p);
      if (kp !== kq) {
        const t = (bound - p[axis]!) / (q[axis]! - p[axis]!);
        next.push([p[0]! + t * (q[0]! - p[0]!), p[1]! + t * (q[1]! - p[1]!), p[2]! + t * (q[2]! - p[2]!)]);
      }
    }
    poly = next;
  }
  if (poly.length < 3) return 0;
  let sx = 0, sy = 0, sz = 0;
  const o = poly[0]!;
  for (let i = 1; i + 1 < poly.length; i++) {
    const u = [poly[i]![0]! - o[0]!, poly[i]![1]! - o[1]!, poly[i]![2]! - o[2]!];
    const v = [poly[i + 1]![0]! - o[0]!, poly[i + 1]![1]! - o[1]!, poly[i + 1]![2]! - o[2]!];
    sx += u[1]! * v[2]! - u[2]! * v[1]!;
    sy += u[2]! * v[0]! - u[0]! * v[2]!;
    sz += u[0]! * v[1]! - u[1]! * v[0]!;
  }
  return 0.5 * Math.hypot(sx, sy, sz);
}

/** The cells a triangle's bounds reach (inclusive), within the box. */
function cellRange(b: Box, a: V3, bb: V3, c: V3, axis: number, pad: number): [number, number] {
  const cm = PROP_STAMP_CELL_M;
  const lo = Math.max(0, Math.floor((Math.min(a[axis]!, bb[axis]!, c[axis]!) - pad) / cm) - b.lo[axis]!);
  const hi = Math.min(b.size[axis]! - 1, Math.floor((Math.max(a[axis]!, bb[axis]!, c[axis]!) + pad) / cm) - b.lo[axis]!);
  return [lo, hi];
}

/** Whether triangle a, b, c meets the box of centre `m` and half side `r` (separating axes: the box's, the normal, the nine crosses). */
function triangleMeetsBox(m: V3, r: number, a: V3, b: V3, c: V3): boolean {
  const v = [a, b, c].map((p) => [p[0] - m[0], p[1] - m[1], p[2] - m[2]] as const);
  const e = [0, 1, 2].map((i) => {
    const p = v[i]!, q = v[(i + 1) % 3]!;
    return [q[0] - p[0], q[1] - p[1], q[2] - p[2]] as const;
  });
  const sep = (l: readonly number[]): boolean => {
    if (Math.abs(l[0]!) + Math.abs(l[1]!) + Math.abs(l[2]!) < 1e-18) return false;
    const pr = v.map((p) => p[0] * l[0]! + p[1] * l[1]! + p[2] * l[2]!);
    const rad = r * (Math.abs(l[0]!) + Math.abs(l[1]!) + Math.abs(l[2]!));
    return Math.min(...pr) > rad || Math.max(...pr) < -rad;
  };
  for (const l of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) if (sep(l)) return false;
  const n = [e[0]![1] * e[1]![2] - e[0]![2] * e[1]![1], e[0]![2] * e[1]![0] - e[0]![0] * e[1]![2], e[0]![0] * e[1]![1] - e[0]![1] * e[1]![0]];
  if (sep(n)) return false;
  for (const ed of e) for (const ax of [[1, 0, 0], [0, 1, 0], [0, 0, 1]]) {
    if (sep([ax[1]! * ed[2] - ax[2]! * ed[1], ax[2]! * ed[0] - ax[0]! * ed[2], ax[0]! * ed[1] - ax[1]! * ed[0]])) return false;
  }
  return true;
}

/** What {@link buildPropStamp} made: the stamp (null: the model has no triangles) and what it could not read. */
export interface PropStampBuild {
  readonly stamp: PropStamp | null;
  /** Whether its solid cells come from `_COL` parts (else from the render geometry filled to half). */
  readonly collision: boolean;
  readonly notes: string[];
}

/**
 * The prop stamp of a model's geometry (read with `surface` so each primitive
 * names its material), each material's mean alpha by its index in `alphas`
 * (a primitive without one is opaque); `piece`: of that piece of the file
 * alone (its render levels and its own `_COL` node, where the file places it),
 * else of the whole file.
 */
export function buildPropStamp(g: ModelGeometry, alphas: readonly number[], piece: string | null = null): PropStampBuild {
  const notes = [...g.skipped];
  const render = modelRenderPrimitives(g, piece).filter((p) => p.triangles.length > 0);
  const cols = modelCollisionPrimitives(g, piece).filter((p) => p.triangles.length > 0);
  const collision = cols.length > 0;
  if (render.length === 0 && !collision) return { stamp: null, collision, notes };
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of [...render, ...cols]) for (const t of p.triangles) for (const vi of t) {
    const q = p.positions[vi]!;
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a]!, q[a]!);
      max[a] = Math.max(max[a]!, q[a]!);
    }
  }
  const cm = PROP_STAMP_CELL_M;
  const lo = min.map((v) => Math.floor(v / cm)) as [number, number, number];
  const size = max.map((v, a) => Math.max(lo[a]! + 1, Math.ceil(v / cm)) - lo[a]!) as [number, number, number];
  const n = size[0] * size[1] * size[2];
  if (n > PROP_STAMP_CELLS_MAX) {
    notes.push(`the model's box is ${size.map((s) => s * cm).join(' × ')} m: ${n} stamp cells, over ${PROP_STAMP_CELLS_MAX}; it is not stamped`);
    return { stamp: null, collision, notes };
  }
  const b: Box = { lo, size };
  const alphaOf = (p: ModelGeometryPrimitive): number => {
    const i = p.materialIndex;
    return typeof i === 'number' && alphas[i] !== undefined ? Math.min(1, Math.max(0, alphas[i]!)) : 1;
  };
  const closed: { prim: ModelGeometryPrimitive; alpha: number }[] = [];
  const open: ModelGeometryPrimitive[] = [];
  for (const p of render) (isClosed(p) ? closed.push({ prim: p, alpha: alphaOf(p) }) : open.push(p));
  const filled = new Uint8Array(n);
  const filledAlpha = new Float32Array(n);
  fillClosed(b, closed, filled, filledAlpha);
  const share = new Float32Array(n);
  const face = cm * cm;
  for (const p of open) {
    const a = alphaOf(p);
    if (a <= 0) continue;
    for (const t of p.triangles) {
      const v0 = p.positions[t[0]]!, v1 = p.positions[t[1]]!, v2 = p.positions[t[2]]!;
      const [x0, x1] = cellRange(b, v0, v1, v2, 0, 0), [y0, y1] = cellRange(b, v0, v1, v2, 1, 0), [z0, z1] = cellRange(b, v0, v1, v2, 2, 0);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
        const cl: V3 = [(lo[0] + x) * cm, (lo[1] + y) * cm, (lo[2] + z) * cm];
        const area = clippedArea(v0, v1, v2, cl, [cl[0] + cm, cl[1] + cm, cl[2] + cm]);
        if (area > 0) share[cellIndex(b, x, y, z)]! += (area / face) * a;
      }
    }
  }
  const solid = new Uint8Array(n);
  if (collision) {
    // Touch: a `_COL` triangle crosses the cell; inside: a sub-point of the cell lies in a closed `_COL` part.
    const half = cm / 2 - TOUCH_M;
    for (const p of cols) for (const t of p.triangles) {
      const v0 = p.positions[t[0]]!, v1 = p.positions[t[1]]!, v2 = p.positions[t[2]]!;
      const [x0, x1] = cellRange(b, v0, v1, v2, 0, cm), [y0, y1] = cellRange(b, v0, v1, v2, 1, cm), [z0, z1] = cellRange(b, v0, v1, v2, 2, cm);
      for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) for (let y = y0; y <= y1; y++) {
        const ci = cellIndex(b, x, y, z);
        if (solid[ci] === 1) continue;
        if (triangleMeetsBox([(lo[0] + x + 0.5) * cm, (lo[1] + y + 0.5) * cm, (lo[2] + z + 0.5) * cm], half, v0, v1, v2)) solid[ci] = 1;
      }
    }
    const within = new Uint8Array(n);
    const closedCols = cols.filter(isClosed).map((prim) => ({ prim, alpha: 1 }));
    if (closedCols.length < cols.length) notes.push(`${cols.length - closedCols.length} _COL part(s) do not close a volume: only the cells their faces cross are solid`);
    fillClosed(b, closedCols, within, null);
    for (let i = 0; i < n; i++) if (within[i]! > 0) solid[i] = 1;
  } else for (let i = 0; i < n; i++) if (filled[i]! * 2 >= SUBS) solid[i] = 1;
  const cells = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const closedShare = filledAlpha[i]! / SUBS;
    const cover = Math.round(PROP_STAMP_COVER_MASK * Math.min(1, closedShare + share[i]!));
    cells[i] = propStampCell(cover, solid[i] === 1, share[i]! > closedShare ? 1 : 0);
  }
  return { stamp: { lo, size, cells }, collision, notes };
}
