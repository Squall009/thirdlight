/** The page's one record of a player's graphics settings: the preset they picked, what they changed of it, and what becomes of both. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_QUALITY_LEVELS, graphicsBaseOf, type QualityLevelConfig } from '@thirdlight/project-model';

import { keptGraphicsFields } from './graphics';
import { graphicsFixture } from './graphics-fixture';

const [LOW, MEDIUM, HIGH] = DEFAULT_QUALITY_LEVELS as readonly [QualityLevelConfig, QualityLevelConfig, QualityLevelConfig];

describe('a preset with changes of the player’s own', () => {
  it('starts at the one this machine can draw, and draws what is picked and changed from then on', () => {
    const { graphics, told } = graphicsFixture({ starts: 'medium' });
    expect([graphics.automatic, graphics.level.id, graphics.starting.id, graphics.custom, graphics.touched]).toEqual([true, 'medium', 'medium', false, false]);
    expect(told).toMatchObject({ quality: null, choices: {} });
    expect(graphics.pick('low')).toBe(true);
    graphics.choose('shadows', 4096);
    expect(told).toMatchObject({ quality: 'low', choices: { shadows: 4096 } });
    expect([graphics.automatic, graphics.level.id, graphics.starting.id, graphics.custom, graphics.touched]).toEqual([false, 'low', 'medium', true, true]);
    expect(graphics.pick('ultra')).toBe(false);
    expect(told.quality).toBe('low');
  });

  it('is there again the next time, also with a limit of its own', () => {
    const first = graphicsFixture();
    first.graphics.pick('high');
    first.graphics.choose('reflections', 'off');
    first.graphics.choose('frameRateCap', 30);
    expect(first.told.cap).toBe(30);
    const again = graphicsFixture({ kept: first.kept });
    expect(again.told).toMatchObject({ quality: 'high', choices: { reflections: 'off', frameRateCap: 30 }, cap: 30 });
    expect(again.graphics.value('reflections')).toBe('off');
  });

  it('keeps no choice of what the preset has anyway: that follows the preset', () => {
    const { graphics, told } = graphicsFixture();
    graphics.pick('high');
    const own = graphics.value('shadows');
    graphics.choose('shadows', 1024);
    graphics.choose('shadows', own);
    expect(told.choices).toEqual({});
    // Its smoothing is one all the same: a level's is drawn only where a scene's look has any.
    graphics.choose('antialias', graphics.value('antialias'));
    expect(told.choices).toEqual({ antialias: 'taau' });
    expect(graphics.changed).toEqual([]);
  });

  it('goes with the preset it was made over, except what is set for the machine and the eyes', () => {
    const { graphics, told } = graphicsFixture();
    graphics.choose('shadows', 1024);
    graphics.choose('textureMemory', 3);
    graphics.choose('frameRateCap', 120);
    graphics.pick('high');
    expect(told.choices).toEqual({ textureMemory: 3, frameRateCap: 120 });
    expect([graphics.custom, graphics.changed]).toEqual([false, ['frameRateCap', 'textureMemory']]);
    graphics.reset();
    expect(told).toMatchObject({ quality: null, choices: {}, cap: null });
    expect(graphics.touched).toBe(false);
  });

  it('steps along the choices: at the end it stays, or starts over', () => {
    const { graphics } = graphicsFixture();
    const at = (): unknown => graphics.value('reflections');
    graphics.pick('high');
    expect(at()).toBe('high');
    graphics.step('reflections', 1);
    expect(at()).toBe('high');
    graphics.step('reflections', -1);
    expect(at()).toBe('medium');
    graphics.step('reflections', 1);
    graphics.step('reflections', 1, true);
    expect(at()).toBe('off');
  });

  it('forgets a level the project no longer has, and a record that is damaged', () => {
    const levels = [LOW, { ...HIGH, id: 'full' }];
    const gone = graphicsFixture({ levels, starts: 'low', kept: new Map([['game:graphics', JSON.stringify({ quality: 'high', set: { shadows: 1024, vignette: 'loud', nothing: 1 } })]]) });
    expect([gone.graphics.automatic, gone.told.quality, gone.told.choices]).toEqual([true, null, { shadows: 1024 }]);
    for (const text of ['{', '[]', '"high"', JSON.stringify({ quality: 7, set: 'all' })]) expect(graphicsFixture({ kept: new Map([['game:graphics', text]]) }).graphics.touched).toBe(false);
  });

  it('falls back to legacy shell-settings quality only when the graphics record is absent', () => {
    const legacy = graphicsFixture({ starts: 'high', kept: new Map([['game:shell-settings', JSON.stringify({ quality: 'low', volumes: { sfx: 0.5 } })]]) });
    expect([legacy.graphics.automatic, legacy.told.quality, legacy.graphics.level.id]).toEqual([false, 'low', 'low']);

    const explicitAuto = graphicsFixture({ starts: 'high', kept: new Map([['game:graphics', JSON.stringify({})], ['game:shell-settings', JSON.stringify({ quality: 'low' })]]) });
    expect([explicitAuto.graphics.automatic, explicitAuto.told.quality, explicitAuto.graphics.level.id]).toEqual([true, null, 'high']);

    const unknownLegacy = graphicsFixture({ starts: 'medium', kept: new Map([['game:shell-settings', JSON.stringify({ quality: 'ultra' })]]) });
    expect([unknownLegacy.graphics.automatic, unknownLegacy.told.quality]).toEqual([true, null]);

    const brokenLegacy = graphicsFixture({ starts: 'medium', kept: new Map([['game:shell-settings', '{']]) });
    expect([brokenLegacy.graphics.automatic, brokenLegacy.told.quality]).toEqual([true, null]);
  });

  it('holds for the page when the browser keeps nothing, and says so', () => {
    const { graphics, told, kept } = graphicsFixture({ full: true });
    graphics.pick('low');
    expect([told.quality, kept.size, told.log]).toEqual(['low', 0, ['the graphics settings were not kept (storage_full): no room']]);
  });
});

describe('the frame-rate limit', () => {
  it("is the game's until the player chooses one, and theirs from the one in effect on", () => {
    const { graphics, told } = graphicsFixture({ base: { ...graphicsBaseOf({}), frameRateCap: 60 }, starts: 'high' });
    expect(graphics.value('frameRateCap')).toBe(60);
    // A settings field's default is the game's own.
    graphics.setGameCap('120');
    expect(told.cap).toBe(120);
    graphics.act({ setting: 'frameRateCap' });
    expect([told.cap, graphics.value('frameRateCap')]).toEqual([null, null]);
    graphics.act({ setting: 'frameRateCap' });
    expect(told.cap).toBe(30);
    graphics.setGameCap('60');
    expect(told.cap).toBe(30);
    graphics.reset();
    expect(told.cap).toBe(60);
  });

  it('is the lower one of the game and the preset, until the player has one', () => {
    const { graphics } = graphicsFixture();
    graphics.pick('low');
    expect([LOW.frameRateCap, graphics.value('frameRateCap')]).toEqual([60, 60]);
    graphics.choose('frameRateCap', null);
    expect(graphics.value('frameRateCap')).toBeNull();
  });
});

describe('the setSetting action', () => {
  it('sets a value, steps round, and picks presets', () => {
    const { graphics, told } = graphicsFixture({ starts: 'high' });
    expect(graphics.act({ setting: 'quality' })).toBe(true);
    expect(told.quality).toBe('low');
    graphics.act({ setting: 'quality', step: -1 });
    expect(told.quality).toBe('high');
    graphics.act({ setting: 'quality', value: 'auto' });
    expect(told.quality).toBeNull();
    graphics.act({ setting: 'bloom', value: 'off' });
    graphics.act({ setting: 'renderScale', value: '0.6' });
    expect(told.choices).toEqual({ bloom: false, renderScale: 0.6 });
    graphics.act({ setting: 'bloom' });
    expect(told.choices).toEqual({ renderScale: 0.6 });
  });

  it('says what is no value of a setting, and leaves other settings to others', () => {
    const { graphics, told } = graphicsFixture();
    expect(graphics.act({ setting: 'quality', value: 'ultra' })).toBe(true);
    expect(graphics.act({ setting: 'fog', value: 'thick' })).toBe(true);
    expect(told.log).toEqual(['setSetting: "ultra" is no value of "quality" here', 'setSetting: "thick" is no value of "fog" here']);
    expect(graphics.act({ setting: 'music', step: 1 })).toBe(false);
    expect(graphics.act({})).toBe(false);
    expect(told.choices).toEqual({});
  });
});

describe('a level a tool compares', () => {
  it('is drawn as it is and kept nowhere; the player’s next change ends it', () => {
    const { graphics, told, kept } = graphicsFixture();
    graphics.pick('high');
    graphics.choose('bloom', false);
    graphics.choose('textureMemory', 2);
    const before = kept.get('game:graphics');
    expect(graphics.compare('low')).toBe(true);
    expect(told).toMatchObject({ quality: 'low', choices: { textureMemory: 2 } });
    expect([graphics.level.id, graphics.custom, kept.get('game:graphics')]).toEqual(['low', false, before]);
    expect(graphics.compare('ultra')).toBe(false);
    graphics.choose('vignette', false);
    expect(told).toMatchObject({ quality: 'high', choices: { bloom: false, textureMemory: 2, vignette: false } });
  });
});

describe('what menus and settings fields read', () => {
  it('gives a project’s own menu the presets and every setting in words, the same object until something changed', () => {
    const { graphics } = graphicsFixture({ starts: 'medium' });
    const first = graphics.values();
    expect(first).toMatchObject({ preset: MEDIUM.name ?? MEDIUM.id, picked: { low: false, medium: true, high: false }, automatic: true, recommended: MEDIUM.name ?? MEDIUM.id, custom: false });
    expect(graphics.values()).toBe(first);
    graphics.choose('bloom', false);
    const next = graphics.values() as { settings: Record<string, string>; on: Record<string, boolean>; custom: boolean };
    expect([next.settings['bloom'], next.on['bloom'], next.settings['shadows'], next.custom]).toEqual(['Off', false, String(graphics.value('shadows')), true]);
  });

  it('gives a field what is in effect, as the field holds it', () => {
    const { graphics } = graphicsFixture({ starts: 'medium' });
    const named = { key: 'q', type: 'enum' as const, values: ['low', 'medium', 'high'], default: 'high', engine: 'quality' as const };
    expect(graphics.field(named)).toBe('medium');
    expect(graphics.field({ ...named, values: ['auto', 'low', 'medium', 'high'] })).toBe('auto');
    graphics.choose('renderScale', 0.75);
    expect(graphics.field({ key: 's', type: 'number', default: 1, engine: 'renderScale' })).toBe(0.75);
    expect(graphics.field({ key: 's', type: 'enum', values: ['0.5', '0.75', '1'], default: '1', engine: 'renderScale' })).toBe('0.75');
    expect(graphics.field({ key: 'b', type: 'bool', default: true, engine: 'bloom' })).toBe(true);
    expect(graphics.field({ key: 'm', type: 'number', default: 1, engine: 'music' })).toBeUndefined();
  });

  it('speaks before anything is drawn for what the player chose alone', () => {
    const fields = [
      { key: 'q', type: 'enum' as const, values: ['low', 'high'], default: 'high', engine: 'quality' as const },
      { key: 's', type: 'number' as const, default: 1, engine: 'renderScale' as const },
      { key: 'f', type: 'enum' as const, values: ['30', 'none'], default: 'none', engine: 'frameRateCap' as const },
    ];
    expect(keptGraphicsFields(fields, { quality: null, set: { frameRateCap: 30 } })).toEqual({ f: '30' });
    expect(keptGraphicsFields(fields, { quality: 'low', set: { renderScale: 0.5, frameRateCap: null } })).toEqual({ q: 'low', s: 0.5, f: 'none' });
  });
});

describe('the window and the brightness', () => {
  it('full screen is what the window is: an action turns it, a reload keeps no choice of it', () => {
    const window = { can: true, full: false, set: (full: boolean) => void (window.full = full), dispose: () => undefined };
    const { graphics, kept } = graphicsFixture({ window });
    const before = graphics.revision;
    expect(graphics.act({ setting: 'fullscreen' })).toBe(true);
    expect([window.full, graphics.value('fullscreen'), graphics.revision === before]).toEqual([true, true, false]);
    graphics.act({ setting: 'fullscreen', value: 'off' });
    expect(window.full).toBe(false);
    expect([...kept.values()].join()).not.toContain('fullscreen');
  });

  it('the picture is shown as bright as the player has it, also the next time, whatever the preset', () => {
    const seen: number[] = [];
    const brighten = (b: number): void => void seen.push(b);
    const first = graphicsFixture({ brighten });
    first.graphics.choose('brightness', 1.2);
    first.graphics.pick('low');
    expect([...new Set(seen)]).toEqual([1, 1.2]);
    graphicsFixture({ brighten, kept: first.kept });
    expect(seen.at(-1)).toBe(1.2);
  });
});
