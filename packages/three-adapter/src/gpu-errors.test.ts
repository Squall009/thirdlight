/**
 * The GPU's uncaptured errors seen (a fake device: Node has no WebGPU): the factory's listener on the probed
 * device, the log's count, newest message, frames and once-a-message Problems, and a screenshot refused after GPU
 * errors or on a blank picture (a fake canvas and pixel read; the real capture runs in the boot check).
 */
import { afterAll, describe, expect, it } from 'vitest';

import { blankPictureReason, BLANK_SAMPLE_SIDE, createFrameCapture } from './capture';
import { GPU_ERROR_CAPTURE_FRAMES, GpuErrorLog, listenGpuErrors, type GpuErrorSource } from './gpu-errors';
import { setInputRefresh } from './node-inputs';
import type { GpuDeviceLike } from './page-gpu';
import { createRenderer, type NodeRendererLike, type RendererFactoryDeps } from './renderer-factory';

// A renderer made here installs the page's refresh rules; the files run after this one build with three's own.
afterAll(() => setInputRefresh(false));

const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

class GPUValidationError {
  constructor(readonly message: string) {}
}

/** A device that dispatches `uncapturederror` events to its listeners, as a GPUDevice does. */
function fakeDevice(): GpuDeviceLike & GpuErrorSource & { fire(message: string): void; listeners: number } {
  const listeners = new Set<(event: unknown) => void>();
  return {
    lost: new Promise(() => undefined),
    destroy: () => undefined,
    addEventListener: (type: string, l: (event: unknown) => void) => void (type === 'uncapturederror' && listeners.add(l)),
    removeEventListener: (type: string, l: (event: unknown) => void) => void (type === 'uncapturederror' && listeners.delete(l)),
    fire: (message: string) => {
      for (const l of [...listeners]) l({ error: new GPUValidationError(message) });
    },
    get listeners() {
      return listeners.size;
    },
  } as GpuDeviceLike & GpuErrorSource & { fire(message: string): void; listeners: number };
}

function stubNode(): Partial<RendererFactoryDeps> {
  return {
    gpu: () => ({ requestAdapter: () => Promise.resolve(null) }),
    secureContext: () => true,
    createNode: (params) =>
      ({
        params,
        backend: { isWebGPUBackend: !params.forceWebGL },
        init: () => Promise.resolve(),
        setClearColor: () => undefined,
        onDeviceLost: () => undefined,
        dispose: () => undefined,
      }) as unknown as NodeRendererLike,
  };
}

describe('the GPU’s uncaptured errors', () => {
  it('the factory listens on the probed device: each error counted with its kind and message, released with the renderer', async () => {
    const dev = fakeDevice();
    const seen: string[] = [];
    const h = createRenderer({ canvas: null, preference: 'webgpu', source: 'url', clearColor: 0, clearAlpha: 1, onGpuError: (type, message) => seen.push(`${type}: ${message}`), deps: { ...stubNode(), probe: () => Promise.resolve({ ok: true, device: dev, adapterName: 'GPU X' }) } });
    await flush();
    expect(dev.listeners).toBe(1);
    dev.fire('Binding size (153092096) of [Buffer "tl-occlusion-matrices"] is larger than the maximum binding size (134217728).');
    dev.fire('Invalid BindGroup');
    expect(seen).toEqual(['GPUValidationError: Binding size (153092096) of [Buffer "tl-occlusion-matrices"] is larger than the maximum binding size (134217728).', 'GPUValidationError: Invalid BindGroup']);
    h.dispose();
    expect(dev.listeners).toBe(0);
  });

  it('the log counts them, keeps the newest, names each new message once, refuses the first capture near them and marks the rest stale', () => {
    const problems: string[] = [];
    const log = new GpuErrorLog((code, message) => problems.push(`${code}|${message}`));
    const dev = fakeDevice();
    listenGpuErrors(dev, (t, m) => log.record(t, m));
    expect(log.captureCheck()).toBeNull();
    for (let f = 1; f <= 10; f += 1) log.frameDrawn(f);
    // Frames 11–14 each refuse the same binding.
    for (let f = 11; f <= 14; f += 1) {
      log.frameDrawn(f);
      dev.fire('binding too large');
    }
    expect(log.diagnostics()).toEqual({ count: 4, newest: { type: 'GPUValidationError', message: 'binding too large' }, lastFrame: 14, runFrame: 11 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^gpu_error\|the GPU refused work at frame 11 .*GPUValidationError: binding too large$/);
    dev.fire('another');
    expect(problems).toHaveLength(2);
    // A capture right after: refused with the frame numbers (the canvas may still hold frame 10).
    const first = log.captureCheck();
    expect(first).toEqual({ refuse: expect.stringMatching(/from frame 11 to frame 14 .*page is at frame 14.* hold frame 10; newest: GPUValidationError: another/) });
    // The same run going on: later captures are marked stale with the frames, never refused again.
    log.frameDrawn(15);
    dev.fire('binding too large');
    expect(log.captureCheck()).toEqual({ stale: expect.stringMatching(/from frame 11 to frame 15 .*page is at frame 15/) });
    expect(log.captureCheck()).toEqual({ stale: expect.stringMatching(/from frame 11 to frame 15/) });
    // Quiet frames: captures are answered clean again.
    log.frameDrawn(15 + GPU_ERROR_CAPTURE_FRAMES);
    expect(log.captureCheck()).not.toBeNull();
    log.frameDrawn(16 + GPU_ERROR_CAPTURE_FRAMES);
    expect(log.captureCheck()).toBeNull();
    // A later error starts a new run, whose first capture is refused again.
    dev.fire('late');
    expect(log.diagnostics().runFrame).toBe(16 + GPU_ERROR_CAPTURE_FRAMES);
    expect(log.captureCheck()).toHaveProperty('refuse');
  });
});

describe('a capture refused instead of a picture the GPU did not draw', () => {
  const PNG = 'data:image/png;base64,iVBORw0KGgo=';
  const canvas = { toDataURL: () => PNG, width: 64, height: 32 };
  const pixels = (rgba: [number, number, number, number]): Uint8ClampedArray => {
    const a = new Uint8ClampedArray(BLANK_SAMPLE_SIDE * BLANK_SAMPLE_SIDE * 4);
    for (let i = 0; i < a.length; i += 4) a.set(rgba, i);
    return a;
  };

  it('blank: every pixel transparent, or plain white with GPU errors near; a fade to white or to black is a picture', () => {
    expect(blankPictureReason(pixels([0, 0, 0, 0]), false)).toMatch(/transparent/);
    expect(blankPictureReason(pixels([255, 255, 255, 255]), true)).toMatch(/plain white/);
    expect(blankPictureReason(pixels([255, 255, 255, 255]), false)).toBeNull();
    expect(blankPictureReason(pixels([0, 0, 0, 255]), true)).toBeNull();
    const scene = pixels([255, 255, 255, 255]);
    scene[37] = 200;
    expect(blankPictureReason(scene, true)).toBeNull();
  });

  it('a blank capture fails with screenshot_failed; a drawn one is answered', () => {
    let shown = pixels([0, 0, 0, 0]);
    const capture = createFrameCapture({ canvas, drawFrame: () => ({ ok: true }), skipped: () => false, sample: () => shown });
    const blank = capture.captureScreenshot(512);
    expect(blank).toEqual({ ok: false, error: { code: 'screenshot_failed', message: expect.stringMatching(/blank: every pixel is transparent/) } });
    // All white with no GPU error is a drawn frame (a fade to white).
    shown = pixels([255, 255, 255, 255]);
    expect(capture.captureScreenshot(512)).toMatchObject({ ok: true, result: { dataUrl: PNG } });
    shown = pixels([20, 40, 60, 255]);
    expect(capture.captureScreenshot(512)).toMatchObject({ ok: true, result: { dataUrl: PNG, width: 64, height: 32 } });
  });

  it('after GPU errors the first capture fails with the frame numbers, later ones are the picture marked stale, a blank one still fails, and quiet frames answer clean', () => {
    const log = new GpuErrorLog();
    let frame = 0;
    let shown = pixels([20, 40, 60, 255]);
    const capture = createFrameCapture({
      canvas,
      drawFrame: () => {
        log.frameDrawn(++frame);
        return { ok: true };
      },
      skipped: () => false,
      gpuCheck: () => log.captureCheck(),
      sample: () => shown,
    });
    const clean = capture.captureScreenshot(512);
    expect(clean.ok && clean.result.stale).toBeUndefined();
    log.record('GPUValidationError', 'Invalid CommandBuffer');
    const failed = capture.captureScreenshot(512);
    expect(failed).toMatchObject({ ok: false, error: { code: 'screenshot_failed', message: expect.stringMatching(/errors from frame 1 to frame 1 \(the page is at frame 2.*hold frame 0/) } });
    // The binding refused again every frame: each capture is the picture, marked stale with the frames.
    log.record('GPUValidationError', 'Invalid CommandBuffer');
    expect(capture.captureScreenshot(512)).toMatchObject({ ok: true, result: { dataUrl: PNG, stale: expect.stringMatching(/errors from frame 1 to frame 2 \(the page is at frame 3.*hold frame 0/) } });
    // A blank picture in the same run is still no picture: all white with errors near is refused.
    shown = pixels([255, 255, 255, 255]);
    expect(capture.captureScreenshot(512)).toMatchObject({ ok: false, error: { code: 'screenshot_failed', message: expect.stringMatching(/plain white with GPU errors/) } });
    shown = pixels([20, 40, 60, 255]);
    for (let k = 0; k < GPU_ERROR_CAPTURE_FRAMES; k += 1) capture.captureScreenshot(512);
    const quiet = capture.captureScreenshot(512);
    expect(quiet.ok && quiet.result.stale).toBeUndefined();
    expect(quiet.ok).toBe(true);
  });
});
