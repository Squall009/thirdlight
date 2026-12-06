/**
 * The voxel set check runs when a project loads, then only after a change that can bind a set (a material's) or, while
 * a voxel material names a set, change a bound texture (an asset's): a project with no sets is not looked at again on
 * asset or scene edits. Its lines follow the project's content (counts of checks and of lines told).
 */
import { ktx2FullChainLevels } from '@thirdlight/project-model/voxel-set-files';
import { describe, expect, it } from 'vitest';

import { createVoxelSetProblemChecker } from './voxel-set-problems';

const png = { assetId: 'stone', kind: 'texture', currentVersion: 1, versions: [{ version: 1, metrics: { format: 'png', width: 64, height: 64 } }] };
const ktx2 = { assetId: 'stone', kind: 'texture', currentVersion: 2, versions: [{ version: 2, metrics: { format: 'ktx2', width: 64, height: 64, levels: ktx2FullChainLevels(64, 64), codec: 'uastc' } }] };
const plain = { materialId: 'grass', name: 'Grass', voxel: { id: 1, use: 'terrain' } };
const textured = { materialId: 'wall', name: 'Wall', voxel: { id: 2, use: 'construction', surfaces: { wall: { albedo: 'stone' } } } };

describe('the voxel set check', () => {
  it('runs on load, on material changes, and on asset changes only while a set is bound', () => {
    const content: { materials: unknown[]; assets: unknown[] } = { materials: [plain], assets: [png] };
    const told: string[] = [];
    const withdrawn: string[] = [];
    const checker = createVoxelSetProblemChecker({
      service: { readCapturedV3: () => ({ ok: true, read: { content, revision: 1 } }) as never },
      recordProblem: (_p, _c, line) => void told.push(line),
      withdrawProblem: (_p, _c, line) => void withdrawn.push(line),
      logStartup: () => undefined,
      closed: () => false,
    });
    checker.loaded('p');
    expect(checker.stats.checks).toBe(1);
    // No voxel material names a set: asset and scene edits look at nothing.
    for (const type of ['publishAsset', 'importAssets', 'removeAsset', 'setAssetOptions', 'createEntity', 'editVoxels']) checker.changed('p', { type });
    checker.changed('p', null);
    expect(checker.stats.checks).toBe(1);
    // A material edit can bind one: looked at, and the image it binds is named.
    content.materials = [plain, textured];
    checker.changed('p', { type: 'setMaterial' });
    expect(checker.stats.checks).toBe(2);
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('texture "stone" is a PNG image');
    // Bound now: an asset change is looked at (the texture imported again as KTX2: the line withdrawn); a scene edit is not.
    content.assets = [ktx2];
    checker.changed('p', { type: 'createEntity' });
    expect(checker.stats.checks).toBe(2);
    checker.changed('p', { type: 'publishAsset' });
    expect(checker.stats.checks).toBe(3);
    expect(withdrawn).toEqual(told);
    // The set unbound: asset changes are left again.
    content.materials = [plain];
    checker.changed('p', { type: 'deleteMaterial' });
    checker.changed('p', { type: 'publishAsset' });
    expect(checker.stats.checks).toBe(4);
  });
});
