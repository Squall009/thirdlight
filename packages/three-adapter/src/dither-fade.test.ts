/**
 * The dither fade, on the WGSL three builds (no GPU: the WebGPU backend's
 * node builder runs in Node). Fades ANDed into one mask share one threshold, so they
 * thin a pixel as the largest of them; a fade's value is a uniform, never a
 * program; variants are made once per source and go with their last holder.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { andMask, ditherKeep, fadeCopy, fadeVariant, FadeVariants, nodeMaterialCopy, objectFade } from './dither-fade';
import { LIGHT_LAYERS_KEY } from './light-layers';
import { digestOf } from './material-graph';
import { graphDef, libraryScene, litScene, PLAIN_GRAPHS, SHADER_TYPE_MATERIALS, wgslOf, wgslRenderer } from './test-wgsl';

const fragmentOf = (wgsl: string): string => wgsl.slice(wgsl.indexOf('@fragment'));

describe('fades in one mask', () => {
  it('share one threshold, so two fades thin a pixel as the larger of them; the material keeps its own mask', () => {
    const m = new MeshStandardNodeMaterial();
    (m as unknown as { maskNode: unknown }).maskNode = TSL.uniform(1).greaterThan(0.5);
    andMask(m, ditherKeep(objectFade('__a')));
    andMask(m, ditherKeep(objectFade('__b')));
    const scene = litScene();
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), m);
    scene.add(mesh);
    const frag = fragmentOf(wgslOf(wgslRenderer(), scene, mesh));
    // The noise is computed once, and both fades compare with that one value inside the one discard test.
    expect(frag.match(/52\.9829189/g)).toHaveLength(1);
    const v = /(node(?:Var|Const)\d+) = fract\( \( 52\.9829189/.exec(frag)![1]!;
    const tests = [...frag.matchAll(new RegExp(`${v} >= object\\.(nodeUniform\\d+)`, 'g'))].map((x) => x[1]);
    expect(new Set(tests).size).toBe(2);
    expect(frag.match(/discard;/g)).toHaveLength(1);
    // The material's own mask is still part of that test.
    expect(frag).toMatch(/object\.nodeUniform\d+ > 0\.5 \) && /);
  });

  it('a fade value is a uniform read per draw: objects fading by different amounts share one program', () => {
    const fade = objectFade('__f');
    expect((fade as { updateType: string }).updateType).toBe('object');
    const m = new MeshStandardNodeMaterial();
    andMask(m, ditherKeep(fade));
    const scene = litScene();
    const geo = new THREE.SphereGeometry(1, 8, 6);
    const renderer = wgslRenderer();
    const digests = [0, 0.4, 1].map((f) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.userData.__f = f;
      scene.add(mesh);
      return digestOf(wgslOf(renderer, scene, mesh));
    });
    expect(new Set(digests).size).toBe(1);
  });
});

describe('fade variants', () => {
  it('a classic material becomes the node class three draws it with, every field carried; a material with no node class cannot fade', () => {
    const map = new THREE.Texture();
    const src = new THREE.MeshLambertMaterial({ color: '#ff8000', map, transparent: true, opacity: 0.5 });
    src.userData.tag = 1;
    const v = fadeVariant(src, ditherKeep(objectFade('__x')), 'test fade')!;
    expect(v.type).toBe('MeshLambertNodeMaterial');
    expect((v as unknown as THREE.MeshLambertMaterial).color.getHexString()).toBe('ff8000');
    expect((v as unknown as THREE.MeshLambertMaterial).map).toBe(map);
    expect([v.transparent, v.opacity, v.name]).toEqual([true, 0.5, ' (test fade)']);
    expect(v.uuid).not.toBe(src.uuid);
    expect(v.userData).toEqual({ tag: 1 });
    expect(v.userData).not.toBe(src.userData);
    expect(nodeMaterialCopy(new THREE.LineBasicMaterial())).toBeNull();
    expect(nodeMaterialCopy(new THREE.ShaderMaterial())).toBeNull();
  });

  it('are made once per source, again only after the source changed, and disposed with their last holder', () => {
    let made = 0;
    const variants = new FadeVariants<string>((src) => {
      made += 1;
      return fadeVariant(src, ditherKeep(objectFade('__x')), 'fade');
    });
    const a = new MeshStandardNodeMaterial();
    const b = new THREE.MeshBasicMaterial();
    const first = variants.hold('m1', a);
    expect(first.made).toBe(true);
    expect(variants.hold('m2', a)).toEqual({ variant: first.variant, made: false });
    expect(variants.hold('m1', a).made).toBe(false);
    expect(made).toBe(1);
    let disposed = 0;
    first.variant!.addEventListener('dispose', () => (disposed += 1));
    // m1 moves to another material: the first variant stays for m2.
    variants.hold('m1', b);
    expect([variants.size, disposed]).toEqual([2, 0]);
    // The source changed: its variant is made again (the old one let go).
    a.needsUpdate = true;
    const remade = variants.hold('m2', a);
    expect(remade.made).toBe(true);
    expect(remade.variant).not.toBe(first.variant);
    expect(disposed).toBe(1);
    variants.release('m2');
    variants.release('m2');
    expect(variants.size).toBe(1);
    variants.dispose();
    expect(variants.size).toBe(0);
  });

  it('a fade copy draws the mesh where it is, lit as it is, casting no shadow', () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
    mesh.position.set(1, 2, 3);
    mesh.updateMatrixWorld();
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.userData[LIGHT_LAYERS_KEY] = 6;
    const variant = new MeshStandardNodeMaterial();
    const copy = fadeCopy(mesh, variant, 'c');
    expect(copy.geometry).toBe(mesh.geometry);
    expect(copy.material).toBe(variant);
    expect([copy.castShadow, copy.receiveShadow, copy.userData[LIGHT_LAYERS_KEY]]).toEqual([false, true, 6]);
    expect(copy.matrixWorld.equals(mesh.matrixWorld)).toBe(true);
  });
});
