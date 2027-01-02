/**
 * The pictures of skies: loaded once whatever shows them, and turned into the cube three draws behind a scene a face a
 * frame, ahead of the frame that shows it (`cube-renderer-fixture.ts` keeps what each face was drawn with).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { cubeRenderer } from './cube-renderer-fixture';
import type { SkyLike } from './environment';
import { SkyImages } from './sky-images';
import { skyStruct } from './sky-numbers';

const PANO: SkyLike = { mode: 'texture', texture: 'pano' };
const OTHER: SkyLike = { mode: 'texture', texture: 'other' };
const CUBE: SkyLike = { mode: 'texture', cube: ['px', 'nx', 'py', 'ny', 'pz', 'nz'] };
const settled = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

function pictures(width = 1024) {
  const r = cubeRenderer();
  const asked: string[] = [];
  let arrived = 0;
  const images = new SkyImages({
    renderer: r.renderer as never,
    loadTexture: async (id) => {
      asked.push(id);
      return id === 'missing' ? null : new THREE.Texture({ width, height: width / 2 } as never);
    },
    arrived: () => (arrived += 1),
    now: () => 0,
  });
  return { ...r, images, asked, arrived: () => arrived };
}

describe("the pictures of skies", () => {
  it('are loaded once, whatever asks for them, and tell when they came', async () => {
    const p = pictures();
    expect(p.images.of(PANO)).toMatchObject({ image: null, background: null, failed: false });
    p.images.of({ ...PANO, intensity: 2, rotation: 90 });
    p.images.of(PANO);
    expect(p.asked).toEqual(['pano']);
    expect(p.images.takeChange()).toBe(false);
    await settled();
    expect(p.arrived()).toBe(1);
    expect([p.images.takeChange(), p.images.takeChange()]).toEqual([true, false]);
    const { image, background } = p.images.of(PANO);
    expect(image).toMatchObject({ mapping: THREE.EquirectangularReflectionMapping, colorSpace: THREE.SRGBColorSpace, generateMipmaps: false });
    expect(background, 'not shown before its cube is whole').toBeNull();
  });

  it('become a cube a face a frame, the same as at once', async () => {
    const whole = pictures(4096);
    whole.images.of(PANO);
    const sliced = pictures(4096);
    sliced.images.of(PANO);
    await settled();
    for (const p of [whole, sliced]) p.images.of(PANO).image!.uuid = 'the same picture';
    expect(whole.images.frame(true)).toBe(false);
    expect(whole.draws.map((d) => [d.face, d.level, d.texels])).toEqual([0, 1, 2, 3, 4, 5].map((f) => [f, 0, 2048 * 2048]));
    sliced.images.takeChange();
    const perFrame: number[] = [];
    while (sliced.images.frame(false)) {
      perFrame.push(sliced.draws.length);
      expect(sliced.images.of(PANO).background).toBeNull();
    }
    expect(perFrame).toEqual([1, 2, 3, 4, 5]);
    expect(sliced.images.takeChange()).toBe(true);
    const made = [whole, sliced].map((p) => p.images.of(PANO).background as THREE.CubeTexture);
    expect(made.every((c) => c.isCubeTexture)).toBe(true);
    expect(sliced.holds(made[1]!)).toBe(whole.holds(made[0]!));
  });

  it('of six faces need no cube made of them, and one that cannot be read is none', async () => {
    const p = pictures();
    p.images.of(CUBE);
    p.images.of({ mode: 'texture', texture: 'missing' });
    p.images.of({ mode: 'texture' });
    await settled();
    const cube = p.images.of(CUBE);
    expect((cube.background as THREE.CubeTexture).isCubeTexture).toBe(true);
    expect(cube.background).toBe(cube.image);
    expect(p.images.of({ mode: 'texture', texture: 'missing' })).toMatchObject({ image: null, background: null, failed: true });
    expect(p.images.of({ mode: 'texture' }).failed).toBe(true);
    expect(p.images.frame(false)).toBe(false);
    expect(p.draws).toHaveLength(0);
  });

  it('go once nothing shows them, and one whose cube is half made leaves nothing of it to the next', async () => {
    const p = pictures(4096);
    p.images.of(PANO);
    p.images.of(OTHER);
    await settled();
    p.images.frame(false);
    p.images.frame(false);
    let gone = 0;
    const first = p.draws[0]!.target;
    first.addEventListener('dispose', () => (gone += 1));
    p.images.of(PANO).image!.addEventListener('dispose', () => (gone += 1));
    p.images.keep(new Set([skyStruct(OTHER)]));
    expect(gone).toBe(2);
    while (p.images.frame(false));
    const second = p.draws.filter((d) => d.target !== first);
    expect(second.map((d) => d.face)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(p.images.of(OTHER).background).toBe(second[0]!.target.texture);
    // Asked for again it is read again.
    p.images.of(PANO);
    expect(p.images.of(PANO).image).toBeNull();
    await settled();
    expect(p.images.of(PANO).image).not.toBeNull();
    p.images.dispose();
  });

  it('defers disposal via turns on keep() and disposes immediately on dispose()', async () => {
    const r = cubeRenderer();
    const pending: (() => void)[] = [];
    const images = new SkyImages({
      renderer: r.renderer as never,
      loadTexture: async () => new THREE.Texture({ width: 4096, height: 2048 } as never),
      arrived: () => {},
      now: () => 0,
      turns: { stamp: 0, over: () => true, retire: (fn) => pending.push(fn) },
    });
    images.of(PANO);
    images.of(OTHER);
    await settled();
    images.frame(false);
    images.frame(false);
    let gone = 0;
    const first = r.draws[0]!.target;
    first.addEventListener('dispose', () => (gone += 1));
    images.of(PANO).image!.addEventListener('dispose', () => (gone += 1));
    images.keep(new Set([skyStruct(OTHER)]));
    expect(gone).toBe(0);
    expect(pending).toHaveLength(1);
    pending.splice(0).forEach((fn) => fn());
    expect(gone).toBe(2);
    let otherGone = 0;
    images.of(OTHER).image!.addEventListener('dispose', () => (otherGone += 1));
    images.dispose();
    expect(otherGone).toBe(1);
    expect(pending).toHaveLength(0);
  });

  it('that come after everything is gone are not kept', async () => {
    const p = pictures();
    p.images.of(PANO);
    p.images.dispose();
    await settled();
    expect(p.arrived()).toBe(0);
  });
});
