/** What each edit of the quality presets makes of the project's environment. */
import { describe, expect, it } from 'vitest';

import { DEFAULT_QUALITY_LEVELS, graphicsBaseOf, SETTINGS_ENGINE_BINDINGS, validateUiDocuments, type EnvironmentConfig, type QualityLevelConfig } from '@thirdlight/project-model';

import { engineSettingLabel, engineSettingValues } from './engine-settings';
import { addLevel, editLevel, isOffered, moveLevel, removeLevel, renameLevel, setLevelGraphics, setOffered, withLevels, withMenu } from './quality-presets';

const BASE = graphicsBaseOf({});
const LOOKS: EnvironmentConfig = { presets: [{ presetId: 'night', name: 'Night' }] };
const ids = (env: EnvironmentConfig): string[] | undefined => env.qualityLevels?.map((l) => l.id);
const level = (env: EnvironmentConfig, id: string): QualityLevelConfig => env.qualityLevels!.find((l) => l.id === id)!;

describe('editing the quality presets', () => {
  it('starts from the engine’s, and leaves the project without a list where it leads back to them', () => {
    const own = setLevelGraphics(LOOKS, 'high', 'shadows', 2048, BASE);
    expect(own).toEqual({ ...LOOKS, qualityLevels: DEFAULT_QUALITY_LEVELS.map((l) => (l.id === 'high' ? { ...l, shadowMapSize: 2048 } : l)) });
    expect(setLevelGraphics(own, 'high', 'shadows', undefined, BASE)).toEqual(LOOKS);
    expect(withLevels(own, null)).toEqual(LOOKS);
    // The engine's own are never written to.
    expect(DEFAULT_QUALITY_LEVELS[2]).not.toHaveProperty('shadowMapSize');
  });

  it('keeps the game starting at a level it has', () => {
    const env: EnvironmentConfig = { quality: 'medium' };
    const renamed = renameLevel(env, 'medium', 'normal', BASE);
    expect([renamed.quality, ids(renamed)]).toEqual(['normal', ['low', 'normal', 'high']]);
    expect(removeLevel(renamed, 'normal')).toEqual({ qualityLevels: [DEFAULT_QUALITY_LEVELS[0], DEFAULT_QUALITY_LEVELS[2]] });
    expect(editLevel(env, 'low', (l) => ({ ...l, name: 'Fast' })).quality).toBe('medium');
  });

  it('draws the same under another id, where the project sets the scale', () => {
    const base = graphicsBaseOf({ render_scale: 1 });
    expect(level(renameLevel(null, 'low', 'potato', base), 'potato')).not.toHaveProperty('renderScale');
    expect(level(renameLevel(null, 'low', 'potato', BASE), 'potato').renderScale).toBe(DEFAULT_QUALITY_LEVELS[0]!.renderScale);
  });

  it('adds one above the others that is as the highest, and moves them', () => {
    const more = addLevel(null, BASE);
    expect(more.qualityLevels![3]).toEqual({ ...DEFAULT_QUALITY_LEVELS[2], id: 'level4', name: 'Preset 4' });
    expect(ids(addLevel(moveLevel(more, 'level4', -1), BASE))).toEqual(['low', 'medium', 'level4', 'high', 'level5']);
    expect(moveLevel(LOOKS, 'low', -1)).toEqual(LOOKS);
  });
});

describe('the project’s say over the engine’s menu', () => {
  it('leaves settings out and offers them again, and is nothing where it says nothing', () => {
    const less = setOffered(LOOKS, ['bloom', 'renderScale'], false);
    // By the order of the table.
    expect(less.graphicsMenu).toEqual({ hidden: ['renderScale', 'bloom'] });
    expect([isOffered(less, 'bloom'), isOffered(less, 'shadows')]).toEqual([false, true]);
    expect(setOffered(less, ['bloom'], true).graphicsMenu).toEqual({ hidden: ['renderScale'] });
    const quiet = withMenu(less, { ...less.graphicsMenu, inPauseMenu: false });
    expect(setOffered(quiet, ['bloom', 'renderScale'], true)).toEqual({ ...LOOKS, graphicsMenu: { inPauseMenu: false } });
    expect(withMenu(quiet, { inPauseMenu: true })).toEqual(LOOKS);
  });
});

describe('the engine settings a button sets', () => {
  it('have names, and values a UI document may hold', () => {
    const levels = [{ id: 'potato' }, { id: 'ultra', name: 'Ultra' }];
    for (const setting of SETTINGS_ENGINE_BINDINGS) {
      expect(engineSettingLabel(setting), setting).not.toBe(setting);
      const values = engineSettingValues(setting, levels);
      const errors: unknown[] = [];
      const onClick = values.map(({ value }) => ({ do: 'engine', action: 'setSetting', setting, value }));
      validateUiDocuments(
        onClick.map((action, i) => ({ uiDocumentId: `d${i}`, name: 'D', root: { type: 'button', text: 'x', onClick: action } })),
        '/uiDocuments',
        errors as never,
      );
      expect(errors, setting).toEqual([]);
    }
    expect(engineSettingValues('quality', levels).map((v) => v.label)).toEqual(['Automatic', 'potato', 'Ultra']);
    expect(engineSettingValues('music', levels)).toEqual([]);
  });
});
