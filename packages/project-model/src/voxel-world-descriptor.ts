/**
 * The descriptor of the `voxelWorld` component (its own file, beside the
 * format in `voxel-world.ts`). The registry (`descriptors.ts`) lists it with
 * every other component. Its defaults are the voxel format's, in metres.
 *
 * Pure data.
 */
import { COLLISION_RING_HYSTERESIS_CELLS, FAR_BAKE_LEVELS_M, SECTION_EDGES, VOXEL_PLANES, VOXEL_SIZE_M } from '@thirdlight/voxel';
import { enm, ID, int, list, map, num, obj, str } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { decalLayersField } from './decal-descriptor';
import { STREAMING_RADIUS_LIMITS } from './streaming-limits';
import { VOXEL_RING_SCALE_MAX, VOXEL_RING_SCALE_MIN } from './quality-levels';
import { VOXEL_MATERIAL_LIMITS } from './voxel-materials';
import { VOXEL_FINE_BUILDS, VOXEL_WORLD_DEFAULTS, VOXEL_WORLD_WATER_LEVEL_MAX } from './voxel-world';

const D = VOXEL_WORLD_DEFAULTS;
const waterLevel = (key: 'sea' | 'waterTable', label: string, tooltip: string): ReturnType<typeof obj> =>
  obj(key, label, tooltip, [
    num('level', 'Level', 'The surface’s height in the scene (metres; the ring over the world object drags it).', { min: -VOXEL_WORLD_WATER_LEVEL_MAX, max: VOXEL_WORLD_WATER_LEVEL_MAX, step: 0.5, unit: 'm', required: true, handle: 'height' }),
    int('material', 'Liquid', `The liquid's voxel material (its id, ${VOXEL_MATERIAL_LIMITS.idMin}-${VOXEL_MATERIAL_LIMITS.idMax}; a material whose voxel use is liquid).`, { min: VOXEL_MATERIAL_LIMITS.idMin, max: VOXEL_MATERIAL_LIMITS.idMax, required: true }),
  ]);
const metres = (key: string, label: string, tooltip: string, value?: number): ReturnType<typeof num> =>
  num(key, label, tooltip, { min: STREAMING_RADIUS_LIMITS.min, max: STREAMING_RADIUS_LIMITS.max, step: 1, unit: 'm', ...(value !== undefined ? { default: value } : {}) });
/** An unload distance left empty keeps the default ring's gap past its load distance. */
const gapRadius = D.ring.unloadRadius - D.ring.loadRadius;
const gapHeight = D.ring.unloadHeight - D.ring.loadHeight;
/** How far past the collision radius a chunk keeps its collider (level 0 reaches at least that far). */
const colliderKeep = COLLISION_RING_HYSTERESIS_CELLS * VOXEL_SIZE_M;

/** The three ring groups, with the defaults shown (a scene's) or without (a quality level's own distances, absent: scaled). */
const rings = (withDefaults: boolean): ReturnType<typeof obj>[] => {
  const d = (v: number): number | undefined => (withDefaults ? v : undefined);
  return [
    obj('ring', 'Load ring', 'Where chunks load round the focus and how far past it they stay (the hysteresis).', [
      metres('loadRadius', 'Load radius', 'Metres across the ground within which chunks load.', d(D.ring.loadRadius)),
      metres('unloadRadius', 'Unload radius', `Metres across the ground past which loaded chunks go (below the load radius: taken as it; empty: the load radius + ${gapRadius} m).`),
      metres('loadHeight', 'Load height', 'Metres above and below within which chunks load.', d(D.ring.loadHeight)),
      metres('unloadHeight', 'Unload height', `Metres above and below past which loaded chunks go (below the load height: taken as it; empty: the load height + ${gapHeight} m).`),
    ]),
    obj('collision', 'Collision ring', 'Where loaded chunks have colliders round a focus (never past the load ring).', [
      metres('radius', 'Radius', 'Metres across the ground.', d(D.collision.radius)),
      metres('height', 'Height', 'Metres above and below.', d(D.collision.height)),
    ]),
    obj('levels', 'Detail levels', 'Where the world is drawn coarser, from full detail near the camera and characters to 2 m voxels far out (level 0 always covers the collision ring).', [
      metres('level0', 'Full detail', `Metres across the ground within which the world is drawn at full detail (0.5 m voxels) with its kit pieces; at least the collision radius + ${colliderKeep} m.`, d(D.levels.level0)),
      metres('level1', 'Level 1', 'Metres across the ground within which 1 m voxels are drawn; past it, 2 m voxels to the load ring (below full detail: taken as it).', d(D.levels.level1)),
      num('relief', 'Relief', "Metres from the camera within which walls, floors and ceilings are drawn carved to their materials' heights, fading to flat toward it (0: none; past full detail: taken as it). How finely is the quality level's voxel relief; no tier carves any unless its level sets one.", { min: 0, max: STREAMING_RADIUS_LIMITS.max, step: 1, unit: 'm', ...(withDefaults ? { default: D.levels.relief } : {}) }),
    ]),
  ];
};

export const voxelWorld: ComponentDescriptor = {
  name: 'voxelWorld',
  label: 'Voxel world',
  tooltip: "Streams one of the project's voxel worlds (voxels/<world>/) round the camera while this scene is loaded.",
  category: 'Rendering',
  value: obj('voxelWorld', 'Voxel world', 'The world and how it streams (empty settings: the engine defaults).', [
    str('world', 'World', "The world's name: its folder voxels/<world>/ in the project (lower-case letters, digits, - and _).", { ...ID, required: true, default: 'world' }),
    ...rings(true),
    map('quality', 'Per quality level', "The distances at a quality level, by the level's id: a scale of the distances above (absent: the level's own detail distance, `voxelRings`), or distances of its own (each one replaces the scaled one).", 'Level id', obj('*', 'At this level', 'A scale, or distances of its own.', [
      num('scale', 'Scale', 'Every distance above times this at the level.', { min: VOXEL_RING_SCALE_MIN, max: VOXEL_RING_SCALE_MAX, step: 0.05, unit: '×' }),
      ...rings(false),
    ])),
    int('sectionEdge', 'Section edge', 'Voxels along the edge of the sections a chunk is rebuilt in after an edit: smaller rebuilds less per edit, larger draws fewer pieces.', { values: SECTION_EDGES, default: D.sectionEdge }),
    list('savedFields', 'Saved fields', "The fields of the game's changes to the world that a game save keeps; the rest are dropped on quit (wetness, by default, which weather sets again).", enm('field', 'Field', 'A voxel field.', VOXEL_PLANES), { unique: true, default: [...D.savedFields] }),
    decalLayersField(false),
    num('blendMetres', 'Material blend', 'Metres over which neighbouring voxel materials blend where neither sets its own blend (0: hard cell lines; the smaller wins where two meet). Changes live, no remesh.', { min: 0, max: VOXEL_MATERIAL_LIMITS.blendMetresMax, step: 0.05, unit: 'm', default: D.blendMetres }),
    num('bakeLevel', 'Brick bake', "How fine the world's far bricks are baked into its cache: 2 m (the cache's own levels), 1 m or 0.5 m (baked too: more disk and a longer bake). Baked to 0.5 m round the camera, the world draws baked bricks past the detail ring; otherwise it keeps its level-1/2 mesh rings there unless Fine build is compute. A world two scenes name is baked to the finer.", { values: FAR_BAKE_LEVELS_M, unit: 'm', default: D.bakeLevel }),
    enm('fineBuild', 'Fine build', "Whether the 0.5 m and 1 m bricks past the detail ring that the bake does not hold are built while playing: off (the mesh rings draw there) or compute (built on the GPU, WebGPU only; WebGL 2 keeps the mesh rings). With a 1 m bake, compute builds only the 0.5 m band.", VOXEL_FINE_BUILDS, { default: D.fineBuild }),
    waterLevel('sea', 'Sea', "The world's sea: the open water connected to the world's edge below its level, composed where the world is read (never stored as cells). Ground below the level that the sea does not reach stays dry; a breach the game digs fills from the sea."),
    waterLevel('waterTable', 'Water table', "The world's water table: ground dug open below its level while playing fills with its liquid (in the editor only strokes made with its preview on). Open cells the world already has, a dry lake bed or a cave, stay dry."),
  ]),
  add: { kind: 'menu', value: { world: 'world' } },
  // The sea's and the water table's levels, dragged as rings over the world object (only while each is set).
  handles: [
    { kind: 'height', label: 'Sea level', bind: { height: 'sea/level' }, space: 'local', scene: true },
    { kind: 'height', label: 'Water table level', bind: { height: 'waterTable/level' }, space: 'local', scene: true },
  ],
  excludes: [],
  prefab: false,
  rules: ["The world is the project's folder voxels/<world>/; it streams while the scene holding this object is loaded."],
};
