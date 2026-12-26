/**
 * The contact shadows' rest: they are the sun's, so without one nothing is
 * marched, and what the lit surfaces read is no shadow (a renderer that
 * draws nothing counts the passes).
 */
import * as THREE from 'three/webgpu';
import { texture, uniform } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { buildContactShadows, ContactShadowsLight } from './post-contact-shadows';
import { rehearse } from './stack-rehearsal';
import { recordingRenderer } from './shadow-renderer-fixture';

describe('the contact shadows', () => {
  it('are drawn while a light shines with shadows on, rest while none does, and start again without the frame before', () => {
    const { renderer } = recordingRenderer();
    let passes = 0;
    const r = Object.assign(renderer, {
      backend: {},
      getDrawingBufferSize: (into: THREE.Vector2) => into.set(1280, 720),
      getSize: (into: THREE.Vector2) => into.set(1280, 720),
      initRenderTarget: () => undefined,
      render: () => void (passes += 1),
    });
    const map = texture(new THREE.Texture());
    const pass = { getTextureNode: () => map, getViewZNode: () => map, _cameraNear: uniform(0.1), _cameraFar: uniform(100) };
    const scene = new THREE.Scene();
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    sun.position.set(3, 5, 1);
    scene.add(sun, sun.target);
    const camera = new THREE.PerspectiveCamera();
    const light = new ContactShadowsLight();
    const stage = buildContactShadows(r as never, pass as never, scene, light);
    /** Draws a frame: its passes, and whether its lit surfaces read the frame before's. */
    const frame = (): [number, boolean] => {
      passes = 0;
      stage.beforeFrame(camera);
      const read = light.active.value === 1;
      (stage.passes as { updateBefore(frame: object): void }).updateBefore({ renderer: r });
      stage.afterFrame(camera);
      return [passes, read];
    };
    expect([frame(), frame()]).toEqual([[1, false], [1, true]]);
    for (const off of [() => (sun.intensity = 0), () => (sun.visible = false), () => (sun.castShadow = false)]) {
      off();
      // The frame it goes out in still reads the last one drawn.
      expect([frame(), frame(), frame()]).toEqual([[0, true], [0, false], [0, false]]);
      // Its program is made with the others, for the sun may rise.
      const pipelines: Promise<void>[] = [];
      passes = 0;
      rehearse(r, () => void frame(), 10, pipelines);
      expect(passes).toBe(1);
      frame();
      Object.assign(sun, { intensity: 1, visible: true, castShadow: true });
      expect([frame(), frame()]).toEqual([[1, false], [1, true]]);
    }
    stage.dispose();
  });
});
