/** Changes of a Thirdlight Studio recipe: one thing at a time, and what belongs together as a whole. */
import { describe, expect, it } from 'vitest';

import type { StudioOpened, StudioRecipe } from './studio';
import { isStudioSwitch, studioRecipeChange as change } from './studio-recipe';

const RECIPE: StudioRecipe = { name: 'crate', kind: 'crate', seed: 7, settings: { width: 1, lid: 0 }, materials: { wood: { colour: null, wear: 0.5 }, iron: { colour: '#404040' } }, style: 'worn' };
const PRESET: StudioOpened['presets'][number] = { id: 'open', label: 'Open crate', settings: { width: 1.4, lid: 1 }, materials: { wood: { colour: '#aa8855', wear: 0.2 }, iron: { colour: null } } };

describe('a change of a recipe', () => {
  it('changes one thing and leaves the others as they came', () => {
    expect(change.setting('width', 2)(RECIPE)).toEqual({ ...RECIPE, settings: { width: 2, lid: 0 } });
    expect(change.colour('wood', '#ff0000')(RECIPE)).toEqual({ ...RECIPE, materials: { wood: { colour: '#ff0000', wear: 0.5 }, iron: { colour: '#404040' } } });
    expect(change.colour('iron', null)(RECIPE).materials['iron']).toEqual({ colour: null });
    expect(change.seed(8)(RECIPE)).toEqual({ ...RECIPE, seed: 8 });
  });

  it('takes a preset as a whole, and stays the same one of its sort', () => {
    expect(change.preset(PRESET)(RECIPE)).toEqual({ ...RECIPE, settings: PRESET.settings, materials: PRESET.materials });
  });

  it('knows a switch by the names of its choices', () => {
    expect([['Off', 'On'], ['Closed', 'Open'], []].map((choices) => isStudioSwitch({ choices }))).toEqual([true, false, false]);
  });
});
