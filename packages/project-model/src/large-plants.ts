/**
 * The large-plant set: the dressings' `large` species (trees, bushes,
 * boulders) placed by their rules on a voxel world's ground, as a generated
 * set with overrides, never as scene objects (a large world holds millions
 * of them).
 *
 * **Generated**: a list a 256 m tile of the world's ground ({@link PLANT_TILE_M}),
 * each plant's species (its dressing's id and its place in the list), its
 * candidate key (the scatter core's candidate cell, the same through every
 * generation that keeps it), its place, its turn about up and its size. The
 * core places a large species as it places any stored scatter rule
 * (`bakeScatterCell`): one candidate a cell of `1 / density` m², kept where
 * the species grows (the voxel source's answer, voxel-dressing-source.ts)
 * and no wanted neighbour within its spacing ranks higher; its size and turn
 * from the species' ranges by the candidate's own hash
 * (`scatterCandidateTurn`). A plant stands upright on its surface: the list
 * holds no lean. A plant belongs to the tile its candidate point lies in, and
 * every decision reads only the candidate's surroundings, so one tile made
 * alone is what a whole-world generation makes there, in any order and on
 * any thread. A list is a function of the world's ground and the dressings,
 * stored to be read and made again whenever it is gone.
 *
 * **Overrides** (authoring data, by the core's candidate keys): `erased` keys
 * (no plant there), `moved` keys (the plant stands at the place, turn and
 * size given), and `added` plants of a species where the rules put none. A
 * key whose candidate the lists no longer hold is a misfit: kept, reported.
 *
 * Pure: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import { dressingRule, PLANT_TILE_M, plantTileKey, plantTileOf, SURFACE_DISTANCE_CAP_M, VOXEL_SIZE_M, type ShippedPlant } from '@thirdlight/voxel';
import { DRESSING_DRAWING_FIELDS, DRESSING_LIMITS, dressingSpeciesRule, PLANT_BRUSH_LIMITS } from './dressing';
import { bakeScatterCell, scatterCandidateTurn, scatterRuleSeed, type ScatterRule, type ScatterSurface } from './scatter';
import { ID_RE } from './validate';
import { bakedSpeciesRule, voxelCoverTable, voxelPointScatterSurface, type PointSurfaceSource, type VoxelCoverTable } from './voxel-dressing-source';
import type { BindableMaterial } from './voxel-materials';
import type { DressingAreaBox, DressingDef, DressingSpecies } from './dressing';

/** The plant files' format this build writes and reads. */
export const PLANTS_FORMAT = 1;

// The tile grid is the voxel package's (its tile reader reads by it): re-exported for the model's readers.
export { PLANT_TILE_M, plantTileKey, plantTileOf };

/** One generated plant. */
export interface LargePlant {
  /** Its species: the dressing's id and the species' place in its list. */
  readonly dressing: string;
  readonly species: number;
  /** The scatter core's candidate cell (ix, iz) of its species. */
  readonly key: readonly [number, number];
  /** Where it stands (world metres: the candidate's point on its surface). */
  readonly at: readonly [number, number, number];
  /** Its turn about up, degrees. */
  readonly yaw: number;
  /** Its uniform size. */
  readonly scale: number;
}

/** A tile's generated list. */
export interface PlantTileList {
  readonly plantsFormat: typeof PLANTS_FORMAT;
  /** The tile (tx, tz): world metres [tx · 256, (tx + 1) · 256) by the same along z. */
  readonly tile: readonly [number, number];
  /** By dressing (the table's order), species, then candidate (z, then x). */
  readonly plants: readonly LargePlant[];
}

/** A plant's place, turn and size as an override gives it. */
export interface PlantPose {
  readonly at: readonly [number, number, number];
  readonly yaw: number;
  readonly scale: number;
}

/** A plant added by hand: its species and its pose. */
export interface AddedPlant extends PlantPose {
  readonly dressing: string;
  readonly species: number;
}

/** A world's plant overrides (`plants/overrides.json`). */
export interface PlantOverrides {
  readonly plantsFormat: typeof PLANTS_FORMAT;
  /** Candidate keys ({@link plantKey}) with no plant, ascending. */
  readonly erased: readonly string[];
  /** Candidate keys whose plant stands where given, by key (ascending in the file). */
  readonly moved: Readonly<Record<string, PlantPose>>;
  /** Plants added by hand, in the order they were added. */
  readonly added: readonly AddedPlant[];
}

/** No overrides. */
export const NO_PLANT_OVERRIDES: PlantOverrides = Object.freeze({ plantsFormat: PLANTS_FORMAT, erased: Object.freeze([]), moved: Object.freeze({}), added: Object.freeze([]) });

/** A plant as the world holds it once the overrides are applied: its name, species and pose. */
export interface PlacedPlant extends AddedPlant {
  /** A generated plant's candidate key, or `+<n>` for the n-th added plant. */
  readonly id: string;
}

/** A plant's candidate key as the overrides name it: `<dressing>:<species>:<ix>,<iz>`. */
export function plantKey(dressing: string, species: number, key: readonly [number, number]): string {
  return `${dressing}:${species}:${key[0]},${key[1]}`;
}

const KEY_RE = /^([a-z0-9][a-z0-9_-]*):(\d{1,6}):(-?\d{1,10}),(-?\d{1,10})$/;

/** A candidate key's parts (null: not a key). */
export function parsePlantKey(s: string): { dressing: string; species: number; key: [number, number] } | null {
  const m = KEY_RE.exec(s);
  if (m === null || !ID_RE.test(m[1]!)) return null;
  const key: [number, number] = [Number(m[3]), Number(m[4])];
  return key.every(Number.isSafeInteger) ? { dressing: m[1]!, species: Number(m[2]), key } : null;
}

/** The dressings some voxel material names that hold a large species, as the generator reads them (plain data: sent to a worker as it is). */
export function largePlantTable(content: { readonly materials?: readonly BindableMaterial[]; readonly dressings?: readonly DressingDef[] } | null | undefined): VoxelCoverTable {
  const all = voxelCoverTable(content);
  const keep = all.dressings.map((d) => d.species.some((s) => s.class === 'large'));
  const index = new Map<number, number>();
  const dressings = all.dressings.filter((_, i) => {
    if (keep[i]) index.set(i, index.size);
    return keep[i];
  });
  return { dressings, materials: all.materials.flatMap(([m, i]) => (index.has(i) ? [[m, index.get(i)!] as const] : [])) };
}

/** Whether a table places any plant. */
export function tableHasPlants(t: VoxelCoverTable): boolean {
  return t.materials.length > 0 && t.dressings.some((d) => d.species.some((s) => s.class === 'large'));
}

/**
 * A large species as the material rule compares it: its `area` boxes stand for whether any is `inside` (a species
 * with an inside box grows nowhere else, so that is a change everywhere); which boxes it lists is compared apart
 * ({@link changedLargeAreaBoxes}), a change of them reaching only the places they cover.
 */
function largeSpeciesSig(species: DressingSpecies): unknown {
  // How plants are drawn never moves one: those fields are the draw's, read from the table, no tile made again.
  const s: DressingSpecies = { ...species };
  for (const k of DRESSING_DRAWING_FIELDS) delete s[k];
  if (s.conditions?.area === undefined) return s;
  const { area, ...rest } = s.conditions;
  const { conditions: _conditions, ...base } = s;
  const c = area.some((b) => b.grow === 'inside') ? { ...rest, area: 'inside' } : rest;
  return Object.keys(c).length > 0 ? { ...base, conditions: c } : base;
}

/**
 * The voxel material ids whose large plants two tables decide differently: a material whose dressing's large species
 * (with their places in the dressing's list, which the candidate keys name) differ, or that names another dressing
 * with large species. A table edit touching no large species (a cover species, a material naming a dressing with none
 * before and after) changes none, and no tile is made again for it; nor does a change of a species' area boxes alone
 * ({@link changedLargeAreaBoxes}), nor of how its plants are drawn (`DRESSING_DRAWING_FIELDS`). Where a large species
 * keeps others clear (`clearOthers`), any large species' change is every material's. Ascending.
 */
export function changedLargeMaterials(before: VoxelCoverTable, after: VoxelCoverTable): number[] {
  const sig = (t: VoxelCoverTable): Map<number, string> => {
    const byDressing = t.dressings.map((d) => {
      const large = d.species.flatMap((s, i) => (s.class === 'large' ? [[i, largeSpeciesSig(s)]] : []));
      return large.length === 0 ? null : JSON.stringify([d.dressingId, large]);
    });
    return new Map(t.materials.flatMap(([m, i]) => (byDressing[i] == null ? [] : [[m, byDressing[i]!] as const])));
  };
  const a = sig(before);
  const b = sig(after);
  const all = [...new Set([...a.keys(), ...b.keys()])];
  // Where a species keeps others clear, any large species' change can move another dressing's plants: every material.
  const clears = (t: VoxelCoverTable): boolean => t.dressings.some((d) => d.species.some((s) => s.class === 'large' && (s.clearOthers ?? 0) > 0));
  const every = (t: VoxelCoverTable): string =>
    JSON.stringify(t.dressings.flatMap((d) => {
      const large = d.species.flatMap((s, i) => (s.class === 'large' ? [[i, largeSpeciesSig(s)]] : []));
      return large.length === 0 ? [] : [[d.dressingId, large]];
    }));
  if ((clears(before) || clears(after)) && every(before) !== every(after)) return all.sort((x, y) => x - y);
  return all.filter((m) => a.get(m) !== b.get(m)).sort((x, y) => x - y);
}

/**
 * The area boxes whose places two tables' large species decide differently: of a large species both tables hold
 * alike but for which boxes it lists ({@link changedLargeMaterials} makes every other change a material's), each box
 * one lists and the other does not. Whether a point grows changes only inside such a box, so the tiles it meets,
 * grown by the plants' reach, are all a change of the boxes makes again.
 */
export function changedLargeAreaBoxes(before: VoxelCoverTable, after: VoxelCoverTable): DressingAreaBox[] {
  const out: DressingAreaBox[] = [];
  const key = (b: DressingAreaBox): string => JSON.stringify([b.grow, b.min, b.max]);
  for (const d of after.dressings) {
    const was = before.dressings.find((x) => x.dressingId === d.dressingId);
    if (was === undefined) continue;
    d.species.forEach((s, i) => {
      const w = was.species[i];
      if (s.class !== 'large' || w?.class !== 'large' || JSON.stringify(largeSpeciesSig(s)) !== JSON.stringify(largeSpeciesSig(w))) return;
      const a = new Set((w.conditions?.area ?? []).map(key));
      const b = new Set((s.conditions?.area ?? []).map(key));
      for (const box of w.conditions?.area ?? []) if (!b.has(key(box))) out.push(box);
      for (const box of s.conditions?.area ?? []) if (!a.has(key(box))) out.push(box);
    });
  }
  return out;
}

/**
 * Metres past a changed cell within which a plant may be decided otherwise: the largest large species' spacing (a
 * candidate's neighbours) and the surface fields' own reach (slope and the two distances), a cell more for the
 * neighbour's slope.
 */
export function plantReachM(t: VoxelCoverTable): number {
  let spacing = 0;
  let clear = 0;
  for (const d of t.dressings) for (const s of d.species) if (s.class === 'large') {
    spacing = Math.max(spacing, s.spacing ?? 0);
    clear = Math.max(clear, s.clearOthers ?? 0);
  }
  // A plant another species' gives way to lies that species' distance past it.
  return spacing + clear + SURFACE_DISTANCE_CAP_M + 2 * VOXEL_SIZE_M;
}

/** The tiles a rectangle of world metres [x0, z0, x1, z1] (inclusive) meets once grown by `reach`, z then x. */
export function plantTilesOfRect(x0: number, z0: number, x1: number, z1: number, reach: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  const [ax, az] = plantTileOf(x0 - reach, z0 - reach);
  const [bx, bz] = plantTileOf(x1 + reach, z1 + reach);
  for (let tz = az; tz <= bz; tz++) for (let tx = ax; tx <= bx; tx++) out.push([tx, tz]);
  return out;
}

/**
 * A tile's generated plants from a world's cells read point by point
 * (`src`: its ground, its structures, and its hand-placed props' cells, never
 * the set's own), every large species of the table's dressings in turn.
 *
 * Species keep clear of each other by their `clearOthers` (dressing.ts): a
 * plant within the larger of two species' distances (across the ground) of a
 * plant of the species that wins (the larger distance; equal, the earlier in
 * the table) is not placed. The winner's plants are its own rules' (placed
 * over the tile and that distance round it, never after their own clearing),
 * so a tile made alone is what a whole-world generation makes there.
 */
export function largePlantsOfTile(src: PointSurfaceSource, tile: readonly [number, number], table: VoxelCoverTable): LargePlant[] {
  const out: LargePlant[] = [];
  if (table.materials.length === 0) return out;
  const rect: [number, number, number, number] = [tile[0] * PLANT_TILE_M, tile[1] * PLANT_TILE_M, (tile[0] + 1) * PLANT_TILE_M, (tile[1] + 1) * PLANT_TILE_M];
  const dressingOf = new Map(table.materials);
  const large: LargeEntry[] = [];
  table.dressings.forEach((d, di) => {
    d.species.forEach((s, si) => {
      if (s.class !== 'large') return;
      const rule = dressingSpeciesRule(s, si);
      const surface = voxelPointScatterSurface(src, { rule: dressingRule(s.conditions), seed: scatterRuleSeed(rule), grows: (m) => dressingOf.get(m) === di });
      large.push({ dressing: d.dressingId, index: si, rule, surface, clear: s.clearOthers ?? 0, around: null });
    });
  });
  const most = Math.max(0, ...large.map((e) => e.clear));
  large.forEach((e, k) => {
    const baked = bakeScatterCell([bakedSpeciesRule(e.rule)], e.surface, null, rect, null, [0, 0, 0]).cell.get(e.rule.id);
    if (baked === undefined) return;
    // The species whose plants this one's give way to, and how near.
    const winners = large.flatMap((h, j) => {
      const r = Math.max(e.clear, h.clear);
      return j !== k && r > 0 && (h.clear > e.clear || (h.clear === e.clear && j < k)) ? [{ h, r }] : [];
    });
    for (let i = 0; i < baked.cells.length / 2; i++) {
      const ix = baked.cells[i * 2]!;
      const iz = baked.cells[i * 2 + 1]!;
      const c = baked.copies;
      const at: [number, number, number] = [c[i * 10]!, c[i * 10 + 1]!, c[i * 10 + 2]!];
      if (winners.some(({ h, r }) => plantWithin(h, rect, Math.max(h.clear, most), at[0], at[2], r))) continue;
      const turn = scatterCandidateTurn(e.rule, ix, iz);
      out.push({ dressing: e.dressing, species: e.index, key: [ix, iz], at, yaw: turn.yaw, scale: turn.scale });
    }
  });
  return out;
}

/** A large species as a tile's generation places it, and its own plants round the tile once another species asks (binned by {@link CLEAR_BIN_M}). */
interface LargeEntry {
  readonly dressing: string;
  readonly index: number;
  readonly rule: ScatterRule;
  readonly surface: ScatterSurface;
  readonly clear: number;
  around: Map<string, [number, number][]> | null;
}

/** The side (m) of the squares a species' plants are binned in for another's clearing. */
const CLEAR_BIN_M = 8;

/** Whether a plant of species `h` (its own rules', over the tile and `reach` round it) stands within `r` of (x, z) across the ground. */
function plantWithin(h: LargeEntry, rect: readonly [number, number, number, number], reach: number, x: number, z: number, r: number): boolean {
  if (h.around === null) {
    h.around = new Map();
    const grown: [number, number, number, number] = [rect[0] - reach, rect[1] - reach, rect[2] + reach, rect[3] + reach];
    const baked = bakeScatterCell([bakedSpeciesRule(h.rule)], h.surface, null, grown, null, [0, 0, 0]).cell.get(h.rule.id);
    const c = baked?.copies ?? new Float32Array(0);
    for (let i = 0; i < c.length / 10; i++) {
      const k = `${Math.floor(c[i * 10]! / CLEAR_BIN_M)},${Math.floor(c[i * 10 + 2]! / CLEAR_BIN_M)}`;
      let l = h.around.get(k);
      if (l === undefined) h.around.set(k, (l = []));
      l.push([c[i * 10]!, c[i * 10 + 2]!]);
    }
  }
  for (let bx = Math.floor((x - r) / CLEAR_BIN_M); bx <= Math.floor((x + r) / CLEAR_BIN_M); bx++)
    for (let bz = Math.floor((z - r) / CLEAR_BIN_M); bz <= Math.floor((z + r) / CLEAR_BIN_M); bz++)
      for (const p of h.around.get(`${bx},${bz}`) ?? []) if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < r * r) return true;
  return false;
}

// ---- the hand brush ---------------------------------------------------------------------------

/** Why a brush's centre and radius are not one (null: they are). */
export function plantBrushError(o: Record<string, unknown>): string | null {
  const at = o['at'];
  if (!(Array.isArray(at) && at.length === 3 && at.every(finite))) return 'at is [x, y, z] in world metres (the brush\'s centre)';
  const r = o['radius'];
  const L = PLANT_BRUSH_LIMITS;
  if (!(finite(r) && r >= L.radiusMin && r <= L.radiusMax)) return `radius is ${L.radiusMin}-${L.radiusMax} m`;
  return null;
}

/** The placed plants whose foot stands within `radius` of (x, z) across the ground. */
export function plantsWithin<P extends AddedPlant>(plants: Iterable<P>, x: number, z: number, radius: number): P[] {
  const out: P[] = [];
  for (const p of plants) if ((p.at[0] - x) ** 2 + (p.at[2] - z) ** 2 <= radius * radius) out.push(p);
  return out;
}

/**
 * The plants a hand brush grows of one large species (`pick`: its dressing and place in the list) within `radius`
 * of (x, z): its rules' candidates there (its density, spacing, size and turn ranges, its sink) on the ground of
 * every material naming its dressing, its conditions not asked (the hand decides where), each kept only where no
 * plant standing (`standing`: the world's plants now) is within the species' spacing (its own species) or the larger
 * of the two species' `clearOthers` (another). Null: the table holds no such large species (no material names the
 * dressing, or the place is not a large species).
 */
export function brushPlantsOf(src: PointSurfaceSource, table: VoxelCoverTable, pick: { readonly dressing: string; readonly species: number }, x: number, z: number, radius: number, standing: readonly AddedPlant[]): AddedPlant[] | null {
  const di = table.dressings.findIndex((d) => d.dressingId === pick.dressing);
  const s = di < 0 ? undefined : table.dressings[di]!.species[pick.species];
  if (s === undefined || s.class !== 'large') return null;
  const dressingOf = new Map(table.materials);
  const rule = dressingSpeciesRule(s, pick.species);
  const surface = voxelPointScatterSurface(src, { rule: dressingRule(undefined), seed: scatterRuleSeed(rule), grows: (m) => dressingOf.get(m) === di });
  const rect: [number, number, number, number] = [x - radius, z - radius, x + radius, z + radius];
  const baked = bakeScatterCell([bakedSpeciesRule(rule)], surface, null, rect, null, [0, 0, 0]).cell.get(rule.id);
  if (baked === undefined) return [];
  const clearOf = (dressing: string, species: number): number => table.dressings.find((d) => d.dressingId === dressing)?.species[species]?.clearOthers ?? 0;
  const own = s.spacing ?? 0;
  const near = plantsWithin(standing, x, z, radius + Math.max(own, s.clearOthers ?? 0, ...table.dressings.flatMap((d) => d.species.map((q) => q.clearOthers ?? 0))));
  const out: AddedPlant[] = [];
  const c = baked.copies;
  for (let i = 0; i < baked.cells.length / 2; i++) {
    const at: [number, number, number] = [c[i * 10]!, c[i * 10 + 1]!, c[i * 10 + 2]!];
    if ((at[0] - x) ** 2 + (at[2] - z) ** 2 > radius * radius) continue;
    const blocked = near.some((p) => {
      const same = p.dressing === pick.dressing && p.species === pick.species;
      const r = same ? own : Math.max(s.clearOthers ?? 0, clearOf(p.dressing, p.species));
      const d2 = (p.at[0] - at[0]) ** 2 + (p.at[2] - at[2]) ** 2;
      // A plant of its own species on the very candidate (no spacing) is the same plant: never a second.
      return same ? d2 <= r * r : r > 0 && d2 < r * r;
    });
    if (blocked) continue;
    const turn = scatterCandidateTurn(rule, baked.cells[i * 2]!, baked.cells[i * 2 + 1]!);
    out.push({ dressing: pick.dressing, species: pick.species, at, yaw: turn.yaw, scale: turn.scale });
  }
  return out;
}

// ---- files ----------------------------------------------------------------------------------

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const enc = (v: unknown): Uint8Array => new TextEncoder().encode(`${JSON.stringify(v)}\n`);

function fieldsOnly(o: Record<string, unknown>, allowed: readonly string[], what: string): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw new Error(`${what}: unknown field "${k}"`);
}

function readFormat(o: Record<string, unknown>, what: string): void {
  const f = o['plantsFormat'];
  if (f !== PLANTS_FORMAT) throw new Error(typeof f === 'number' && f > PLANTS_FORMAT ? `${what}: plants format ${f} is newer than this engine reads (${PLANTS_FORMAT})` : `${what}: plantsFormat is ${PLANTS_FORMAT}`);
}

function readSpecies(o: Record<string, unknown>, what: string): void {
  if (typeof o['dressing'] !== 'string' || !ID_RE.test(o['dressing'])) throw new Error(`${what}: dressing names a dressing id`);
  if (!Number.isInteger(o['species']) || (o['species'] as number) < 0) throw new Error(`${what}: species is a place in the dressing's list`);
}

/** Why a pose is not one (null: it is). */
export function plantPoseError(o: Record<string, unknown>): string | null {
  const at = o['at'];
  if (!(Array.isArray(at) && at.length === 3 && at.every(finite))) return 'at is [x, y, z] in world metres';
  if (!(finite(o['yaw']) && (o['yaw'] as number) >= 0 && (o['yaw'] as number) <= DRESSING_LIMITS.yawMax)) return `yaw is 0-${DRESSING_LIMITS.yawMax} degrees`;
  const L = DRESSING_LIMITS.scale;
  if (!(finite(o['scale']) && (o['scale'] as number) >= L.min && (o['scale'] as number) <= L.max)) return `scale is ${L.min}-${L.max}`;
  return null;
}

function readPose(o: unknown, what: string): PlantPose {
  if (!isPlainObject(o)) throw new Error(`${what}: a pose is {at, yaw, scale}`);
  const why = plantPoseError(o);
  if (why !== null) throw new Error(`${what}: ${why}`);
  const at = o['at'] as number[];
  return { at: [at[0]!, at[1]!, at[2]!], yaw: o['yaw'] as number, scale: o['scale'] as number };
}

/** A tile's list as its file's bytes (null: no plant there, no file). */
export function encodePlantTile(list: PlantTileList): Uint8Array | null {
  if (list.plants.length === 0) return null;
  return enc({ plantsFormat: PLANTS_FORMAT, tile: [list.tile[0], list.tile[1]], plants: list.plants.map((p) => ({ dressing: p.dressing, species: p.species, key: [p.key[0], p.key[1]], at: [p.at[0], p.at[1], p.at[2]], yaw: p.yaw, scale: p.scale })) });
}

/** A tile's list from its file's bytes (throws, naming what is wrong). */
export function decodePlantTile(bytes: Uint8Array): PlantTileList {
  const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!isPlainObject(v)) throw new Error('plant list: not an object');
  readFormat(v, 'plant list');
  fieldsOnly(v, ['plantsFormat', 'tile', 'plants'], 'plant list');
  const tile = v['tile'];
  if (!(Array.isArray(tile) && tile.length === 2 && tile.every(Number.isSafeInteger))) throw new Error('plant list: tile is [tx, tz]');
  if (!Array.isArray(v['plants'])) throw new Error('plant list: plants is a list');
  const plants = (v['plants'] as unknown[]).map((p, i): LargePlant => {
    const what = `plant list: plants/${i}`;
    if (!isPlainObject(p)) throw new Error(`${what}: a plant is {dressing, species, key, at, yaw, scale}`);
    fieldsOnly(p, ['dressing', 'species', 'key', 'at', 'yaw', 'scale'], what);
    readSpecies(p, what);
    const key = p['key'];
    if (!(Array.isArray(key) && key.length === 2 && key.every(Number.isSafeInteger))) throw new Error(`${what}: key is the candidate cell [ix, iz]`);
    const pose = readPose(p, what);
    return { dressing: p['dressing'] as string, species: p['species'] as number, key: [key[0] as number, key[1] as number], ...pose };
  });
  return { plantsFormat: PLANTS_FORMAT, tile: [tile[0] as number, tile[1] as number], plants };
}

/** Overrides in canonical form: erased and moved keys ascending, added in order. */
export function canonicalPlantOverrides(o: PlantOverrides): PlantOverrides {
  const moved: Record<string, PlantPose> = {};
  for (const k of Object.keys(o.moved).sort()) moved[k] = { at: [o.moved[k]!.at[0], o.moved[k]!.at[1], o.moved[k]!.at[2]], yaw: o.moved[k]!.yaw, scale: o.moved[k]!.scale };
  return { plantsFormat: PLANTS_FORMAT, erased: [...new Set(o.erased)].sort(), moved, added: o.added.map((a) => ({ dressing: a.dressing, species: a.species, at: [a.at[0], a.at[1], a.at[2]], yaw: a.yaw, scale: a.scale })) };
}

/** Overrides as their file's bytes (null: none, no file). */
export function encodePlantOverrides(o: PlantOverrides): Uint8Array | null {
  const c = canonicalPlantOverrides(o);
  return c.erased.length === 0 && Object.keys(c.moved).length === 0 && c.added.length === 0 ? null : enc(c);
}

/** Overrides from their file's bytes (null: no file; throws, naming what is wrong). */
export function decodePlantOverrides(bytes: Uint8Array | null): PlantOverrides {
  if (bytes === null) return NO_PLANT_OVERRIDES;
  const v = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  if (!isPlainObject(v)) throw new Error('plant overrides: not an object');
  readFormat(v, 'plant overrides');
  fieldsOnly(v, ['plantsFormat', 'erased', 'moved', 'added'], 'plant overrides');
  const erased = v['erased'];
  if (!(Array.isArray(erased) && erased.every((k) => typeof k === 'string' && parsePlantKey(k) !== null))) throw new Error('plant overrides: erased is a list of candidate keys');
  const moved = v['moved'];
  if (!isPlainObject(moved)) throw new Error('plant overrides: moved is {key: {at, yaw, scale}}');
  const m: Record<string, PlantPose> = {};
  for (const [k, p] of Object.entries(moved)) {
    if (parsePlantKey(k) === null) throw new Error(`plant overrides: moved names "${k}", not a candidate key`);
    m[k] = readPose(p, `plant overrides: moved/${k}`);
  }
  if (!Array.isArray(v['added'])) throw new Error('plant overrides: added is a list');
  const added = (v['added'] as unknown[]).map((a, i): AddedPlant => {
    const what = `plant overrides: added/${i}`;
    if (!isPlainObject(a)) throw new Error(`${what}: an added plant is {dressing, species, at, yaw, scale}`);
    fieldsOnly(a, ['dressing', 'species', 'at', 'yaw', 'scale'], what);
    readSpecies(a, what);
    return { dressing: a['dressing'] as string, species: a['species'] as number, ...readPose(a, what) };
  });
  return { plantsFormat: PLANTS_FORMAT, erased: erased as string[], moved: m, added };
}

/**
 * The plants a world holds: every generated plant not erased, a moved one
 * where it was moved to, then the added ones; and the misfits, the erased and
 * moved keys whose candidate no list holds (kept in the overrides, reported).
 */
export function effectivePlants(lists: Iterable<PlantTileList>, o: PlantOverrides): { plants: PlacedPlant[]; misfits: string[] } {
  const erased = new Set(o.erased);
  const seen = new Set<string>();
  const plants: PlacedPlant[] = [];
  for (const list of lists) {
    for (const p of list.plants) {
      const id = plantKey(p.dressing, p.species, p.key);
      seen.add(id);
      if (erased.has(id)) continue;
      const pose = o.moved[id] ?? p;
      plants.push({ id, dressing: p.dressing, species: p.species, at: pose.at, yaw: pose.yaw, scale: pose.scale });
    }
  }
  o.added.forEach((a, i) => plants.push({ id: `+${i}`, ...a }));
  const misfits = [...new Set([...o.erased, ...Object.keys(o.moved)])].filter((k) => !seen.has(k)).sort();
  return { plants, misfits };
}

// ---- shipped and drawn ------------------------------------------------------------------------

/** A placed plant as a build ships it and a page draws it (`ShippedPlant`): its species and pose, no name (overrides never ship). */
export function shippedPlantOf(p: AddedPlant): ShippedPlant {
  return { dressing: p.dressing, species: p.species, at: [p.at[0], p.at[1], p.at[2]], yaw: p.yaw, scale: p.scale };
}

/**
 * Placed plants by the tile each stands in now (a moved or added plant in the tile its place lies in), the tiles z
 * then x, each tile's plants in the order given: what a page draws a tile's rows from.
 */
export function plantsByTile(plants: Iterable<AddedPlant>): Map<string, { readonly tile: readonly [number, number]; readonly plants: ShippedPlant[] }> {
  const by = new Map<string, { tile: [number, number]; plants: ShippedPlant[] }>();
  for (const p of plants) {
    const tile = plantTileOf(p.at[0], p.at[2]);
    const k = plantTileKey(tile);
    let e = by.get(k);
    if (e === undefined) by.set(k, (e = { tile, plants: [] }));
    e.plants.push(shippedPlantOf(p));
  }
  return new Map([...by].sort((a, b) => a[1].tile[1] - b[1].tile[1] || a[1].tile[0] - b[1].tile[0]));
}

/** The tiles (z then x) whose drawn plants differ between two sets of a world's placed plants. */
export function changedPlantTiles(before: Iterable<AddedPlant>, after: Iterable<AddedPlant>): Array<[number, number]> {
  const a = plantsByTile(before);
  const b = plantsByTile(after);
  const out: Array<[number, number]> = [];
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(k);
    const y = b.get(k);
    if (JSON.stringify(x?.plants ?? []) !== JSON.stringify(y?.plants ?? [])) out.push([...(x ?? y)!.tile] as [number, number]);
  }
  return out.sort((p, q) => p[1] - q[1] || p[0] - q[0]);
}
