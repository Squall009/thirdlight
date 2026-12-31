/** Plays that no picture sees: stepped for several frames at once, in turns, and not prepared to be drawn. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';

import { EffectInstance } from '@thirdlight/effects';

import { camera, fx, play, stubRenderer } from './effects-fixture';
import { createEffectsPlayer, type EffectDefLike, type EffectsPlayer } from './effects-player';

const FOUNTAIN: EffectDefLike = {
  ...fx('fountain', { spawn: [{ type: 'spawn.rate', data: { rate: 60 } }], output: [{ type: 'output.billboard', data: { blend: 'additive' } }] }, { loop: true }),
  bounds: { center: [0, 1, 0], size: [2, 2, 2] },
};
const BEHIND: [number, number, number] = [0, 0, 60];
const FRAME = 1 / 120;

describe('plays that no picture sees', () => {
  /** The steps taken since it was last emptied: whose, and how long. */
  let steps: { of: object; dt: number; worldTime: number | undefined }[] = [];
  let asked = 0;
  let scene: THREE.Scene;
  let player: EffectsPlayer;
  let eye: THREE.PerspectiveCamera;
  let now = 0;

  const frame = (seconds = FRAME): void => {
    now += seconds;
    player.update(seconds, [eye], now);
  };
  const turnRound = (): void => {
    eye.rotateY(Math.PI);
    eye.updateMatrixWorld();
  };
  const drawn = (): boolean[] => scene.children.filter((c) => c.name === 'effect fountain').map((c) => c.children[0]!.visible);

  beforeEach(() => {
    steps = [];
    asked = now = 0;
    const { step, outputInput } = EffectInstance.prototype;
    vi.spyOn(EffectInstance.prototype, 'step').mockImplementation(function (this: EffectInstance, dt, input) {
      steps.push({ of: this, dt, worldTime: input?.worldTime });
      return step.call(this, dt, input);
    });
    vi.spyOn(EffectInstance.prototype, 'outputInput').mockImplementation(function (this: EffectInstance, ...a) {
      asked += 1;
      return outputInput.apply(this, a);
    });
    scene = new THREE.Scene();
    eye = camera();
    player = createEffectsPlayer({ scene, defs: [FOUNTAIN], loadTexture: async () => null });
    player.setRenderer(stubRenderer().r, 'webgl2');
  });
  afterEach(() => {
    player.dispose();
    vi.restoreAllMocks();
  });

  it('go on for four frames at once, one of four in each frame', () => {
    for (let k = 1; k <= 4; k += 1) player.request(play('fountain', k, BEHIND), () => undefined);
    frame();
    // (The first step comes at once: what the play needs is built, and what its place held before is gone.)
    expect(steps.map((s) => s.dt)).toEqual([FRAME, FRAME, FRAME, FRAME]);
    for (let f = 0; f < 4; f += 1) frame();
    steps = [];
    const each: number[] = [];
    for (let f = 0; f < 8; f += 1) {
      const before = steps.length;
      frame();
      each.push(steps.length - before);
    }
    expect(each).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    expect(new Set(steps.map((s) => s.of)).size).toBe(4);
    for (const s of steps) expect(s.dt).toBeCloseTo(4 * FRAME, 9);
  });

  it('never take a longer step than any play may, and lose no time', () => {
    player.request(play('fountain', 1, BEHIND), () => undefined);
    for (const seconds of [FRAME, 1 / 60, 1 / 60, 1 / 60, 1 / 50, 1 / 60, FRAME, FRAME, 0.05, 1 / 60, FRAME, 0.12, 1 / 60, 1 / 60]) frame(seconds);
    turnRound();
    frame(FRAME);
    for (const s of steps) expect(s.dt).toBeLessThanOrEqual(1 / 30 + 1e-9);
    expect(steps.reduce((sum, s) => sum + s.dt, 0)).toBeCloseTo(now, 9);
    // Each step ends at its own place in the game's time, the last one now.
    let at = 0;
    for (const s of steps) expect(s.worldTime).toBeCloseTo((at += s.dt), 9);
  });

  it('at a slower rate go on for as many frames as one step holds', () => {
    player.request(play('fountain', 1, BEHIND), () => undefined);
    for (let f = 0; f < 5; f += 1) frame(1 / 60);
    steps = [];
    const each: number[] = [];
    for (let f = 0; f < 12; f += 1) {
      const before = steps.length;
      frame(1 / 60);
      each.push(steps.length - before);
    }
    expect(each.sort()).toEqual([0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1]);
    steps = [];
    for (let f = 0; f < 6; f += 1) frame(1 / 30);
    expect(steps.length).toBeGreaterThanOrEqual(6);
  });

  it('come into view as old as the time that went by, and step in every frame there', () => {
    player.request(play('fountain', 1, BEHIND), () => undefined);
    for (let f = 0; f < 58; f += 1) frame();
    expect(drawn()).toEqual([false]);
    turnRound();
    frame();
    expect(drawn()).toEqual([true]);
    // 59 frames of 60 births a second.
    expect(player.diagnostics().particles).toBe(29);
    steps = [];
    for (let f = 0; f < 5; f += 1) frame();
    expect(steps.map((s) => s.dt)).toEqual([FRAME, FRAME, FRAME, FRAME, FRAME]);
  });

  it('are hidden in the frame they go out of view, and asked nothing of what they would be drawn with after it', () => {
    player.request(play('fountain', 1, BEHIND), () => undefined);
    turnRound();
    for (let f = 0; f < 4; f += 1) frame();
    expect(drawn()).toEqual([true]);
    turnRound();
    frame();
    expect(drawn()).toEqual([false]);
    asked = 0;
    for (let f = 0; f < 9; f += 1) frame();
    expect(asked).toBe(0);
    turnRound();
    frame();
    expect(asked).toBeGreaterThan(0);
    expect(drawn()).toEqual([true]);
  });

  it('one used again begins anew: with a step at once, and owed nothing from before', () => {
    const BURST: EffectDefLike = { ...fx('burst', { spawn: [{ type: 'spawn.burst', data: { count: 5 } }], initialize: [{ type: 'init.lifetime', data: { min: 0.1, max: 0.1 } }], output: [{ type: 'output.billboard' }] }), duration: 0.1, bounds: FOUNTAIN.bounds };
    player.setDefs([BURST]);
    player.request(play('burst', 1, BEHIND), () => undefined);
    for (let f = 0; f < 60 && player.active; f += 1) frame();
    expect(player.active).toBe(false);
    steps = [];
    player.request(play('burst', 2, BEHIND), () => undefined);
    frame();
    expect(steps.map((s) => s.dt)).toEqual([FRAME]);
  });
});
