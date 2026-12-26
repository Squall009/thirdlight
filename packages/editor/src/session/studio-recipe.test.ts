/** A recipe of Thirdlight Studio's as sliders and menus: the same groups, numbers and words as in Studio. */
import { studioRecipeChange, type StudioMade, type StudioOpened, type StudioRecipe, type StudioRecipeSetting } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import { anotherSeed, madeLine, presetOf, readingOf, settingGroups, tweakLine, valueText, whereKept } from './studio-recipe';
import type { Tweak, TweakModel } from './studio-tweak';

const setting = (id: string, more: Partial<StudioRecipeSetting> = {}): StudioRecipeSetting => ({ id, label: id, group: 'Shape', min: 0, max: 1, start: 0, step: 0.01, unit: '', main: true, choices: [], ...more });
const RECIPE: StudioRecipe = { name: 'crate', kind: 'crate', seed: 7, settings: { width: 1, lid: 0 }, materials: { wood: { colour: null, wear: 0.5 }, iron: { colour: '#404040' } } };
const PRESET: StudioOpened['presets'][number] = { id: 'open', label: 'Open crate', settings: { width: 1.4, lid: 1 }, materials: { wood: { colour: '#aa8855', wear: 0.2 }, iron: { colour: null } } };
const MADE: StudioMade = { files: [{ name: 'crate.glb', sha256: 'a', bytes: 1.5 * 2 ** 20 }, { name: 'crate_mask.png', sha256: 'b', bytes: 2 ** 19 }], triangles: { '': 1240 }, warnings: [] };

describe('a recipe as sliders and menus', () => {
  it('keeps the groups in the order of the settings, with the ones that matter most first', () => {
    const groups = settingGroups([setting('width'), setting('rust', { group: 'Wear' }), setting('bevel', { main: false }), setting('height')]);
    expect(groups.map((g) => [g.name, g.main.map((s) => s.id), g.more.map((s) => s.id)])).toEqual([
      ['Shape', ['width', 'height'], ['bevel']],
      ['Wear', ['rust'], []],
    ]);
  });

  it('reads a number as Studio does: in its unit, as a count, or as a share of a hundred', () => {
    expect(readingOf(setting('width', { unit: 'm' }))).toEqual({ scale: 1, step: 0.01, unit: 'm' });
    expect(readingOf(setting('tilt', { unit: 'degrees', step: 1 }))).toEqual({ scale: 1, step: 1, unit: '°' });
    expect(readingOf(setting('rocks', { step: 1, max: 12 }))).toEqual({ scale: 1, step: 1 });
    expect(readingOf(setting('rust'))).toEqual({ scale: 100, step: 1 });
    expect([valueText(setting('width', { unit: 'm' }), 1.25), valueText(setting('tilt', { unit: 'degrees' }), 12), valueText(setting('size', { unit: 'x' }), 1.5), valueText(setting('rust'), 0.35)]).toEqual(['1.25 m', '12°', '1.5 ×', '35']);
    expect(valueText(setting('lid', { choices: ['Closed', 'Open'] }), 1)).toBe('Open');
  });

  it('knows the preset a recipe has, whichever one of its sort it is', () => {
    const recipe = studioRecipeChange.preset(PRESET)(RECIPE);
    expect([presetOf(recipe, [PRESET])?.id, presetOf(RECIPE, [PRESET]), presetOf(studioRecipeChange.setting('lid', 0)(recipe), [PRESET])]).toEqual(['open', undefined, undefined]);
  });

  it('never offers the same one again as another one', () => {
    expect([anotherSeed(7, () => 0), anotherSeed(1, () => 0)]).toEqual([1, 2]);
  });
});

describe('what is said of an asset while it is changed', () => {
  const model = (stage: TweakModel['stage']): TweakModel => ({ stage, digest: '0'.repeat(64), bytes: new Uint8Array() });
  const opened: StudioOpened = { path: 'art/crate.studio.json', recipe: RECIPE, saved: null, label: 'Crate', pack: false, settings: [], slots: [], presets: [] };
  const tweak = (more: Partial<Tweak> = {}): Tweak => ({ path: opened.path, opened, recipe: RECIPE, changed: true, differs: true, alone: null, placed: null, made: null, applying: false, problem: null, ...more });

  it('says how the finished asset weighs', () => {
    expect(madeLine(MADE)).toBe('1,240 triangles, 2.0 MB');
    expect(madeLine({ ...MADE, triangles: { a: 300, b: 1500, c: 900 } })).toBe('3 pieces of 300 to 1,500 triangles, 2.0 MB');
    expect(madeLine({ ...MADE, triangles: { a: 300, b: 300 } })).toBe('2 pieces of 300 triangles, 2.0 MB');
    expect(madeLine({ ...MADE, triangles: {} })).toBe('2.0 MB');
  });

  it('says where changed settings are kept', () => {
    expect(whereKept({ ...opened, saved: { name: 'old crate', version: 3 } })).toBe('Changed settings are saved in Studio too, as version 4 of “old crate”.');
    expect(whereKept(opened)).toBe('Changed settings are kept with this project alone: Studio has none saved for it.');
  });

  it('says how far it is', () => {
    expect(tweakLine(tweak({ opened: null, recipe: null, changed: false, differs: false }))).toBe('Asking Studio for its settings…');
    expect(tweakLine(tweak({ changed: false, differs: false }))).toBe('This is how it is in the project. Nothing changes there until you apply it.');
    expect(tweakLine(tweak())).toBe('Being drawn…');
    expect(tweakLine(tweak({ alone: model('rough') }))).toBe('A rough shape. The finished one is being made…');
    expect(tweakLine(tweak({ alone: model('finished'), made: MADE }))).toBe('This is how the game gets it: 1,240 triangles, 2.0 MB.');
    expect(tweakLine(tweak({ alone: model('finished'), made: MADE, applying: true }))).toBe('It is on its way into the project…');
  });

  it('says what is wrong', () => {
    expect(tweakLine(tweak({ opened: null, recipe: null, changed: false, differs: false, problem: { refused: true, why: 'this one is changed in Studio itself' } }))).toBe('Its settings cannot be read: This one is changed in Studio itself.');
    expect(tweakLine(tweak({ problem: { refused: true, why: 'it is too thin' } }))).toBe('It cannot be made by these settings: It is too thin.');
    // Not the settings' fault.
    expect(tweakLine(tweak({ problem: { refused: false, why: 'Studio cannot be asked: nothing is running there' } }))).toBe('Studio cannot be asked: nothing is running there.');
  });
});
