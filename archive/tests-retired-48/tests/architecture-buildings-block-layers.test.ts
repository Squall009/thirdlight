/**
 * Archived in 48.2 (block layers removed): cases moved out of architecture-buildings.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { architectureDoorLinks, buildingInteriorId, withBuildingInteriors } from '../packages/project-model/src/arch-buildings';
import { architectureChunkInput, architectureChunkKeys, generateArchitecture, generateArchitectureChunk, type ArchitectureChunk } from '../packages/project-model/src/arch-generate';
import { pointInPolygon } from '../packages/project-model/src/arch-mesh';
import { largestRectangles } from '../packages/project-model/src/arch-roof';
import { expandArchitecture } from '../packages/project-model/src/arch-rooms';
import { architectureStylesOf } from '../packages/project-model/src/arch-style';
import { validateArchitectureComponent, type ArchitectureBuilding, type ArchitectureComponent, type ArchitectureFill } from '../packages/project-model/src/architecture';
import type { ModelErrorV2 } from '../packages/project-model/src/errors';
import { defaultTrimSheet } from '../packages/project-model/src/trim-sheet';
import { RuntimeArchitecture } from '../packages/runtime/src/architecture';

describe('architecture-buildings.test.ts: block layers (retired)', () => {
  it('scripts read the links of the loaded objects (ctx.grid.doorLinks), with each side\'s scene; the nearest to a point', () => {
    const b = building({ interior: { scene: 'inside', offset: [100, 0, 0] } });
    const arch = new RuntimeArchitecture(false, undefined, [], (id) => (id === 'o' ? 'outside' : id === 'i' ? 'inside' : undefined));
    arch.add([{ id: 'o', components: { transform: { position: [10, 0, 20], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, architecture: { elements: [], buildings: [b] } } }] as never);
    expect(arch.doorLinks().map((l) => [l.id, l.side, l.scene, l.to.scene])).toEqual([['house/door-1', 'outside', 'outside', 'inside']]);
    arch.add([{ id: 'i', components: { transform: { position: [110, 0, 20], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, architecture: { elements: [], buildings: [b], interiorOf: { scene: 'outside', entity: 'o' } } } }] as never);
    expect(arch.doorLinks().map((l) => [l.side, l.scene, l.to.scene])).toEqual([['inside', 'inside', 'outside'], ['outside', 'outside', 'inside']]);
    expect(Object.isFrozen(arch.doorLinks()[0]!.to.spawn)).toBe(true);
    expect(arch.doorLinkNear([15.5, 0, 19])?.side).toBe('outside');
    expect(arch.doorLinkNear([114, 0, 21])?.side).toBe('inside');
    expect(arch.doorLinkNear([30, 0, 30])).toBeNull();
    arch.remove(new Set(['i']));
    expect(arch.doorLinks().length).toBe(1);
  });
});
