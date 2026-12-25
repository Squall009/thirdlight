/**
 * The one observer hook on three's real `NodeMaterial.setupObserver`: rules
 * compose in their fixed order whichever feature adds its rule first, and a
 * build no rule is about keeps three's own `needsRefresh`. And three's real
 * compare meeting more or fewer lights than when it first saw a draw.
 */
import * as THREE from 'three';
import { LightsNode, NodeMaterial, NodeMaterialObserver, RenderObjectRefreshType, type NodeBuilder } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { addRefreshRule, installLightsCompare, type RefreshRule } from './observer-refresh';

describe('observer refresh rules', () => {
  it('wrap needsRefresh innermost first (culled copies, GPU copies, see-through), whatever order they were added in', () => {
    const asked: string[] = [];
    const rule =
      (name: string, inner: boolean): RefreshRule =>
      (needs, builder) =>
        (builder as unknown as { object: THREE.Object3D }).object.userData['ruled'] === true
          ? (renderObject, frame) => {
              asked.push(name);
              return inner ? 0 : needs(renderObject, frame);
            }
          : null;
    // Added outermost first: the order of the answers must not follow it.
    expect(addRefreshRule('see-through', rule('see-through', false))).toBe(true);
    expect(addRefreshRule('gpu-copies', rule('gpu-copies', false))).toBe(true);
    expect(addRefreshRule('culled-copies', rule('culled-copies', true))).toBe(true);

    const material = new NodeMaterial();
    const build = (object: THREE.Object3D) => material.setupObserver({ object, material, context: {} } as unknown as NodeBuilder) as unknown as { needsRefresh(renderObject: unknown, frame: unknown): number };
    const ruled = new THREE.Mesh();
    ruled.userData['ruled'] = true;
    const camera = new THREE.PerspectiveCamera();
    expect(build(ruled).needsRefresh({ object: ruled, camera }, null)).toBe(0);
    expect(asked).toEqual(['see-through', 'gpu-copies', 'culled-copies']);

    const plain = build(new THREE.Mesh());
    expect(Object.hasOwn(plain, 'needsRefresh')).toBe(false);
  });
});

describe('three\'s compare of a draw\'s lights', () => {
  /** A still draw kept across changes of the lights, as a shadow pass keeps its draws; `ask` a new pass. */
  function stillDraw(lights: THREE.Light[]) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new NodeMaterial());
    const lightsNode = new LightsNode().setLights(lights);
    const canvas = {};
    const renderer = { getMRT: () => null, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
    const observer = new NodeMaterialObserver({ object: mesh, material: mesh.material, geometry: mesh.geometry, context: {} } as never) as unknown as { needsRefresh(renderObject: object, frame: object): number };
    const renderObject = { object: mesh, material: mesh.material, geometry: mesh.geometry, lightsNode, bundle: null, scene: new THREE.Scene(), context: { width: 64, height: 64 }, renderer, _geometries: { attributes: { disposeVersion: 0, has: () => true } }, getVertexBuffers: () => [], getIndex: () => null };
    let renderId = 0;
    return { lightsNode, ask: () => observer.needsRefresh(renderObject, { renderer, renderId: ++renderId }) };
  }
  const caster = (size = 512): THREE.SpotLight => {
    const l = new THREE.SpotLight();
    l.castShadow = true;
    l.shadow.mapSize.set(size, size);
    return l;
  };
  const { FULL, SHARED } = RenderObjectRefreshType;

  it('refreshes the draw once when a light with a shadow comes or goes, and compares the new set from then on', () => {
    installLightsCompare();
    const [sun, lamp] = [caster(), caster()];
    const d = stillDraw([sun]);
    expect([d.ask(), d.ask(), d.ask()]).toEqual([FULL, SHARED, SHARED]);
    // A lamp with a shadow is lit while the game runs.
    d.lightsNode.setLights([sun, lamp]);
    expect([d.ask(), d.ask()]).toEqual([FULL, SHARED]);
    // Its map's size is compared like the first one's.
    lamp.shadow.mapSize.set(1024, 1024);
    expect([d.ask(), d.ask()]).toEqual([FULL, SHARED]);
    d.lightsNode.setLights([sun]);
    expect([d.ask(), d.ask()]).toEqual([FULL, SHARED]);
  });
});
