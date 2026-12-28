/**
 * The graphics settings: each one's value at a level, what a player's own choices make of the level they picked, and
 * what a level of a project's own is edited to.
 */
import { describe, expect, it } from 'vitest';

import {
  chosenGraphicsValue,
  drawnQualityLevel,
  editLevelGraphics,
  GRAPHICS_GROUPS,
  GRAPHICS_LEVEL_FIELDS,
  GRAPHICS_SETTING_KEYS,
  GRAPHICS_SETTINGS,
  graphicsBaseOf,
  graphicsChoicesOf,
  graphicsStep,
  graphicsText,
  graphicsValue,
  graphicsValueName,
  graphicsValueOf,
  levelSetsGraphics,
  playerRenderSettings,
  withLevelGraphics,
  type GraphicsSettingKey,
  type GraphicsValue,
} from './graphics-settings';
import { DEFAULT_QUALITY_LEVELS, levelLighting, levelPost, levelVoxels, type QualityLevelConfig } from './quality-levels';
import { resolveVoxelWorld } from './voxel-world';
import { validateQualityLevels } from './materials';
import type { ModelErrorV2 } from './errors';

const [LOW, MEDIUM, HIGH] = DEFAULT_QUALITY_LEVELS as readonly [QualityLevelConfig, QualityLevelConfig, QualityLevelConfig];
const BASE = graphicsBaseOf(undefined);
const at = (level: QualityLevelConfig, keys: readonly GraphicsSettingKey[], base = BASE): string[] => keys.map((k) => graphicsText(k, graphicsValue(k, level, base)));

describe('the table of graphics settings', () => {
  it('has every setting once, in a group, with a help text and choices that are values of its own', () => {
    expect(GRAPHICS_SETTINGS.map((s) => s.key)).toEqual([...GRAPHICS_SETTING_KEYS]);
    for (const s of GRAPHICS_SETTINGS) {
      expect(GRAPHICS_GROUPS.map((g) => g.id)).toContain(s.group);
      expect(s.help.length).toBeGreaterThan(20);
      expect(s.choices.length).toBeGreaterThan(1);
      expect(new Set(s.choices.map((c) => c.label)).size).toBe(s.choices.length);
      for (const c of s.choices) {
        expect(graphicsValueOf(s.key, c.value)).toBe(c.value);
        // The text form a settings field or an action holds reads back as the same choice.
        const back = graphicsValueOf(s.key, graphicsValueName(s.key, c.value));
        expect(graphicsText(s.key, back!)).toBe(c.label);
      }
    }
  });

  it("offers what each of the engine's presets sets as one of its choices", () => {
    for (const s of GRAPHICS_SETTINGS) {
      for (const level of DEFAULT_QUALITY_LEVELS) {
        const v = graphicsValue(s.key, level, BASE);
        expect(s.choices.map((c) => c.label), `${s.key} at ${level.id}`).toContain(graphicsText(s.key, v));
      }
    }
  });

  it('refuses what is no value of a setting', () => {
    const bad: [GraphicsSettingKey, unknown][] = [['bloom', 1], ['bloom', 'yes'], ['renderScale', 0.2], ['renderScale', 'half'], ['shadows', 700], ['reflections', 'low'], ['frameRateCap', 45], ['textureMemory', 9], ['groundCover', -0.1], ['antialias', null], ['surfaceRelief', 3]];
    for (const [k, v] of bad) expect(graphicsValueOf(k, v), `${k} ${String(v)}`).toBeUndefined();
    expect(graphicsChoicesOf({ bloom: 'off', renderScale: 0.2, nothing: 1, frameRateCap: 'none', textureMemory: 'auto', drawDistance: '1.2' })).toEqual({ bloom: false, frameRateCap: null, textureMemory: null, drawDistance: 1.2 });
    expect(graphicsChoicesOf(null)).toEqual({});
  });
});

describe("a preset's values", () => {
  it('are what the level, its lighting tier and the project come to', () => {
    expect(at(LOW, ['renderScale', 'dynamicResolution', 'frameRateCap', 'antialias', 'shadows', 'lampShadows', 'contactShadows', 'ambientOcclusion', 'indirectLight', 'reflections', 'bloom', 'depthOfField', 'fog', 'water', 'drawDistance', 'distantDetail'])).toEqual(['67%', 'On', '60', 'Temporal', '2048', 'Low', 'Off', 'Off', 'Off', 'Off', 'Off', 'Off', 'Low', 'Low', '71%', 'Low']);
    expect(at(HIGH, ['renderScale', 'dynamicResolution', 'frameRateCap', 'antialias', 'shadows', 'lampShadows', 'contactShadows', 'ambientOcclusion', 'indirectLight', 'reflections', 'bloom', 'depthOfField', 'fog', 'water', 'drawDistance', 'distantDetail'])).toEqual(['100%', 'On', 'No limit', 'Temporal', '4096', 'High', 'On', 'Fine', 'On', 'High', 'On', 'On', 'High', 'High', '141%', 'High']);
    // Relief is a player's to try; no preset has it.
    expect(DEFAULT_QUALITY_LEVELS.map((l) => graphicsText('surfaceRelief', graphicsValue('surfaceRelief', l, BASE)))).toEqual(['Off', 'Off', 'Off']);
  });

  it("follow the project's own settings where the level leaves them to it", () => {
    const base = graphicsBaseOf({ render_scale: 0.8, dynamic_resolution: 0, ambient_occlusion: 1, lod_bias: 1.5, frame_rate_cap: 30 });
    // The engine's levels hold their scale as a default under the project's own; the lower cap holds.
    expect(at(LOW, ['renderScale', 'dynamicResolution', 'modelDetail', 'frameRateCap'], base)).toEqual(['80%', 'Off', '150%', '30']);
    expect(at(HIGH, ['ambientOcclusion', 'frameRateCap'], base)).toEqual(['Fast', '30']);
    // A project's own level sets them over the project's settings.
    expect(at({ id: 'mine', renderScale: 0.6, dynamicResolution: true, lodBias: 2 }, ['renderScale', 'dynamicResolution', 'modelDetail', 'antialias'], base)).toEqual(['60%', 'On', '200%', "The scene's own"]);
  });
});

describe('stepping through the choices', () => {
  const step = (k: GraphicsSettingKey, v: GraphicsValue, way: 1 | -1, wrap = false): string => graphicsText(k, graphicsStep(k, v, way, wrap));
  it('goes to the next choice and stops at the ends, or goes round', () => {
    expect(step('reflections', 'off', 1)).toBe('Medium');
    expect(step('reflections', 'high', 1)).toBe('High');
    expect(step('reflections', 'high', 1, true)).toBe('Off');
    expect(step('reflections', 'off', -1, true)).toBe('High');
    expect(step('frameRateCap', 120, 1)).toBe('No limit');
    expect(step('textureMemory', null, 1)).toBe('Low');
    expect(step('bloom', true, 1, true)).toBe('Off');
  });
  it('takes a value between two choices to the one beside it, whichever way the numbers run', () => {
    expect(step('renderScale', 0.7, 1)).toBe('75%');
    expect(step('renderScale', 0.7, -1)).toBe('67%');
    expect(step('distantDetail', 6, 1)).toBe('Medium');
    expect(step('distantDetail', 6, -1)).toBe('Low');
    expect(step('distantDetail', 1, -1)).toBe('Highest');
    expect(step('drawDistance', 4, 1, true)).toBe('50%');
    expect(step('antialias', null, 1)).toBe('Off');
  });
});

describe("a player's choices over a preset", () => {
  it('leave the preset itself alone, and are the level itself while there are none', () => {
    const before = JSON.stringify(LOW);
    expect(drawnQualityLevel(LOW, {})).toBe(LOW);
    // What the render control and the page hold is not the level's.
    expect(drawnQualityLevel(LOW, { renderScale: 0.85, dynamicResolution: false, sharpPixels: true, textureMemory: 2 })).toBe(LOW);
    expect(playerRenderSettings({ renderScale: 0.85, dynamicResolution: false, bloom: true })).toEqual({ renderScale: 0.85, dynamicResolution: false });
    drawnQualityLevel(LOW, { bloom: true, ambientOcclusion: 'gtao', shadows: 4096, antialias: 'none' });
    expect(JSON.stringify(LOW)).toBe(before);
  });

  it('turn on at Low what the look has and Low leaves out, and off at High', () => {
    const look = { bloom: { enabled: true, strength: 0.4 }, ssao: { enabled: true }, dof: { enabled: false }, vignette: { enabled: true }, antialias: 'smaa' as const };
    const low = drawnQualityLevel(LOW, { bloom: true, ambientOcclusion: 'gtao', depthOfField: true, indirectLight: true, reflections: 'medium', water: 'high' });
    const post = levelPost(look, low.post)!;
    expect(post.bloom).toEqual({ enabled: true, strength: 0.4 });
    expect(post.ssao!.enabled).toBe(true);
    // The look has no depth of field: no choice turns on what a scene's author left out.
    expect(post.dof!.enabled).toBe(false);
    expect(low.ambientOcclusion).toBe('gtao');
    const lit = levelLighting(low);
    expect([lit.tier, lit.voxelLightVolume.enabled, lit.surfaceLightMs > 0, lit.reflections]).toEqual(['low', true, true, 'medium']);
    expect(lit.fluid).toEqual(levelLighting(HIGH).fluid);
    expect(lit.fog).toEqual(levelLighting(LOW).fog);

    const high = drawnQualityLevel(HIGH, { bloom: false, vignette: false, ambientOcclusion: 'off', indirectLight: false, antialias: 'none' });
    const off = levelPost(look, high.post)!;
    expect([off.bloom!.enabled, off.vignette!.enabled, off.ssao!.enabled, off.antialias]).toEqual([false, false, false, 'none']);
    expect(high.msaa).toBe(0);
    expect(high.player).toEqual({ antialias: true });
    expect([levelLighting(high).voxelLightVolume.enabled, levelLighting(high).surfaceLightMs]).toEqual([false, 0]);
  });

  it("read back as chosen, the rest as the preset's", () => {
    const choices = { bloom: true, drawDistance: 1.2, frameRateCap: null } as const;
    const seen = Object.fromEntries(GRAPHICS_SETTING_KEYS.map((k) => [k, chosenGraphicsValue(k, LOW, BASE, choices)]));
    expect(seen).toMatchObject({ bloom: true, drawDistance: 1.2, frameRateCap: null, reflections: 'off', dynamicResolution: true });
    // The level's own frame-rate cap goes where the player set theirs.
    expect(drawnQualityLevel(LOW, choices).frameRateCap).toBeUndefined();
    expect(drawnQualityLevel(LOW, { bloom: true }).frameRateCap).toBe(60);
  });

  it('see further or less far in the voxel worlds, also where a scene sets the distances of a level itself', () => {
    const world = { world: 'w', ring: { loadRadius: 100, loadHeight: 40 }, collision: { radius: 30, height: 20 }, levels: { level0: 40, level1: 80 } };
    const medium = resolveVoxelWorld(world, MEDIUM);
    const far = resolveVoxelWorld(world, drawnQualityLevel(MEDIUM, { drawDistance: 2 }));
    expect([far.ring.loadRadius, far.levels.level0, far.levels.level1]).toEqual([200, 80, 160]);
    // What a game stands on is the level's.
    expect(far.collision).toEqual(medium.collision);
    // The choice is the same distance whichever preset is under it.
    const low = resolveVoxelWorld(world, drawnQualityLevel(LOW, { drawDistance: 2 }));
    expect(low.levels.level0).toBeCloseTo(80, 6);
    expect(low.ring.loadRadius).toBeCloseTo(200, 6);
    // Less than the least preset's brings the loaded ring in too, never inside the ground that is stood on.
    const near = resolveVoxelWorld({ ...world, collision: { radius: 90, height: 20 } }, drawnQualityLevel(MEDIUM, { drawDistance: 0.5 }));
    expect(near.levels.level0).toBeCloseTo(20, 6);
    expect(near.ring.loadRadius).toBe(90);
    // A scene's own distances for the level move by the same share.
    const own = { ...world, quality: { medium: { levels: { level0: 60 }, scale: 0.5 } } };
    expect(resolveVoxelWorld(own, MEDIUM).levels.level0).toBe(60);
    const ownFar = resolveVoxelWorld(own, drawnQualityLevel(MEDIUM, { drawDistance: 2 }));
    expect([ownFar.levels.level0, ownFar.levels.level1]).toEqual([120, 120]);
    expect(levelVoxels(MEDIUM)).toMatchObject({ playerScale: 1, collisionScale: 1 });
  });
});

describe("a project's own level", () => {
  it('is given a setting and has it taken away again, whatever else it sets', () => {
    let level: QualityLevelConfig = { id: 'mine', lighting: 'medium', post: { bloom: { strength: 0.1 } } };
    for (const s of GRAPHICS_SETTINGS.filter((x) => x.inLevel)) {
      const other = s.choices.find((c) => c.label !== graphicsText(s.key, graphicsValue(s.key, level, BASE)))!;
      const next = withLevelGraphics(s.key, level, other.value);
      expect(graphicsText(s.key, graphicsValue(s.key, next, BASE)), s.key).toBe(other.label);
      // (No limit is what a level without a cap of its own has.)
      expect(levelSetsGraphics(s.key, next), s.key).toBe(true);
      const errors: ModelErrorV2[] = [];
      validateQualityLevels([next], '/l', errors);
      expect(errors, s.key).toEqual([]);
      const back = withLevelGraphics(s.key, next, undefined);
      expect(back, s.key).toEqual(level);
      level = back;
    }
    expect(withLevelGraphics('bloom', { id: 'a', post: { bloom: { enabled: false } } }, undefined)).toEqual({ id: 'a' });
    expect(withLevelGraphics('bloom', LOW, true).post).toEqual({ ssao: { enabled: false }, dof: { enabled: false }, antialias: 'taau' });
  });

  it('copied from the engine keeps the scale the project sets when the other half of its scaling is edited', () => {
    const base = graphicsBaseOf({ render_scale: 1, dynamic_resolution: 0 });
    const scaling = (level: QualityLevelConfig): string[] => at(level, ['renderScale', 'dynamicResolution'], base);
    expect(scaling(MEDIUM)).toEqual(['100%', 'Off']);
    expect(scaling(editLevelGraphics('dynamicResolution', MEDIUM, true, base))).toEqual(['100%', 'On']);
    expect(scaling(editLevelGraphics('renderScale', MEDIUM, 0.75, base))).toEqual(['75%', 'Off']);
    // What the project leaves open stays the level's.
    expect(at(editLevelGraphics('dynamicResolution', MEDIUM, false, BASE), ['renderScale', 'dynamicResolution'])).toEqual(['67%', 'Off']);
    expect(editLevelGraphics('shadows', MEDIUM, 1024, base)).toEqual({ ...MEDIUM, shadowMapSize: 1024 });
  });

  it('has fields the settings hold whole, and others that stay its own', () => {
    expect(GRAPHICS_LEVEL_FIELDS).toEqual(expect.arrayContaining(['renderScale', 'shadowMapSize', 'ambientOcclusion', 'voxelLight', 'voxelRelief', 'groundCover']));
    for (const own of ['id', 'name', 'lighting', 'post', 'msaa', 'surfaceLightMs', 'surfaceCacheMiB', 'occlusionCulling', 'voxelFarField']) expect(GRAPHICS_LEVEL_FIELDS).not.toContain(own);
  });
});
