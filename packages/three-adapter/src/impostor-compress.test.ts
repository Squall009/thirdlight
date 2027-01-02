/**
 * The impostors' atlases kept compressed: how their levels lie for the copy, what they take, and that the store waits for
 * the program, lets what was drawn go, has room for more models and gives the sets' quads the new textures on another
 * renderer. What the blocks look like needs a graphics card (checked in the browser).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { memoryBudgetBytes } from '@thirdlight/project-model';

import { IMPOSTOR_FRAMES, ImpostorStore, impostorAtlasBytes, type ImpostorRenderer } from './impostor';
import { compressedAtlasBytes, compressedLevels, ImpostorCompressor, impostorCompressFromUrl } from './impostor-compress';
import type { ModelInstance } from './visual';

const SIZE = 1024;

const pageRenderer = (): ImpostorRenderer => {
  let target: THREE.RenderTarget | null = null;
  return { autoClear: true, getRenderTarget: () => target, setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t), getMRT: () => null, setMRT: () => undefined, setClearColor: () => undefined, getClearColor: (c: THREE.Color) => c, getClearAlpha: () => 1, clear: () => undefined, render: () => undefined } as unknown as ImpostorRenderer;
};

const model = { glbRoot: new THREE.Group().add(new THREE.Mesh(new THREE.BoxGeometry(1, 3, 1), new THREE.MeshStandardMaterial())) } as unknown as ModelInstance;

/** A compressor that gives textures of the right size, once `ready`. */
function compressor() {
  const seen = { ready: true, given: [] as THREE.Texture[], from: [] as THREE.Texture[] };
  const one = {
    get ready() {
      return seen.ready;
    },
    compress(albedo: THREE.Texture, normals: THREE.Texture, size: number) {
      seen.from.push(albedo, normals);
      const [a, n] = [0, 1].map(() => new THREE.CompressedTexture([], size, size, THREE.RGBA_BPTC_Format)) as unknown as [THREE.Texture, THREE.Texture];
      seen.given.push(a, n);
      return { albedo: a, normals: n };
    },
  };
  return { seen, one };
}

const disposed = (t: THREE.EventDispatcher<{ dispose: object }>): { count: number } => {
  const c = { count: 0 };
  t.addEventListener('dispose', () => void (c.count += 1));
  return c;
};

describe('compressed impostor atlases', () => {
  it('lay every level out in rows a copy takes, each where a binding may start, down to one texel in one block', () => {
    const { levels, bytes } = compressedLevels(SIZE);
    expect(levels.map((l) => l.blocks)).toEqual([256, 128, 64, 32, 16, 8, 4, 2, 1, 1, 1]);
    expect(levels.every((l) => l.offset % 256 === 0 && l.bytesPerRow % 256 === 0 && l.bytesPerRow >= l.blocks * 16)).toBe(true);
    levels.forEach((l, i) => expect(l.offset + l.bytesPerRow * l.blocks).toBe(levels[i + 1]?.offset ?? bytes));
    // A quarter of what is drawn (the last levels are whole blocks).
    expect(compressedAtlasBytes(SIZE) / impostorAtlasBytes()).toBeCloseTo(0.25, 4);
  });

  it('are kept in place of what was drawn, once the program is there; the medium tier then has room for the trees of a town', () => {
    const { seen, one } = compressor();
    seen.ready = false;
    const renderer = pageRenderer();
    const problems: string[] = [];
    const store = new ImpostorStore({ renderer: () => renderer, template: () => model, budgetBytes: () => memoryBudgetBytes({ lighting: 'medium' }, 'impostors'), compressor: () => one, onProblem: (c) => void problems.push(c), now: () => 0 });
    let told = 0;
    for (let k = 0; k < 16; k++) store.get(`tree-${k}`, undefined, () => (told += 1));
    for (let k = 0; k < IMPOSTOR_FRAMES ** 2 + 4; k++) store.update();
    // Drawn, and waiting for the program: no quad yet, and what was drawn counts whole.
    expect([told, store.diagnostics().bytes]).toEqual([0, impostorAtlasBytes()]);
    seen.ready = true;
    for (let k = 0; k < 17 * IMPOSTOR_FRAMES ** 2 && store.diagnostics().baked < 16; k++) store.update();
    expect([told, problems, seen.given.length]).toEqual([16, [], 32]);
    expect(store.diagnostics()).toMatchObject({ baked: 16, overBudget: 0, bytes: 16 * compressedAtlasBytes(SIZE) });
    const let_ = seen.given.map(disposed);
    store.dispose();
    expect(let_.every((c) => c.count === 1)).toBe(true);
  });

  it('are made again on another renderer and read by the quad the sets draw; one that compresses nothing keeps what it draws', () => {
    const { seen, one } = compressor();
    let renderer = pageRenderer();
    let by: typeof one | null = one;
    const store = new ImpostorStore({ renderer: () => renderer, template: () => model, budgetBytes: () => 2 * impostorAtlasBytes(), compressor: () => by, now: () => 0 });
    const bake = (): void => { for (let k = 0; k < 2 * IMPOSTOR_FRAMES ** 2 && store.update(); k++); };
    store.get('tree', undefined, () => undefined);
    bake();
    const quad = store.get('tree', undefined, () => undefined)!;
    const worn = quad.material as THREE.Material & { colorNode: unknown };
    const [first, colour] = [disposed(seen.given[0]!), worn.colorNode];
    renderer = pageRenderer();
    bake();
    expect([first.count, seen.given.length, store.diagnostics().bytes]).toEqual([1, 4, compressedAtlasBytes(SIZE)]);
    expect(store.get('tree', undefined, () => undefined)).toBe(quad);
    expect(quad.material).toBe(worn);
    expect(worn.colorNode).not.toBe(colour);
    by = null;
    renderer = pageRenderer();
    bake();
    expect([seen.given.length, store.diagnostics().bytes]).toEqual([4, impostorAtlasBytes()]);
    store.dispose();
  });

  it('are made only by WebGPU on a card that reads BC textures, and not with the page flag off', () => {
    expect(ImpostorCompressor.of(pageRenderer())).toBeNull();
    const device = { features: new Set<string>(), createShaderModule: () => ({}), createComputePipeline: () => ({}) };
    const renderer = { backend: { isWebGPUBackend: true, device } };
    expect(ImpostorCompressor.of(renderer)).toBeNull();
    device.features.add('texture-compression-bc');
    expect(ImpostorCompressor.of(renderer)?.ready).toBe(true);
    expect([impostorCompressFromUrl(''), impostorCompressFromUrl('?impostorCompress=off')]).toEqual([true, false]);
  });
});
