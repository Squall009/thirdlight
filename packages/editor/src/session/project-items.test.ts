import { describe, expect, it } from 'vitest';

import type { DeleteResourcesChange } from '@thirdlight/commands';

import { deleteQuestion, deleteResult, docKeysOfItem, freeItemId, goneIn, idFromName, keysLeft, takenOut, tookAlong } from './project-items';

describe('a new item\'s id', () => {
  it('comes from its name in the id syntax, or the fallback when the name has none', () => {
    expect(idFromName('Main HUD', 'ui')).toBe('main-hud');
    expect(idFromName('  !!!  ', 'ui')).toBe('ui');
    expect(idFromName('Water_2 (copy)', 'material')).toBe('water_2-copy');
    expect(idFromName('x'.repeat(80), 'g')).toHaveLength(56);
  });

  it('is numbered past every id the index already has, asking in batches', async () => {
    const taken = new Set(['effect', ...Array.from({ length: 70 }, (_, i) => `effect-${i + 2}`)]);
    const asked: number[] = [];
    const id = await freeItemId('Effect', 'fx', async (ids) => {
      asked.push(ids.length);
      return new Set(ids.filter((x) => taken.has(x)));
    });
    expect(id).toBe('effect-72');
    // Two batches of candidates, never one lookup per candidate.
    expect(asked).toEqual([64, 64]);
    expect(await freeItemId('Fresh', 'fx', async () => new Set())).toBe('fresh');
  });
});

describe('a batch delete', () => {
  const change: DeleteResourcesChange = {
    type: 'deleteResources',
    removed: [{ kind: 'asset', ids: ['rock', 'step'] }, { kind: 'behavior', ids: ['door'] }],
    restored: [],
    folders: [{ from: 'assets/old', to: null }, { from: 'assets/old/sub', to: null }],
    kept: [{ kind: 'asset', id: 'crate', why: 'used' }],
    keptCount: 1,
  };

  it('leaves chosen what it kept: an asset by any of its kinds, a folder by any above it', () => {
    expect(keysLeft(['model:rock', 'audio:step', 'model:crate', 'behavior:door', 'material:rock', 'folder:assets/old', 'folder:assets/old/sub', 'folder:assets/older'], change)).toEqual(['model:crate', 'material:rock', 'folder:assets/older']);
    expect(goneIn(change).item({ kind: 'asset', id: 'step' })).toBe(true);
  });

  it('closes a script\'s tab as a script and as a graph', () => {
    expect(docKeysOfItem({ kind: 'behavior', id: 'door' }).sort()).toEqual(['script:door', 'visual-script:door']);
    expect(docKeysOfItem({ kind: 'asset', id: 'rock' })).toEqual([]);
  });

  it('asks with what goes, a folder with the number of items in it once that is known', () => {
    const items = Array.from({ length: 5000 }, (_, i) => ({ kind: 'texture', id: `t${i}` }));
    expect(deleteQuestion({ items, folders: [] }, 0)).toBe('Delete 5,000 items?');
    expect(deleteQuestion({ items: [], folders: ['assets/old'] }, null)).toBe('Delete the folder “assets/old” and everything in it?');
    expect(deleteQuestion({ items: [], folders: ['assets/old'] }, 1)).toBe('Delete the folder “assets/old” and the 1 item in it?');
    expect(deleteQuestion({ items: [], folders: ['assets/old'] }, 0)).toBe('Delete the folder “assets/old”?');
    expect(deleteQuestion({ items: items.slice(0, 1), folders: ['a', 'b'] }, 1204)).toBe('Delete 1 item and 2 folders and the 1,204 items in them?');
  });

  it('says how much went', () => {
    expect(deleteResult(change)).toBe('Deleted 3 items and 2 folders. One undo brings them back.');
    expect(deleteResult({ ...change, removed: [{ kind: 'asset', ids: ['rock'] }], folders: [] })).toBe('Deleted 1 item. One undo brings it back.');
  });
});

describe('the delete of one item', () => {
  it('took out that item, or a model with what its import made, and says what went along', () => {
    const rock = { kind: 'model', id: 'rock' };
    const alone = takenOut(rock, { type: 'removeAsset' });
    expect(goneIn(alone).item(rock)).toBe(true);
    expect(goneIn(alone).item({ kind: 'material', id: 'rock' })).toBe(false);
    expect(tookAlong(rock, alone)).toBeNull();
    const door = { kind: 'behavior', id: 'door' };
    expect(goneIn(takenOut(door, { type: 'publishBehavior' })).item(door)).toBe(true);

    const ada = { kind: 'model', id: 'ada' };
    const along = (materials: string[], pictures: string[]) => takenOut(ada, { type: 'deleteResources', removed: [{ kind: 'asset', ids: ['ada', ...pictures] }, { kind: 'material', ids: materials }], restored: [], folders: [], kept: [], keptCount: 0 } as DeleteResourcesChange);
    const both = along(['ada-hair', 'graph-1'], ['strands']);
    expect(goneIn(both).item({ kind: 'texture', id: 'strands' })).toBe(true);
    expect(tookAlong(ada, both)).toBe('Deleted ada with the 2 materials and 1 picture its import made for it. One undo brings them back.');
    expect(tookAlong(ada, along([], ['skin', 'strands']))).toBe('Deleted ada with the 2 pictures its import made for it. One undo brings them back.');
  });
});
