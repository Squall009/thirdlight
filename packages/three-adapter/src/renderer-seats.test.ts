/**
 * Several pictures of one scene from one renderer: a further one is drawn as the first is, on its own canvas and as
 * bright as it is itself, and the renderer rests with the first. three's own renderer, with only the GPU absent.
 */
import * as THREE from 'three';
import { mrt, output } from 'three/tsl';
import { MeshBasicNodeMaterial, WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { addSeat, inSeat, removeSeat, takesSeats } from './renderer-seats';

interface Inner {
  _destroyCanvasTarget(t: unknown): void;
  contextNode: { value: Record<string, unknown> };
}

const canvasOf = (name: string) => ({ name, width: 640, height: 360, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} });

async function renderer() {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const first = canvasOf('first');
  const r = new WebGPURenderer({ canvas: first as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, updateSize: () => undefined, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  return { r, inner: r as unknown as Inner, first, second: canvasOf('second') };
}

/** What of the renderer is its picture's, as a frame finds it. */
const found = (r: WebGPURenderer): unknown[] => [r.toneMapping, r.toneMappingExposure, r.getPixelRatio(), r.getSize(new THREE.Vector2()).toArray(), r.getRenderTarget(), r.getMRT(), r.domElement];

const lens = (): THREE.Camera => new THREE.PerspectiveCamera();

describe('two pictures from one renderer', () => {
  it('are drawn alike, the further one onto its own canvas and as bright as it is itself, and the renderer rests as the first has it', async () => {
    const { r, inner, second } = await renderer();
    expect(takesSeats(r)).toBe(true);
    addSeat(r, second, lens());
    inner.contextNode.value['mask'] = 'first';
    r.toneMapping = THREE.AgXToneMapping;
    r.toneMappingExposure = 1.5;
    r.setPixelRatio(2);
    // As a compile under way leaves them, over several frames.
    r.setRenderTarget(new THREE.RenderTarget(8, 8));
    r.setMRT(mrt({ output }));
    const mine = found(r);
    inSeat(r, second, () => {
      expect([r.toneMapping, inner.contextNode.value['mask'], r.getRenderTarget(), r.getMRT(), r.domElement]).toEqual([THREE.AgXToneMapping, 'first', null, null, second]);
      // What its own frame leaves is not the first's.
      r.toneMapping = THREE.NoToneMapping;
      r.toneMappingExposure = 0.5;
      r.setPixelRatio(1);
      r.setSize(320, 360, false);
      r.setRenderTarget(new THREE.RenderTarget(4, 4));
    });
    expect(found(r)).toEqual(mine);
    r.toneMapping = THREE.NeutralToneMapping;
    expect(inSeat(r, second, () => found(r))).toEqual([THREE.NeutralToneMapping, 0.5, 1, [320, 360], null, null, second]);
    expect([second.width, second.height]).toEqual([320, 360]);
  });

  it('three keeps what it knows of an object once for each camera, with one program for both', async () => {
    const { r, second } = await renderer();
    const camera = new THREE.PerspectiveCamera();
    addSeat(r, second, camera);
    const scene = new THREE.Scene();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new MeshBasicNodeMaterial());
    const inside = r as unknown as { _objects: { get(...a: unknown[]): { getCacheKey(): number; dispose(): void; material: THREE.Material; version: number; initialCacheKey: number } }; _renderContexts: { get(...a: unknown[]): unknown }; lighting: { getNode(s: THREE.Scene): unknown } };
    const lights = inside.lighting.getNode(scene);
    const context = inside._renderContexts.get();
    const of = (c: THREE.Camera, pass?: string | null) => inside._objects.get(mesh, mesh.material, scene, c, lights, context, null, pass);
    const [first, further] = [of(new THREE.PerspectiveCamera()), of(camera)];
    expect(further).not.toBe(first);
    expect(further.getCacheKey()).toBe(first.getCacheKey());
    // The same again for each, whichever of the first's cameras (a shadow's) draws; a pass by name is another record.
    expect([of(new THREE.OrthographicCamera()) === first, of(camera) === further, of(camera, null) === further, of(camera, 'backSide') === further]).toEqual([true, true, true, false]);
    // One that has to be made anew is found where it was asked for.
    further.initialCacheKey = -1;
    mesh.material.needsUpdate = true;
    const anew = of(camera);
    expect([anew === further, of(camera) === anew]).toEqual([false, true]);
  });

  it('give the renderer back when a frame throws, also from within the other\'s', async () => {
    const { r, first, second } = await renderer();
    addSeat(r, second, lens());
    expect(() => inSeat(r, second, () => { throw new Error('a bad draw'); })).toThrow('a bad draw');
    expect(r.domElement).toBe(first);
    inSeat(r, second, () => {
      expect(inSeat(r, first, () => r.domElement)).toBe(first);
      expect(r.domElement).toBe(second);
    });
  });

  it('that goes takes what the graphics card holds for its canvas along', async () => {
    const { r, inner, first, second } = await renderer();
    const gone: unknown[] = [];
    inner._destroyCanvasTarget = (t) => void gone.push((t as { domElement: unknown }).domElement);
    addSeat(r, second, lens());
    inSeat(r, second, () => r.setSize(100, 100, false));
    removeSeat(r, second);
    removeSeat(r, first);
    expect(gone).toEqual([second]);
    // A late caller of the picture that went draws nowhere new.
    expect(inSeat(r, second, () => r.domElement)).toBe(first);
  });

  it('a renderer that draws one picture, or none that takes seats, is left alone', async () => {
    const { r } = await renderer();
    expect(inSeat(r, 'anything', () => 7)).toBe(7);
    expect(takesSeats({ backend: { isWebGPUBackend: true } })).toBe(false);
    expect(takesSeats(Object.assign(Object.create(r) as object, { backend: {} }))).toBe(false);
  });
});
