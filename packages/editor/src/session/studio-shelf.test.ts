/** The list of what is saved in Thirdlight Studio: what of it is shown, and what is said of one that has come. */
import type { StudioAddReport, StudioSavedAsset, StudioShelf } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import { addedLine, EVERYTHING, shelfGames, shelfList, shelfUses } from './studio-shelf';

const saved = (name: string, more: Partial<StudioSavedAsset> = {}): StudioSavedAsset => ({ name, version: 1, label: 'Lamp', family: 'Lights', game: null, savedAt: 0, picture: true, here: null, ...more });
const shelf: StudioShelf = {
  families: ['Plants', 'Lights'],
  game: 'mine',
  assets: [saved('street_lamp', { game: 'mine' }), saved('hall_lamp'), saved('old_oak', { label: 'Broadleaf tree', family: 'Plants', game: 'another' }), saved('fir', { label: 'Conifer', family: 'Plants', game: 'mine' })],
};
const added = (more: Partial<StudioAddReport> = {}): StudioAddReport => ({ path: 'assets/a/a.studio.json', name: 'a', assetIds: ['a'], prefabId: null, materials: [], voxelKits: [], dressings: [], placed: null, notes: [], revision: 1, ...more });

describe('the list of what is saved in Studio', () => {
  const names = (f: Partial<typeof EVERYTHING>): string[] => shelfList(shelf, { ...EVERYTHING, ...f }).map((a) => a.name);

  it('is everything as Studio lists it, and what a search, a family and a game leave of it together', () => {
    expect(names({})).toEqual(['street_lamp', 'hall_lamp', 'old_oak', 'fir']);
    expect(names({ search: 'lamp' })).toEqual(['street_lamp', 'hall_lamp']);
    expect(names({ family: 'Plants' })).toEqual(['old_oak', 'fir']);
    expect(names({ game: 'mine' })).toEqual(['street_lamp', 'fir']);
    expect(names({ game: 'mine', family: 'Plants', search: 'tree' })).toEqual([]);
  });

  it('can be narrowed to the games something is filed under, this one first', () => {
    expect(shelfGames(shelf)).toEqual(['mine', 'another']);
    expect(shelfGames({ ...shelf, game: 'a new one' })).toEqual(['another', 'mine']);
    expect(shelfGames({ ...shelf, assets: [saved('hall_lamp')] })).toEqual([]);
  });
});

describe('what is said of an asset that has come', () => {
  it('is where it is, and that one undo takes it back', () => {
    expect(addedLine(saved('street_lamp'), added({ placed: 'e1' }))).toBe('Street lamp is in the project, placed where you were looking. One undo takes it back.');
    expect(addedLine(saved('old_oak'), added())).toBe('Old oak is in the project. One undo takes it back.');
    expect(shelfUses(added({ materials: [{ materialId: 'lamp-glass', name: 'glass', use: null }] }))).toEqual([]);
  });

  it('is the tool it is for, where it is built or strewn with, or marks a wall', () => {
    const material = (name: string, use: 'build' | 'mark' | null) => ({ materialId: name, name, use });
    expect(shelfUses({ materials: [material('inn: wall', 'build'), material('inn: trim', null), material('inn: base', 'build'), material('inn: roof', 'build')], dressings: [] })).toEqual(['To build with it, pick “inn: wall”, “inn: base” or “inn: roof” from the palette of Edit world.']);
    expect(shelfUses({ materials: [material('blades', null)], dressings: ['meadow'] })).toEqual([expect.stringContaining('under Scatter')]);
    expect(shelfUses({ materials: [material('arrow', 'mark')], dressings: [] })).toEqual(['Its mark is in the palette of the decal tool.']);
    expect(shelfUses({ materials: [material('one', 'mark'), material('sheet', null), material('two', 'mark')], dressings: [] })).toEqual(['Its 2 marks are in the palette of the decal tool.']);
  });
});
