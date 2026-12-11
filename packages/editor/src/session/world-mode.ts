/**
 * The world edit mode's state, apart from its drawing: which brush each rail
 * arms (Sculpt: Add, Dig, Smooth, Flatten; Paint: a material and a wetness
 * through the noise mask, or with a gas picked the fog brush: paint at a
 * density, erase, smooth; Fill: fog to a level, a drain, a water body, a
 * fog body;
 * Splines: a road, a path or a river started; Flow: a flow guide laid, the
 * flow round the pointer shown as arrows; Rules: the probe that reads
 * the surface under the pointer; Plants: the large plants picked, moved,
 * deleted, restored or added; Select: a box of cells copied or moved,
 * turned and mirrored), what each writes, and the material palettes
 * as tiles (a base material heading its variants).
 *
 * Pure.
 */
import { SHAPE_FULL, VOXEL_ROLE, VOXEL_SIZE_M, WETNESS_MAX, type BrushShape } from '@thirdlight/voxel';

import { brushStore, type BrushStore, type BrushUse } from './brush';
import type { DressingDef } from '@thirdlight/project-model';
import { PLANT_BRUSH_LIMITS } from '@thirdlight/project-model/dressing';
import { liquidPresetMaterial, type FluidPreset } from '@thirdlight/project-model/fluid-presets';
import type { PaletteLayer } from './layer-palette';
import { addRoleOf, fogDensity, VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS, type VoxelBrushKind, type VoxelBrushVoxel, type VoxelPaletteEntry } from './voxel-brush';
import { FLOW_GUIDE_START, splineStartVoxels, type FlowGuideStart, type SplineStartKind, type SplineStartVoxels, type VoxelFillKind } from './voxel-fill';
import { SELECT_REACH_START, type SelectReach } from './voxel-select';

export type WorldRail = 'sculpt' | 'paint' | 'fill' | 'spline' | 'flow' | 'rules' | 'plants' | 'select';
export type PlantsKind = 'pick' | 'add' | 'grow' | 'clear';
export type SculptKind = Extract<VoxelBrushKind, 'add' | 'dig' | 'smooth' | 'flatten'>;
export type FogKind = Extract<VoxelBrushKind, 'fog' | 'fog-erase' | 'fog-smooth'>;
export type FillKind = Exclude<VoxelFillKind, 'spline' | 'flow'>;

/** What the mode remembers for the page: the Sculpt tool, the brush's shape and rim, the material picked and Paint's wetness. */
export interface WorldBrushState {
  readonly sculpt: SculptKind;
  readonly shape: BrushShape;
  /** A soft rim (Sculpt; a Paint is hard: a cell holds one material). */
  readonly soft: boolean;
  /** The voxel material id picked in the palette (null: the palette's first). */
  readonly material: number | null;
  /** The wetness Paint gives (0 dry … `WETNESS_MAX`). */
  readonly wetness: number;
  /** Paint's tool while a gas is picked. */
  readonly fog: FogKind;
  /** The density fog is painted at, in the levels a cell holds (1 … `SHAPE_FULL`). */
  readonly density: number;
  /** The Fill rail's tool. */
  readonly fill: FillKind;
  /** The gas a fog fill writes and the liquid a water body holds (voxel material ids; null: the palette's first). */
  readonly gas: number | null;
  readonly liquid: number | null;
  /** The level a click gives, metres over the point clicked (a drag sets it). */
  readonly depth: number;
  /** A fog fill's fade under its level, metres (0: full density up to the level). */
  readonly fade: number;
  /** A fill's reach from the point clicked, metres. */
  readonly reach: number;
  /** A fog body's height, metres (a drag lays its footprint). */
  readonly boxHeight: number;
  /** What the spline entry starts. */
  readonly spline: SplineStartKind;
  /** Whether the Scene view shows fog by its density (the overlay) while a fog tool's column shows. */
  readonly overlay: boolean;
  /** The Plants rail's tool, the species Add and Grow place (`<dressing>:<index>`; null: the first large species), Add's turn (degrees) and size, and the radius Grow and Clear brush (metres). */
  readonly plants: PlantsKind;
  readonly plantSpecies: string | null;
  readonly plantYaw: number;
  readonly plantScale: number;
  readonly plantRadius: number;
  /** The Select rail: how far a laid box reaches under and over the cells dragged (metres), and whether a paste skips the source's air. */
  readonly selectDepth: number;
  readonly selectHeight: number;
  readonly skipAir: boolean;
  /** The Flow rail's guide: its speed along the curve (m/s), its width and the falloff past it (metres). */
  readonly flowSpeed: number;
  readonly flowWidth: number;
  readonly flowFalloff: number;
  /** Sculpt's water-table preview: a dig, smooth or flatten made with it on fills what it opens under the world's water table (off by default, so dry basins can be dug under it). */
  readonly tablePreview: boolean;
}

export const WORLD_BRUSH_START: WorldBrushState = Object.freeze({ sculpt: 'add', shape: 'sphere', soft: true, material: null, wetness: 0, fog: 'fog', density: 8, fill: 'fog', gas: null, liquid: null, depth: 2, fade: 1, reach: 32, boxHeight: 4, spline: 'road', overlay: false, plants: 'pick', plantSpecies: null, plantYaw: 0, plantScale: 1, plantRadius: 8, selectDepth: SELECT_REACH_START.depthM, selectHeight: SELECT_REACH_START.heightM, skipAir: false, tablePreview: false, flowSpeed: FLOW_GUIDE_START.speed, flowWidth: FLOW_GUIDE_START.widthM, flowFalloff: FLOW_GUIDE_START.falloffM });

export const SCULPT_TOOLS = [
  { id: 'add', label: 'Add', glyph: 'raise', key: 'A', hint: 'Drag over the ground to add the picked material in front of it (hold Ctrl to dig instead).' },
  { id: 'dig', label: 'Dig', glyph: 'lower', key: 'D', hint: 'Drag over the ground to take it out (hold Ctrl to add instead).' },
  { id: 'smooth', label: 'Smooth', glyph: 'smooth', key: 'S', hint: 'Drag over the ground to even out its surface under the brush.' },
  { id: 'flatten', label: 'Flatten', glyph: 'flatten', key: 'T', hint: 'Drag to bring the ground to the height where the stroke starts.' },
] as const;

export const PAINT_TOOLS = [{ id: 'paint', label: 'Paint', glyph: 'paint', key: 'P', hint: 'Drag over the ground to give it the picked material and wetness; each cell keeps what it is (ground stays ground, a wall a wall).' }] as const;

/** Paint's tools while a gas is picked: the fog brush. */
export const FOG_TOOLS = [
  { id: 'fog', label: 'Fog', glyph: 'paint', key: 'P', hint: 'Drag to paint the picked fog into the open cells over the ground, at the density set; ground, walls and water are left as they are (hold Ctrl to erase instead).' },
  { id: 'fog-erase', label: 'Erase', glyph: 'erase', key: 'E', hint: 'Drag to take fog out of the cells under the brush: fog only, of any kind; ground and water are left (hold Ctrl to paint instead).' },
  { id: 'fog-smooth', label: 'Smooth', glyph: 'smooth', key: 'S', hint: 'Drag to even out the picked fog\'s density under the brush: its edge thins into the air beside it.' },
] as const;

export const FILL_TOOLS = [
  { id: 'fog', label: 'Fog', glyph: 'fill', key: 'G', hint: 'Click in a hollow and drag up or down to set the level: the picked fog fills the open space joined to that point, up to the level.' },
  { id: 'drain', label: 'Drain', glyph: 'erase', key: 'R', hint: 'Click and drag the level as for a fill: fog and water under the level, joined to that point, are taken out.' },
  { id: 'water', label: 'Water', glyph: 'drop', key: 'L', hint: 'Click in a basin and drag the level: a water body is made there, which fills the basin and fills it again when the ground changes.' },
  { id: 'fogBody', label: 'Fog body', glyph: 'box', key: 'B', hint: 'Drag on the ground to lay a box of fog, its height set here: a fog body is made there, which fills the open cells in its box, thinning toward its sides and top, and fills them again when the ground changes. Any width.' },
] as const;

export const SPLINE_TOOLS = [
  { id: 'road', label: 'Road', glyph: 'ramp', key: 'R', hint: 'Drag on the ground from where the road starts to where its first stretch ends; it is made as a spline and handed to its handles.' },
  { id: 'path', label: 'Path', glyph: 'grip', key: 'P', hint: 'Drag on the ground from where the path starts to where its first stretch ends; it is made as a spline and handed to its handles.' },
  { id: 'river', label: 'River', glyph: 'drop', key: 'V', hint: 'Drag on the ground from the river\'s source along its first stretch; it is made as a spline and handed to its handles.' },
] as const;

/** The Flow rail's one tool: a drag lays a flow guide; the arrows show the flow round the pointer. */
export const FLOW_TOOLS = [{ id: 'guide', label: 'Guide', glyph: 'ramp', key: 'G', hint: 'Drag over the water from where the flow starts the way it runs: a flow guide is laid there (a spline the liquid along it follows). The arrows show which way the liquid round the pointer moves now.' }] as const;

/** The Rules rail's one tool: the probe. */
export const RULES_TOOLS = [{ id: 'read', label: 'Read', glyph: 'info', key: 'I', hint: 'Move over the ground to read what grows there and why not; click to hold the read where it is (Esc lets go).' }] as const;

/** The Plants rail's tools. */
export const PLANTS_TOOLS = [
  { id: 'pick', label: 'Pick', glyph: 'select', key: 'Q', hint: 'Click a tree, bush or rock the rules grew to pick it (its trunk or the ground under it); drag it to move it over the ground; Delete takes it out. Click where an erased one stood to restore it.' },
  { id: 'add', label: 'Add', glyph: 'raise', key: 'A', hint: 'Click on the ground to add one plant of the picked species there, at the size and turn set below.' },
  { id: 'grow', label: 'Grow', glyph: 'scatter', key: 'G', hint: 'Click on the ground to grow the picked species in the brush by its own density and spacing, on ground whose material names its dressing, clear of the plants standing; each is a hand-added plant.' },
  { id: 'clear', label: 'Clear', glyph: 'erase', key: 'C', hint: 'Click on the ground to take out every tree, bush and rock standing in the brush; the rules keep each erase through every later generation.' },
] as const;

/** The Select rail's one tool: a drag boxes cells; the keys copy, cut, paste, turn and mirror. */
export const SELECT_TOOLS = [{ id: 'box', label: 'Box', glyph: 'box', key: 'B', hint: 'Drag over the world (or a building\'s cells) to box them; Ctrl+C copies the box, Ctrl+X cuts it to move, Ctrl+V shows it under the cursor: R turns it, M mirrors it, a click pastes it. Esc lets go.' }] as const;

/** The settings each rail's brush uses (the panel's rows, the keys); a fill, a spline, the probe, the plants and the select gesture have no brush. */
export const WORLD_BRUSH_USES: Readonly<Record<WorldRail, readonly BrushUse[]>> = Object.freeze({ sculpt: ['size', 'spacing', 'invert'], paint: ['size', 'spacing', 'mask'], fill: [], spline: [], flow: [], rules: [], plants: [], select: [] });
/** Sculpt's Smooth and Flatten: a strength in place of Add's and Dig's swap. */
export const SURFACE_BRUSH_USES: readonly BrushUse[] = Object.freeze(['size', 'strength', 'spacing']);

/** A large species the Plants rail's Add can place: its dressing, its place in the dressing's list and its model. */
export interface LargeSpeciesOption {
  /** `<dressing>:<index>`. */
  readonly key: string;
  readonly dressing: string;
  readonly species: number;
  readonly model: string;
  readonly dressingName: string;
}

/** Every large species of the project's dressings, by dressing then place. */
export function largeSpeciesOptions(dressings: readonly DressingDef[]): LargeSpeciesOption[] {
  return dressings.flatMap((d) => d.species.flatMap((s, i) => (s.class === 'large' ? [{ key: `${d.dressingId}:${i}`, dressing: d.dressingId, species: i, model: s.model, dressingName: d.name }] : [])));
}
/** The fog brush's settings: its size and spacing, and Ctrl swapping paint and erase. */
export const FOG_BRUSH_USES: readonly BrushUse[] = Object.freeze(['size', 'spacing', 'invert']);

/** The palettes the mode reads: Add's (ground and construction), Paint's (those and the gases), the Fill rail's two groups. */
export interface WorldPalettes {
  readonly solid: readonly VoxelPaletteEntry[];
  readonly paint: readonly VoxelPaletteEntry[];
  readonly gas: readonly VoxelPaletteEntry[];
  readonly liquid: readonly VoxelPaletteEntry[];
}

/** The palette entry picked (the palette's first while none is, or once the picked one is gone); null: an empty palette. */
export function pickedEntry(palette: readonly VoxelPaletteEntry[], id: number | null): VoxelPaletteEntry | null {
  return palette.find((e) => e.id === id) ?? palette[0] ?? null;
}

/** What a rail arms the voxel brush with. */
export interface WorldBrushArming {
  readonly kind: VoxelBrushKind;
  readonly shape: BrushShape;
  readonly soft: boolean;
  readonly voxel: VoxelBrushVoxel | null;
  readonly uses: readonly BrushUse[];
  /** A fog paint's density (the fog brush). */
  readonly density?: number;
  /** Sculpt with the water table's preview on. */
  readonly waterTable?: boolean;
  /** A fill has the tool in place of the brush (the Fill rail, the spline entry). */
  /** The rules probe has the tool in place of the brush (the Rules rail): the pointer reads, nothing is written. */
  readonly probe?: boolean;
  /** The plants gesture has the tool in place of the brush (the Plants rail). */
  readonly plants?: { readonly tool: PlantsKind; readonly species: { readonly dressing: string; readonly species: number } | null; readonly yaw: number; readonly scale: number; readonly radius: number };
  /** The select gesture has the tool in place of the brush (the Select rail). */
  readonly select?: { readonly reach: SelectReach; readonly skipAir: boolean; readonly grids: Readonly<Record<number, string>> };
  readonly fill?: { readonly kind: VoxelFillKind; readonly material: number | null; readonly depthM: number; readonly reachM: number; readonly fadeM: number; readonly sceneId: string | null; readonly spline?: SplineStartVoxels | null; readonly heightM?: number; readonly density?: number; readonly guide?: FlowGuideStart };
}

/**
 * Whether the Scene view draws the density overlay: the switch is on and the
 * rail shown has fog tools (Fill, or Paint with a gas picked). Sculpting and
 * laying a spline see the fog as a game draws it.
 */
export function gasOverlayShown(rail: WorldRail, s: WorldBrushState, palettes: Pick<WorldPalettes, 'paint'>): boolean {
  return s.overlay && (rail === 'fill' || (rail === 'paint' && paintsFog(s, palettes)));
}

/** Whether Paint has a gas picked: its brush is then the fog brush. */
export function paintsFog(s: WorldBrushState, palettes: Pick<WorldPalettes, 'paint'>): boolean {
  return pickedEntry(palettes.paint, s.material)?.use === 'gas';
}

/**
 * What a rail arms the tool with. Sculpt: its tool with the picked material
 * as what Add writes (its role from the material's use, dry), and the
 * water table's preview when it is on. Paint: the
 * picked material and wetness and no role, so each cell keeps its own; with
 * a gas picked, the fog brush (the gas, dry, at the density, with the
 * brush's soft rim). Fill: fog (the picked gas), a drain or a water body (the
 * picked liquid) at the depth, reach and fade set, or a fog body (the picked
 * gas at the fog brush's density, the fade and a height). Splines: a road or path
 * of the picked ground material, a river of the picked liquid. Flow: a flow
 * guide at the speed, width and falloff set. Rules: the
 * probe, which writes nothing. Plants: the gesture with its tool, the large
 * species Add places (of `dressings`), its turn and size. Select: the
 * gesture with the box's reach under and over the cells dragged, the
 * skip-air switch, and the world's structures by grid (`grids`). `sceneId`:
 * the scene a made object goes into.
 */
export function worldBrushArming(rail: WorldRail, s: WorldBrushState, palettes: WorldPalettes, sceneId: string | null = null, dressings: readonly DressingDef[] = [], grids: Readonly<Record<number, string>> = {}): WorldBrushArming {
  if (rail === 'select') return { kind: 'paint', shape: s.shape, soft: false, voxel: null, uses: WORLD_BRUSH_USES.select, select: { reach: { depthM: Math.max(0, s.selectDepth), heightM: Math.max(0, s.selectHeight) }, skipAir: s.skipAir, grids } };
  if (rail === 'plants') {
    const options = largeSpeciesOptions(dressings);
    const o = options.find((x) => x.key === s.plantSpecies) ?? options[0] ?? null;
    return { kind: 'paint', shape: s.shape, soft: false, voxel: null, uses: WORLD_BRUSH_USES.plants, plants: { tool: s.plants, species: o === null ? null : { dressing: o.dressing, species: o.species }, yaw: s.plantYaw, scale: s.plantScale, radius: Math.min(PLANT_BRUSH_LIMITS.radiusMax, Math.max(PLANT_BRUSH_LIMITS.radiusMin, s.plantRadius)) } };
  }
  if (rail === 'rules') return { kind: 'paint', shape: s.shape, soft: false, voxel: null, uses: WORLD_BRUSH_USES.rules, probe: true };
  if (rail === 'flow') {
    const guide: FlowGuideStart = { speed: Math.max(0, s.flowSpeed), widthM: Math.max(VOXEL_SIZE_M, s.flowWidth), falloffM: Math.max(0, s.flowFalloff) };
    return { kind: 'fog', shape: s.shape, soft: false, voxel: null, uses: WORLD_BRUSH_USES.flow, fill: { kind: 'flow', material: null, depthM: 0, reachM: 1, fadeM: 0, sceneId, guide } };
  }
  if (rail === 'fill' || rail === 'spline') {
    const gas = pickedEntry(palettes.gas, s.gas);
    const liquid = pickedEntry(palettes.liquid, s.liquid);
    const base = { kind: 'fog' as const, shape: s.shape, soft: false, voxel: null, uses: WORLD_BRUSH_USES[rail] };
    const fill = { depthM: Math.max(0, s.depth), reachM: Math.max(1, s.reach), fadeM: Math.max(0, s.fade), sceneId };
    if (rail === 'spline') return { ...base, fill: { ...fill, kind: 'spline', material: null, spline: splineStartVoxels(s.spline, pickedEntry(palettes.solid, s.material)?.id ?? null, liquid?.id ?? null) } };
    if (s.fill === 'fogBody') return { ...base, fill: { ...fill, kind: 'fogBody', material: gas?.id ?? null, heightM: Math.max(VOXEL_SIZE_M, s.boxHeight), density: fogDensity(s.density) } };
    return { ...base, fill: { ...fill, kind: s.fill, material: s.fill === 'fog' ? (gas?.id ?? null) : s.fill === 'water' ? (liquid?.id ?? null) : null } };
  }
  if (rail === 'paint') {
    const m = pickedEntry(palettes.paint, s.material);
    if (m?.use === 'gas') return { kind: s.fog, shape: s.shape, soft: s.soft, voxel: { material: m.id, role: VOXEL_ROLE.gas, wetness: 0 }, uses: FOG_BRUSH_USES, density: fogDensity(s.density) };
    return { kind: 'paint', shape: s.shape, soft: false, voxel: m === null ? null : { material: m.id, wetness: Math.max(0, Math.min(WETNESS_MAX, Math.round(s.wetness))) }, uses: WORLD_BRUSH_USES.paint };
  }
  const m = pickedEntry(palettes.solid, s.material);
  const uses = s.sculpt === 'smooth' || s.sculpt === 'flatten' ? SURFACE_BRUSH_USES : WORLD_BRUSH_USES.sculpt;
  return { kind: s.sculpt, shape: s.shape, soft: s.soft, voxel: m === null ? null : { material: m.id, role: addRoleOf(m.use), wetness: 0 }, uses, ...(s.tablePreview ? { waterTable: true } : {}) };
}

/**
 * A rail's brush settings: each rail keeps its own, and the fog brush its own
 * beside Paint's; the size bounds are every voxel brush's (a fog stroke is a
 * brush command like the others).
 */
export function worldBrushStore(rail: WorldRail, fog: boolean, storage?: Parameters<typeof brushStore>[4]): BrushStore {
  return brushStore('world', fog ? 'fog' : rail, VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS, storage);
}

/** A density level as a share of the material's full density, in whole per cent. */
export function densityPercent(level: number): number {
  return Math.round((fogDensity(level) / SHAPE_FULL) * 100);
}

/**
 * A voxel material made for a fill that has none to offer: a plain mist, or a liquid from a fluid preset (its whole
 * block and colours; no preset: plain water, the engine's defaults). The engine ships no voxel material.
 */
export function starterMedium(use: 'gas' | 'liquid', materialId: string, voxelId: number, preset?: FluidPreset): Record<string, unknown> {
  if (use === 'liquid' && preset !== undefined) return liquidPresetMaterial(preset, materialId, voxelId);
  const colour = use === 'gas' ? '#dfe6ea' : '#2a5fc0';
  return { materialId, name: use === 'gas' ? 'Mist' : 'Water', shader: 'standard', params: { color: colour }, textures: {}, voxel: { id: voxelId, use, ...(use === 'gas' ? { gas: { color: colour } } : {}) } };
}

/**
 * The ground materials the mode offers to make: plain terrain materials that
 * name the Basic Kit's starter dressings (the kit brings the plants and the
 * dressings; it cannot bring a voxel material, whose id is the project's
 * own). `dressing` is the kit's id for it.
 */
export const STARTER_GROUNDS = Object.freeze([
  Object.freeze({ id: 'grass', name: 'Grass', colour: '#6f8f45', dressing: 'basic-meadow', grows: 'grass, flowers in patches and along a path\'s verge, reeds where water stands shallow' }),
  Object.freeze({ id: 'shore', name: 'Shore', colour: '#b3a57c', dressing: 'basic-shore', grows: 'reeds in the shallows, pebbles at the waterline, thin grass on the dry bank' }),
  Object.freeze({ id: 'gravel', name: 'Gravel', colour: '#8d8a82', dressing: 'basic-gravel', grows: 'pebbles, and grass tufts at its edge' }),
] as const);
export type StarterGround = (typeof STARTER_GROUNDS)[number];

/** A starter ground as a material record: terrain, its plain colour, naming its dressing when the project holds it (else nothing grows on it yet). */
export function starterGround(g: StarterGround, materialId: string, voxelId: number, dressings: readonly { readonly dressingId: string }[]): Record<string, unknown> {
  const has = dressings.some((d) => d.dressingId === g.dressing);
  return { materialId, name: g.name, shader: 'standard', params: { color: g.colour }, textures: {}, voxel: { id: voxelId, use: 'terrain', ...(has ? { dressing: g.dressing } : {}) } };
}

/** Which starter grounds can still be made: each with whether the project holds its dressing (the Basic Kit was added) and whether a material already names it. */
export function starterGroundsOffered(materials: readonly { readonly voxel?: { readonly dressing?: string } }[], dressings: readonly { readonly dressingId: string }[]): { readonly ground: StarterGround; readonly dressing: boolean; readonly made: boolean }[] {
  return STARTER_GROUNDS.map((ground) => ({ ground, dressing: dressings.some((d) => d.dressingId === ground.dressing), made: materials.some((m) => m.voxel?.dressing === ground.dressing) }));
}

/** A use's heading over the materials that have no variants. */
const USE_HEADINGS: Readonly<Record<string, string>> = Object.freeze({ terrain: 'Ground', construction: 'Construction', liquid: 'Liquids', gas: 'Gases' });

/**
 * The palette as tiles, in its order (a tile's index is its place, as the
 * number keys pick it): the materials without variants under their use's
 * heading, each family under its base material's name, a variant badged
 * "V", the voxel id under its name.
 */
export function paletteTiles(palette: readonly VoxelPaletteEntry[]): PaletteLayer[] {
  return palette.map((e, index) => ({
    index,
    name: e.name,
    texture: null,
    colour: e.colour ?? '#808080',
    sub: `${e.use} · ${e.id}`,
    aria: `voxel material ${e.name}`,
    ...(e.variant ? { badge: 'V' } : {}),
    group: e.family ? e.base : (USE_HEADINGS[e.use] ?? e.use),
  }));
}
