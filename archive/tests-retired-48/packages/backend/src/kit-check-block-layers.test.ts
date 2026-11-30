/**
 * Archived in 48.2 (block layers removed): cases moved out of kit-check.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { defaultTrimSheet, trimRowOf, trimRowV } from '@thirdlight/project-model/trim-sheet';
import type { WorkspaceService } from '@thirdlight/workspace';
import { glbBytes } from '@thirdlight/shared';
import { createKitChecker } from './kit-check';
import { createKitProblemChecker } from './kit-problems';
import type { TextureEncoder } from './texture-encode';

describe('kit-check.test.ts: block layers (retired)', () => {
  it('sizes a piece in the cell of the block layer that uses its kit (the default cell when none does)', async () => {
    const world: World = {
      kits: [kit('k1', 'door-a')],
      materials: [trimMaterial('trim', 'albedo')],
      assets: [model('door-a', 'd1')],
      entities: [],
      files: new Map([['door-a@1', slab('door')]]),
    };
    const { service } = fakeService(world);
    const checker = createKitChecker({ service, encoder: undefined });
    const sizeCheck = async () => {
      const r = await checker.check('p', 'k1', { image: false });
      if (!('pieces' in r)) throw new Error('no report');
      return r.pieces[0]!.checks.find((c) => c.id === 'size')!;
    };
    expect((await sizeCheck()).state).toBe('ok');
    world.entities = [{ components: { blockLayer: { kitId: 'k1', cellSize: [2, 2, 2] } } }];
    const big = await sizeCheck();
    expect(big.state).toBe('warn');
    expect(big.detail).toContain('2.00 m cells');
  });
});
