import { describe, expect, it } from 'vitest';

import type { ModelErrorV2 } from './errors';
import { SAVE_LIMITS, SETTINGS_ENGINE_BINDINGS, canonicalSaveSchema, drivingField, lookSettingsOf, saveSlotMetaProblem, settingsDocumentOf, validateSaveSchema, type SaveSchema } from './save-schema';

const problems = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateSaveSchema(v, '/saveSchema', errors);
  return errors.map((e) => e.path);
};

describe('the project save schema', () => {
  it('accepts a full schema and canonicalizes it', () => {
    const s: SaveSchema = {
      settings: [
        { key: 'music', type: 'number', default: 0.5, engine: 'music' },
        { key: 'quality', type: 'enum', values: ['low', 'high'], default: 'high', engine: 'quality' },
        { key: 'subtitles', type: 'bool', default: true, label: 'Subtitles' },
      ],
      sections: ['storage', 'grid'],
      migrations: [{ name: 'v2to3', from: 2 }, { from: 1, name: 'v1to2' }],
      slots: 12,
      version: 3,
      thumbnail: { width: 160, height: 90, format: 'webp', quality: 0.7 },
    };
    expect(problems(s)).toEqual([]);
    const c = canonicalSaveSchema(s);
    expect(Object.keys(c)).toEqual(['version', 'slots', 'migrations', 'sections', 'thumbnail', 'settings']);
    expect(c.sections).toEqual(['grid', 'storage']);
    expect(c.migrations!.map((m) => m.from)).toEqual([1, 2]);
  });

  it('enforces the engine caps and shapes', () => {
    expect(problems({ version: 1, slots: SAVE_LIMITS.slots + 1 })).toEqual(['/saveSchema/slots']);
    expect(problems({ version: 0, slots: 1 })).toEqual(['/saveSchema/version']);
    expect(problems({ version: 2, slots: 1, migrations: [{ from: 2, name: 'x' }] })).toEqual(['/saveSchema/migrations/0/from']);
    expect(problems({ version: 3, slots: 1, migrations: [{ from: 1, name: 'a' }, { from: 1, name: 'b' }] })).toEqual(['/saveSchema/migrations/1/from']);
    expect(problems({ version: 1, slots: 1, sections: ['grid', 'nope'] })).toEqual(['/saveSchema/sections/1']);
    expect(canonicalSaveSchema({ version: 1, slots: 1, sections: ['grid', 'grid'] }).sections).toEqual(['grid']);
    expect(problems({ version: 1, slots: 1, thumbnail: { width: 1024, height: 90, format: 'jpeg' } })).toEqual(['/saveSchema/thumbnail/width']);
    expect(problems({ version: 1, slots: 1, extra: 1 })).toEqual(['/saveSchema/extra']);
    // A volume binding is a 0–1 number; a default must fit its field.
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'v', type: 'bool', default: true, engine: 'sfx' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'v', type: 'number', default: 2, engine: 'sfx' }] })).toEqual(['/saveSchema/settings/0/default']);
    // The master and the voice volume are volume bindings like the buses (0–1 implied).
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'm', type: 'number', default: 0.7, engine: 'master' }, { key: 'v', type: 'number', default: 1, engine: 'voice' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'm', type: 'number', default: 1.5, engine: 'master' }] })).toEqual(['/saveSchema/settings/0/default']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'v', type: 'enum', values: ['a'], default: 'a', engine: 'voice' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', type: 'bool', default: true }, { key: 'a', type: 'bool', default: false }] })).toEqual(['/saveSchema/settings/1/key']);
    // The frame-rate cap is an enum of 30, 60, 120 and none (any of them), never a number field.
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'fps', type: 'enum', values: ['30', '60', 'none'], default: 'none', engine: 'frameRateCap' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'fps', type: 'enum', values: ['30', '45'], default: '30', engine: 'frameRateCap' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'fps', type: 'number', default: 60, engine: 'frameRateCap' }] })).toEqual(['/saveSchema/settings/0/engine']);
    // Render settings: AO an enum of off/ssao/gtao, the render scale a number inside 0.5–1, dynamic resolution and sharp pixels a bool.
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'ao', type: 'enum', values: ['off', 'ssao', 'gtao'], default: 'ssao', engine: 'ambientOcclusion' }, { key: 'scale', type: 'number', min: 0.5, max: 1, default: 1, engine: 'renderScale' }, { key: 'drs', type: 'bool', default: false, engine: 'dynamicResolution' }, { key: 'sharp', type: 'bool', default: true, engine: 'sharpPixels' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'ao', type: 'enum', values: ['off', 'hbao'], default: 'off', engine: 'ambientOcclusion' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'scale', type: 'number', min: 0.25, max: 1, default: 1, engine: 'renderScale' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'scale', type: 'number', default: 1, engine: 'renderScale' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'drs', type: 'number', default: 1, engine: 'dynamicResolution' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'sharp', type: 'number', default: 1, engine: 'sharpPixels' }] })).toEqual(['/saveSchema/settings/0/engine']);
    // The texture memory: a number field inside 1–PLAYER_MEMORY_SCALE_MAX (a scale of the texture budgets).
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'texmem', type: 'number', min: 1, max: 4, default: 1, engine: 'textureMemory' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'texmem', type: 'number', min: 0.5, max: 4, default: 1, engine: 'textureMemory' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'texmem', type: 'number', min: 1, max: 8, default: 1, engine: 'textureMemory' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'texmem', type: 'enum', values: ['a'], default: 'a', engine: 'textureMemory' }] })).toEqual(['/saveSchema/settings/0/engine']);
    // Every graphics setting may be a field: a switch, a number inside its range, or a list of its values.
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', type: 'bool', default: true, engine: 'bloom' }, { key: 'b', type: 'enum', values: ['512', '4096'], default: '512', engine: 'shadows' }, { key: 'c', type: 'number', min: 0.5, max: 2, default: 1, engine: 'drawDistance' }, { key: 'd', type: 'enum', values: ['0.5', '1', '1.5'], default: '1', engine: 'modelDetail' }, { key: 'e', type: 'enum', values: ['auto', '1', '4'], default: 'auto', engine: 'textureMemory' }, { key: 'f', type: 'enum', values: ['off', 'medium'], default: 'off', engine: 'reflections' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', type: 'enum', values: ['on', 'off'], default: 'on', engine: 'bloom' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', type: 'number', min: 512, max: 4096, default: 512, engine: 'shadows' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', type: 'enum', values: ['off', 'ultra'], default: 'off', engine: 'reflections' }] })).toEqual(['/saveSchema/settings/0/engine']);
    // The pad button style: an enum of the pad styles (any of them), never another choice or type.
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'pads', type: 'enum', values: ['auto', 'xbox', 'playstation', 'switch', 'generic'], default: 'auto', engine: 'padStyle' }] })).toEqual([]);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'pads', type: 'enum', values: ['auto', 'sega'], default: 'auto', engine: 'padStyle' }] })).toEqual(['/saveSchema/settings/0/engine']);
    expect(problems({ version: 1, slots: 1, settings: [{ key: 'pads', type: 'string', default: 'auto', engine: 'padStyle' }] })).toEqual(['/saveSchema/settings/0/engine']);
  });

  it.each(['rumble', 'triggerEffects'])('how strongly the gamepad answers (%s) is a checkbox or a strength from 0 to 1', (engine) => {
    const field = (f: object): string[] => problems({ version: 1, slots: 1, settings: [{ key: 'pad', engine, ...f }] });
    expect(field({ type: 'bool', default: true })).toEqual([]);
    expect(field({ type: 'number', default: 0.5 })).toEqual([]);
    expect(field({ type: 'number', min: 0.25, max: 0.75, default: 0.5 })).toEqual([]);
    expect(field({ type: 'number', default: 1.5 })).toEqual(['/saveSchema/settings/0/default']);
    expect(field({ type: 'number', min: 0, max: 100, default: 1 })).toEqual(['/saveSchema/settings/0/engine']);
    expect(field({ type: 'enum', values: ['on', 'off'], default: 'on' })).toEqual(['/saveSchema/settings/0/engine']);
  });

  it('has a sound field for each engine setting one can drive', () => {
    for (const engine of SETTINGS_ENGINE_BINDINGS) {
      expect(problems({ version: 1, slots: 1, settings: [{ key: 'a', ...drivingField(engine), engine }] }), engine).toEqual([]);
    }
    expect(drivingField('quality', [{ id: 'potato' }, { id: 'ultra' }])).toEqual({ type: 'enum', values: ['auto', 'potato', 'ultra'], default: 'auto' });
    expect(drivingField('frameRateCap')).toEqual({ type: 'enum', values: ['30', '60', '120', 'none'], default: 'none' });
    expect(drivingField('renderScale')).toMatchObject({ type: 'number', min: 0.5, max: 1 });
  });

  it('a field may drive how the player looks around: a number of times as fast, or a switch', () => {
    const f = (field: object): string[] => problems({ version: 1, slots: 1, settings: [{ key: 'k', ...field }] });
    expect(f({ type: 'number', default: 1, min: 0.5, max: 2, engine: 'stickLookSpeed' })).toEqual([]);
    expect(f({ type: 'number', default: 1, max: 9, engine: 'mouseLookSpeed' })).toEqual(['/saveSchema/settings/0/engine']);
    expect(f({ type: 'number', default: 9, engine: 'mouseLookSpeed' })).toEqual(['/saveSchema/settings/0/default']);
    expect(f({ type: 'number', default: 0, engine: 'stickLookInvert' })).toEqual(['/saveSchema/settings/0/engine']);
    const fields: SaveSchema['settings'] = [{ key: 'pad', type: 'number', default: 1, engine: 'stickLookSpeed' }, { key: 'flip', type: 'bool', default: false, engine: 'mouseLookInvert' }];
    expect(lookSettingsOf(fields, settingsDocumentOf(fields, { pad: 1.5, flip: true }))).toEqual({ stick: { speed: 1.5, invert: false }, mouse: { speed: 1, invert: true } });
  });

  it('a settings document keeps stored values that still fit, defaults for the rest', () => {
    const fields: SaveSchema['settings'] = [
      { key: 'volume', type: 'number', default: 0.8, engine: 'music' },
      { key: 'difficulty', type: 'enum', values: ['easy', 'hard'], default: 'easy' },
      { key: 'name', type: 'string', default: '' },
    ];
    expect(settingsDocumentOf(fields!, { volume: 3, difficulty: 'hard', name: 7, stray: 1 })).toEqual({ volume: 0.8, difficulty: 'hard', name: '' });
    expect(settingsDocumentOf(fields!, null)).toEqual({ volume: 0.8, difficulty: 'easy', name: '' });
  });

  it('a slot\'s own meta is bounded by its bytes, not by how many fields it has', () => {
    expect(saveSlotMetaProblem(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`field_${i}`, `value ${i}`])))).toBeNull();
    expect(saveSlotMetaProblem({ portrait: 'p'.repeat(SAVE_LIMITS.metaBytes - 20) })).toBeNull();
    // Measured in UTF-8: 1,400 euro signs are 4,200 bytes.
    const over = saveSlotMetaProblem({ motto: '\u20ac'.repeat(1400) });
    expect(over).toContain(`over the ${SAVE_LIMITS.metaBytes}-byte budget`);
    expect(over).toContain('4212 bytes');
    expect(saveSlotMetaProblem({ '1st': 'x' })).toContain('is not a name');
    expect(saveSlotMetaProblem({ hp: 3 })).toContain('is not text');
  });
});
