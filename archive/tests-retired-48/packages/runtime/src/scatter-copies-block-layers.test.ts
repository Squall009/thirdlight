/**
 * Archived in 48.2 (block layers removed): cases moved out of scatter-copies.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { bakeScatterCell, encodeChunkScatter, type EntityV3, type ModelColliderTable, type ScatterGround, type ScatterRule, type ScatterSurface, type TerrainComponent } from '@thirdlight/project-model';
import { colliderEntityOf } from './physics-query-args';
import type { PhysicsPort3D, StaticColliderSpec3D } from './ports';
import { parseScatterAddress, scatterAddress, type ScatterCopyChange } from './scatter-copies';
import { RuntimeLevel, type LevelRenderChange } from './level-sim';

describe('scatter-copies.test.ts: block layers (retired)', () => {
  it('a block layer\'s copies come with its chunks; without a 3D port nothing collides', () => {
    const shrubs: ScatterRule = { id: 'shrubs', asset: { assetId: 'kit', piece: 'tree' }, density: 0.5, collide: true };
    const cell = bakeScatterCell([shrubs], FLAT, null, [0, 0, 16, 16], null, [0, 0, 0]).cell;
    const layer = { id: 'blocks', components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, blockLayer: { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [16, 4, 16] }, scatter: [shrubs], data: { entityId: 'blocks', chunks: [{ cx: 0, cz: 0, palette: [], columns: [], scatter: encodeChunkScatter(cell) }] } } } } as unknown as EntityV3;
    const flat = new RuntimeLevel(false, TABLE);
    const rec = recorder();
    flat.add([layer]);
    flat.flushCollision(rec.port);
    const copies = flat.scatter.api.near([8, 0, 8], 20, { limit: 1024 });
    expect(copies.length).toBe(cell.get('shrubs')!.cells.length / 2);
    expect(rec.added.size).toBe(0);
    expect(flat.scatter.api.hide(copies[0]!.address)).toBe(true);
    expect(copyChanges(flat.takeRenderChanges())).toEqual([{ entityId: 'blocks', key: '0,0', rule: 'shrubs', cell: copies[0]!.cell, state: 'hidden' }]);
  });
});
