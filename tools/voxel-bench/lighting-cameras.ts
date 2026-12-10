/**
 * The five fixed cameras every lighting measurement takes its pictures from, on the town inside the 8 km test
 * world (staging's `voxel-slice` project, world `far`; far-world.ts puts the dense town of town.ts at the
 * world's centre, its middle at the origin), and the test content they need that the generated world does not
 * hold: a cave dug into the nearest steep hillside (one `editVoxels` stroke) and street lamps (point lights in
 * the scene). The pictures are compared across items, so everything that moves a picture is fixed here: the
 * pose, the look (an environment preset set at once, a clear sky so drifting clouds do not differ), and the
 * bench pins the render scale (light-shots-cli.ts). The run's own options are parsed here too, so a test can
 * check them without a browser.
 *
 * Engine-owned test data for measuring, not a product feature.
 */

import { DEFAULT_QUALITY_LEVELS, SCATTER_LIMITS } from '@thirdlight/project-model';
import { stampedDrawReach } from '@thirdlight/three-adapter';

import { dayPresets } from './day-cycle';
import { settleAfter, type CountSample, type Stillness } from './travel';

/** The pictures' names, fixed (a later item compares files of the same name). */
export const LIGHT_SHOT_NAMES = ['street-noon', 'room-window', 'cave', 'night-lamps', 'far-view'] as const;
/** Checks beside the five, taken only when named (`--only`): a far lamp from two places, two cameras moved 1 m, the lit props' two readings (bench-props.ts). */
export const LIGHT_CHECK_NAMES = ['far-lamp-a', 'far-lamp-b', 'far-view-1m', 'street-noon-1m', 'street-noon-2m', 'room-window-2m', 'props-cart', 'props-table', 'house-60m', 'house-above', 'lroom-above', 'town-100m', 'town-150m', 'town-250m', 'town-600m', 'town-2km', 'ref-30m', 'ref-60m', 'ref-100m', 'ref-150m', 'fog-bank', 'fog-inside', 'fog-bank-night', 'fog-inside-night', 'fog-bank-b', 'fog-bank-b-night', 'fog-inside-b', 'fog-inside-b-night', 'volume-night', 'volume-night-b', 'fog-edge', 'fog-edge-b', 'fog-patchy', 'fog-patchy-b', 'fog-far-300', 'fog-far-300-b', 'fog-far-2km', 'fog-far-2km-b', 'fog-handover', 'fog-lamp', 'fog-lamp-b', 'fog-house-night', 'fog-house-night-b', 'fog-indoor', 'fog-indoor-b', 'fog-indoor-night', 'fog-indoor-b-night', 'cover-meadow', 'cover-reeds', 'cover-stand-near', 'cover-stand-far', 'water-lake', 'water-river', 'water-fall', 'water-under', 'water-line', 'lava-night', 'sea-shore', 'sea-far', 'hills-close', 'water-bank', 'cave-mouth', 'water-river-bank', 'water-pond', 'static-props', 'sets-near', 'sets-200m', 'fires-night', 'glow-far', 'cards-box', 'forest-ring', 'forest-100m', 'forest-300m', 'forest-1km', 'forest-inside', 'cover-stand-cut', 'ring-level1', 'ring-mesh-end', 'cover-edge', 'street-far-end', 'cover-edge-b'] as const;
/** The many-lamps scene's cameras (`--lamps N`, many-lamps.ts): a street with many lamps at night, a lamp-lit room, a high view over the lit town. */
export const MANY_LAMP_SHOT_NAMES = ['lamps-street', 'lamps-room', 'lamps-high'] as const;
export type LightShotName = (typeof LIGHT_SHOT_NAMES)[number] | (typeof LIGHT_CHECK_NAMES)[number] | (typeof MANY_LAMP_SHOT_NAMES)[number];

/** The looks the cameras use: environment presets the bench writes into the project. */
export const LIGHT_PRESET_IDS = ['bench-noon', 'bench-night'] as const;
export type LightPresetId = (typeof LIGHT_PRESET_IDS)[number];

export interface LightingCamera {
  readonly name: LightShotName;
  /** The debug command that puts the camera there (and sets its look). */
  readonly command: string;
  /** The eye (metres, world). */
  readonly eye: readonly [number, number, number];
  /** Where it looks along the ground: yaw (rad, 0 looks along −z, as the flight's cameras) and pitch (rad, down). */
  readonly yaw: number;
  readonly pitch: number;
  readonly preset: LightPresetId;
  /** Whether the near field (level-0 chunks) must be in the picture: false only for the far view. */
  readonly near: boolean;
  /** What the picture should show (for whoever looks at it). */
  readonly shows: string;
}

/** Yaw of a camera looking along the ground heading (dx, dz). */
export function yawOf(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

/**
 * The cave: dug into the hillside about 700 m north-west of the town where the ground rises at about 45° (found
 * from the far cache's 2 m ground: 118.7 m at the foot, 148 m 12 m up the slope, 160 m at 24 m). A horizontal
 * tube 6 m across, from 4 m outside the foot to 26 m into the hill along {@link CAVE.into}; at its far end the
 * rock over it is about 20 m thick.
 */
export const CAVE = Object.freeze({
  /** The hillside's foot on the cave's axis (metres). */
  foot: Object.freeze([-406, 118.7, 558] as const),
  /** Into the hill along the ground (unit). */
  into: Object.freeze([-Math.SQRT1_2, Math.SQRT1_2] as const),
  /** The axis's height (metres) and the tube's diameter (metres). */
  axisY: 121.5,
  diameter: 6,
  /** From (negative: outside) and to (metres along `into` from the foot), a dab every `stepM`. */
  fromM: -4,
  toM: 26,
  stepM: 2,
});

/** The cave as one `editVoxels` dig stroke (cells): spheres along its axis. */
export function caveStroke(): { v: 2; grid: 0; kind: 'brush'; shape: 'sphere'; size: [number, number, number]; points: number[]; mode: 'dig'; smooth: false } {
  const points: number[] = [];
  for (let m = CAVE.fromM; m <= CAVE.toM; m += CAVE.stepM) {
    points.push(Math.round((CAVE.foot[0] + CAVE.into[0] * m) * 2), Math.round(CAVE.axisY * 2), Math.round((CAVE.foot[2] + CAVE.into[1] * m) * 2));
  }
  const d = CAVE.diameter * 2;
  return { v: 2, grid: 0, kind: 'brush', shape: 'sphere', size: [d, d, d], points, mode: 'dig', smooth: false };
}

/**
 * The fog bank: a hollow dug into the town's one empty lot beside the room camera's house (lot (5, 6): x −28 … −8 m,
 * z −8 … 12 m, flat grass with no house, fence or pond) by three overlapping balls 12 m across, their middles a metre
 * or more over the ground (a bowl about 13 m wide and 5 m deep with an uneven rim), filled with the bench's mist by
 * one `flood` stroke from its floor to half a metre under the lot's ground, thinning over the top 1.5 m. Bench data:
 * placed for the fog cameras and taken out after (bench-fog.ts).
 */
export const FOG_HOLLOW = Object.freeze({
  /** The balls' middles (metres) and their diameter (metres). */
  dabs: Object.freeze([[-20.5, 1, 1.5], [-16, 1, 3.5], [-18.5, 1.5, -1.5]] as const),
  diameter: 12,
  /** Where the flood starts (metres: an open cell near the floor), its level (metres), reach (metres) and fade (metres). */
  seed: Object.freeze([-18.5, -2.5, 1] as const),
  level: -0.5,
  reach: 10,
  fade: 1.5,
});

/**
 * The bench cover's places (bench-cover.ts; metres): a gravel road 2 m wide painted across the town's three empty
 * lots west of the room camera's house (lots (2, 6), (3, 6) and (3, 5): flat grass with no house, fence or pond), and
 * the pond of lot (6, 4), whose bed is raised under a ring inside its rim (`open` … `radius`, cells from its middle)
 * so the water there is one partly filled cell deep. Placed for the cover cameras and taken out after.
 */
export const BENCH_COVER = Object.freeze({
  road: Object.freeze({ x0: -86, x1: -50, z0: -1, z1: 1 }),
  pond: Object.freeze({ x: 1.75, z: -38.25, open: 4.5, radius: 8 }),
});

/**
 * The bench forest's square (bench-forest.ts; world metres): the valley north of the town, its floor rising gently from
 * about 10 m at the south edge to 120 m at the north, its sides steeper to the west and east.
 */
export const BENCH_FOREST_SQUARE = Object.freeze({ x0: -500, z0: -1350, side: 1000 });

/** The detail reach of the 8 km world at low (its level-0 ring: where plants stop being drawn as models). */
export const FOREST_RING_M = stampedDrawReach({ world: 'far' }, DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low') ?? null);

/**
 * A bench forest camera: on the square's north–south middle line, `back` metres south of its south edge and `up`
 * metres over the ground there (`ground`, read from the world), looking north at the point `into` metres inside the
 * edge and `aimUp` over the ground there (`aimGround`).
 */
function forestCamera(name: LightShotName, command: string, back: number, ground: number, up: number, into: number, aimGround: number, aimUp: number, near: boolean, shows: string): LightingCamera {
  const s = BENCH_FOREST_SQUARE;
  const x = s.x0 + s.side / 2;
  const edge = s.z0 + s.side;
  const eye = [x, ground + up, edge + back] as const;
  return { name, command, eye, yaw: yawOf(0, -1), pitch: Math.atan2(eye[1] - (aimGround + aimUp), back + into), preset: 'bench-noon', near, shows };
}

/**
 * The bench forest seen from its four distances (the near edge of the wood that far from the eye): the detail reach at
 * low, 100 m, 300 m (over the town's middle, above its roofs) and 1 km (from the far side of the town's valley); and
 * from 30 m inside it, where its nearest trees are drawn as models. The ground heights are the 8 km world's there.
 */
export const FOREST_CAMERAS: readonly LightingCamera[] = Object.freeze([
  forestCamera('forest-ring', 'shot54', FOREST_RING_M, 2.9, 3.5, 80, 15, 5, true, 'at noon, the bench forest from its south edge at the detail reach (45 m at low): the Basic Kit\'s trees up the valley floor, the nearest at the ring\'s edge, the rest past it as the far field draws them'),
  forestCamera('forest-100m', 'shot55', 100, 0.5, 15, 150, 31.8, 5, true, 'at noon, the bench forest from 100 m south of its edge and 15 m up: its trees from the edge up the valley, every one past the detail reach'),
  forestCamera('forest-300m', 'shot56', 300, 0, 50, 350, 89, 5, false, 'at noon, the bench forest from 300 m south of its edge, 50 m over the town\'s middle: the wood filling the valley floor and its lower sides'),
  forestCamera('forest-1km', 'shot57', 1000, 72.2, 130, 500, 100.8, 0, false, 'at noon, the bench forest from 1 km south of its edge, 130 m over the far side of the valley: the town in front, the wood a patch up the valley beyond it'),
  forestCamera('forest-inside', 'shot58', -30, 9.4, 1.7, 130, 26.7, 4, true, 'at noon, inside the bench forest 30 m from its south edge, 1.7 m up, looking up the valley: the nearest trees drawn as models to the detail reach, the rest as the far field draws them'),
]);

/**
 * The town's streets used here: the gap between the house rows of lots j = 4 and j = 5 (town.ts: 20 m lots,
 * houses 8 cells into a lot), from z −31.5 m (the backs of row 4) to −24 m (the fronts of row 5, their doors
 * facing it), fences 1 m tall at the lots' edges.
 */
const STREET_Z = -28;


/**
 * The hand-over cameras: one at each edge where a ring hands to the next on the town at low, each looking across the
 * edge so both sides are in the frame (the distances are low's, from the camera across the ground). The stamped
 * stand (bench-stand.ts) from 43 m east and 45 m up (over the houses between), its nearest objects inside the detail reach (45.3 m) and its
 * farthest past it; the town from 130 m east of its middle down the street between rows 4 and 5, the ground at the
 * level-1 edge (128 m) in the frame's middle; the town from 190 m north and 30 m up, its middle at the mesh rings'
 * end (192 m, past it the far field); the bench meadow from its north-east corner along its diagonal, cover thinning
 * from 24 m and ending at 40 m with 19 m of the meadow's bare grass past it; the same street from its west end at eye
 * height (2 m off the fence on the lots' edge, toward the fronts), its houses' kit pieces ending at the detail reach.
 */
export const HANDOVER_CAMERAS: readonly LightingCamera[] = Object.freeze([
  { name: 'cover-stand-cut', command: 'shot84', eye: [25, 45, 1.5], yaw: yawOf(-1, 0), pitch: Math.atan2(45, 43), preset: 'bench-noon', near: true, shows: 'at noon, the stamped stand from 43 m east and 45 m up (over the roofs between): its east trees and rocks inside the detail reach drawn as models, its west ones past it drawn by their cells (or by neither, or both, where the chunk the level choice takes and the cut\'s circle disagree)' },
  { name: 'ring-level1', command: 'shot85', eye: [130, 20, STREET_Z], yaw: yawOf(-1, 0), pitch: Math.atan2(20, 128), preset: 'bench-noon', near: true, shows: 'at noon, the town from 130 m east of its middle, 20 m up, looking west down the street between rows 4 and 5: the level-1 edge 128 m off at the frame\'s middle, level-1 houses before it and level-2 past it' },
  { name: 'ring-mesh-end', command: 'shot86', eye: [0, 30, 190], yaw: yawOf(0, -1), pitch: Math.atan2(30, 192), preset: 'bench-noon', near: false, shows: 'at noon, the town from 190 m north and 30 m up, looking south over its middle: the mesh rings\' end 192 m off at the frame\'s middle, the level-2 meshes before it and the far field\'s bricks past it' },
  { name: 'cover-edge', command: 'shot87', eye: [-46, 1.8, 14], yaw: yawOf(-42, -42), pitch: Math.atan2(1.8, 40), preset: 'bench-noon', near: true, shows: 'at noon, the bench meadow from its north-east corner, 1.8 m up, along its diagonal: the grass clumps thinning from 24 m and ending at 40 m, the meadow\'s bare grass past the end to its far corner' },
  { name: 'street-far-end', command: 'shot88', eye: [-110, 2.5, STREET_Z + 2], yaw: yawOf(1, 0), pitch: 0.03, preset: 'bench-noon', near: true, shows: 'at noon, down the street between rows 4 and 5 from its west end at eye height: the houses\' kit pieces (corners, sills, roof edges) drawn to the detail reach (45 m) and the plain faces past it' },
  // A bench take (not in the picture list): the same meadow from 12 m over it, the cover's end across the frame's middle and the ground past it.
  { name: 'cover-edge-b', command: 'shot89', eye: [-52, 12, 8], yaw: yawOf(-42, -42), pitch: Math.atan2(12, 40), preset: 'bench-noon', near: true, shows: 'at noon, the bench meadow from 12 m over it along its diagonal: the clumps thinning and shrinking toward 40 m, the ground past the end in the cover\'s colour' },
]);

/** The street lamps (point lights, warm, 3 m up beside the house fronts and the fences), the night camera's view. */
export const BENCH_LAMPS: ReadonlyArray<{ readonly name: string; readonly position: readonly [number, number, number] }> = Object.freeze(
  [32, 20, 8, -4, -16].map((x, i) => Object.freeze({ name: `Bench lamp ${i + 1}`, position: Object.freeze([x, 3, i % 2 === 0 ? -25.5 : -30] as const) })),
);
/** The lamps' light (the night preset sets their intensity; noon turns them off). */
export const BENCH_LAMP_LIGHT = Object.freeze({ type: 'point', color: '#ffc27a', intensity: 1, range: 14, decay: 2, castShadow: true });
export const BENCH_LAMP_NIGHT_CD = 60;

/**
 * The lamps in the bench fog (`fog-lamp` takes; bench data, placed before Play and taken out after, as the street
 * lamps are): two of the street lamps' lights standing in the mist of the fog bank's hollow 3 m over its floor, near
 * its west and east sides, the west one shadowed and the east one not, so the fog's lamp term is seen from both.
 */
export const BENCH_FOG_LAMPS = Object.freeze([
  Object.freeze({ name: 'Bench fog lamp shadowed', position: Object.freeze([-22, -2, -0.5] as const), light: BENCH_LAMP_LIGHT }),
  Object.freeze({ name: 'Bench fog lamp unshadowed', position: Object.freeze([-14, -2, 4] as const), light: Object.freeze({ ...BENCH_LAMP_LIGHT, castShadow: false }) }),
]);
/**
 * The lamp in the house beside the fog bank (`fog-house-night` takes): an unshadowed street lamp's light inside the
 * room camera's house, 1 m in from its west wall, the bank's mist outside that wall. An unshadowed light is not
 * stopped by walls, so the mist outside is lit through the wall: what the takes show.
 */
export const BENCH_HOUSE_LAMP = Object.freeze({ name: 'Bench house lamp', position: Object.freeze([-4, 2, 1] as const), light: Object.freeze({ ...BENCH_LAMP_LIGHT, castShadow: false }) });
/**
 * The lamp in the bench's indoor fog house (`fog-indoor` takes): a shadowed street lamp's light in the middle of its
 * room, 2 m over the floor, lit with the street lamps at night (the bench's day behaviour), so the night takes show
 * the smoke lit; the shadow keeps its light off the mist outside the walls but through the openings.
 */
export const BENCH_INDOOR_FOG_LAMP = Object.freeze({ name: 'Bench indoor fog lamp', position: Object.freeze([-78.5, 2, -0.5] as const), light: BENCH_LAMP_LIGHT });

/** Metres round the night camera's eye (across and along) the bench's extra lamps are scattered over: the light volume's 0.5 m window (±48 m) less a margin. */
const EXTRA_LAMP_SPREAD_M = 44;

/**
 * `--extra-lamps N`: N more point lamps (bench data, placed before Play and taken out after, as the street lamps are),
 * scattered over the night camera's window by a fixed sequence (the same places every run), 1.5–4.5 m up, the street
 * lamps' light without a shadow (their atlas tiles are not what a lamp count measures). For the light volume's cost
 * with many lamps; the night preset lights them with the street lamps.
 */
export function benchExtraLamps(n: number): ReadonlyArray<{ readonly name: string; readonly position: readonly [number, number, number] }> {
  const eye = LIGHTING_CAMERAS.find((c) => c.name === 'night-lamps')!.eye;
  const out: Array<{ name: string; position: readonly [number, number, number] }> = [];
  for (let i = 0; i < n; i++) {
    // The plastic sequence (an even scatter without a grid's rows): each lamp's x, z and height from its index.
    const u = (0.5 + i * 0.819172513) % 1;
    const v = (0.5 + i * 0.671043607) % 1;
    const w = (0.5 + i * 0.549700478) % 1;
    out.push({ name: `Bench extra lamp ${i + 1}`, position: [eye[0] + (2 * u - 1) * EXTRA_LAMP_SPREAD_M, 1.5 + 3 * w, eye[2] + (2 * v - 1) * EXTRA_LAMP_SPREAD_M] });
  }
  return out;
}
export const BENCH_EXTRA_LAMP_LIGHT = Object.freeze({ ...BENCH_LAMP_LIGHT, castShadow: false });

/**
 * `--light-types`: one spot and one rect area light in the night camera's view (bench data, placed before Play and
 * taken out after, as the street lamps are; no shadow maps: the light volume walks its own shadows): a cool spot 5 m up
 * and 2.5 m out from the house front left of the street at x 20, aimed down at it (30°, a soft edge of 0.3), and a warm
 * 2 × 1 m panel 3 m up against the back of the house right of the street at x 38, facing the street (turned −90° about
 * x: an area light faces its local −y). A look sets point lights only, so they shine at noon too.
 */
export const BENCH_LIGHT_TYPES: ReadonlyArray<{ readonly name: string; readonly position: readonly [number, number, number]; readonly rotation?: readonly [number, number, number, number]; readonly light: Readonly<Record<string, unknown>> }> = Object.freeze([
  { name: 'Bench spot', position: [20, 5, -26.5], light: { type: 'spot', color: '#bfe0ff', intensity: 150, range: 12, decay: 2, angle: 30, penumbra: 0.3, direction: [0, -0.8137, 0.5812], castShadow: false } },
  { name: 'Bench panel', position: [38, 3, -31.3], rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2], light: { type: 'area', shape: 'rect', width: 2, height: 1, color: '#ffd9a8', intensity: 150, range: 10, castShadow: false } },
] as const);

/**
 * The lamp in the bench fog volume (`volume-night` takes; bench data, placed before Play and taken out after, as the
 * street lamps are, with or without `--fog-volume`, so a run without the volume shows its light alone): a street
 * lamp's light 3 m up in the volume's west half, over the street's south side.
 */
export const BENCH_VOLUME_LAMP = Object.freeze({ name: 'Bench volume lamp', position: Object.freeze([-30, 3, -27] as const), light: BENCH_LAMP_LIGHT });

/**
 * `--fog-volume`: one fog volume (bench data, a scene object placed before Play and taken out after) over the street
 * ahead of street-noon's camera: 16 m along the street from 4 m ahead, 6 m across, 5 m high, soft-edged; seen at noon
 * by street-noon and at night by volume-night, and what its post pass costs read there.
 */
export const BENCH_FOG_VOLUME = Object.freeze({ name: 'Bench fog volume', position: [-28, 2.5, STREET_Z] as const, fogVolume: Object.freeze({ size: [16, 5, 6], density: 0.12, color: '#d8dee4', falloff: 0.5, heightFalloff: 0 }) });

/**
 * `--glow`: two glowing materials (bench data, made before Play and deleted after): an orange lava, an instance of the
 * town's rock (its texture set, glowing, strength 4), and a cyan crystal (strength 1.5, so its texture shows), an instance of its plaster, each with a voxel id the
 * world does not use. Painted at run time by the camera's behaviour ({@link GLOW_COMMANDS}: `ctx.voxels`, never
 * written to the world's files): at the night camera a lava strip 6 × 0.5 m in the ground 1–7 m ahead, a crystal block on the
 * fence's top rail right of the street and a 2 × 2 m crystal panel on the house front right of it; in the room
 * camera's room a lava strip along the floor at the foot of its window wall.
 */
export const BENCH_GLOW_MATERIALS = Object.freeze([
  Object.freeze({ materialId: 'bench-lava', name: 'Bench lava', shader: 'standard', instanceOf: 'voxel-rock', params: { color: '#ffffff', emissive: '#ff5a14', emissiveIntensity: 4 }, textures: {}, voxel: { id: 4001, use: 'terrain' } }),
  Object.freeze({ materialId: 'bench-crystal', name: 'Bench crystal', shader: 'standard', instanceOf: 'voxel-plaster', params: { color: '#ffffff', emissive: '#3fe0ff', emissiveIntensity: 1.5 }, textures: {}, voxel: { id: 4002, use: 'construction' } }),
]);
/**
 * `--glow`'s masked lava (bench data, made before Play and removed after): the lava's glow on the town's rock whose ORM
 * map carries a crack mask in its alpha (`crackGlowMask`, about 27 % of the tile's glow), an ORM texture the bench
 * writes from the rock's own (its RGB as stored) into {@link BENCH_GLOW_MASK_FOLDER} and imports as any texture. Painted
 * beside each lava strip ({@link GLOW_COMMANDS}), so one picture shows the cracks against the whole glow.
 */
export const BENCH_GLOW_MASK_FOLDER = 'assets/bench-glow-mask';
export const BENCH_GLOW_MASK_FILE = 'bench-lava-cracks-orm.png';
export function benchMaskedLava(ormAssetId: string): { readonly materialId: string; readonly voxel: { readonly id: number; readonly use: string; readonly surfaces: { readonly wall: { readonly orm: string } } } } & Readonly<Record<string, unknown>> {
  const lava = BENCH_GLOW_MATERIALS[0]!;
  return { materialId: 'bench-lava-cracked', name: 'Bench lava (cracks)', shader: 'standard', instanceOf: lava.instanceOf, params: { ...lava.params }, textures: {}, voxel: { id: 4003, use: 'terrain', surfaces: { wall: { orm: ormAssetId } } } };
}
/** Added to the night strip's ground height in cm as the behaviour counts it (a counter of 0 reads as never set). */
export const GLOW_GROUND_CM_OFFSET = 100_000;
/** The masked lava's voxel id (the behaviour paints it when the world has it). */
const LAVA_MASKED_ID = 4003;

/** Where the glow scene's cells are read for their blotch (`cellBlotch` ±4 m round it): by the fence's block and the night strip, by the room's strip. */
export const GLOW_PROBES: Readonly<Record<string, readonly [number, number, number]>> = Object.freeze({ 'night-lamps': [40, 1, -29.5], 'room-window': [-3.5, 1.5, 1] });
/** The behaviour's glow commands: everything painted; the night strip painted back to the ground's own and painted again. */
export const GLOW_COMMANDS = Object.freeze({ night: 'glow_night', room: 'glow_room', stripOff: 'glow_strip_off', stripOn: 'glow_strip_on' });

/** The house the room camera stands in: lot (6, 6), two storeys, x −5…5 m, z −4…6 m, windows in its west wall at 1–2 m. */
export const ROOM_HOUSE = Object.freeze({ min: Object.freeze([-5, 0.5, -4] as const), max: Object.freeze([5, 3, 6] as const) });

export const LIGHTING_CAMERAS: readonly LightingCamera[] = Object.freeze([
  { name: 'street-noon', command: 'shot1', eye: [-40, 1.7, STREET_Z], yaw: yawOf(1, 0), pitch: 0.05, preset: 'bench-noon', near: true, shows: 'the street between two house rows at noon: house fronts with doors and windows, fences, ground, sky' },
  { name: 'room-window', command: 'shot2', eye: [3, 1.8, 1], yaw: yawOf(-1, 0.15), pitch: 0.05, preset: 'bench-noon', near: true, shows: 'inside the centre house (ground floor), looking at its west wall with three windows (the sun side), the stairs and the room round it' },
  { name: 'cave', command: 'shot3', eye: [CAVE.foot[0] + CAVE.into[0] * 22, CAVE.axisY - 0.5, CAVE.foot[2] + CAVE.into[1] * 22], yaw: yawOf(-CAVE.into[0], -CAVE.into[1]), pitch: 0.02, preset: 'bench-noon', near: true, shows: 'deep in the dug cave looking out: the tube walls and the bright mouth' },
  { name: 'night-lamps', command: 'shot4', eye: [44, 1.7, STREET_Z], yaw: yawOf(-1, 0), pitch: 0.05, preset: 'bench-night', near: true, shows: 'the same street at night, five warm lamps lighting the house fronts, fences and ground' },
  { name: 'far-view', command: 'shot5', eye: [140, 40, 10], yaw: yawOf(-1, 0.05), pitch: 0.1, preset: 'bench-noon', near: false, shows: 'from over the town’s east edge across the town to the western massif' },
] satisfies LightingCamera[]);

/**
 * The far lamp: a lamp 2 m out from the cave's hillside at its foot (a rock face the far field draws from 230 m),
 * brighter and wider than the street's so its patch shows from there; only placed when a far-lamp camera is named.
 */
export const FAR_CHECK_LAMP = Object.freeze({ name: 'Bench far lamp', position: Object.freeze([CAVE.foot[0] - CAVE.into[0] * 2, CAVE.foot[1] + 2, CAVE.foot[2] - CAVE.into[1] * 2] as const) });
export const FAR_CHECK_LAMP_LIGHT = Object.freeze({ ...BENCH_LAMP_LIGHT, range: 20, intensity: 1 });
/** A camera `out` metres out from the far lamp along the valley (away from the hill), `side` metres across, 20 m over it, looking at it. */
function farLampCamera(name: 'far-lamp-a' | 'far-lamp-b', command: string, side: number): LightingCamera {
  const [lx, ly, lz] = FAR_CHECK_LAMP.position;
  const out = 230;
  const eye: [number, number, number] = [lx - CAVE.into[0] * out + CAVE.into[1] * side, ly + 20, lz - CAVE.into[1] * out - CAVE.into[0] * side];
  const d = Math.hypot(lx - eye[0], lz - eye[2]);
  return { name, command, eye, yaw: yawOf(lx - eye[0], lz - eye[2]), pitch: Math.atan2(eye[1] - ly, d), preset: 'bench-night', near: false, shows: 'at night, a lamp 2 m before the cave hillside, drawn by the far field from 230 m' };
}
/**
 * The reference cameras: one brick house of the town (lot (9, 6): two storeys, x 55–66 m, z −4–4 m, its west gable
 * lit by the noon sun) and its neighbours from the south-west along one bearing at 30, 60, 100 and 150 m, each eye as
 * low as the town lets it see over the houses between to that house's west gable, its ground contact and its brick
 * front (found by a sight-line search over town.ts's houses; the test marches the town's cells), looking at its first
 * storey. Taken on the town as generated: nothing is dug for them.
 */
/**
 * The bench fog bodies (bench data, placed with the bench fog when a camera of theirs runs, taken out first): fog that
 * stands free on the empty lots west of the meadow camera, nothing round it, so its sides and top thin into open air.
 * `edge` is even (its box's fade alone: the fog-edge cameras), on lot (3, 6) (x about −72 … −52 m); `patches` leaves
 * 60 % of its ground clear in 4 m patches (the fog-patchy cameras), 32 × 18 m over lots (2, 6) and (3, 6) (x −84
 * … −52, z −7 … 11): several patches wide, or patches would not show. They overlap, so a run asks for one of them. A
 * body's box stands on its position (its bottom centre); its bottom a metre under the lots' ground so it lies on the
 * grass wherever the ground is. `far` is a wide bank for the far fog's cameras (fog-far-*, fog-handover): 220 × 140 m
 * on the flat and rolling ground south of the town (x −110 … 110, z −300 … −160; the ground there 0 … 7 m), 16 m over
 * its lowest ground, big enough to read from 2 km; a soft bank, not a box: it thins over 14 m toward its sides and
 * its top (a bank of fog thins over tens of metres; a hard box would read as a slab), 30 % of its ground clear in 24 m
 * patches so its top rolls and the ground shows through it.
 */
export const BENCH_FOG_BODIES = Object.freeze({
  edge: Object.freeze({ name: 'Bench fog edge', position: [-62, -1, 1] as const, size: [12, 4, 12] as const, density: 12, fade: 2, patchiness: 0, patchMetres: 8 }),
  patches: Object.freeze({ name: 'Bench fog patches', position: [-68, -1, 2] as const, size: [32, 5, 18] as const, density: 12, fade: 1.5, patchiness: 0.6, patchMetres: 4 }),
  far: Object.freeze({ name: 'Bench fog far', position: [0, -2, -230] as const, size: [220, 18, 140] as const, density: 6, fade: 14, patchiness: 0.3, patchMetres: 24 }),
});

/**
 * The bench's indoor fog (bench-indoor-fog.ts; metres, cells where named): a generated one-storey house on the empty
 * lot (2, 6) west of the room camera's house, its grid's cell 0 at `position` (unturned), a `footprint` of cells with
 * a window and a door in its south wall (an opening's `at`, `width`, `height` and `sill` in cells along that wall);
 * its rooms filled `smokeRows` cells deep with the bench smoke at `smokeDensity`, and the bench mist lying round it
 * as fog bodies (`mists`: each one's bottom centre and size; `mist`: their density and fade) whose middles lie outside
 * the house's box, so by the lattice rule they are the world's mist, outside the box, and the house's smoke inside it.
 */
export const BENCH_INDOOR_FOG = Object.freeze({
  name: 'Bench indoor fog house',
  position: Object.freeze([-84, 0, -4.5] as const),
  footprint: Object.freeze([20, 14] as const),
  window: Object.freeze({ id: 'window', at: 4, width: 4, height: 3, sill: 2 }),
  door: Object.freeze({ id: 'door', at: 13, width: 3, height: 4, sill: 0 }),
  smokeRows: 5,
  smokeDensity: 10,
  // Four bodies round the house's box (x −84 … −73, z −4.5 … 3.5 m: its 0.5 m cells), each middle outside it so each
  // is the world's fog: south and north the lot's whole width, west and east between them. Each runs a fade's width
  // into the box (the window draws the house's grid there) and past its neighbours (the denser wins), so neither the
  // box's side nor a seam between two bodies shows a fade.
  mist: Object.freeze({ density: 5, fade: 1.5 }),
  mists: Object.freeze([
    Object.freeze({ name: 'Bench indoor fog mist south', position: Object.freeze([-78.5, -1, -7.25] as const), size: Object.freeze([26, 3.5, 8.5] as const) }),
    Object.freeze({ name: 'Bench indoor fog mist north', position: Object.freeze([-78.5, -1, 6.25] as const), size: Object.freeze([26, 3.5, 8.5] as const) }),
    Object.freeze({ name: 'Bench indoor fog mist west', position: Object.freeze([-87, -1, -0.5] as const), size: Object.freeze([9, 3.5, 11] as const) }),
    Object.freeze({ name: 'Bench indoor fog mist east', position: Object.freeze([-70, -1, -0.5] as const), size: Object.freeze([9, 3.5, 11] as const) }),
  ]),
});

export const REF_HOUSE = Object.freeze({ min: Object.freeze([55, 0, -4] as const), max: Object.freeze([66, 10.5, 4] as const) });
/** The bearing from the house's middle to the eyes (rad, x toward z: south-west), and the height the cameras look at. */
const REF_BEARING = (-145 * Math.PI) / 180;
const REF_LOOK_Y = 3;
function refCamera(name: 'ref-30m' | 'ref-60m' | 'ref-100m' | 'ref-150m', command: string, d: number, up: number): LightingCamera {
  const mx = (REF_HOUSE.min[0] + REF_HOUSE.max[0]) / 2;
  const mz = (REF_HOUSE.min[2] + REF_HOUSE.max[2]) / 2;
  const eye: [number, number, number] = [mx + d * Math.cos(REF_BEARING), up, mz + d * Math.sin(REF_BEARING)];
  return { name, command, eye, yaw: yawOf(mx - eye[0], mz - eye[2]), pitch: Math.atan2(up - REF_LOOK_Y, d), preset: 'bench-noon', near: true, shows: `at noon, the brick house of lot (9, 6) and its neighbours from ${d} m south-west and ${up} m up: its west gable, its ground contact, its front` };
}
export const REF_CAMERAS: readonly LightingCamera[] = Object.freeze([refCamera('ref-30m', 'shot25', 30, 1.7), refCamera('ref-60m', 'shot26', 60, 8), refCamera('ref-100m', 'shot27', 100, 16), refCamera('ref-150m', 'shot28', 150, 30)]);
const moved = (c: LightingCamera, name: 'far-view-1m' | 'street-noon-1m' | 'street-noon-2m' | 'room-window-2m', command: string, by = 1): LightingCamera => ({ ...c, name, command, eye: [c.eye[0] + by, c.eye[1], c.eye[2]] });
/** The bench fog's lit takes: fog-bank and fog-inside at night, and a second angle of each by day and by night. */
const FOG_LIT_TAKES: readonly LightingCamera[] = (() => {
  const bank = { eye: [-6.5, 6, 14] as const, yaw: yawOf(-12, -13), pitch: Math.atan2(6.5, Math.hypot(12, 13)) };
  const inside = { eye: [-18.5, -3.3, 1] as const, yaw: yawOf(1, 0.2), pitch: -0.5 };
  const bankB = { eye: [-30, 3, -8] as const, yaw: yawOf(11.5, 9.5), pitch: Math.atan2(4, Math.hypot(11.5, 9.5)) };
  const insideB = { eye: [-16.5, -3.3, 2] as const, yaw: yawOf(-1, -0.25), pitch: -0.12 };
  const toward = (eye: readonly [number, number, number], at: readonly [number, number, number]): { eye: readonly [number, number, number]; yaw: number; pitch: number } => ({ eye, yaw: yawOf(at[0] - eye[0], at[2] - eye[2]), pitch: Math.atan2(eye[1] - at[1], Math.hypot(at[0] - eye[0], at[2] - eye[2])) });
  const indoor = toward([-62, 4, -9], [-78, 1.2, -3]);
  const indoorB = toward([-76.25, 1.6, -8.5], [-76.25, 1.1, 1]);
  const take = (name: string, command: string, at: { eye: readonly [number, number, number]; yaw: number; pitch: number }, night: boolean, shows: string, near = true): LightingCamera => ({ name: name as LightShotName, command, eye: [...at.eye] as [number, number, number], yaw: at.yaw, pitch: at.pitch, preset: night ? 'bench-night' : 'bench-noon', near, shows: `${night ? 'at night' : 'at noon'}, ${shows}` });
  return [
    take('fog-bank-night', 'shot59', bank, true, 'the fog bank from fog-bank\'s place: the mist dark under the dim blue ambient, no sun on it'),
    take('fog-inside-night', 'shot60', inside, true, 'from inside the bank as fog-inside: the mist dim, the houses and sky beyond barely seen'),
    take('fog-bank-b', 'shot61', bankB, false, 'the fog bank from 15 m north-west and 3 m up, across the hollow: the mist lit by the sun where it is open, its near side in the rim\'s shade'),
    take('fog-bank-b-night', 'shot62', bankB, true, 'the fog bank from 15 m north-west and 3 m up: the mist dark'),
    take('fog-inside-b', 'shot63', insideB, false, 'from inside the bank looking west at the hollow\'s far side, nearly level: the mist round the eye lit'),
    take('fog-inside-b-night', 'shot64', insideB, true, 'from inside the bank looking west, nearly level: the mist dark'),
    // The bench fog volume (`--fog-volume`) from street-noon's place at night.
    take('volume-night', 'shot65', { eye: [-40, 1.7, STREET_Z], yaw: yawOf(1, 0), pitch: 0.05 }, true, 'the street from street-noon\'s place with the bench fog volume over it and a lamp in it (BENCH_VOLUME_LAMP): the volume dim under the night\'s ambient, lit warm round the lamp'),
    take('volume-night-b', 'shot79', { eye: [-14, 1.7, STREET_Z], yaw: yawOf(-1, 0), pitch: 0.05 }, true, 'the bench fog volume and its lamp from 6 m past its east end, looking west along the street: the volume lit warm round the lamp'),
    // The bench fog bodies (BENCH_FOG_BODIES): the even one's south-east corner from 4 m off at eye height, and its
    // south side from 6 m off and 4 m up, over its top; the patchy one from its south-east corner 5 m up, along its
    // length, and from 28 m south and 14 m up over the empty lot (3, 5), looking north across it.
    take('fog-edge', 'shot66', { eye: [-53, 1.8, 10], yaw: yawOf(-9, -9), pitch: 0.02 }, false, 'a free-standing fog body on an empty lot, its near corner from 4 m off at eye height: its side and top thin into the open air over its outer 2 m, no cell steps, no cards'),
    take('fog-edge-b', 'shot67', { eye: [-62, 4, -11], yaw: yawOf(0, 1), pitch: Math.atan2(3, 12) }, false, 'the same body from 6 m off its south side and 4 m up: its side and top fading into the air, the grass through its thin edge'),
    take('fog-patchy', 'shot68', { eye: [-49, 5, 12], yaw: yawOf(-19, -10), pitch: Math.atan2(5, Math.hypot(19, 10)) }, false, 'a patchy fog body 32 × 18 m (patchiness 0.6: 60 % of its ground clear; 4 m patches) over two empty lots from its south-east corner 5 m up, along its length: separate low banks with clear lanes of grass between them, soft everywhere'),
    // The far bank (BENCH_FOG_BODIES.far, its middle at x 0, z −230): from 300 m south and 40 m over the ground there,
    // and from 300 m south-east; from 2 km east (town-2km's bearing) and 2 km south-east, 500 m up; and the hand-over at
    // the density window's edge: from 20 m off the bank's east end at 6 m, looking west along it (the window's 32 m
    // round the eye drawn by the march, the bank past it by the far fog).
    take('fog-far-300', 'shot70', toward([0, 80, -530], [0, 4, -230]), false, 'the far bank (220 × 140 m, 9 m deep) from 300 m south and 80 m up: a pale low bank lying over the ground south of the town, its top flat, its sides soft, the town behind it, drawn by the far fog (no hole, no boxes)'),
    take('fog-far-300-b', 'shot71', toward([212, 56, -442], [0, 4, -230]), false, 'the far bank from 300 m south-east and 56 m up: its long side and its east end, the ground through its thinner edges'),
    take('fog-far-2km', 'shot72', toward([2000, 600, -230], [0, 4, -230]), false, 'the far bank from 2 km east and 600 m up: a pale streak on the ground south of the town, not gone and not a hard white slab', false),
    take('fog-far-2km-b', 'shot73', toward([1414, 650, -1644], [0, 4, -230]), false, 'the far bank from 2 km south-east and 650 m up: the bank as a pale patch past the hills, its outline the bank\'s', false),
    take('fog-handover', 'shot74', toward([130, 6, -230], [60, 3, -230]), false, 'from 20 m off the far bank\'s east end, 6 m up, looking west along it: the march draws the near 32 m (the density window), the far fog the rest; no seam, gap or brighter band where they meet'),
    // The lamps in the bench fog at night (BENCH_FOG_LAMPS): from 16 m north-east, 2.5 m over the lot, and from 17 m
    // south-west, 3 m up, each looking at the middle between the two lamps; and the lamp in the house (BENCH_HOUSE_LAMP)
    // with the bank west of its wall, from the south-west over the hollow and from the north.
    take('fog-lamp', 'shot75', toward([-7, 2.5, 11], [-18, -2, 1.75]), true, 'two lamps standing in the fog bank\'s mist, from 16 m north-east: each a warm glow in the mist round it, fading with distance, the hollow\'s sides lit through the mist'),
    take('fog-lamp-b', 'shot76', toward([-30, 3, -9], [-18, -2, 1.75]), true, 'the same two lamps in the mist from 17 m south-west: the glows from the other side'),
    take('fog-house-night', 'shot77', toward([-21, 4, -10], [-8, -1.5, 1.5]), true, 'an unshadowed lamp inside the house east of the fog bank: the mist outside the house\'s west wall lit through it (an unshadowed light is not stopped by walls)'),
    take('fog-house-night-b', 'shot78', toward([-13, 5, 15], [-8, -1.5, 1]), true, 'the same lamp in the house from the north over the bank\'s east end: the mist by the wall lit'),
    // The bench's indoor fog (BENCH_INDOOR_FOG, its lamp BENCH_INDOOR_FOG_LAMP) by day and at night: the house from
    // 17 m east-south-east over the mist round it, its window and door in view (a town house stands 7 m south of it);
    // and from 4 m off its door at eye height, looking in through it.
    take('fog-indoor', 'shot80', indoor, false, 'a house standing in pale mist with its room full of a warm orange smoke (the house\'s own grid\'s gas), from 17 m east-south-east: the smoke seen through the window and the door, as dim as the room (its lamp is off by day), the mist round the walls; no pale mist inside, no orange outside'),
    take('fog-indoor-b', 'shot81', indoorB, false, 'the same house from 4 m off its door at eye height, looking in through it: the smoke filling the room past the doorway, the pale mist round the eye'),
    take('fog-indoor-night', 'shot82', indoor, true, 'the house in the mist from fog-indoor\'s place: the smoke lit orange round the lamp inside, seen through the window and the door, the mist outside dark'),
    take('fog-indoor-b-night', 'shot83', indoorB, true, 'from 4 m off the door at night: the lamp-lit orange smoke past the doorway, the mist round the eye dark'),
    take('fog-patchy-b', 'shot69', { eye: [-68, 14, -26], yaw: yawOf(0, 1), pitch: Math.atan2(14, 28) }, false, 'the same patchy body from 28 m south and 14 m up, looking north across it: its banks and the clear lanes between them from above'),
  ];
})();

/** The checks' cameras (LIGHT_CHECK_NAMES): the far lamp from two places 60 m apart, far view and street moved 1 m, street and room moved 2 m (a camera-following store's step), the reference cameras. */
export const LIGHT_CHECK_CAMERAS: readonly LightingCamera[] = Object.freeze([
  farLampCamera('far-lamp-a', 'shot6', 30),
  farLampCamera('far-lamp-b', 'shot7', -30),
  moved(LIGHTING_CAMERAS[4]!, 'far-view-1m', 'shot8'),
  moved(LIGHTING_CAMERAS[0]!, 'street-noon-1m', 'shot9'),
  moved(LIGHTING_CAMERAS[0]!, 'street-noon-2m', 'shot10', 2),
  moved(LIGHTING_CAMERAS[1]!, 'room-window-2m', 'shot11', 2),
  // The lit props' readings (bench-props.ts PROP_READINGS): the cart east of the third street lamp at night, from across
  // the street, and the table by the room camera's window wall at noon, from the room's middle.
  { name: 'props-cart', command: 'shot15', eye: [18, 3.2, -27.2], yaw: yawOf(-5.5, 1.7), pitch: 0.5, preset: 'bench-night', near: true, shows: 'at night, the bench cart beside the third street lamp and the ground east of it in its shade' },
  // Rooms: a house's fronts 60 m away from 40 m up across the street (the light indoors seen through windows past the
  // volume's finer windows); the room camera's house from 18 m over its south side, and the L-shaped room the rooms
  // bench builds (bench-rooms.ts) from 14 m over it, at noon: see-through and cut-away round the bench subject.
  { name: 'house-60m', command: 'shot17', eye: [0, 40, -80], yaw: yawOf(0, 1), pitch: Math.atan2(35, 56), preset: 'bench-noon', near: true, shows: 'at noon, from 40 m up across the street the fronts of the row past it, about 60 m away, and their windows' },
  { name: 'house-above', command: 'shot18', eye: [0, 18, 10], yaw: yawOf(0, -1), pitch: Math.atan2(18, 9), preset: 'bench-noon', near: true, shows: 'at noon, the room camera’s house from 18 m over its south side: its roof, or with cut-away its ground floor round the bench subject' },
  { name: 'lroom-above', command: 'shot19', eye: [37, 38, 0], yaw: yawOf(0, -1), pitch: Math.atan2(13, 11), preset: 'bench-noon', near: true, shows: 'at noon, the floating L-shaped room and the brick-roofed hut in its notch from 14 m over them' },
  // The town's middle from the east at a distance and a fifth of it up again (about 19° down), at noon: what draws a
  // house there (100 m and 150 m: the mesh rings; past them the far field's bricks).
  ...([['town-100m', 'shot20', 100], ['town-150m', 'shot21', 150], ['town-250m', 'shot22', 250], ['town-600m', 'shot23', 600], ['town-2km', 'shot24', 2000]] as const).map(([name, command, d]): LightingCamera => ({ name, command, eye: [d, 4 + d * 0.35, 0], yaw: yawOf(-1, 0), pitch: Math.atan2(d * 0.35, d), preset: 'bench-noon', near: d <= 150, shows: `at noon, the town's middle from ${d} m east and ${Math.round(d * 0.35)} m up: its houses as the ${d <= 150 ? 'mesh rings' : 'far field'} draw them` })),
  ...REF_CAMERAS,
  // The fog bank (FOG_HOLLOW) at noon: from 17 m south-east of the hollow and 6 m up, looking down into it; and from
  // inside it, 1.7 m over its floor and 2.8 m under the fog's top, looking east and up (about 29°) at its rim and the sky:
  // toward the top of the picture a view ray leaves the bank sooner, so the mist thins upward.
  { name: 'fog-bank', command: 'shot29', eye: [-6.5, 6, 14], yaw: yawOf(-12, -13), pitch: Math.atan2(6.5, Math.hypot(12, 13)), preset: 'bench-noon', near: true, shows: 'at noon, a hollow in an empty lot filled with mist to just under its rim, from 17 m off and 6 m up: the bank\'s surface, where it meets the hollow\'s sides, the grass and houses round it' },
  { name: 'fog-inside', command: 'shot30', eye: [-18.5, -3.3, 1], yaw: yawOf(1, 0.2), pitch: -0.5, preset: 'bench-noon', near: true, shows: 'at noon, from inside the same bank, 1.7 m over the hollow\'s floor, looking up at its rim: the houses beyond and the sky through the mist, thinner toward the top of the picture' },
  // The same bank's lit look (takes of their own, not in the picture list): the two cameras above at night, and a second
  // angle of each by day and by night, from 15 m north-west of the hollow and 3 m up looking south-east across it,
  // and from inside looking west, nearly level, at the hollow's far side.
  ...FOG_LIT_TAKES,
  // The bench cover (BENCH_COVER) at noon: the meadow of the empty lots from their south-east corner, the painted road
  // crossing it; and the pond's reed shore from 8.5 m off its middle and 2 m up.
  { name: 'cover-meadow', command: 'shot31', eye: [-51, 2.4, 10], yaw: yawOf(-18, -18), pitch: 0.16, preset: 'bench-noon', near: true, shows: 'at noon, a meadow of grass clumps over three empty lots from 2.4 m up, a gravel road across it with flowers along its verge and pebbles on its shoulder, houses round it; the cover thins to nothing about 40 m off' },
  { name: 'cover-reeds', command: 'shot32', eye: [8.25, 2, -32.75], yaw: yawOf(-6.5, -5.5), pitch: 0.27, preset: 'bench-noon', near: true, shows: 'at noon, a pond from 8.5 m off: reeds standing in the shallow water inside its stone rim, open water in its middle, grass on the lot round it' },
  // The bench stand (bench-stand.ts, lot (5, 6)) at noon: its middle tree and the rock behind it from 6 m south-east
  // and 1.7 m up, and the whole stand from 150 m west and as high (45° down, over the empty lots west of it).
  { name: 'cover-stand-near', command: 'shot33', eye: [-12.5, 1.7, 4], yaw: yawOf(-5, -3.5), pitch: 0.1, preset: 'bench-noon', near: true, shows: 'at noon, stamped test trees and rocks on an empty lot from 6 m off: the models drawn, ground cover round their feet and none in a trunk\'s cells, grass under the crowns' },
  { name: 'cover-stand-far', command: 'shot34', eye: [-124, 106, 1], yaw: yawOf(1, 0), pitch: Math.atan2(106, 106), preset: 'bench-noon', near: true, shows: 'at noon, the same stand from 150 m west, 45° down: past the detail reach its trees and rocks drawn by their cells in their stamp materials\' colours' },
  // The bench water (bench-water.ts) east of the town and the sea's place at the world's west edge: the lake's bowl
  // from 17 m off its south-west shore and 2.5 m up; the river from 4 m over its start, along its course; the fall from
  // beside the slope's steep face, looking up it; the eye 1.5 m under the lake's surface looking up; the eye on the
  // lake's surface looking along it; the lava trench by the reference house at night, from the yard west of it (past
  // the corner of the house south of it) with the bench's lava lamp lighting it; the bay where the valley meets
  // the world's edge from its shore and from 660 m off and 140 m up.
  { name: 'water-lake', command: 'shot35', eye: [165, 2.5, 14], yaw: yawOf(10, -14), pitch: Math.atan2(3, Math.hypot(10, 14)), preset: 'bench-noon', near: true, shows: 'at noon, a lake dug into flat ground, from 17 m off its shore and 2.5 m up: its surface, the shelving shore and the deeper middle' },
  { name: 'water-river', command: 'shot36', eye: [148, 4, -128], yaw: yawOf(14, 43), pitch: Math.atan2(4, Math.hypot(14, 43)), preset: 'bench-noon', near: true, shows: 'at noon, a river spline curving away over flat ground, from 4 m over its start: its water down its bed, the banks' },
  { name: 'water-fall', command: 'shot37', eye: [828, 172, -72], yaw: yawOf(22, 32), pitch: -Math.atan2(7, Math.hypot(22, 32)), preset: 'bench-noon', near: true, shows: 'at noon, a river laid down a steep slope, from beside it looking up the slope: its water stepping down the face' },
  { name: 'water-under', command: 'shot38', eye: [175, -2, 1], yaw: yawOf(1, 0), pitch: -0.45, preset: 'bench-noon', near: true, shows: 'at noon, the eye 1.5 m under the lake\'s surface and 0.8 m over its bed, looking up 25° along the lake: the far bowl\'s side under the water, the surface from below, the shore and sky over it' },
  { name: 'water-line', command: 'shot39', eye: [170, -0.5, 2], yaw: yawOf(1, 0), pitch: 0, preset: 'bench-noon', near: true, shows: 'at noon, the eye at the lake\'s surface looking along it: the waterline across the picture, water below it and the far shore above it' },
  { name: 'lava-night', command: 'shot40', eye: [50, 3.5, -12], yaw: yawOf(11, 4), pitch: Math.atan2(3.25, Math.hypot(11, 4)), preset: 'bench-night', near: true, shows: 'at night, a trench of lava beside the reference house\'s north wall: the lava\'s orange surface, the wall and ground beside it' },
  { name: 'sea-shore', command: 'shot41', eye: [-3960, 28.7, 2650], yaw: yawOf(-130, 90), pitch: Math.atan2(10.7, Math.hypot(130, 90)), preset: 'bench-noon', near: true, shows: 'at noon, from a valley side near the world\'s west edge, looking along the valley floor to where it leaves the world: the place a sea will stand (no sea yet)' },
  { name: 'sea-far', command: 'shot42', eye: [-3500, 160, 2300], yaw: yawOf(-500, 430), pitch: Math.atan2(140, Math.hypot(500, 430)), preset: 'bench-noon', near: false, shows: 'at noon, the world\'s west edge from 660 m off and 140 m up: the valley mouth where a sea will stand (no sea yet), the land round it, the edge' },
  // Natural ground close, where the terrain mesher's look is judged at noon: the rolling hills east of the town from
  // 2.5 m over their slope, looking north along it (the slope rising to the right, the mesh rings behind); the lake's
  // north bank from 2 m off its dug rim, looking south-west along it (water-run only); the cave's mouth from 9 m out
  // and 3 m aside on the hillside below it, the hillside round the mouth and the dug tube's first metres.
  { name: 'hills-close', command: 'shot43', eye: [385, 16, -150], yaw: yawOf(0.25, 1), pitch: 0.1, preset: 'bench-noon', near: true, shows: 'at noon, the rolling hills east of the town from 2.5 m over their slope, looking north along it: the slope\'s shading, the ground rising to the right, near ground into the mesh rings' },
  { name: 'water-bank', command: 'shot44', eye: [178, 1.5, 11], yaw: yawOf(-1, -0.5), pitch: 0.3, preset: 'bench-noon', near: true, shows: 'at noon, the lake\'s north bank from 2 m off its dug rim and 1.5 m up, looking south-west along it: the bank\'s slope into the water, the rim on the flat ground' },
  { name: 'cave-mouth', command: 'shot45', eye: [CAVE.foot[0] - CAVE.into[0] * 9 + CAVE.into[1] * 3, CAVE.foot[1] + 1.5, CAVE.foot[2] - CAVE.into[1] * 9 + CAVE.into[0] * 3], yaw: yawOf(CAVE.into[0] * 9 - CAVE.into[1] * 3, CAVE.into[1] * 9 - CAVE.into[0] * 3), pitch: -0.1, preset: 'bench-noon', near: true, shows: 'at noon, the dug cave\'s mouth from 9 m out and 3 m aside: the hillside round it, the mouth\'s rim and the tube\'s first metres' },
  // Shores close, where the water's reach to its banks is judged at noon: the bench river's east bank from 4.5 m off
  // its middle at its second point (165, -90), looking along it downstream; the pond of lot (6, 4) (BENCH_COVER's,
  // without the cover run's shelf or reeds) from over its water near its middle, down onto its east waterline.
  { name: 'water-river-bank', command: 'shot46', eye: [168.95, 1.5, -92.37], yaw: yawOf(-2.05, 8.07), pitch: Math.atan2(1.8, Math.hypot(2.05, 8.07)), preset: 'bench-noon', near: true, shows: 'at noon, the bench river\'s east bank from 4.5 m off its middle and 1.5 m up, looking downstream along it: where the water meets the bank' },
  { name: 'water-pond', command: 'shot47', eye: [1.75, 1.6, -36.75], yaw: yawOf(3.9, -2.5), pitch: Math.atan2(1.7, Math.hypot(3.9, 2.5)), preset: 'bench-noon', near: true, shows: 'at noon, a town pond from over its water near its middle, 1.6 m up, down onto its east waterline under the stone rim' },
  { name: 'static-props', command: 'shot48', eye: [-12.5, 1.9, 6.5], yaw: yawOf(-4, -3.5), pitch: 0.12, preset: 'bench-noon', near: true, shows: 'at noon, a market stall and a crate stack made Static (stamped) on an empty lot from 5 m off: each a model of several parts in one textured project material, drawn merged by static batching' },
  // The many-sets bench world (`run.mjs many-sets world`, project bench-sets-4095, world `sets`): pillars of 4,095
  // materials 16 m apart round the origin; never the town.
  // The town's roofs glowing (bench-far-glow.ts: a record edit, no voxel written), at night from L16's place (250 m
  // east, 92 m up), where the far bricks begin: every house as the far field draws it, its roof's glow drawn unlit.
  // Nearer than L17: at night only the glow shows, and from 600 m the roofs fill too little of the frame to count.
  { name: 'glow-far', command: 'shot52', eye: [250, 4 + 250 * 0.35, 0], yaw: yawOf(-1, 0), pitch: Math.atan2(250 * 0.35, 250), preset: 'bench-night', near: false, shows: 'at night, the town\'s middle from 250 m east and 88 m up with its roof tile glowing a warm orange: the roofs as the far field draws them glowing over the dark houses and ground, not flat dark colour' },
  // The bench card kit (bench-card-kit.ts): the kit's pink bloom cards grown on the empty lots' grass, kept out of an
  // 8 × 7 m box west of the meadow camera (x −63 … −55, z 1.5 … 8.5), from 2.2 m up south-east of it.
  { name: 'cards-box', command: 'shot53', eye: [-50, 2.2, 13], yaw: yawOf(-9, -8), pitch: 0.2, preset: 'bench-noon', near: true, shows: 'at noon, pink card clumps over an empty lot from 2.2 m up, a rectangle of bare grass among them where an area box keeps them out; only the kit\'s pink bloom piece grows, never its green or yellow cards' },
  { name: 'fires-night', command: 'shot51', eye: [-12.5, 1.9, 6.5], yaw: yawOf(-4, -3.5), pitch: 0.12, preset: 'bench-night', near: true, shows: 'at night, three bench fires on an empty lot from 5 m off: flames drawn from a flipbook texture only the build\'s catalog lists (soft teardrops rising and fading, never white squares), their flicker lighting the ground' },
  { name: 'sets-near', command: 'shot49', eye: [8, 1.8, 40], yaw: yawOf(0, -1), pitch: 0.05, preset: 'bench-noon', near: true, shows: 'the many-sets bench world at noon from among its pillars: every pillar its own material, each textured (its texture or, past a full pool, its mean colour; never white)' },
  { name: 'sets-200m', command: 'shot50', eye: [0, 70, 200], yaw: yawOf(0, -1), pitch: Math.atan2(70, 200), preset: 'bench-noon', near: true, shows: 'the many-sets bench world from 200 m south and 70 m up: the pillar grid, near ones textured, farther ones in their mean colours' },
  { name: 'props-table', command: 'shot16', eye: [0.5, 1.9, 3.5], yaw: yawOf(-3.9, -2.7), pitch: 0.3, preset: 'bench-noon', near: true, shows: 'at noon, the bench table under the room camera’s window wall and the floor under it' },
  ...FOREST_CAMERAS,
  ...HANDOVER_CAMERAS,
]);

/**
 * The many-lamps scene's cameras, at night: along the street in front of the room camera's house (its lamps on the
 * fronts' side 2.25 m in from the lot line at z −8, on the backs' side 1.25 m out), inside that house's ground floor
 * looking at its west wall with its room lamp 3 m ahead, and from 45 m up south-east of the town's middle down over it.
 */
export const MANY_LAMP_CAMERAS: readonly LightingCamera[] = Object.freeze([
  { name: 'lamps-street', command: 'shot12', eye: [-36, 1.7, -6.5], yaw: yawOf(1, 0), pitch: 0.05, preset: 'bench-night', near: true, shows: 'a street at night lit by many lamps: street lamps both sides, spots under the eaves, panels over the doors, fence lines, glowing strips' },
  { name: 'lamps-room', command: 'shot13', eye: [3, 1.8, 1], yaw: yawOf(-1, 0.15), pitch: 0.05, preset: 'bench-night', near: true, shows: 'the room camera’s room at night, lit by its room lamp (3 m ahead, 2.25 m up) and what comes in through its windows' },
  { name: 'lamps-high', command: 'shot14', eye: [70, 45, 50], yaw: yawOf(-70, -56), pitch: Math.atan2(45, Math.hypot(70, 56)), preset: 'bench-night', near: true, shows: 'from 45 m up over the town at night: the lamps of many streets and houses' },
] satisfies LightingCamera[]);

/** Runtime edits for the edit-to-screen time: a 1 m ball dug in the street in front of the street camera, each its own command. */
export const EDIT_DIGS: ReadonlyArray<{ readonly command: string; readonly center: readonly [number, number, number] }> = Object.freeze(
  [0, 1, 2].map((i) => Object.freeze({ command: `dig${i + 1}`, center: Object.freeze([-30 + 3 * i, 0, STREET_Z] as const) })),
);
export const EDIT_DIG_RADIUS_M = 1;

/**
 * A wall the cache's edit timing builds at night between the third street lamp ({@link BENCH_LAMPS}, 3 m up at
 * x 8, z −25.5) and the house fronts of row 5 behind it (their faces at z −24): 4 m wide, 5 m tall and a cell
 * thick, 0.5 m in front of the fronts, so the fronts' lamp-lit patch round x 8 goes dark; dug again after.
 */
export const LAMP_WALL = Object.freeze({ min: Object.freeze([6, 0, -25] as const), max: Object.freeze([10, 5, -24.5] as const) });
/** The debug commands that build and dig the lamp wall, and the camera it is timed from. */
export const LAMP_WALL_COMMANDS = Object.freeze({ build: 'lamp_wall', dig: 'lamp_unwall', camera: 'night-lamps' as LightShotName });

/** A clear physical sky (no clouds: they drift, so two runs' skies would differ). */
const CLEAR_SKY = Object.freeze({ mode: 'procedural', environmentIntensity: 0.1, cloudCoverage: 0 });

/**
 * The looks: noon (the scene's sun high from the south-west, lamps off) and night (no sun, dim blue ambient, lamps on),
 * and the moving sun's day (day-cycle.ts: noon's look with the key light along a day's arc).
 */
export const LIGHTING_PRESETS = Object.freeze([
  {
    presetId: 'bench-noon',
    name: 'Bench noon',
    sky: CLEAR_SKY,
    lights: [
      { type: 'directional', color: '#ffffff', intensity: 1.2, direction: [0.4, -1, -0.3] },
      { type: 'ambient', color: '#8090a8', intensity: 0.6 },
      { type: 'point', intensity: 0 },
    ],
  },
  {
    presetId: 'bench-night',
    name: 'Bench night',
    sky: CLEAR_SKY,
    lights: [
      // The sun under the horizon (the physical sky follows the key light) and off.
      { type: 'directional', color: '#8899ff', intensity: 0, direction: [0.4, 0.3, -0.3] },
      { type: 'ambient', color: '#405070', intensity: 0.08 },
      { type: 'point', intensity: BENCH_LAMP_NIGHT_CD },
    ],
  },
  ...dayPresets(CLEAR_SKY),
]);

/** The debug command that moves the bench camera: its `at` argument is a camera's `command` name. */
export const SHOT_COMMAND = 'shot';

/** The call that puts the bench camera at `cam` (a `PlayGame.debug` call's name and arguments). */
/** The flight's debug commands (\`--fly\`): started with its speed and length, and stopped (the camera back at its eye). */
export const FLY_COMMANDS = Object.freeze({ start: 'bench_fly', stop: 'bench_fly_stop' });
/** The simulation's steps a second (the fixed step the camera's behaviour counts). */
const FLY_STEPS_A_SECOND = 120;

export const shotCall = (cam: { readonly command: string }): readonly [string, { readonly at: string }] => [SHOT_COMMAND, { at: cam.command }];

/**
 * The camera's behaviour: the shot command puts the camera at its pose and its look on at once, every step
 * after holds it there; each dig command digs its ball through `ctx.voxels` (a runtime edit: never written to
 * the world's files).
 */
export function lightShotsSource(cameras: readonly LightingCamera[] = [...LIGHTING_CAMERAS, ...LIGHT_CHECK_CAMERAS, ...MANY_LAMP_CAMERAS], extras: ReadonlyArray<{ head: string; intent: string }> = [], glowMask = true): string {
  return `
${extras.map((e) => e.head).join('\n')}
const SHOTS = ${JSON.stringify(cameras.map((c) => ({ command: c.command, eye: c.eye, yaw: c.yaw, pitch: c.pitch, preset: c.preset })))};
const DIGS = ${JSON.stringify(EDIT_DIGS)};
const LAMP = ${JSON.stringify(BENCH_LAMPS[2]!.position)};
const LAMP_WALL = ${JSON.stringify(LAMP_WALL)};
const LAVA = ${BENCH_GLOW_MATERIALS[0]!.voxel.id};
const CRYSTAL = ${BENCH_GLOW_MATERIALS[1]!.voxel.id};
const LAVA_MASKED = ${glowMask ? LAVA_MASKED_ID : 0};
const GROUND_CM_OFFSET = ${GLOW_GROUND_CM_OFFSET};
const quat = (yaw: number, pitch: number) => { const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2), cp = Math.cos(-pitch / 2), sp = Math.sin(-pitch / 2); return [cy * sp, sy * cp, -sy * sp, cy * cp]; };
export default {
  prepare() { return {}; },
  instantiate() { return { at: 0, wallDug: -1, wasEnclosed: 0, strip: null, stripWas: 0 }; },
  step(s: any, ctx: any) {
    if (ctx.phase === 'intent') {
      // One command for every camera, the camera its argument: a command a camera would pass the game's limit of
      // declared commands, and the commands declared after them (the digs, the walls) would not exist.
      for (const call of ctx.debug.command('${SHOT_COMMAND}', { args: [{ name: 'at', type: 'string' }] })) {
        const i = SHOTS.findIndex((shot: any) => shot.command === call.at);
        if (i >= 0) { s.at = i; ctx.environment?.set(SHOTS[i].preset); }
        else ctx.game.add('shot_unknown', 1);
      }
      // The open region at the camera's eye, each step (gauges: a counter set to the value).
      const v = ctx.voxels;
      const put = (n: string, x: number) => ctx.game.add(n, x - ctx.game.counter(n));
      const eye = SHOTS[s.at].eye;
      const r = v?.regionAt(eye[0], eye[1], eye[2]) ?? null;
      put('region_known', r === null ? 0 : 1); put('region_enclosed', r?.enclosed ? 1 : 0); put('region_volume', r === null ? 0 : Math.round(r.volume));
      put('region_sky', r?.sky ? 1 : 0); put('region_portals', r?.portals ?? 0); put('region_id', r?.id ?? 0);
      ${extras.map((e) => e.intent).join('\n')}
      // A hole dug through the wall the camera looks at (found by a ray): the steps until the eye's region changes.
      for (const _ of ctx.debug.command('region_dig')) {
        const yaw = SHOTS[s.at].yaw;
        const hit = v?.raycast(eye, [-Math.sin(yaw), 0, -Math.cos(yaw)], 30) ?? null;
        const d = hit === null ? undefined : v.dig({ center: hit.at, radius: 1 });
        s.wallDug = d !== undefined && d.ok ? ctx.stepIndex : -1;
        s.wasEnclosed = r?.enclosed ? 1 : 0;
        ctx.game.add(s.wallDug >= 0 ? 'region_dug' : 'region_dig_refused', 1);
      }
      if (s.wallDug >= 0 && (r === null || (r.enclosed ? 1 : 0) !== s.wasEnclosed)) { put('region_edit_steps', ctx.stepIndex - s.wallDug); s.wallDug = -1; }
      // The lamp wall: built of the house front's own voxel (a ray from the lamp toward it), else the ground's under the lamp.
      for (const _ of ctx.debug.command('${LAMP_WALL_COMMANDS.build}')) {
        const rec = v?.raycast(LAMP, [0, 0, 1], 8)?.voxel ?? v?.raycast(LAMP, [0, -1, 0], 8)?.voxel ?? null;
        const ok = rec !== null && v.set(LAMP_WALL, { material: rec.material, role: rec.role }).ok;
        ctx.game.add(ok ? 'lamp_walls' : rec === null ? 'lamp_wall_nohit' : 'lamp_wall_refused', 1);
      }
      for (const _ of ctx.debug.command('${LAMP_WALL_COMMANDS.dig}')) ctx.game.add(v?.dig(LAMP_WALL).ok ? 'lamp_unwalls' : 'lamp_wall_refused', 1);
      // The glow scene (--glow): found by rays, painted with the bench's glowing materials; each part counted.
      for (const _ of ctx.debug.command('${GLOW_COMMANDS.night}')) {
        const g = v?.raycast([40, 6, -28.25], [0, -1, 0], 12) ?? null;
        if (g !== null && g.voxel !== null) {
          const gy = g.point[1];
          s.strip = { min: [37, gy - 0.5, -28.5], max: [43, gy, -28] };
          s.stripWas = g.voxel.material;
          if (v.paint(s.strip, { material: LAVA }).ok) ctx.game.add('glow_strip', 1);
          // The masked lava beside it, 0.5 m to the street's left (a world without that material refuses it: not counted).
          if (LAVA_MASKED > 0 && v.paint({ min: [37, gy - 0.5, -27.5], max: [43, gy, -27] }, { material: LAVA_MASKED }).ok) ctx.game.add('glow_masked_strip', 1);
          ctx.game.add('glow_ground_cm', GROUND_CM_OFFSET + Math.round(gy * 100));
          for (const z of [-28.75, -29.25, -29.75, -30.25, -30.75, -31.25]) {
            const h = v.raycast([40.25, gy + 3, z], [0, -1, 0], 6);
            if (h === null || h.voxel === null || h.point[1] < gy + 0.6) continue;
            if (v.set({ at: [h.at[0], h.at[1] + 0.5, h.at[2]] }, { material: CRYSTAL, role: h.voxel.role }).ok) ctx.game.add('glow_block', 1);
            break;
          }
          for (const x of [36, 30, 24]) {
            const p = v.raycast([x, gy + 2, -28], [0, 0, -1], 10);
            if (p === null || p.voxel === null || p.normal[2] !== 1) continue;
            if (v.paint({ min: [x - 1, gy + 1, p.at[2] - 0.25], max: [x + 1, gy + 3, p.at[2] + 0.25] }, { material: CRYSTAL }).ok) ctx.game.add('glow_panel', 1);
            break;
          }
        }
        ctx.game.add('glow_night', 1);
      }
      for (const _ of ctx.debug.command('${GLOW_COMMANDS.room}')) {
        const room = SHOTS[1].eye;
        const floor = v?.raycast(room, [0, -1, 0], 4) ?? null;
        // The wall at the floor's height (the eye's height looks out of a window).
        const wall = floor === null ? null : v.raycast([room[0], floor.point[1] + 0.25, room[2]], [-1, 0, 0], 12);
        if (wall !== null && floor !== null && v.paint({ min: [wall.at[0] + 0.25, floor.point[1] - 0.5, room[2] - 3], max: [wall.at[0] + 0.75, floor.point[1], room[2] + 3] }, { material: LAVA }).ok) ctx.game.add('glow_room_strip', 1);
        // The masked lava 1 m into the room from it, along it.
        if (LAVA_MASKED > 0 && wall !== null && floor !== null && v.paint({ min: [wall.at[0] + 1.25, floor.point[1] - 0.5, room[2] - 3], max: [wall.at[0] + 1.75, floor.point[1], room[2] + 3] }, { material: LAVA_MASKED }).ok) ctx.game.add('glow_room_masked_strip', 1);
        ctx.game.add('glow_room', 1);
      }
      for (const _ of ctx.debug.command('${GLOW_COMMANDS.stripOff}')) ctx.game.add(s.strip !== null && v.paint(s.strip, { material: s.stripWas }).ok ? 'glow_strip_offs' : 'glow_refused', 1);
      for (const _ of ctx.debug.command('${GLOW_COMMANDS.stripOn}')) ctx.game.add(s.strip !== null && v.paint(s.strip, { material: LAVA }).ok ? 'glow_strip_ons' : 'glow_refused', 1);
      // A flight (--fly): from the camera's eye along where it looks, out and back over \`length\` m at \`speed\` m/s.
      for (const call of ctx.debug.command('${FLY_COMMANDS.start}', { args: [{ name: 'speed', type: 'string' }, { name: 'length', type: 'string' }] })) { s.fly = { from: ctx.stepIndex, speed: Number(call.speed), length: Number(call.length) }; ctx.game.add('fly_started', 1); }
      for (const _ of ctx.debug.command('${FLY_COMMANDS.stop}')) s.fly = null;
      for (const d of DIGS) for (const _ of ctx.debug.command(d.command)) {
        const r = ctx.voxels?.dig({ center: d.center, radius: ${EDIT_DIG_RADIUS_M} });
        ctx.game.add('light_digs', 1);
        if (r === undefined || !r.ok) ctx.game.add('light_dig_refused', 1);
      }
      return;
    }
    if (ctx.phase !== 'transform') return;
    const shot = SHOTS[s.at];
    let d = 0;
    if (s.fly) {
      const run = (((ctx.stepIndex - s.fly.from) / ${FLY_STEPS_A_SECOND}) * s.fly.speed) % (2 * s.fly.length);
      d = run <= s.fly.length ? run : 2 * s.fly.length - run;
    }
    ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: shot.eye[0] - Math.sin(shot.yaw) * d, y: shot.eye[1], z: shot.eye[2] - Math.cos(shot.yaw) * d }, quaternion: quat(shot.yaw, shot.pitch) });
  },
  dispose() {},
};
`;
}

/**
 * One way of a light-shots run: its name (its pictures' folder), the quality level Play draws at and more of its query;
 * `impostorSize`: the bench forest's species drawn with that impostor size in this way (absent: the run's).
 */
export interface LightShotsWay {
  readonly name: string;
  readonly quality: 'low' | 'medium' | 'high';
  readonly query: string;
  readonly impostorSize?: number;
}

/** The bench forest's impostor size as an option gives it, refused outside the dressing format's bounds. */
function forestImpostorSize(what: string, v: string): number {
  const n = Number(v);
  const L = SCATTER_LIMITS.impostorSize;
  if (v === '' || !Number.isFinite(n) || n < L.min || n > L.max) throw new Error(`${what}: the forest's impostorSize, a share of the view's height in [${L.min}, ${L.max}], not ${v}`);
  return n;
}

/**
 * `--ways`'s list: `name@quality`, the forest's impostor size (`+impostorSize=S`, a dressing change made before that
 * way's Play), and more of the page's query after it (starting with `&`), `;` between ways.
 */
export function parseLightShotsWays(v: string): LightShotsWay[] {
  const out = v.split(';').filter((x) => x !== '').map((w) => {
    const m = /^([a-z0-9][a-z0-9-]*)@(low|medium|high)(?:\+impostorSize=([^&;]*))?(&.*)?$/.exec(w);
    if (m === null) throw new Error(`--ways: name@quality, +impostorSize=S if the forest's differs, then more of the page's query (e.g. b-low@low&propCells=level0, i-low@low+impostorSize=0.12), not ${w}`);
    return { name: m[1]!, quality: m[2] as LightShotsWay['quality'], query: m[4] ?? '', ...(m[3] !== undefined ? { impostorSize: forestImpostorSize(`--ways ${m[1]!}`, m[3]) } : {}) };
  });
  if (out.length === 0) throw new Error('--ways: at least one way');
  if (new Set(out.map((w) => w.name)).size !== out.length) throw new Error(`--ways: each way named once (${v})`);
  return out;
}

export interface LightShotsOptions {
  readonly origin: string;
  readonly tokenFile: string | null;
  readonly project: string;
  readonly world: string;
  readonly quality: 'low' | 'medium' | 'high';
  readonly out: string | null;
  /** More of the editor page's query (Play is passed its flags): how a later item picks a lighting arrangement. */
  readonly query: string;
  /**
   * `--ways LIST`: the shots taken once a way, each its own Play with its own quality level and query, all in one
   * placing of the bench data (`name@quality&query;…`; pictures in `<out>/<name>/`); null: one way, `--quality` and `--query`.
   */
  readonly ways: readonly LightShotsWay[] | null;
  readonly only: readonly LightShotName[];
  /** Seconds the counts must hold still, and the most a camera waits for that. */
  readonly holdS: number;
  readonly timeoutS: number;
  /** Runtime digs timed to the screen after the shots (0: none). */
  readonly edits: number;
  /** `--gpu`: the page's GPU measurement at each camera (ms per pass category), with its interleaved repeats. */
  readonly gpu: boolean;
  readonly gpuRepeats: number;
  /** `--gpu-only LIST`: only these categories (default every one present). */
  readonly gpuOnly: readonly string[] | null;
  /** `--gpu-by ring`: the measurement reads the draw rings apart instead of the categories (default `category`). */
  readonly gpuBy: 'category' | 'ring';
  /** `--gpu-at LIST`: the GPU measurement at these cameras only (null: at every camera shot). */
  readonly gpuAt: readonly string[] | null;
  /** `--gpu-stale`: a second GPU measurement at each camera while the light volume has work (every brick kept stale). */
  readonly gpuStale: boolean;
  /** `--cache-edits`: the lighting store's edit → light times (a window dug at the room camera; a wall built and dug between a lamp and the fronts at night). */
  readonly cacheEdits: boolean;
  /** `--arrival-shots`: pictures 2 s and 10 s after each camera's move, before anything settles (what a player sees meanwhile). */
  readonly arrivalShots: boolean;
  /** `--light-out`: the light volume's light taken out of the scene's lights before the GPU measurement (what its node costs the lit programs). */
  readonly lightOut: boolean;
  /** The store set on the page after it loads, with the texture-unit guard's record kept in each shot; null: none. */
  readonly textureUnits: 'off' | 'volume' | null;
  /** `--extra-lamps N`: N more point lamps over the night camera's window ({@link benchExtraLamps}; 0: none). */
  readonly extraLamps: number;
  /** `--forest-seed N`, `--forest-density D`: the bench forest's (bench-forest.ts) seed and trees a m², with a forest camera (null: its own). */
  readonly forestSeed: number | null;
  readonly forestDensity: number | null;
  /** `--forest-impostor-size S`: the bench forest's species' `impostorSize` (null: none, the model all the way; a way's own wins). */
  readonly forestImpostorSize: number | null;
  /** `--forest-tree kit|tall`: the bench forest's tree, the Basic Kit's small one (default) or the bench's 20 m one. */
  readonly forestTree: 'kit' | 'tall';
  /**
   * `--bench-world forest|cover|water`: the project (`--project`) is that cached bench world (bench-world.ts), which
   * holds the bench already: it is not placed and not undone, and its facts are the world's record. Its bench's own
   * options (the forest's seed, density, impostor size and tree) are refused: the world holds the defaults.
   */
  readonly benchWorld: 'forest' | 'cover' | 'water' | null;
  /** `--light-types`: the spot and the area light of {@link BENCH_LIGHT_TYPES} placed too. */
  readonly lightTypes: boolean;
  /** `--fog-volume`: {@link BENCH_FOG_VOLUME} placed too. */
  readonly fogVolume: boolean;
  /** `--glow`: the glowing materials of {@link BENCH_GLOW_MATERIALS} made and painted ({@link GLOW_COMMANDS}) once Play runs. */
  readonly glow: boolean;
  /** With `--glow`: the masked lava ({@link benchMaskedLava}) too (`--no-glow-mask`: not made nor painted, the glow scene as before it). */
  readonly glowMask: boolean;
  readonly freshCells: boolean;
  /** `--arrival-at LIST`: with `--arrival-shots`, the seconds after each move its pictures are taken at (default 2, 10). */
  readonly arrivalAt: readonly number[];
  /** `--auto-exposure`: the camera adapts its exposure (as a game runs it) instead of the look's fixed exposure. */
  readonly autoExposure: boolean;
  /** `--reference FILE`: at each camera, the light volume's room cells against the CPU reference's variants in FILE (JSON `{ variants }`); null: none. */
  readonly reference: string | null;
  /** `--day slow|fast`: after the shots, the sun moving (day-cycle.ts) at the cameras of `dayAt`, for `dayForS`, with `dayReference`'s variants; null: none. */
  readonly day: 'slow' | 'fast' | null;
  readonly dayAt: readonly LightShotName[];
  readonly dayForS: number;
  readonly dayReference: string | null;
  /** \`--fly M/S\`: after the shots, the camera flown out and back along its view from each camera of \`flyAt\` for \`flyForS\` (\`--fly-length\` m each way); null: none. */
  readonly fly: number | null;
  readonly flyAt: readonly LightShotName[];
  readonly flyForS: number;
  readonly flyLengthM: number;
  /** `--refine-wait S`: at the first camera, after it settles, up to S s for the light volume to have refined every brick (Play start → fully refined); 0: none. */
  readonly refineWaitS: number;
  /**
   * `--ready-trace`: from Play's start at the first camera of `--only`, every quarter second until the scene is ready, the
   * page's near count is still and the light volume has settled (or 120 s): `ctx.scenes.ready` (the camera's behaviour
   * counts it), the page's drawn near chunks and far nodes, and the volume's progress; what a loading screen waits for
   * against what the player then sees.
   */
  readonly readyTrace: boolean;
  readonly viewport: { readonly width: number; readonly height: number };
}

/** The bench's options from its arguments (throws on a bad one, naming it). */
export function parseLightShotsArgs(argv: readonly string[]): LightShotsOptions {
  const arg = (name: string): string | null => {
    const i = argv.indexOf(`--${name}`);
    if (i < 0) return null;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`--${name} needs a value`);
    return v;
  };
  const num = (name: string, fallback: number, min: number, max: number): number => {
    const v = arg(name);
    if (v === null) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max) throw new Error(`--${name}: a number in [${min}, ${max}], not ${v}`);
    return n;
  };
  const quality = arg('quality') ?? 'low';
  if (quality !== 'low' && quality !== 'medium' && quality !== 'high') throw new Error(`--quality: low, medium or high, not ${quality}`);
  const only = (arg('only') ?? LIGHT_SHOT_NAMES.join(',')).split(',').filter((s) => s !== '');
  const names: readonly string[] = [...LIGHT_SHOT_NAMES, ...LIGHT_CHECK_NAMES, ...MANY_LAMP_SHOT_NAMES];
  for (const n of only) if (!names.includes(n)) throw new Error(`--only: names among ${names.join(', ')}, not ${n}`);
  const day = arg('day');
  if (day !== null && day !== 'slow' && day !== 'fast') throw new Error(`--day: slow or fast, not ${day}`);
  const dayAt = (arg('day-at') ?? 'street-noon').split(',').filter((x) => x !== '');
  for (const n of dayAt) if (!names.includes(n)) throw new Error(`--day-at: names among ${names.join(', ')}, not ${n}`);
  const flyAt = (arg('fly-at') ?? 'forest-300m').split(',').filter((x) => x !== '');
  for (const n of flyAt) if (!names.includes(n)) throw new Error(`--fly-at: names among ${names.join(', ')}, not ${n}`);
  const query = arg('query') ?? '';
  if (query !== '' && !query.startsWith('&')) throw new Error(`--query: more of the page's query, starting with & (e.g. &voxelShadows=off), not ${query}`);
  const vp = arg('viewport') ?? '1280x720';
  const m = /^(\d+)x(\d+)$/.exec(vp);
  if (m === null) throw new Error(`--viewport: WxH, not ${vp}`);
  return {
    origin: arg('origin') ?? 'http://127.0.0.1:4180',
    tokenFile: arg('token-file'),
    project: arg('project') ?? 'voxel-slice',
    world: arg('world') ?? 'far',
    quality,
    out: arg('out'),
    query,
    ways: arg('ways') === null ? null : parseLightShotsWays(arg('ways')!),
    only: only as LightShotName[],
    holdS: num('hold', 3, 0.5, 30),
    timeoutS: num('timeout', 180, 10, 900),
    edits: num('edits', EDIT_DIGS.length, 0, EDIT_DIGS.length),
    gpu: argv.includes('--gpu'),
    gpuRepeats: num('gpu-repeats', 5, 3, 15),
    gpuOnly: arg('gpu-only')?.split(',').filter((x) => x !== '') ?? null,
    gpuBy: arg('gpu-by') === 'ring' ? 'ring' : 'category',
    gpuAt: arg('gpu-at')?.split(',').filter((x) => x !== '') ?? null,
    gpuStale: argv.includes('--gpu-stale'),
    cacheEdits: argv.includes('--cache-edits'),
    arrivalShots: argv.includes('--arrival-shots'),
    lightOut: argv.includes('--light-out'),
    textureUnits: ((v) => {
      if (v === null) return null;
      if (!['off', 'volume'].includes(v)) throw new Error(`--texture-units: off or volume, not ${v}`);
      return v as LightShotsOptions['textureUnits'];
    })(arg('texture-units')),
    extraLamps: num('extra-lamps', 0, 0, 4096),
    forestSeed: arg('forest-seed') === null ? null : num('forest-seed', 0, 0, 2 ** 31),
    forestDensity: arg('forest-density') === null ? null : num('forest-density', 0, 1e-6, 10),
    forestImpostorSize: arg('forest-impostor-size') === null ? null : forestImpostorSize('--forest-impostor-size', arg('forest-impostor-size')!),
    forestTree: arg('forest-tree') === 'tall' ? 'tall' : 'kit',
    benchWorld: ((v) => {
      if (v === null) return null;
      if (!['forest', 'cover', 'water'].includes(v)) throw new Error(`--bench-world: forest, cover or water, not ${v}`);
      if (v === 'forest' && ['forest-seed', 'forest-density', 'forest-impostor-size', 'forest-tree'].some((o) => arg(o) !== null)) throw new Error('--bench-world forest holds the default forest: its options are refused');
      return v as 'forest' | 'cover' | 'water';
    })(arg('bench-world')),
    lightTypes: argv.includes('--light-types'),
    fogVolume: argv.includes('--fog-volume'),
    glow: argv.includes('--glow'),
    glowMask: !argv.includes('--no-glow-mask'),
    freshCells: argv.includes('--fresh-cells'),
    arrivalAt: (arg('arrival-at') ?? '2,10').split(',').map((x) => {
      const n = Number(x);
      if (!Number.isFinite(n) || n <= 0 || n > 600) throw new Error(`--arrival-at: seconds in (0, 600], not ${x}`);
      return n;
    }),
    autoExposure: argv.includes('--auto-exposure'),
    reference: arg('reference'),
    day,
    dayAt: dayAt as LightShotName[],
    dayForS: num('day-for', 90, 10, 600),
    dayReference: arg('day-reference'),
    fly: arg('fly') === null ? null : num('fly', 40, 1, 300),
    flyAt: flyAt as LightShotName[],
    flyForS: num('fly-for', 30, 5, 600),
    flyLengthM: num('fly-length', 600, 10, 4000),
    refineWaitS: num('refine-wait', 0, 0, 600),
    readyTrace: argv.includes('--ready-trace'),
    viewport: { width: Number(m[1]), height: Number(m[2]) },
  };
}

/** Pixels that differ by more than this (of 255, in any channel) count as changed. */
export const CHANGED_PIXEL_DELTA = 16;
/** The share of the picture that must change when the voxel draws are hidden for it to count as showing voxels. */
export const VOXEL_SHARE_MIN = 0.05;

/** A decoded picture (tests/e2e/png.ts's `Image`). */
export interface Picture {
  readonly width: number;
  readonly height: number;
  pixel(x: number, y: number): readonly [number, number, number, number] | [number, number, number, number];
}

/** The share of pixels of two pictures of one size that differ by more than {@link CHANGED_PIXEL_DELTA} in any colour channel. */
export function changedShare(a: Picture, b: Picture): number {
  if (a.width !== b.width || a.height !== b.height || a.width * a.height === 0) throw new Error('changedShare: pictures of different sizes');
  let n = 0;
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
    const p = a.pixel(x, y), q = b.pixel(x, y);
    if (Math.abs(p[0] - q[0]) > CHANGED_PIXEL_DELTA || Math.abs(p[1] - q[1]) > CHANGED_PIXEL_DELTA || Math.abs(p[2] - q[2]) > CHANGED_PIXEL_DELTA) n++;
  }
  return n / (a.width * a.height);
}

/** A light volume cell as the page reads it back, with its place (level-0 cell). */
export interface BenchVolumeCell {
  readonly cell: readonly number[];
  readonly faces: readonly (readonly number[] | null)[];
}

const cellLum = (c: readonly number[]): number => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;

/**
 * How blotchy the volume's light is: over every face of every cell holding light, and each of its four neighbours along
 * that face's surface holding light on the same face, the difference of their brightness over their mean (pairs whose
 * mean is under `floor` left out: black and near black say nothing); the mean of those, and how many pairs.
 */
export function cellBlotch(cells: readonly BenchVolumeCell[], floor = 1e-3): { mean: number; pairs: number } {
  const at = new Map<string, BenchVolumeCell>();
  for (const c of cells) at.set(c.cell.join(','), c);
  let sum = 0;
  let pairs = 0;
  for (const c of cells) for (let f = 0; f < 6; f++) {
    const a = c.faces[f];
    if (a === null || a === undefined) continue;
    const axis = f >> 1;
    // Each pair once: the neighbour a step up the two axes across the face's.
    for (const t of [(axis + 1) % 3, (axis + 2) % 3]) {
      const n = [...c.cell];
      n[t]! += 1;
      const b = at.get(n.join(','))?.faces[f];
      if (b === null || b === undefined) continue;
      const la = cellLum(a);
      const lb = cellLum(b);
      const m = (la + lb) / 2;
      if (m < floor) continue;
      sum += Math.abs(la - lb) / m;
      pairs++;
    }
  }
  return { mean: pairs === 0 ? 0 : sum / pairs, pairs };
}

/** A box filter of a luminance image (radius `r` px, clamped at the edges), by running sums. */
function boxBlur(l: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let s = 0;
    for (let x = -r; x <= r; x++) s += l[y * w + Math.min(w - 1, Math.max(0, x))]!;
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = s / (2 * r + 1);
      s += l[y * w + Math.min(w - 1, x + r + 1)]! - l[y * w + Math.max(0, x - r)]!;
    }
  }
  for (let x = 0; x < w; x++) {
    let s = 0;
    for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]!;
    for (let y = 0; y < h; y++) {
      out[y * w + x] = s / (2 * r + 1);
      s += tmp[Math.min(h - 1, y + r + 1) * w + x]! - tmp[Math.max(0, y - r) * w + x]!;
    }
  }
  return out;
}

/**
 * How blotchy a picture's flat parts are: its luminance a little blurred (3 px, the texture's grain out) less its
 * low-frequency gradient (a 48 px blur), over pixels where the little-blurred picture has no edge (a step of under 3 of
 * 255 across 6 px each way) and is not black: the standard deviation of that over the gradient's mean, and the share
 * of the picture it covers. Blotches of a cell to a metre at the cameras are 10–100 px across.
 */
export function pictureBlotch(img: Picture): { relStd: number; flatShare: number } {
  const w = img.width;
  const h = img.height;
  const l = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = img.pixel(x, y);
    l[y * w + x] = 0.2126 * p[0] + 0.7152 * p[1] + 0.0722 * p[2];
  }
  const mid = boxBlur(l, w, h, 3);
  const low = boxBlur(l, w, h, 48);
  let s = 0;
  let s2 = 0;
  let m = 0;
  let n = 0;
  for (let y = 6; y < h - 6; y++) for (let x = 6; x < w - 6; x++) {
    const i = y * w + x;
    const edge = Math.abs(mid[i + 6]! - mid[i - 6]!) + Math.abs(mid[i + 6 * w]! - mid[i - 6 * w]!);
    if (edge >= 3 || low[i]! < 2) continue;
    const d = mid[i]! - low[i]!;
    s += d;
    s2 += d * d;
    m += low[i]!;
    n++;
  }
  if (n === 0) return { relStd: 0, flatShare: 0 };
  const mean = s / n;
  return { relStd: Math.sqrt(Math.max(0, s2 / n - mean * mean)) / (m / n), flatShare: n / (w * h) };
}

/** What makes a shot not count: never settled, no voxel draws counted, or nothing in it changes when the voxels are hidden. */
/** The page's draw counts a shot settles on, in this order in each sample. */
export const SHOT_COUNTS = Object.freeze(['chunks', 'l0', 'l1', 'l2', 'kits', 'farNodes', 'farBricks', 'farWater'] as const);

/**
 * Seconds from the first sample until a shot's counts held still for `holdS` after its world arrived (a chunk or a far
 * node drawn); null until then. Counts of a world that has not begun to stream are all zero and hold perfectly still:
 * they are never taken as settled (the picture would be taken later, its counts read before anything arrived).
 */
export function shotSettledAfter(samples: readonly CountSample[], still: readonly Stillness[], holdS: number): number | null {
  const chunks = SHOT_COUNTS.indexOf('chunks');
  const far = SHOT_COUNTS.indexOf('farNodes');
  const first = samples.findIndex((x) => x.v[chunks]! + x.v[far]! > 0);
  return first < 0 ? null : settleAfter(samples.slice(first), 0, still, holdS);
}

export function shotProblems(s: { settled: boolean; chunks: number; l0: number; farBricks: number; voxelShare: number; near: boolean }): string[] {
  const out: string[] = [];
  if (!s.settled) out.push('streaming never settled');
  if (s.chunks + s.farBricks === 0) out.push('no voxel draws');
  if (s.near && s.l0 === 0) out.push('no level-0 chunk drawn');
  if (!(s.voxelShare >= VOXEL_SHARE_MIN)) out.push(`no voxel surface in the frame (${(s.voxelShare * 100).toFixed(1)} % changed with the voxels hidden)`);
  return out;
}

/** One animation frame of the store's edit watch (its `progress()`): its time (page ms), texels (the volume: cell faces) written so far, units (bricks) stale, blocks waiting, settled (1) and probes stale. */
export type CacheWatchFrame = [number, number, number, number, number, number];

/**
 * Edit → light in the lighting store, from the frames watched from the edit command (page time `t0`): when the
 * change reached the store (blocks waiting, or units marked stale), the first frame after that whose
 * texels were written (the changed light drawn), and when texels and then probes settled again (nothing stale or
 * waiting). Null where it did not happen in the watch.
 */
export function cacheEditTiming(frames: readonly CacheWatchFrame[], t0: number): { reachedMs: number | null; firstLightMs: number | null; texelsSettledMs: number | null; settledMs: number | null; texelsWritten: number } {
  const none = { reachedMs: null, firstLightMs: null, texelsSettledMs: null, settledMs: null, texelsWritten: 0 };
  const r = frames.findIndex((f) => f[0] >= t0 && (f[3] > 0 || f[2] > 0));
  if (r < 0) return none;
  const written0 = frames[r]![1];
  const l2 = frames.findIndex((f, i) => i > r && f[1] > written0);
  const ts = frames.findIndex((f, i) => i > Math.max(r, l2) && f[2] === 0 && f[3] === 0);
  const ps = ts < 0 ? -1 : frames.findIndex((f, i) => i >= ts && f[2] === 0 && f[3] === 0 && f[4] === 1 && f[5] === 0);
  const ms = (i: number): number | null => (i < 0 ? null : Number((frames[i]![0] - t0).toFixed(1)));
  return { reachedMs: ms(r), firstLightMs: ms(l2), texelsSettledMs: ms(ts), settledMs: ms(ps), texelsWritten: (ts < 0 ? frames[frames.length - 1]![1] : frames[ts]![1]) - written0 };
}

/** One animation frame of the edit watch: its time (page ms), the edits drawn so far, the static map's draws so far. */
export type WatchFrame = [number, number, number | null];

/**
 * Edit → light, from the frames watched round one dig: the frame its mesh was first drawn in (the edit record's
 * count rose; its `visibleMs` is the edit → that frame) and the first frame after the dig whose static shadow map
 * was drawn again. The shadow's ms is the mesh's plus the time between the two frames (0 when the same frame; the
 * two counts are read once a frame, after whatever callbacks ran before the watch's, so ±1 frame).
 */
export function editShadowTiming(frames: readonly WatchFrame[], visibleMs: number): { shadowMs: number | null; shadowFrames: number | null } {
  if (frames.length === 0) return { shadowMs: null, shadowFrames: null };
  const [, edits0, draws0] = frames[0]!;
  const fv = frames.findIndex((f) => f[1] > edits0);
  const fs = frames.findIndex((f) => f[2] !== null && draws0 !== null && f[2] > draws0);
  if (fv < 0 || fs < 0) return { shadowMs: null, shadowFrames: null };
  return { shadowMs: visibleMs + (frames[fs]![0] - frames[fv]![0]), shadowFrames: fs - fv };
}
