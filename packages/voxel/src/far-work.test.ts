/** The far nodes drawn, and which node closes over drawn ones: told by its children's coming and going. */
import { describe, expect, it } from 'vitest';
import { FarShown } from './far-work';
import { mipChildren, mipNodeKey, type MipNode } from './voxel-mips';

describe('FarShown', () => {
  it('knows the nodes with drawn children as they come and go, a node put in twice counted once', () => {
    const shown = new FarShown();
    const parent: MipNode = { level: 3, nx: -2, ny: 0, nz: 5 };
    const key = mipNodeKey(parent);
    const children = mipChildren(parent);
    expect(shown.closesOver(key)).toBe(false);
    for (const c of children) shown.set(mipNodeKey(c), c);
    shown.set(mipNodeKey(children[0]!), children[0]!);
    expect(shown.size).toBe(8);
    expect(shown.closesOver(key)).toBe(true);
    // The nodes beside it and the children's own children are not its children.
    expect(shown.closesOver(mipNodeKey({ ...parent, nx: -1 }))).toBe(false);
    expect(shown.closesOver(mipNodeKey(children[0]!))).toBe(false);
    for (const c of children.slice(1)) shown.delete(mipNodeKey(c));
    expect(shown.closesOver(key)).toBe(true);
    shown.delete(mipNodeKey(children[1]!));
    expect(shown.closesOver(key)).toBe(true);
    shown.delete(mipNodeKey(children[0]!));
    expect(shown.closesOver(key)).toBe(false);
    shown.set(mipNodeKey(children[4]!), children[4]!);
    shown.clear();
    expect(shown.size).toBe(0);
    expect(shown.closesOver(key)).toBe(false);
  });
});
