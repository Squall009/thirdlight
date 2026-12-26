/**
 * What a change of a Thirdlight Studio recipe is, the same for everyone who
 * makes one: the editor's sliders and an agent.
 */
import type { StudioOpened, StudioRecipe, StudioRecipeSetting } from './studio';

export type StudioRecipeChange = (recipe: StudioRecipe) => StudioRecipe;

export const studioRecipeChange = {
  setting: (id: string, value: number): StudioRecipeChange => (r) => ({ ...r, settings: { ...r.settings, [id]: value } }),
  /** Give a material a colour (null: its own again). */
  colour: (slot: string, colour: string | null): StudioRecipeChange => (r) => ({ ...r, materials: { ...r.materials, [slot]: { ...r.materials[slot], colour } } }),
  /** Another one of the same sort. */
  seed: (seed: number): StudioRecipeChange => (r) => ({ ...r, seed }),
  /** A preset is every setting and every material; it is still the same one of its sort (the seed). */
  preset: (preset: StudioOpened['presets'][number]): StudioRecipeChange => (r) => ({ ...r, settings: preset.settings, materials: preset.materials }),
} as const;

/** Two choices with these names are a switch. */
export const isStudioSwitch = (s: Pick<StudioRecipeSetting, 'choices'>): boolean => s.choices.join() === 'Off,On';
