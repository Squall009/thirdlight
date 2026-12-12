/**
 * A large texture's import encode on the deployment's encoder (the built worker pool), run on demand only:
 * `TL_BENCH=1`. A 4096² noisy normal map (PNG) to UASTC with its mips, on one worker and on four (the pool's cap):
 * the striped levels are separate jobs, so more workers share them. Not a pass/fail test: it prints the times.
 */
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { encodeRgbaPng } from './image-thumbnail';
import { createWorkerTextureEncoder, KTX2_ENCODER_THREADS_MAX } from './texture-encode';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const WORKER = new URL(`file://${process.env.TL_KTX2_WORKER ?? join(REPO, 'dist', 'backend', 'ktx2-worker.mjs')}`);

/** A noisy normal map (encoders are slower on noise than on flat colour, as on real art). */
function normalMap(side: number): Uint8Array {
  const d = new Uint8Array(side * side * 4);
  let s = 12345;
  for (let i = 0; i < side * side; i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    const x = Math.sin(i * 0.013) * 0.4 + ((s & 255) / 255 - 0.5) * 0.3;
    const y = Math.cos(i * 0.0071) * 0.4 + (((s >> 8) & 255) / 255 - 0.5) * 0.3;
    const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
    d.set([Math.round((x + 1) * 127.5), Math.round((y + 1) * 127.5), Math.round((z + 1) * 127.5), 255], i * 4);
  }
  return d;
}

describe.skipIf(process.env.TL_BENCH !== '1')('a 4096² normal map to UASTC with mips', () => {
  const png = encodeRgbaPng(normalMap(4096), 4096, 4096);
  for (const threads of [1, KTX2_ENCODER_THREADS_MAX]) {
    it(`on ${threads} worker(s)`, async () => {
      const enc = createWorkerTextureEncoder(WORKER, { threads });
      try {
        const t = performance.now();
        const r = await enc.encode(png, 'normal');
        expect(r.ok).toBe(true);
        console.log(`4096² normal, ${threads} worker(s): ${((performance.now() - t) / 1000).toFixed(1)} s, ${r.ok ? r.ktx2.length : 0} bytes`);
      } finally {
        enc.dispose?.();
      }
    }, 600_000);
  }
});
