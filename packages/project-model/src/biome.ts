/**
 * Biome assets (`content.biomes`): which ground material a voxel world's
 * biome layer gives the top of its surface, by rules.
 *
 * A biome is its own file:
 * - `name`, and `colour` ("#rrggbb", lower case): the key colour its region
 *   is drawn in, and the colour a colour map names it by;
 * - `depthM`: metres of the top surface's fill cells the chosen material
 *   paints, downward from the surface;
 * - `rules`: an ordered list of `{ material, conditions? }`, a voxel material
 *   id and the scatter's conditions (dressing.ts, the one rule language): at a
 *   column the first rule whose share beats the column's hash wins, so a
 *   rule's `fade` thins it into the next one;
 * - `fallback`: the voxel material id where no rule wins.
 *
 * A biome with one rule and no conditions is a plain material zone.
 *
 * The rules are read on the world's layers below the media tail, where there
 * is no water, wet bank or structure: a condition that is not answered there
 * (`DRESSING_CONDITIONS_ABOVE_TAIL`: wetness, waterDepth, construction) is
 * refused by name (`biome_condition_refused`), never kept to fail silently.
 *
 * The material ids are checked against the project's voxel materials where
 * the command is applied (the content is there), never here; a biome left
 * naming a material deleted later is listed in Problems.
 *
 * The record is versioned (`biomeFormat`): any other format is refused
 * rather than read in part, unknown fields are refused, and a later format
 * only adds fields. The canonicalizer rebuilds the record field by field, so
 * a field added here must be added to {@link canonicalBiome} too (a
 * round-trip test lists every field).
 *
 * Pure value validation: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import { DRESSING_CONDITIONS_ABOVE_TAIL, MATERIAL_AIR, MATERIAL_ID_MAX, VOXEL_SIZE_M, type DressingConditions } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { canonicalConditions, validateConditions } from './dressing';
import { ID_RE, isValidName } from './validate';
import { resolvedVoxelParts, voxelUseTakesKit, type BindableMaterial } from './voxel-materials';

/** The biome record format this build writes and reads. */
export const BIOME_FORMAT = 1;

/** One rule: a voxel material id, and where it holds (absent: everywhere). */
export interface BiomeRule {
  material: number;
  conditions?: DressingConditions;
}

export interface BiomeDef {
  biomeFormat: number;
  biomeId: string;
  name: string;
  colour: string;
  depthM: number;
  rules: BiomeRule[];
  fallback: number;
}

/** The conditions a biome rule may not name (not answered below the media tail), in the conditions' order. */
export const BIOME_REFUSED_CONDITIONS: readonly string[] = DRESSING_CONDITIONS_ABOVE_TAIL;

/** A biome's bounds: its paint depth (metres, whole cells), its default for a new biome. */
export const BIOME_LIMITS = Object.freeze({ depthMin: VOXEL_SIZE_M, depthMax: 16, depthDefault: 1 });

const BIOME_FIELDS = ['biomeFormat', 'biomeId', 'name', 'colour', 'depthM', 'rules', 'fallback'];
const RULE_FIELDS = ['material', 'conditions'];
const COLOUR_RE = /^#[0-9a-f]{6}$/;

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isVoxelId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > MATERIAL_AIR && v <= MATERIAL_ID_MAX;

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

function validateRule(r: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(r)) return err(errors, 'field_type', path, 'a rule is {material, conditions?}', r, 'object');
  for (const k of Object.keys(r)) if (!RULE_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown rule field "${k}"`, k, RULE_FIELDS.join(', '));
  if (!isVoxelId(r['material'])) err(errors, r['material'] === undefined ? 'field_missing' : 'field_value', `${path}/material`, `material is a voxel material id (1-${MATERIAL_ID_MAX})`, r['material']);
  const c = r['conditions'];
  if (c === undefined) return;
  if (isPlainObject(c)) {
    for (const name of DRESSING_CONDITIONS_ABOVE_TAIL) {
      if (c[name] !== undefined) err(errors, 'biome_condition_refused', `${path}/conditions/${name}`, `a biome rule cannot read ${name}: the layers below the media tail hold no water, wet bank or structure (refused: ${DRESSING_CONDITIONS_ABOVE_TAIL.join(', ')})`, name);
    }
  }
  validateConditions(c, `${path}/conditions`, errors);
}

/** Validate one biome (its shape and values; whether its material ids are the project's is not checked). */
export function validateBiome(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObject(v)) return err(errors, 'field_type', path, 'a biome is {biomeFormat, biomeId, name, colour, depthM, rules, fallback}', v, 'object');
  const f = v['biomeFormat'];
  if (f === undefined) return err(errors, 'field_missing', `${path}/biomeFormat`, 'biomeFormat is required', undefined, String(BIOME_FORMAT));
  if (f !== BIOME_FORMAT) {
    const newer = typeof f === 'number' && Number.isInteger(f) && f > BIOME_FORMAT;
    return err(errors, newer ? 'biome_format_unsupported' : 'field_value', `${path}/biomeFormat`, newer ? `biome format ${f} is newer than this engine reads (${BIOME_FORMAT})` : `biomeFormat is ${BIOME_FORMAT}`, f, String(BIOME_FORMAT));
  }
  for (const k of Object.keys(v)) if (!BIOME_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown biome field "${k}"`, k, BIOME_FIELDS.join(', '));
  if (typeof v['biomeId'] !== 'string' || !ID_RE.test(v['biomeId'])) err(errors, 'id_invalid', `${path}/biomeId`, 'biomeId uses the id syntax (lower case, digits, - and _)', v['biomeId']);
  if (typeof v['name'] !== 'string' || !isValidName(v['name'])) err(errors, 'field_value', `${path}/name`, 'name is 1-128 characters without control characters', v['name']);
  if (typeof v['colour'] !== 'string' || !COLOUR_RE.test(v['colour'])) err(errors, v['colour'] === undefined ? 'field_missing' : 'field_value', `${path}/colour`, 'colour is "#rrggbb", lower case', v['colour']);
  const d = v['depthM'];
  const L = BIOME_LIMITS;
  if (typeof d !== 'number' || !Number.isFinite(d) || d < L.depthMin || d > L.depthMax || !Number.isInteger(d / VOXEL_SIZE_M)) err(errors, d === undefined ? 'field_missing' : 'field_value', `${path}/depthM`, `depthM is metres in whole cells (${VOXEL_SIZE_M}), ${L.depthMin}-${L.depthMax}`, d);
  if (!isVoxelId(v['fallback'])) err(errors, v['fallback'] === undefined ? 'field_missing' : 'field_value', `${path}/fallback`, `fallback is a voxel material id (1-${MATERIAL_ID_MAX}), where no rule holds`, v['fallback']);
  const rules = v['rules'];
  if (!Array.isArray(rules)) return err(errors, rules === undefined ? 'field_missing' : 'field_type', `${path}/rules`, 'rules is the ordered list of rules (it may be empty: the fallback everywhere)', rules, 'array');
  rules.forEach((r, i) => validateRule(r, `${path}/rules/${i}`, errors));
}

/** Validate the biome list (each record, and each id once); `trusted`: records a previous block already held. */
export function validateBiomes(value: unknown, path: string, errors: ModelErrorV2[], trusted?: ReadonlySet<unknown>): void {
  if (!Array.isArray(value)) return err(errors, 'field_type', path, 'biomes is a list', value, 'array of biomes');
  const seen = new Set<string>();
  value.forEach((b, i) => {
    if (trusted?.has(b) !== true) validateBiome(b, `${path}/${i}`, errors);
    const id = isPlainObject(b) ? b['biomeId'] : undefined;
    if (typeof id === 'string') {
      if (seen.has(id)) err(errors, 'id_duplicate', `${path}/${i}/biomeId`, 'biomeId is used twice', id);
      seen.add(id);
    }
  });
}

function canonicalRule(r: BiomeRule): BiomeRule {
  const conditions = r.conditions !== undefined ? canonicalConditions(r.conditions) : undefined;
  return { material: r.material, ...(conditions !== undefined ? { conditions } : {}) };
}

/** A biome in canonical form: fields in a fixed order, the rules in the order given (their order is which wins). */
export function canonicalBiome(b: BiomeDef): BiomeDef {
  return { biomeFormat: BIOME_FORMAT, biomeId: b.biomeId, name: b.name, colour: b.colour, depthM: b.depthM, rules: b.rules.map(canonicalRule), fallback: b.fallback };
}

/** The biome list in canonical form (by id). */
export function canonicalBiomes(list: readonly BiomeDef[]): BiomeDef[] {
  return [...list].sort((a, b) => cmp(a.biomeId, b.biomeId)).map(canonicalBiome);
}

/** The voxel material ids a biome may give: the project's materials whose use is a body (terrain or construction), instance chains folded in. */
export function biomeGroundIds(materials: readonly BindableMaterial[]): ReadonlySet<number> {
  const out = new Set<number>();
  for (const v of resolvedVoxelParts(materials).values()) if (v.use === undefined || voxelUseTakesKit(v.use)) out.add(v.id);
  return out;
}

/** A material id a biome names that is not one it may give: where it is (a JSON path under the biome) and the id. */
export interface BiomeMissingMaterial {
  readonly path: string;
  readonly material: number;
}

/** The material ids a biome names (its rules' then its fallback) that are not in `ground`, in that order. */
export function biomeMissingMaterials(b: Pick<BiomeDef, 'rules' | 'fallback'>, ground: ReadonlySet<number>): BiomeMissingMaterial[] {
  const out: BiomeMissingMaterial[] = [];
  b.rules.forEach((r, i) => {
    if (!ground.has(r.material)) out.push({ path: `/rules/${i}/material`, material: r.material });
  });
  if (!ground.has(b.fallback)) out.push({ path: '/fallback', material: b.fallback });
  return out;
}
