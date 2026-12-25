/** One sprite drawn on its own, as the editor's previews draw it. */
import type { SpriteComponent, SpriteSheet } from '@thirdlight/project-model';
import type { SpritePicture } from '@thirdlight/runtime';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { rowOf, rowsRenderer } from './sprite-rows-fixture';
import type { SpriteRows } from './sprite-rows';
import { SpriteStand, spriteSheetBox } from './sprite-stand';
import { settle } from './test-wgsl';

/** Three frames of a square metre side by side, the last reaching a metre further up. */
const sheet = (over: Partial<SpriteSheet> = {}): SpriteSheet => ({
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 16,
  pages: [{ color: 'hero-image', size: [64, 32] }],
  frames: [['stand', 0, 0, 0, 16, 16], ['step', 0, 16, 0, 16, 16], ['jump', 0, 32, 0, 16, 32]],
  animations: [
    { name: 'idle', steps: [[100]], directions: { front: ['stand'] } },
    { name: 'walk', steps: [[100], [100]], directions: { front: ['stand', 'step'] } },
  ],
  ...over,
});

function stand(component: SpriteComponent = { sheet: 'hero', animation: 'walk' }) {
  const loads: string[] = [];
  const now = { sheet: sheet() };
  const s = new SpriteStand(component, {
    sheet: (id) => (id === 'hero' ? now.sheet : undefined),
    loadTexture: async (id) => (loads.push(id), new THREE.Texture({ width: 64, height: 32 } as never)),
    textureKey: (id) => id,
  });
  const scene = new THREE.Scene();
  scene.add(s.root);
  const renderer = rowsRenderer(false);
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1, 6);
  const mesh = (): THREE.Mesh | undefined => {
    let found: THREE.Mesh | undefined;
    s.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh === true && o.visible) found = o as THREE.Mesh;
    });
    return found;
  };
  const rows = (s as unknown as { sprites: { rows: SpriteRows } }).sprites.rows;
  return {
    s,
    scene,
    loads,
    now,
    mesh,
    frame: (picture?: SpritePicture): void => {
      s.frame(renderer, camera, picture);
      s.drawn();
    },
    /** Where the frame shown starts on its page, 0 to 1. */
    at: (): number => rowOf(rows, renderer, 0)[0]![0]!,
  };
}
const walk = (step: number): SpritePicture => ({ sheet: 'hero', animation: 'walk', step, frame: null, direction: 'object' });

describe('a sprite on its own', () => {
  it('shows what its component starts with once its image is here, then what it is told', async () => {
    const t = stand();
    t.frame();
    expect([t.s.waiting, t.mesh()]).toEqual([true, undefined]);
    await settle();
    t.frame();
    expect([t.s.waiting, t.mesh() !== undefined, t.at()]).toEqual([false, true, 0]);
    t.frame(walk(1));
    expect(t.at()).toBe(0.25);
    t.frame({ ...walk(0), animation: null, frame: 'jump' });
    expect(t.at()).toBe(0.5);
    t.frame();
    expect(t.at()).toBe(0);
    expect(t.loads).toEqual(['hero-image']);
  });

  it('is made again from an edited sheet without reading its image again', async () => {
    const t = stand();
    t.frame();
    await settle();
    t.frame(walk(1));
    t.now.sheet = sheet({ frames: [['stand', 0, 0, 0, 16, 16], ['step', 0, 48, 0, 16, 16]] });
    t.s.remake();
    t.frame(walk(1));
    await settle();
    t.frame(walk(1));
    expect([t.s.waiting, t.mesh() !== undefined, t.at(), t.loads]).toEqual([false, true, 0.75, ['hero-image']]);
    t.s.remake({ sheet: 'hero', frame: 'stand' });
    t.frame();
    expect(t.at()).toBe(0);
    t.s.dispose();
    expect(t.scene.children).toEqual([]);
  });

  it('takes the space of its largest picture, however it is turned', () => {
    const box = spriteSheetBox(sheet());
    expect([box.min.toArray(), box.max.toArray()]).toEqual([[-0.5, 0, -0.5], [0.5, 2, 0.5]]);
  });
});
