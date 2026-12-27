/**
 * Draws under a target holding motion vectors: three's own material observer
 * (`NodeMaterialObserver`, the per-draw check of whether a draw's uniforms and
 * bindings need refreshing) with the engine's motion hook installed. A still
 * draw is refreshed fully once more after its last full refresh (so the last
 * frame's matrices roll over to this frame's), then no more; a moved draw again
 * gets two; outside a motion target three's own rule is unchanged.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { installMotionVectors, MOTION_TARGET, motionFrameBegins, motionRefresh } from './motion-vectors';

const { FULL } = THREE.RenderObjectRefreshType;

type Observer = { needsRefresh(renderObject: object, frame: object): number };

/** One draw of a plain mesh as three's renderer hands it to its observer, once a frame, or `again` in the same one. */
function drawOf(mrt: unknown): { mesh: THREE.Mesh; refresh(): number; again(): number } {
  installMotionVectors();
  const material = new THREE.MeshBasicMaterial({ color: 0x808080 });
  const geometry = new THREE.BoxGeometry();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.updateMatrixWorld();
  const Ctor = (THREE as unknown as { NodeMaterialObserver: new (builder: object) => Observer }).NodeMaterialObserver;
  const observer = new Ctor({ material, object: mesh, context: {} });
  const lightsNode = new THREE.LightsNode();
  // The render object's buffers as three's geometry component keeps them (none disposed), drawn into the canvas.
  const attributes = { disposeVersion: 0, has: () => true };
  const canvas = {};
  const renderer = { getMRT: () => mrt, getRenderTarget: () => null, getOutputRenderTarget: () => null, getCanvasTarget: () => canvas };
  const renderObject = { object: mesh, material, geometry, lightsNode, bundle: null, scene: new THREE.Scene(), context: { width: 64, height: 64 }, renderer, _geometries: { attributes }, getVertexBuffers: () => [], getIndex: () => null };
  let renderId = 0;
  const again = (): number => {
    renderId += 1;
    return observer.needsRefresh(renderObject, { renderer, renderId });
  };
  return {
    mesh,
    refresh(): number {
      motionFrameBegins();
      return again();
    },
    again,
  };
}

const motion = (): unknown => TSL.mrt({ output: TSL.vec4(1), [MOTION_TARGET]: TSL.vec4(0) });

describe('motion refresh', () => {
  it('refreshes a still draw fully twice, then not; a move gives two more', () => {
    const d = drawOf(motion());
    const kinds = [d.refresh(), d.refresh(), d.refresh(), d.refresh()];
    expect(kinds.map((k) => k === FULL)).toEqual([true, true, false, false]);
    d.mesh.position.x = 1;
    d.mesh.updateMatrixWorld();
    const moved = [d.refresh(), d.refresh(), d.refresh()];
    expect(moved.map((k) => k === FULL)).toEqual([true, true, false]);
  });

  it('keeps three’s own rule without a motion target', () => {
    const d = drawOf(TSL.mrt({ output: TSL.vec4(1) }));
    expect([d.refresh(), d.refresh(), d.refresh()].map((k) => k === FULL)).toEqual([true, false, false]);
    const none = drawOf(null);
    expect([none.refresh(), none.refresh()].map((k) => k === FULL)).toEqual([true, false]);
  });

  it('gives one more full refresh after each full one, never two', () => {
    const drawn = {};
    const next = (own: number): number => {
      motionFrameBegins();
      return motionRefresh(drawn, own, FULL);
    };
    expect(next(FULL)).toBe(FULL);
    expect(next(0)).toBe(FULL);
    expect(next(0)).toBe(0);
    expect(next(1)).toBe(1);
  });

  it('gives that one on the next frame, not to a draw drawn twice in its own', () => {
    const d = drawOf(motion());
    d.refresh();
    d.refresh();
    d.refresh();
    d.mesh.position.x = 1;
    d.mesh.updateMatrixWorld();
    expect([d.refresh(), d.again()].map((k) => k === FULL)).toEqual([true, false]);
    expect([d.refresh(), d.again()].map((k) => k === FULL)).toEqual([true, false]);
    expect(d.refresh()).not.toBe(FULL);
  });
});
