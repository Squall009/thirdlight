/**
 * The `voxelWorld` component and a model's `affectsLighting` flag: refusals,
 * the canonical form through the whole scene validator (every field kept,
 * nothing added), and the defaults taken from the voxel format; the objects
 * naming a world (what a world's delete and rename read).
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_COLLISION_RING, DEFAULT_LEVEL_RINGS, DEFAULT_RELIEF_RADIUS_CELLS, DEFAULT_SAVED_FIELDS, DEFAULT_SECTION_EDGE, DEFAULT_STREAM_RING, PLANE_BIT, VOXEL_SIZE_M } from '@thirdlight/voxel';

import type { ModelErrorV2 } from './errors';
import { validatePrefabDefinitions } from './content';
import { serializeCanonical } from './normalize';
import { validateSceneV4 } from './scene-v3';
import { DEFAULT_QUALITY_LEVELS, levelVoxels, type QualityLevelConfig } from './quality-levels';
import { validateQualityLevels } from './materials';
import { canonicalVoxelWorld, resolveVoxelWorld, validateVoxelWorldComponent, VOXEL_WORLD_DEFAULTS, voxelWorldBakeLevel, worldReferences, type VoxelWorldComponent } from './voxel-world';
import { STREAMING_RADIUS_LIMITS } from './streaming-limits';
import { FAR_FINE_FADE_START_SHARE, FAR_FINE_HOLD_M_BY_TIER, FAR_GPU_BUDGET_BYTES_BY_TIER as G, PROP_CELLS_LEVEL_BY_TIER, RELIEF_RING_SCALES, VOXEL_REACH_SCALES, VOXEL_RING_SCALES, VOXEL_STREAM_BUDGET_BYTES } from '@thirdlight/voxel';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const CAMERA = { id: 'cam-main', components: { transform: T, virtualCamera: { rig: 'fixed' } } };
const scene = (entities: unknown[]) => ({ schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities: [CAMERA, ...entities] });

const FULL: VoxelWorldComponent = {
  world: 'town_1',
  ring: { loadRadius: 120, unloadRadius: 150, loadHeight: 60, unloadHeight: 80 },
  collision: { radius: 40, height: 20 },
  levels: { level0: 50, level1: 100 },
  quality: {
    high: { scale: 3 },
    low: { scale: 0.5, ring: { loadRadius: 40, unloadRadius: 50, loadHeight: 20, unloadHeight: 30 }, collision: { radius: 12, height: 6 }, levels: { level0: 20, level1: 30 } },
  },
  sectionEdge: 32,
  savedFields: ['material', 'shape', 'wetness'],
  decalLayers: 5,
  blendMetres: 0.125,
  bakeLevel: 0.5,
  fineBuild: 'compute',
};

function errorsOf(v: unknown): string[] {
  const errors: ModelErrorV2[] = [];
  validateVoxelWorldComponent(v, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
}

function canonicalScene(entities: unknown[]): Record<string, unknown> {
  const r = validateSceneV4(scene(entities));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const s = serializeCanonical(r.normalized);
  if (!s.ok) throw new Error('not serializable');
  return JSON.parse(new TextDecoder().decode(s.bytes)) as Record<string, unknown>;
}
const componentsOf = (doc: Record<string, unknown>, id: string): Record<string, unknown> =>
  ((doc['entities'] as { id: string; components: Record<string, unknown> }[]).find((e) => e.id === id)!).components;

describe('the voxelWorld component', () => {
  it('needs a world name; every other field is optional and range-checked', () => {
    expect(errorsOf({ world: 'w' })).toEqual([]);
    expect(errorsOf(FULL)).toEqual([]);
    expect(errorsOf({})).toEqual(['field_missing /world']);
    expect(errorsOf('town')).toEqual(['field_type ']);
    expect(errorsOf({ world: 'Town' })).toEqual(['field_value /world']);
    expect(errorsOf({ world: 'a'.repeat(65) })).toEqual(['field_value /world']);
    expect(errorsOf({ world: 'w', ring: { loadRadius: 0, unloadRadius: Infinity, near: 3 }, collision: { radius: -1, height: '24' }, levels: { level0: 0, level1: '9', level2: 300 }, sectionEdge: 12, savedFields: ['material', 'colour', 'material'], decalLayers: 256, blendMetres: 0.75, bakeLevel: 0.25, fineBuild: 'gpu', climate: 1 })).toEqual([
      'field_unexpected /climate',
      'field_unexpected /ring/near',
      'field_value /ring/loadRadius',
      'field_value /ring/unloadRadius',
      'field_value /collision/radius',
      'field_value /collision/height',
      'field_unexpected /levels/level2',
      'field_value /levels/level0',
      'field_value /levels/level1',
      'field_value /sectionEdge',
      'field_value /savedFields/1',
      'field_value /savedFields/2',
      'field_value /decalLayers',
      'field_value /blendMetres',
      'field_value /bakeLevel',
      'field_value /fineBuild',
    ]);
    // A bake level is one of the far cache's: 2 m, 1 m, 0.5 m.
    for (const m of [2, 1, 0.5]) expect(errorsOf({ world: 'w', bakeLevel: m })).toEqual([]);
    for (const m of [1.5, 4, '1', 0]) expect(errorsOf({ world: 'w', bakeLevel: m })).toEqual(['field_value /bakeLevel']);
    // Fine bricks the bake does not hold: not built, or built by GPU compute.
    for (const b of ['off', 'compute']) expect(errorsOf({ world: 'w', fineBuild: b })).toEqual([]);
    for (const b of [true, 'on', 'cpu', 1]) expect(errorsOf({ world: 'w', fineBuild: b })).toEqual(['field_value /fineBuild']);
    // A blend is 0 (hard cell lines) to one cell.
    expect(errorsOf({ world: 'w', blendMetres: 0 })).toEqual([]);
    expect(errorsOf({ world: 'w', blendMetres: -0.1 })).toEqual(['field_value /blendMetres']);
    // A world in no decal layer takes no decal; a fraction is no mask.
    expect(errorsOf({ world: 'w', decalLayers: 0 })).toEqual([]);
    expect(errorsOf({ world: 'w', decalLayers: 1.5 })).toEqual(['field_value /decalLayers']);
    expect(errorsOf({ world: 'w', ring: 5, collision: [], levels: 64, savedFields: 'material' })).toEqual(['field_type /ring', 'field_type /collision', 'field_type /levels', 'field_type /savedFields']);
    // Per quality level: a level id, a scale in range, the same distance groups and ranges.
    expect(errorsOf({ world: 'w', quality: { Low: {}, medium: { scale: 5, ring: { loadRadius: -1 }, far: 1 }, high: 2 } })).toEqual([
      'field_value /quality/Low',
      'field_unexpected /quality/medium/far',
      'field_value /quality/medium/scale',
      'field_value /quality/medium/ring/loadRadius',
      'field_type /quality/high',
    ]);
    expect(errorsOf({ world: 'w', quality: [] })).toEqual(['field_type /quality']);
  });

  it('keeps every field through the scene validator and the canonical bytes, in order, adding nothing', () => {
    const shuffled = {
      fineBuild: 'compute',
      bakeLevel: 0.5,
      blendMetres: 0.125,
      decalLayers: 5,
      savedFields: ['wetness', 'material', 'shape'],
      sectionEdge: 32,
      quality: { low: { levels: { level1: 30, level0: 20 }, collision: { height: 6, radius: 12 }, ring: { unloadHeight: 30, loadHeight: 20, unloadRadius: 50, loadRadius: 40 }, scale: 0.5 }, high: { scale: 3 } },
      levels: { level1: 100, level0: 50 },
      collision: { height: 20, radius: 40 },
      ring: { unloadHeight: 80, loadHeight: 60, unloadRadius: 150, loadRadius: 120 },
      world: 'town_1',
    };
    const doc = canonicalScene([{ id: 'world-000001', components: { transform: T, voxelWorld: shuffled } }]);
    const vw = componentsOf(doc, 'world-000001')['voxelWorld'];
    expect(JSON.stringify(vw)).toBe(JSON.stringify(FULL));
    expect(JSON.stringify(canonicalVoxelWorld(shuffled as VoxelWorldComponent))).toBe(JSON.stringify(FULL));
    // A second pass is the same bytes.
    expect(JSON.stringify(canonicalScene((doc['entities'] as { id: string }[]).filter((e) => e.id !== CAMERA.id)))).toBe(JSON.stringify(doc));
    // A bare world stays bare: the defaults are the engine's, not written into the project.
    const bare = canonicalScene([{ id: 'world-000001', components: { transform: T, voxelWorld: { world: 'w', ring: {}, levels: {}, savedFields: [] } } }]);
    expect(componentsOf(bare, 'world-000001')['voxelWorld']).toEqual({ world: 'w', ring: {}, levels: {}, savedFields: [] });
    // One level distance set keeps only that one.
    const one = canonicalScene([{ id: 'world-000001', components: { transform: T, voxelWorld: { world: 'w', levels: { level1: 90 } } } }]);
    expect(componentsOf(one, 'world-000001')['voxelWorld']).toEqual({ world: 'w', levels: { level1: 90 } });
  });

  it('bakes a world to the finest bake level any scene naming it asks', () => {
    const sceneWith = (...worlds: Array<Record<string, unknown>>) => scene(worlds.map((voxelWorld, i) => ({ id: `world-00000${i}`, components: { transform: T, voxelWorld } })));
    expect(voxelWorldBakeLevel([], 'w')).toBe(2);
    expect(voxelWorldBakeLevel([sceneWith({ world: 'w' })], 'w')).toBe(2);
    expect(voxelWorldBakeLevel([sceneWith({ world: 'w', bakeLevel: 1 }), sceneWith({ world: 'w', bakeLevel: 0.5 }, { world: 'v', bakeLevel: 1 })], 'w')).toBe(0.5);
    expect(voxelWorldBakeLevel([sceneWith({ world: 'w', bakeLevel: 0.5 }, { world: 'v', bakeLevel: 1 })], 'v')).toBe(1);
    // A value that is not a bake level is not one (the validator refuses it before it is ever stored).
    expect(voxelWorldBakeLevel([sceneWith({ world: 'w', bakeLevel: 0.25 })], 'w')).toBe(2);
  });

  it('is refused in a scene with a bad value, and in a prefab', () => {
    const r = validateSceneV4(scene([{ id: 'world-000001', components: { transform: T, voxelWorld: { world: 'w', sectionEdge: 64 } } }]));
    expect(r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`)).toEqual(['field_value /entities/1/components/voxelWorld/sectionEdge']);
    const errors: ModelErrorV2[] = [];
    validatePrefabDefinitions([{ prefabId: 'pre-a', displayName: 'P', createdRevision: 1, entityCount: 1, depth: 1, version: 4, entities: [{ localId: 'root', components: { transform: T, voxelWorld: { world: 'w' } } }] }], '/prefabs', errors);
    expect(errors.map((e) => e.code)).toContain('prefab_component_forbidden');
  });

  it("resolves to the voxel format's defaults, in metres", () => {
    const r = resolveVoxelWorld({ world: 'w' });
    expect(r.ring).toEqual({
      loadRadius: DEFAULT_STREAM_RING.loadRadius * VOXEL_SIZE_M,
      unloadRadius: DEFAULT_STREAM_RING.unloadRadius * VOXEL_SIZE_M,
      loadHeight: DEFAULT_STREAM_RING.loadHeight * VOXEL_SIZE_M,
      unloadHeight: DEFAULT_STREAM_RING.unloadHeight * VOXEL_SIZE_M,
    });
    expect(r.collision).toEqual({ radius: DEFAULT_COLLISION_RING.radius * VOXEL_SIZE_M, height: DEFAULT_COLLISION_RING.height * VOXEL_SIZE_M });
    // The plan's numbers: collision 48 m across, 24 m up and down; 16³ sections; wetness not saved.
    expect(r.collision).toEqual({ radius: 48, height: 24 });
    // The plan's level distances: full detail to 64 m, level 1 to 128 m (level 2 past it).
    expect(r.levels).toEqual({ level0: DEFAULT_LEVEL_RINGS.radii[0]! * VOXEL_SIZE_M, level1: DEFAULT_LEVEL_RINGS.radii[1]! * VOXEL_SIZE_M, relief: DEFAULT_RELIEF_RADIUS_CELLS * VOXEL_SIZE_M });
    // Relief displaces to 16 m (the relief verdict's medium ring), its steps the quality level's: none without one.
    expect(r.levels).toEqual({ level0: 64, level1: 128, relief: 16 });
    expect(r.reliefSteps).toBe(0);
    expect(r.sectionEdge).toBe(DEFAULT_SECTION_EDGE);
    expect(r.sectionEdge).toBe(16);
    expect(r.savedFields).toBe(DEFAULT_SAVED_FIELDS);
    expect(r.savedFields & PLANE_BIT.wetness).toBe(0);
    expect(VOXEL_WORLD_DEFAULTS.savedFields).toEqual(['material', 'role', 'shape']);
    // Its own settings win; an unload left out keeps the default gap past its load, one inside it is the load.
    const own = resolveVoxelWorld({ world: 'w', ring: { loadRadius: 300, loadHeight: 50, unloadHeight: 10 }, collision: { height: 8 }, sectionEdge: 8, savedFields: ['wetness'] });
    const gap = (DEFAULT_STREAM_RING.unloadRadius - DEFAULT_STREAM_RING.loadRadius) * VOXEL_SIZE_M;
    expect(own.ring).toEqual({ loadRadius: 300, unloadRadius: 300 + gap, loadHeight: 50, unloadHeight: 50 });
    expect(own.collision).toEqual({ radius: 48, height: 8 });
    // A level-1 distance inside level 0 is taken as it; one left out is the default.
    expect(resolveVoxelWorld({ world: 'w', levels: { level0: 70, level1: 20 } }).levels).toEqual({ level0: 70, level1: 70, relief: 16 });
    expect(resolveVoxelWorld({ world: 'w', levels: { level0: 30 } }).levels).toEqual({ level0: 30, level1: 128, relief: 16 });
    // Relief never reaches past level 0; 0 is none, at every level.
    expect(resolveVoxelWorld({ world: 'w', levels: { level0: 10, relief: 40 } }).levels.relief).toBe(10);
    expect(resolveVoxelWorld({ world: 'w', levels: { relief: 0 } }, DEFAULT_QUALITY_LEVELS[2]!).levels.relief).toBe(0);
    expect(errorsOf({ world: 'w', levels: { relief: 0 } })).toEqual([]);
    expect(errorsOf({ world: 'w', levels: { relief: 0.5 } })).toEqual(['field_value /levels/relief']);
    expect(own.sectionEdge).toBe(8);
    expect(own.savedFields).toBe(PLANE_BIT.wetness);
    expect(resolveVoxelWorld({ world: 'w', savedFields: [] }).savedFields).toBe(0);
    // No quality level known: the scene's own distances, no budget of its own.
    expect([r.quality, r.budgetBytes]).toEqual([null, null]);
    // Fine bricks are built while playing only where the world asks it (off by default, whatever its bake level).
    expect(VOXEL_WORLD_DEFAULTS.fineBuild).toBe('off');
    expect(r.fineBricks).toBe(false);
    expect(resolveVoxelWorld({ world: 'w', bakeLevel: 1 }).fineBricks).toBe(false);
    expect(resolveVoxelWorld({ world: 'w', bakeLevel: 1, fineBuild: 'compute' }).fineBricks).toBe(true);
    expect(resolveVoxelWorld({ world: 'w', fineBuild: 'off' }, DEFAULT_QUALITY_LEVELS[2]!).fineBricks).toBe(false);
  });

  it("scales every distance by the quality level (the scene's scale for the level, else the level's, else its tier's), a scene's own distance at a level replacing the scaled one, and takes the tier's stream budget", () => {
    const [low, medium, high] = DEFAULT_QUALITY_LEVELS as QualityLevelConfig[];
    // Medium keeps the scene's distances (the defaults are the integrated GPU's); the tiers' own numbers are pinned below.
    expect(levelVoxels(medium!)).toEqual({ ringScale: 1, reachScale: 1, reliefScale: 1, collisionScale: 1, playerScale: 1, budgetBytes: VOXEL_STREAM_BUDGET_BYTES.medium, texelDensity: 512, relief: 0, farField: 'bricks', farError: 4, farGpuBudget: G.medium, farFineHoldM: FAR_FINE_HOLD_M_BY_TIER.medium, propCellsLevel: PROP_CELLS_LEVEL_BY_TIER.medium });
    expect(levelVoxels(high!)).toEqual({ ringScale: Math.SQRT2, reachScale: Math.SQRT2, reliefScale: 1.5, collisionScale: Math.SQRT2, playerScale: 1, budgetBytes: VOXEL_STREAM_BUDGET_BYTES.high, texelDensity: 1024, relief: 0, farField: 'bricks', farError: 3, farGpuBudget: G.high, farFineHoldM: FAR_FINE_HOLD_M_BY_TIER.high, propCellsLevel: PROP_CELLS_LEVEL_BY_TIER.high });
    // A level's own ring scale moves relief by its factor against the tier's ring scale, relief's own tier scale kept.
    expect(levelVoxels({ ...high!, voxelRings: 2 * Math.SQRT2 }).reliefScale).toBeCloseTo(3, 12);
    expect(levelVoxels({ lighting: 'medium', voxelRings: 0.5 }).reliefScale).toBe(0.5);
    // Relief steps by tier: none on any (relief displacement is off until a level asks), a level's own beating its tier's.
    expect([low, medium, high].map((l) => resolveVoxelWorld({ world: 'w' }, l!).reliefSteps)).toEqual([0, 0, 0]);
    expect(resolveVoxelWorld({ world: 'w' }, { ...high!, voxelRelief: 4 }).reliefSteps).toBe(4);
    expect(resolveVoxelWorld({ world: 'w' }, { id: 'x', lighting: 'low', voxelRelief: 8 }).reliefSteps).toBe(8);
    // The far field: bricks on every tier, coarser on low, its GPU bytes and baked 0.5 m hold the tier's (a level does not set them); a level's own mode (the mesh fallback, off) and detail beat its tier's; no level known draws medium's.
    expect([low, medium, high].map((l) => resolveVoxelWorld({ world: 'w' }, l!).far)).toEqual([{ mode: 'bricks', errorPixels: 8, gpuBudgetBytes: G.low, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.low, fineFadeShare: FAR_FINE_FADE_START_SHARE }, { mode: 'bricks', errorPixels: 4, gpuBudgetBytes: G.medium, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.medium, fineFadeShare: FAR_FINE_FADE_START_SHARE }, { mode: 'bricks', errorPixels: 3, gpuBudgetBytes: G.high, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.high, fineFadeShare: FAR_FINE_FADE_START_SHARE }]);
    expect(G.low).toBeLessThanOrEqual(G.medium);
    expect(G.medium).toBeLessThanOrEqual(G.high);
    expect(resolveVoxelWorld({ world: 'w' }, { id: 'x', lighting: 'low', voxelFarField: 'mesh' }).far).toEqual({ mode: 'mesh', errorPixels: 8, gpuBudgetBytes: G.low, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.low, fineFadeShare: FAR_FINE_FADE_START_SHARE });
    expect(resolveVoxelWorld({ world: 'w' }, { id: 'x', lighting: 'high', voxelFarField: 'off', voxelFarError: 8 }).far).toEqual({ mode: 'off', errorPixels: 8, gpuBudgetBytes: G.high, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.high, fineFadeShare: FAR_FINE_FADE_START_SHARE });
    expect(resolveVoxelWorld({ world: 'w' }).far).toEqual({ mode: 'bricks', errorPixels: 4, gpuBudgetBytes: G.medium, fineHoldM: FAR_FINE_HOLD_M_BY_TIER.medium, fineFadeShare: FAR_FINE_FADE_START_SHARE });
    // The page's scaled bytes (told beside the quality id) replace the floors; absent or null: the floors.
    const told = { farGpu: 2 * G.high, stream: 3 * VOXEL_STREAM_BUDGET_BYTES.high };
    const more = resolveVoxelWorld({ world: 'w' }, high!, told);
    expect([more.far.gpuBudgetBytes, more.budgetBytes]).toEqual([told.farGpu, told.stream]);
    for (const none of [undefined, null]) {
      const least = resolveVoxelWorld({ world: 'w' }, high!, none);
      expect([least.far.gpuBudgetBytes, least.budgetBytes]).toEqual([G.high, VOXEL_STREAM_BUDGET_BYTES.high]);
    }
    expect(more.ring).toEqual(resolveVoxelWorld({ world: 'w' }, high!).ring);
    const base = resolveVoxelWorld({ world: 'w' });
    // The relief distance scales by its tier's own (`kRelief`, absent: as every distance).
    // The load ring's radii and level 1 (the near field's reach) by the tier's reach scale (`kReach`, absent: as every distance).
    const scaled = (k: number, kRelief = k, kReach = k) => ({
      ring: Object.fromEntries(Object.entries(base.ring).map(([f, v]) => [f, v * (f.endsWith('Radius') ? kReach : k)])),
      collision: Object.fromEntries(Object.entries(base.collision).map(([f, v]) => [f, v * k])),
      levels: Object.fromEntries(Object.entries(base.levels).map(([f, v]) => [f, v * (f === 'relief' ? kRelief : f === 'level1' ? kReach : k)])),
    });
    const at = (c: VoxelWorldComponent, l: QualityLevelConfig) => {
      const r = resolveVoxelWorld(c, l);
      return { ring: r.ring, collision: r.collision, levels: r.levels };
    };
    // The engine's levels: low √½, medium as the defaults, high √2 times every distance; the budget is the tier's. The near
    // field's reach is never under medium's: low loads and draws level 1 as far as medium (the far field's 2 m cells past it).
    expect(VOXEL_REACH_SCALES).toEqual({ low: 1, medium: 1, high: Math.SQRT2 });
    expect(at({ world: 'w' }, low!)).toEqual(scaled(Math.SQRT1_2, Math.SQRT1_2, 1));
    expect(resolveVoxelWorld({ world: 'w' }, low!).levels.level1).toBe(base.levels.level1);
    expect(at({ world: 'w' }, medium!)).toEqual(scaled(1));
    expect(at({ world: 'w' }, high!)).toEqual(scaled(Math.SQRT2, 1.5));
    // Relief: medium 16 m, high 24 m (the rings the relief verdict chose).
    expect([medium, high].map((l) => resolveVoxelWorld({ world: 'w' }, l!).levels.relief)).toEqual([16, 24]);
    expect([resolveVoxelWorld({ world: 'w' }, high!).quality, resolveVoxelWorld({ world: 'w' }, high!).budgetBytes]).toEqual(['high', VOXEL_STREAM_BUDGET_BYTES.high]);
    // A level's own voxel ring scale beats its tier's (relief moved by its factor against the tier's ring scale, keeping
    // relief's own tier scale); the scene's scale for the level beats both.
    const tiny: QualityLevelConfig = { id: 'tiny', lighting: 'high', voxelRings: 0.5 };
    expect(at({ world: 'w' }, tiny)).toEqual(scaled(0.5, (0.5 / VOXEL_RING_SCALES.high) * RELIEF_RING_SCALES.high));
    expect(resolveVoxelWorld({ world: 'w' }, tiny).budgetBytes).toBe(VOXEL_STREAM_BUDGET_BYTES.high);
    expect(at({ world: 'w', quality: { tiny: { scale: 3 } } }, tiny)).toEqual(scaled(3));
    // The scene's own distances are what is scaled.
    const big: QualityLevelConfig = { id: 'big', lighting: 'high', voxelRings: 2 };
    expect(at({ world: 'w', ring: { loadRadius: 100 }, levels: { level0: 60 } }, big).ring.loadRadius).toBe(200);
    expect(at({ world: 'w', ring: { loadRadius: 100 }, levels: { level0: 60 } }, big).levels.level0).toBe(120);
    // A scaled distance stays within an authored one's limits (1 … 100,000 m).
    const far = at({ world: 'w', ring: { loadRadius: 80_000, unloadRadius: 90_000 } }, big).ring;
    expect([far.loadRadius, far.unloadRadius]).toEqual([STREAMING_RADIUS_LIMITS.max, STREAMING_RADIUS_LIMITS.max]);
    const quarter: QualityLevelConfig = { id: 'quarter', lighting: 'low', voxelRings: 0.25 };
    expect(at({ world: 'w', collision: { radius: 2 } }, quarter).collision.radius).toBe(STREAMING_RADIUS_LIMITS.min);
    // A distance the scene sets for the level replaces the scaled one; the others stay scaled; the invariants hold.
    const over = at({ world: 'w', quality: { big: { ring: { loadRadius: 500, unloadRadius: 10 }, levels: { level1: 1 } } } }, big);
    expect(over.ring).toEqual({ ...scaled(2).ring, loadRadius: 500, unloadRadius: 500 });
    expect(over.levels).toEqual({ level0: scaled(2).levels['level0'], level1: scaled(2).levels['level0'], relief: scaled(2, (2 / VOXEL_RING_SCALES.high) * RELIEF_RING_SCALES.high).levels['relief'] });
    expect(over.collision).toEqual(scaled(2).collision);
    // Another level of the scene is not touched by the entry.
    expect(at({ world: 'w', quality: { high: { scale: 4 } } }, medium!)).toEqual(scaled(1));
    // A quality level's voxel ring scale is range-checked like its other fields.
    const errs: ModelErrorV2[] = [];
    validateQualityLevels([{ id: 'a', voxelRings: 0.1 }, { id: 'b', voxelRings: 1.5, voxelRelief: 4 }, { id: 'c', voxelRelief: 3 }, { id: 'd', voxelFarField: 'hybrid' as never, voxelFarError: 0.1 }], '/q', errs);
    expect(errs.map((e) => `${e.code} ${e.path}`)).toEqual(['field_value /q/0/voxelRings', 'field_value /q/2/voxelRelief', 'field_value /q/3/voxelFarField', 'field_value /q/3/voxelFarError']);
  });
});

describe("a model's affectsLighting flag", () => {
  const model = (extra: Record<string, unknown>) => [{ id: 'prop-000001', components: { transform: T, model: { asset: { assetId: 'model-a' }, ...extra } } }];

  it('is kept as set and absent when unset', () => {
    expect(componentsOf(canonicalScene(model({ affectsLighting: true })), 'prop-000001')['model']).toEqual({ asset: { assetId: 'model-a' }, affectsLighting: true });
    expect(componentsOf(canonicalScene(model({ affectsLighting: false })), 'prop-000001')['model']).toEqual({ asset: { assetId: 'model-a' }, affectsLighting: false });
    expect(componentsOf(canonicalScene(model({})), 'prop-000001')['model']).toEqual({ asset: { assetId: 'model-a' } });
  });

  it('is refused unless a boolean', () => {
    const r = validateSceneV4(scene(model({ affectsLighting: 1 })));
    expect(r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`)).toEqual(['field_type /entities/1/components/model/affectsLighting']);
  });
});

describe('worldReferences', () => {
  it('lists every voxelWorld, structure, water body and fog body naming the world, in scene and entity order, a scene given twice read once; a spline names none', () => {
    const main = {
      sceneId: 'main',
      entities: [
        { id: 'ground', components: { voxelWorld: { world: 'moor' } } },
        { id: 'hut', components: { voxelStructure: { world: 'moor', grid: 1 } } },
        { id: 'lake', components: { waterBody: { world: 'moor', level: 0, material: 5 } } },
        { id: 'mist', components: { fogBody: { world: 'moor', size: [4, 4, 4], material: 9, density: 0.5 } } },
        { id: 'road', components: { spline: { points: [] } } },
        { id: 'other', components: { voxelWorld: { world: 'fen' } } },
      ],
    };
    const two = { sceneId: 'two', entities: [{ id: 'again', components: { voxelWorld: { world: 'moor' } } }] };
    expect(worldReferences([main, two, main], 'moor').map((r) => `${r.sceneId}/${r.entityId}/${r.component}`)).toEqual(['main/ground/voxelWorld', 'main/hut/voxelStructure', 'main/lake/waterBody', 'main/mist/fogBody', 'two/again/voxelWorld']);
    expect(worldReferences([main, two], 'heath')).toEqual([]);
  });
});
