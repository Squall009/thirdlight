/**
 * The stems of a plant's model: what each of its vertices leans about when the plant gives way
 * (`interaction-field.ts`, `foliage-nodes.ts`).
 *
 * A model may be one flower, a clump of blades or a whole patch of flowers. Each of its stems leans as one, about its
 * own foot and by what presses there, so what it carries (petals, a reed's head) keeps its shape. A stem is what the
 * triangles join above the root: vertices that hold still (bend weight about 0) join nothing, so blades that share a
 * root or grow out of one carpet are stems of their own. A part rooted nowhere (petals and leaves are often separate)
 * goes with the stem it is nearest to. A level's meshes are looked at together: petals may be a mesh of their own.
 *
 * Two kinds lean otherwise:
 * - a wide stem, rooted along more than a point (a card of grass), stays above its foot line: each vertex leans about
 *   the point under it, or the card would turn its corners into the ground;
 * - a crown (a bush or a tree: it reaches far out from its foot, or its model stands high above anybody), and what
 *   stands under it, gives way only where it is touched: every vertex stands for itself.
 *
 * Worked out once a model, when a mesh of it first wears foliage ({@link giveStems}).
 */
import * as THREE from 'three';

import { lodLevel } from './pieces';

/**
 * A plant vertex's stem: its foot (x, y, z, in the mesh's own space), then how high the stem stands above it: over 0,
 * it turns about the foot as one; under 0, a wide one, each part about the point under it; 0, a crown.
 */
export const PLANT_STEM_ATTRIBUTE = 'tlStem';

/** A mesh without wind weights bends (in the wind and out of somebody's way) by its height share of this many metres. */
export const FOLIAGE_FALLBACK_HEIGHT_M = 1;

/** Up to this bend weight a vertex is the plant's root: it holds still and joins nothing. */
const ROOT_WEIGHT = 0.05;
/** Vertices of one place are one (a hard edge or a texture seam splits them): the grid they are matched on (m). */
const WELD_M = 1e-4;
/** A part without root vertices is rooted where it comes this near the model's lowest point (m, or this share of the model's height). */
const GROUND_M = 0.05;
const GROUND_SHARE = 0.1;
/** A part grows from its vertices of the lowest weight (within this), those of a rooted one at its bottom (this share of its height). */
const LOWEST_WEIGHTS = 0.02;
const BOTTOM_SHARE = 0.05;
/** A stem rooted wider (half its width) than this share of its height is a wide one. */
const WIDE_SHARE = 0.15;
/** Up to this half width (m) a wide stem asks as one what presses on it; past it its ends ask more and more for themselves. */
const WIDE_AS_ONE_M = 0.3;
/** What reaches further out past its foot than this (m, and this share of its height) is a crown. */
const CROWN_REACH_M = 0.45;
const CROWN_REACH_SHARE = 0.3;
/** A level that stands higher than this (m), or has more vertices (a wood in one mesh), is not taken apart: all of it is a crown. */
const CROWN_TALL_M = 3;
const MOST_VERTICES = 250_000;

/** A mesh of a level, as its file has it: its vertices, and every triangle list over them. */
interface PlantMesh {
  readonly geometry: THREE.BufferGeometry;
  readonly indices: Set<THREE.BufferAttribute | null>;
  /** From the mesh's space to the model's. */
  readonly toModel: THREE.Matrix4;
}

/** The level a mesh belongs to, and its stems once worked out, by its position attribute (which every draw of the mesh shares). */
const levels = new WeakMap<object, readonly PlantMesh[]>();
const stems = new WeakMap<object, THREE.BufferAttribute>();

/**
 * Remember which meshes of a model just made (its whole file, or one piece of it) make up each of its levels. The stems
 * are worked out only for plants.
 */
export function noteLevels(root: THREE.Object3D): void {
  if (levelsKnown(root)) return;
  const noted = new Map<object, PlantMesh>();
  const byLevel = new Map<number, PlantMesh[]>();
  const walk = (o: THREE.Object3D, at: THREE.Matrix4, level: number): void => {
    const own = lodLevel(o.name) ?? level;
    const mesh = o as THREE.Mesh;
    const position = positionOf(mesh);
    const before = position === undefined ? undefined : noted.get(position);
    // Meshes over the same vertices (a file split by material): one, of all their triangles.
    if (before !== undefined) before.indices.add(mesh.geometry.index);
    else if (position !== undefined) {
      const entry: PlantMesh = { geometry: mesh.geometry, indices: new Set([mesh.geometry.index]), toModel: at };
      let list = byLevel.get(own);
      if (list === undefined) byLevel.set(own, (list = []));
      list.push(entry);
      noted.set(position, entry);
      levels.set(position, list);
    }
    for (const c of o.children) {
      c.updateMatrix();
      walk(c, new THREE.Matrix4().multiplyMatrices(at, c.matrix), own);
    }
  };
  walk(root, new THREE.Matrix4(), 0);
}

const positionOf = (o: THREE.Object3D): object | undefined => ((o as THREE.Mesh).isMesh === true ? (o as THREE.Mesh).geometry.getAttribute('position') : undefined);

/** Whether the levels noted are of just the meshes under `root` (an earlier instance of the same model). */
function levelsKnown(root: THREE.Object3D): boolean {
  const here = new Set<object>();
  const lists = new Set<readonly PlantMesh[]>();
  let known = true;
  root.traverse((o) => {
    const position = positionOf(o);
    if (position === undefined) return;
    here.add(position);
    const list = levels.get(position);
    if (list === undefined) known = false;
    else lists.add(list);
  });
  return known && [...lists].reduce((n, l) => n + l.length, 0) === here.size;
}

/** Give the geometry of a mesh that wears foliage its stems (one that has them keeps them; a mesh of no noted model stands alone). */
export function giveStems(geometry: THREE.BufferGeometry): void {
  if (geometry.hasAttribute(PLANT_STEM_ATTRIBUTE)) return;
  const position = geometry.getAttribute('position');
  if (position === undefined) return;
  const level = levels.get(position) ?? [{ geometry, indices: new Set([geometry.index]), toModel: new THREE.Matrix4() }];
  if (!stems.has(position)) stemsOf(level).forEach((a, k) => stems.set(level[k]!.geometry.getAttribute('position'), a));
  const own = stems.get(position);
  if (own === undefined) return;
  geometry.setAttribute(PLANT_STEM_ATTRIBUTE, own);
  // The model's own geometry holds it too: its attributes go with the model.
  level.find((m) => m.geometry.getAttribute('position') === position)?.geometry.setAttribute(PLANT_STEM_ATTRIBUTE, own);
}

/** What the triangles join above the root, and what they stand on. */
interface Part {
  readonly own: number[];
  readonly roots: number[];
  /** Its triangles' corners (three a triangle). */
  readonly faces: number[];
  readonly box: THREE.Box3;
  rooted: boolean;
  /** Where it grows from: its foot, and how far that reaches round it (m). */
  readonly foot: THREE.Vector3;
  half: number;
  /** The rooted part it goes with (itself, a rooted one); how high that stands and how far it reaches with all it carries (m). */
  stem: Part;
  height: number;
  reach: number;
  crown: boolean;
}

/** The stems of a level's meshes, an attribute each. */
export function stemsOf(level: readonly PlantMesh[]): THREE.BufferAttribute[] {
  const first: number[] = [];
  let count = 0;
  for (const m of level) {
    first.push(count);
    count += m.geometry.getAttribute('position').count;
  }
  const at = Array.from({ length: count <= MOST_VERTICES ? count : 0 }, () => new THREE.Vector3());
  const weight = new Float64Array(at.length);
  const box = new THREE.Box3();
  level.forEach((m, k) => {
    const position = m.geometry.getAttribute('position');
    const colour = m.geometry.getAttribute('color');
    const p = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      box.expandByPoint(p.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(m.toModel));
      const v = first[k]! + i;
      if (at[v] === undefined) continue;
      at[v].copy(p);
      weight[v] = colour === undefined ? p.y / FOLIAGE_FALLBACK_HEIGHT_M : colour.getX(i);
    }
  });
  const ground = box.min.y;
  const tall = box.max.y - ground;
  const partOf = at.length === 0 || tall > CROWN_TALL_M ? [] : partsOf(level, first, at, weight, ground, tall);
  return level.map((m, k) => {
    const position = m.geometry.getAttribute('position');
    const out = new Float32Array(position.count * 4);
    const toMesh = m.toModel.clone().invert();
    const scale = m.toModel.getMaxScaleOnAxis();
    const p = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
      const stem = partOf[first[k]! + i]?.stem;
      p.fromBufferAttribute(position as THREE.BufferAttribute, i).applyMatrix4(m.toModel);
      let stand = 0;
      let own = 1;
      if (stem !== undefined && !stem.crown) {
        const wide = stem.half > WIDE_SHARE * stem.height;
        own = wide ? Math.max(0, 1 - WIDE_AS_ONE_M / stem.half) : 0;
        stand = ((wide ? -1 : 1) * stem.height) / scale;
      }
      if (stem === undefined) p.y = ground;
      else p.set(stem.foot.x + (p.x - stem.foot.x) * own, stem.foot.y, stem.foot.z + (p.z - stem.foot.z) * own);
      p.applyMatrix4(toMesh);
      out.set([p.x, p.y, p.z, stand], i * 4);
    }
    return new THREE.BufferAttribute(out, 4);
  });
}

/** Each vertex's part, every part with its stem. A vertex of none (a carpet's) is left out. */
function partsOf(level: readonly PlantMesh[], first: readonly number[], at: readonly THREE.Vector3[], weight: Float64Array, ground: number, tall: number): (Part | undefined)[] {
  const joined = Int32Array.from(at, (_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (joined[r] !== r) r = joined[r] = joined[joined[r]!]!;
    return r;
  };
  const above = (i: number): boolean => weight[i]! > ROOT_WEIGHT;
  const places = new Map<string, number>();
  at.forEach((p, i) => {
    if (!above(i)) return;
    const key = `${Math.round(p.x / WELD_M)},${Math.round(p.y / WELD_M)},${Math.round(p.z / WELD_M)}`;
    const same = places.get(key);
    if (same === undefined) places.set(key, i);
    else joined[find(i)] = find(same);
  });
  const faces: (readonly [number, number, number])[] = [];
  level.forEach((m, k) => {
    for (const index of m.indices) {
      const n = index?.count ?? m.geometry.getAttribute('position').count;
      const corner = (i: number): number => first[k]! + (index?.getX(i) ?? i);
      for (let i = 0; i + 2 < n; i += 3) faces.push([corner(i), corner(i + 1), corner(i + 2)]);
    }
  });
  for (const f of faces) {
    const up = f.filter(above);
    for (const v of up) joined[find(v)] = find(up[0]!);
  }
  const partOf: (Part | undefined)[] = new Array<Part | undefined>(at.length).fill(undefined);
  const parts: Part[] = [];
  at.forEach((p, i) => {
    if (!above(i)) return;
    const r = find(i);
    let part = partOf[r];
    if (part === undefined) {
      part = { own: [], roots: [], faces: [], box: new THREE.Box3(), rooted: false, foot: new THREE.Vector3(), half: 0, stem: undefined as unknown as Part, height: 0, reach: 0, crown: false };
      parts.push(part);
      partOf[r] = part;
    }
    partOf[i] = part;
    part.own.push(i);
    part.box.expandByPoint(p);
  });
  for (const f of faces) {
    const up = f.find(above);
    if (up === undefined) continue;
    const part = partOf[up]!;
    part.faces.push(...f);
    for (const v of f) {
      if (above(v)) continue;
      partOf[v] = part;
      part.roots.push(v);
      part.box.expandByPoint(at[v]!);
    }
  }
  for (const part of parts) root(part, at, weight, ground + Math.max(GROUND_M, GROUND_SHARE * tall));
  const nearest = nearestOf(parts.filter((p) => p.rooted), at);
  for (const part of parts) {
    const stem = part.rooted ? part : (nearest(part.foot) ?? part);
    part.stem = stem;
    // Nothing to go with: it stands on the ground under itself.
    if (stem === part && !part.rooted) part.foot.y = ground;
    stem.height = Math.max(stem.height, part.box.max.y - stem.foot.y);
    for (const i of part.own) stem.reach = Math.max(stem.reach, Math.hypot(at[i]!.x - stem.foot.x, at[i]!.z - stem.foot.z));
  }
  const crowns = parts.filter((p) => p.stem === p && p.reach - p.half > Math.max(CROWN_REACH_M, CROWN_REACH_SHARE * p.height));
  for (const part of parts) part.crown = part.stem === part && crowns.some((c) => Math.hypot(c.foot.x - part.foot.x, c.foot.z - part.foot.z) <= c.reach);
  return partOf;
}

/** Find where a part grows from; it is rooted when that is the plant's root, or no higher than `ground`. */
function root(part: Part, at: readonly THREE.Vector3[], weight: Float64Array, ground: number): void {
  part.rooted = part.roots.length > 0 || part.box.min.y <= ground;
  let from = part.roots;
  if (from.length === 0) {
    const least = part.own.reduce((m, i) => Math.min(m, weight[i]!), Number.POSITIVE_INFINITY) + LOWEST_WEIGHTS;
    from = part.own.filter((i) => weight[i]! <= least);
    if (part.rooted) {
      const bottom = from.reduce((m, i) => Math.min(m, at[i]!.y), Number.POSITIVE_INFINITY) + BOTTOM_SHARE * (part.box.max.y - part.box.min.y);
      from = from.filter((i) => at[i]!.y <= bottom);
    }
  }
  // The middle of where they are, however many vertices each place has.
  const middle = new THREE.Box3();
  for (const i of from) middle.expandByPoint(at[i]!);
  middle.getCenter(part.foot);
  part.half = from.reduce((m, i) => Math.max(m, Math.hypot(at[i]!.x - part.foot.x, at[i]!.z - part.foot.z)), 0);
}

const _edge = new THREE.Line3();
const _near = new THREE.Vector3();

/** What answers which of `parts` has the triangle edge nearest to a point (null: there are none). */
function nearestOf(parts: readonly Part[], at: readonly THREE.Vector3[]): (p: THREE.Vector3) => Part | null {
  // By where they begin along x, so that of a whole meadow only those beside the point are looked at.
  const byX = [...parts].sort((a, b) => a.box.min.x - b.box.min.x);
  const widest = byX.reduce((m, part) => Math.max(m, part.box.max.x - part.box.min.x), 0);
  return (p) => {
    let best = Number.POSITIVE_INFINITY;
    let found: Part | null = null;
    const look = (part: Part): void => {
      if (part.box.distanceToPoint(p) >= best) return;
      for (let i = 0; i < part.faces.length; i++) {
        const next = i % 3 === 2 ? i - 2 : i + 1;
        const d = _edge.set(at[part.faces[i]!]!, at[part.faces[next]!]!).closestPointToPoint(p, true, _near).distanceTo(p);
        if (d < best) {
          best = d;
          found = part;
        }
      }
    };
    let [after, end] = [0, byX.length];
    while (after < end) {
      const mid = (after + end) >> 1;
      if (byX[mid]!.box.min.x < p.x) after = mid + 1;
      else end = mid;
    }
    let before = after - 1;
    for (;;) {
      const right = byX[after];
      const left = byX[before];
      const more = right !== undefined && right.box.min.x - p.x < best;
      const less = left !== undefined && p.x - left.box.min.x - widest < best;
      if (!more && !less) return found;
      if (more) look(byX[after++]!);
      if (less) look(byX[before--]!);
    }
  };
}
