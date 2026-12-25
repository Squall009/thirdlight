/**
 * Three's own makers of many draws run a few draws a frame: what they make is what they make in one go, whatever share
 * a frame has of it, and a draw too large for a frame is made in squares.
 */
import * as THREE from 'three';
import { PMREMGenerator } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { cubeRenderer } from './cube-renderer-fixture';
import { DrawSlices, type RunShare } from './draw-slices';
import type { PmremLike } from './own-target-draw';

const EVER = (): boolean => true;
const share = (cost: number, goesOn = EVER): RunShare => ({ cost, goesOn });
const texelsOf = (target: THREE.RenderTarget, level: number): number => (target.width >> level) ** 2;

/** three's light map of a picture `width` wide, made on a recording renderer: a frame's shares of it, or all at once. */
function map(width: number) {
  const r = cubeRenderer();
  const slices = new DrawSlices(r.renderer as never, texelsOf);
  const generator = new PMREMGenerator(slices.renderer as never) as unknown as PmremLike;
  const picture = new THREE.Texture({ width, height: width / 2 } as never);
  picture.mapping = THREE.EquirectangularReflectionMapping;
  picture.uuid = 'the picture';
  const target = slices.dry(() => generator.fromEquirectangular(picture));
  const made = (s: RunShare | null): boolean => slices.run(() => void generator.fromEquirectangular(picture, target), s);
  return { ...r, slices, target, made, holds: () => r.holds(target.texture) };
}

describe("three's draws in slices", () => {
  it('makes in many frames what is made in one, whatever a frame has room for', () => {
    const whole = map(1024);
    expect(whole.draws, 'nothing is drawn to have the target handed out').toHaveLength(0);
    expect(whole.made(null)).toBe(true);
    // Six faces of the picture as a cube, and of the light map's six levels.
    expect(whole.draws).toHaveLength(42);
    for (const cost of [64 * 64, 256 * 256, 3 * 256 * 256, 1e9]) {
      const sliced = map(1024);
      let frames = 1;
      while (!sliced.made(share(cost))) frames += 1;
      expect(sliced.holds()).toBe(whole.holds());
      expect(sliced.draws.reduce((n, d) => n + d.texels, 0)).toBe(whole.draws.reduce((n, d) => n + d.texels, 0));
      expect(frames).toBe({ [64 * 64]: 224, [256 * 256]: 14, [3 * 256 * 256]: 5, [1e9]: 1 }[cost]);
    }
  });

  it('draws in a frame what its share allows and no more, one step at least, and stops when its time is up', () => {
    const sliced = map(1024);
    const frame = (s: RunShare): number => {
      const before = sliced.draws.length;
      sliced.made(s);
      return sliced.draws.slice(before).reduce((n, d) => n + d.texels, 0);
    };
    expect(frame(share(2 * 256 * 256))).toBe(2 * 256 * 256);
    expect(frame(share(5 * 256 * 256 + 1))).toBe(5 * 256 * 256);
    // Three draws' time.
    let left = 3;
    expect(frame(share(1e9, () => (left -= 1) > 0))).toBe(3 * 256 * 256);
    // Less than one draw: a square of it.
    expect(frame(share(128 * 128))).toBe(128 * 128);
  });

  it("cuts a draw larger than a frame's share into squares of its own face and level, each with its own clear and the levels below made once", () => {
    const whole = map(4096);
    whole.made(null);
    const sliced = map(4096);
    let most = 0;
    for (let done = false; !done; ) {
      const before = sliced.draws.length;
      done = sliced.made(share(256 * 256));
      most = Math.max(most, sliced.draws.slice(before).reduce((n, d) => n + d.texels, 0));
    }
    expect(most).toBe(256 * 256);
    // Sixteen squares of each sharpest face, where the levels three makes of them are those of the whole faces.
    expect(sliced.draws.filter((d) => d.material === 'PMREM_equirect' && d.face === 0)).toHaveLength(16);
    expect(sliced.holds()).toBe(whole.holds());
    // Nothing of it stays behind on the target or the renderer.
    expect([sliced.target as unknown as THREE.RenderTarget].map((t) => [t.scissorTest, t.scissor.toArray()])).toEqual([[false, [0, 0, 1024, 1024]]]);
    expect(sliced.renderer.autoClear).toBe(true);
  });

  it('begins again from the first draw after another job took its place', () => {
    const sliced = map(1024);
    sliced.made(share(7 * 256 * 256));
    sliced.slices.restart();
    sliced.draws.length = 0;
    while (!sliced.made(share(4 * 256 * 256)));
    expect(sliced.draws).toHaveLength(42);
  });

  it("leaves the renderer's own settings, target and outputs as they were, also when a draw throws", () => {
    const { renderer, slices, made } = map(1024);
    const pass = new THREE.RenderTarget(8, 8);
    const settings = (): unknown[] => [renderer.getRenderTarget(), renderer.getActiveCubeFace(), renderer.getActiveMipmapLevel(), renderer.getMRT(), renderer.autoClear];
    renderer.setMRT('the scene pass');
    renderer.setRenderTarget(pass, 2, 1);
    renderer.autoClear = false;
    const before = settings();
    made(share(256 * 256));
    expect(settings()).toEqual(before);
    expect(() =>
      slices.run(() => {
        slices.renderer.setRenderTarget(new THREE.RenderTarget(4, 4), 5, 0);
        throw new Error('the device is gone');
      }, null),
    ).toThrow('the device is gone');
    expect(settings()).toEqual(before);
  });
});
