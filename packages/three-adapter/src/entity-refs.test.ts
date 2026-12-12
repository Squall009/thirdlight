/**
 * What the adapter reads of a model entity before it realizes it: its piece, and its own LOD switch points (in place
 * of its model's) only where its component sets some.
 */
import { describe, expect, it } from 'vitest';

import { modelRefsOf } from './entity-refs';

describe('model entity references', () => {
  it('a model with switch points of its own carries them (canonical); one without, or with an empty lod, carries none', () => {
    const refs = modelRefsOf([
      { id: 'stump', components: { model: { asset: { assetId: 'forest' }, piece: 'stump', lod: { cullSize: 0.01, screenSizes: [0.6, 0.35] } } } },
      { id: 'tree', components: { model: { asset: { assetId: 'forest' }, piece: 'oak' } } },
      { id: 'bush', components: { model: { asset: { assetId: 'forest' }, lod: {} } } },
    ]);
    expect([...refs.models.keys()]).toEqual(['stump', 'tree', 'bush']);
    expect([...refs.pieces]).toEqual([['stump', 'stump'], ['tree', 'oak']]);
    expect([...refs.lods]).toEqual([['stump', { screenSizes: [0.6, 0.35], cullSize: 0.01 }]]);
  });
});
