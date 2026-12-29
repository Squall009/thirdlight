import { describe, expect, it } from 'vitest';

import { DEFAULT_QUALITY_LEVELS, HELD_FRAME_RATE, levelLeastScaleShare, UPSCALED_RENDER_SCALE } from '@thirdlight/project-model';
import { FramePacer } from '@thirdlight/runtime';

import type { EnvironmentRenderer } from './environment';
import type { GpuTiming } from './gpu-timing';
import { createRenderControl, renderSettingsFromUrl, type RenderControl, type RenderControlOptions, type RenderSettingsLike } from './render-control';

/** The environment renderer as the render control sees it: whether the look has post effects, and what it was told. */
function stage(post = true): { env: EnvironmentRenderer; look: { post: boolean }; told: { scale?: number; dynamic?: boolean }[] } {
  const look = { post };
  const told: { scale?: number; dynamic?: boolean }[] = [];
  return { env: { looksPost: () => look.post, setRender: (o: { scale?: number; dynamic?: boolean }) => void told.push(o) } as unknown as EnvironmentRenderer, look, told };
}

/** An engine level's settings on a render control, as the quality control gives them. */
function atLevel(id: 'medium' | 'high', o: RenderControlOptions = {}): RenderControl {
  const l = DEFAULT_QUALITY_LEVELS.find((x) => x.id === id)!;
  const control = createRenderControl(o);
  control.setLevel({}, { ...(l.renderScale !== undefined ? { renderScale: l.renderScale } : {}), dynamicResolution: l.dynamicResolution === true, leastScaleShare: levelLeastScaleShare(l) });
  return control;
}

interface Machine {
  readonly hz: number;
  /** The page's work a frame (ms), and in every 20th frame. */
  readonly cpu: number;
  readonly hitch?: number;
  /** What the page does besides behind every second frame (ms), which nobody is told of. */
  readonly besides?: number;
  /** The GPU's: what no resolution changes, what follows the pixels (at scale 1), and what no timestamp holds. */
  readonly fixed: number;
  readonly pixels: number;
  readonly untimed?: number;
}

interface Played {
  readonly fps: number;
  /** Frames drawn after another number of refreshes than the one before, of a thousand. */
  readonly uneven: number;
  /** The scales drawn at and the refreshes a frame was shown for, each time they changed. */
  readonly scales: number[];
  readonly rates: number[];
}

/**
 * Play at a quality level on a machine: the real pacing and the real dynamic resolution, a display and a GPU of
 * numbers. The browser gives the page no callback while the GPU is more than a frame behind, and one held up by the
 * page's own work runs late for the last refresh gone by. The first second is quick, as a loading screen's: it shows
 * the page how fast the display is. The first `settle` seconds are not counted.
 */
function play(level: 'medium' | 'high', m: Machine, seconds = 120, settle = 15): Played {
  const refresh = 1000 / m.hz;
  const pacer = new FramePacer(null);
  pacer.setLevelCap(null);
  const { env } = stage();
  const measured: { at: number; ms: number }[] = [];
  let resolved: number | null = null;
  const gpu = { recent: () => resolved, measuring: () => true } as unknown as GpuTiming;
  const control = atLevel(level, { pacing: (needs) => (pacer.gpuNeeds(needs), pacer.stats()) });
  let seed = 11;
  const jitter = (): number => 1 + 0.1 * ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5);
  const frames: number[] = [];
  const scales: number[] = [];
  const rates: number[] = [];
  let gpuFree = 0;
  let pageFree = 0;
  let drawn = 0;
  for (let n = 0; n * refresh < seconds * 1000; n = Math.max(n + 1, Math.floor(pageFree / refresh))) {
    const t = n * refresh;
    const now = Math.max(t, pageFree);
    const every = pacer.stats().steadyEvery ?? 1;
    if (every !== rates.at(-1)) rates.push(every);
    if (gpuFree - t > refresh * every * 1.02 || !pacer.frame(t, now)) continue;
    control.apply(env);
    const scale = control.diagnostics().scale;
    if (scale !== scales.at(-1)) scales.push(scale);
    const quick = t < 1000 ? 0.1 : 1;
    const cpu = (m.hitch !== undefined && ++drawn % 20 === 0 ? m.hitch : m.cpu) * jitter() * quick;
    const timed = (m.fixed + m.pixels * scale * scale) * jitter() * quick;
    pageFree = now + cpu + (frames.length % 2 === 0 ? (m.besides ?? 0) * jitter() * quick : 0);
    gpuFree = Math.max(now + cpu * 0.6, gpuFree) + timed + (m.untimed ?? 0);
    if (t > settle * 1000) frames.push(n);
    measured.push({ at: gpuFree + 5, ms: timed });
    resolved = null;
    while (measured.length > 0 && measured[0]!.at <= now) resolved = measured.shift()!.ms;
    pacer.worked(cpu);
    control.frameDrawn(env, now, cpu, gpu);
  }
  let uneven = 0;
  for (let i = 2; i < frames.length; i += 1) if (frames[i]! - frames[i - 1]! !== frames[i - 1]! - frames[i - 2]!) uneven += 1;
  return { fps: ((frames.length - 1) * m.hz) / (frames.at(-1)! - frames[0]!), uneven: (1000 * uneven) / frames.length, scales, rates };
}

describe('the rate and the resolution a page settles at', () => {
  it('a GPU a little over a refresh draws fewer pixels and keeps the display\'s rate, evenly', () => {
    // 17.2 ms of a 16.7 ms refresh miss one in thirty for as long as they are drawn.
    for (const pixels of [11.2, 11.6, 12, 15]) {
      const r = play('high', { hz: 60, cpu: 8, fixed: 6, pixels });
      expect(r).toMatchObject({ uneven: 0, rates: [1] });
      expect(r.fps).toBeCloseTo(60, 6);
      // One step, to a scale that fits, and it stays there.
      expect(r.scales).toHaveLength(2);
      expect(r.scales[1]).toBeGreaterThanOrEqual(0.8);
    }
    expect(play('high', { hz: 60, cpu: 8, fixed: 4, pixels: 10 }).scales).toEqual([1]);
  });

  it('one that fits at no scale the level allows draws an even half rate, at full resolution again where that fits', () => {
    const r = play('high', { hz: 60, cpu: 8, fixed: 6, pixels: 18 });
    expect(r).toMatchObject({ uneven: 0, rates: [1, 2] });
    expect(r.fps).toBeCloseTo(30, 6);
    expect(r.scales.at(-1)).toBe(1);
  });

  it('a fast display shows what the GPU makes, at full resolution from 60 a second on', () => {
    const at120 = play('high', { hz: 120, cpu: 5, fixed: 3.5, pixels: 6.5 });
    expect(at120).toMatchObject({ rates: [1], scales: [1] });
    expect(at120.fps).toBeGreaterThan(90);
    // Evenly, where that is as many: 13 ms are two refreshes of a 144 Hz display.
    const at144 = play('high', { hz: 144, cpu: 4, fixed: 4, pixels: 9 });
    expect(at144).toMatchObject({ uneven: 0, rates: [1, 2], scales: [1] });
    expect(at144.fps).toBeCloseTo(72, 6);
    // One that makes fewer draws fewer pixels until it makes 60.
    const slow = play('high', { hz: 120, cpu: 5, fixed: 5, pixels: 13 });
    expect(slow.scales.at(-1)).toBeLessThan(1);
    expect(slow.fps).toBeGreaterThan(59.5);
  });

  it('GPU time no timestamp holds is found by the frames that wait for it', () => {
    const r = play('high', { hz: 60, cpu: 8, fixed: 4, pixels: 9, untimed: 5 });
    expect(r).toMatchObject({ uneven: 0, rates: [1] });
    // Most of the time untimed: found again each time it was forgotten, ever less often.
    const most = play('high', { hz: 60, cpu: 8, fixed: 2, pixels: 6, untimed: 10 }, 600);
    expect(most.rates).toEqual([1]);
    expect(most.scales.at(-1)).toBe(0.8);
    expect(most.uneven).toBeLessThan(3);
  });

  it('a page too slow for the rate keeps its resolution: fewer pixels would not help it', () => {
    const slow = play('medium', { hz: 60, cpu: 20, fixed: 4, pixels: 8 });
    expect(slow).toMatchObject({ uneven: 0, rates: [1, 2], scales: [UPSCALED_RENDER_SCALE] });
    expect(slow.fps).toBeCloseTo(HELD_FRAME_RATE, 6);
    expect(play('high', { hz: 60, cpu: 8, hitch: 40, fixed: 4, pixels: 8 }).scales).toEqual([1]);
    // Its other tasks make frames late that it was done with in time: not the GPU's either, which is timed at 8 ms of 33.
    const busy = play('high', { hz: 120, cpu: 25, besides: 14, fixed: 2, pixels: 6 });
    expect(busy).toMatchObject({ rates: [1], scales: [1] });
    // As many are drawn as can be, by a page that is held up more in one frame than in the next as well.
    expect(busy.fps).toBeGreaterThan(play('high', { hz: 120, cpu: 32, fixed: 2, pixels: 6 }).fps * 0.88);
    // And its GPU is given as long as it takes itself: 17 ms are no reason for fewer pixels where the page takes 25.
    expect(play('high', { hz: 120, cpu: 25, fixed: 5, pixels: 12 }).scales.at(-1)).toBe(1);
  });

  it('a try at the faster rate that fails is over within a second, and the next one comes later', () => {
    const r = play('medium', { hz: 60, cpu: 10, fixed: 6, pixels: 18, untimed: 10 }, 600);
    expect(r.rates.at(-1)).toBe(2);
    expect(r.rates.length).toBeLessThan(12);
    expect(r.fps).toBeLessThan(30.5);
    expect(r.uneven).toBeLessThan(10);
  });
});

describe('sharp pixels', () => {
  /** What is drawn at the engine's medium level, which draws at a scale of its own with dynamic resolution. */
  const drawn = (o: RenderControlOptions, player: RenderSettingsLike = {}): RenderControl => {
    const control = atLevel('medium', o);
    control.setPlayer(player);
    return control;
  };
  const SHARP = { sharpPixels: true, renderScale: 1, dynamicResolution: false, scale: 1 };

  it('are off unless they are set, and then draw every pixel, whatever scale the project, the level or the player sets', () => {
    expect(drawn({}).diagnostics()).toMatchObject({ sharpPixels: false, renderScale: UPSCALED_RENDER_SCALE, dynamicResolution: true });
    expect(drawn({ sharpPixels: true }).diagnostics()).toMatchObject(SHARP);
    const all = drawn({ sharpPixels: true, renderScale: 0.6, dynamicResolution: true }, { renderScale: 0.5, dynamicResolution: true });
    all.setLevel({ renderScale: 0.7, dynamicResolution: true });
    expect(all.diagnostics()).toMatchObject(SHARP);
    expect(all.needsEnvironment()).toBe(false);
  });

  it('are the player\'s to turn on or off, with the scale that was set coming back', () => {
    const { env, told } = stage();
    const control = drawn({ sharpPixels: true, renderScale: 0.6 });
    control.apply(env);
    expect(told.at(-1)).toMatchObject({ sharp: true, scale: 1, most: 1, dynamic: false });
    control.setPlayer({ sharpPixels: false });
    control.apply(env);
    expect(told.at(-1)).toMatchObject({ sharp: false, scale: 0.6, dynamic: true });
    control.setPlayer({ sharpPixels: true });
    expect(control.sharpPixels()).toBe(true);
    // What a player leaves out is the project's or the level's again.
    control.setPlayer({ renderScale: 0.75 });
    expect(control.sharpPixels()).toBe(true);
    control.setPlayer({ sharpPixels: false, renderScale: 0.75 });
    expect(control.diagnostics().renderScale).toBe(0.75);
    control.setPlayer({ sharpPixels: false });
    expect(control.diagnostics()).toMatchObject({ sharpPixels: false, renderScale: 0.6, dynamicResolution: true });
  });

  it('give way to the page\'s flags: turned off, or a picture upscaled from a scale of its own', () => {
    expect(drawn({ sharpPixels: true, pinned: { sharpPixels: false } }).diagnostics()).toMatchObject({ sharpPixels: false, renderScale: UPSCALED_RENDER_SCALE, dynamicResolution: true });
    expect(drawn({ sharpPixels: true, pinned: { renderScale: 0.75 } }).diagnostics()).toMatchObject({ sharpPixels: false, renderScale: 0.75 });
    expect(drawn({ pinned: { sharpPixels: true } }).diagnostics()).toMatchObject(SHARP);
    expect(renderSettingsFromUrl('?sharpPixels=on')).toEqual({ sharpPixels: true });
    expect(renderSettingsFromUrl('?sharpPixels=off&quality=low')).toEqual({ sharpPixels: false });
    expect(renderSettingsFromUrl('?sharpPixels=maybe')).toEqual({});
  });

  it('keep the scale however long the GPU takes', () => {
    const { env } = stage();
    const control = drawn({ sharpPixels: true });
    const gpu = { recent: () => 40, measuring: () => true } as unknown as GpuTiming;
    for (let i = 0; i < 300; i += 1) {
      control.apply(env);
      control.frameDrawn(env, (i * 1000) / 60, 3, gpu);
    }
    expect(control.diagnostics()).toMatchObject(SHARP);
  });
});

describe('dynamic resolution of the engine\'s high level', () => {
  const HIGH_LEAST = 0.8;
  /** A frame of 40 ms on the GPU every 1/60 s for `seconds`: past what any scale takes away. */
  const overload = (control: RenderControl, env: EnvironmentRenderer, from: number, seconds: number): void => {
    const gpu = { recent: () => 40, measuring: () => true } as unknown as GpuTiming;
    for (let i = 0; i < seconds * 60; i += 1) {
      control.apply(env);
      control.frameDrawn(env, from + (i * 1000) / 60, 3, gpu);
    }
  };

  it('keeps most of the scale; one the project or a player turned on goes all the way down', () => {
    const { env } = stage();
    const high = atLevel('high');
    overload(high, env, 0, 5);
    expect(high.diagnostics()).toMatchObject({ dynamicResolution: true, renderScale: 1, scale: HIGH_LEAST });
    const own = atLevel('high', { dynamicResolution: true });
    overload(own, env, 0, 5);
    expect(own.diagnostics().scale).toBe(0.5);
    high.setPlayer({ dynamicResolution: false });
    overload(high, env, 5000, 5);
    expect(high.diagnostics()).toMatchObject({ dynamicResolution: false, scale: 1 });
  });

  it('a look without post effects is drawn straight to the canvas, at its scale, until it has one', () => {
    const { env, look, told } = stage(false);
    const high = atLevel('high');
    overload(high, env, 0, 3);
    expect(high.needsEnvironment()).toBe(false);
    expect(high.diagnostics()).toMatchObject({ dynamicResolution: false, scale: 1 });
    expect(told).toEqual([expect.objectContaining({ dynamic: false, scale: 1 })]);
    look.post = true;
    overload(high, env, 3000, 3);
    expect(told[1]).toMatchObject({ dynamic: true, scale: 1 });
    expect(high.diagnostics().scale).toBe(HIGH_LEAST);
    look.post = false;
    overload(high, env, 6000, 1);
    expect(high.needsEnvironment()).toBe(false);
    expect(told.at(-1)).toMatchObject({ dynamic: false, scale: 1 });
  });
});
