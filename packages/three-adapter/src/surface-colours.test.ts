/**
 * The surfaces' colours, which the live probes bounce light with, are written by the draws themselves: a few draws a
 * frame, each on its turn (`SurfaceCacheTextures.writes`), and only once what they draw has a program for it. The
 * probes round a change are lit again when every draw there has had its turn since (`SurfaceColourChanges`).
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { attachFirstDraws, FirstDraws } from './first-draws';
import { installLocalLightModes, localLightVariant } from './local-lights';
import { variantSource } from './material-variant';
import { collectingDraws } from './node-builds';
import { COLOUR_TURNS, SURFACE_READ_CAPTURE, SURFACE_READ_KEY, SURFACE_READ_LIVE_KEY, SurfaceCacheTextures, colourWriteMissed } from './surface-cache-read';
import { SURFACE_READ } from './surface-cache-lookup';
import { SurfaceColourChanges } from './surface-changes';
import { bounceRayMetres } from './tracer-scene';

type Box = { min: readonly number[]; max: readonly number[] } | null;

/** The changes over probes that write down what is marked, and `frame`s of a page whose draws take turns. */
function changes(ready = (): boolean => true) {
  const marked: Box[] = [];
  const c = new SurfaceColourChanges({ markBox: (min, max) => void marked.push(min === null || max === null ? null : { min, max }) }, ready, 2);
  /** `n` frames, `missed` draws without a program in each round; how many rounds began. */
  const frames = (n: number, missed = 0, lookup = true): number => {
    let begun = 0;
    for (let i = 0; i < n; i += 1) if (c.frame(COLOUR_TURNS, missed, lookup)) begun += 1;
    return begun;
  };
  return { c, marked, frames };
}

describe('surfaces whose colours changed', () => {
  it('are bounced anew once every draw had its turn since, and not before', () => {
    const { c, marked, frames } = changes();
    // The scene came in: its first probes bounced no colour of it.
    expect(c.pending).toBe(true);
    expect(frames(1)).toBe(1);
    frames(COLOUR_TURNS - 1);
    expect(marked).toEqual([]);
    frames(1);
    expect(marked).toEqual([null]);
    expect(c.pending).toBe(false);
    frames(100);
    expect(marked).toHaveLength(1);

    c.changed([0, 0, 0], [1, 1, 1]);
    c.changed([10, 0, 0], [11, 2, 1]);
    expect(c.pending).toBe(true);
    frames(COLOUR_TURNS + 1);
    const r = bounceRayMetres(2);
    expect(marked[1]).toEqual({ min: [-r, -r, -r], max: [11 + r, 2 + r, 1 + r] });
  });

  it('while others are written wait for a round of their own: theirs may have had their turn already', () => {
    const { c, marked, frames } = changes();
    frames(COLOUR_TURNS + 1);
    marked.length = 0;
    c.changed([0, 0, 0], [1, 1, 1]);
    frames(COLOUR_TURNS - 5);
    c.changed([50, 0, 0], [51, 1, 1]);
    frames(6);
    const r = bounceRayMetres(2);
    expect(marked).toEqual([{ min: [-r, -r, -r], max: [1 + r, 1 + r, 1 + r] }]);
    expect(c.pending).toBe(true);
    frames(COLOUR_TURNS);
    expect(marked[1]).toEqual({ min: [50 - r, -r, -r], max: [51 + r, 1 + r, 1 + r] });
    expect(c.pending).toBe(false);
    // A material edited in place may be anywhere.
    c.changed([0, 0, 0], [1, 1, 1]);
    c.all();
    frames(COLOUR_TURNS + 1);
    expect(marked[2]).toBeNull();
  });

  it('are given another round where a draw had no program to write with', () => {
    const { marked, frames } = changes();
    expect(frames(1)).toBe(1);
    // Told of each round that begins: what was missed is counted anew in it.
    expect(frames(COLOUR_TURNS, 3)).toBe(1);
    expect(frames(COLOUR_TURNS, 1)).toBe(1);
    expect(marked).toEqual([]);
    expect(frames(COLOUR_TURNS)).toBe(0);
    expect(marked).toEqual([null]);
  });

  it('wait until they are made and the draws find their places', () => {
    let made = false;
    const { c, marked, frames } = changes(() => made);
    expect(frames(100)).toBe(0);
    made = true;
    expect(frames(100, 0, false)).toBe(0);
    expect([marked, c.pending]).toEqual([[], true]);
    frames(COLOUR_TURNS + 1);
    expect([marked, c.pending]).toEqual([[null], false]);
  });
});

describe('a draw writes its surface\'s colours on its turn', () => {
  const textures = (): SurfaceCacheTextures => new SurfaceCacheTextures(4, 0);

  it('each in one frame of thirty, and no frame has many more than its share of things made one after the other', () => {
    const tex = textures();
    for (const apart of [1, 2, 6, 11]) {
      const objects: THREE.Object3D[] = [];
      for (let i = 0; i < 900; i += 1) {
        objects.push(new THREE.Object3D());
        // What is made with it has ids of its own (a prop's group, its levels).
        for (let k = 1; k < apart; k += 1) new THREE.Object3D();
      }
      const times = new Map(objects.map((o) => [o, 0]));
      let most = 0;
      for (tex.turn = 0; tex.turn < COLOUR_TURNS; tex.turn += 1) {
        const now = objects.filter((o) => tex.writes(o));
        for (const o of now) times.set(o, times.get(o)! + 1);
        most = Math.max(most, now.length);
      }
      expect([...times.values()].every((n) => n === 1)).toBe(true);
      expect(most).toBeLessThan((900 / COLOUR_TURNS) * 1.3);
    }
    // No probe bounces them: nobody writes.
    tex.turn = -1;
    expect(Array.from({ length: 200 }, () => new THREE.Object3D()).some((o) => tex.writes(o))).toBe(false);
  });

  /** A renderer that writes down what it draws with, and a prop that reads the light in a scene whose light is live. */
  function drawing(first: boolean) {
    const drawn: THREE.Material[] = [];
    const renderer = { renderObject: (_o: THREE.Object3D, _s: THREE.Scene, _c: THREE.Camera, _g: THREE.BufferGeometry, m: THREE.Material) => void drawn.push(m) };
    installLocalLightModes(renderer as never);
    const scene = new THREE.Scene();
    const tex = textures();
    scene.userData[SURFACE_READ_LIVE_KEY] = tex;
    const prop = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardNodeMaterial());
    prop.userData[SURFACE_READ_KEY] = SURFACE_READ.model;
    const draws = new FirstDraws(() => undefined);
    if (first) attachFirstDraws(scene, draws);
    const camera = new THREE.PerspectiveCamera();
    const draw = (): THREE.Material => {
      renderer.renderObject(prop, scene, camera, prop.geometry, prop.material);
      return drawn.at(-1)!;
    };
    /** Whether it writes in each frame of a round. */
    const round = (): boolean[] => Array.from({ length: COLOUR_TURNS }, (_, turn) => {
      tex.turn = turn;
      return (draw() as unknown as Record<string, unknown>)[SURFACE_READ_CAPTURE] === true;
    });
    return { renderer, tex, prop, draws, draw, round };
  }

  it('with the variant of its material that writes, in that frame only', () => {
    const { tex, prop, round } = drawing(false);
    expect(round().filter(Boolean)).toHaveLength(1);
    expect(tex.missed).toBe(0);
    // Another variant of the same material in the others, one for all of them.
    expect(variantSource(localLightVariant(prop.material, 'pixel', { kind: SURFACE_READ.model, textures: tex }))).toBe(prop.material);
  });

  it('not in its first frame of all, nor for a precompile: it is drawn as in any other frame, and its colours are missed', () => {
    const { renderer, tex, prop, draws, draw, round } = drawing(true);
    expect(draws.drewBefore(prop)).toBe(false);
    expect(round().some(Boolean)).toBe(false);
    expect(tex.missed).toBe(1);
    // A precompile takes it as the frames between draw it, whosever turn it is, and nothing is missed by that.
    const wears = new Set<unknown>();
    collectingDraws(renderer, () => {
      for (let turn = 0; turn < COLOUR_TURNS; turn += 1) {
        tex.turn = turn;
        wears.add(draw());
      }
    });
    expect(wears.size).toBe(1);
    expect(tex.missed).toBe(1);
  });

  it('and is counted as missed where the frame drew it with what it had, its program not there yet', () => {
    const { tex, prop } = drawing(false);
    const read = { kind: SURFACE_READ.model, textures: tex };
    colourWriteMissed(localLightVariant(prop.material, 'pixel', read));
    colourWriteMissed(prop.material);
    expect(tex.missed).toBe(0);
    colourWriteMissed(localLightVariant(prop.material, 'pixel', { ...read, capture: true }));
    expect(tex.missed).toBe(1);
  });
});
