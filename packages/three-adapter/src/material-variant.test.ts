/**
 * Material variant frame stamping: once a renderer is driven by
 * `materialVariantsFrame(renderer)`, its variants sync once per frame across
 * repeated calls without colliding with -1 or affecting other renderers.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { makeMaterialVariant, materialVariantsFrame, renderCallOf, syncMaterialVariant } from './material-variant';

describe('materialVariantsFrame', () => {
  it('syncs once per frame per renderer, never collides with -1, and isolates renderers', () => {
    const r1 = { info: { calls: 0 } };
    const r2 = { info: { calls: 7 } };
    // Undriven renderers keep using info.calls (or -1 when absent).
    expect(renderCallOf(r1)).toBe(0);
    expect(renderCallOf(r2)).toBe(7);
    expect(renderCallOf({})).toBe(-1);

    materialVariantsFrame(r1);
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
    materialVariantsFrame(r1);
    expect(renderCallOf(r1)).toBeLessThan(stamp1);
    syncMaterialVariant(variant, renderCallOf(r1));
    expect(variant.roughness).toBe(0.8);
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
