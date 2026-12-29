/**
 * The voxel use of a material record (`MaterialDef.voxel`), its derived
 * shader family, and the kit binding the voxel derive's piece table is built
 * from.
 *
 * One record serves meshes and voxels: a material with a `voxel` part is
 * also a voxel material, with
 * - `id`: its voxel material id (1–4,095, the voxel value's 12 bits; 0 is
 *   air), unique in the project, so every world of the project shares them;
 * - `use`: construction (grid-anchored 4 × 4 m tiles), terrain (triplanar,
 *   2 m), liquid or gas (fog, smoke: cells of the gas role);
 * - `kit`: the voxel kit whose detail pieces its edges draw (not with
 *   liquid or gas);
 * - `tileMetres`: metres one texture repeat covers (absent: the use's
 *   default, the derive's own constants);
 * - `heightDepth`: metres the height map's 0 lies below its 1, the
 *   material's own (sand shallow, rock deep), so no shared height scale
 *   crushes a texture;
 * - `blendMetres`: metres over which it blends into a neighbouring
 *   material (absent: its world's `voxelWorld.blendMetres`, else
 *   {@link VOXEL_MATERIAL_LIMITS.blendMetresDefault}); where two meet the
 *   smaller one's wins, so a crisp material stays crisp beside a soft one;
 * - `surfaces`: wall, floor and ceiling texture sets (role and face
 *   direction pick one; floor and ceiling fall back to wall, wall to the
 *   material's own look), so a voxel stays one material id;
 * - `gas`: a gas's plain look, its colour and its full density per metre
 *   (what a cell of density 15 holds; only with the gas use);
 * - `dressing`: the dressing asset whose species grow on its surfaces
 *   (dressing.ts; absent: nothing grows; never with liquid or gas, which
 *   have no surface);
 * - `fluid`: a liquid's fluid block (voxel-fluid.ts: its look, waves, flow,
 *   foam, caustics, underwater view and sound; only with the liquid use);
 * - `climb`: what a character may hold of its cells: their edges, their
 *   sides, and whether it jumps over them (climb-marks.ts; absent: not
 *   marked; never with liquid or gas);
 * - `acoustics`: how much of a sound a wall of it takes and how well it
 *   throws sound back (acoustics.ts; absent: by its density; never with
 *   liquid or gas);
 * - `damage`: what its built cells turn into as they break: the materials
 *   they are drawn in and the rubble they leave (voxel-damage.ts; absent:
 *   its kit's damage stages; never with liquid or gas).
 *
 * **Variants are material instances.** An instance inherits its chain's
 * physical block, game data and voxel fields and overrides any; a voxel
 * variant names its own `voxel.id` (the id is identity, never inherited): an
 * instance without its own `voxel` is a mesh variant only. A variant that
 * names another `dressing` is how one ground grows sparser, denser or with
 * other plants where it is painted: the dressing resolves along the chain as
 * the kit does.
 *
 * **The kit binding.** A material's `voxel.kit` binds its id to that kit. A
 * kit's own test list (kit format 1's `materials`) still binds the ids no
 * material record names, so a project made before material records keeps
 * drawing; a record naming an id decides for it, kit or none.
 *
 * Pure value rules: no I/O.
 */
import { isPlainObject, isPlainObjectStrict } from '@thirdlight/shared';
import { CONSTRUCTION_TILE_METRES, MATERIAL_AIR, MATERIAL_ID_MAX, TERRAIN_TILE_METRES, VOXEL_SIZE_M, type DamageLooksSource } from '@thirdlight/voxel';
import type { ModelErrorV2 } from './errors';
import { acousticsOf, canonicalAcoustics, validateAcoustics, type Acoustics } from './acoustics';
import { canonicalClimbMark, climbMarkOf, validateClimbMark, type ClimbMark } from './climb-marks';
import { PHYSICAL_DEFAULTS, type MaterialGameData, type ResolvedPhysical } from './material-profiles';
import { ID_RE } from './validate';
import { canonicalVoxelDamage, damageLooksOf, validateVoxelDamage, voxelDamageInfo, voxelDamageProblems, voxelDamageRefs, type VoxelDamage, type VoxelDamageInfo } from './voxel-damage';
import { canonicalVoxelFluid, mergeVoxelFluid, validateVoxelFluid, voxelFluidRefs, type VoxelFluid } from './voxel-fluid';

/** What a voxel material is used for. */
export const VOXEL_MATERIAL_USES = ['construction', 'terrain', 'liquid', 'gas'] as const;
export type VoxelMaterialUse = (typeof VOXEL_MATERIAL_USES)[number];

/** Whether a use's cells are bodies whose edges a kit's pieces can dress: construction and terrain, never a liquid or a gas. */
export function voxelUseTakesKit(use: VoxelMaterialUse): boolean {
  return use === 'construction' || use === 'terrain';
}

/** A gas's plain look: its colour, and the density per metre a cell at full density (shape 15) holds. */
export interface VoxelGasLook {
  /** "#rrggbb", lower case (absent: {@link VOXEL_MATERIAL_LIMITS.gasColorDefault}). */
  color?: string;
  /** Per metre, 0–{@link VOXEL_MATERIAL_LIMITS.gasDensityMax} (absent: {@link VOXEL_MATERIAL_LIMITS.gasDensityDefault}). */
  density?: number;
  /**
   * 0–1: the share of its colour drawn by the light that reaches it (the sun's colour by the sun field's shade plus
   * ambient); the rest is drawn flat in its colour. 0 flat, 1 wholly lit, dark at night (absent:
   * {@link VOXEL_MATERIAL_LIMITS.gasLitDefault}).
   */
  lit?: number;
  /** 0–{@link VOXEL_MATERIAL_LIMITS.gasGlowMax}: light it gives off in its own colour, a multiple of the colour; it lights nothing else (absent: 0). */
  glow?: number;
  /** Metres, {@link VOXEL_MATERIAL_LIMITS.gasNoiseMetresMin}–{@link VOXEL_MATERIAL_LIMITS.gasNoiseMetresMax}: the size of the detail noise that breaks up its density (absent: no noise, a smooth density). */
  noiseMetres?: number;
  /** Whether a subject's passage thins it (absent: false). */
  interactive?: boolean;
  /** Seconds a cleared spot takes to fill back, read only while `interactive` (absent: {@link VOXEL_MATERIAL_LIMITS.gasRegrowSecondsDefault}). */
  regrowSeconds?: number;
}

/** A gas's look with what it leaves out filled in; `noiseMetres` null when it has no detail noise. */
export interface VoxelGasLookResolved {
  color: string;
  density: number;
  lit: number;
  glow: number;
  noiseMetres: number | null;
  interactive: boolean;
  regrowSeconds: number;
}

/** The surfaces a voxel material dresses (picked by role and face direction). */
export const VOXEL_SURFACES = ['wall', 'floor', 'ceiling'] as const;
export type VoxelSurface = (typeof VOXEL_SURFACES)[number];

/**
 * The maps of a texture set (texture layout v1 as amended): albedo with the height 0–1 in its alpha (1 the surface;
 * an albedo without one gets a height from its brightness, as a layered surface's does), the tangent-space normal
 * (its alpha unused), occlusion/roughness/metal.
 */
export const VOXEL_TEXTURE_MAPS = ['albedo', 'normal', 'orm'] as const;
export type VoxelTextureMap = (typeof VOXEL_TEXTURE_MAPS)[number];

/** One texture set: a texture asset per map (a map left out: the engine's flat stand-in). */
export type VoxelTextureSet = Partial<Record<VoxelTextureMap, string>>;

export interface MaterialVoxel {
  /** The voxel material id, 1–{@link VOXEL_MATERIAL_LIMITS.idMax}, unique in the project. */
  id: number;
  /** Required on a material; an instance may leave it to its chain. */
  use?: VoxelMaterialUse;
  /** The voxel kit whose pieces its edges draw (absent: none; never with liquid or gas). */
  kit?: string;
  /** Metres one texture repeat covers (absent: {@link voxelTileMetresDefault}). */
  tileMetres?: number;
  /** Metres between the height map's 1 (the surface) and 0 (absent: {@link VOXEL_MATERIAL_LIMITS.heightDepthDefault}). */
  heightDepth?: number;
  /** Metres over which it blends into a neighbouring material, 0–{@link VOXEL_MATERIAL_LIMITS.blendMetresMax} (absent: its world's; the smaller of two wins where they meet). */
  blendMetres?: number;
  /** Texture sets per surface (absent: the material's own look on every surface). */
  surfaces?: Partial<Record<VoxelSurface, VoxelTextureSet>>;
  /** A gas's plain look (only with the gas use; absent: the defaults). */
  gas?: VoxelGasLook;
  /** The dressing asset whose species grow on its surfaces (absent: none; never with liquid or gas). */
  dressing?: string;
  /** A liquid's fluid block (only with the liquid use; absent: the engine's defaults). */
  fluid?: VoxelFluid;
  /** What a character may hold of its cells (absent: not marked; never with liquid or gas). */
  climb?: ClimbMark;
  /** What a wall of it does to sound (absent: by its density). */
  acoustics?: Acoustics;
  /** What its built cells turn into as they break (absent: its kit's damage stages; never with liquid or gas). */
  damage?: VoxelDamage;
}

export const VOXEL_MATERIAL_LIMITS = Object.freeze({
  /** The voxel value's material field (0 is air). */
  idMin: MATERIAL_AIR + 1,
  idMax: MATERIAL_ID_MAX,
  /** One voxel cell (0.5 m) is the finest repeat that still reads as a texture; 64 m covers a cliff face. */
  tileMetresMin: 0.5,
  tileMetresMax: 64,
  /**
   * Relief only recesses (the surface is the height's 1), and half a 0.5 m cell keeps the two sides of a
   * one-cell wall from meeting.
   */
  heightDepthMax: 0.25,
  /** A material that says nothing: shallow, like packed earth. */
  heightDepthDefault: 0.02,
  /**
   * The widest material blend: one 0.5 m cell (the shader blends between neighbouring cells' centres, so a wider one
   * would reach past the next cell). 0 is a hard cell line.
   */
  blendMetresMax: VOXEL_SIZE_M,
  /** A world that says nothing: half a cell, a soft seam that still keeps each cell's material readable. */
  blendMetresDefault: VOXEL_SIZE_M / 2,
  /** A gas that says nothing: white, and 2 m of it at full density lets about a third of what is behind it through (a mist that shows in a knee-deep hollow). */
  gasColorDefault: '#ffffff',
  gasDensityDefault: 0.5,
  /** The thickest gas: at 8 a metre one 0.5 m cell at full density passes under 2 % (opaque to the eye). */
  gasDensityMax: 8,
  /** A gas that says nothing is lit by the light that reaches it (0 keeps the flat colour fog had before it was lit). */
  gasLitDefault: 1,
  /** Four times its colour is a gas bright enough to read as a light source (swamp gas, smoke over lava) before exposure. */
  gasGlowMax: 4,
  /** One voxel cell is the finest noise that still reads; 64 m is a bank's slow swell. */
  gasNoiseMetresMin: 0.5,
  gasNoiseMetresMax: 64,
  /** Half a second is a gust closing at once; ten minutes a wake that stays for a scene. */
  gasRegrowSecondsMin: 0.5,
  gasRegrowSecondsMax: 600,
  /** A wake closes behind a walker within a few strides. */
  gasRegrowSecondsDefault: 4,
});

const VOXEL_FIELDS = ['id', 'use', 'kit', 'tileMetres', 'heightDepth', 'blendMetres', 'surfaces', 'gas', 'dressing', 'fluid', 'climb', 'acoustics', 'damage'];
/** The gas look's fields, in their canonical order. */
const GAS_FIELDS = ['color', 'density', 'lit', 'glow', 'noiseMetres', 'interactive', 'regrowSeconds'] as const;
const GAS_COLOR_RE = /^#[0-9a-f]{6}$/;

/** A gas material's look with what it leaves out filled in. */
export function voxelGasLook(v: Pick<MaterialVoxel, 'gas'> | undefined): VoxelGasLookResolved {
  const g = v?.gas;
  const L = VOXEL_MATERIAL_LIMITS;
  return {
    color: g?.color ?? L.gasColorDefault,
    density: g?.density ?? L.gasDensityDefault,
    lit: g?.lit ?? L.gasLitDefault,
    glow: g?.glow ?? 0,
    noiseMetres: g?.noiseMetres ?? null,
    interactive: g?.interactive ?? false,
    regrowSeconds: g?.regrowSeconds ?? L.gasRegrowSecondsDefault,
  };
}

function inRange(v: unknown, min: number, max: number): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
}

/** Whether `v` is a blend distance in range (metres, 0–{@link VOXEL_MATERIAL_LIMITS.blendMetresMax}). */
export function isVoxelBlendMetres(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= VOXEL_MATERIAL_LIMITS.blendMetresMax;
}

/** Metres one repeat covers when a material sets none: the derive's tile for its use. */
export function voxelTileMetresDefault(use: VoxelMaterialUse): number {
  return use === 'construction' ? CONSTRUCTION_TILE_METRES : TERRAIN_TILE_METRES;
}

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

function textureSet(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(v)) return err(errors, 'field_type', path, `a texture set is {${VOXEL_TEXTURE_MAPS.map((m) => `${m}?`).join(', ')}}`, v, 'object');
  for (const [k, id] of Object.entries(v)) {
    if (!(VOXEL_TEXTURE_MAPS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown texture map "${k}"`, k, VOXEL_TEXTURE_MAPS.join(', '));
    else if (typeof id !== 'string' || !ID_RE.test(id)) err(errors, 'id_invalid', `${path}/${k}`, 'a texture map names a texture asset id', id);
  }
}

/**
 * A material's voxel part, its shape (what it names, and its id against the other materials', is checked with the
 * whole list: {@link validateVoxelMaterialRules}). `instance`: an instance may leave `use` to its chain.
 */
export function validateMaterialVoxel(v: unknown, path: string, errors: ModelErrorV2[], instance: boolean): void {
  if (!isPlainObjectStrict(v)) return err(errors, 'field_type', path, 'voxel is {id, use, kit?, tileMetres?, heightDepth?, blendMetres?, surfaces?, gas?, dressing?, fluid?, climb?, acoustics?, damage?}', v, 'object');
  for (const k of Object.keys(v)) if (!VOXEL_FIELDS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown voxel field "${k}"`, k, VOXEL_FIELDS.join(', '));
  const L = VOXEL_MATERIAL_LIMITS;
  const id = v['id'];
  if (id === undefined) err(errors, 'field_missing', `${path}/id`, `a voxel material has its id (${L.idMin}-${L.idMax}; a variant takes its own)`, undefined, 'id');
  else if (typeof id !== 'number' || !Number.isInteger(id) || id < L.idMin || id > L.idMax) err(errors, 'field_value', `${path}/id`, `a voxel material id is ${L.idMin}-${L.idMax} (0 is air)`, id);
  const use = v['use'];
  if (use === undefined) {
    if (!instance) err(errors, 'field_missing', `${path}/use`, `a voxel material has its use (${VOXEL_MATERIAL_USES.join(', ')})`, undefined, 'use');
  } else if (typeof use !== 'string' || !(VOXEL_MATERIAL_USES as readonly string[]).includes(use)) err(errors, 'field_value', `${path}/use`, `use is one of ${VOXEL_MATERIAL_USES.join(', ')}`, use);
  if (v['kit'] !== undefined && (typeof v['kit'] !== 'string' || !ID_RE.test(v['kit']))) err(errors, 'id_invalid', `${path}/kit`, 'kit names a voxel kit id', v['kit']);
  const tile = v['tileMetres'];
  if (tile !== undefined && (typeof tile !== 'number' || !Number.isFinite(tile) || tile < L.tileMetresMin || tile > L.tileMetresMax)) err(errors, 'field_value', `${path}/tileMetres`, `tileMetres is ${L.tileMetresMin}-${L.tileMetresMax} m`, tile);
  const depth = v['heightDepth'];
  if (depth !== undefined && (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0 || depth > L.heightDepthMax)) err(errors, 'field_value', `${path}/heightDepth`, `heightDepth is 0-${L.heightDepthMax} m`, depth);
  const blend = v['blendMetres'];
  if (blend !== undefined && !isVoxelBlendMetres(blend)) err(errors, 'field_value', `${path}/blendMetres`, `blendMetres is 0-${L.blendMetresMax} m`, blend);
  const surfaces = v['surfaces'];
  if (surfaces !== undefined) {
    if (!isPlainObjectStrict(surfaces)) err(errors, 'field_type', `${path}/surfaces`, `surfaces is {${VOXEL_SURFACES.map((s) => `${s}?`).join(', ')}}`, surfaces, 'object');
    else {
      for (const [k, set] of Object.entries(surfaces)) {
        if (!(VOXEL_SURFACES as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/surfaces/${k}`, `unknown surface "${k}"`, k, VOXEL_SURFACES.join(', '));
        else textureSet(set, `${path}/surfaces/${k}`, errors);
      }
    }
  }
  const gas = v['gas'];
  if (gas !== undefined) {
    if (!isPlainObjectStrict(gas)) err(errors, 'field_type', `${path}/gas`, `gas is {${GAS_FIELDS.map((f) => `${f}?`).join(', ')}}`, gas, 'object');
    else {
      for (const k of Object.keys(gas)) if (!(GAS_FIELDS as readonly string[]).includes(k)) err(errors, 'field_unexpected', `${path}/gas/${k}`, `unknown gas field "${k}"`, k, GAS_FIELDS.join(', '));
      const color = gas['color'];
      if (color !== undefined && (typeof color !== 'string' || !GAS_COLOR_RE.test(color))) err(errors, 'field_value', `${path}/gas/color`, 'a gas colour is #rrggbb (lower case)', color);
      const density = gas['density'];
      if (density !== undefined && !inRange(density, 0, L.gasDensityMax)) err(errors, 'field_value', `${path}/gas/density`, `a gas's full density is 0-${L.gasDensityMax} per metre`, density);
      if (gas['lit'] !== undefined && !inRange(gas['lit'], 0, 1)) err(errors, 'field_value', `${path}/gas/lit`, "a gas's lit is 0-1", gas['lit']);
      if (gas['glow'] !== undefined && !inRange(gas['glow'], 0, L.gasGlowMax)) err(errors, 'field_value', `${path}/gas/glow`, `a gas's glow is 0-${L.gasGlowMax}`, gas['glow']);
      if (gas['noiseMetres'] !== undefined && !inRange(gas['noiseMetres'], L.gasNoiseMetresMin, L.gasNoiseMetresMax)) err(errors, 'field_value', `${path}/gas/noiseMetres`, `a gas's noiseMetres is ${L.gasNoiseMetresMin}-${L.gasNoiseMetresMax} m`, gas['noiseMetres']);
      if (gas['interactive'] !== undefined && typeof gas['interactive'] !== 'boolean') err(errors, 'field_value', `${path}/gas/interactive`, "a gas's interactive is true or false", gas['interactive']);
      if (gas['regrowSeconds'] !== undefined && !inRange(gas['regrowSeconds'], L.gasRegrowSecondsMin, L.gasRegrowSecondsMax)) err(errors, 'field_value', `${path}/gas/regrowSeconds`, `a gas's regrowSeconds is ${L.gasRegrowSecondsMin}-${L.gasRegrowSecondsMax} s`, gas['regrowSeconds']);
    }
  }
  if (v['dressing'] !== undefined && (typeof v['dressing'] !== 'string' || !ID_RE.test(v['dressing']))) err(errors, 'id_invalid', `${path}/dressing`, 'dressing names a dressing asset id', v['dressing']);
  if (v['fluid'] !== undefined) validateVoxelFluid(v['fluid'], `${path}/fluid`, errors);
  if (v['climb'] !== undefined) validateClimbMark(v['climb'], `${path}/climb`, errors);
  if (v['acoustics'] !== undefined) validateAcoustics(v['acoustics'], `${path}/acoustics`, errors);
  if (v['damage'] !== undefined) validateVoxelDamage(v['damage'], `${path}/damage`, errors);
}

function canonicalSet(s: VoxelTextureSet): VoxelTextureSet {
  const out: VoxelTextureSet = {};
  for (const m of VOXEL_TEXTURE_MAPS) if (s[m] !== undefined) out[m] = s[m];
  return out;
}

/** The voxel part in canonical form: fields in a fixed order, surfaces and maps in theirs, empty sets, an empty gas look, an empty fluid block and an empty damage part left out. */
export function canonicalMaterialVoxel(v: MaterialVoxel): MaterialVoxel {
  const surfaces: Partial<Record<VoxelSurface, VoxelTextureSet>> = {};
  for (const s of VOXEL_SURFACES) {
    const set = v.surfaces?.[s];
    if (set === undefined) continue;
    const c = canonicalSet(set);
    if (Object.keys(c).length > 0) surfaces[s] = c;
  }
  const g = v.gas;
  const gas: VoxelGasLook = {
    ...(g?.color !== undefined ? { color: g.color } : {}),
    ...(g?.density !== undefined ? { density: g.density } : {}),
    ...(g?.lit !== undefined ? { lit: g.lit } : {}),
    ...(g?.glow !== undefined ? { glow: g.glow } : {}),
    ...(g?.noiseMetres !== undefined ? { noiseMetres: g.noiseMetres } : {}),
    ...(g?.interactive !== undefined ? { interactive: g.interactive } : {}),
    ...(g?.regrowSeconds !== undefined ? { regrowSeconds: g.regrowSeconds } : {}),
  };
  const fluid = v.fluid !== undefined ? canonicalVoxelFluid(v.fluid) : null;
  const damage = v.damage !== undefined ? canonicalVoxelDamage(v.damage) : null;
  return {
    id: v.id,
    ...(v.use !== undefined ? { use: v.use } : {}),
    ...(v.kit !== undefined ? { kit: v.kit } : {}),
    ...(v.tileMetres !== undefined ? { tileMetres: v.tileMetres } : {}),
    ...(v.heightDepth !== undefined ? { heightDepth: v.heightDepth } : {}),
    ...(v.blendMetres !== undefined ? { blendMetres: v.blendMetres } : {}),
    ...(Object.keys(surfaces).length > 0 ? { surfaces } : {}),
    ...(Object.keys(gas).length > 0 ? { gas } : {}),
    ...(v.dressing !== undefined ? { dressing: v.dressing } : {}),
    ...(fluid !== null ? { fluid } : {}),
    // Kept when empty: a mark with nothing said takes the defaults (its edges held, jumped over).
    ...(v.climb !== undefined ? { climb: canonicalClimbMark(v.climb) } : {}),
    ...(v.acoustics !== undefined ? { acoustics: canonicalAcoustics(v.acoustics) } : {}),
    ...(damage !== null ? { damage } : {}),
  };
}

/** Voxel parts along an instance chain (the root first, the instance last): each level's fields over the farther ones' (the kit and the dressing among them), sets map by map, the gas look, the fluid block, the climb mark and the damage part field by field, the id the instance's own. */
export function mergeMaterialVoxel(chain: readonly (MaterialVoxel | undefined)[]): MaterialVoxel | undefined {
  const own = chain[chain.length - 1];
  if (own === undefined) return undefined;
  const out: MaterialVoxel = { id: own.id };
  const surfaces: Partial<Record<VoxelSurface, VoxelTextureSet>> = {};
  let gas: VoxelGasLook = {};
  let dressing: string | undefined;
  let climb: ClimbMark | undefined;
  let acoustics: Acoustics | undefined;
  let damage: VoxelDamage | undefined;
  const fluids: (VoxelFluid | undefined)[] = [];
  for (const v of chain) {
    if (v === undefined) continue;
    if (v.use !== undefined) out.use = v.use;
    if (v.kit !== undefined) out.kit = v.kit;
    if (v.tileMetres !== undefined) out.tileMetres = v.tileMetres;
    if (v.heightDepth !== undefined) out.heightDepth = v.heightDepth;
    if (v.blendMetres !== undefined) out.blendMetres = v.blendMetres;
    for (const s of VOXEL_SURFACES) if (v.surfaces?.[s] !== undefined) surfaces[s] = { ...surfaces[s], ...v.surfaces[s] };
    if (v.gas !== undefined) gas = { ...gas, ...v.gas };
    if (v.dressing !== undefined) dressing = v.dressing;
    if (v.climb !== undefined) climb = { ...climb, ...v.climb };
    if (v.acoustics !== undefined) acoustics = { ...acoustics, ...v.acoustics };
    if (v.damage !== undefined) damage = { ...damage, ...v.damage };
    fluids.push(v.fluid);
  }
  if (Object.keys(surfaces).length > 0) out.surfaces = surfaces;
  if (Object.keys(gas).length > 0) out.gas = gas;
  if (dressing !== undefined) out.dressing = dressing;
  const fluid = mergeVoxelFluid(fluids);
  if (fluid !== undefined) out.fluid = fluid;
  if (climb !== undefined) out.climb = climb;
  if (acoustics !== undefined) out.acoustics = acoustics;
  if (damage !== undefined) out.damage = damage;
  return out;
}

/** The texture set a surface draws with: its own, else the wall's (null: the material's own look). */
export function voxelSurfaceSet(v: MaterialVoxel, surface: VoxelSurface): VoxelTextureSet | null {
  return v.surfaces?.[surface] ?? v.surfaces?.wall ?? null;
}

/** The texture assets a voxel part names (its surfaces' and its fluid block's), ascending. */
export function voxelTextureRefs(v: MaterialVoxel | undefined): string[] {
  const out = new Set<string>(voxelFluidRefs(v?.fluid).textures);
  for (const s of VOXEL_SURFACES) for (const m of VOXEL_TEXTURE_MAPS) {
    const id = v?.surfaces?.[s]?.[m];
    if (id !== undefined) out.add(id);
  }
  return [...out].sort();
}

/** The audio assets a voxel part names (its fluid block's sound set), ascending. */
export function voxelSoundRefs(v: MaterialVoxel | undefined): string[] {
  return voxelFluidRefs(v?.fluid).sounds;
}

/**
 * The shader families (a handful of shaders that hundreds of materials share as data):
 * - `standard`: meshes (props, characters, kit pieces) — the standard, foliage, atlas, trim and unlit shaders, a
 *   family with feature toggles;
 * - `projected`: voxel construction and terrain surfaces (triplanar, height-blended);
 * - `liquid`: water and other liquids;
 * - `decal`: decals;
 * - `effect`: particle effects' shading (effect records, not material records);
 * - `graph`: a custom node graph that compiles its own shader.
 */
export const MATERIAL_FAMILIES = ['standard', 'projected', 'liquid', 'decal', 'effect', 'graph'] as const;
export type MaterialFamily = (typeof MATERIAL_FAMILIES)[number];

/**
 * The family a (resolved) material draws with, derived from its shader, graph and voxel use, never stored: a graph
 * is its own; a decal a decal; water or a liquid voxel use a liquid; construction or terrain use projected (the
 * same record on a mesh draws as standard); everything else standard.
 */
export function materialFamilyOf(m: { readonly shader: string; readonly graph?: unknown; readonly voxel?: Partial<MaterialVoxel> }): MaterialFamily {
  if (m.graph !== undefined) return 'graph';
  if (m.shader === 'decal') return 'decal';
  if (m.shader === 'water' || m.voxel?.use === 'liquid') return 'liquid';
  if (m.voxel?.use === 'construction' || m.voxel?.use === 'terrain') return 'projected';
  return 'standard';
}

/**
 * What a material can be used for, as the material library shows it (derived, never stored): `mesh` (any record but a
 * decal draws on meshes), `voxel` (it has a voxel use: voxel tools list it), `kit` (its voxel edges draw a kit's
 * pieces), `liquid`, `decal`, `graph` (a node graph that compiles its own shader).
 */
export const MATERIAL_BADGES = ['mesh', 'voxel', 'kit', 'liquid', 'decal', 'graph'] as const;
export type MaterialBadge = (typeof MATERIAL_BADGES)[number];

/** The badges of a (resolved) material, in {@link MATERIAL_BADGES} order. */
export function materialBadges(m: { readonly shader: string; readonly graph?: unknown; readonly voxel?: Partial<MaterialVoxel> }): MaterialBadge[] {
  const family = materialFamilyOf(m);
  const out: MaterialBadge[] = [];
  if (family !== 'decal') out.push('mesh');
  if (isVoxelMaterial(m)) out.push('voxel');
  if (m.voxel?.kit !== undefined && (m.voxel.use === undefined || voxelUseTakesKit(m.voxel.use))) out.push('kit');
  if (family === 'liquid') out.push('liquid');
  if (family === 'decal') out.push('decal');
  if (family === 'graph') out.push('graph');
  return out;
}

/** Whether a (resolved) material can be put in voxels: it has a voxel id and a use (a decal never). */
export function isVoxelMaterial(m: { readonly shader: string; readonly voxel?: Partial<MaterialVoxel> }): boolean {
  return m.shader !== 'decal' && typeof m.voxel?.id === 'number' && m.voxel.use !== undefined;
}

/**
 * A voxel material as the game reads it at run time (`ctx.voxels.materialOf`): the record that voxel id is, with its
 * physics resolved and its game data (both as the build ships them: profile numbers and game data folded in).
 */
export interface VoxelMaterialInfo {
  /** The voxel material id. */
  readonly id: number;
  readonly materialId: string;
  readonly name: string;
  readonly use: VoxelMaterialUse;
  /** The kit whose pieces its edges draw (null: none). */
  readonly kit: string | null;
  readonly physical: ResolvedPhysical;
  /** The game's own data (null: none), never read by the engine. */
  readonly gameData: MaterialGameData | null;
  /** What a character may hold of its cells (null: not marked). */
  readonly climb: Readonly<Required<ClimbMark>> | null;
  /** What half a metre of it takes of a sound and how well it throws sound back, 0–1 each. */
  readonly acoustics: Readonly<Required<Acoustics>>;
  /** What its built cells turn into as they break, in voxel material ids (null: it says nothing). */
  readonly damage: VoxelDamageInfo | null;
}

/**
 * The voxel materials of a list of resolved materials (a build's shipped list, instances folded in), by voxel id, as
 * the runtime answers for them: a material without a physical block reads the engine's defaults.
 */
export function voxelMaterialInfos(materials: readonly { readonly materialId: string; readonly name: string; readonly shader: string; readonly voxel?: MaterialVoxel; readonly physical?: ResolvedPhysical | { readonly profile?: string }; readonly gameData?: MaterialGameData }[]): Map<number, VoxelMaterialInfo> {
  const out = new Map<number, VoxelMaterialInfo>();
  const damage = voxelDamageInfos(materials);
  for (const m of materials) {
    const v = m.voxel;
    if (v === undefined || !isVoxelMaterial(m) || out.has(v.id)) continue;
    const p = m.physical as Partial<ResolvedPhysical> | undefined;
    const physical: ResolvedPhysical = {
      ...(p?.profile !== undefined ? { profile: p.profile } : {}),
      density: p?.density ?? PHYSICAL_DEFAULTS.density,
      friction: p?.friction ?? PHYSICAL_DEFAULTS.friction,
      restitution: p?.restitution ?? PHYSICAL_DEFAULTS.restitution,
      ...(p?.flowRate !== undefined ? { flowRate: p.flowRate } : {}),
    };
    out.set(v.id, { id: v.id, materialId: m.materialId, name: m.name, use: v.use!, kit: v.kit ?? null, physical, gameData: m.gameData ?? null, climb: v.climb !== undefined ? climbMarkOf(v.climb) : null, acoustics: acousticsOf(v.acoustics, physical.density, v.use === 'terrain'), damage: damage.get(v.id) ?? null });
  }
  return out;
}

/** What the materials of a resolved list (instances folded in) turn into as they break, by voxel id: those that say so. */
export function voxelDamageInfos(materials: readonly { readonly materialId: string; readonly shader: string; readonly voxel?: MaterialVoxel }[]): Map<number, VoxelDamageInfo> {
  const parts = new Map<number, { readonly materialId: string; readonly voxel: MaterialVoxel }>();
  for (const m of materials) if (m.voxel !== undefined && isVoxelMaterial(m) && !parts.has(m.voxel.id)) parts.set(m.voxel.id, { materialId: m.materialId, voxel: m.voxel });
  const ids = new Map([...parts].map(([id, p]) => [p.materialId, id] as const));
  return new Map([...parts].flatMap(([id, { voxel }]) => (voxel.damage === undefined ? [] : [[id, voxelDamageInfo(id, voxel.damage, (m) => ids.get(m))] as const])));
}

/** What the project rules read of a resolved material. */
export interface VoxelRulesMaterial {
  readonly materialId: string;
  readonly voxel?: MaterialVoxel;
  readonly physical?: { readonly profile?: string };
}

/**
 * The rules between resolved materials, the voxel kits and the profiles (each reported at the material's index in
 * the stored list): a voxel id is used once (`voxel_id_taken`), a kit named exists (`kit_missing`), a liquid or a
 * gas names no kit, no dressing, no climb mark and no damage, only a gas has a gas look, only a liquid has a fluid block, a dressing named exists (`dressing_missing`), a
 * damage part's integrities fall and what it names are voxel materials of the list that are bodies, an
 * instance's chain gives it a use, a profile named exists.
 */
export function validateVoxelMaterialRules(
  resolved: readonly VoxelRulesMaterial[],
  indexOf: (materialId: string) => number,
  kitIds: ReadonlySet<string>,
  profileIds: ReadonlySet<string>,
  errors: ModelErrorV2[],
  dressingIds: ReadonlySet<string> = new Set(),
): void {
  const owner = new Map<number, string>();
  const byId = new Map(resolved.map((m) => [m.materialId, m]));
  for (const m of resolved) {
    const at = `/materials/${indexOf(m.materialId)}`;
    const profile = m.physical?.profile;
    if (profile !== undefined && !profileIds.has(profile)) err(errors, 'reference_missing', `${at}/physical/profile`, `no physical profile "${profile}" (an engine profile or one of content.materialProfiles)`, profile, [...profileIds].sort().join(', '));
    const v = m.voxel;
    if (v === undefined) continue;
    const taken = owner.get(v.id);
    if (taken !== undefined) err(errors, 'voxel_id_taken', `${at}/voxel/id`, `voxel material id ${v.id} is material "${taken}"'s`, v.id);
    else owner.set(v.id, m.materialId);
    if (v.use === undefined) err(errors, 'field_missing', `${at}/voxel/use`, 'a voxel variant whose chain gives no use needs its own', undefined, 'use');
    if (v.kit !== undefined && !kitIds.has(v.kit)) err(errors, 'kit_missing', `${at}/voxel/kit`, `no voxel kit "${v.kit}" in this project`, v.kit);
    if (v.kit !== undefined && v.use !== undefined && !voxelUseTakesKit(v.use)) err(errors, 'field_value', `${at}/voxel/kit`, `a ${v.use} draws no kit pieces: leave kit out`, v.kit);
    if (v.gas !== undefined && v.use !== undefined && v.use !== 'gas') err(errors, 'field_value', `${at}/voxel/gas`, `a gas look belongs to a material whose use is gas (this one is ${v.use}): leave gas out`, v.gas);
    if (v.fluid !== undefined && v.use !== undefined && v.use !== 'liquid') err(errors, 'field_value', `${at}/voxel/fluid`, `a fluid block belongs to a material whose use is liquid (this one is ${v.use}): leave fluid out`, v.fluid);
    if (v.dressing !== undefined && !dressingIds.has(v.dressing)) err(errors, 'dressing_missing', `${at}/voxel/dressing`, `no dressing "${v.dressing}" in this project`, v.dressing);
    if (v.dressing !== undefined && v.use !== undefined && !voxelUseTakesKit(v.use)) err(errors, 'field_value', `${at}/voxel/dressing`, `a ${v.use} has no surface for plants to stand on: leave dressing out`, v.dressing);
    if (v.climb !== undefined && v.use !== undefined && !voxelUseTakesKit(v.use)) err(errors, 'field_value', `${at}/voxel/climb`, `a ${v.use} has nothing to hold: leave climb out`, v.climb);
    if (v.acoustics !== undefined && v.use !== undefined && !voxelUseTakesKit(v.use)) err(errors, 'field_value', `${at}/voxel/acoustics`, `a ${v.use} is no wall to a sound: leave acoustics out`, v.acoustics);
    if (v.damage === undefined) continue;
    if (v.use !== undefined && !voxelUseTakesKit(v.use)) err(errors, 'field_value', `${at}/voxel/damage`, `a ${v.use} does not break: leave damage out`, v.damage);
    for (const p of voxelDamageProblems(v.damage)) err(errors, 'field_value', `${at}/voxel/damage`, p, v.damage);
    for (const r of voxelDamageRefs(v.damage)) {
      const named = byId.get(r.material)?.voxel;
      if (!byId.has(r.material)) err(errors, 'reference_missing', `${at}/voxel/damage/${r.path}`, `no material "${r.material}" in this project`, r.material);
      else if (named?.use === undefined || !voxelUseTakesKit(named.use)) err(errors, 'field_value', `${at}/voxel/damage/${r.path}`, `material "${r.material}" is no voxel material of the construction or terrain use`, r.material);
    }
  }
}

/** A kit as the binding reads it (its id and kit format 1's test list). */
export interface BindableKit {
  readonly voxelKitId: string;
  readonly materials?: readonly number[];
}

/** A material as the binding reads it (stored, instances not folded in). */
export interface BindableMaterial {
  readonly materialId: string;
  readonly instanceOf?: string;
  readonly voxel?: MaterialVoxel;
}

/**
 * Each material's voxel part with its instance chain folded in (`mergeMaterialVoxel`), by materialId; a material
 * without its own part has none, and a broken chain (refused by the project rules) folds what it reaches.
 */
export function resolvedVoxelParts(materials: readonly BindableMaterial[]): Map<string, MaterialVoxel> {
  const byId = new Map(materials.map((m) => [m.materialId, m]));
  const out = new Map<string, MaterialVoxel>();
  for (const m of materials) {
    if (m.voxel === undefined) continue;
    const chain: (MaterialVoxel | undefined)[] = [m.voxel];
    const seen = new Set<string>([m.materialId]);
    let cur = m.instanceOf !== undefined ? byId.get(m.instanceOf) : undefined;
    while (cur !== undefined && !seen.has(cur.materialId)) {
      seen.add(cur.materialId);
      chain.unshift(cur.voxel);
      cur = cur.instanceOf !== undefined ? byId.get(cur.instanceOf) : undefined;
    }
    out.set(m.materialId, mergeMaterialVoxel(chain)!);
  }
  return out;
}

/**
 * The kits with the material ids each binds, as the piece table reads them (`materials`, ascending; left out when
 * none): the ids whose material names the kit, then the kit's own test list for ids no material names. A liquid
 * or a gas binds none.
 */
export function boundVoxelKits<K extends BindableKit>(kits: readonly K[], materials: readonly BindableMaterial[]): K[] {
  const named = new Set<number>();
  const byKit = new Map<string, number[]>();
  for (const v of resolvedVoxelParts(materials).values()) {
    named.add(v.id);
    if (v.kit === undefined || (v.use !== undefined && !voxelUseTakesKit(v.use))) continue;
    const list = byKit.get(v.kit);
    if (list === undefined) byKit.set(v.kit, [v.id]);
    else list.push(v.id);
  }
  return kits.map((k) => {
    const ids = [...(byKit.get(k.voxelKitId) ?? []), ...(k.materials ?? []).filter((id) => !named.has(id))];
    const sorted = [...new Set(ids)].sort((a, b) => a - b);
    const { materials: _old, ...rest } = k as K & { materials?: readonly number[] };
    return (sorted.length > 0 ? { ...rest, materials: sorted } : rest) as unknown as K;
  });
}

/** The voxel material ids the materials name (a kit's test list binds only the others). */
export function namedVoxelIds(materials: readonly unknown[]): ReadonlySet<number> {
  const out = new Set<number>();
  for (const m of materials) {
    const v = isPlainObject(m) ? m['voxel'] : undefined;
    if (isPlainObject(v) && typeof v['id'] === 'number') out.add(v['id']);
  }
  return out;
}

/**
 * The dressing each voxel material id grows, instance chains folded in: voxel id → dressing id, for the materials that
 * name one (their own or their chain's) and whose use has a surface. What a cover source is handed to find a
 * surface's species by its cell's material.
 */
export function voxelDressingIds(materials: readonly BindableMaterial[]): Map<number, string> {
  const out = new Map<number, string>();
  for (const v of resolvedVoxelParts(materials).values()) {
    if (v.dressing === undefined || (v.use !== undefined && !voxelUseTakesKit(v.use))) continue;
    if (!out.has(v.id)) out.set(v.id, v.dressing);
  }
  return out;
}

/**
 * What the materials' damaged cells are drawn in, instance chains folded in, as the piece table reads it
 * (`worldPieceTable`), by voxel id: the materials that name looks or whose edge is cut. What names a material the
 * list lacks (refused by the project rules) is left out.
 */
export function voxelDamageLooks(materials: readonly BindableMaterial[]): DamageLooksSource[] {
  const parts = resolvedVoxelParts(materials);
  const out = new Map<number, DamageLooksSource>();
  for (const v of parts.values()) {
    if (v.damage === undefined || (v.use !== undefined && !voxelUseTakesKit(v.use)) || out.has(v.id)) continue;
    const looks = damageLooksOf(v.id, voxelDamageInfo(v.id, v.damage, (id) => parts.get(id)?.id));
    if (looks !== null) out.set(v.id, looks);
  }
  return [...out.values()].sort((a, b) => a.material - b.material);
}

/**
 * The first voxel material id no material of the list holds (null: every id is taken): the lowest, or with `from`
 * `top` the highest. Ids a stamp makes for itself come from the top, so they stay out of the low ranges a project
 * numbers its own materials in (a build script's fixed table).
 */
export function freeVoxelId(materials: readonly { readonly voxel?: { readonly id: number } }[], taken: ReadonlySet<number> = new Set(), from: 'bottom' | 'top' = 'bottom'): number | null {
  const held = new Set([...taken, ...materials.flatMap((m) => (m.voxel !== undefined ? [m.voxel.id] : []))]);
  const { idMin, idMax } = VOXEL_MATERIAL_LIMITS;
  if (from === 'top') {
    for (let id = idMax; id >= idMin; id--) if (!held.has(id)) return id;
    return null;
  }
  for (let id = idMin; id <= idMax; id++) if (!held.has(id)) return id;
  return null;
}

/** A free material id from a name (`mat-<name>`, numbered when taken). */
export function newMaterialId(existing: readonly { readonly materialId: string }[], name: string): string {
  const base = `mat-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'material'}`;
  let id = base;
  for (let n = 2; existing.some((m) => m.materialId === id); n += 1) id = `${base}-${n}`;
  return id;
}
