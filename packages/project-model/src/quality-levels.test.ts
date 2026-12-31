import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { canonicalEnvironment, validateEnvironment, type PostConfig } from './materials';
import { TEXTURE_BUDGET_DEFAULT_MB, textureBudgetBoundOf, textureBudgetBytesOf } from './texture-streaming';
import type { DeviceGpuClass } from './quality-device';
import { voxelPoolSlotEdge, voxelPoolUsableBytes } from './voxel-pool-size';
import { DEFAULT_QUALITY_LEVELS, FLUID_RIPPLE_BUDGET_BYTES_BY_TIER, FOG_WINDOW_BUDGET_BYTES_BY_TIER, FOG_WINDOW_TEXEL_BYTES, FOG_PRESENCE_BUDGET_BYTES_BY_TIER, FOG_PRESENCE_BYTES, IMPOSTOR_BUDGET_BYTES_BY_TIER, INSTANCE_SETS_READING_BYTES, SCENE_COLOUR_BUDGET_BYTES_BY_TIER, FRAME_BUDGET_BY_TIER, GPU_PASS_BUDGET, GPU_PASS_CATEGORIES, gpuPassBudgetMs, gpuPassIdleBudgetMs, LIGHT_VOLUME_BUDGET_BYTES_BY_TIER, MEMORY_BUDGET_BY_TIER, PHYSICS_MEMORY_CAP_BYTES, PROBE_RESIDENT_BYTES, REGION_STITCH_BUDGET_BYTES, SOFTWARE_VOXEL_MATERIAL_POOL_BYTES, SUN_FIELD_BUDGET_BYTES, WALK_GRAPH_BUDGET_BYTES, VOXEL_COVER_BUDGET_BYTES_BY_TIER, VOXEL_MATERIAL_POOL_BYTES_BY_TIER, VOXEL_WALK_GPU_BUDGET_BYTES, voxelLightVolumeSettingsProblems, frameBudgetMs, levelFrameBudget, LIGHTING_TIERS, LIGHTING_TIER_SETTINGS, levelLeastScaleShare, levelLighting, levelPost, levelScalingIsEngineDefault, levelVoxels, LOW_FRAME_RATE_CAP, LOW_MEMORY_BUDGET_MIB, qualityLevelOf, UPSCALED_RENDER_SCALE, qualityLevelsOf, type QualityLevelConfig, DISCRETE_ASSUMED_GIB, gpuTarget, largestTransientBytes, memoryBudgetBytes, memoryBudgetOn, memoryScale, playerMayRaise, MEMORY_SCALE_MAX, PLAYER_MEMORY_SCALE_MAX, SHARED_MEMORY_SCALE_MAX, SYSTEM_MEMORY_SCALE_MAX, voxelWorldBudgets, MEMORY_SCALED_IDS, VOXEL_TEXEL_DENSITY_BY_TIER, type MachineMemory } from './quality-levels';
import { validateQualityBindings } from './save-schema';
import { bucketSystemMemoryGiB, FRAME_SLICE_DEFAULTS, MEMORY_BUDGET_IDS, SPAN_CATEGORIES } from '@thirdlight/shared';
import { SETTLE_SPANS_PER_TICK, FAR_BUDGET_BYTES, FAR_GPU_BUDGET_BYTES_BY_TIER, UNDO_MEMORY_BUDGET_BYTES, VOXEL_STREAM_BUDGET_BYTES } from '@thirdlight/voxel';
import { SCENE_OBJECT_BUDGET_BYTES } from './scene-memory';
import { FLUID_DEFAULTS } from './voxel-fluid';
import { WAVE_SET } from './fluid-waves';

const errorsOf = (v: unknown): ModelErrorV2[] => {
  const errors: ModelErrorV2[] = [];
  validateEnvironment(v, '', errors);
  return errors;
};

const LOOK: PostConfig = {
  toneMapping: 'agx',
  exposure: 1.2,
  antialias: 'smaa',
  bloom: { enabled: true, strength: 0.8, radius: 0.5, threshold: 0.9 },
  ssao: { enabled: true, radius: 0.6, intensity: 1.5 },
  grading: { contrast: 0.1 },
};

describe('quality levels', () => {
  it('a project without levels has the engine\'s low, medium and high; an unknown or absent level is the highest', () => {
    expect(qualityLevelsOf(undefined)).toBe(DEFAULT_QUALITY_LEVELS);
    expect(qualityLevelsOf({ qualityLevels: [] })).toBe(DEFAULT_QUALITY_LEVELS);
    expect(DEFAULT_QUALITY_LEVELS.map((l) => l.id)).toEqual(['low', 'medium', 'high']);
    expect(qualityLevelOf(DEFAULT_QUALITY_LEVELS, undefined).id).toBe('high');
    expect(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'gone').id).toBe('high');
    expect(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'low').id).toBe('low');
    const own: QualityLevelConfig[] = [{ id: 'potato' }, { id: 'ultra' }];
    expect(qualityLevelsOf({ qualityLevels: own })).toBe(own);
    expect(qualityLevelOf(own, 'low').id).toBe('ultra');
  });

  it('the engine\'s levels: low no bloom/AO/DOF, medium no AO/DOF, high the look; every level anti-aliases by temporal upscaling', () => {
    const [low, medium, high] = DEFAULT_QUALITY_LEVELS;
    const atLow = levelPost(LOOK, low!.post)!;
    expect(atLow.bloom?.enabled).toBe(false);
    expect(atLow.ssao?.enabled).toBe(false);
    // Low upscales by TAAU too (it draws at two thirds of the screen); a look without anti-aliasing keeps none.
    expect(atLow.antialias).toBe('taau');
    expect(levelPost({ ...LOOK, antialias: 'none' }, low!.post)!.antialias).toBe('none');
    // Like medium, MSAA where no post stack anti-aliases (the upscale wants an anti-aliased input).
    expect(low!.msaa).toBeUndefined();
    const atMedium = levelPost(LOOK, medium!.post)!;
    expect(atMedium.bloom).toEqual(LOOK.bloom);
    expect(atMedium.ssao?.enabled).toBe(false);
    expect(atMedium.antialias).toBe('taau');
    expect(medium!.msaa).toBeUndefined();
    // High draws the look but anti-aliases by temporal upscaling; a look without anti-aliasing keeps none.
    expect(levelPost(LOOK, high!.post)).toEqual({ ...LOOK, antialias: 'taau' });
    expect(levelPost({ ...LOOK, antialias: 'none' }, high!.post)!.antialias).toBe('none');
  });

  it('a level lays its effect fields over the look\'s where the look has the effect on, and never turns one on', () => {
    const level: QualityLevelConfig = { id: 'mid', post: { ssao: { radius: 0.2 }, bloom: { strength: 0.3 }, dof: { enabled: true, focus: 3 }, antialias: 'fxaa' } };
    const out = levelPost(LOOK, level.post)!;
    // Field by field: the look's intensity stays, the level's radius wins.
    expect(out.ssao).toEqual({ enabled: true, radius: 0.2, intensity: 1.5 });
    expect(out.bloom).toEqual({ enabled: true, strength: 0.3, radius: 0.5, threshold: 0.9 });
    // The look has no depth of field: the level does not add one.
    expect(out.dof).toBeUndefined();
    expect(out.antialias).toBe('fxaa');
    // Tone, exposure and grading are the look's.
    expect(out.toneMapping).toBe('agx');
    expect(out.exposure).toBe(1.2);
    expect(out.grading).toBe(LOOK.grading);
    // An effect the look has off stays off; a look without anti-aliasing gets none.
    const plain: PostConfig = { bloom: { enabled: false, strength: 1 }, antialias: 'none' };
    expect(levelPost(plain, { bloom: { enabled: true }, antialias: 'smaa' })).toBe(plain);
    // No post at all: nothing to change.
    expect(levelPost(undefined, level.post)).toBeUndefined();
    // The look is never changed in place.
    expect(LOOK.ssao).toEqual({ enabled: true, radius: 0.6, intensity: 1.5 });
  });

  it('validates the levels and the starting level against them', () => {
    expect(errorsOf({ qualityLevels: [{ id: 'low', msaa: 0, post: { ssao: { radius: 0.2 } } }, { id: 'ultra', pixelRatio: 2, shadowMapSize: 4096, lodBias: 2, renderScale: 1, ambientOcclusion: 'gtao', dynamicResolution: false }], quality: 'ultra' })).toEqual([]);
    const paths = (v: unknown): string[] => errorsOf(v).map((e) => e.path ?? '');
    expect(paths({ quality: 'ultra' })).toEqual(['/quality']);
    expect(paths({ qualityLevels: [{ id: 'a' }], quality: 'low' })).toEqual(['/quality']);
    expect(paths({ qualityLevels: [] })).toEqual(['/qualityLevels']);
    expect(paths({ qualityLevels: [{ id: 'a' }, { id: 'a' }] })).toEqual(['/qualityLevels/1/id']);
    expect(paths({ qualityLevels: [{ id: 'Bad Id' }] })).toEqual(['/qualityLevels/0/id']);
    expect(paths({ qualityLevels: [{ id: 'a', msaa: 2 }] })).toEqual(['/qualityLevels/0/msaa']);
    expect(paths({ qualityLevels: [{ id: 'a', shadowMapSize: 1000 }] })).toEqual(['/qualityLevels/0/shadowMapSize']);
    // The retired light counts are no level field (the schema-8 step drops them on open).
    expect(paths({ qualityLevels: [{ id: 'a', localLights: 4 }] })).toEqual(['/qualityLevels/0/localLights']);
    expect(paths({ qualityLevels: [{ id: 'a', renderScale: 0.25 }] })).toEqual(['/qualityLevels/0/renderScale']);
    expect(paths({ qualityLevels: [{ id: 'a', pixelRatio: 3 }] })).toEqual(['/qualityLevels/0/pixelRatio']);
    expect(paths({ qualityLevels: [{ id: 'a', occlusionCulling: 'off' }, { id: 'b', occlusionCulling: 'auto' }, { id: 'c', occlusionCulling: 'on' }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', occlusionCulling: 'hiz' }] })).toEqual(['/qualityLevels/0/occlusionCulling']);
    // The surface cache's budget is memory, within its range.
    expect(paths({ qualityLevels: [{ id: 'a', surfaceCacheMiB: 64 }, { id: 'b', surfaceCacheMiB: 2048 }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', surfaceCacheMiB: 8 }] })).toEqual(['/qualityLevels/0/surfaceCacheMiB']);
    expect(DEFAULT_QUALITY_LEVELS.map((l) => levelLighting(l).surfaceCacheMiB)).toEqual([32, 64, 128]);
    // Live surface light is GPU time a frame, 0 (saved light only) to 8 ms.
    expect(paths({ qualityLevels: [{ id: 'a', surfaceLightMs: 0 }, { id: 'b', surfaceLightMs: 8 }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', surfaceLightMs: 9 }] })).toEqual(['/qualityLevels/0/surfaceLightMs']);
    expect(DEFAULT_QUALITY_LEVELS.map((l) => levelLighting(l).surfaceLightMs)).toEqual([0, 1.5, 3]);
    expect(paths({ qualityLevels: [{ id: 'a', contactShadows: false }, { id: 'b', contactShadows: true }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', contactShadows: 1 }] })).toEqual(['/qualityLevels/0/contactShadows']);
    expect(DEFAULT_QUALITY_LEVELS.map((l) => levelLighting(l).contactShadows)).toEqual([false, true, true]);
    expect(paths({ qualityLevels: [{ id: 'a', lighting: 'low' }, { id: 'b', lighting: 'high' }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', lighting: 'ultra' }] })).toEqual(['/qualityLevels/0/lighting']);
    // A level changes the costly effects and the anti-aliasing, not the look's tone or grading.
    expect(paths({ qualityLevels: [{ id: 'a', post: { exposure: 2 } }] })).toContain('/qualityLevels/0/post/exposure');
    expect(paths({ qualityLevels: [{ id: 'a', post: { ssao: { radius: 99 } } }] })).toEqual(['/qualityLevels/0/post/ssao/radius']);
    expect(paths({ qualityLevels: [{ id: 'a', fps: 60 }] })).toEqual(['/qualityLevels/0/fps']);
    // A level's frame-rate cap is one of the caps a game may set.
    expect(paths({ qualityLevels: [{ id: 'a', frameRateCap: 30 }, { id: 'b', frameRateCap: 120 }] })).toEqual([]);
    expect(paths({ qualityLevels: [{ id: 'a', frameRateCap: 45 }] })).toEqual(['/qualityLevels/0/frameRateCap']);
    expect(paths({ qualityLevels: [{ id: 'a', frameRateCap: '30' }] })).toEqual(['/qualityLevels/0/frameRateCap']);
  });

  it('the engine\'s low level is the integrated-GPU target: capped at 60 fps, its budgets inside its memory budget; no tier holds less than low', () => {
    const [low, medium, high] = DEFAULT_QUALITY_LEVELS;
    expect(LOW_FRAME_RATE_CAP).toBe(60);
    expect([low!.frameRateCap, medium!.frameRateCap, high!.frameRateCap]).toEqual([60, undefined, undefined]);
    // Medium and high are not measured on their own hardware: whatever low keeps, they keep at least as much.
    for (const l of [medium!, high!]) {
      expect(levelVoxels(l).farGpuBudget).toBeGreaterThanOrEqual(levelVoxels(low!).farGpuBudget);
      expect(levelVoxels(l).budgetBytes).toBeGreaterThanOrEqual(levelVoxels(low!).budgetBytes);
      expect(levelVoxels(l).texelDensity).toBeGreaterThanOrEqual(levelVoxels(low!).texelDensity);
      expect(levelVoxels(l).farError).toBeLessThanOrEqual(levelVoxels(low!).farError);
      expect(levelLighting(l).surfaceCacheMiB).toBeGreaterThanOrEqual(levelLighting(low!).surfaceCacheMiB);
    }
    expect(levelVoxels(medium!).budgetBytes).toBeLessThanOrEqual(levelVoxels(high!).budgetBytes);
    expect(levelVoxels(medium!).farGpuBudget).toBeLessThanOrEqual(levelVoxels(high!).farGpuBudget);
    expect(low!.shadowMapSize).toBe(2048);
    // The GPU side holds the tier's far field, its voxel meshes (inside the stream budget), its texture budget and
    // saved light, with room left for the frame's own targets.
    const gpuBudgets = (levelVoxels(low!).farGpuBudget + levelVoxels(low!).budgetBytes) / 2 ** 20 + TEXTURE_BUDGET_DEFAULT_MB + levelLighting(low!).surfaceCacheMiB;
    expect(gpuBudgets).toBeLessThan(LOW_MEMORY_BUDGET_MIB.gpu);
    // The cap survives the canonical form a project stores.
    expect(JSON.stringify(canonicalEnvironment({ qualityLevels: [{ id: 'low', frameRateCap: 30 }] }))).toBe('{"qualityLevels":[{"frameRateCap":30,"id":"low"}]}');
  });

  it('the engine\'s levels are one per lighting tier; a tier sets the lighting a level leaves out, a level\'s own value wins', () => {
    expect(DEFAULT_QUALITY_LEVELS.map((l) => l.lighting)).toEqual(['low', 'medium', 'high']);
    const [low, medium, high] = DEFAULT_QUALITY_LEVELS;
    expect(levelLighting(low!)).toEqual({ tier: 'low', ...LIGHTING_TIER_SETTINGS.low });
    expect(levelLighting(low!)).toMatchObject({ surfaceLightMs: 0, contactShadows: false, reflections: 'off' });
    expect(levelLighting(high!)).toMatchObject({ surfaceCacheMiB: 128, surfaceLightMs: 3, reflections: 'high', surfaceRays: 2, surfaceReach: 2 });
    // Low and medium upscale from two thirds of the screen with TAAU and dynamic resolution; high draws at the project's
    // scale, lowered a little at most.
    expect([medium!.renderScale, medium!.dynamicResolution, medium!.post?.antialias]).toEqual([UPSCALED_RENDER_SCALE, true, 'taau']);
    expect([low!.renderScale, low!.dynamicResolution, low!.post?.antialias]).toEqual([UPSCALED_RENDER_SCALE, true, 'taau']);
    expect([high!.renderScale, high!.dynamicResolution]).toEqual([undefined, true]);
    expect([low!, medium!, high!].map(levelLeastScaleShare)).toEqual([0, 0, 0.8]);
    // A level that names no tier is medium; its own values lay over its tier's.
    expect(levelLighting({})).toEqual({ tier: 'medium', ...LIGHTING_TIER_SETTINGS.medium });
    expect(levelLighting({ lighting: 'high', surfaceLightMs: 1, reflections: 'off' })).toMatchObject({ tier: 'high', surfaceCacheMiB: 128, surfaceLightMs: 1, reflections: 'off', surfaceRays: 2 });
  });

  it('a project\'s copy of an engine level has the engine\'s scale and dynamic resolution as defaults, a level of its own neither', () => {
    const [low, , high] = DEFAULT_QUALITY_LEVELS;
    expect(levelScalingIsEngineDefault({ ...low!, shadowMapSize: 1024 })).toBe(true);
    expect(levelScalingIsEngineDefault({ ...low!, dynamicResolution: false })).toBe(false);
    expect(levelScalingIsEngineDefault({ ...low!, renderScale: 0.5 })).toBe(false);
    // Copied while the engine's high said nothing of dynamic resolution: it still says nothing of its own.
    const { dynamicResolution: _unsaid, ...copied } = high!;
    expect(levelScalingIsEngineDefault({ ...copied, lodBias: 2 })).toBe(true);
    expect(levelScalingIsEngineDefault({ ...copied, dynamicResolution: false })).toBe(false);
    expect(levelScalingIsEngineDefault({ ...copied, renderScale: 0.9 })).toBe(false);
    expect(levelScalingIsEngineDefault({ ...copied, id: 'ultra' })).toBe(false);
  });

  it('stores a level\'s fields in a fixed order and keeps the levels\' order; a settings field bound to the quality names the project\'s levels', () => {
    const env = canonicalEnvironment({ qualityLevels: [{ renderScale: 0.5, id: 'b' } as QualityLevelConfig, { id: 'a' }] });
    expect(JSON.stringify(env)).toBe('{"qualityLevels":[{"id":"b","renderScale":0.5},{"id":"a"}]}');
    expect(JSON.stringify(canonicalEnvironment({ qualityLevels: [{ occlusionCulling: 'off', id: 'low' } as QualityLevelConfig] }))).toBe('{"qualityLevels":[{"id":"low","occlusionCulling":"off"}]}');
    const schema = { version: 1, slots: 3, settings: [{ key: 'q', type: 'enum', default: 'b', values: ['a', 'b', 'c'], engine: 'quality' }] };
    const errors: ModelErrorV2[] = [];
    validateQualityBindings(schema, ['a', 'b'], '/saveSchema', errors);
    expect(errors.map((e) => e.path)).toEqual(['/saveSchema/settings/0/values']);
  });
});

describe('the frame budget per tier', () => {
  it('plans every tier for a 60 Hz frame, low at its cap', () => {
    expect(FRAME_BUDGET_BY_TIER.low.hz).toBe(LOW_FRAME_RATE_CAP);
    expect(FRAME_BUDGET_BY_TIER.low.intervalMs).toBeCloseTo(16.667, 3);
    expect(FRAME_BUDGET_BY_TIER.medium.intervalMs).toBeCloseTo(16.667, 3);
    expect(FRAME_BUDGET_BY_TIER.high.intervalMs).toBeCloseTo(16.667, 3);
    expect(frameBudgetMs(FRAME_BUDGET_BY_TIER.low, 'page', 'render')).toBeCloseTo(4.167, 3);
    expect(frameBudgetMs(FRAME_BUDGET_BY_TIER.low, 'sim', 'scripts')).toBeCloseTo(4.167, 3);
    expect(frameBudgetMs(FRAME_BUDGET_BY_TIER.low, 'page', 'pathfinding')).toBe(0);
  });

  it('gives each thread known categories only, never more than its whole frame, and the arbiter\'s slices', () => {
    for (const tier of LIGHTING_TIERS) {
      const b = FRAME_BUDGET_BY_TIER[tier];
      expect(b.tier).toBe(tier);
      for (const thread of ['page', 'sim', 'jobs', 'gpu'] as const) {
        const shares = Object.entries(b[thread]);
        expect(shares.every(([c, v]) => (SPAN_CATEGORIES as readonly string[]).includes(c) && v! > 0)).toBe(true);
        expect(shares.reduce((n, [, v]) => n + v!, 0)).toBeLessThanOrEqual(1);
      }
      // Every category of the owner's list is planned somewhere (the page or the simulation; meshing on the job workers).
      for (const c of SPAN_CATEGORIES) expect((b.page[c] ?? 0) + (b.sim[c] ?? 0) + (b.jobs[c] ?? 0)).toBeGreaterThan(0);
      // Today's slices: no tier changes the pacing yet.
      expect(b.slices).toBe(FRAME_SLICE_DEFAULTS);
      // A slice fits the category it is spent in at the tier's rate.
      expect(frameBudgetMs(b, 'page', 'voxelApply')).toBeGreaterThanOrEqual(FRAME_SLICE_DEFAULTS.voxelBatch.share! * b.intervalMs);
    }
    expect(levelFrameBudget({})).toBe(FRAME_BUDGET_BY_TIER.medium);
    expect(levelFrameBudget(DEFAULT_QUALITY_LEVELS[0]!)).toBe(FRAME_BUDGET_BY_TIER.low);
  });

  it('splits a GPU row among the measured passes held against it, never past the row', () => {
    for (const tier of LIGHTING_TIERS) {
      const b = FRAME_BUDGET_BY_TIER[tier];
      for (const row of Object.keys(b.gpu)) {
        const passes = GPU_PASS_CATEGORIES.filter((p) => GPU_PASS_BUDGET[p] === row);
        const planned = passes.reduce((n, p) => n + gpuPassBudgetMs(b, p), 0);
        expect(planned).toBeLessThanOrEqual(frameBudgetMs(b, 'gpu', row as never) + 1e-9);
      }
    }
    // The live light keeps the 3 ms a frame it needs to settle, the shadow maps the rest of the lighting row (3.33 ms).
    const low = FRAME_BUDGET_BY_TIER.low;
    expect(gpuPassBudgetMs(low, 'shadows')).toBeCloseTo(0.333, 3);
    expect(gpuPassBudgetMs(low, 'lighting')).toBeCloseTo(3, 6);
    expect(gpuPassBudgetMs(low, 'near')).toBe(0);
  });

  it("gives a pass that refines while idle less than its own share (the live light's: 1.5 ms at the low tier)", () => {
    for (const tier of LIGHTING_TIERS) {
      const b = FRAME_BUDGET_BY_TIER[tier];
      for (const p of GPU_PASS_CATEGORIES) expect(gpuPassIdleBudgetMs(b, p)).toBeLessThanOrEqual(gpuPassBudgetMs(b, p));
    }
    expect(gpuPassIdleBudgetMs(FRAME_BUDGET_BY_TIER.low, 'lighting')).toBeCloseTo(1.5, 6);
    expect(gpuPassIdleBudgetMs(FRAME_BUDGET_BY_TIER.low, 'near')).toBe(0);
  });
});

describe('the memory budget per tier', () => {
  const MIB = 2 ** 20;
  it('lists every budget the systems had, each at the value its system holds to (MiB at low / medium / high)', () => {
    const at = (id: string): number[] => LIGHTING_TIERS.map((t) => MEMORY_BUDGET_BY_TIER[t].entries.find((e) => e.id === id)!.bytes / MIB);
    expect(MEMORY_BUDGET_BY_TIER.low.entries.map((e) => e.id)).toEqual([...MEMORY_BUDGET_IDS]);
    expect(at('voxelStream')).toEqual([768, 768, 1024]);
    expect(at('regionStitch')).toEqual([8, 8, 8]);
    expect(at('walkGraph')).toEqual([16, 16, 16]);
    expect(at('lightVolume')).toEqual([36, 36, 48]);
    expect(at('sunField')).toEqual([64, 64, 64]);
    expect(at('voxelWalk')).toEqual([16, 16, 16]);
    expect(at('voxelCover')).toEqual([32, 64, 96]);
    expect(at('impostors')).toEqual([48, 80, 120]);
    expect(at('voxelMaterials')).toEqual([1024, 1024, 2048]);
    expect(at('physics')).toEqual([512, 512, 512]);
    expect(at('farSelection')).toEqual([48, 48, 48]);
    expect(at('sceneObjects')).toEqual([32, 32, 32]);
    // Instance sets' buffers and copy rows: a reading, never a cap, the same at every tier and never scaled by the machine.
    expect(at('instanceSets')).toEqual([16, 16, 16]);
    expect(MEMORY_SCALED_IDS as readonly string[]).not.toContain('instanceSets');
    expect(at('farGpu')).toEqual([384, 384, 384]);
    expect(at('textures')).toEqual([512, 512, 512]);
    expect(at('surfaceCache')).toEqual([32, 64, 128]);
    expect(at('probes')).toEqual([128, 128, 128]);
    expect(at('undo')).toEqual([64, 64, 64]);
    // The ripple field: two 8-byte targets a texel at the tier's size, and 64 KiB for its rings; and the moving water's surface, one 256² table of 8-byte texels at every tier.
    expect(LIGHTING_TIERS.map((t) => MEMORY_BUDGET_BY_TIER[t].entries.find((e) => e.id === 'fluidRipples')!.bytes)).toEqual([128, 256, 512].map((n) => n ** 2 * 16 + 65536 + 256 ** 2 * 8));
    // The scene-colour copy: none at low (no refraction); a 1080p screen at medium's render scale and at high's whole, 8 bytes a pixel.
    expect(LIGHTING_TIERS.map((t) => MEMORY_BUDGET_BY_TIER[t].entries.find((e) => e.id === 'sceneColour')!.bytes)).toEqual([0, 1281 * 720 * 8, 1920 * 1080 * 8]);
    // The same numbers as the constants the systems read (the table gathers them; it changes none).
    for (const t of LIGHTING_TIERS) {
      const b = Object.fromEntries(MEMORY_BUDGET_BY_TIER[t].entries.map((e) => [e.id, e.bytes]));
      expect(b).toEqual({
        voxelStream: VOXEL_STREAM_BUDGET_BYTES[t],
        regionStitch: REGION_STITCH_BUDGET_BYTES,
        walkGraph: WALK_GRAPH_BUDGET_BYTES,
        physics: PHYSICS_MEMORY_CAP_BYTES,
        farSelection: FAR_BUDGET_BYTES,
        sceneObjects: SCENE_OBJECT_BUDGET_BYTES,
        instanceSets: INSTANCE_SETS_READING_BYTES,
        farGpu: FAR_GPU_BUDGET_BYTES_BY_TIER[t],
        textures: TEXTURE_BUDGET_DEFAULT_MB * MIB,
        voxelMaterials: VOXEL_MATERIAL_POOL_BYTES_BY_TIER[t],
        surfaceCache: LIGHTING_TIER_SETTINGS[t].surfaceCacheMiB * MIB,
        probes: PROBE_RESIDENT_BYTES,
        lightVolume: LIGHT_VOLUME_BUDGET_BYTES_BY_TIER[t],
        sunField: SUN_FIELD_BUDGET_BYTES,
        voxelWalk: VOXEL_WALK_GPU_BUDGET_BYTES,
        voxelCover: VOXEL_COVER_BUDGET_BYTES_BY_TIER[t],
        fluidRipples: FLUID_RIPPLE_BUDGET_BYTES_BY_TIER[t],
        sceneColour: SCENE_COLOUR_BUDGET_BYTES_BY_TIER[t],
        impostors: IMPOSTOR_BUDGET_BYTES_BY_TIER[t],
        fogWindow: FOG_WINDOW_BUDGET_BYTES_BY_TIER[t],
        fogPresence: FOG_PRESENCE_BUDGET_BYTES_BY_TIER[t],
        undo: UNDO_MEMORY_BUDGET_BYTES,
      });
      expect(levelVoxels({ lighting: t }).budgetBytes).toBe(b['voxelStream']);
      expect(levelVoxels({ lighting: t }).farGpuBudget).toBe(b['farGpu']);
    }
  });

  it("sums the page's and the GPU's entries against the low tier's hardware target (the undo is the backend's); medium and high have none of their own", () => {
    const low = MEMORY_BUDGET_BY_TIER.low;
    // The page: the stream, the regions' stitch, the walk graph, physics, far nodes, a scene, instance sets, voxel ground cover; the GPU: the far field, textures, the
    // surface cache and probes (the old scene kinds), the light volume, the sun field, the walk, the fluids' ripple field and
    // scene-colour copy (none at low), plants' impostor atlases, the fog's density window (and its presence field where the tier runs it).
    expect(low.sums).toEqual({ page: (768 + 8 + 16 + 512 + 48 + 32 + 16 + 32) * MIB, gpu: (384 + 512 + 1024 + 32 + 128 + 36 + 64 + 16 + 48) * MIB + 128 ** 2 * 16 + 65536 + 256 ** 2 * 8 + 64 * 32 * 64 * 2 + FOG_PRESENCE_BUDGET_BYTES_BY_TIER.low });
    expect(low.target).toEqual({ page: LOW_MEMORY_BUDGET_MIB.pageHeap * MIB, gpu: LOW_MEMORY_BUDGET_MIB.gpu * MIB });
    expect(low.sums.page).toBeLessThanOrEqual(low.target!.page!);
    expect(low.sums.gpu).toBeLessThanOrEqual(low.target!.gpu);
    expect(MEMORY_BUDGET_BY_TIER.high.sums).toEqual({ page: (1024 + 8 + 16 + 512 + 48 + 32 + 16 + 96) * MIB, gpu: (384 + 512 + 2048 + 128 + 128 + 48 + 64 + 16 + 120 + 8) * MIB + 512 ** 2 * 16 + 65536 + 256 ** 2 * 8 + 1920 * 1080 * 8 + FOG_PRESENCE_BYTES });
    expect([MEMORY_BUDGET_BY_TIER.medium.target, MEMORY_BUDGET_BY_TIER.high.target]).toEqual([null, null]);
  });
});

describe('the voxel light volume\'s settings per tier', () => {
  it('gives every tier settings with nothing wrong, each tier at least low\'s rays, history and window; a level reads its tier\'s', () => {
    const low = LIGHTING_TIER_SETTINGS.low.voxelLightVolume;
    for (const t of LIGHTING_TIERS) {
      const v = LIGHTING_TIER_SETTINGS[t].voxelLightVolume;
      expect(voxelLightVolumeSettingsProblems(v), t).toEqual([]);
      expect(v.rays).toBeGreaterThanOrEqual(low.rays);
      expect(v.historyUpdates).toBeGreaterThanOrEqual(low.historyUpdates);
      expect(v.windowBricks).toBeGreaterThanOrEqual(low.windowBricks);
      expect(v.listEntries).toBeGreaterThanOrEqual(low.listEntries);
      expect(levelLighting({ lighting: t }).voxelLightVolume).toBe(v);
    }
    // A level's own lighting values do not touch the volume's (engine settings, not a project's).
    expect(levelLighting({ lighting: 'low', surfaceLightMs: 2 }).voxelLightVolume).toBe(low);
  });

  it('draws no volume at low (direct light, the flat term at the indoor share under a roof), the volume at medium and high; a level\'s voxelLight lays its choice over the tier\'s switch alone', () => {
    expect(LIGHTING_TIERS.map((t) => LIGHTING_TIER_SETTINGS[t].voxelLightVolume.enabled)).toEqual([false, true, true]);
    for (const t of LIGHTING_TIERS) expect(LIGHTING_TIER_SETTINGS[t].voxelLightVolume.indoorShare, t).toBe(0.2);
    // The engine's low level (no voxelLight) is lit without it.
    expect(levelLighting(DEFAULT_QUALITY_LEVELS[0]!).voxelLightVolume.enabled).toBe(false);
    for (const t of LIGHTING_TIERS) {
      const tier = LIGHTING_TIER_SETTINGS[t].voxelLightVolume;
      const on = levelLighting({ lighting: t, voxelLight: 'volume' }).voxelLightVolume;
      const off = levelLighting({ lighting: t, voxelLight: 'off' }).voxelLightVolume;
      expect([on.enabled, off.enabled], t).toEqual([true, false]);
      // Only the switch: every other setting the tier's.
      expect({ ...on, enabled: tier.enabled }, t).toEqual(tier);
      expect({ ...off, enabled: tier.enabled }, t).toEqual(tier);
      // A choice equal to the tier's is the tier's own settings.
      expect(levelLighting({ lighting: t, voxelLight: tier.enabled ? 'volume' : 'off' }).voxelLightVolume).toBe(tier);
    }
  });

  it('names what is wrong with settings that cannot run', () => {
    const ok = LIGHTING_TIER_SETTINGS.low.voxelLightVolume;
    expect(voxelLightVolumeSettingsProblems({ ...ok, rays: 0 })).toEqual(['rays is a whole number of at least 1']);
    expect(voxelLightVolumeSettingsProblems({ ...ok, listEntries: 2.5 })).toEqual(['listEntries is a whole number of at least 1']);
    expect(voxelLightVolumeSettingsProblems({ ...ok, rayReachM: 0 })).toEqual(['rayReachM is a positive number of metres']);
    expect(voxelLightVolumeSettingsProblems({ ...ok, outerSettle: ok.settleUpdates + 1 })).toEqual(['outerSettle is at most settleUpdates']);
    expect(voxelLightVolumeSettingsProblems({ ...ok, historyUpdates: ok.settleUpdates - 1 })).toEqual(['historyUpdates is at least settleUpdates']);
    expect(voxelLightVolumeSettingsProblems({ ...ok, windowBricks: 33 })).toEqual(['windowBricks is an even number of at least 8']);
  });
});

describe("the fog's settings per tier", () => {
  it("holds each tier's row, a level reads its tier's, and each row's density window fits its memory entry", () => {
    const f = (t: 'low' | 'medium' | 'high') => LIGHTING_TIER_SETTINGS[t].fog;
    expect(f('low')).toEqual({ marchScale: 0.5, marchSteps: 32, sunSamples: 0, windowCellM: 1, windowCells: [64, 32, 64], interactive: false, lampStride: 4, volumeLampPoints: 4 });
    expect(f('medium')).toEqual({ marchScale: 0.5, marchSteps: 48, sunSamples: 2, windowCellM: 0.5, windowCells: [128, 64, 128], interactive: true, lampStride: 2, volumeLampPoints: 8 });
    expect(f('high')).toEqual({ marchScale: 0.5, marchSteps: 64, sunSamples: 4, windowCellM: 0.5, windowCells: [256, 64, 256], interactive: true, lampStride: 2, volumeLampPoints: 8 });
    for (const t of LIGHTING_TIERS) {
      expect(levelLighting({ lighting: t }).fog).toBe(f(t));
      // A level's own lighting values leave the fog its tier's.
      expect(levelLighting({ lighting: t, reflections: 'off', voxelLight: 'volume' }).fog).toBe(f(t));
      const [x, y, z] = f(t).windowCells;
      // The window, a density and a material slot a cell, within its entry.
      const bytes = x * y * z * FOG_WINDOW_TEXEL_BYTES;
      expect(bytes).toBeLessThanOrEqual(MEMORY_BUDGET_BY_TIER[t].entries.find((e) => e.id === 'fogWindow')!.bytes);
      // No tier draws less than low.
      expect(f(t).marchSteps).toBeGreaterThanOrEqual(f('low').marchSteps);
      expect(f(t).marchScale).toBeGreaterThanOrEqual(f('low').marchScale);
    }
    expect(FOG_WINDOW_TEXEL_BYTES).toBe(2);
    // 256 KiB, 2 MiB, 8 MiB.
    expect(LIGHTING_TIERS.map((t) => FOG_WINDOW_BUDGET_BYTES_BY_TIER[t])).toEqual([256 * 1024, 2 * 2 ** 20, 8 * 2 ** 20]);
    // The presence field (the interaction field's 256² window, two rgba16float targets): 1 MiB where the tier runs it.
    expect(FOG_PRESENCE_BYTES).toBe(2 ** 20);
    expect(LIGHTING_TIERS.map((t) => FOG_PRESENCE_BUDGET_BYTES_BY_TIER[t])).toEqual(LIGHTING_TIERS.map((t) => (f(t).interactive ? 2 ** 20 : 0)));
    // The march is a GPU pass of its own, held against the render row.
    expect(GPU_PASS_CATEGORIES).toContain('fog');
    expect(GPU_PASS_BUDGET.fog).toBe('render');
  });
});

describe("the fluids' settings per tier", () => {
  it('gives low the cheap set and medium and high the costly terms; a level reads its tier\'s, its reflections laid over', () => {
    const f = (t: 'low' | 'medium' | 'high') => LIGHTING_TIER_SETTINGS[t].fluid;
    // Low (the Iris Xe): no scene-colour copy, no shafts, the smallest ripple field, four waves; caustics kept.
    expect(f('low')).toEqual({ refraction: false, caustics: true, shafts: false, rippleTexels: 128, waveRows: 4 });
    expect(f('medium')).toEqual({ refraction: true, caustics: true, shafts: true, rippleTexels: 256, waveRows: 8 });
    expect(f('high')).toEqual({ refraction: true, caustics: true, shafts: true, rippleTexels: 512, waveRows: 8 });
    for (const t of LIGHTING_TIERS) {
      // A power of two, and never more waves than the set has.
      expect(Math.log2(f(t).rippleTexels) % 1).toBe(0);
      expect(f(t).waveRows).toBeLessThanOrEqual(WAVE_SET.length);
      // No tier draws less than low.
      expect(f(t).rippleTexels).toBeGreaterThanOrEqual(f('low').rippleTexels);
      expect(f(t).waveRows).toBeGreaterThanOrEqual(f('low').waveRows);
      expect(levelLighting({ lighting: t }).fluid).toBe(f(t));
    }
    // The engine's default count of waves draws whole at every tier.
    expect(f('low').waveRows).toBeGreaterThanOrEqual(FLUID_DEFAULTS.waves.count!);
    // A level picks its fluids by its tier; its own reflections (the fluid's too: a lit surface) lay over the tier's.
    const [low] = DEFAULT_QUALITY_LEVELS;
    expect(levelLighting(low!).fluid).toBe(f('low'));
    expect(levelLighting({ lighting: 'low', reflections: 'medium' })).toMatchObject({ reflections: 'medium', fluid: f('low') });
    expect(levelLighting({ lighting: 'high', reflections: 'off' })).toMatchObject({ reflections: 'off', fluid: f('high') });
    expect(levelLighting({})).toMatchObject({ tier: 'medium', fluid: f('medium') });
  });

  it("gives the settle one bound of columns a tick at every tier, in its own slice of the simulation's frame", () => {
    for (const t of LIGHTING_TIERS) {
      expect(FRAME_BUDGET_BY_TIER[t].settleSpansPerTick).toBe(SETTLE_SPANS_PER_TICK);
      expect(FRAME_BUDGET_BY_TIER[t].slices.fluidSettle).toEqual({ category: 'voxelStream', thread: 'sim', ms: 2 });
    }
    expect(SETTLE_SPANS_PER_TICK).toBe(5120);
  });
});

describe('the memory budgets on a machine (memoryScale, memoryBudgetBytes)', () => {
  const CLASSES: readonly DeviceGpuClass[] = ['software', 'mobile', 'intel-integrated', 'integrated', 'discrete', 'unknown'];
  const MEMORIES = [8, 16, 32, 64] as const;
  const machineOf = (gpuClass: DeviceGpuClass, gib: number): MachineMemory => (gpuClass === 'discrete' ? { systemGiB: gib, gpuGiB: gib, gpuClass } : { systemGiB: gib, gpuClass });
  const scaled = new Set<string>(MEMORY_SCALED_IDS);

  it('with no machine figure every row is the floor table, row for row', () => {
    for (const t of LIGHTING_TIERS) {
      expect(memoryBudgetOn(t)).toBe(MEMORY_BUDGET_BY_TIER[t]);
      expect(memoryBudgetOn(t, null)).toBe(MEMORY_BUDGET_BY_TIER[t]);
      for (const e of MEMORY_BUDGET_BY_TIER[t].entries) expect(memoryBudgetBytes({ lighting: t }, e.id)).toBe(e.bytes);
      expect(memoryScale(t)).toBe(1);
    }
    // A level's far field reads its floor (the simulation's realm holds no figure).
    expect(levelVoxels({ lighting: 'high' }).farGpuBudget).toBe(FAR_GPU_BUDGET_BYTES_BY_TIER.high);
  });

  it('8/16/32/64 GiB × every GPU class × tier: fixed rows unchanged, the four between the floor and the most, monotonic, inside the target', () => {
    for (const t of LIGHTING_TIERS) {
      const floor = MEMORY_BUDGET_BY_TIER[t];
      for (const c of CLASSES) {
        let last: Record<string, number> | null = null;
        for (const gib of MEMORIES) {
          const m = machineOf(c, gib);
          const on = memoryBudgetOn(t, m);
          const bytes = Object.fromEntries(on.entries.map((e) => [e.id, e.bytes]));
          floor.entries.forEach((f, i) => {
            const e = on.entries[i]!;
            expect(e.id).toBe(f.id);
            if (f.id === 'voxelStream') expect(e.bytes).toBe(f.bytes * Math.min(SYSTEM_MEMORY_SCALE_MAX, Math.max(1, m.systemGiB! / 8)));
            else if (!scaled.has(f.id)) expect(e.bytes).toBe(f.bytes);
            else if (c === 'software' && f.id === 'voxelMaterials') expect(e.bytes).toBe(Math.min(f.bytes, SOFTWARE_VOXEL_MATERIAL_POOL_BYTES));
            else {
              expect(e.bytes).toBeGreaterThanOrEqual(f.bytes);
              expect(e.bytes).toBeLessThanOrEqual(MEMORY_SCALE_MAX * f.bytes);
              expect(memoryBudgetBytes({ lighting: t }, f.id, m)).toBe(e.bytes);
            }
            if (last !== null) expect(e.bytes).toBeGreaterThanOrEqual(last[f.id]!);
          });
          last = bytes;
          const s = memoryScale(t, m);
          expect(s).toBeGreaterThanOrEqual(1);
          expect(s).toBeLessThanOrEqual(MEMORY_SCALE_MAX);
          if (c === 'software') expect(s).toBe(1);
          // Above the floor the GPU rows and the largest transient fit the machine's target; at the floor they are the floor's.
          if (s > 1) expect(on.sums.gpu + largestTransientBytes({ lighting: t }, m)).toBeLessThanOrEqual(gpuTarget(m));
          else expect(on.sums.gpu).toBe(c === 'software' ? floor.sums.gpu - Math.max(0, VOXEL_MATERIAL_POOL_BYTES_BY_TIER[t] - SOFTWARE_VOXEL_MATERIAL_POOL_BYTES) : floor.sums.gpu);
          expect(on.target!.gpu).toBeGreaterThanOrEqual(gpuTarget(m));
        }
      }
    }
  });

  it('the 8 GB machine sharing its memory with the GPU is the floor exactly; a card with its own memory grows past what a shared one may, to the most', () => {
    for (const c of ['intel-integrated', 'integrated', 'mobile', 'unknown'] as const) for (const t of LIGHTING_TIERS) expect(memoryScale(t, { systemGiB: 8, gpuClass: c })).toBe(1);
    // The browser says nothing: a shared GPU is taken as the 8 GB machine.
    expect(memoryScale('low', { gpuClass: 'intel-integrated' })).toBe(1);
    expect(memoryScale('low', { systemGiB: 16, gpuClass: 'intel-integrated' })).toBeGreaterThan(1);
    const card = { systemGiB: 32, gpuGiB: 24, gpuClass: 'discrete' } as const;
    expect(memoryScale('high', card)).toBeCloseTo(4.408, 3);
    const large = { ...card, gpuGiB: 32 };
    expect(memoryScale('high', large)).toBeCloseTo(5.911, 3);
    expect(memoryScale('high', { ...card, gpuGiB: 48 })).toBe(MEMORY_SCALE_MAX);
    // All of a 32 GB card's budgets, and room for a grow, inside three quarters of it.
    expect(memoryBudgetOn('high', large).sums.gpu / 2 ** 30).toBeCloseTo(18.1, 1);
    expect(memoryScale('medium', { systemGiB: 1024, gpuClass: 'integrated' })).toBe(SHARED_MEMORY_SCALE_MAX);
    expect(memoryScale('high', { systemGiB: 1024, gpuClass: 'discrete' })).toBe(SHARED_MEMORY_SCALE_MAX);
    // A discrete GPU that reports nothing is taken at DISCRETE_ASSUMED_GIB: three quarters of it.
    expect(gpuTarget({ gpuClass: 'discrete' })).toBe(0.75 * DISCRETE_ASSUMED_GIB * 2 ** 30);
    // The voxel pool never gets more than its layers can hold at the level's slots.
    const low = memoryBudgetBytes({ lighting: 'low' }, 'voxelMaterials', { systemGiB: 1024, gpuGiB: 1024, gpuClass: 'discrete' });
    expect(low).toBeLessThanOrEqual(voxelPoolUsableBytes(voxelPoolSlotEdge(VOXEL_TEXEL_DENSITY_BY_TIER.low)));
    // Software adapters stay under the array size limit on every tier; real GPUs and unknown machines keep their floor/scale.
    for (const t of LIGHTING_TIERS) {
      expect(memoryBudgetBytes({ lighting: t }, 'voxelMaterials', { gpuClass: 'software' })).toBe(SOFTWARE_VOXEL_MATERIAL_POOL_BYTES);
      expect(memoryBudgetBytes({ lighting: t }, 'voxelMaterials', null)).toBe(VOXEL_MATERIAL_POOL_BYTES_BY_TIER[t]);
    }
  });

  it("the chunks round the player follow the system's memory, whatever the GPU: what the simulation is told", () => {
    const high = { lighting: 'high' as const };
    const at = (m: MachineMemory | null): number => voxelWorldBudgets(high, m).stream / VOXEL_STREAM_BUDGET_BYTES.high;
    expect([null, { systemGiB: 4, gpuClass: 'discrete' as const }, { systemGiB: 8, gpuClass: 'unknown' as const }, { systemGiB: 16, gpuClass: 'intel-integrated' as const }, { systemGiB: 32, gpuGiB: 8, gpuClass: 'discrete' as const }, { systemGiB: 256, gpuClass: 'software' as const }].map(at)).toEqual([1, 1, 1, 2, 4, SYSTEM_MEMORY_SCALE_MAX]);
    // A player's texture memory is the card's: it leaves them alone.
    const m = { systemGiB: 64, gpuGiB: 32, gpuClass: 'discrete' as const, player: 1 };
    expect([at(m), voxelWorldBudgets(high, m).farGpu]).toEqual([4, FAR_GPU_BUDGET_BYTES_BY_TIER.high]);
  });

  it("a project's texture bound lowers the machine's budget and never raises it; absent, the machine's", () => {
    const MIB = 2 ** 20;
    const m = { systemGiB: 64, gpuGiB: 16, gpuClass: 'discrete' } as const;
    const machine = memoryBudgetBytes({ lighting: 'medium' }, 'textures', m);
    expect(machine).toBeGreaterThan(TEXTURE_BUDGET_DEFAULT_MB * MIB);
    expect(textureBudgetBytesOf(undefined, machine)).toBe(machine);
    expect(textureBudgetBytesOf({ texture_budget_mb: 256 }, machine)).toBe(256 * MIB);
    expect(textureBudgetBytesOf({ texture_budget_mb: 60_000 }, machine)).toBe(machine);
    // A stored 512 on the floor machine is today's budget; a stored 1024 there now gets the floor's 512.
    expect(textureBudgetBytesOf({ texture_budget_mb: 512 })).toBe(512 * MIB);
    expect(textureBudgetBytesOf({ texture_budget_mb: 1024 })).toBe(512 * MIB);
    expect(textureBudgetBoundOf({})).toBeNull();
  });

  it("a player's texture memory lowers a reported figure's scale and replaces an unreported one's, per figure", () => {
    const reported = { systemGiB: 32, gpuGiB: 16, gpuClass: 'discrete' as const, systemReported: true };
    const own = memoryScale('medium', reported);
    expect(own).toBeGreaterThan(2);
    expect(playerMayRaise(reported)).toBe(false);
    expect(memoryScale('medium', { ...reported, player: 2 })).toBe(2);
    expect(memoryScale('medium', { ...reported, player: PLAYER_MEMORY_SCALE_MAX })).toBe(own);
    // The setting's highest is no cap: a card that gets more by itself keeps it, told or known by its name.
    const large = { systemGiB: 64, gpuGiB: 32, gpuClass: 'discrete' as const };
    for (const m of [large, { ...large, gpuByName: true }]) expect(memoryScale('high', { ...m, player: PLAYER_MEMORY_SCALE_MAX })).toBe(memoryScale('high', large));
    expect(memoryScale('high', { ...large, player: 3 })).toBe(3);
    const hint = { systemGiB: 8, gpuClass: 'intel-integrated' as const };
    expect(memoryScale('low', { ...hint, player: 3 })).toBe(3);
    expect(memoryScale('low', { ...hint, player: 99 })).toBe(PLAYER_MEMORY_SCALE_MAX);
    expect(memoryScale('low', { ...hint, player: 0.5 })).toBe(1);
    // A shared GPU's reported system memory is its figure: the player only lowers.
    const shared = { systemGiB: 16, gpuClass: 'intel-integrated' as const, systemReported: true };
    expect(playerMayRaise(shared)).toBe(false);
    expect(memoryScale('low', { ...shared, player: PLAYER_MEMORY_SCALE_MAX })).toBe(memoryScale('low', shared));
    // A discrete card with its system memory reported but no GPU figure (the desktop shell's case): the player may raise to the most.
    const shell = { systemGiB: 64, gpuClass: 'discrete' as const, systemReported: true };
    expect(playerMayRaise(shell)).toBe(true);
    expect(memoryScale('high', { ...shell, player: PLAYER_MEMORY_SCALE_MAX })).toBe(PLAYER_MEMORY_SCALE_MAX);
    expect(memoryScale('high', { ...shell, player: 1 })).toBe(1);
  });

  it('a discrete GPU reporting no memory of its own: an eighth of the system (at least DISCRETE_ASSUMED_GIB), three quarters of it the target; 16/32/64/128 GiB at high 1/1/1.40/2.90, monotonic', () => {
    const GIB = 2 ** 30;
    const want = { 16: 1, 32: 1, 64: 1.4019, 128: 2.9049 } as const;
    for (const t of LIGHTING_TIERS) {
      const floor = MEMORY_BUDGET_BY_TIER[t];
      let last = 0;
      for (const gib of [16, 32, 64, 128] as const) {
        const m: MachineMemory = { systemGiB: gib, gpuClass: 'discrete', systemReported: true };
        expect(gpuTarget(m)).toBe(0.75 * Math.max(DISCRETE_ASSUMED_GIB, gib / 8) * GIB);
        const s = memoryScale(t, m);
        expect(s).toBeGreaterThanOrEqual(last);
        last = s;
        if (t === 'high') expect(s).toBeCloseTo(want[gib], 3);
        const on = memoryBudgetOn(t, m);
        floor.entries.forEach((f, i) => {
          if (!scaled.has(f.id) && f.side === 'gpu') expect(on.entries[i]!.bytes).toBe(f.bytes);
        });
        if (s > 1) expect(on.sums.gpu + largestTransientBytes({ lighting: t }, m)).toBeLessThanOrEqual(gpuTarget(m));
      }
    }
    // The owner's card with 64 / 128 GB as the desktop shell reports it, and the player's setting at its most.
    expect(memoryScale('high', { systemGiB: 64, gpuClass: 'discrete', systemReported: true, player: PLAYER_MEMORY_SCALE_MAX })).toBe(PLAYER_MEMORY_SCALE_MAX);
    // The floor machine as an operating system reports it (7.7 GiB): the shell's margin reads 8, the scale exactly 1.
    for (const t of LIGHTING_TIERS) expect(memoryScale(t, { systemGiB: bucketSystemMemoryGiB(7.7)!, gpuClass: 'intel-integrated', systemReported: true })).toBe(1);
  });

});
