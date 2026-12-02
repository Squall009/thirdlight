/**
 * The Fluid card's edits, apart from its drawing: each returns the material
 * as the next `setMaterial` sends it (the card holds no copy of its own: it
 * shows the project's record and sends a whole new one, one undo each).
 *
 * - a field of the fluid block set or cleared (cleared: the engine's
 *   default, or the preset's when the card shows one);
 * - a preset applied: the whole block of the preset with its name, and its
 *   colours in the record's params (a glowing preset brings its glow, a
 *   still one takes a glow away);
 * - the look's graph: a graph material's graph copied in (with its exposed
 *   parameters), which then draws in place of the built-in look and reads
 *   the fluid inputs, or taken out (the built-in look).
 *
 * The card's rows are the format's table (`FLUID_FIELDS`): every field of
 * every group, with its kind and range; their words are here.
 *
 * Pure.
 */
import type { MaterialDef } from '@thirdlight/project-model';
import type { FluidPreset } from '@thirdlight/project-model/fluid-presets';
import { FLUID_FIELDS, FLUID_GROUPS, mergeVoxelFluid, resolveVoxelFluid, waterParamsAsFluid, type FluidGroup, type ResolvedVoxelFluid, type VoxelFluid } from '@thirdlight/project-model/voxel-fluid';
import type { MaterialVoxel } from '@thirdlight/project-model/voxel-materials';

/** A field's value as the block holds it. */
export type FluidFieldValue = string | number | boolean | [number, number];

/** The params a preset's colours set (taken out first, so a still preset takes a glow away). */
const PRESET_PARAMS = ['color', 'emissive', 'emissiveIntensity'] as const;

/** The material's own fluid block (undefined: none of its own). */
export function ownFluid(m: MaterialDef): VoxelFluid | undefined {
  return m.voxel?.fluid;
}

/** The material with `fluid` as its block (undefined or empty: no block, the defaults); a record with no voxel part is unchanged. */
export function materialWithFluid(m: MaterialDef, fluid: VoxelFluid | undefined): MaterialDef {
  if (m.voxel === undefined) return m;
  const { fluid: _old, ...voxel } = m.voxel;
  const empty = fluid === undefined || Object.keys(fluid).length === 0;
  return { ...m, voxel: (empty ? voxel : { ...voxel, fluid }) as MaterialVoxel };
}

/** The block with field `key` of `group` set (undefined: taken out; a group left empty goes). */
export function fluidWithField(fluid: VoxelFluid | undefined, group: FluidGroup, key: string, value: FluidFieldValue | undefined): VoxelFluid {
  const next: Record<string, unknown> = { ...fluid };
  const g: Record<string, unknown> = { ...(fluid?.[group] as Record<string, unknown> | undefined) };
  if (value === undefined) delete g[key];
  else g[key] = Array.isArray(value) ? [value[0], value[1]] : value;
  if (Object.keys(g).length === 0) delete next[group];
  else next[group] = g;
  return next as VoxelFluid;
}

/** The material with one field of its block set or cleared. */
export function materialWithFluidField(m: MaterialDef, group: FluidGroup, key: string, value: FluidFieldValue | undefined): MaterialDef {
  return materialWithFluid(m, fluidWithField(ownFluid(m), group, key, value));
}

/** The material made from `preset`: its whole block (with its name) and its colours; the other params and fields stay. */
export function materialWithPreset(m: MaterialDef, preset: FluidPreset): MaterialDef {
  const params: Record<string, unknown> = { ...m.params };
  for (const k of PRESET_PARAMS) delete params[k];
  Object.assign(params, preset.params);
  return materialWithFluid({ ...m, params: params as MaterialDef['params'] }, JSON.parse(JSON.stringify(preset.fluid)) as VoxelFluid);
}

/** The graph materials whose graph a liquid can draw with: originals with a graph, not `self`. */
export function fluidGraphChoices(materials: readonly MaterialDef[], self: string): MaterialDef[] {
  return materials.filter((m) => m.graph !== undefined && m.instanceOf === undefined && m.materialId !== self).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The material drawing with `source`'s graph in place of the built-in look (its graph and exposed parameters copied
 * in: the material owns its graph), or, `source` null, with the built-in look (its graph and parameters taken out).
 */
export function materialWithGraph(m: MaterialDef, source: MaterialDef | null): MaterialDef {
  const { graph: _g, parameters: _p, ...rest } = m;
  if (source === null || source.graph === undefined) return rest;
  return { ...rest, graph: JSON.parse(JSON.stringify(source.graph)) as NonNullable<MaterialDef['graph']>, ...(source.parameters !== undefined ? { parameters: JSON.parse(JSON.stringify(source.parameters)) as NonNullable<MaterialDef['parameters']> } : {}) };
}

/**
 * What a liquid draws with when its block leaves a field out: its params read as a `water` material's (its `color`
 * the deep colour), then the engine's defaults; `resolved`: the record with its instance chain folded in.
 */
export function effectiveFluid(resolved: MaterialDef): ResolvedVoxelFluid {
  return resolveVoxelFluid(mergeVoxelFluid([waterParamsAsFluid(resolved.params as Record<string, unknown>, resolved.textures), ownFluid(resolved)]));
}

/** One row of the card: a field, its words and its control. */
export interface FluidFieldRow {
  readonly group: FluidGroup;
  readonly key: string;
  readonly kind: 'color' | 'number' | 'bool' | 'vec2' | 'texture' | 'audio';
  readonly label: string;
  readonly hint: string;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly int?: boolean;
}

/** Each group's heading and line. */
export const FLUID_GROUP_WORDS: Readonly<Record<FluidGroup, { readonly title: string; readonly hint: string }>> = Object.freeze({
  look: { title: 'Look', hint: 'Its colour by depth, how it bends and reflects light, its ripple map, its glow.' },
  waves: { title: 'Waves', hint: 'The waves summed over its surface, turned and raised by the wind (the same waves the game reads).' },
  flow: { title: 'Flow', hint: 'How the flow moves its look, and how fast it spreads when the game opens ground beside it.' },
  foam: { title: 'Foam', hint: 'Where it foams: at shores, where it runs fast, where things move through it.' },
  caustics: { title: 'Caustics', hint: 'The bright web it throws on what lies under it (the tier decides whether any are drawn).' },
  underwater: { title: 'Under it', hint: 'What a camera inside it sees and hears.' },
  sound: { title: 'Sound', hint: 'Its ambient loops (none: silent; the engine ships no water sound).' },
});

/** Each field's words (label, hint, a step for numbers); a field missing here is shown by its key. */
const FIELD_WORDS: Readonly<Record<string, readonly [string, string, number?]>> = Object.freeze({
  'look.deepColor': ['Deep colour', 'Its colour where it is deep (and the colour the far view draws it in).'],
  'look.shallowColor': ['Shallow colour', 'The tint of what is seen through it where it is shallow.'],
  'look.absorption': ['Absorption /m', 'How fast light fades through it, a metre: 0.15 clear water (the bed shows to a few metres), 2 murky, 40 opaque.', 0.05],
  'look.scattering': ['Scattering /m', 'How much of its own colour it shows where it is deep: a little haze keeps deep water from reading black.', 0.05],
  'look.roughness': ['Roughness', 'How blurred its reflections are (0 a mirror; reflections of the scene are drawn under 0.5).', 0.05],
  'look.refraction': ['Refraction', 'How far what lies under it is bent by its surface (0: none).', 0.05],
  'look.normalMap': ['Ripple map', 'A normal map of its small ripples (none: the engine’s own noise).'],
  'look.normalScale': ['Ripple strength', 'How strongly the ripple map bends its surface.', 0.05],
  'look.normalTiling': ['Ripple repeats /m', 'How often the ripple map repeats a metre.', 0.25],
  'look.fresnel': ['Fresnel', 'How quickly it turns to a mirror toward the horizon.', 0.25],
  'look.glow': ['Glow', 'Whether the material’s emissive colour and strength make it glow (and light what is round it).'],
  'waves.amplitude': ['Height m', 'The waves’ height at the wind’s full strength.', 0.01],
  'waves.wavelength': ['Length m', 'The longest wave’s length; the others are shorter.', 0.5],
  'waves.steepness': ['Steepness', 'How sharp the crests are (0 rounded … 1 pointed).', 0.05],
  'waves.count': ['Count', 'How many waves are summed (0: a flat surface).', 1],
  'waves.windTurn': ['Turned by wind', 'How far the waves turn to the wind’s direction (0: they keep +x).', 0.05],
  'waves.windDrive': ['Driven by wind', 'How the wind’s strength raises them (0: not at all, 1 in proportion, 2 its square).', 0.1],
  'flow.speedScale': ['Speed ×', 'The flow’s speed times this (rivers, guides, falls, slopes).', 0.1],
  'flow.stretch': ['Stretch', 'How far its ripples stretch along the flow.', 0.1],
  'flow.drift': ['Drift m/s', 'A constant drift of its ripples, x and z, flow or not.', 0.05],
  'flow.flowRate': ['Spread rate', 'How fast it spreads when the game opens ground beside it (water 1, lava 0.05; absent: the material’s physical rate).', 0.05],
  'foam.shoreWidth': ['Shore width m', 'How far from its shores it foams.', 0.25],
  'foam.speedThreshold': ['Foams past m/s', 'The flow speed past which it foams.', 0.25],
  'foam.interaction': ['Stirred by movers', 'How strongly things moving through it ripple and foam it (0: not at all).', 0.1],
  'foam.texture': ['Foam texture', 'A texture of its foam (none: the engine’s own pattern).'],
  'caustics.on': ['Caustics', 'Whether it throws caustics at all.'],
  'caustics.strength': ['Strength', 'How bright its caustics are.', 0.05],
  'caustics.scale': ['Scale m', 'How wide a caustic cell is.', 0.25],
  'underwater.fogColor': ['Fog colour', 'The colour far things fade to under it.'],
  'underwater.density': ['Fog density /m', 'How thick its fog is: 0.1 about 20 m of sight, 1.5 a couple of metres.', 0.05],
  'underwater.tint': ['Tint', 'The colour everything under it is tinted.'],
  'underwater.muffle': ['Muffle', 'How much sound is muffled inside it (0 none … 1 the most).', 0.05],
  'sound.still': ['Still', 'The loop at its still shores.'],
  'sound.flowing': ['Flowing', 'The loop where it flows.'],
  'sound.falling': ['Falling', 'The loop where it falls.'],
});

/** The card's rows: every field of every group, in the format's order. */
export function fluidFieldRows(): FluidFieldRow[] {
  const out: FluidFieldRow[] = [];
  for (const group of FLUID_GROUPS) {
    for (const [key, f] of Object.entries(FLUID_FIELDS[group]) as Array<[string, { kind: FluidFieldRow['kind']; min?: number; max?: number; int?: true }]>) {
      const w = FIELD_WORDS[`${group}.${key}`];
      out.push({ group, key, kind: f.kind, label: w?.[0] ?? key, hint: w?.[1] ?? '', ...(f.min !== undefined ? { min: f.min } : {}), ...(f.max !== undefined ? { max: f.max } : {}), ...(w?.[2] !== undefined ? { step: w[2] } : {}), ...(f.int === true ? { int: true } : {}) });
    }
  }
  return out;
}

/** A field's value as drawn (the block's own, else what it falls back to: the preset's, the params', the default). */
export function fieldShown(fluid: ResolvedVoxelFluid, group: FluidGroup, key: string): FluidFieldValue | undefined {
  return (fluid[group as keyof ResolvedVoxelFluid] as Record<string, FluidFieldValue> | undefined)?.[key];
}
