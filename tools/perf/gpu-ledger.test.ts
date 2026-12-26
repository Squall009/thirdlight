/** The ledger of a page's graphics memory: what is held, by who made it, over a stand-in for the browser's WebGPU classes. */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { installGpuLedger, ledgerGrowth, readGpuLedger } from './gpu-ledger';

class GPUBuffer {
  destroy(): void {}
}
class GPUTexture {
  destroy(): void {}
}
class GPUDevice {
  createBuffer(_d: object): GPUBuffer {
    return new GPUBuffer();
  }
  createTexture(_d: object): GPUTexture {
    return new GPUTexture();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as Record<string, unknown>)['__tlGpuLedger'];
});

describe('the ledger of graphics memory', () => {
  it('counts what was made and not destroyed, by the place that made it, and what is more than before', () => {
    vi.stubGlobal('GPUBuffer', GPUBuffer);
    vi.stubGlobal('GPUTexture', GPUTexture);
    vi.stubGlobal('GPUDevice', GPUDevice);
    // The classes are the browser's own there: what the ledger puts over their methods goes with the test here.
    const methods = [GPUDevice.prototype, GPUBuffer.prototype, GPUTexture.prototype].map((p) => [p, Object.getOwnPropertyDescriptors(p)] as const);
    installGpuLedger();
    const device = new GPUDevice();
    const list = (size: number): GPUBuffer => device.createBuffer({ label: 'list', size });
    const kept = [list(100), list(50)];
    const before = readGpuLedger();
    expect(before.dropped).toEqual([]);
    expect(before.held.reduce((n, r) => n + r.bytes, 0)).toBe(150);
    expect(before.held.every((r) => r.made.startsWith('buffer "list": ') && r.made.includes('gpu-ledger.test.ts'))).toBe(true);

    kept[0]!.destroy();
    kept[0]!.destroy();
    // 64 x 64 of 8 bytes a texel with mip levels, and a block-compressed one of 1 byte a texel in two layers.
    const made = [device.createTexture({ size: [64, 64], format: 'rgba16float', mipLevelCount: 7 }), device.createTexture({ size: { width: 32, height: 16, depthOrArrayLayers: 2 }, format: 'bc7-rgba-unorm' })];
    const now = readGpuLedger();
    const textures = now.held.filter((r) => r.made.startsWith('texture: '));
    expect(textures.map((r) => r.bytes).sort((a, b) => a - b)).toEqual([1024, Math.round((64 * 64 * 8 * 4) / 3)]);
    expect(now.held.reduce((n, r) => n + r.n, 0)).toBe(3);
    expect(ledgerGrowth(before.held, now.held).map((r) => r.bytes)).toEqual([Math.round((64 * 64 * 8 * 4) / 3), 1024]);
    expect(made).toHaveLength(2);
    for (const [p, own] of methods) Object.defineProperties(p, own);
  });

  it('a page without WebGPU has an empty one', () => {
    installGpuLedger();
    expect(readGpuLedger()).toEqual({ held: [], dropped: [] });
  });
});
