import * as THREE from 'three/webgpu';
import { texture } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { buildTaau, samePose, TAAU_HOLD_FRAMES, TAAU_STILL_EPSILON } from './post-taau';
import { recordingRenderer } from './shadow-renderer-fixture';

describe('the temporal upscale\'s still camera', () => {
  it('stops the jitter after some frames, and waits as long again after it moved, the size changed or the picture was not to be held', () => {
    const camera = new THREE.PerspectiveCamera();
    const map = (): never => texture(new THREE.Texture()) as never;
    const target = new THREE.RenderTarget(16, 9);
    const stage = buildTaau({ beauty: { node: map(), target }, depth: map(), motion: map(), camera, size: () => target, room: null });
    const node = stage.output as { holding: boolean; setViewOffset(w: number, h: number): void; clearViewOffset(): void };
    let size: [number, number] = [16, 9];
    /** How many frames until the camera stands where it stood the frame before (at most `most`). */
    const held = (most = 2 * TAAU_HOLD_FRAMES): number => {
      let was = '';
      for (let i = 1; i <= most; i += 1) {
        node.setViewOffset(...size);
        const { offsetX, offsetY } = camera.view!;
        node.clearViewOffset();
        if (was === `${offsetX} ${offsetY}`) return i;
        was = `${offsetX} ${offsetY}`;
      }
      return Infinity;
    };
    // The first frame that holds still takes the next place; the one after it stands there.
    const first = held();
    expect(first).toBeGreaterThanOrEqual(TAAU_HOLD_FRAMES);
    expect(first).toBeLessThan(TAAU_HOLD_FRAMES + 4);
    expect(held(2)).toBe(2);
    camera.position.x = 1;
    expect(held()).toBe(first);
    expect(held(2)).toBe(2);
    size = [16, 10];
    expect(held()).toBe(first);
    size = [20, 10];
    expect(held()).toBe(first);
    expect(held(2)).toBe(2);
    stage.setHoldAllowed(false);
    expect(held()).toBe(Infinity);
    stage.setHoldAllowed(true);
    // One frame less: this camera has not moved, so its first frame counts.
    expect(held()).toBe(first - 1);
    stage.dispose();
  });

  it('reads a pose rebuilt in its last bits as still and a real move as moving', () => {
    // The pose Play's camera alternated between frame after frame (a 10 degree tilt composed again each step).
    const a = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0.9848077678595771, 0.17364809346329488, 2.5, 0, -0.17364809346329488, 0.9848077678595771, 8, 0, 0, 0, 1);
    const b = a.clone();
    b.elements[6] = -0.17364809346329485;
    b.elements[9] = 0.17364809346329485;
    expect(a.equals(b)).toBe(false);
    expect(samePose(a, b)).toBe(true);
    // A thousandth of a degree, or a tenth of a millimetre, is a move.
    const turned = new THREE.Matrix4().makeRotationY(1e-5).multiply(a);
    expect(samePose(a, turned)).toBe(false);
    const stepped = a.clone().setPosition(2.5, 0, 8.0001);
    expect(samePose(a, stepped)).toBe(false);
    expect(TAAU_STILL_EPSILON).toBeLessThan(1e-5);
  });
});

describe('the temporal upscale\'s two pictures', () => {
  it('change places every frame: one is drawn while the last frame\'s is read, and neither is copied', () => {
    const { renderer } = recordingRenderer();
    const screen = new THREE.Vector2(32, 18);
    const copied: THREE.Texture[] = [];
    const draws: { name: string; into: THREE.Texture; reads: THREE.Texture; moved: number }[] = [];
    const map = (): never => texture(new THREE.Texture()) as never;
    const target = new THREE.RenderTarget(16, 9);
    const stage = buildTaau({ beauty: { node: map(), target }, depth: map(), motion: map(), camera: new THREE.PerspectiveCamera(), size: () => target, room: null });
    const node = stage.output as { historyNode: { value: THREE.Texture }; sinceLast: { value: number }; _textureNode: { value: THREE.Texture }; setViewOffset(w: number, h: number): void; clearViewOffset(): void; updateBefore(frame: object): void };
    const drawing = Object.assign(renderer, {
      getDrawingBufferSize: (into: THREE.Vector2) => into.copy(screen),
      initRenderTarget: () => undefined,
      copyTextureToTexture: (from: THREE.Texture) => void copied.push(from),
      render: (quad: THREE.Object3D) => void draws.push({ name: quad.name, into: renderer.getRenderTarget()!.texture, reads: node.historyNode.value, moved: node.sinceLast.value }),
    });
    const frame = (): typeof draws => {
      draws.length = 0;
      node.setViewOffset(16, 9);
      node.updateBefore({ renderer: drawing });
      node.clearViewOffset();
      return [...draws];
    };
    // The first frame fills the history from its own input, and draws the still view's resolve once for its program.
    let was = frame();
    expect(was.map((d) => d.name)).toEqual(['TAAU.seed', 'TAAU', 'TAAU']);
    expect(was[1]!.reads).toBe(was[0]!.into);
    // What the camera did since the last frame is no motion in a history that is this frame's.
    expect(was.map((d) => d.moved)).toEqual([0, 0, 0]);
    const seen = new Set<THREE.Texture>();
    for (let i = 0; i < 5; i += 1) {
      const now = frame();
      expect(now).toHaveLength(1);
      expect(now[0]!.reads).toBe(was.at(-1)!.into);
      expect(now[0]!.moved).toBe(1);
      expect(now[0]!.into).not.toBe(now[0]!.reads);
      expect(node._textureNode.value).toBe(now[0]!.into);
      seen.add(now[0]!.into);
      was = now;
    }
    expect(seen.size).toBe(2);
    expect(copied).toEqual([]);
    // Another screen: both are made anew, and the history starts from this frame again.
    screen.set(40, 20);
    was = frame();
    expect(was.map((d) => d.name)).toEqual(['TAAU.seed', 'TAAU']);
    expect(was[1]!.reads).toBe(was[0]!.into);
    expect(was[1]!.moved).toBe(0);
    expect(frame()[0]!.moved).toBe(1);
    for (const t of seen as Set<THREE.Texture<{ width: number; height: number }>>) expect([t.image.width, t.image.height]).toEqual([40, 20]);
    stage.dispose();
  });
});
