/**
 * Motion vectors under blended draws: what a blended material writes into
 * the motion target leaves the target as it was under the blend state three
 * makes for it (its WebGPU pipeline's own factors, applied as WebGPU blends),
 * for every blend the engine's effects and mesh decals use and three's own
 * modes; opaque draws write their motion.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { blendedMaterials, blendOver } from './blend-fixture';
import { applyBlend } from './effects-draw';
import { blendsOver, installMotionVectors, keepValueOf, lastCameraRight, lastCameraUp, MOTION_TARGET, MotionCamera, motionFrameBegins } from './motion-vectors';

describe('the last frame of the camera', () => {
  const at = (yaw: number, pitch: number): THREE.PerspectiveCamera => {
    const c = new THREE.PerspectiveCamera();
    c.position.set(3, 2, 1);
    c.rotation.set(pitch, yaw, 0, 'YXZ');
    c.updateMatrixWorld();
    return c;
  };
  const shownBy = (picture: MotionCamera) => (c: THREE.PerspectiveCamera): void => picture.frame(c.projectionMatrix, c.matrixWorldInverse);
  const kept = (): number[][] => [lastCameraRight, lastCameraUp].map((n) => (n.value as THREE.Vector3).toArray().map((v) => Math.round(v * 1e6) / 1e6 + 0));

  it('keeps how the camera stood: where its right and its up went', () => {
    const show = shownBy(new MotionCamera());
    const [a, b] = [at(Math.PI / 2, 0), at(0, -Math.PI / 6)];
    show(a);
    // The first frame moved from nowhere else.
    expect(kept()).toEqual([[0, 0, -1], [0, 1, 0]]);
    show(b);
    expect(kept()).toEqual([[0, 0, -1], [0, 1, 0]]);
    show(b);
    expect(kept()).toEqual([[1, 0, 0], [0, 0.866025, -0.5]]);
  });

  it('is each picture\'s own where several are drawn in one frame', () => {
    const [left, right] = [shownBy(new MotionCamera()), shownBy(new MotionCamera())];
    const [a, b] = [at(Math.PI / 2, 0), at(0, 0)];
    left(a);
    right(b);
    // Nobody turned: in neither picture did anything move.
    left(a);
    expect(kept()[0]).toEqual([0, 0, -1]);
    right(b);
    expect(kept()[0]).toEqual([1, 0, 0]);
  });
});

describe('motion vectors under blended draws', () => {
  it('a blended draw leaves the motion behind it as it was', () => {
    const behind = [0.0123, -0.0456, 0, 1];
    for (const [name, m] of blendedMaterials()) {
      expect(blendsOver(m), name).toBe(true);
      const k = keepValueOf(m);
      const out = blendOver(m, [k, k, k, k], behind);
      out.forEach((v, i) => expect(v, `${name} channel ${i}`).toBeCloseTo(behind[i]!, 9));
    }
  });

  it('opaque draws (and an opaque effect output) write their own motion', () => {
    const plain = new THREE.MeshStandardNodeMaterial();
    expect(blendsOver(plain)).toBe(false);
    const opaque = new THREE.MeshBasicNodeMaterial();
    applyBlend(opaque, 'opaque');
    expect(blendsOver(opaque)).toBe(false);
  });

  it('caches needsVelocity per (renderId, renderer) across velocity transitions and falls back uncached without renderId', () => {
    installMotionVectors();
    const mat = new THREE.MeshStandardNodeMaterial();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    const scene = new THREE.Scene();
    const lightsNode = new THREE.LightsNode().setLights([]);
    const builder = { material: mat, object: mesh, geometry: mesh.geometry, context: {} };
    const observer = new THREE.NodeMaterialObserver(builder as never) as unknown as {
      needsRefresh(renderObject: object, frame: { renderer: unknown; renderId?: number }): number;
    };
    const mrtWithVelocity = { has: (name: string) => name === MOTION_TARGET };
    let mrt: { has(name: string): boolean } | null = mrtWithVelocity;
    let getMrtCalls = 0;
    const canvas = {};
    const renderer = {
      getMRT: () => {
        getMrtCalls += 1;
        return mrt;
      },
      getRenderTarget: () => null,
      getOutputRenderTarget: () => null,
      getCanvasTarget: () => canvas,
    };
    const attributes = { disposeVersion: 0, has: () => true };
    const ro = {
      object: mesh,
      material: mat,
      geometry: mesh.geometry,
      lightsNode,
      bundle: null,
      scene,
      context: { width: 64, height: 64 },
      renderer,
      _geometries: { attributes },
      getVertexBuffers: () => [],
      getIndex: () => null,
    };
    const FULL = THREE.RenderObjectRefreshType.FULL;
    const NONE = THREE.RenderObjectRefreshType.NONE;
    const SHARED = THREE.RenderObjectRefreshType.SHARED;
    const ask = (renderId?: number): number => observer.needsRefresh(ro, { renderer, ...(renderId === undefined ? {} : { renderId }) });
    const frame = (renderId?: number): number => {
      motionFrameBegins();
      return ask(renderId);
    };

    // Velocity on: getMRT queried once across multiple calls with the same renderId (the first of all ends before three
    // notes the render it was in).
    expect([frame(10), ask(10)]).toEqual([FULL, SHARED]);
    expect(getMrtCalls).toBe(1);
    // The next frame rolls the last places over.
    expect([frame(11), ask(11)]).toEqual([FULL, NONE]);
    expect(getMrtCalls).toBe(2);

    // Next renderId with velocity off: queries once and returns SHARED then NONE.
    mrt = null;
    expect([frame(12), ask(12)]).toEqual([SHARED, NONE]);
    expect(getMrtCalls).toBe(3);

    // Next renderId with velocity back on: queries once and returns SHARED then NONE (no change), and FULL after a move.
    mrt = mrtWithVelocity;
    expect([frame(13), ask(13)]).toEqual([SHARED, NONE]);
    expect(getMrtCalls).toBe(4);

    // Absent renderId falls back to uncached velocity checks on every call (and triggers rollover after a move).
    mesh.matrixWorld.elements[12] = 5;
    expect(frame()).toBe(FULL);
    mrt = null;
    expect(frame()).toBe(NONE);
    mrt = mrtWithVelocity;
    expect(frame()).toBe(FULL);
    expect(getMrtCalls).toBe(7);
  });
});
