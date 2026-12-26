import type { SceneAdapterModelAsset } from '@thirdlight/three-adapter';
import { describe, expect, it } from 'vitest';

import { StandIns } from './stand-ins';

const digest = (c: string): string => c.repeat(64);
const own: SceneAdapterModelAsset = { assetId: 'crate', version: 3, sourceDigest: digest('a'), vertexColors: 'tint', materials: { wood: 'oak' }, textures: { 0: 'crate_colour' }, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, bricks: true };
const file = (c: string) => ({ digest: digest(c), bytes: new Uint8Array([c.charCodeAt(0)]) });

describe('files shown in the place of an asset\'s own', () => {
  it('draws the other file with the asset\'s settings, without what was read from its own', () => {
    const s = new StandIns();
    expect(s.rowOf(own)).toBe(own);
    s.set(own, file('b'));
    const row = s.rowOf(own);
    expect(row).toEqual({ assetId: 'crate', version: expect.any(Number), sourceDigest: digest('b'), vertexColors: 'tint', materials: { wood: 'oak' } });
    // The same row until something changes: the view builds nothing again for nothing.
    expect(s.rowOf(own)).toBe(row);
    expect(s.bytesOf('crate', row.version)).toEqual(file('b').bytes);
    expect([s.bytesOf('crate', 3), s.bytesOf('barrel', row.version)]).toEqual([null, null]);

    s.set(own, file('c'));
    expect(s.rowOf(own).version).not.toBe(row.version);
    expect(s.bytesOf('crate', row.version)).toBeNull();
    s.set(own, null);
    expect(s.rowOf(own)).toBe(own);
  });

  it('follows the asset\'s settings, and goes once the asset has another file', () => {
    const s = new StandIns();
    s.set(own, file('b'));
    const { version } = s.rowOf(own);
    expect(s.rowOf({ ...own, materials: { wood: 'pine' } })).toMatchObject({ version, sourceDigest: digest('b'), materials: { wood: 'pine' } });
    const updated = { ...own, version: 4, sourceDigest: digest('b') };
    expect(s.rowOf(updated)).toBe(updated);
    // Taken back, it is not there again.
    expect(s.rowOf(own)).toBe(own);
  });
});
