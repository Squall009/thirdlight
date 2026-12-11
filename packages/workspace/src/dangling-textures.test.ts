/**
 * The open's reading of materials that name textures no asset has: a slot
 * goes, an instance's value goes back to its default, one layer of a
 * per-layer list is left empty; anything else (an id that is there, another
 * error) leaves the load blocked; the content passed in is not changed.
 */
import { describe, expect, it } from 'vitest';

import { clearMissingTextures } from './dangling-textures';

const err = (path: string, found: string, code = 'asset_reference_missing') => ({ code, path, message: 'x', expected: 'y', found }) as never;

describe('clearMissingTextures', () => {
  const content = {
    materials: [
      { materialId: 'a', textures: { map: 'gone', normalMap: 'here' } },
      { materialId: 'b', parameters: [{ key: 'albedo', type: 'texture', default: ['here', 'gone', ''] }] },
      { materialId: 'c', instanceOf: 'b', values: { albedo: 'gone', 'a/b': 'gone' } },
    ],
  };
  const ids = new Set(['here']);

  it('leaves each missing texture out of its material and names it', () => {
    const r = clearMissingTextures(content, [err('/materials/0/textures/map', 'gone'), err('/materials/1/parameters/0/default/1', 'gone'), err('/materials/2/values/albedo', 'gone'), err('/materials/2/values/a~1b', 'gone')], ids)!;
    expect(r.cleared).toEqual([
      { materialId: 'a', where: 'textures/map', assetId: 'gone' },
      { materialId: 'b', where: 'parameters/0/default/1', assetId: 'gone' },
      { materialId: 'c', where: 'values/albedo', assetId: 'gone' },
      { materialId: 'c', where: 'values/a~1b', assetId: 'gone' },
    ]);
    const m = (r.content as typeof content).materials;
    expect(m[0]!.textures).toEqual({ normalMap: 'here' });
    expect(m[1]!.parameters![0]!.default).toEqual(['here', '', '']);
    expect(m[2]!.values).toEqual({});
    // What was read stays as it was.
    expect(content.materials[0]!.textures).toEqual({ map: 'gone', normalMap: 'here' });
  });

  it('keeps the load blocked for anything else', () => {
    expect(clearMissingTextures(content, [err('/materials/0/textures/map', 'gone'), err('/startScenes/0', 'x', 'reference_missing')], ids)).toBeNull();
    expect(clearMissingTextures(content, [err('/materials/0/textures/normalMap', 'here')], ids)).toBeNull();
    expect(clearMissingTextures(content, [err('/materials/0/textures/map', 'other')], ids)).toBeNull();
    expect(clearMissingTextures(content, [], ids)).toBeNull();
  });
});
