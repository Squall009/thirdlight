/**
 * Material variants: once a frame driver counts a renderer's frames, its
 * variants are looked at once in each across repeated calls, without
 * colliding with -1 or affecting other renderers, and their material's values
 * are copied where one is another.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameTurns } from '@thirdlight/shared';

import { makeMaterialVariant, renderCallOf, syncMaterialVariant } from './material-variant';
import { materialLookOf, materialStamp, staticDrawsFrame } from './material-looks';

// Every material is looked at in every frame here, whatever rate the tests before these drew at.
beforeAll(() => {
  frameTurns.fixed = 1;
});
afterAll(() => {
  frameTurns.fixed = null;
});

describe('renderCallOf', () => {
  it('is another number each frame per renderer, never collides with -1, and isolates renderers', () => {
    const r1 = { info: { calls: 0 } };
    const r2 = { info: { calls: 7 } };
    // Undriven renderers keep using info.calls (or -1 when absent).
    expect(renderCallOf(r1)).toBe(0);
    expect(renderCallOf(r2)).toBe(7);
    expect(renderCallOf({})).toBe(-1);

    staticDrawsFrame(r1);
    const stamp1 = renderCallOf(r1);
    expect(stamp1).toBeLessThan(-1);
    // r2 stays isolated.
    expect(renderCallOf(r2)).toBe(7);

    const base = new THREE.MeshStandardMaterial({ roughness: 0.25 });
    const variant = makeMaterialVariant(base, { __testMark: true }, '|test') as THREE.MeshStandardMaterial;
    r1.info.calls = 1;
    syncMaterialVariant(variant, renderCallOf(r1));
    expect(variant.roughness).toBe(0.25);

    // Same frame, different info.calls: skipped.
    base.roughness = 0.8;
    r1.info.calls = 2;
    syncMaterialVariant(variant, renderCallOf(r1));
    expect(variant.roughness).toBe(0.25);

    // Next frame: synced immediately.
    staticDrawsFrame(r1);
    expect(renderCallOf(r1)).toBeLessThan(stamp1);
    syncMaterialVariant(variant, renderCallOf(r1));
    expect(variant.roughness).toBe(0.8);
  });
});

describe('a variant of a material', () => {
  const renderer = {};
  /** A frame in which `variant` is drawn: whether its material's values were copied (seen by a value nobody looks at). */
  const drawn = (variant: THREE.Material): boolean => {
    staticDrawsFrame(renderer);
    variant.name = 'as copied before';
    syncMaterialVariant(variant, renderCallOf(renderer));
    return variant.name !== 'as copied before';
  };

  it('is given its values again where one is another, and all of them now and then', () => {
    const base = new THREE.MeshStandardMaterial();
    const variant = makeMaterialVariant(base, {}, '|test') as THREE.MeshStandardMaterial;
    drawn(variant);
    const copied: number[] = [];
    for (let i = 0; i < 64; i += 1) if (drawn(variant)) copied.push(i);
    expect(copied).toHaveLength(2);
    expect(copied[1]! - copied[0]!).toBe(32);
    // (Just after its turn: what follows is seen, not come upon.)
    while (!drawn(variant));
    const changes: [string, () => void][] = [
      ['a colour', () => base.color.setRGB(0.1, 0.2, 0.3)],
      ['a number', () => (base.roughness = 0.3)],
      ['a picture', () => (base.map = new THREE.Texture())],
      ['another place in it', () => base.map!.offset.set(0.5, 0)],
      ['a version', () => (base.needsUpdate = true)],
      ['its sides', () => (base.side = THREE.DoubleSide)],
      ['no depth', () => (base.depthWrite = false)],
    ];
    for (const [what, change] of changes) {
      change();
      expect([what, drawn(variant)]).toEqual([what, true]);
      expect([what, drawn(variant)]).toEqual([what, false]);
    }
    expect(variant.map).toBe(base.map);
    expect(variant.side).toBe(THREE.DoubleSide);
    expect(variant.depthWrite).toBe(false);
  });

  it('is looked at itself where it was given values, and tells what is another', () => {
    const base = new THREE.MeshStandardMaterial();
    const variant = makeMaterialVariant(base, {}, '|test') as THREE.MeshStandardMaterial;
    const look = materialLookOf(variant);
    const stamp = (): number => (drawn(variant), materialStamp(look, renderer, 0));
    const was = stamp();
    // (As long as a turn takes: the same values copied again are no news.)
    for (let i = 0; i < 40; i += 1) expect(stamp()).toBe(was);
    base.opacity = 0.5;
    const now = stamp();
    expect(now).not.toBe(was);
    expect(stamp()).toBe(now);
    const map = new THREE.Texture();
    base.map = map;
    const mapped = stamp();
    expect(mapped).not.toBe(now);
    map.dispose();
    expect(stamp()).not.toBe(mapped);
  });
});

describe('a variant\'s program key', () => {
  it('follows the nodes the variant holds, not the ones its material got since the last copy', () => {
    const base = new THREE.MeshStandardNodeMaterial();
    base.colorNode = TSL.vec4(1, 1, 1, 1);
    const variant = makeMaterialVariant(base, { _tlTest: true }, '|test') as THREE.MeshStandardNodeMaterial;
    syncMaterialVariant(variant, 1);
    const before = variant.customProgramCacheKey();
    expect(before).toBe(`${base.customProgramCacheKey()}|test`);
    // The texture arrives after this frame's copy: a build now still reads the old nodes, so its key is theirs.
    base.colorNode = TSL.texture(new THREE.Texture());
    base.needsUpdate = true;
    syncMaterialVariant(variant, 1);
    expect(variant.colorNode).not.toBe(base.colorNode);
    expect(variant.customProgramCacheKey()).toBe(before);
    syncMaterialVariant(variant, 2);
    expect(variant.colorNode).toBe(base.colorNode);
    expect(variant.customProgramCacheKey()).toBe(`${base.customProgramCacheKey()}|test`);
    expect(variant.customProgramCacheKey()).not.toBe(before);
  });

  it('of a variant of a variant asks the nodes of the outer one', () => {
    const base = new THREE.MeshStandardNodeMaterial();
    base.colorNode = TSL.vec4(1, 1, 1, 1);
    const outer = makeMaterialVariant(makeMaterialVariant(base, {}, '|a'), {}, '|b');
    const before = outer.customProgramCacheKey();
    base.colorNode = TSL.texture(new THREE.Texture());
    expect(outer.customProgramCacheKey()).toBe(before);
    expect(before.endsWith('|a|b')).toBe(true);
  });
});
