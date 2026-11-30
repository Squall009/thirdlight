/**
 * The fluid block of a liquid material (`MaterialDef.voxel.fluid`): how a
 * liquid looks, waves, flows, foams, throws caustics, reads from below and
 * sounds. Only a material whose voxel use is `liquid` has one; every group
 * and every field is optional, and a field left out reads the engine's
 * default ({@link FLUID_DEFAULTS}), so a liquid material without a block is
 * a fluid with the defaults.
 *
 * - `look`: deep and shallow colour, absorption and scattering per metre,
 *   roughness, refraction strength, the normal map with its strength and
 *   repeats, the view-angle mix (`fresnel`) and whether the material's
 *   emissive glows (`glow`);
 * - `waves`: amplitude, wavelength, steepness, how many are summed, and how
 *   much the wind turns and drives them;
 * - `flow`: how its speed scales, how far its normals stretch with it, a
 *   constant drift of the normal maps, and `flowRate` for the settle (absent:
 *   the material's physical flow rate, else the water profile's);
 * - `foam`: its width at shores, the speed past which moving fluid foams,
 *   how strongly movers stir it, and its texture;
 * - `caustics`: on, strength, scale;
 * - `underwater`: what the eye inside it sees (fog colour and density, a
 *   tint) and how much it muffles sound;
 * - `sound`: audio assets of an ambient set (still, flowing, falling;
 *   absent: the engine's);
 * - `preset`: the preset's name the editor started it from (a free name;
 *   the engine never reads it).
 *
 * A material that wants a look the block cannot give names a graph (the
 * record's own `graph`), which then reads the fluid inputs of the graph's
 * `fluid` node. A mesh material of the `water` shader kind is a fluid too:
 * its params read as the block's defaults ({@link waterParamsAsFluid});
 * nothing is rewritten on disk.
 *
 * Pure value rules: no I/O.
 */
import { isPlainObjectStrict } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';
import { MATERIAL_PARAMS, MATERIAL_TEXTURE_SLOTS } from './material-schema';
import { ENGINE_MATERIAL_PROFILES, PHYSICAL_LIMITS } from './material-profiles';
import { SPLINE_WATER_FOAM_DEFAULT } from './spline';
import { ID_RE } from './validate';

/** One field of a group: its kind and, for numbers, its range. */
type FluidField =
  | { readonly kind: 'color' }
  | { readonly kind: 'number'; readonly min: number; readonly max: number; readonly int?: true }
  | { readonly kind: 'bool' }
  | { readonly kind: 'vec2'; readonly min: number; readonly max: number }
  | { readonly kind: 'texture' }
  | { readonly kind: 'audio' };

const WATER = MATERIAL_PARAMS.water as Readonly<Record<string, { readonly default: unknown }>>;
const waterDefault = <T>(k: string): T => WATER[k]!.default as T;
const WATER_FLOW_RATE = ENGINE_MATERIAL_PROFILES.find((p) => p.profileId === 'water')!.flowRate!;

/**
 * The block's groups and fields with their ranges: generous physical bounds, so any real liquid fits (absorption and
 * scattering past 100 a metre are opaque within a centimetre; waves past 20 m high or 1 km long are not a surface's).
 */
export const FLUID_FIELDS = Object.freeze({
  look: {
    deepColor: { kind: 'color' },
    shallowColor: { kind: 'color' },
    absorption: { kind: 'number', min: 0, max: 100 },
    scattering: { kind: 'number', min: 0, max: 100 },
    roughness: { kind: 'number', min: 0, max: 1 },
    refraction: { kind: 'number', min: 0, max: 1 },
    normalMap: { kind: 'texture' },
    normalScale: { kind: 'number', min: 0, max: 4 },
    normalTiling: { kind: 'number', min: 0.01, max: 100 },
    fresnel: { kind: 'number', min: 0, max: 10 },
    glow: { kind: 'bool' },
  },
  waves: {
    amplitude: { kind: 'number', min: 0, max: 20 },
    wavelength: { kind: 'number', min: 0.1, max: 1000 },
    steepness: { kind: 'number', min: 0, max: 1 },
    count: { kind: 'number', min: 0, max: 8, int: true },
    windTurn: { kind: 'number', min: 0, max: 1 },
    windDrive: { kind: 'number', min: 0, max: 4 },
  },
  flow: {
    speedScale: { kind: 'number', min: 0, max: 10 },
    stretch: { kind: 'number', min: 0, max: 4 },
    drift: { kind: 'vec2', min: -10, max: 10 },
    flowRate: { kind: 'number', min: 0, max: PHYSICAL_LIMITS.flowRateMax },
  },
  foam: {
    shoreWidth: { kind: 'number', min: 0, max: 20 },
    speedThreshold: { kind: 'number', min: 0, max: 50 },
    interaction: { kind: 'number', min: 0, max: 4 },
    texture: { kind: 'texture' },
  },
  caustics: {
    on: { kind: 'bool' },
    strength: { kind: 'number', min: 0, max: 4 },
    scale: { kind: 'number', min: 0.1, max: 100 },
  },
  underwater: {
    fogColor: { kind: 'color' },
    density: { kind: 'number', min: 0, max: 100 },
    tint: { kind: 'color' },
    muffle: { kind: 'number', min: 0, max: 1 },
  },
  sound: {
    still: { kind: 'audio' },
    flowing: { kind: 'audio' },
    falling: { kind: 'audio' },
  },
} as const satisfies Record<string, Record<string, FluidField>>);

export type FluidGroup = keyof typeof FLUID_FIELDS;
export const FLUID_GROUPS = Object.freeze(Object.keys(FLUID_FIELDS) as FluidGroup[]);

type FieldValue<F> = F extends { kind: 'color' | 'texture' | 'audio' } ? string : F extends { kind: 'bool' } ? boolean : F extends { kind: 'vec2' } ? [number, number] : number;
type GroupValue<G extends FluidGroup> = { -readonly [K in keyof (typeof FLUID_FIELDS)[G]]?: FieldValue<(typeof FLUID_FIELDS)[G][K]> };

/** A liquid material's fluid block as stored: every group and field optional. */
export type VoxelFluid = { -readonly [G in FluidGroup]?: GroupValue<G> } & { preset?: string };

/**
 * The engine's defaults, one table (a field's reason beside it). Where the `water` shader kind has the same
 * quantity, its default is read from that kind's params, so mesh water and a fluid saying nothing look alike. No
 * default names an asset: absent textures and sounds are the engine's own.
 */
export const FLUID_DEFAULTS = Object.freeze({
  look: Object.freeze({
    deepColor: waterDefault<string>('color'),
    shallowColor: waterDefault<string>('shallowColor'),
    /** Clear water: light falls to about a third over 7 m, so a lake's bed shows in the shallows and fades with depth. */
    absorption: 0.15,
    /** A little haze: deep water reads as its own colour, not black. */
    scattering: 0.05,
    roughness: waterDefault<number>('roughness'),
    /** Enough bend that what lies under the surface moves with the waves without tearing at its edges. */
    refraction: 0.3,
    normalScale: waterDefault<number>('normalScale'),
    normalTiling: waterDefault<number>('waveScale'),
    fresnel: waterDefault<number>('fresnel'),
    /** A material's emissive is its glow unless the block turns it off (lava glows by its emissive alone). */
    glow: true,
  }),
  waves: Object.freeze({
    /** A breeze's ripple: a few centimetres, never a swell, so any pond reads still enough. */
    amplitude: 0.05,
    wavelength: 4,
    steepness: 0.3,
    /** Four directions summed: enough to break a single wave's regularity at the cost of a few terms. */
    count: 4,
    /** The waves turn fully to the wind's direction and grow with its strength. */
    windTurn: 1,
    windDrive: 1,
  }),
  flow: Object.freeze({
    speedScale: 1,
    stretch: 1,
    /** Still water does not drift on its own; flow and wind move it. */
    drift: Object.freeze([0, 0]) as unknown as [number, number],
  }),
  foam: Object.freeze({
    shoreWidth: SPLINE_WATER_FOAM_DEFAULT,
    /** Walking pace: a stream foams where it runs faster than a walker. */
    speedThreshold: 1.5,
    interaction: 1,
  }),
  caustics: Object.freeze({
    /** On wherever the tier draws them: the tier decides cost, the fluid only whether it has any. */
    on: true,
    strength: 0.5,
    /** Metres a caustic cell spans: a bright web a little smaller than a step. */
    scale: 2,
  }),
  underwater: Object.freeze({
    fogColor: '#0d3b4f',
    /** About 20 m of sight under clear water. */
    density: 0.1,
    tint: '#5aa0c0',
    /** Most of the high end gone: what a head under water hears. */
    muffle: 0.7,
  }),
});

/** What a preset's name may be: a word or a few, as the editor names one. */
export const FLUID_PRESET_MAX_LENGTH = 64;

const COLOR_RE = /^#[0-9a-f]{6}$/;
const BLOCK_KEYS = [...FLUID_GROUPS, 'preset'];

function err(errors: ModelErrorV2[], code: string, path: string, message: string, found?: unknown, expected?: string): void {
  errors.push({ code, path, message, ...(found !== undefined ? { found } : {}), ...(expected !== undefined ? { expected } : {}) } as ModelErrorV2);
}

function fieldProblem(f: FluidField, v: unknown): string | null {
  switch (f.kind) {
    case 'color':
      return typeof v === 'string' && COLOR_RE.test(v) ? null : 'a colour is #rrggbb (lower case)';
    case 'bool':
      return typeof v === 'boolean' ? null : 'true or false';
    case 'texture':
      return typeof v === 'string' && ID_RE.test(v) ? null : 'a texture asset id';
    case 'audio':
      return typeof v === 'string' && ID_RE.test(v) ? null : 'an audio asset id';
    case 'vec2':
      return Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x) && x >= f.min && x <= f.max) ? null : `[x, z], each ${f.min} to ${f.max}`;
    case 'number': {
      const ok = typeof v === 'number' && Number.isFinite(v) && v >= f.min && v <= f.max && (f.int !== true || Number.isInteger(v));
      return ok ? null : `${f.int === true ? 'a whole number' : 'a number'} ${f.min}-${f.max}`;
    }
  }
}

/** A fluid block's shape and ranges (that it belongs to a liquid is checked with the whole list: `validateVoxelMaterialRules`). */
export function validateVoxelFluid(v: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!isPlainObjectStrict(v)) return err(errors, 'field_type', path, `fluid is {${BLOCK_KEYS.map((k) => `${k}?`).join(', ')}}`, v, 'object');
  for (const k of Object.keys(v)) if (!BLOCK_KEYS.includes(k)) err(errors, 'field_unexpected', `${path}/${k}`, `unknown fluid group "${k}"`, k, BLOCK_KEYS.join(', '));
  for (const g of FLUID_GROUPS) {
    const group = v[g];
    if (group === undefined) continue;
    const fields = FLUID_FIELDS[g] as Readonly<Record<string, FluidField>>;
    if (!isPlainObjectStrict(group)) {
      err(errors, 'field_type', `${path}/${g}`, `${g} is {${Object.keys(fields).map((k) => `${k}?`).join(', ')}}`, group, 'object');
      continue;
    }
    for (const [k, value] of Object.entries(group)) {
      const f = fields[k];
      if (f === undefined) err(errors, 'field_unexpected', `${path}/${g}/${k}`, `unknown ${g} field "${k}"`, k, Object.keys(fields).join(', '));
      else {
        const problem = fieldProblem(f, value);
        if (problem !== null) err(errors, f.kind === 'texture' || f.kind === 'audio' ? 'id_invalid' : 'field_value', `${path}/${g}/${k}`, `${g}.${k} is ${problem}`, value);
      }
    }
  }
  const preset = v['preset'];
  if (preset !== undefined && (typeof preset !== 'string' || preset.trim().length === 0 || preset.length > FLUID_PRESET_MAX_LENGTH)) err(errors, 'field_value', `${path}/preset`, `preset is a name of 1-${FLUID_PRESET_MAX_LENGTH} characters`, preset);
}

/** The block in canonical form: groups and fields in table order, a vec2 copied, empty groups left out (null: nothing set). */
export function canonicalVoxelFluid(v: VoxelFluid): VoxelFluid | null {
  const out: Record<string, unknown> = {};
  for (const g of FLUID_GROUPS) {
    const group = v[g] as Record<string, unknown> | undefined;
    if (group === undefined) continue;
    const one: Record<string, unknown> = {};
    for (const k of Object.keys(FLUID_FIELDS[g])) {
      const x = group[k];
      if (x !== undefined) one[k] = Array.isArray(x) ? [x[0], x[1]] : x;
    }
    if (Object.keys(one).length > 0) out[g] = one;
  }
  if (v.preset !== undefined) out['preset'] = v.preset;
  return Object.keys(out).length > 0 ? (out as VoxelFluid) : null;
}

/** Blocks along an instance chain (the root first): each level's fields over the farther ones', group by group, field by field. */
export function mergeVoxelFluid(chain: readonly (VoxelFluid | undefined)[]): VoxelFluid | undefined {
  const out: Record<string, Record<string, unknown>> = {};
  let preset: string | undefined;
  for (const v of chain) {
    if (v === undefined) continue;
    for (const g of FLUID_GROUPS) if (v[g] !== undefined) out[g] = { ...out[g], ...(v[g] as Record<string, unknown>) };
    if (v.preset !== undefined) preset = v.preset;
  }
  const merged = { ...out, ...(preset !== undefined ? { preset } : {}) } as VoxelFluid;
  return canonicalVoxelFluid(merged) ?? undefined;
}

/** The asset ids a block names, by kind, ascending. */
export function voxelFluidRefs(v: VoxelFluid | undefined): { textures: string[]; sounds: string[] } {
  const textures = new Set<string>();
  const sounds = new Set<string>();
  for (const g of FLUID_GROUPS) {
    const group = v?.[g] as Record<string, unknown> | undefined;
    if (group === undefined) continue;
    for (const [k, f] of Object.entries(FLUID_FIELDS[g] as Readonly<Record<string, FluidField>>)) {
      const id = group[k];
      if (typeof id !== 'string') continue;
      if (f.kind === 'texture') textures.add(id);
      else if (f.kind === 'audio') sounds.add(id);
    }
  }
  return { textures: [...textures].sort(), sounds: [...sounds].sort() };
}

/** A resolved block: every defaulted field filled in (asset fields stay absent where the block names none). */
export type ResolvedVoxelFluid = { -readonly [G in Exclude<FluidGroup, 'sound'>]: GroupValue<G> } & { sound: GroupValue<'sound'>; preset?: string };

/**
 * A fluid block with the engine's defaults filled in under it. `flowRate`: the material's resolved physical flow
 * rate (absent: the water profile's), what the settle moves it by unless the block sets its own.
 */
export function resolveVoxelFluid(v: VoxelFluid | undefined, flowRate?: number): ResolvedVoxelFluid {
  const D = FLUID_DEFAULTS;
  return {
    look: { ...D.look, ...v?.look },
    waves: { ...D.waves, ...v?.waves },
    flow: { ...D.flow, drift: [D.flow.drift[0], D.flow.drift[1]], flowRate: flowRate ?? WATER_FLOW_RATE, ...v?.flow },
    foam: { ...D.foam, ...v?.foam },
    caustics: { ...D.caustics, ...v?.caustics },
    underwater: { ...D.underwater, ...v?.underwater },
    sound: { ...v?.sound },
    ...(v?.preset !== undefined ? { preset: v.preset } : {}),
  } as ResolvedVoxelFluid;
}

/**
 * A `water` shader material's params (and its `normalMap` texture slot) read as a fluid block: what a mesh material of
 * that kind draws with as the fluid's own fields, over the engine's defaults. `color` is the deep colour,
 * `shallowColor` the shallow one, `opacity` the light one metre lets through (absorption = −ln(1 − opacity), so an
 * opacity of 1 is the most absorbing a fluid can be), `normalScale` and `waveScale` the normal map's strength and
 * repeats, `flow` its drift, `fresnel` the view-angle mix. A param left out (or out of range, as the material rules
 * refuse) gives nothing, so the block's default stands. Nothing is written back.
 */
export function waterParamsAsFluid(params: Readonly<Record<string, unknown>>, textures: Readonly<Record<string, string>> = {}): VoxelFluid {
  const look: GroupValue<'look'> = {};
  const flow: GroupValue<'flow'> = {};
  const str = (k: string): string | undefined => (typeof params[k] === 'string' && COLOR_RE.test(params[k] as string) ? (params[k] as string) : undefined);
  const num = (k: string): number | undefined => (typeof params[k] === 'number' && Number.isFinite(params[k]) ? (params[k] as number) : undefined);
  const deep = str('color');
  if (deep !== undefined) look.deepColor = deep;
  const shallow = str('shallowColor');
  if (shallow !== undefined) look.shallowColor = shallow;
  const opacity = num('opacity');
  if (opacity !== undefined && opacity >= 0 && opacity <= 1) look.absorption = Math.min(FLUID_FIELDS.look.absorption.max, -Math.log(Math.max(1 - opacity, Math.exp(-FLUID_FIELDS.look.absorption.max))));
  const roughness = num('roughness');
  if (roughness !== undefined) look.roughness = roughness;
  const normalScale = num('normalScale');
  if (normalScale !== undefined) look.normalScale = normalScale;
  const waveScale = num('waveScale');
  if (waveScale !== undefined) look.normalTiling = waveScale;
  const fresnel = num('fresnel');
  if (fresnel !== undefined) look.fresnel = fresnel;
  const normalMap = MATERIAL_TEXTURE_SLOTS.water.includes('normalMap') ? textures['normalMap'] : undefined;
  if (normalMap !== undefined) look.normalMap = normalMap;
  const drift = params['flow'];
  if (Array.isArray(drift) && drift.length === 2 && drift.every((x) => typeof x === 'number' && Number.isFinite(x))) flow.drift = [drift[0] as number, drift[1] as number];
  return { ...(Object.keys(look).length > 0 ? { look } : {}), ...(Object.keys(flow).length > 0 ? { flow } : {}) };
}
