/**
 * A model's render levels read from its GLB bytes: the triangles drawn at
 * each level and the size its switch distances are measured from, for the
 * whole file or one piece of it.
 *
 * Why here: the dressing check (a Problems row for a species whose model has
 * one level, or a heavy last level) and the Dressing card (triangles a level,
 * where each takes over) read the same file the same way, and the renderer
 * groups levels by the same rule: sibling `<base>_LOD<n>` nodes under any
 * parent make one group (the adapter's `applyLodGroups`), a group of one
 * node is no group, and meshes outside every group are drawn at every level.
 * The geometry comes from {@link readModelGeometry}, the reader the kit check
 * and the stamps use; collision and occluder nodes are not drawn and not
 * counted.
 *
 * Pure: bytes in, data out.
 */
import { MODEL_LOD_RE, readModelGeometry } from './model-collision';
import { lodDistanceForSize, lodScreenSizesFor, type ModelLodSettings } from './model-lod';

export interface ModelLevelFacts {
  /** Triangles drawn at each level, level 0 first (one entry: the model has no levels of its own). */
  readonly triangles: readonly number[];
  /**
   * The bounding sphere radius (m, the model's own frame) of the first level
   * group's level 0, the size its switch distances are measured from (the
   * renderer's rule); 0 when the model has no level group.
   */
  readonly radius: number;
}

/** A path segment's node name (a later sibling of the same name carries `~<k>`). */
const segmentName = (segment: string): string => segment.replace(/~\d+$/, '');

/**
 * The render levels of the file (`piece` null) or of one of its pieces. Null:
 * the bytes are not a readable model. No triangles (an empty list): the piece
 * is not in the file, or nothing in it is drawn.
 */
export function modelLevelFacts(bytes: Uint8Array, piece: string | null): ModelLevelFacts | null {
  const read = readModelGeometry(bytes);
  if (!read.ok) return null;
  const prims = read.geometry.primitives.filter((p) => !p.collision && !p.occluder && (piece === null || p.piece === piece));
  // Each group: its key (the parent's path and the base name), its levels' triangles and level-0 bounds.
  const groups = new Map<string, Map<number, { tris: number; min: number[]; max: number[] }>>();
  let free = 0;
  for (const p of prims) {
    const segments = p.node.split('/');
    let at = -1;
    let match: RegExpExecArray | null = null;
    for (let i = segments.length - 1; i >= 0 && match === null; i -= 1) {
      match = MODEL_LOD_RE.exec(segmentName(segments[i]!));
      if (match !== null) at = i;
    }
    if (match === null || match[1] === undefined || match[1] === '') {
      free += p.triangles.length;
      continue;
    }
    const key = `${segments.slice(0, at).join('/')}/${match[1]}`;
    const levels = groups.get(key) ?? new Map<number, { tris: number; min: number[]; max: number[] }>();
    const level = Number(match[2]);
    const entry = levels.get(level) ?? { tris: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
    entry.tris += p.triangles.length;
    for (const v of p.positions) for (let k = 0; k < 3; k += 1) {
      entry.min[k] = Math.min(entry.min[k]!, v[k]!);
      entry.max[k] = Math.max(entry.max[k]!, v[k]!);
    }
    levels.set(level, entry);
    groups.set(key, levels);
  }
  // A group of one node is no group: it is drawn at every level, as the renderer leaves it.
  const sets: { tris: number; min: number[]; max: number[] }[][] = [];
  for (const levels of groups.values()) {
    const list = [...levels].sort((a, b) => a[0] - b[0]).map(([, e]) => e);
    if (list.length < 2) free += list[0]!.tris;
    else sets.push(list);
  }
  const count = Math.max(1, ...sets.map((s) => s.length));
  const triangles = Array.from({ length: count }, (_, i) => free + sets.reduce((n, s) => n + s[Math.min(i, s.length - 1)]!.tris, 0));
  if (free === 0 && sets.length === 0) return { triangles: [], radius: 0 };
  const first = sets[0]?.[0];
  const radius = first === undefined || !Number.isFinite(first.min[0]!) ? 0 : Math.hypot(first.max[0]! - first.min[0]!, first.max[1]! - first.min[1]!, first.max[2]! - first.min[2]!) / 2;
  return { triangles, radius };
}

/**
 * Where each level after the first takes over (m, a copy at scale 1, the
 * model's own screen sizes or the defaults, before the project's LOD bias):
 * `levels - 1` distances.
 */
export function modelLevelSwitchDistances(facts: ModelLevelFacts, lod: ModelLodSettings | undefined): number[] {
  if (facts.triangles.length < 2) return [];
  return lodScreenSizesFor(lod, facts.triangles.length).map((size, i) => lodDistanceForSize(facts.radius, size, i + 1));
}
