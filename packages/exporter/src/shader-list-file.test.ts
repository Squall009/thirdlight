import { describe, expect, it } from 'vitest';

import { SHADER_LIST_STALE, shippedShaderList, shippedTextureLevels } from './shader-list-file';

/** Stands in for the backend's gzip: a mark before the bytes. */
const MARK = 31;
const gzip = {
  gzip: (raw: Uint8Array) => new Uint8Array([MARK, ...raw]),
  gunzip: (stored: Uint8Array) => {
    if (stored[0] !== MARK) throw new Error('not gzip');
    return stored.slice(1);
  },
};
const recorded = (engine: string): Uint8Array => gzip.gzip(new TextEncoder().encode(JSON.stringify({ engine, v: 1, texts: {}, layouts: {}, programs: [{ key: 'a' }] })));
const read = (file: Uint8Array | null): { engine: string; programs: unknown[] } => JSON.parse(new TextDecoder().decode(gzip.gunzip(file!))) as { engine: string; programs: unknown[] };

describe('the shader list an export ships', () => {
  it('is the project\'s own when it was recorded with this engine', () => {
    const file = recorded('e1');
    expect(shippedShaderList({ gzip, shaderList: () => file }, 'e1')).toEqual({ file, warnings: [] });
  });

  it('is another engine\'s rather than none, and that is told', () => {
    const file = recorded('e0');
    const old = shippedShaderList({ gzip, shaderList: () => file }, 'e1');
    expect(old.file).toBe(file);
    expect(old.warnings.map((w) => w.code)).toEqual([SHADER_LIST_STALE]);
  });

  it('is empty, and says which engine a list for it needs, when there is none or it cannot be read (which is told)', () => {
    const none = shippedShaderList({ gzip, shaderList: () => null }, 'e1');
    expect(read(none.file)).toMatchObject({ engine: 'e1', programs: [] });
    expect(none.warnings).toEqual([]);
    const broken = shippedShaderList({ gzip, shaderList: () => new Uint8Array([1, 2, 3]) }, 'e1');
    expect(read(broken.file).programs).toEqual([]);
    expect(broken.warnings.map((w) => w.code)).toEqual([SHADER_LIST_STALE]);
  });
});

describe('the texture levels an export ships', () => {
  it('are the project\'s own as they are, and none where they are not there or no such file', () => {
    const file = new TextEncoder().encode('{"v":1,"levels":{"bark":0}}');
    expect(shippedTextureLevels({ textureLevels: () => file })).toBe(file);
    for (const other of [null, new Uint8Array([1, 2]), new TextEncoder().encode('{"v":2}'), new TextEncoder().encode('null')]) {
      expect(JSON.parse(new TextDecoder().decode(shippedTextureLevels({ textureLevels: () => other })))).toEqual({ v: 1, levels: {} });
    }
  });
});
