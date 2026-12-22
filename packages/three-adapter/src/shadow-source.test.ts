/**
 * Per-renderer shadow source caching and invalidation when a caster material's
 * coverage or state fields change.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { programRenderer } from './test-programs';
import { SHADOW_POSITION_ATTRIBUTE_KEY, shadowSourceKeyOf, shadowSourceKind, shadowSourceOf, WHOLE_SHADOW, withShadowSources } from './shadow-source';

describe('cut-out casters', () => {
  it('draw one program, each with its own texture and threshold', async () => {
    const draw = await programRenderer();
    const named = (name: string): THREE.Texture => Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { name });
    const drawn: { state: object; textures: string[]; alphaTest: number }[] = [];
    const pass = withShadowSources((object, _s, _c, _g, material) => {
      const from = material as THREE.Material;
      drawn.push({ ...draw(object as THREE.Mesh, from), alphaTest: from.alphaTest });
    }, {});
    const casters = [['leaf', 0.5], ['fence', 0.25], ['leaf2', 0.75]].map(([name, alphaTest]) => new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: named(name as string), alphaTest: alphaTest as number })));
    for (const m of [...casters, casters[0]!]) pass(m, null, null, m.geometry, m.material);
    expect(new Set(drawn.map((d) => d.state)).size).toBe(1);
    expect(drawn.map((d) => d.textures)).toEqual([['leaf'], ['fence'], ['leaf2'], ['leaf']]);
    expect(drawn.map((d) => d.alphaTest)).toEqual([0.5, 0.25, 0.75, 0.5]);
  });

  it('tested by a node all of them share draw one program too, each with its own map', async () => {
    const draw = await programRenderer();
    const named = (name: string): THREE.Texture => Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { name });
    const holes = TSL.vec4(0, 0, 0, TSL.step(0.5, TSL.uv().x));
    const drawn: { state: object; textures: string[] }[] = [];
    const pass = withShadowSources((object, _s, _c, _g, material) => void drawn.push(draw(object as THREE.Mesh, material as THREE.Material)), {});
    const caster = (name: string, node: unknown, alphaTest = 0.5): THREE.Mesh => {
      const m = new THREE.MeshStandardNodeMaterial({ map: named(name), alphaTest });
      m.colorNode = node as typeof m.colorNode;
      return new THREE.Mesh(new THREE.BoxGeometry(), m);
    };
    for (const m of [caster('a', holes), caster('b', holes), caster('c', TSL.vec4(0, 0, 0, TSL.uv().y))]) pass(m, null, null, m.geometry, m.material);
    expect(drawn[0]!.state).toBe(drawn[1]!.state);
    expect(drawn[2]!.state).not.toBe(drawn[0]!.state);
    expect(drawn.map((d) => d.textures)).toEqual([['a'], ['b'], ['c']]);
    // Opaque: a colour's alpha is never tested.
    expect(shadowSourceKind(caster('d', holes, 0).material as THREE.Material)).toBe('plain');
  });

  it('masked for the view alone cast whole, as a plain caster', () => {
    const m = new THREE.MeshStandardNodeMaterial();
    m.maskNode = {} as never;
    expect(shadowSourceKind(m)).toBe('nodes');
    (m as unknown as { maskShadowNode: unknown }).maskShadowNode = WHOLE_SHADOW;
    expect(shadowSourceKind(m)).toBe('plain');
    (m as unknown as { maskShadowNode: unknown }).maskShadowNode = {};
    expect(shadowSourceKind(m)).toBe('nodes');
  });
});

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
    expect(cutoutA.alphaTest).toBe(0.5);
    expect(shadowSourceOf(mat, renderer)).toBe(cutoutA);

    mat.map = texB;
    // Another texture read the same way: the same source, which reads the drawn caster's.
    const cutoutB = shadowSourceOf(mat, renderer);
    expect(cutoutB).toBe(cutoutA);

    mat.alphaTest = 0.25;
    const cutoutAlpha = shadowSourceOf(mat, renderer);
    expect(cutoutAlpha).toBe(cutoutB);

    mat.transparent = true;
    expect(shadowSourceOf(mat, renderer)).toBe(mat);

    mat.transparent = false;
    expect(shadowSourceOf(mat, renderer)).toBe(cutoutAlpha);

    mat.map = Object.assign(new THREE.Texture(), { magFilter: THREE.NearestFilter });
    expect(shadowSourceOf(mat, renderer)).not.toBe(cutoutAlpha);

    // Changing a field outside the explicit tuple (e.g. a node override) is caught by needsUpdate.
    (mat as unknown as { colorNode?: unknown }).colorNode = {};
    mat.needsUpdate = true;
    expect(shadowSourceKind(mat)).toBe('nodes');
    expect(shadowSourceOf(mat, renderer)).not.toBe(cutoutAlpha);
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
    expect(shadowSourceKind(mat, reliefGeo)).toBe('nodes');
    expect(shadowSourceKind(mat)).toBe('nodes');
    expect(shadowSourceKeyOf(mat, plainGeo)).toBe(`plain|${THREE.FrontSide}|n`);
    expect(shadowSourceKeyOf(mat, reliefGeo)).toMatch(/^nodes\|/);

    const plainSrc = shadowSourceOf(mat, renderer, plainGeo);
    const ownSrc = shadowSourceOf(mat, renderer, reliefGeo);
    expect(plainSrc).not.toBe(mat);
    expect(ownSrc).not.toBe(plainSrc);
    expect((ownSrc as THREE.NodeMaterial).positionNode).toBe(mat.positionNode);
    // Alternating plain and relief geometries hits both cache slots without evicting either.
    expect(shadowSourceOf(mat, renderer, plainGeo)).toBe(plainSrc);
    expect(shadowSourceOf(mat, renderer, reliefGeo)).toBe(ownSrc);

    mat.side = THREE.DoubleSide;
    const plainDouble = shadowSourceOf(mat, renderer, plainGeo);
    expect(plainDouble).not.toBe(plainSrc);
    expect(plainDouble.side).toBe(THREE.DoubleSide);
    expect(shadowSourceOf(mat, renderer, reliefGeo).side).toBe(THREE.DoubleSide);
  });
});
