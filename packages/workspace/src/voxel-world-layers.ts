/**
 * A world's layer stack as its manifest lists it (`layers`, `nextLayer`,
 * added within manifest format 3 as `props` was): bottom to top, each layer
 * `{ id, kind, name, on, files, mask?, settings }`. Absent, the world is a
 * base-only stack whose compiled result is its world grid, and its manifest
 * is written byte for byte as before.
 *
 * - `id`: a u32, never reused in a world: `nextLayer` is the next one given,
 *   which the list alone cannot show after a delete. The base layer is id 0,
 *   always first; the props row, when listed, always last.
 * - `files`: the layer's files in `layers/<id>/` (sorted names, each once),
 *   listed as the world grid's regions are: region files for a base or
 *   sculpt layer (`r.*`, and a sculpt layer's dug store `d.*`; a city's `r.*`), column grids
 *   (`c.<x>.<z>.vxc`) for a 2D layer with a grid, `stamps.json` for a stamp
 *   layer, none for the rest. A listed file missing is damage, never empty;
 *   a region column with no file is one where the layer passes.
 * - `mask` (2D layers only): `{ on, files }`, its `m.<x>.<z>.vxc` grids.
 * - `settings`, by kind: `paint` `{ depthM }`; `heightmap` the import's
 *   spec (`image`, `metresPerPixel`, `origin`, `heights`, `noData?`,
 *   `material`, `size?`) with the image's `digest` and the ground's `bottom`
 *   (metres); `biome` `{ blend: { widthM, jitterM, seed }, biomes: [{ id,
 *   biome }], nextBiome }` (its grid's u16 ids mapped to biome resources, 0
 *   none and never listed, never reused); `city` `{ folder, digest, origin,
 *   materials, under? }` (city-maps.ts: the maps it was read from, their
 *   digest, and the voxel material each of their names took); `groups`
 *   `{ seed, groups: [{ material, members: [{ material, percent, patchM }] }] }`
 *   (the voxel package's material-groups.ts); `{}` for the others.
 */
import { ID_RE, type BiomeDef } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';
import { BASE_LAYER_ID, BIOME_BLEND_DEFAULTS, BIOME_ID_MAX, canonicalGroupSeed, canonicalMaterialGroups, editLayerOf, isLayerKind, isManualLayerKind, LAYER_ID_MAX, LAYER_KIND_FORMS, LAYER_STAMPS_FILE, MATERIAL_ID_MAX, parseColumnGridFileName, parseRegionFileName, type LayerKind, type MaterialGroups, type RegionLayout } from '@thirdlight/voxel';
import { parseHeightmapSpec, projectPath, type HeightmapSpec } from './heightmap-source';
import { refuse, type VoxelWorldError } from './voxel-world-answers';
import type { LayerBiomes } from './voxel-layer-column';

/** The folder of the world's layers inside its folder, one folder a layer. */
export const LAYERS_FOLDER = 'layers';

/** A layer's folder inside a world's folder. */
export function layerFolder(id: number): string {
  return `${LAYERS_FOLDER}/${id}`;
}

/** The most characters of a layer's name. */
export const LAYER_NAME_MAX = 64;

export interface VoxelLayerMask {
  readonly on: boolean;
  readonly files: readonly string[];
}

export interface PaintLayerSettings {
  /** Metres under the top surface its material reaches. */
  readonly depthM: number;
}

export interface HeightmapLayerSettings extends HeightmapSpec {
  /** The image file's digest (64 hex digits) when the layer was set. */
  readonly digest: string;
  /** Where the ground starts, metres. */
  readonly bottom: number;
}

export interface BiomeLayerSettings {
  readonly blend: { readonly widthM: number; readonly jitterM: number; readonly seed: number };
  /** The grid's ids and the biome resource each names, by id. */
  readonly biomes: readonly { readonly id: number; readonly biome: string }[];
  /** The next id given (ids are never reused in the layer). */
  readonly nextBiome: number;
}

export interface CityLayerSettings {
  /** The maps' folder in the game folder. */
  readonly folder: string;
  /** The digest of the maps and their table when the layer was set. */
  readonly digest: string;
  /** Metres: where the maps' north-west corner lies. */
  readonly origin: readonly [number, number];
  /** The voxel material id each name of the table took. */
  readonly materials: Readonly<Record<string, number>>;
  /** The voxel material under the ground's top (absent: each column's own surface, all the way down). */
  readonly under?: number;
}

type NoSettings = Readonly<Record<string, never>>;

interface LayerCommon {
  readonly id: number;
  readonly name: string;
  readonly on: boolean;
  readonly files: readonly string[];
  readonly mask?: VoxelLayerMask;
}

export type VoxelLayer = LayerCommon &
  (
    | { readonly kind: Exclude<LayerKind, 'paint' | 'heightmap' | 'biome' | 'city' | 'groups'>; readonly settings: NoSettings }
    | { readonly kind: 'paint'; readonly settings: PaintLayerSettings }
    | { readonly kind: 'heightmap'; readonly settings: HeightmapLayerSettings }
    | { readonly kind: 'biome'; readonly settings: BiomeLayerSettings }
    | { readonly kind: 'city'; readonly settings: CityLayerSettings }
    | { readonly kind: 'groups'; readonly settings: MaterialGroups }
  );

type Json = Record<string, unknown>;

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

const isMaterialId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MATERIAL_ID_MAX;

function exactly(o: Json, at: string, required: readonly string[], optional: readonly string[] = []): void {
  for (const k of required) if (!(k in o)) throw new Error(`${at}.${k} is missing`);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k)) throw new Error(`${at}: unknown field ${k}`);
}

/** Whether a list is of names a test takes, sorted, each once. */
function sortedNames(v: unknown, at: string, ok: (name: string) => boolean, what: string): string[] {
  if (!Array.isArray(v) || v.some((n, i) => typeof n !== 'string' || !ok(n) || (i > 0 && (v[i - 1] as string) >= n))) throw new Error(`${at} is a sorted list of ${what}, each once`);
  return v as string[];
}

function parseSettings(kind: LayerKind, v: unknown, at: string): VoxelLayer['settings'] {
  if (!isPlainObject(v)) throw new Error(`${at} is an object`);
  switch (kind) {
    case 'paint': {
      exactly(v, at, ['depthM']);
      if (!finite(v.depthM) || v.depthM <= 0) throw new Error(`${at}.depthM is the metres the paint reaches under the top surface (above 0)`);
      return { depthM: v.depthM };
    }
    case 'heightmap': {
      const r = parseHeightmapSpec(v, at, ['digest', 'bottom']);
      if (!r.ok) throw new Error(`${r.error.path ?? at}: ${r.error.message}`);
      if (typeof v.digest !== 'string' || !/^[0-9a-f]{64}$/.test(v.digest)) throw new Error(`${at}.digest is the image's digest (64 hex digits)`);
      if (!finite(v.bottom)) throw new Error(`${at}.bottom is the metres the ground starts at`);
      return { ...r.spec, digest: v.digest, bottom: v.bottom };
    }
    case 'biome': {
      exactly(v, at, ['blend', 'biomes', 'nextBiome']);
      const b = v.blend;
      if (!isPlainObject(b)) throw new Error(`${at}.blend is { widthM, jitterM, seed }`);
      exactly(b, `${at}.blend`, ['widthM', 'jitterM', 'seed']);
      if (!finite(b.widthM) || b.widthM < 0) throw new Error(`${at}.blend.widthM is metres (0 or more)`);
      if (!finite(b.jitterM) || b.jitterM <= 0) throw new Error(`${at}.blend.jitterM is metres (above 0)`);
      if (typeof b.seed !== 'number' || !Number.isInteger(b.seed) || b.seed < 0 || b.seed > 0xffffffff) throw new Error(`${at}.blend.seed is a u32`);
      const next = v.nextBiome;
      if (typeof next !== 'number' || !Number.isInteger(next) || next < 1 || next > BIOME_ID_MAX + 1) throw new Error(`${at}.nextBiome is 1 … ${BIOME_ID_MAX + 1}`);
      if (!Array.isArray(v.biomes)) throw new Error(`${at}.biomes is a list of { id, biome }`);
      const biomes = v.biomes.map((e: unknown, i) => {
        if (!isPlainObject(e)) throw new Error(`${at}.biomes[${i}] is { id, biome }`);
        exactly(e, `${at}.biomes[${i}]`, ['id', 'biome']);
        if (typeof e.id !== 'number' || !Number.isInteger(e.id) || e.id < 1 || e.id >= next) throw new Error(`${at}.biomes[${i}].id is 1 … nextBiome − 1 (0 is none)`);
        if (typeof e.biome !== 'string' || !ID_RE.test(e.biome)) throw new Error(`${at}.biomes[${i}].biome is a biome resource id`);
        return { id: e.id, biome: e.biome };
      });
      biomes.forEach((e, i) => {
        if (i > 0 && biomes[i - 1]!.id >= e.id) throw new Error(`${at}.biomes are sorted by id, each once`);
      });
      return { blend: { widthM: b.widthM, jitterM: b.jitterM, seed: b.seed }, biomes, nextBiome: next };
    }
    case 'city': {
      exactly(v, at, ['folder', 'digest', 'origin', 'materials'], ['under']);
      if (!projectPath(v.folder)) throw new Error(`${at}.folder is the maps' folder in the game folder`);
      if (typeof v.digest !== 'string' || !/^[0-9a-f]{64}$/.test(v.digest)) throw new Error(`${at}.digest is the maps' digest (64 hex digits)`);
      if (!Array.isArray(v.origin) || v.origin.length !== 2 || !v.origin.every(finite)) throw new Error(`${at}.origin is [x, z] metres`);
      if (!isPlainObject(v.materials)) throw new Error(`${at}.materials is { name: voxel material id }`);
      for (const [k, id] of Object.entries(v.materials)) if (!isMaterialId(id)) throw new Error(`${at}.materials.${k} is a voxel material id`);
      if (v.under !== undefined && !isMaterialId(v.under)) throw new Error(`${at}.under is a voxel material id`);
      return { folder: v.folder, digest: v.digest, origin: [v.origin[0] as number, v.origin[1] as number], materials: v.materials as Record<string, number>, ...(v.under !== undefined ? { under: v.under } : {}) };
    }
    case 'groups': {
      exactly(v, at, ['seed', 'groups']);
      return { seed: canonicalGroupSeed(v.seed, `${at}/seed`), groups: canonicalMaterialGroups(v.groups, `${at}/groups`) };
    }
    default:
      exactly(v, at, []);
      return {};
  }
}

/** The file test of a kind: which names its folder may list. */
function fileTest(kind: LayerKind, layout: RegionLayout): { ok: (n: string) => boolean; what: string } {
  switch (LAYER_KIND_FORMS[kind].files) {
    case 'regions':
      return kind === 'sculpt' ? { ok: (n) => parseRegionFileName(layout, n) !== null || parseRegionFileName(layout, n, 'd') !== null, what: `${layout} region files (r. and d.)` } : { ok: (n) => parseRegionFileName(layout, n) !== null, what: `${layout} region files` };
    case 'columns':
      return { ok: (n) => parseColumnGridFileName(n)?.file === 'c', what: 'column grids (c.<x>.<z>.vxc)' };
    case 'stamps':
      return { ok: (n) => n === LAYER_STAMPS_FILE, what: LAYER_STAMPS_FILE };
    case 'none':
      return { ok: () => false, what: 'no file' };
  }
}

/** One layer entry, refusing anything but its exact fields for its kind. */
function parseLayer(v: unknown, at: string, layout: RegionLayout): VoxelLayer {
  if (!isPlainObject(v)) throw new Error(`${at} is a layer`);
  exactly(v, at, ['id', 'kind', 'name', 'on', 'files', 'settings'], ['mask']);
  if (typeof v.id !== 'number' || !Number.isInteger(v.id) || v.id < 0 || v.id > LAYER_ID_MAX) throw new Error(`${at}.id is a u32`);
  if (!isLayerKind(v.kind)) throw new Error(`${at}.kind ${String(v.kind)} is not a layer kind`);
  const kind = v.kind;
  if (typeof v.name !== 'string' || v.name.trim().length === 0 || v.name.length > LAYER_NAME_MAX || /\p{Cc}/u.test(v.name)) throw new Error(`${at}.name is 1 … ${LAYER_NAME_MAX} characters, not blank`);
  if (typeof v.on !== 'boolean') throw new Error(`${at}.on is true or false`);
  const t = fileTest(kind, layout);
  const files = sortedNames(v.files, `${at}.files`, t.ok, t.what);
  let mask: VoxelLayerMask | undefined;
  if (v.mask !== undefined) {
    if (LAYER_KIND_FORMS[kind].shape !== '2d') throw new Error(`${at}.mask: a ${kind} layer has no mask (only 2D layers do)`);
    if (!isPlainObject(v.mask)) throw new Error(`${at}.mask is { on, files }`);
    exactly(v.mask, `${at}.mask`, ['on', 'files']);
    if (typeof v.mask.on !== 'boolean') throw new Error(`${at}.mask.on is true or false`);
    mask = { on: v.mask.on, files: sortedNames(v.mask.files, `${at}.mask.files`, (n) => parseColumnGridFileName(n)?.file === 'm', 'mask grids (m.<x>.<z>.vxc)') };
  }
  const settings = parseSettings(kind, v.settings, `${at}.settings`);
  return { id: v.id, kind, name: v.name, on: v.on, files, ...(mask !== undefined ? { mask } : {}), settings } as VoxelLayer;
}

/**
 * A manifest's `layers` and `nextLayer`, checked as a stack: the base layer
 * (id 0) first and once, the props row at most once and last, at most one
 * spline layer, ids each once and below `nextLayer`.
 */
export function parseVoxelLayers(layers: unknown, nextLayer: unknown, layout: RegionLayout): { layers: VoxelLayer[]; nextLayer: number } {
  if (typeof nextLayer !== 'number' || !Number.isInteger(nextLayer) || nextLayer < 1 || nextLayer > LAYER_ID_MAX + 1) throw new Error(`nextLayer is 1 … ${LAYER_ID_MAX + 1}`);
  if (!Array.isArray(layers) || layers.length === 0) throw new Error('layers is a list of layers, the base first');
  const out = layers.map((l, i) => parseLayer(l, `layers[${i}]`, layout));
  const ids = new Set<number>();
  out.forEach((l, i) => {
    if (ids.has(l.id)) throw new Error(`layers[${i}].id ${l.id} is listed twice`);
    ids.add(l.id);
    if (l.id >= nextLayer) throw new Error(`layers[${i}].id ${l.id} is not below nextLayer ${nextLayer}`);
    if ((l.kind === 'base') !== (i === 0)) throw new Error('the base layer is first and only first');
    if (l.kind === 'props' && i !== out.length - 1) throw new Error('the props row is last');
    if (l.kind === 'groups' && i !== topPlace(out)) throw new Error('the material groups are over every layer but the props row');
  });
  if (out[0]!.id !== BASE_LAYER_ID) throw new Error(`the base layer's id is ${BASE_LAYER_ID}`);
  if (out.filter((l) => l.kind === 'spline').length > 1) throw new Error('a world has at most one spline layer');
  return { layers: out, nextLayer };
}

/** A layer entry in its written field order (the manifest's bytes). */
export function layerJson(l: VoxelLayer): Json {
  let settings: Json = {};
  if (l.kind === 'paint') settings = { depthM: l.settings.depthM };
  else if (l.kind === 'heightmap') {
    const s = l.settings;
    settings = { image: s.image, digest: s.digest, metresPerPixel: s.metresPerPixel, origin: [s.origin[0], s.origin[1]], heights: 'black' in s.heights ? { black: s.heights.black, white: s.heights.white } : { metresPerUnit: s.heights.metresPerUnit, offset: s.heights.offset }, ...(s.noData !== undefined ? { noData: s.noData } : {}), material: s.material, ...(s.size !== undefined ? { size: [s.size[0], s.size[1]] } : {}), bottom: s.bottom };
  } else if (l.kind === 'biome') {
    const s = l.settings;
    settings = { blend: { widthM: s.blend.widthM, jitterM: s.blend.jitterM, seed: s.blend.seed }, biomes: s.biomes.map((b) => ({ id: b.id, biome: b.biome })), nextBiome: s.nextBiome };
  }
  else if (l.kind === 'city') {
    const s = l.settings;
    settings = { folder: s.folder, digest: s.digest, origin: [s.origin[0], s.origin[1]], materials: Object.fromEntries(Object.entries(s.materials).sort(([a], [b]) => (a < b ? -1 : 1))), ...(s.under !== undefined ? { under: s.under } : {}) };
  }
  else if (l.kind === 'groups') {
    const s = l.settings;
    settings = { seed: s.seed, groups: s.groups.map((g) => ({ material: g.material, members: g.members.map((m) => ({ material: m.material, percent: m.percent, patchM: m.patchM })) })) };
  }
  return { id: l.id, kind: l.kind, name: l.name, on: l.on, files: [...l.files], ...(l.mask !== undefined ? { mask: { on: l.mask.on, files: [...l.mask.files] } } : {}), settings };
}

/** The Hand edits layers' names: the sculpt and paint layers a stack is made with, where strokes land when no layer is named. */
export const HAND_EDITS_NAME = 'Hand edits';
export const HAND_PAINT_NAME = 'Hand paint';
/** A paint layer's depth when it is made without one (metres under the top surface). */
export const PAINT_LAYER_DEPTH_M = 1;

/** The Hand edits layers a stack is made with: a sculpt layer and a paint layer, ids from `first`. */
export function handEditsLayers(first: number): VoxelLayer[] {
  return [{ id: first, kind: 'sculpt', name: HAND_EDITS_NAME, on: true, files: [], settings: {} } as VoxelLayer, { id: first + 1, kind: 'paint', name: HAND_PAINT_NAME, on: true, files: [], settings: { depthM: PAINT_LAYER_DEPTH_M } } as VoxelLayer];
}

/** A biome layer's name when an import or addVoxelLayer makes it. */
export const BIOME_LAYER_NAME = 'Biomes';

/** A new biome layer's settings: the engine's blend, an empty table. */
export function emptyBiomeSettings(): BiomeLayerSettings {
  return { blend: { ...BIOME_BLEND_DEFAULTS }, biomes: [], nextBiome: 1 };
}

/** A biome layer's settings with every biome resource of `biomes` in its table (the ones it lacks given the next ids, in order); the same object when none is new. */
export function withBiomes(s: BiomeLayerSettings, biomes: readonly string[]): BiomeLayerSettings {
  const held = new Set(s.biomes.map((b) => b.biome));
  const added: { id: number; biome: string }[] = [];
  let next = s.nextBiome;
  for (const b of biomes) {
    if (held.has(b)) continue;
    held.add(b);
    added.push({ id: next++, biome: b });
  }
  return added.length === 0 ? s : { ...s, biomes: [...s.biomes, ...added], nextBiome: next };
}

/** The grid id a biome layer's table gives a biome resource (absent: none). */
export function biomeTableId(s: BiomeLayerSettings, biome: string): number | undefined {
  return s.biomes.find((b) => b.biome === biome)?.id;
}

/**
 * Where a new biome layer goes in a stack (the index it is inserted at): above the highest heightmap layer, else just
 * above the base, so its rules read the imported ground and every manual layer stays over it.
 */
export function biomeLayerPlace(layers: readonly VoxelLayer[]): number {
  let at = 1;
  layers.forEach((l, i) => {
    if (l.kind === 'heightmap') at = i + 1;
  });
  return at;
}

/** A city layer's name when an import makes it. */
export const CITY_LAYER_NAME = 'City';

/** Where a new city layer goes in a stack: over the generated ground (the highest heightmap, biome or city layer), under the splines and every manual layer. */
export function cityLayerPlace(layers: readonly VoxelLayer[]): number {
  let at = 1;
  layers.forEach((l, i) => {
    if (l.kind === 'heightmap' || l.kind === 'biome' || l.kind === 'city') at = i + 1;
  });
  return at;
}

/** The material groups layer's name when a world gets it. */
export const GROUPS_LAYER_NAME = 'Material groups';

/**
 * The top of what hands and sources write (the index a layer goes in at when no other place is named): under the
 * material groups, which break up what every layer under them gives, and under the props row.
 */
export function topPlace(layers: readonly VoxelLayer[]): number {
  const at = layers.findIndex((l) => l.kind === 'groups' || l.kind === 'props');
  return at < 0 ? layers.length : at;
}

/** The props row's name: the stamped objects' overlay as the stack's top row. */
export const PROPS_ROW_NAME = 'Props';

/** The props row a stack is made with, last: the overlay keeps its own files (the manifest's `props`), so it lists none. */
export function propsRowEntry(id: number): VoxelLayer {
  return { id, kind: 'props', name: PROPS_ROW_NAME, on: true, files: [], settings: {} } as VoxelLayer;
}

/** Whether a world's prop overlay is drawn in the editor: always, unless its stack's props row is switched off (an export ships it either way). */
export function propsRowShown(layers: readonly VoxelLayer[] | undefined): boolean {
  return layers?.find((l) => l.kind === 'props')?.on !== false;
}

/**
 * Where a voxel stroke lands: null for a world without layers (its world
 * grid, as before), else the sculpt layer it names or the world's edit layer
 * (`editLayerOf`). Hand edits land only on manual layers: a stroke naming a
 * generated layer (the base, a heightmap, a biome, the splines, the props
 * row) is refused `layer_not_manual`; one naming a height or paint layer
 * `layer_wrong_kind` (a column stroke edits those); an unknown id
 * `layer_not_found`, as is a stack with no sculpt layer to take a stroke
 * naming none.
 */
export function strokeLayerTarget(layers: readonly VoxelLayer[] | undefined, layer: number | undefined, at = '/args/command/layer'): { ok: true; layer: VoxelLayer | null } | { ok: false; error: VoxelWorldError } {
  if (layer === undefined) {
    if (layers === undefined) return { ok: true, layer: null };
    const edit = editLayerOf(layers);
    return edit === null ? refuse('layer_not_found', 'not_found', 'the world\'s stack holds no sculpt layer for a stroke to land on: add one, or name the layer') : { ok: true, layer: edit };
  }
  const named = layers?.find((l) => l.id === layer) ?? (layer === BASE_LAYER_ID ? { kind: 'base' as const, name: 'Base' } : undefined);
  if (named === undefined) return refuse('layer_not_found', 'not_found', `the world has no layer ${layer}`, at);
  if (!isManualLayerKind(named.kind)) return refuse('layer_not_manual', 'validation', `layer ${layer} (${named.name}) is a ${named.kind} layer, which changes only through its own sources and settings: hand edits land on a manual layer (sculpt, height, paint, stamp)`, at);
  if (named.kind !== 'sculpt' || !('id' in named)) return refuse('layer_wrong_kind', 'validation', `layer ${layer} (${named.name}) is a ${named.kind} layer: a voxel stroke lands on a sculpt layer (a column stroke, editLayer, edits height and paint layers)`, at);
  return { ok: true, layer: named };
}

/** The project's biomes (its content as stored; absent: none) as a biome layer's fold reads them, by resource id. */
export function layerBiomesOf(content: unknown): LayerBiomes {
  const list = isPlainObject(content) && Array.isArray(content.biomes) ? (content.biomes as readonly BiomeDef[]) : [];
  const out: Record<string, LayerBiomes[string]> = {};
  for (const b of list) out[b.biomeId] = { depthM: b.depthM, rules: b.rules.map((r) => ({ material: r.material, ...(r.conditions !== undefined ? { conditions: r.conditions } : {}) })), fallback: b.fallback };
  return out;
}
