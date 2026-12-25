import { mulberry32 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import { cpuRenderer } from './region-renderer-fixture';
import { TexelSheet } from './texel-sheet';

const LINE = 64;
const BYTES = 16;

describe('words kept in a float texture', () => {
  for (const webgl of [false, true]) {
    it(`are on the GPU what they are on the page after every flush, also as they grow (${webgl ? 'WebGL 2' : 'WebGPU'})`, () => {
      const r = mulberry32(3);
      const gpu = cpuRenderer(webgl, BYTES);
      const sheet = new TexelSheet(LINE, 2);
      const held = (): Uint8Array => gpu.texels(sheet.texture);
      let end = LINE * 2 * 4;
      for (let k = 0; k < 60; k += 1) {
        if (k % 12 === 11) {
          end = Math.floor(end * (1.2 + r() * 2));
          sheet.reserve(end);
        }
        for (let n = 1 + Math.floor(r() * 5); n > 0; n -= 1) {
          const count = 1 + Math.floor(r() ** 3 * Math.min(end - 1, LINE * 4 * 5));
          const at = Math.floor(r() * (end - count));
          sheet.write(at, Uint32Array.from({ length: count }, () => Math.floor(r() * 2 ** 32)), 0, count);
        }
        const was = sheet.texture;
        const replaced = sheet.flush(gpu);
        expect(replaced).toBe(was === sheet.texture ? null : was);
        const image = sheet.texture.image as { width: number; height: number };
        expect([image.width, image.width * image.height * 4]).toEqual([LINE, sheet.words.length]);
        expect(held()).toEqual(new Uint8Array(sheet.words.buffer));
      }
      sheet.dispose();
    });
  }

  it('sends what changed, near runs as one', () => {
    const gpu = cpuRenderer(false, BYTES);
    const sheet = new TexelSheet(1024, 8);
    const sent: number[] = [];
    const queue = (gpu.backend.device as { queue: { writeTexture(dst: unknown, data: ArrayBufferView, layout: unknown, size: unknown): void } }).queue;
    const write = queue.writeTexture.bind(queue);
    queue.writeTexture = (dst, data, layout, size) => {
      sent.push(data.byteLength / BYTES);
      write(dst, data, layout, size);
    };
    const one = new Uint32Array(4).fill(7);
    sheet.write(0, one, 0, 4);
    sheet.write(100 * 4, one, 0, 4);
    sheet.write(5000 * 4, one, 0, 4);
    sheet.flush(gpu);
    expect(sent).toEqual([101, 1]);
    sent.length = 0;
    // Nothing changed: nothing is sent. A run over the end of a line: what is left of it, the whole lines, the start of the last.
    sheet.flush(gpu);
    expect(sent).toEqual([]);
    sheet.write(1000 * 4, new Uint32Array(3000 * 4).fill(1), 0, 3000 * 4);
    sheet.flush(gpu);
    expect(sent).toEqual([24, 2048, 928]);
  });
});
