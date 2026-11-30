/**
 * Archived in 48.2 (block layers removed): cases moved out of instance-brush.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import {
  INSTANCE_BRUSH_LIMITS,
  StrokeCandidates,
  applyInstanceStroke,
  dropOntoBlockLayers,
  instanceStrokeError,
  strokeCandidates,
  type InstanceBrush,
  type InstanceSetSpace,
  type InstanceStroke,
} from './instance-brush';
import { INSTANCE_FLOATS, MAX_INSTANCES } from './types-v3';

describe('instance-brush.test.ts: block layers (retired)', () => {
describe('dropping onto block layers', () => {
  const TYPES: BlockType[] = [{ blockId: 'soil', name: 'Soil', variants: [{ color: '#886644' }], shape: 'full' }];
  const types = new Map(TYPES.map((t) => [t.blockId, t]));
  const comp: BlockLayerComponent = { cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [8, 8, 8] } };

  it('copies sit on the tops (the colliders\' shape), the higher column where it is higher', () => {
    const g = BlockGrid.from(comp, null);
    const r = applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 8, 2, 8], cell: { block: 'soil' } }, { kind: 'fill', box: [4, 2, 0, 8, 4, 8], cell: { block: 'soil' } }], { types, stamps: new Map() });
    expect(r.ok).toBe(true);
    const drop = dropOntoBlockLayers([{ grid: g, types, origin: [-4, 10, -4] }]);
    const f = applyInstanceStroke(one, { mode: 'paint', dabs: [[0, 11.5, 0]], brush: { ...BRUSH, radius: 1.8 } }, AT_ORIGIN, drop);
    expect(f.ok).toBe(true);
    if (!f.ok) return;
    for (const c of copies(f.floats).slice(1)) expect(c[1]).toBeCloseTo(c[0]! >= 0 ? 12 : 11, 6);
    // Outside the layer: nothing.
    expect(drop(-10, 20, 0, -10)).toBeNull();
  });
});
});
