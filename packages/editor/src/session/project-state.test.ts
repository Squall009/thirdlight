/** The editor's copy of the sprite sheets: read by id when something shows one, then kept as the project's by the changes that arrive. */
import type { ChangeData } from '@thirdlight/commands';
import type { SpriteSheet } from '@thirdlight/project-model';
import { spriteSheetDiff } from '@thirdlight/project-model/sprite-sheet-edit';
import { describe, expect, it } from 'vitest';

import { SessionProjectState } from './project-state';

class Copy extends SessionProjectState {
  read(sheet: SpriteSheet): void {
    this.holdRecords('spritesheet', [sheet as unknown as Record<string, unknown>]);
  }
  sheet(id: string): SpriteSheet | undefined {
    return this.heldRecord('spritesheet', id) as SpriteSheet | undefined;
  }
  took(change: unknown): boolean {
    return this.applyContentChange(change as ChangeData);
  }
}

const hero: SpriteSheet = {
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 16,
  pages: [{ color: 'hero-image', size: [64, 16] }],
  frames: [['a', 0, 0, 0, 16, 16], ['b', 0, 32, 0, 16, 16]],
  animations: [{ name: 'walk', loop: true, steps: [[100], [100]], directions: { front: ['a', 'b'] } }],
};

describe('the sprite sheets the editor has read', () => {
  it('follow an edit by what it changed, and come out as the project holds them', () => {
    const copy = new Copy();
    copy.read(hero);
    const edited: SpriteSheet = { ...hero, frames: [['a', 0, 0, 0, 16, 16], ['c', 0, 16, 0, 16, 16], ['b', 0, 32, 0, 16, 16]], animations: [{ name: 'idle', steps: [[500]], directions: { front: ['c'] } }, ...hero.animations] };
    expect(copy.took({ type: 'editSpriteSheet', sheetId: 'hero', patch: spriteSheetDiff(hero, edited) })).toBe(true);
    // In the project's order, not with the new ones at the end.
    expect(copy.sheet('hero')).toEqual(edited);
    // The undo carries the way back.
    copy.took({ type: 'editSpriteSheet', sheetId: 'hero', patch: spriteSheetDiff(edited, hero) });
    expect(copy.sheet('hero')).toEqual(hero);
    // What was read is a copy of its own.
    expect(copy.sheet('hero')).not.toBe(hero);
  });

  it('take a whole sheet, let go of a deleted one, and leave one nothing has read for later', () => {
    const copy = new Copy();
    expect(copy.took({ type: 'editSpriteSheet', sheetId: 'hero', patch: { name: 'Knight' } })).toBe(true);
    expect(copy.sheet('hero')).toBeUndefined();
    copy.took({ type: 'setSpriteSheet', sheetId: 'hero', previous: null, next: hero });
    expect(copy.sheet('hero')).toEqual(hero);
    copy.took({ type: 'setSpriteSheet', sheetId: 'hero', previous: hero, next: null });
    expect(copy.sheet('hero')).toBeUndefined();
    // One of many things deleted at once.
    copy.read(hero);
    copy.took({ type: 'deleteResources', removed: [{ kind: 'asset', ids: ['hero-image'] }, { kind: 'spritesheet', ids: ['cape', 'hero'] }], restored: [], folders: [], kept: [], keptCount: 0 });
    expect(copy.sheet('hero')).toBeUndefined();
  });
});
