/**
 * The world map's markers, pure: what the Scene view already holds, as
 * places on the map. Structure objects by their footprint (the outline of
 * their grid's cells where the object places it), water bodies by their seed
 * and level, fog bodies by their box, stamped props by a dot, and the large
 * plants by a square a tile whose size follows how many grow there (the
 * tiles the view has read). Nothing is read or stored for the map: the
 * markers are made again from the projection whenever it changes.
 *
 * Their lines are made for a size on screen (`metresPerPixel`: how much
 * ground a pixel covers at the map's height), so a prop's dot or a water
 * body's ring stays a few pixels across however far the map is zoomed out;
 * the outlines of structures and fog boxes and the plant squares are the
 * ground they cover (a plant square at least a dot's size), and structures
 * and fog boxes keep a dot at their point, so a small one stays seen from
 * high up. A marker under the pointer is
 * found on screen, by its point or inside its outline.
 */
import { isStampedObject } from '@thirdlight/project-model/model-stamp';
import { GridFrame, PLANT_TILE_M, VOXEL_SIZE_M, type GridPlacement } from '@thirdlight/voxel';
import type { ProjectedEntity } from '../session/projection';

type V3 = readonly [number, number, number];

/** The kinds of marker, each switched on or off on the map. */
export const MAP_MARKER_KINDS = Object.freeze(['structure', 'water', 'fog', 'prop', 'plants'] as const);
export type MapMarkerKind = (typeof MAP_MARKER_KINDS)[number];

/** Every kind shown: the map's switches as it opens. */
export const ALL_MAP_MARKERS: Readonly<Record<MapMarkerKind, boolean>> = Object.freeze({ structure: true, water: true, fog: true, prop: true, plants: true });

/** A dot's side on screen (px): a prop, a water body's seed, the least a plant square or an outline shrinks to. */
export const MAP_DOT_PX = 9;
/** A water body's level ring's radius on screen (px). */
export const MAP_RING_PX = 14;
/** How near the pointer must come to a marker's point to be over it (px). */
export const MAP_PICK_PX = 9;
/** The share of a tile's side the square of its densest tile covers. */
const PLANT_SQUARE_SHARE = 0.9;

export interface MapMarker {
  readonly kind: MapMarkerKind;
  /** Its key on the map (the object's id; a plant tile's `plants:<world>:<tx>,<tz>`). */
  readonly key: string;
  /** What hovering it says. */
  readonly name: string;
  /** Where it stands (world metres): its point on screen. */
  readonly at: V3;
  /** The object a click on it selects (null: none: a plant tile). */
  readonly entity: string | null;
  /** Its outline on the ground (a closed polygon, world metres; null: a point). */
  readonly outline: readonly V3[] | null;
  /** A fog box's height (metres over its outline). */
  readonly height?: number;
  /** A water body's level (metres). */
  readonly level?: number;
  /** A plant tile's count. */
  readonly count?: number;
}

/** A structure object as the Scene view draws its grid: its cells' box (inclusive, its own grid's cells) and its place. */
export interface MapStructure {
  readonly id: string;
  readonly box: { readonly min: readonly number[]; readonly max: readonly number[] } | null;
  readonly place: GridPlacement;
}

/** A tile of large plants the view has read: its world, tile, how many grow there and their mean height. */
export interface MapPlantTile {
  readonly world: string;
  readonly tile: readonly [number, number];
  readonly count: number;
  readonly y: number;
}

export interface MapMarkerInput {
  readonly entities: readonly ProjectedEntity[];
  /** An object's world position (null: not drawn). */
  readonly positionOf: (id: string) => V3 | null;
  /** Whether an object is static by its effective flag (a parent's counts). */
  readonly staticOf: (id: string) => boolean;
  readonly structures: readonly MapStructure[];
  readonly plantTiles: readonly MapPlantTile[];
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The map's markers from the Scene view's objects, structure draws and plant tiles. */
export function mapMarkers(input: MapMarkerInput): MapMarker[] {
  const out: MapMarker[] = [];
  const named = new Map(input.entities.map((e) => [e.id, e.name] as const));
  for (const s of input.structures) {
    if (s.box === null) continue;
    const f = new GridFrame(s.place);
    const [x0, y0, z0] = [s.box.min[0]!, s.box.min[1]!, s.box.min[2]!].map((v) => v * VOXEL_SIZE_M) as [number, number, number];
    const [x1, z1] = [(s.box.max[0]! + 1) * VOXEL_SIZE_M, (s.box.max[2]! + 1) * VOXEL_SIZE_M];
    const outline = ([[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const).map(([x, z]) => f.toWorld(x, y0, z) as V3);
    const at = f.toWorld((x0 + x1) / 2, y0, (z0 + z1) / 2) as V3;
    out.push({ kind: 'structure', key: s.id, name: named.get(s.id) ?? s.id, at, entity: s.id, outline });
  }
  for (const e of input.entities) {
    const at = input.positionOf(e.id);
    if (at === null) continue;
    const water = e.components['waterBody'] as { level?: unknown } | undefined;
    if (water !== undefined && num(water.level)) out.push({ kind: 'water', key: e.id, name: e.name, at, entity: e.id, outline: null, level: water.level });
    const fog = e.components['fogBody'] as { size?: unknown } | undefined;
    if (fog !== undefined && Array.isArray(fog.size) && fog.size.length === 3 && fog.size.every((v) => num(v) && v > 0)) {
      // The box stands on its object's position (its bottom centre), level with the world's axes.
      const [w, h, d] = fog.size as [number, number, number];
      const outline: V3[] = [[at[0] - w / 2, at[1], at[2] - d / 2], [at[0] + w / 2, at[1], at[2] - d / 2], [at[0] + w / 2, at[1], at[2] + d / 2], [at[0] - w / 2, at[1], at[2] + d / 2]];
      out.push({ kind: 'fog', key: e.id, name: e.name, at, entity: e.id, outline, height: h });
    }
    if (isStampedObject({ static: input.staticOf(e.id), components: e.components })) out.push({ kind: 'prop', key: e.id, name: e.name, at, entity: e.id, outline: null });
  }
  for (const t of input.plantTiles) {
    if (t.count <= 0) continue;
    const at: V3 = [(t.tile[0] + 0.5) * PLANT_TILE_M, t.y, (t.tile[1] + 0.5) * PLANT_TILE_M];
    out.push({ kind: 'plants', key: `plants:${t.world}:${t.tile[0]},${t.tile[1]}`, name: `${t.count} large plant${t.count === 1 ? '' : 's'} (${t.world}, tile ${t.tile[0]}, ${t.tile[1]})`, at, entity: null, outline: null, count: t.count });
  }
  return out;
}

/** The marker lines of each kind (pairs of points, world metres, three numbers a point), for a pixel's worth of ground. */
export function mapMarkerLines(markers: readonly MapMarker[], metresPerPixel: number, shown: Readonly<Record<MapMarkerKind, boolean>> = ALL_MAP_MARKERS): Record<MapMarkerKind, number[]> {
  const out: Record<MapMarkerKind, number[]> = { structure: [], water: [], fog: [], prop: [], plants: [] };
  const px = Math.max(1e-6, metresPerPixel);
  const dot = MAP_DOT_PX * px;
  const maxCount = Math.max(1, ...markers.filter((m) => m.kind === 'plants').map((m) => m.count ?? 0));
  const seg = (list: number[], a: V3, b: V3): void => void list.push(a[0], a[1], a[2], b[0], b[1], b[2]);
  const loop = (list: number[], pts: readonly V3[]): void => {
    for (let i = 0; i < pts.length; i++) seg(list, pts[i]!, pts[(i + 1) % pts.length]!);
  };
  const square = (c: V3, side: number): V3[] => {
    const h = side / 2;
    return [[c[0] - h, c[1], c[2] - h], [c[0] + h, c[1], c[2] - h], [c[0] + h, c[1], c[2] + h], [c[0] - h, c[1], c[2] + h]];
  };
  for (const m of markers) {
    if (!shown[m.kind]) continue;
    const list = out[m.kind];
    if (m.kind === 'structure' && m.outline !== null) {
      loop(list, m.outline);
      loop(list, square(m.at, dot * 0.6));
    } else if (m.kind === 'fog' && m.outline !== null) {
      const h = m.height ?? 0;
      const top = m.outline.map((p) => [p[0], p[1] + h, p[2]] as V3);
      loop(list, m.outline);
      loop(list, top);
      for (let i = 0; i < m.outline.length; i++) seg(list, m.outline[i]!, top[i]!);
      // A box a few metres across is under a pixel from high up: its point stays a dot's size.
      loop(list, square(m.at, dot * 0.6));
    } else if (m.kind === 'water') {
      // The seed's dot, a post up to the level and the level's ring round it.
      loop(list, square(m.at, dot));
      const level = m.level ?? m.at[1];
      seg(list, m.at, [m.at[0], level, m.at[2]]);
      const r = MAP_RING_PX * px;
      const ring: V3[] = Array.from({ length: 24 }, (_, i) => [m.at[0] + r * Math.cos((i / 24) * 2 * Math.PI), level, m.at[2] + r * Math.sin((i / 24) * 2 * Math.PI)]);
      loop(list, ring);
    } else if (m.kind === 'prop') {
      const s = square(m.at, dot);
      loop(list, s);
      seg(list, s[0]!, s[2]!);
      seg(list, s[1]!, s[3]!);
    } else if (m.kind === 'plants') {
      const side = Math.max(dot, PLANT_TILE_M * PLANT_SQUARE_SHARE * Math.sqrt((m.count ?? 0) / maxCount));
      const s = square(m.at, side);
      loop(list, s);
      seg(list, s[0]!, s[2]!);
    }
  }
  return out;
}

/** Whether screen point (x, y) lies inside a polygon of screen points. */
function insidePolygon(x: number, y: number, poly: ReadonlyArray<readonly [number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The marker under screen point (x, y) (`project`: a world point to screen pixels, null behind the camera): the one
 * whose point is nearest within {@link MAP_PICK_PX}, else the smallest outline the point is inside; null: none.
 */
export function pickMapMarker(markers: readonly MapMarker[], shown: Readonly<Record<MapMarkerKind, boolean>>, project: (p: V3) => readonly [number, number] | null, x: number, y: number): MapMarker | null {
  let best: MapMarker | null = null;
  let bestD = MAP_PICK_PX;
  for (const m of markers) {
    if (!shown[m.kind]) continue;
    const s = project(m.at);
    if (s === null) continue;
    const d = Math.hypot(s[0] - x, s[1] - y);
    if (d <= bestD) {
      bestD = d;
      best = m;
    }
  }
  if (best !== null) return best;
  let area = Infinity;
  for (const m of markers) {
    if (!shown[m.kind] || m.outline === null) continue;
    const poly = m.outline.map(project);
    if (poly.some((p) => p === null)) continue;
    const pts = poly as Array<readonly [number, number]>;
    if (!insidePolygon(x, y, pts)) continue;
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += (pts[j]![0] + pts[i]![0]) * (pts[j]![1] - pts[i]![1]);
    if (Math.abs(a) / 2 < area) {
      area = Math.abs(a) / 2;
      best = m;
    }
  }
  return best;
}

/** How many markers of each kind (what the map's switches show beside each kind). */
export function markerCounts(markers: readonly MapMarker[]): Record<MapMarkerKind, number> {
  const out: Record<MapMarkerKind, number> = { structure: 0, water: 0, fog: 0, prop: 0, plants: 0 };
  for (const m of markers) out[m.kind]++;
  return out;
}
