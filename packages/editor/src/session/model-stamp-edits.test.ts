/**
 * The Stamp section's commands: each change of a model's stamp materials is
 * one `setAssetOptions` of its whole `voxelStamp` (a part named, changed or
 * emptied, the record cleared when neither is left), nothing for a pick that
 * changes nothing, a clear only when one is set; the options are the
 * project's body materials (no gas, no liquid), each voxel id once.
 */
import { describe, expect, it } from 'vitest';
import type { MaterialDef } from '@thirdlight/project-model';
import { stampCleared, stampMaterialOptions, withStampMaterial } from './model-stamp-edits';

const mat = (materialId: string, name: string, voxel?: MaterialDef['voxel']): MaterialDef => ({ materialId, name, shader: 'standard', params: {}, textures: {}, ...(voxel !== undefined ? { voxel } : {}) }) as MaterialDef;

describe('the Stamp section', () => {
  it('offers the body voxel materials, by voxel id, each once', () => {
    const list = [mat('mat-bark', 'Bark', { id: 12, use: 'terrain' }), mat('mat-mist', 'Mist', { id: 4, use: 'gas' }), mat('mat-water', 'Water', { id: 5, use: 'liquid' }), mat('mat-stone', 'Stone', { id: 3, use: 'construction' }), mat('mat-plain', 'Plain'), mat('mat-bark-2', 'Bark again', { id: 12, use: 'terrain' })];
    expect(stampMaterialOptions(list)).toEqual([{ id: 3, name: 'Stone' }, { id: 12, name: 'Bark' }]);
  });

  it('sends one setAssetOptions a change, of the whole record', () => {
    expect(withStampMaterial('tree', undefined, 'solid', 12)).toEqual({ assetId: 'tree', voxelStamp: { solid: 12 } });
    expect(withStampMaterial('tree', { solid: 12 }, 'cover', 13)).toEqual({ assetId: 'tree', voxelStamp: { solid: 12, cover: 13 } });
    expect(withStampMaterial('tree', { solid: 12, cover: 13 }, 'solid', 3)).toEqual({ assetId: 'tree', voxelStamp: { solid: 3, cover: 13 } });
    expect(withStampMaterial('tree', { solid: 12, cover: 13 }, 'cover', null)).toEqual({ assetId: 'tree', voxelStamp: { solid: 12 } });
    // The last part emptied clears the record: the next stamp makes plain ones again.
    expect(withStampMaterial('tree', { solid: 12 }, 'solid', null)).toEqual({ assetId: 'tree', voxelStamp: null });
    // The same value picked again sends nothing.
    expect(withStampMaterial('tree', { solid: 12 }, 'solid', 12)).toBeNull();
    expect(withStampMaterial('tree', undefined, 'cover', null)).toBeNull();
  });

  it('clears only a set record', () => {
    expect(stampCleared('rock', { solid: 3 })).toEqual({ assetId: 'rock', voxelStamp: null });
    expect(stampCleared('rock', undefined)).toBeNull();
  });
});
