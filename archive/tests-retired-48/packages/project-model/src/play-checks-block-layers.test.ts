/**
 * Archived in 48.2 (block layers removed): cases moved out of play-checks.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { playChecks } from './play-checks';
import type { SceneV4 } from './types-v3';

describe('play-checks.test.ts: block layers (retired)', () => {
  it('a block layer whose cut-aways, kits or walk name a region it does not have, or a kit no block type has, is a warning', () => {
    const layer = (blockLayer: Record<string, unknown>) => ({ id: 'ground', components: { transform: T, blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [8, 8, 8] }, ...blockLayer } } });
    const withRegions = (s: SceneV4, ids: string[]): SceneV4 => ({ ...s, blocks: [{ entityId: 'ground', regions: ids.map((regionId) => ({ regionId, boxes: [[0, 0, 0, 1, 1, 1]] })) }] } as unknown as SceneV4);
    const content = { blockTypes: [{ blockId: 'stone', name: 'Stone', variants: [{ color: '#808080' }], shape: 'full', kits: { burnt: { block: 'stone' } } }] };
    const fine = withRegions(scene('a', [shot('c1'), layer({ cutaway: { regions: [{ region: 'roof', when: 'room' }] }, kits: [{ kit: 'burnt', region: 'room' }] })]), ['roof', 'room']);
    expect(playChecks(content, [fine], ['a'])).toEqual([]);
    // The room renamed: the cut-away's when and the kit's region name it still; the layer's kit is one no type has.
    const stale = withRegions(scene('a', [shot('c1'), layer({ cutaway: { regions: [{ region: 'roof', when: 'room' }] }, kits: [{ kit: 'burnt', region: 'room' }, { kit: 'winter' }] })]), ['roof', 'hall']);
    const checks = playChecks(content, [stale], ['a']);
    expect(checks.map((c) => [c.code, c.refuse])).toEqual([['block_names_missing', false], ['block_names_missing', false]]);
    expect(checks[0]!.message).toMatch(/names a region it does not have: "room"/);
    expect(checks[1]!.message).toMatch(/kit no block type has: "winter"/);
    // A walk that starts in a region the layer does not have.
    const walk = withRegions(scene('a', [shot('c1'), layer({ walk: { from: 'spawn' } })]), ['roof']);
    expect(playChecks(content, [walk], ['a']).map((c) => c.message)).toEqual([expect.stringMatching(/names a region it does not have: "spawn".*walk check/)]);
  });
  it("a cut-away may name the rooms drawn on its layer: outlines', buildings' storeys and a planned building's rooms", () => {
    const rect = { points: [[0, 0, 0], [4, 0, 0], [4, 0, 4], [0, 0, 4]], closed: true };
    const rooms = {
      id: 'rooms',
      components: { transform: T, architecture: { layer: 'ground', elements: [], outlines: [{ id: 'hall', preset: 'p', path: rect }], buildings: [{ id: 'shed', preset: 'p', path: rect, storeys: 2 }, { id: 'house', preset: 'p', path: rect, program: 'homes' }] } },
    };
    const layer = (regions: string[]) => ({ id: 'ground', components: { transform: T, blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [8, 8, 8] }, cutaway: { regions: regions.map((region) => ({ region })) } } } });
    expect(playChecks({}, [scene('a', [shot('c1'), rooms, layer(['hall', 'shed', 'shed-s1', 'house-r3', 'house-r2-s1'])])], ['a'])).toEqual([]);
    const off = playChecks({}, [scene('a', [shot('c1'), rooms, layer(['shed-s2', 'house-x', 'barn'])])], ['a']);
    expect(off.map((c) => c.message)).toEqual([expect.stringMatching(/"shed-s2", "house-x", "barn"/)]);
  });
});
