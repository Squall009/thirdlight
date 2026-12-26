/**
 * What is saved in Thirdlight Studio, as the editor lists it to be added:
 * which of it is shown, and what there is to say of one that has come. What
 * is built or strewn with, or marks a wall, is used in a tool of its own; a
 * person is told which.
 */
import { savedMatching, type StudioAddReport, type StudioSavedAsset, type StudioShelf } from '@thirdlight/protocol';

import { studioName } from './studio-assets';

export interface ShelfFilter {
  readonly search: string;
  /** Null: every family, every game. */
  readonly family: string | null;
  readonly game: string | null;
}

export const EVERYTHING: ShelfFilter = { search: '', family: null, game: null };

/** The saved ones that fit, the newest first. */
export const shelfList = (shelf: StudioShelf, f: ShelfFilter): readonly StudioSavedAsset[] =>
  savedMatching(shelf.assets, f.search).filter((a) => (f.family === null || a.family === f.family) && (f.game === null || a.game === f.game));

/** The games something is filed under, this project's own first. */
export function shelfGames(shelf: StudioShelf): readonly string[] {
  const all = [...new Set(shelf.assets.flatMap((a) => a.game ?? []))].sort((a, b) => a.localeCompare(b, 'en'));
  return [...all.filter((g) => g === shelf.game), ...all.filter((g) => g !== shelf.game)];
}

/** A few names as they are said in a sentence. */
const named = (names: readonly string[]): string => (names.length < 2 ? names.join() : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`);

/** What is done with an asset that is not simply placed: a sentence for each of the tools it is for. */
export function shelfUses({ materials, dressings }: Pick<StudioAddReport, 'materials' | 'dressings'>): string[] {
  const [walls, marks] = (['build', 'mark'] as const).map((use) => materials.filter((m) => m.use === use).map((m) => `\u201c${m.name}\u201d`)) as [string[], string[]];
  return [
    ...(walls.length > 0 ? [`To build with it, pick ${named(walls)} from the palette of Edit world.`] : []),
    ...(dressings.length > 0 ? ['It grows wherever a ground names it: choose it under Scatter in the ground\u2019s material.'] : []),
    ...(marks.length > 0 ? [`${marks.length === 1 ? 'Its mark is' : `Its ${marks.length} marks are`} in the palette of the decal tool.`] : []),
  ];
}

/** That an asset is in the project now, and where. */
export const addedLine = (asset: Pick<StudioSavedAsset, 'name'>, added: StudioAddReport): string =>
  `${studioName(asset)} is in the project${added.placed !== null ? ', placed where you were looking' : ''}. One undo takes it back.`;
