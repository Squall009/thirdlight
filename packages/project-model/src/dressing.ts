/**
 * Dressing assets (`content.dressings`): what grows on a voxel material. A
 * material names one dressing (`voxel.dressing`, voxel-materials.ts); many
 * materials may share one, and a material instance names another to grow
 * the same ground sparser, denser or with other plants.
 *
 * A dressing is its own file: an **ordered list of species entries**. An
 * entry is
 * - `model`: the model asset placed;
 * - `piece`: one piece of the model's file (the base name of its top-level
 *   `<piece>_LOD<n>` nodes, as a model object and a scatter rule name one;
 *   absent: the whole file), so one kit file of many cards or rocks dresses
 *   the ground a piece at a time;
 * - `class`: `cover` (grass, flowers, reeds, pebbles: made near the camera
 *   from the voxels, never stored) or `large` (trees, bushes, boulders:
 *   stored here and round-tripped, placed by no engine code yet);
 * - `density`: candidates per m² (each kept where its conditions hold
 *   fully);
 * - `spacing`: no two of the entry's copies closer than this (m; absent 0);
 * - `clearOthers`: metres other species' plants keep from this one's (absent
 *   0). Of two plants of different species closer than the larger of their
 *   two, the one whose species asks more stays (a tie: the earlier species,
 *   large before cover, then the dressings' order and the list's); each is
 *   judged against the other's own placement, never after its clearing, so a
 *   plant's fate reads only its neighbourhood (voxel-dressing-source.ts,
 *   large-plants.ts);
 * - `scale`: a random uniform scale between these (absent [1, 1]);
 * - `yaw`: a random turn about up, 0 to this many degrees (absent 360);
 * - `align`: how far a copy leans to the ground's normal, 0 upright to 1
 *   along it (absent 0);
 * - `hang` (cover only): the model axis turned down the fall line of the
 *   ground under each plant, `yaw` then a spread round it (absent 0 with
 *   `hang`, so its default differs: the canonical form keeps a `yaw` of 360
 *   and drops one of 0 on a hanging species);
 * - `float` (cover only): a plant stands on the surface of the liquid over
 *   its ground where there is one (lily pads, duckweed), not on the bed;
 * - `sink`: metres a plant is lowered into its ground (absent 0);
 * - `seed`: picks the entry's jitter, sizes and turns (absent 0);
 * - `conditions`: where it grows, the eleven the voxel dressing rules read
 *   (`@thirdlight/voxel` dressing-rules.ts): material, role, slope, height,
 *   sky, wetness, waterDepth, materialEdge, construction, noise and area (boxes
 *   in world metres the species grows only inside or never inside).
 *
 * - how its plants are drawn, each absent meaning the path's own default
 *   (what every dressing drew before they existed): `bendAway` (how readily
 *   they give way to passing subjects, both classes); `lod` (the plants' own
 *   LOD switch points and cull size in place of their model's, both
 *   classes); `coverDistance` (how
 *   far a cover species reaches from the camera); and for a large species
 *   `castShadow` with `shadowDistance` (the key light's shadow, near the
 *   camera only when the distance is set), `blobShadow` (a soft disc under
 *   each plant) and `impostorSize` (the screen size below which a plant is
 *   an impostor). A field of the other class is refused, never kept
 *   unread: ground cover casts no shadow and thins out near the camera,
 *   and a large plant is drawn to the world's detail reach, not a cover's.
 *
 * The placement and drawing fields are a scatter rule's own (`scatter.ts`:
 * the same names, forms and bounds), so the rule scatter core places an
 * entry as it places any rule ({@link dressingSpeciesRule}) and the paths
 * draw it as they draw any. An entry's place in
 * the list is its identity to the core (its candidates' hashes mix its
 * index with its seed): two entries of one model never share candidates,
 * and moving an entry in the list moves its plants.
 *
 * The record is versioned (`dressingFormat`): any other format is refused
 * rather than read in part, unknown fields are refused, and a later format
 * only adds fields. The canonicalizer rebuilds the record field by field,
 * so a field added here must be added to {@link canonicalDressing} too (a
 * round-trip test lists every field).
 *
 * What an entry's `model` names is not checked here (deleting an asset is
 * never refused because a dressing names it): a model that is missing grows
 * nothing. Its `piece` is checked against the model's file where the command
 * is applied (the host reads the file), never here.
 *
 * Pure value validation: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import { DRESSING_AREA_SIDES, DRESSING_CONDITIONS, DRESSING_ROLE_NAMES, MATERIAL_AIR, MATERIAL_ID_MAX, SURFACE_DISTANCE_CAP_M, WETNESS_MAX, type DressingAreaBox, type DressingConditions, type DressingNoise } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { INTERACTOR_DEFAULTS, INTERACTOR_LIMITS } from './interactor';
import { HANG_AXES, SCATTER_LIMITS, type HangAxis, type ScatterRule } from './scatter';
import { canonicalRuleRange, SURFACE_RULE_LIMITS, validateRuleRange, type RuleRange } from './surface-rules';
import { ID_RE, isValidName } from './validate';
import { validateModelPiece } from './components';
import { canonicalModelLod, modelLodProblems, type ModelLodSettings } from './model-lod';
import { voxelDressingIds, type BindableMaterial } from './voxel-materials';

export type { DressingAreaBox, DressingConditions, DressingNoise } from '@thirdlight/voxel';
// The hang axes are the scatter rule's (the card offers them with the dressing's other bounds).
export { HANG_AXES, type HangAxis } from './scatter';

/** The dressing record format this build writes and reads. */
export const DRESSING_FORMAT = 1;

/** What a species is placed as. */
export const DRESSING_CLASSES = ['cover', 'large'] as const;
export type DressingClass = (typeof DRESSING_CLASSES)[number];

/** One species entry of a dressing. */
export interface DressingSpecies {
  /** The model asset placed. */
  model: string;
  /** One piece of the model's file (absent: the whole file). */
  piece?: string;
  class: DressingClass;
  /** Candidates per m². */
  density: number;
  /** Metres kept between the entry's copies (absent: 0). */
  spacing?: number;
  /** Metres other species' plants keep from this species' plants: the larger of two plants' wins (absent: 0). */
  clearOthers?: number;
  /** Random uniform scale between these (absent: [1, 1]). */
  scale?: [number, number];
  /** Random turn about up, 0 to this many degrees (absent: 360). */
  yaw?: number;
  /** 0 upright, 1 along the ground's normal (absent: 0). */
  align?: number;
  /** Cover only: the model axis turned down the fall line of the ground (absent: a random turn by `yaw`); with it `yaw` is a spread round the fall line (absent: 0). */
  hang?: HangAxis;
  /** Cover only: each plant stands on the surface of the liquid standing over its ground, level (absent: on the ground, under any liquid). */
  float?: boolean;
  /** Metres each plant is lowered into its ground (absent: 0; a large plant's foot is stored lowered). */
  sink?: number;
  /** Picks the entry's jitter, sizes and turns with its place in the list (absent: 0). */
  seed?: number;
  /** Where it grows (absent: on every surface of a material that names the dressing). */
  conditions?: DressingConditions;
  /** Large only: the plants cast the key light's shadow (absent: false). */
  castShadow?: boolean;
  /** Large only, with `castShadow`: only plants within this many metres of the camera cast (absent: every drawn plant). */
  shadowDistance?: number;
  /** Large only: a soft dark disc of this radius (m, at the plant's scale) on the ground under each plant near the camera (absent: none). */
  blobShadow?: number;
  /** Large only: a plant smaller on screen than this share of the view's height is drawn as an impostor (absent: its meshes all the way). */
  impostorSize?: number;
  /** Cover only: metres from the camera it reaches (absent: the cover path's default, `SCATTER_COVER_DISTANCE_DEFAULT`). */
  coverDistance?: number;
  /** How readily the plants give way to passing subjects, a factor on each one's push (0: never; absent: 1). */
  bendAway?: number;
  /** The plants' own LOD switch points and cull size, in place of their model's (a shrub sharing a tree's file; absent: the model's). */
  lod?: ModelLodSettings;
}

/** The drawing fields only a large species takes (a cover species is refused them). */
export const DRESSING_LARGE_FIELDS = Object.freeze(['castShadow', 'shadowDistance', 'blobShadow', 'impostorSize'] as const);
/** The drawing fields only a cover species takes (a large species is refused them). */
export const DRESSING_COVER_FIELDS = Object.freeze(['coverDistance'] as const);
/** The placement fields only a cover species takes (a large plant stands upright on its ground: refused them). */
export const DRESSING_COVER_PLACEMENT_FIELDS = Object.freeze(['hang', 'float'] as const);
/** The fields that change only how a species' plants are drawn, never where they stand. */
export const DRESSING_DRAWING_FIELDS = Object.freeze([...DRESSING_LARGE_FIELDS, ...DRESSING_COVER_FIELDS, 'bendAway', 'lod'] as const);

/** A dressing asset. */
export interface DressingDef {
  dressingFormat: typeof DRESSING_FORMAT;
  dressingId: string;
  name: string;
  species: DressingSpecies[];
}

/** The world editor's large-plant brush radius (m): a brush add reads the world's cells under it, so one command's reading is bounded. */
export const PLANT_BRUSH_LIMITS = Object.freeze({ radiusMin: 0.5, radiusMax: 64 });

/** Bounds of a dressing's values (dimensions of a value, not counts): the scatter rules' own where a field is one of theirs. */
export const DRESSING_LIMITS = Object.freeze({
  density: SCATTER_LIMITS.density,
  spacingMax: SCATTER_LIMITS.spacingMax,
  /**
   * A cover entry's spacing: the cover of a chunk is made from that chunk
   * and the chunks beside it, whose fields reach {@link SURFACE_DISTANCE_CAP_M}
   * past a point, so a neighbour farther than a chunk less that reach is not
   * known where a chunk is made.
   */
  coverSpacingMax: SURFACE_DISTANCE_CAP_M,
  /** A cover entry's `clearOthers`: its job reads its neighbours over the same reach as its spacing. A large entry's is its spacing's bound. */
  coverClearOthersMax: SURFACE_DISTANCE_CAP_M,
  scale: SCATTER_LIMITS.scale,
  /** Slopes are degrees from level. */
  slopeMax: 90,
  /** A turn about up, degrees: a species' random turn and a plant's own are within 0 … this (a whole turn). */
  yawMax: 360,
  wetnessMax: WETNESS_MAX,
  /** The two distances are capped by the surface fields; a bound past the cap could never hold. */
  distanceMax: SURFACE_DISTANCE_CAP_M,
  noiseScaleMin: SURFACE_RULE_LIMITS.noiseScaleMin,
  noiseScaleMax: SURFACE_RULE_LIMITS.noiseScaleMax,
});

/**
 * The triangles a species' model's last level is advised to stay within, by
 * class: advice the Dressing card shows and a Problems row names, never a
 * limit (a dressing is accepted whatever its models hold). The last level is
 * what most copies draw. Cover: the low tier's soft target for ground cover
 * is about 1.2 million triangles at 100,000 clumps in view, 12 a clump. Large:
 * seen from inside the bench forest about 480 trees stand at their last level
 * within the mesh rings, and at 300 triangles each that is about 140,000
 * triangles, an eighth of cover's target. The Basic Kit's plants end at 3 to 7
 * (cover) and 38 to 120 (large).
 */
export const DRESSING_LAST_LEVEL_TRIANGLES_ADVISED: Readonly<Record<DressingClass, number>> = Object.freeze({ cover: 12, large: 300 });

const DRESSING_FIELDS = ['dressingFormat', 'dressingId', 'name', 'species'];
const SPECIES_FIELDS = ['model', 'piece', 'class', 'density', 'spacing', 'clearOthers', 'scale', 'yaw', 'align', 'hang', 'float', 'sink', 'seed', 'conditions', 'castShadow', 'shadowDistance', 'blobShadow', 'impostorSize', 'coverDistance', 'bendAway', 'lod'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

/** A range condition whose two ends lie in [lo, hi]. */
function boundedRange(c: Record<string, unknown>, key: string, path: string, errors: ModelErrorV2[], lo: number, hi: number, unit: string, extra: (o: Record<string, unknown>, q: string) => void = () => undefined, keys: readonly string[] = []): void {
  validateRuleRange(c, key, path, errors, (o, q) => {
    for (const k of ['min', 'max'] as const) if (finite(o[k]) && (o[k] < lo || o[k] > hi)) err(errors, 'field_value', `${q}/${k}`, `${key} ${k} is ${lo}-${hi} ${unit}`, o[k]);
    extra(o, q);
  }, keys);
}

/** Validate a conditions record (the scatter's; a biome rule's too). */
export function validateConditions(c: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(c)) return err(errors, 'field_type', path, `conditions is {${DRESSING_CONDITIONS.map((k) => `${k}?`).join(', ')}}`, c, 'object');
  for (const k of Object.keys(c)) if (!(DRESSING_CONDITIONS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown condition "${k}"`, k, DRESSING_CONDITIONS.join(', '));
  const L = DRESSING_LIMITS;
  const set = (key: 'material' | 'role', ok: (v: unknown) => boolean, what: string): void => {
    const list = c[key];
    if (list === undefined) return;
    if (!Array.isArray(list) || list.length === 0) return err(errors, 'field_type', `${path}/${key}`, `${key} is a list of ${what} (leave it out for any)`, list, 'array');
    const seen = new Set<unknown>();
    list.forEach((v, i) => {
      if (!ok(v)) err(errors, 'field_value', `${path}/${key}/${i}`, `${key} lists ${what}`, v);
      else if (seen.has(v)) err(errors, 'id_duplicate', `${path}/${key}/${i}`, `${String(v)} is listed twice`, v);
      else seen.add(v);
    });
  };
  set('material', (v) => typeof v === 'number' && Number.isInteger(v) && v > MATERIAL_AIR && v <= MATERIAL_ID_MAX, `voxel material ids (1-${MATERIAL_ID_MAX})`);
  set('role', (v) => typeof v === 'string' && DRESSING_ROLE_NAMES.includes(v), `roles (${DRESSING_ROLE_NAMES.join(', ')})`);
  boundedRange(c, 'slope', path, errors, 0, L.slopeMax, 'degrees');
  validateRuleRange(c, 'height', path, errors);
  if (c['sky'] !== undefined && typeof c['sky'] !== 'boolean') err(errors, 'field_type', `${path}/sky`, 'sky is true (under open sky only) or false (under cover only)', c['sky'], 'boolean');
  boundedRange(c, 'wetness', path, errors, 0, L.wetnessMax, '(a cell\'s wetness)');
  boundedRange(c, 'waterDepth', path, errors, 0, SURFACE_RULE_LIMITS.value, 'm');
  boundedRange(c, 'materialEdge', path, errors, 0, L.distanceMax, `m (the distance is searched ${L.distanceMax} m out)`);
  boundedRange(c, 'construction', path, errors, 0, L.distanceMax, `m (the distance is searched ${L.distanceMax} m out)`);
  boundedRange(c, 'noise', path, errors, 0, 1, '(the noise\'s value)', (o, q) => {
    if (!(finite(o['scale']) && o['scale'] >= L.noiseScaleMin && o['scale'] <= L.noiseScaleMax)) err(errors, 'field_value', `${q}/scale`, `scale is metres, ${L.noiseScaleMin}-${L.noiseScaleMax}`, o['scale']);
    if (o['seed'] !== undefined && !Number.isSafeInteger(o['seed'])) err(errors, 'field_value', `${q}/seed`, 'seed is a whole number', o['seed']);
  }, ['scale', 'seed']);
  if (c['area'] !== undefined) validateArea(c['area'], `${path}/area`, errors);
}

const AREA_BOX_FIELDS = ['grow', 'min', 'max'];
const corner = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(finite);

/** An `area` condition: a list of boxes, each {grow: inside | outside, min, max} in world metres, min ≤ max on each axis. */
function validateArea(area: unknown, path: string, errors: ModelErrorV2[]): void {
  const shape = `{grow: ${DRESSING_AREA_SIDES.join(' | ')}, min: [x, y, z], max: [x, y, z]} (world metres)`;
  if (!Array.isArray(area) || area.length === 0) return err(errors, 'field_type', path, `area is a list of boxes ${shape} (leave it out for anywhere)`, area, 'array');
  area.forEach((b, i) => {
    const q = `${path}/${i}`;
    if (!isPlainObject(b)) return err(errors, 'field_type', q, `an area box is ${shape}`, b, 'object');
    for (const k of Object.keys(b)) if (!AREA_BOX_FIELDS.includes(k)) err(errors, 'field_unexpected', `${q}/${k}`, `unknown area box field "${k}"`, k, AREA_BOX_FIELDS.join(', '));
    if (!(DRESSING_AREA_SIDES as readonly unknown[]).includes(b['grow'])) err(errors, b['grow'] === undefined ? 'field_missing' : 'field_value', `${q}/grow`, `grow is ${DRESSING_AREA_SIDES.join(' or ')} (the species grows only inside the box, or never inside it)`, b['grow'], DRESSING_AREA_SIDES.join(' | '));
    for (const k of ['min', 'max'] as const) if (!corner(b[k])) err(errors, b[k] === undefined ? 'field_missing' : 'field_value', `${q}/${k}`, `${k} is a corner [x, y, z] in world metres`, b[k]);
    if (corner(b['min']) && corner(b['max']) && b['min'].some((v, a) => v > (b['max'] as number[])[a]!)) err(errors, 'field_value', q, 'min is at most max on each axis', b);
  });
}

function validateSpecies(s: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(s)) return err(errors, 'field_type', path, 'a species entry is {model, piece?, class, density, spacing?, clearOthers?, scale?, yaw?, align?, hang?, float?, sink?, seed?, conditions?, castShadow?, shadowDistance?, blobShadow?, impostorSize?, coverDistance?, bendAway?, lod?}', s, 'object');
  for (const k of Object.keys(s)) if (!SPECIES_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown species field "${k}"`, k, SPECIES_FIELDS.join(', '));
  const L = DRESSING_LIMITS;
  if (typeof s['model'] !== 'string' || !ID_RE.test(s['model'])) err(errors, 'id_invalid', `${path}/model`, 'model names a model asset id', s['model']);
  validateModelPiece(s['piece'], `${path}/piece`, errors);
  const cls = s['class'];
  if (typeof cls !== 'string' || !(DRESSING_CLASSES as readonly string[]).includes(cls)) err(errors, cls === undefined ? 'field_missing' : 'field_value', `${path}/class`, `class is one of ${DRESSING_CLASSES.join(', ')}`, cls, DRESSING_CLASSES.join(' | '));
  const d = s['density'];
  if (!(finite(d) && d >= L.density.min && d <= L.density.max)) err(errors, d === undefined ? 'field_missing' : 'field_value', `${path}/density`, `density is ${L.density.min}-${L.density.max} candidates per m²`, d);
  const sp = s['spacing'];
  const spMax = cls === 'cover' ? L.coverSpacingMax : L.spacingMax;
  if (sp !== undefined && !(finite(sp) && sp >= 0 && sp <= spMax)) err(errors, 'field_value', `${path}/spacing`, `spacing is 0-${spMax} m${cls === 'cover' ? ' for a cover species' : ''}`, sp);
  const co = s['clearOthers'];
  const coMax = cls === 'cover' ? L.coverClearOthersMax : L.spacingMax;
  if (co !== undefined && !(finite(co) && co >= 0 && co <= coMax)) err(errors, 'field_value', `${path}/clearOthers`, `clearOthers is 0-${coMax} m${cls === 'cover' ? ' for a cover species' : ''} (the room other species' plants keep from this one's)`, co);
  const sc = s['scale'];
  if (sc !== undefined && !(Array.isArray(sc) && sc.length === 2 && sc.every((v) => finite(v) && v >= L.scale.min && v <= L.scale.max) && (sc[0] as number) <= (sc[1] as number))) err(errors, 'field_value', `${path}/scale`, `scale is [min, max] with ${L.scale.min} ≤ min ≤ max ≤ ${L.scale.max}`, sc);
  const yaw = s['yaw'];
  if (yaw !== undefined && !(finite(yaw) && yaw >= 0 && yaw <= L.yawMax)) err(errors, 'field_value', `${path}/yaw`, `yaw is 0-${L.yawMax} (degrees of random turn)`, yaw);
  const align = s['align'];
  if (align !== undefined && !(finite(align) && align >= 0 && align <= 1)) err(errors, 'field_value', `${path}/align`, 'align is 0-1 (0 upright, 1 along the ground\'s normal)', align);
  const hang = s['hang'];
  if (s['float'] !== undefined && typeof s['float'] !== 'boolean') err(errors, 'field_type', `${path}/float`, 'float is true (the plants stand on the liquid\'s surface) or false', s['float'], 'boolean');
  if (hang !== undefined && !(HANG_AXES as readonly unknown[]).includes(hang)) err(errors, 'field_value', `${path}/hang`, `hang is the model axis that points down the slope: one of ${HANG_AXES.join(', ')}`, hang, HANG_AXES.join(' | '));
  if (s['seed'] !== undefined && !Number.isSafeInteger(s['seed'])) err(errors, 'field_value', `${path}/seed`, 'seed is a whole number', s['seed']);
  if (s['conditions'] !== undefined) validateConditions(s['conditions'], `${path}/conditions`, errors);
  validateDrawing(s, cls, path, errors);
}

/** A species' drawing fields: each a scatter rule's own bound, each on the class whose path draws it. */
function validateDrawing(s: Record<string, unknown>, cls: unknown, path: string, errors: ModelErrorV2[]): void {
  const S = SCATTER_LIMITS;
  const num = (k: string, lo: number, hi: number, what: string): void => {
    const v = s[k];
    if (v !== undefined && !(finite(v) && v >= lo && v <= hi)) err(errors, 'field_value', `${path}/${k}`, `${k} is ${lo}-${hi} (${what})`, v);
  };
  num('sink', -S.sinkMax, S.sinkMax, 'metres into the ground');
  num('shadowDistance', S.shadowDistance.min, S.shadowDistance.max, 'metres from the camera the plants cast within');
  num('blobShadow', S.blobShadow.min, S.blobShadow.max, 'metres of the disc under each plant');
  num('impostorSize', S.impostorSize.min, S.impostorSize.max, 'the screen size below which a plant is an impostor');
  num('coverDistance', S.coverDistance.min, S.coverDistance.max, 'metres the cover reaches from the camera');
  num('bendAway', INTERACTOR_LIMITS.ruleBend.min, INTERACTOR_LIMITS.ruleBend.max, 'a factor on how far subjects bend the plants');
  if (s['lod'] !== undefined) errors.push(...modelLodProblems(s['lod'], `${path}/lod`));
  if (s['castShadow'] !== undefined && typeof s['castShadow'] !== 'boolean') err(errors, 'field_type', `${path}/castShadow`, 'castShadow is true or false', s['castShadow']);
  // Each path draws its own class's fields: one the other class's path never reads is refused, never kept unread.
  const why: Record<string, string> = {
    castShadow: 'ground cover never casts the key light\'s shadow: castShadow is a large species\' field',
    shadowDistance: 'ground cover never casts the key light\'s shadow: shadowDistance is a large species\' field',
    blobShadow: 'ground cover draws no disc under its plants: blobShadow is a large species\' field',
    impostorSize: 'ground cover never draws far enough for impostors (it thins out near the camera): impostorSize is a large species\' field',
    coverDistance: 'a large species is drawn to the world\'s detail reach, not a cover\'s: coverDistance is a cover species\' field',
    hang: 'a large plant stands upright on its ground (its cells are stamped so): hang is a cover species\' field',
    float: 'a large plant is stamped into the ground\'s cells, never into a liquid: float is a cover species\' field',
  };
  const wrong = cls === 'cover' ? DRESSING_LARGE_FIELDS : cls === 'large' ? [...DRESSING_COVER_FIELDS, ...DRESSING_COVER_PLACEMENT_FIELDS] : [];
  for (const k of wrong) if (s[k] !== undefined) err(errors, 'field_unexpected', `${path}/${k}`, why[k]!, s[k]);
  if (cls !== 'cover' && s['shadowDistance'] !== undefined && s['castShadow'] !== true) err(errors, 'field_unexpected', `${path}/shadowDistance`, 'shadowDistance belongs to a species whose plants cast (castShadow: true)', s['shadowDistance']);
}

/** Validate one dressing (its shape and values; what its models name is not checked). */
export function validateDressing(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'a dressing is {dressingFormat, dressingId, name, species}', v, 'object');
  // The format first: a newer dressing is refused whole, never read in part.
  const f = v['dressingFormat'];
  if (f === undefined) return err(errors, 'field_missing', `${path}/dressingFormat`, 'dressingFormat is required', undefined, String(DRESSING_FORMAT));
  if (f !== DRESSING_FORMAT) {
    const newer = typeof f === 'number' && Number.isInteger(f) && f > DRESSING_FORMAT;
    return err(errors, newer ? 'dressing_format_unsupported' : 'field_value', `${path}/dressingFormat`, newer ? `dressing format ${f} is newer than this engine reads (${DRESSING_FORMAT})` : `dressingFormat is ${DRESSING_FORMAT}`, f, String(DRESSING_FORMAT));
  }
  for (const k of Object.keys(v)) if (!DRESSING_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown dressing field "${k}"`, k, DRESSING_FIELDS.join(', '));
  if (typeof v['dressingId'] !== 'string' || !ID_RE.test(v['dressingId'])) err(errors, 'id_invalid', `${path}/dressingId`, 'dressingId uses the id syntax (lower case, digits, - and _)', v['dressingId']);
  if (typeof v['name'] !== 'string' || !isValidName(v['name'])) err(errors, 'field_value', `${path}/name`, 'name is 1-128 characters without control characters', v['name']);
  const species = v['species'];
  if (!Array.isArray(species)) return err(errors, species === undefined ? 'field_missing' : 'field_type', `${path}/species`, 'species is the ordered list of species entries (it may be empty)', species, 'array');
  species.forEach((s, i) => validateSpecies(s, `${path}/species/${i}`, errors));
}

/** Validate the dressing list (each record, and each id once); `trusted`: records a previous block already held. */
export function validateDressings(value: unknown, path: string, errors: ModelErrorV2[], trusted?: ReadonlySet<unknown>): void {
  if (!Array.isArray(value)) return err(errors, 'field_type', path, 'dressings is a list', value, 'array of dressings');
  const seen = new Set<string>();
  value.forEach((d, i) => {
    if (trusted?.has(d) !== true) validateDressing(d, `${path}/${i}`, errors);
    const id = isPlainObject(d) ? d['dressingId'] : undefined;
    if (typeof id === 'string') {
      if (seen.has(id)) err(errors, 'id_duplicate', `${path}/${i}/dressingId`, 'dressingId is used twice', id);
      seen.add(id);
    }
  });
}

/** Conditions in canonical form (undefined: none left, every condition any). */
export function canonicalConditions(c: DressingConditions): DressingConditions | undefined {
  const out: DressingConditions = {};
  // In DRESSING_CONDITIONS order; a set ascending (its order means nothing).
  if (c.material !== undefined) out.material = [...c.material].sort((a, b) => a - b);
  if (c.role !== undefined) out.role = [...c.role].sort((a, b) => DRESSING_ROLE_NAMES.indexOf(a) - DRESSING_ROLE_NAMES.indexOf(b));
  const range = (r: RuleRange | undefined): RuleRange | undefined => {
    const k = canonicalRuleRange(r);
    return k !== undefined && Object.keys(k).length > 0 ? k : undefined;
  };
  const slope = range(c.slope);
  if (slope !== undefined) out.slope = slope;
  const height = range(c.height);
  if (height !== undefined) out.height = height;
  if (c.sky !== undefined) out.sky = c.sky;
  const wetness = range(c.wetness);
  if (wetness !== undefined) out.wetness = wetness;
  const waterDepth = range(c.waterDepth);
  if (waterDepth !== undefined) out.waterDepth = waterDepth;
  const materialEdge = range(c.materialEdge);
  if (materialEdge !== undefined) out.materialEdge = materialEdge;
  const construction = range(c.construction);
  if (construction !== undefined) out.construction = construction;
  if (c.noise !== undefined) {
    const n = canonicalRuleRange<DressingNoise>(c.noise, ['scale'])!;
    out.noise = { ...n, ...(c.noise.seed !== undefined && c.noise.seed !== 0 ? { seed: c.noise.seed } : {}) };
  }
  // The boxes in the order given (each a place of its own; their order means nothing to the rules).
  if (c.area !== undefined && c.area.length > 0) out.area = c.area.map((b): DressingAreaBox => ({ grow: b.grow, min: [b.min[0], b.min[1], b.min[2]], max: [b.max[0], b.max[1], b.max[2]] }));
  return Object.keys(out).length > 0 ? out : undefined;
}

function canonicalSpecies(s: DressingSpecies): DressingSpecies {
  const out: DressingSpecies = { model: s.model, ...(s.piece !== undefined ? { piece: s.piece } : {}), class: s.class, density: s.density };
  if (s.spacing !== undefined && s.spacing > 0) out.spacing = s.spacing;
  if (s.clearOthers !== undefined && s.clearOthers > 0) out.clearOthers = s.clearOthers;
  if (s.scale !== undefined && !(s.scale[0] === 1 && s.scale[1] === 1)) out.scale = [s.scale[0], s.scale[1]];
  // A hanging species' yaw is a spread round the fall line (absent 0); another's a random turn (absent a whole one).
  if (s.yaw !== undefined && s.yaw !== (s.hang !== undefined ? 0 : DRESSING_LIMITS.yawMax)) out.yaw = s.yaw;
  if (s.align !== undefined && s.align !== 0) out.align = s.align;
  if (s.hang !== undefined) out.hang = s.hang;
  if (s.float === true) out.float = true;
  if (s.sink !== undefined && s.sink !== 0) out.sink = s.sink;
  if (s.seed !== undefined && s.seed !== 0) out.seed = s.seed;
  const conditions = s.conditions !== undefined ? canonicalConditions(s.conditions) : undefined;
  if (conditions !== undefined) out.conditions = conditions;
  if (s.castShadow === true) out.castShadow = true;
  if (s.shadowDistance !== undefined) out.shadowDistance = s.shadowDistance;
  if (s.blobShadow !== undefined) out.blobShadow = s.blobShadow;
  if (s.impostorSize !== undefined) out.impostorSize = s.impostorSize;
  if (s.coverDistance !== undefined) out.coverDistance = s.coverDistance;
  if (s.bendAway !== undefined && s.bendAway !== INTERACTOR_DEFAULTS.ruleBend) out.bendAway = s.bendAway;
  const lod = canonicalModelLod(s.lod);
  if (lod !== undefined) out.lod = lod;
  return out;
}

/** A dressing in canonical form: fields in a fixed order, defaults left out, the species in the order given (their order is theirs). */
export function canonicalDressing(d: DressingDef): DressingDef {
  return { dressingFormat: DRESSING_FORMAT, dressingId: d.dressingId, name: d.name, species: d.species.map(canonicalSpecies) };
}

/** The dressing list in canonical form (by id). */
export function canonicalDressings(list: readonly DressingDef[]): DressingDef[] {
  return [...list].sort((a, b) => cmp(a.dressingId, b.dressingId)).map(canonicalDressing);
}

/** The model assets a dressing's species name (every class: a stored large species ships with its dressing), ascending, each once. */
export function dressingModels(d: Pick<DressingDef, 'species'>): string[] {
  return [...new Set(d.species.map((s) => s.model))].sort();
}

/**
 * Species entry `index` of a dressing as the rule scatter core places it and
 * the paths draw it: a rule with no conditions of its own (the voxel source
 * answers them, voxel-dressing-source.ts), named by its place in the list,
 * a ground cover rule for a cover species, a stored one for a large species
 * (its `sink` lowers each plant's foot where it is placed, as a stored
 * rule's does), carrying the species' drawing fields it has.
 */
export function dressingSpeciesRule(s: DressingSpecies, index: number): ScatterRule {
  return {
    id: `s${index}`,
    asset: { assetId: s.model, ...(s.piece !== undefined ? { piece: s.piece } : {}) },
    density: s.density,
    ...(s.spacing !== undefined ? { spacing: s.spacing } : {}),
    ...(s.scale !== undefined ? { scale: [s.scale[0], s.scale[1]] as [number, number] } : {}),
    ...(s.yaw !== undefined ? { yaw: s.yaw } : {}),
    ...(s.align !== undefined ? { align: s.align } : {}),
    ...(s.hang !== undefined ? { hang: s.hang } : {}),
    ...(s.sink !== undefined ? { sink: s.sink } : {}),
    ...(s.seed !== undefined ? { seed: s.seed } : {}),
    ...(s.castShadow !== undefined ? { castShadow: s.castShadow } : {}),
    ...(s.shadowDistance !== undefined ? { shadowDistance: s.shadowDistance } : {}),
    ...(s.blobShadow !== undefined ? { blobShadow: s.blobShadow } : {}),
    ...(s.impostorSize !== undefined ? { impostorSize: s.impostorSize } : {}),
    ...(s.class === 'cover' ? { cover: true } : {}),
    ...(s.coverDistance !== undefined ? { coverDistance: s.coverDistance } : {}),
    ...(s.bendAway !== undefined ? { bendAway: s.bendAway } : {}),
    ...(s.lod !== undefined ? { lod: s.lod } : {}),
  };
}

/**
 * The dressings some voxel material names (its own `voxel.dressing` or its instance chain's), by id: what a build
 * ships and what a cover source is handed. A dressing nothing names is authoring data only.
 */
export function namedDressings(content: { readonly materials?: readonly BindableMaterial[]; readonly dressings?: readonly DressingDef[] } | null | undefined): DressingDef[] {
  const named = new Set(voxelDressingIds(content?.materials ?? []).values());
  return (content?.dressings ?? []).filter((d) => named.has(d.dressingId)).sort((a, b) => cmp(a.dressingId, b.dressingId));
}
