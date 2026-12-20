/**
 * Per-renderer shadow source caching and invalidation when a caster material's
 * coverage or state fields change.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { SHADOW_POSITION_ATTRIBUTE_KEY, shadowSourceKeyOf, shadowSourceKind, shadowSourceOf, withShadowSources } from './shadow-source';

describe('shadowSourceOf cache', () => {
  it('reuses cached sources and invalidates on side, shadowSide, alphaTest, transparent, map, and needsUpdate', () => {
    const renderer = {};
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();
    const mat = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });

    const plainFront = shadowSourceOf(mat, renderer);
    expect(shadowSourceOf(mat, renderer)).toBe(plainFront);
    expect(plainFront).not.toBe(mat);
    expect(plainFront.side).toBe(THREE.FrontSide);

    mat.side = THREE.DoubleSide;
    const plainDouble = shadowSourceOf(mat, renderer);
    expect(plainDouble).not.toBe(plainFront);
    expect(plainDouble.side).toBe(THREE.DoubleSide);

    mat.shadowSide = THREE.BackSide;
    const plainBackShadow = shadowSourceOf(mat, renderer);
    expect(plainBackShadow).not.toBe(plainDouble);
    expect(plainBackShadow.shadowSide).toBe(THREE.BackSide);

    mat.alphaTest = 0.5;
    mat.map = texA;
    const cutoutA = shadowSourceOf(mat, renderer);
    expect(cutoutA).not.toBe(plainBackShadow);
    expect(cutoutA).not.toBe(mat);
    expect((cutoutA as THREE.NodeMaterial & { map: THREE.Texture | null }).map).toBe(texA);
    expect(cutoutA.alphaTest).toBe(0.5);
    expect(shadowSourceOf(mat, renderer)).toBe(cutoutA);

    mat.map = texB;
    const cutoutB = shadowSourceOf(mat, renderer);
    expect(cutoutB).not.toBe(cutoutA);
    expect((cutoutB as THREE.NodeMaterial & { map: THREE.Texture | null }).map).toBe(texB);

    mat.alphaTest = 0.25;
    const cutoutAlpha = shadowSourceOf(mat, renderer);
    expect(cutoutAlpha).not.toBe(cutoutB);
    expect(cutoutAlpha.alphaTest).toBe(0.25);

    mat.transparent = true;
    expect(shadowSourceOf(mat, renderer)).toBe(mat);

    mat.transparent = false;
    expect(shadowSourceOf(mat, renderer)).toBe(cutoutAlpha);

    // Changing a field outside the explicit tuple (e.g. a node override) is caught by needsUpdate.
    (mat as unknown as { colorNode?: unknown }).colorNode = {};
    mat.needsUpdate = true;
    expect(shadowSourceOf(mat, renderer)).toBe(mat);
  });

  it('forwards the cached shadow source through withShadowSources', () => {
    const renderer = {};
    const received: THREE.Material[] = [];
    const fn = withShadowSources((_obj, _scene, _cam, _geo, material) => {
      received.push(material as THREE.Material);
    }, renderer);
    const mat = new THREE.MeshStandardMaterial();
    const mesh = new THREE.Mesh();

    fn(mesh, null, null, null, mat);
    fn(mesh, null, null, null, mat);
    expect(received[0]).toBe(received[1]);
    expect(received[0]).not.toBe(mat);

    mat.side = THREE.DoubleSide;
    fn(mesh, null, null, null, mat);
    expect(received[2]).not.toBe(received[0]);
    expect(received[2]!.side).toBe(THREE.DoubleSide);
  });

  it('uses the shared plain source when SHADOW_POSITION_ATTRIBUTE_KEY is absent from the geometry and caches both variants', () => {
    const renderer = {};
    const mat = new THREE.MeshStandardMaterial({ side: THREE.FrontSide });
    (mat as unknown as { positionNode?: unknown }).positionNode = {};
    mat.userData[SHADOW_POSITION_ATTRIBUTE_KEY] = 'tlCrease';

    const plainGeo = new THREE.BufferGeometry();
    plainGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    const reliefGeo = new THREE.BufferGeometry();
    reliefGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    reliefGeo.setAttribute('tlCrease', new THREE.BufferAttribute(new Float32Array(3), 1));

    expect(shadowSourceKind(mat, plainGeo)).toBe('plain');
    expect(shadowSourceKind(mat, reliefGeo)).toBe('own');
    expect(shadowSourceKind(mat)).toBe('own');
    expect(shadowSourceKeyOf(mat, plainGeo)).toBe(`plain|${THREE.FrontSide}|n`);
    expect(shadowSourceKeyOf(mat, reliefGeo)).toBe(`own|${mat.uuid}`);

    const plainSrc = shadowSourceOf(mat, renderer, plainGeo);
    const ownSrc = shadowSourceOf(mat, renderer, reliefGeo);
    expect(plainSrc).not.toBe(mat);
    expect(ownSrc).toBe(mat);
    // Alternating plain and relief geometries hits both cache slots without evicting either.
    expect(shadowSourceOf(mat, renderer, plainGeo)).toBe(plainSrc);
    expect(shadowSourceOf(mat, renderer, reliefGeo)).toBe(ownSrc);

    mat.side = THREE.DoubleSide;
    const plainDouble = shadowSourceOf(mat, renderer, plainGeo);
    expect(plainDouble).not.toBe(plainSrc);
    expect(plainDouble.side).toBe(THREE.DoubleSide);
    expect(shadowSourceOf(mat, renderer, reliefGeo)).toBe(mat);
  });
});
