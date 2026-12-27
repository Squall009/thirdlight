/**
 * What lies round the eye for players at one machine: what is pressed and the ripples. Players near
 * each other share one of each; one who walks off gets their own, which goes on from what they had; and each picture's
 * draws read the one round its player.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { eyesAt, moveEye } from './eyes-fixture';
import { InteractorView, type InteractorDeps } from './interactors';
import { createMaterialLibrary } from './material-library';

/** A renderer that keeps count of the passes and what was copied into what. */
function recorder(): { backend: { isWebGLBackend: boolean }; computes: number; copies: [THREE.Texture, THREE.Texture][]; compute(): void; copyTextureToTexture(src: THREE.Texture, dst: THREE.Texture): void } {
  const r = { backend: { isWebGLBackend: false }, computes: 0, copies: [] as [THREE.Texture, THREE.Texture][], compute: () => void (r.computes += 1), copyTextureToTexture: (src: THREE.Texture, dst: THREE.Texture) => void r.copies.push([src, dst]) };
  return r;
}

/** Two players' characters (`pressing`: they press into what is under them), each seen by their own camera from right above. */
function players(pressing = true) {
  const library = createMaterialLibrary({ loadTexture: async () => null });
  const [a, b] = eyesAt([0, 5, 0], [2, 5, 0]) as [THREE.PerspectiveCamera, THREE.PerspectiveCamera];
  const eyes = new Map([['a', a], ['b', b]]);
  const deps: InteractorDeps = {
    matrix: (id, out) => (pressing && eyes.has(id) ? (out.makeTranslation(eyes.get(id)!.position.x, 0, eyes.get(id)!.position.z), true) : false),
    drawn: () => [],
    components: () => ({ controller: {} }),
    cameraTarget: () => 'a',
    named: () => null,
    beside: () => ['b'],
    interactors: () => [],
  };
  const view = new InteractorView(deps, library.interactions);
  const renderer = recorder();
  let ms = 0;
  library.fluid.meshWater();
  const { interaction, ripples } = library;
  return {
    library, view, renderer, a, b,
    /** A frame; the passes it ran and what it copied. */
    frame(cameras: readonly THREE.Camera[] = [a, b]) {
      renderer.computes = 0;
      renderer.copies.length = 0;
      ms += 1000 / 60;
      library.setPictures(cameras);
      view.update(renderer, cameras, ms);
      library.fluidFrame(renderer as never, cameras, ms / 1000);
      return { computes: renderer.computes, copies: [...renderer.copies] };
    },
    /** What the programs are told while `camera`'s picture is drawn: the middles of the windows of the pressed and of the ripples, whether there is something in them, and the textures. */
    told(camera: THREE.Camera) {
      library.enter(camera);
      const middle = (w: { rect: { value: THREE.Vector4 } }): number => w.rect.value.x + 1 / w.rect.value.z / 2;
      return {
        pressed: [middle(interaction.window), interaction.live.value as number], ripples: [middle(ripples.window), ripples.live.value as number],
        textures: [(interaction as unknown as { motion: { value: THREE.Texture } }).motion.value, (ripples as unknown as { heights: { value: THREE.Texture } }).heights.value],
      };
    },
  };
}

describe('what lies round the eye with two players', () => {
  it('is one of each while they are near each other, round the middle between them', () => {
    const p = players();
    p.frame();
    const { computes } = p.frame();
    // One pass over what is pressed, one over the ripples.
    expect(computes).toBe(2);
    expect([p.library.interactions.all.length, p.told(p.a)]).toEqual([1, p.told(p.b)]);
    expect(p.told(p.b)).toMatchObject({ pressed: [1, 1], ripples: [1, 1] });
    p.library.dispose();
  });

  it('is one for each once they are far from each other: the one who went off goes on from what they had, and each picture reads its own', () => {
    const p = players();
    p.frame();
    p.frame();
    const shared = p.told(p.b).textures;
    moveEye(p.b, 100, 5, 0);
    const { copies } = p.frame();
    const own = { a: p.told(p.a), b: p.told(p.b) };
    expect(own.a).toMatchObject({ pressed: [0, 1], ripples: [0, 1] });
    expect(own.b).toMatchObject({ pressed: [100, 1], ripples: [100, 1] });
    expect(own.a.textures).toEqual(shared);
    for (const [i, texture] of own.b.textures.entries()) {
      expect(texture).not.toBe(shared[i]);
      expect(copies.some(([src, dst]) => src === shared[i] && dst === texture)).toBe(true);
    }
    expect(p.frame().computes).toBe(4);
    // Near again: the first's for both, and the second's rests until they part again.
    moveEye(p.b, 1, 5, 0);
    expect(p.frame().computes).toBe(2);
    expect(p.told(p.b).textures).toEqual(shared);
    expect(p.library.interactions.all.length).toBe(2);
    p.library.dispose();
  });

  it('ripples a splash where each of them may see it', () => {
    const p = players(false);
    moveEye(p.b, 100, 5, 0);
    p.frame();
    expect([p.frame().computes, p.told(p.a).ripples, p.told(p.b).ripples[1]]).toEqual([0, [expect.any(Number), 0], 0]);
    p.library.splash(100, 1, 1);
    expect(p.frame().computes).toBe(2);
    expect([p.told(p.a).ripples, p.told(p.b).ripples]).toEqual([[0, 1], [100, 1]]);
    p.library.dispose();
  });
});
