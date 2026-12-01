/**
 * The fluid presets: the starting points a liquid material is made from or
 * reset to (the material Inspector's Fluid card, the world mode's "Make a
 * water material", MCP's `setMaterial`). Each is a full fluid block (every
 * field of every group but the asset fields, which name the project's own
 * textures and sounds: absent, the engine's own are drawn and nothing is
 * heard) with its `preset` name, and the material colours it goes with: the
 * colour (the far look and the palette's tile) and, for a fluid that glows,
 * the glow colour and strength the fluid shader and the light volume read
 * (`params.emissive` × `params.emissiveIntensity`).
 *
 * The numbers are looks, not physics, and are genre-neutral: a preset is a
 * common case a designer changes field by field, never a game's rule.
 *
 * Pure data.
 */
import { ENGINE_MATERIAL_PROFILES } from './material-profiles';
import type { FluidGroup, VoxelFluid } from './voxel-fluid';
import { FLUID_FIELDS } from './voxel-fluid';

const flowRateOf = (profileId: string): number => ENGINE_MATERIAL_PROFILES.find((p) => p.profileId === profileId)!.flowRate!;

/** A preset: its name (what `preset` records), the words the editor shows, the material's colours and the full block. */
export interface FluidPreset {
  readonly name: FluidPresetName;
  readonly label: string;
  /** One line on what it is for, as the preset list shows it. */
  readonly what: string;
  /** The material record's colour params: `color` always, a glowing fluid's `emissive` and `emissiveIntensity`. */
  readonly params: Readonly<{ color: string; emissive?: string; emissiveIntensity?: number }>;
  /** Every group, every field but the asset ones. */
  readonly fluid: Readonly<Required<Omit<VoxelFluid, 'sound'>>>;
}

export const FLUID_PRESET_NAMES = Object.freeze(['ocean', 'lake', 'river', 'swamp', 'lava', 'acid'] as const);
export type FluidPresetName = (typeof FLUID_PRESET_NAMES)[number];

/** The block fields a preset leaves to the project: they name its own assets. */
const ASSET_FIELDS: ReadonlySet<string> = new Set(['normalMap', 'texture']);

/**
 * The presets in the order the editor lists them. Water's three share its physical flow rate (the water profile's);
 * lava takes the lava profile's; swamp and acid sit between (thick water, a thin corrosive liquid).
 */
export const FLUID_PRESETS: readonly FluidPreset[] = Object.freeze([
  {
    name: 'ocean',
    label: 'Ocean',
    what: 'Open sea: deep blue, a long swell turned and raised by the wind, wide foam on its shores.',
    params: { color: '#1b4f72' },
    fluid: {
      // Deep water reads dark blue; the shallows over sand a clear green-blue.
      look: { deepColor: '#0f3b5c', shallowColor: '#3fa7b5', absorption: 0.12, scattering: 0.06, roughness: 0.08, refraction: 0.35, normalScale: 0.8, normalTiling: 1, fresnel: 3, glow: false },
      // A swell of half a metre over 24 m, six directions so its crests break up; the wind drives it fully.
      waves: { amplitude: 0.5, wavelength: 24, steepness: 0.45, count: 6, windTurn: 1, windDrive: 1 },
      flow: { speedScale: 1, stretch: 1, drift: [0, 0], flowRate: flowRateOf('water') },
      foam: { shoreWidth: 3, speedThreshold: 1.5, interaction: 1.2 },
      caustics: { on: true, strength: 0.6, scale: 3 },
      underwater: { fogColor: '#0a3550', density: 0.08, tint: '#4f95b8', muffle: 0.75 },
      preset: 'ocean',
    },
  },
  {
    name: 'lake',
    label: 'Lake',
    what: 'Still fresh water: clear, the bed visible in the shallows, a breeze’s ripple.',
    params: { color: '#2a5fc0' },
    fluid: {
      look: { deepColor: '#1d5f8a', shallowColor: '#4fb3c9', absorption: 0.15, scattering: 0.05, roughness: 0.1, refraction: 0.3, normalScale: 0.6, normalTiling: 2, fresnel: 3, glow: false },
      waves: { amplitude: 0.05, wavelength: 4, steepness: 0.3, count: 4, windTurn: 1, windDrive: 1 },
      flow: { speedScale: 1, stretch: 1, drift: [0, 0], flowRate: flowRateOf('water') },
      foam: { shoreWidth: 1.5, speedThreshold: 1.5, interaction: 1 },
      caustics: { on: true, strength: 0.5, scale: 2 },
      underwater: { fogColor: '#0d3b4f', density: 0.1, tint: '#5aa0c0', muffle: 0.7 },
      preset: 'lake',
    },
  },
  {
    name: 'river',
    label: 'River',
    what: 'Running fresh water: a little murky, its ripples stretched along the flow, foam where it runs fast.',
    params: { color: '#3a6f8f' },
    fluid: {
      look: { deepColor: '#24566e', shallowColor: '#5fa8a8', absorption: 0.3, scattering: 0.12, roughness: 0.15, refraction: 0.3, normalScale: 0.8, normalTiling: 2.5, fresnel: 3, glow: false },
      // Small waves: a river's surface is shaped by its flow more than by the wind.
      waves: { amplitude: 0.03, wavelength: 2, steepness: 0.3, count: 4, windTurn: 0.5, windDrive: 0.5 },
      flow: { speedScale: 1, stretch: 1.5, drift: [0, 0], flowRate: flowRateOf('water') },
      foam: { shoreWidth: 1, speedThreshold: 1, interaction: 1.2 },
      caustics: { on: true, strength: 0.4, scale: 1.5 },
      underwater: { fogColor: '#1c4048', density: 0.25, tint: '#6aa0a0', muffle: 0.7 },
      preset: 'river',
    },
  },
  {
    name: 'swamp',
    label: 'Swamp',
    what: 'Still, murky water: brown-green, nothing seen past a hand’s depth, barely moving.',
    params: { color: '#4a5a2a' },
    fluid: {
      look: { deepColor: '#2f3a1c', shallowColor: '#6b7040', absorption: 2, scattering: 0.8, roughness: 0.3, refraction: 0.1, normalScale: 0.3, normalTiling: 1.5, fresnel: 2, glow: false },
      waves: { amplitude: 0.01, wavelength: 3, steepness: 0.2, count: 2, windTurn: 1, windDrive: 0.5 },
      // Thick with silt and weed: it spreads at a quarter of water's rate.
      flow: { speedScale: 0.5, stretch: 0.5, drift: [0, 0], flowRate: flowRateOf('water') / 4 },
      foam: { shoreWidth: 0.5, speedThreshold: 3, interaction: 0.4 },
      caustics: { on: false, strength: 0.2, scale: 2 },
      underwater: { fogColor: '#2a2f18', density: 1.5, tint: '#7a7a40', muffle: 0.85 },
      preset: 'swamp',
    },
  },
  {
    name: 'lava',
    label: 'Lava',
    what: 'Molten rock: opaque, rough, glowing orange; creeps slowly and lights what is round it.',
    // The fluid draws its glow as glow × its deep colour, so both lean yellow: a red product reads pink once the
    // default tone curve flattens it (strength 4 over #ff5a14 read salmon-white, 1.5 over #ff8c2a salmon-pink, 1.2
    // over #ffd080 peach). Under 1 keeps the middle orange; the light volume takes the same glow for what it lights.
    params: { color: '#ff7a1a', emissive: '#ffd080', emissiveIntensity: 0.8 },
    fluid: {
      look: { deepColor: '#ff8a20', shallowColor: '#ffc050', absorption: 40, scattering: 20, roughness: 0.7, refraction: 0, normalScale: 0.3, normalTiling: 0.5, fresnel: 1, glow: true },
      waves: { amplitude: 0.01, wavelength: 6, steepness: 0.1, count: 2, windTurn: 0, windDrive: 0 },
      flow: { speedScale: 0.2, stretch: 0.5, drift: [0, 0], flowRate: flowRateOf('lava') },
      foam: { shoreWidth: 0, speedThreshold: 50, interaction: 0 },
      caustics: { on: false, strength: 0, scale: 2 },
      underwater: { fogColor: '#ff5010', density: 50, tint: '#ff8040', muffle: 1 },
      preset: 'lava',
    },
  },
  {
    name: 'acid',
    label: 'Acid',
    what: 'A thin corrosive liquid: a sickly green with a faint glow, clear enough to see into.',
    params: { color: '#8fdc3a', emissive: '#7cff3a', emissiveIntensity: 0.3 },
    fluid: {
      look: { deepColor: '#4f9a1a', shallowColor: '#b8f060', absorption: 0.8, scattering: 0.4, roughness: 0.05, refraction: 0.4, normalScale: 0.5, normalTiling: 2, fresnel: 3, glow: true },
      waves: { amplitude: 0.02, wavelength: 2, steepness: 0.3, count: 4, windTurn: 1, windDrive: 0.5 },
      flow: { speedScale: 1, stretch: 1, drift: [0, 0], flowRate: flowRateOf('water') * 0.8 },
      foam: { shoreWidth: 0.8, speedThreshold: 1, interaction: 1.5 },
      caustics: { on: true, strength: 0.4, scale: 1.5 },
      underwater: { fogColor: '#3a6a10', density: 0.6, tint: '#9ae050', muffle: 0.8 },
      preset: 'acid',
    },
  },
] satisfies readonly FluidPreset[]);

/** The preset of that name (null: none). */
export function fluidPreset(name: string): FluidPreset | null {
  return FLUID_PRESETS.find((p) => p.name === name) ?? null;
}

/** Whether a preset holds every field of every group but the asset fields (the presets' own check). */
export function presetIsFull(p: FluidPreset): boolean {
  return (Object.keys(FLUID_FIELDS) as FluidGroup[]).every((g) => g === 'sound' || Object.keys(FLUID_FIELDS[g]).every((k) => ASSET_FIELDS.has(k) || (p.fluid[g as Exclude<FluidGroup, 'sound'>] as Record<string, unknown>)[k] !== undefined));
}

/**
 * A liquid material record made from a preset: its colours and its whole block (a copy), the voxel id the project
 * gives it. What the editor's "Make a water material" sends and the bench's fluids are made with.
 */
export function liquidPresetMaterial(p: FluidPreset, materialId: string, voxelId: number, name: string = p.label): Record<string, unknown> {
  return { materialId, name, shader: 'standard', params: { ...p.params }, textures: {}, voxel: { id: voxelId, use: 'liquid', fluid: JSON.parse(JSON.stringify(p.fluid)) as VoxelFluid } };
}
