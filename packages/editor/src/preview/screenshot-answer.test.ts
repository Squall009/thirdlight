/**
 * The preview always answers a screenshot relay, inside the
 * relay's bounds (the bridge refuses an error message over 256 characters;
 * every hop refuses a data URL over the screenshot bound), and an answer it
 * sends is one the bridge carries.
 */
import { parseInboundEvent, SCREENSHOT_STALE_MAX, validateBridgePreviewToEditor } from '@thirdlight/protocol';
import { describe, expect, it } from 'vitest';

import { answerScreenshot, answerScreenshotRequest, answerScreenshotWhenDrawn, answerScreenshotWithOverlay, type CaptureOutcome } from './screenshot-answer';

const PLAY = `play-${'a'.repeat(32)}`;
const RELAY = `relay-${'b'.repeat(32)}`;
/** The answer as the bridge would carry it (it must pass the editor side's validator). */
const bridged = (a: ReturnType<typeof answerScreenshot>): ReturnType<typeof validateBridgePreviewToEditor> =>
  validateBridgePreviewToEditor({ v: 2, type: 'tl.screenshot.result', playSessionId: PLAY, relayId: RELAY, ...a });

const png = (chars: number): string => `data:image/png;base64,${'A'.repeat(chars)}`;

describe('answerScreenshot', () => {
  it('passes a capture through', () => {
    const a = answerScreenshot(() => ({ ok: true, result: { dataUrl: png(100), width: 512, height: 288 } }), 512);
    expect(a).toEqual({ ok: true, dataUrl: png(100), width: 512, height: 288 });
    expect(bridged(a).ok).toBe(true);
  });

  it('a picture marked stale (GPU errors going on) is answered with its note, bounded, through the bridge and the editor\'s ack; never on a failure', async () => {
    const note = `the GPU reported errors from frame 11 to frame 40 (the page is at frame 41; 30 in all), so the canvas may still hold frame 10; newest: GPUValidationError: ${'y'.repeat(400)}`;
    const capture = (): CaptureOutcome => ({ ok: true, result: { dataUrl: png(100), width: 512, height: 288, stale: note } });
    const a = answerScreenshot(capture, 512);
    expect(a).toMatchObject({ ok: true, dataUrl: png(100), stale: expect.stringMatching(/^the GPU reported errors from frame 11 to frame 40 /) });
    expect(a.ok && a.stale!.length).toBe(SCREENSHOT_STALE_MAX);
    expect(bridged(a).ok).toBe(true);
    // With the UI drawn over it, the note stays.
    const withUi = await answerScreenshotWithOverlay(capture, async (f) => f.dataUrl, 512, 0, () => true);
    expect(withUi.ok && withUi.stale).toBe(a.ok && a.stale);
    // The editor hands the same fields to the backend as a screenshot.ack, which the socket's parser keeps.
    const parsed = parseInboundEvent({ type: 'screenshot.ack', relayId: RELAY, ...a });
    expect(parsed).toMatchObject({ ok: true, event: { ok: true, stale: a.ok && a.stale } });
    // A note on a failed answer is refused at both hops.
    expect(validateBridgePreviewToEditor({ v: 2, type: 'tl.screenshot.result', playSessionId: PLAY, relayId: RELAY, ok: false, error: { code: 'screenshot_failed' }, stale: 'x' }).ok).toBe(false);
    expect(parseInboundEvent({ type: 'screenshot.ack', relayId: RELAY, ok: false, error: { code: 'screenshot_failed' }, stale: 'x' }).ok).toBe(false);
  });

  it('a capture that throws answers screenshot_failed with the reason, bounded for the bridge', () => {
    const a = answerScreenshot(() => {
      throw new TypeError(`cannot read the frame ${'x'.repeat(400)}`);
    }, 512);
    expect(a.ok).toBe(false);
    if (a.ok) return;
    expect(a.error.code).toBe('screenshot_failed');
    expect(a.error.message).toMatch(/^the capture threw: TypeError: cannot read the frame x+/);
    expect(a.error.message.length).toBeLessThanOrEqual(256);
    expect(bridged(a).ok).toBe(true);
  });

  it("a failed capture keeps the adapter's code and message", () => {
    const a = answerScreenshot(() => ({ ok: false, error: { code: 'render_failed', message: 'the renderer is still initialising; nothing is drawn yet' } }), 512);
    expect(a).toEqual({ ok: false, error: { code: 'render_failed', message: 'the renderer is still initialising; nothing is drawn yet' } });
  });

  it('no renderer ⇒ not_ready with a message', () => {
    const a = answerScreenshot(null, 512);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error.code).toBe('not_ready');
    expect(bridged(a).ok).toBe(true);
  });

  it('a PNG over the bound is captured again smaller; the answer reports the width it has', () => {
    const widths: number[] = [];
    // A fake PNG whose size grows with the pixel count (width² / 2 characters).
    const capture = (w: number): CaptureOutcome => {
      widths.push(w);
      return { ok: true, result: { dataUrl: png((w * w) / 2), width: w, height: Math.round(w * 0.5625) } };
    };
    const a = answerScreenshot(capture, 2048, 1_000_000);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.dataUrl.length).toBeLessThanOrEqual(1_000_000);
    expect(a.width).toBe(widths[widths.length - 1]);
    expect(widths[0]).toBe(2048);
    expect(widths.length).toBeGreaterThan(1);
    expect(a.width).toBeGreaterThan(1000);
    // A real scene's PNG, far over the bridge's general message bound, crosses the bridge.
    expect(bridged(a).ok).toBe(true);
  });

  it('still over the bound at the smallest width ⇒ screenshot_failed saying so', () => {
    let calls = 0;
    const a = answerScreenshot((w) => {
      calls += 1;
      return { ok: true, result: { dataUrl: png(2_000_000), width: w, height: w } };
    }, 1024);
    expect(a.ok).toBe(false);
    if (!a.ok) {
      expect(a.error.code).toBe('screenshot_failed');
      expect(a.error.message).toContain('over the 1048576-character bound');
    }
    expect(calls).toBeLessThan(20);
  });
});

describe('answerScreenshotWhenDrawn', () => {
  const notDrawn: CaptureOutcome = { ok: false, error: { code: 'render_not_ready', message: 'the renderer is still initialising; nothing is drawn yet' } };
  const drawn: CaptureOutcome = { ok: true, result: { dataUrl: png(64), width: 512, height: 288 } };

  it('a renderer still starting is asked again until its first frame', async () => {
    let calls = 0;
    const a = await answerScreenshotWhenDrawn(() => (++calls < 4 ? notDrawn : drawn), 512, 5_000, () => true);
    expect(a).toEqual({ ok: true, dataUrl: png(64), width: 512, height: 288 });
    expect(calls).toBe(4);
  });

  it('past the allowed wait the not-ready answer stands', async () => {
    const t0 = performance.now();
    const a = await answerScreenshotWhenDrawn(() => notDrawn, 512, 60, () => true);
    expect(a).toEqual({ ok: false, error: notDrawn.error });
    expect(performance.now() - t0).toBeGreaterThanOrEqual(55);
    expect(bridged(a).ok).toBe(true);
  });

  it('a stopped play or another failure answers at once', async () => {
    let calls = 0;
    expect(await answerScreenshotWhenDrawn(() => (calls++, notDrawn), 512, 5_000, () => false)).toEqual({ ok: false, error: notDrawn.error });
    expect(calls).toBe(1);
    const failed = await answerScreenshotWhenDrawn(() => ({ ok: false, error: { code: 'render_failed', message: 'render failed: x' } }), 512, 5_000, () => true);
    expect(failed).toEqual({ ok: false, error: { code: 'render_failed', message: 'render failed: x' } });
  });
});

describe('answerScreenshotWithOverlay', () => {
  it('draws the UI over the frame; a picture over the bound is captured again smaller; a drawing that fails says why', async () => {
    const widths: number[] = [];
    const capture = (w: number): CaptureOutcome => {
      widths.push(w);
      return { ok: true, result: { dataUrl: png(w), width: w, height: Math.round(w / 2) } };
    };
    const ok = await answerScreenshotWithOverlay(capture, async (f) => `${f.dataUrl}UI`, 512, 0, () => true);
    expect(ok).toEqual({ ok: true, dataUrl: `${png(512)}UI`, width: 512, height: 256 });
    widths.length = 0;
    const shrunk = await answerScreenshotWithOverlay(capture, async (f) => png(f.width * 4), 2048, 0, () => true, 4_000);
    expect(shrunk.ok).toBe(true);
    expect(widths.length).toBeGreaterThan(1);
    expect(widths.at(-1)!).toBeLessThan(1000);
    const bad = await answerScreenshotWithOverlay(capture, async () => {
      throw new Error('tainted');
    }, 512, 0, () => true);
    expect(bad).toMatchObject({ ok: false, error: { code: 'screenshot_failed' } });
    expect(bridged(bad).ok).toBe(true);
  });
});

describe('answerScreenshotRequest', () => {
  it('draws the UI over the frame unless the request says ui: false; then the frame alone, the overlay never asked', async () => {
    const capture = (w: number): CaptureOutcome => ({ ok: true, result: { dataUrl: png(w), width: w, height: Math.round(w / 2) } });
    let overlays = 0;
    const overlay = async (f: { dataUrl: string }): Promise<string> => {
      overlays += 1;
      return `${f.dataUrl}UI`;
    };
    expect(await answerScreenshotRequest({ maxWidth: 256 }, capture, overlay, () => true)).toEqual({ ok: true, dataUrl: `${png(256)}UI`, width: 256, height: 128 });
    expect(overlays).toBe(1);
    expect(await answerScreenshotRequest({ maxWidth: 256, ui: false }, capture, overlay, () => true)).toEqual({ ok: true, dataUrl: png(256), width: 256, height: 128 });
    expect(overlays).toBe(1);
  });
});
