/**
 * The damage card's edits: what each control sends, checked as the backend
 * reads it (the damage part's shape, and its ranges with a parent's fields
 * under it).
 */
import type { MaterialDef } from '@thirdlight/project-model';
import { validateVoxelDamage, voxelDamageProblems, type VoxelDamage } from '@thirdlight/project-model/voxel-damage';
import { describe, expect, it } from 'vitest';

import { damageMaterials, edgeShown, lookFits, lookRange, withCracks, withEdge, withHole, withInside, withLook, withLookFrom, withRubble, withRubbleShare } from './damage-edits';

/** The part as `setMaterial` takes it; fails on anything the rules refuse. */
function sent(d: VoxelDamage | undefined, inherited?: VoxelDamage): VoxelDamage {
  expect(d).toBeDefined();
  const errors: unknown[] = [];
  validateVoxelDamage(d, '/voxel/damage', errors as never);
  expect(errors).toEqual([]);
  expect(voxelDamageProblems({ ...inherited, ...d })).toEqual([]);
  return d!;
}

const BROKEN = withLook(undefined, undefined, 0, 'broken');
const WALL = withLook(BROKEN, undefined, 1, 'shattered');

const material = (materialId: string, name: string, voxel?: MaterialDef['voxel'], instanceOf?: string): MaterialDef => ({ materialId, name, ...(instanceOf === undefined ? { shader: 'standard', params: {}, textures: {} } : { instanceOf }), ...(voxel !== undefined ? { voxel } : {}) }) as unknown as MaterialDef;

describe('the damage card: looks', () => {
  it('a first look leaves room for cracks before it, and each next one starts half as far down', () => {
    expect(sent(BROKEN)).toEqual({ looks: [{ material: 'broken', from: 11 }] });
    expect(sent(WALL)).toEqual({ looks: [{ material: 'broken', from: 11 }, { material: 'shattered', from: 6 }] });
    let all: VoxelDamage | undefined;
    let looks = 0;
    for (; lookFits(all, undefined); looks += 1) all = withLook(all, undefined, looks, `look-${looks}`);
    expect(sent(all).looks!.map((l) => l.from)).toEqual([11, 6, 3, 2].slice(0, looks));
    // Full: one more changes nothing.
    expect(withLook(all, undefined, looks, 'another')).toBe(all);
  });

  it('swaps a look in place, and takes one out from between the others', () => {
    expect(sent(withLook(WALL, undefined, 0, 'chipped')).looks).toEqual([{ material: 'chipped', from: 11 }, { material: 'shattered', from: 6 }]);
    expect(sent(withLook(WALL, undefined, 0, '')).looks).toEqual([{ material: 'shattered', from: 6 }]);
  });

  it('holds a look between its neighbours, the cracks and the hole', () => {
    expect(lookRange(WALL, undefined, 0)).toEqual({ min: 7, max: 14 });
    expect(lookRange(WALL, undefined, 1)).toEqual({ min: 1, max: 10 });
    const spans = withHole(withCracks(WALL, undefined, 13), 2);
    expect(lookRange(spans, undefined, 0)).toEqual({ min: 7, max: 12 });
    expect(lookRange(spans, undefined, 1)).toEqual({ min: 3, max: 10 });
    expect(sent(withLookFrom(spans, 1, 3)).looks![1]).toEqual({ material: 'shattered', from: 3 });
    // No cracks at all: the first look may start at the first damage.
    expect(lookRange(withCracks(WALL, undefined, 0), undefined, 0).max).toBe(14);
  });

  it('holds the cracks above the first look it shows, its own or its parent\'s; 0 is none and empty the default', () => {
    expect(sent(withCracks(WALL, undefined, 5)).cracks).toBe(12);
    expect(sent(withCracks(WALL, undefined, 0)).cracks).toBe(0);
    expect(withCracks(withCracks(WALL, undefined, 13), undefined, undefined)).toEqual(WALL);
    expect(sent(withCracks(undefined, WALL, 3), WALL)).toEqual({ cracks: 12 });
  });

  it('cracks and a hole go with the last look; how it breaks, what is inside and the rubble stay', () => {
    const full = withRubble(withInside(withEdge(withHole(withCracks(BROKEN, undefined, 13), 2), 'rebar'), 'stone'), 'rubble');
    expect(sent(full)).toEqual({ cracks: 13, looks: [{ material: 'broken', from: 11 }], hole: 2, edge: 'rebar', inside: 'stone', rubble: { material: 'rubble' } });
    expect(sent(withLook(full, undefined, 0, ''))).toEqual({ edge: 'rebar', inside: 'stone', rubble: { material: 'rubble' } });
    expect(withLook(BROKEN, undefined, 0, '')).toBeUndefined();
  });

  it("an instance's own looks fit under its parent's cracks and over its hole", () => {
    const parent: VoxelDamage = { cracks: 9, looks: [{ material: 'broken', from: 8 }], hole: 5 };
    const own = withLook(undefined, parent, 0, 'painted-broken');
    expect(sent(own, parent)).toEqual({ looks: [{ material: 'painted-broken', from: 8 }] });
    const two = withLook(own, parent, 1, 'painted-shattered');
    expect(sent(two, parent).looks!.map((l) => l.from)).toEqual([8, 6]);
    // Nothing fits between 6 and the parent's hole at 5.
    expect(lookFits(two, parent)).toBe(false);
  });
});

describe('the damage card: the broken edge', () => {
  it('shows its own, its parent\'s, or ragged once it shows looks; empty takes it back', () => {
    expect([edgeShown(undefined, undefined), edgeShown(BROKEN, undefined), edgeShown(undefined, BROKEN)]).toEqual(['square', 'ragged', 'ragged']);
    const steel = withEdge(BROKEN, 'rebar');
    expect(sent(steel)).toEqual({ looks: [{ material: 'broken', from: 11 }], edge: 'rebar' });
    expect([edgeShown(undefined, steel), edgeShown(withEdge(undefined, 'square'), steel)]).toEqual(['rebar', 'square']);
    expect(withEdge(steel, undefined)).toEqual(BROKEN);
    expect(withEdge(withEdge(undefined, 'ragged'), undefined)).toBeUndefined();
  });

  it('names what is inside, and nothing again', () => {
    const stone = withInside(withEdge(undefined, 'ragged'), 'stone');
    expect(sent(stone)).toEqual({ edge: 'ragged', inside: 'stone' });
    expect(sent(withInside(stone, ''))).toEqual({ edge: 'ragged' });
  });
});

describe('the damage card: rubble', () => {
  it('names what it leaves, with a share of its own or the default, and nothing again', () => {
    const rubble = withRubble(undefined, 'rubble');
    expect(sent(rubble)).toEqual({ rubble: { material: 'rubble' } });
    const half = withRubbleShare(rubble, 0.5);
    expect(sent(half)).toEqual({ rubble: { material: 'rubble', share: 0.5 } });
    expect(sent(withRubble(half, 'gravel'))).toEqual({ rubble: { material: 'gravel', share: 0.5 } });
    expect(withRubbleShare(half, undefined)).toEqual({ rubble: { material: 'rubble' } });
    expect(withRubble(half, '')).toBeUndefined();
  });
});

describe('the damage card: what may be named', () => {
  it('offers the other voxel materials of the construction and terrain uses, variants by what they inherit', () => {
    const all = [
      material('wall', 'Wall', { id: 1, use: 'construction' }),
      material('rubble', 'Rubble', { id: 2, use: 'terrain' }),
      material('broken', 'Broken', { id: 3, use: 'construction' }),
      material('painted', 'Painted', { id: 4 }, 'broken'),
      material('lake', 'Lake', { id: 5, use: 'liquid' }),
      material('chair', 'Chair'),
    ];
    expect(damageMaterials(all, 'wall').map((m) => m.name)).toEqual(['Broken', 'Painted', 'Rubble']);
  });
});
