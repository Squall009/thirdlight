/**
 * Generated levels of detail in a GLB (the "generate LODs" import setting):
 * a model without authored `<piece>_LOD<n>` levels gets them from the mesh
 * simplifier, in the file itself, so Play and the export draw them like
 * authored ones and nothing is simplified at load.
 *
 * Each mesh node that can be simplified becomes `<name>_LOD0` with siblings
 * `<name>_LOD1…` beside it (the same transform, the same vertex data, a new
 * index list per primitive), which is the authored-level naming the engine
 * already reads: the levels form one LOD group, a piece keeps its base name,
 * and the collision fallback still takes LOD0. A skinned node's levels keep
 * its skin, their vertices their joints and weights, so they bend with the
 * body as LOD0 does, and a level keeps the morph targets of its mesh, by the
 * same names and at the same weights. A model that already has authored levels
 * is left as it is. Nodes that an animation moves or that carry children, draw
 * anything but triangles, or whose geometry is compressed or not plain float
 * positions are left as they are and named in the report.
 *
 * The simplifier weighs the normals and texture coordinates with the shape,
 * and sees a skinned mesh bent and what morph targets do to it
 * (`glb-shapes.ts`). Each level says how far it is from LOD0 (the node's
 * `lodError`), so it takes over as soon as nobody can tell; a level the next
 * one would replace even with the model filling the screen is not made. The
 * levels' triangles, and LOD0's, are put in an order that has the GPU work out
 * fewer vertices (not a see-through surface's: they blend in the file's
 * order).
 *
 * Pure byte work: the new index lists are appended to the binary chunk; but
 * for the order of LOD0's triangles, everything else in the file is kept byte
 * for byte.
 */
import type { MeshSimplifier, SimplifiedMesh } from '@thirdlight/asset-pipeline';
import { LOD_ERROR_EXTRA, LOD_ERROR_SCREEN, MESH_LOD_RATIOS_DEFAULT, MODEL_LOD_LEAST_TRIANGLES, MODEL_LOD_RATIOS } from '@thirdlight/project-model/limits';
import { glbBytes, isPlainObject, readGlb } from '@thirdlight/shared';

import { bentPoses, byteOffsetOf, COMPONENT, glbFile, list, primitiveShape, sizeOf, type GlbFile, type Json, type PrimitiveShape } from './glb-shapes';

/** What a generation did. */
export interface GlbLodReport {
  /** The triangle shares asked for. */
  ratios: number[];
  /** Mesh nodes that got levels. */
  nodes: number;
  /** The triangles of the nodes that got levels, per level, LOD0 first (a node with fewer levels counts its coarsest at the levels it does not have). */
  triangles: number[];
  /** The largest error of any level made, as a share of its mesh's extent. */
  maxError: number;
  /** Nodes left as they are, and why. */
  skipped: { node: string; reason: string }[];
  /** The model had authored levels: nothing was generated. */
  authored?: true;
}

/** What came of a generation: what it did, or why there are no levels. */
export type GlbLodOutcome = GlbLodReport | { error: string };

/**
 * The levels of detail a model's import generates: at these triangle shares, none (null), or at the engine's if bones
 * move the model (`with-bones`: a new model nobody said anything about; characters stand about by the dozen).
 */
export type LodsWanted = readonly number[] | 'with-bones' | null;

/** The shares a model's levels are generated at (null: it gets none). */
export const lodShares = (wanted: LodsWanted, bones: () => boolean): readonly number[] | null => (wanted === 'with-bones' ? (bones() ? MODEL_LOD_RATIOS : null) : wanted);

/** Whether a model's file draws a mesh by bones (one that cannot be read has none: its import says what is wrong with it). */
export function hasBones(glb: Uint8Array): boolean {
  const parts = readGlb(glb);
  return typeof parts !== 'string' && list(parts.json['nodes']).some((n) => isPlainObject(n) && typeof n['mesh'] === 'number' && typeof n['skin'] === 'number');
}

const LOD_RE = /_LOD\d+$/i;
// Collision and occluder nodes are never drawn as render levels: they keep their one mesh.
const HELPER_RE = /_(COL|OCC)$/i;
const ELEMENT_ARRAY_BUFFER = 34963;

/** An index list in the binary chunk (index data is always packed). */
interface IndexSpan {
  readonly from: number;
  readonly to: number;
  readonly size: number;
}

/**
 * The index lists of the file whose triangles may be put in another order where they stand, by accessor: not one a
 * see-through surface or anything but triangles is drawn by, nor one that is sparse or shares bytes with another list.
 */
function orderable({ json }: GlbFile): Map<number, IndexSpan> {
  const spans = new Map<number, IndexSpan>();
  const fixed = new Set<number>();
  for (const mesh of list(json['meshes'])) for (const p of isPlainObject(mesh) ? list(mesh['primitives']) : []) {
    const index = isPlainObject(p) ? p['indices'] : undefined;
    const acc = typeof index === 'number' ? list(json['accessors'])[index] : undefined;
    const bv = isPlainObject(acc) ? list(json['bufferViews'])[acc['bufferView'] as number] : undefined;
    if (!isPlainObject(p) || typeof index !== 'number' || !isPlainObject(acc) || !isPlainObject(bv)) continue;
    const from = byteOffsetOf(bv, acc);
    const size = COMPONENT[acc['componentType'] as number]?.bytes ?? 0;
    spans.set(index, { from, to: from + (acc['count'] as number) * size, size });
    if (blends(json, p) || (p['mode'] ?? 4) !== 4 || acc['sparse'] !== undefined) fixed.add(index);
  }
  const inPlace = [...spans].sort(([, a], [, b]) => a.from - b.from);
  let last: number | null = null;
  for (const [index, span] of inPlace) {
    if (last !== null && span.from < spans.get(last)!.to) for (const i of [last, index]) fixed.add(i);
    if (last === null || span.to > spans.get(last)!.to) last = index;
  }
  return new Map(inPlace.filter(([index]) => !fixed.has(index)));
}

/** Whether a primitive is drawn see-through (its triangles blend in the order they are listed). */
function blends(json: Json, prim: Json): boolean {
  const m = list(json['materials'])[prim['material'] as number];
  return isPlainObject(m) && m['alphaMode'] === 'BLEND';
}

/** One generated level of a mesh. */
interface MeshLevel {
  /** One index list per primitive (null: the primitive draws its own indices there). */
  readonly indices: readonly (Uint32Array | null)[];
  /** How far it lies from LOD0 (`lodError`). */
  readonly error: number;
}

interface MeshLevels {
  readonly levels: MeshLevel[];
  /** Each primitive's own index list (null: it draws its vertices in order). */
  readonly own: readonly (Uint32Array | null)[];
  /** Each primitive's triangles at LOD0. */
  readonly primTris: number[];
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));
/** What a level that lies on LOD0 (a flat one) is given as its error: one to go by, far below any that shows. */
const LEAST_ERROR = 1e-6;
/** Three figures are enough of an error, and keep it short in the file. */
const rounded = (v: number): number => Number(v.toPrecision(3));

/** One mesh's levels, or why it gets none. A primitive the simplifier cannot make simpler keeps its own indices at every level. */
function meshLevels(file: GlbFile, mesh: unknown, skin: unknown, simplifier: MeshSimplifier, ratios: readonly number[], report: GlbLodReport): MeshLevels | string {
  if (!isPlainObject(mesh)) return 'its mesh is missing';
  const prims = list(mesh['primitives']);
  const poses = bentPoses(file, skin);
  const shapes: PrimitiveShape[] = [];
  for (const p of prims) {
    const g = primitiveShape(file, p, poses);
    if (typeof g === 'string') return g;
    shapes.push(g);
  }
  const primTris = shapes.map((g) => (g.mesh.indices?.length ?? g.rest.length / 3) / 3);
  const triangles = primTris.reduce((a, b) => a + b, 0);
  const shares = ratios.filter((r, i) => i < MESH_LOD_RATIOS_DEFAULT.length || r * triangles >= MODEL_LOD_LEAST_TRIANGLES);
  const per: SimplifiedMesh[][] = [];
  for (const g of shapes) {
    try {
      per.push(simplifier.levels(g.mesh, shares, { fromFull: true }));
    } catch (e) {
      return `the simplifier failed on a primitive: ${messageOf(e)}`;
    }
  }
  const count = Math.max(0, ...per.map((l) => l.length));
  if (count === 0) return 'it cannot get simpler within the error bound';
  const across = Math.hypot(...sizeOf(shapes.map((g) => g.rest)));
  if (!(across > 0)) return 'it has no size';
  // A primitive that stopped earlier draws its last level at the coarser ones; one with no level keeps its own indices.
  const at = (p: readonly SimplifiedMesh[], l: number): SimplifiedMesh | null => p[Math.min(l, p.length - 1)] ?? null;
  const errors = Array.from({ length: count }, (_, l) => Math.max(...per.map((p) => at(p, l)?.errorAbsolute ?? 0)) / across);
  // A level the next one is as good as, however close the view, would never be drawn.
  const first = errors.findIndex((_, l) => l === count - 1 || errors[l + 1]! > LOD_ERROR_SCREEN);
  const levels = errors.slice(first).map((error, l): MeshLevel => ({ error, indices: per.map((p, k) => {
    const s = at(p, first + l);
    return s === null || blends(file.json, prims[k] as Json) ? (s?.indices ?? null) : simplifier.order(s.indices);
  }) }));
  for (const p of per) for (const s of p) report.maxError = Math.max(report.maxError, s.error);
  return { levels, own: shapes.map((g) => g.mesh.indices as Uint32Array | null), primTris };
}

/**
 * The GLB with generated levels (`glb: null`: none could be made, the model
 * has authored ones, or the file cannot be read; the report says which).
 * `ratios` are the triangle shares of levels 1… (default
 * {@link MODEL_LOD_RATIOS}; the last ones for a dense mesh only).
 */
export function generateGlbLods(glb: Uint8Array, simplifier: MeshSimplifier, ratios: readonly number[] = MODEL_LOD_RATIOS): { glb: Uint8Array | null; report: GlbLodOutcome } {
  // A file this cannot handle gets a reason the importer can show, never an internal error.
  try {
    return generate(glb, simplifier, ratios);
  } catch (e) {
    return { glb: null, report: { error: `levels of detail could not be made: ${messageOf(e)}` } };
  }
}

function generate(glb: Uint8Array, simplifier: MeshSimplifier, ratios: readonly number[]): { glb: Uint8Array | null; report: GlbLodOutcome } {
  const parts = readGlb(glb);
  if (typeof parts === 'string') return { glb: null, report: { error: parts } };
  const json = structuredClone(parts.json);
  const firstBuffer = list(json['buffers'])[0];
  if (isPlainObject(firstBuffer) && firstBuffer['uri'] !== undefined) return { glb: null, report: { error: 'the geometry is in an external buffer, not the GLB' } };
  const bin = parts.bin ?? new Uint8Array(0);
  const report: GlbLodReport = { ratios: [...ratios], nodes: 0, triangles: [], maxError: 0, skipped: [] };
  const nodes = list(json['nodes']);
  if (nodes.some((n) => isPlainObject(n) && typeof n['name'] === 'string' && LOD_RE.test(n['name']))) return { glb: null, report: { ...report, authored: true } };
  const meshes = list(json['meshes']);
  // Nodes an animation moves: a level beside one would stand still (a skinned one stands where its joints put it; the levels of a piece share its morph weights).
  const animated = new Set<number>();
  for (const a of list(json['animations'])) for (const c of isPlainObject(a) ? list(a['channels']) : []) if (isPlainObject(c) && isPlainObject(c['target']) && typeof c['target']['node'] === 'number' && c['target']['path'] !== 'weights') animated.add(c['target']['node']);
  const file = glbFile(json, bin);
  const ownLists = orderable(file);
  // Per mesh: its levels, made once however many nodes draw it (by the joints of the first that does).
  const made = new Map<number, MeshLevels | string>();
  const levelsOf = (meshIndex: number, skin: unknown): MeshLevels | string => {
    const cached = made.get(meshIndex);
    if (cached !== undefined) return cached;
    const out = meshLevels(file, meshes[meshIndex], typeof skin === 'number' ? list(json['skins'])[skin] : undefined, simplifier, ratios, report);
    made.set(meshIndex, out);
    return out;
  };

  const chunks: Uint8Array[] = [bin];
  let binLength = bin.byteLength;
  const views = list(json['bufferViews']);
  const accessors = list(json['accessors']);
  const indexAccessor = (indices: Uint32Array, vertexCount: number): number => {
    const small = vertexCount <= 65_535;
    const data = small ? new Uint16Array(indices) : indices;
    const pad = (4 - (binLength % 4)) % 4;
    if (pad > 0) chunks.push(new Uint8Array(pad));
    binLength += pad;
    views.push({ buffer: 0, byteOffset: binLength, byteLength: data.byteLength, target: ELEMENT_ARRAY_BUFFER });
    chunks.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    binLength += data.byteLength;
    accessors.push({ bufferView: views.length - 1, componentType: small ? 5123 : 5125, count: indices.length, type: 'SCALAR' });
    return accessors.length - 1;
  };
  const vertexCountOf = (prim: Json): number => {
    const acc = accessors[(prim['attributes'] as Json)['POSITION'] as number];
    return isPlainObject(acc) ? (acc['count'] as number) : 0;
  };
  // Generated meshes per (mesh, level), shared by every node that draws the mesh.
  const levelMeshes = new Map<string, number>();
  const nodeCount = nodes.length;
  // Each node's triangles per level (LOD0 first), summed into the report at the end.
  const perNode: number[][] = [];
  // Level names are `<name>_LOD<n>`: a name two nodes share gets the node's index, so their levels do not mix.
  const named = new Map<string, number>();
  for (const n of nodes) if (isPlainObject(n) && typeof n['name'] === 'string') named.set(n['name'], (named.get(n['name']) ?? 0) + 1);
  for (let i = 0; i < nodeCount; i++) {
    const node = nodes[i];
    if (!isPlainObject(node) || typeof node['mesh'] !== 'number') continue;
    const own = typeof node['name'] === 'string' && node['name'] !== '' ? node['name'] : `mesh${i}`;
    const name = (named.get(own) ?? 0) > 1 ? `${own}.${i}` : own;
    const skip = (reason: string): void => void report.skipped.push({ node: name, reason });
    if (HELPER_RE.test(name)) continue;
    if (list(node['children']).length > 0) {
      skip('it has children (they would show at its finest level only)');
      continue;
    }
    if (animated.has(i) && node['skin'] === undefined) {
      skip('an animation moves it');
      continue;
    }
    const meshIndex = node['mesh'];
    const lv = levelsOf(meshIndex, node['skin']);
    if (typeof lv === 'string') {
      skip(lv);
      continue;
    }
    report.nodes += 1;
    const tris = [lv.primTris.reduce((a, b) => a + b, 0)];
    perNode.push(tris);
    node['name'] = `${name}_LOD0`;
    const siblings: number[] = [];
    lv.levels.forEach((level, l) => {
      const key = `${meshIndex}:${l}`;
      let m = levelMeshes.get(key);
      if (m === undefined) {
        const mesh = meshes[meshIndex] as Json;
        const prims = list(mesh['primitives']) as Json[];
        // (Its extras name its morph targets.)
        meshes.push({ ...mesh, ...(typeof mesh['name'] === 'string' ? { name: `${mesh['name']}_LOD${l + 1}` } : {}), primitives: prims.map((p, k) => {
          const own = level.indices[k] ?? null;
          return own === null ? { ...p } : { ...p, indices: indexAccessor(own, vertexCountOf(p)) };
        }) });
        m = meshes.length - 1;
        levelMeshes.set(key, m);
      }
      tris.push(level.indices.reduce<number>((n, x, k) => n + (x === null ? lv.primTris[k]! : x.length / 3), 0));
      const copy: Json = { name: `${name}_LOD${l + 1}`, mesh: m };
      for (const k of ['matrix', 'translation', 'rotation', 'scale', 'skin', 'weights']) if (node[k] !== undefined) copy[k] = structuredClone(node[k]);
      copy['extras'] = { ...(isPlainObject(node['extras']) ? structuredClone(node['extras']) : {}), [LOD_ERROR_EXTRA]: rounded(Math.max(level.error, LEAST_ERROR)) };
      // Instancing goes with every level; a light on the node stays on LOD0 alone (one light, not one per level).
      if (isPlainObject(node['extensions'])) {
        const { KHR_lights_punctual: _light, ...rest } = node['extensions'];
        if (Object.keys(rest).length > 0) copy['extensions'] = structuredClone(rest);
      }
      nodes.push(copy);
      siblings.push(nodes.length - 1);
    });
    // The levels sit beside the node: in its parent's children, or in each scene that lists it as a root.
    const parent = file.parentOf.get(i);
    if (parent !== undefined) {
      const p = nodes[parent] as Json;
      p['children'] = [...list(p['children']), ...siblings];
    } else {
      for (const scene of list(json['scenes'])) {
        if (isPlainObject(scene) && list(scene['nodes']).includes(i)) scene['nodes'] = [...list(scene['nodes']), ...siblings];
      }
    }
  }
  const depth = Math.max(0, ...perNode.map((t) => t.length));
  report.triangles = Array.from({ length: depth }, (_, l) => perNode.reduce((n, t) => n + t[Math.min(l, t.length - 1)]!, 0));
  if (report.nodes === 0) return { glb: null, report };
  const out = new Uint8Array(binLength);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  // The levels in the file draw on the same vertices: LOD0's own triangles are put in order where they stand.
  const view = new DataView(out.buffer);
  for (const [meshIndex, lv] of made) if (typeof lv !== 'string') lv.own.forEach((indices, k) => {
    const span = indices === null ? undefined : ownLists.get((list((meshes[meshIndex] as Json)['primitives'])[k] as Json)['indices'] as number);
    if (span !== undefined) simplifier.order(indices!).forEach((v, i) => (span.size === 1 ? view.setUint8(span.from + i, v) : span.size === 2 ? view.setUint16(span.from + i * 2, v, true) : view.setUint32(span.from + i * 4, v, true)));
  });
  json['nodes'] = nodes;
  json['meshes'] = meshes;
  json['bufferViews'] = views;
  json['accessors'] = accessors;
  const buffers = list(json['buffers']);
  if (buffers.length === 0) json['buffers'] = [{ byteLength: binLength }];
  else (buffers[0] as Json)['byteLength'] = binLength;
  return { glb: glbBytes(JSON.stringify(json), out.length > 0 ? out : null), report };
}
