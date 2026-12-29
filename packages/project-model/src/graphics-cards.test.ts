import { describe, expect, it } from 'vitest';
import { graphicsCardMemory, graphicsCardVendor } from './graphics-cards';

const windows = (maker: string, card: string): string => `ANGLE (${maker}, ${card} (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11)`;
const sizes = (name: string): readonly number[] | null => {
  const m = graphicsCardMemory(name);
  return m === null ? null : [m.least, m.most];
};

describe("a graphics card's memory by its name", () => {
  it('reads the lines browsers give on Windows and Linux: the model with its suffix, a laptop part apart from the desktop card', () => {
    const table: ReadonlyArray<readonly [string, readonly number[]]> = [
      [windows('NVIDIA', 'NVIDIA GeForce RTX 5090'), [32, 32]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 5090 Laptop GPU'), [24, 24]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 5090 D'), [24, 32]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 4070'), [12, 12]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 4070 Ti'), [12, 12]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 4070 Ti SUPER'), [16, 16]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 4060 Ti'), [8, 16]],
      [windows('NVIDIA', 'NVIDIA GeForce RTX 2070 with Max-Q Design'), [8, 8]],
      ['NVIDIA GeForce GTX 1660 Direct3D11 vs_5_0 ps_5_0', [6, 6]],
      ['ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.5.0)', [8, 12]],
      ['ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 4060 Laptop GPU/PCIe/SSE2, OpenGL ES 3.2)', [8, 8]],
      [windows('AMD', 'AMD Radeon RX 7900 XTX'), [24, 24]],
      [windows('AMD', 'AMD Radeon RX 7900 XT'), [20, 20]],
      [windows('AMD', 'AMD Radeon RX 7600M XT'), [8, 8]],
      [windows('AMD', 'Radeon RX 580 Series'), [4, 8]],
      [windows('Intel', 'Intel(R) Arc(TM) B580 Graphics'), [12, 12]],
      // Every card of the chip: the least of the first, and no most.
      ['ANGLE (AMD, AMD Radeon RX 6700/6700 XT/6750 XT (radeonsi, navi22, LLVM 19.1.1), OpenGL 4.6)', [10, Infinity]],
    ];
    for (const [name, want] of table) expect(sizes(name), name).toEqual(want);
  });

  it('says nothing for a stand-in, an integrated GPU, a card not in the list or no card at all', () => {
    const none = [
      'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar',
      'Intel(R) Arc(TM) A750 Graphics, or similar',
      windows('NVIDIA', 'NVIDIA GeForce RTX 6090'),
      windows('NVIDIA', 'NVIDIA GeForce RTX 5070 SUPER'),
      windows('NVIDIA', 'NVIDIA RTX 4000 Ada Generation'),
      windows('AMD', 'AMD Radeon(TM) Graphics'),
      windows('AMD', 'AMD Radeon 780M Graphics'),
      windows('Intel', 'Intel(R) Arc(TM) Graphics'),
      'ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)',
      'Apple GPU',
      'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
      'Mozilla',
      '',
    ];
    for (const name of none) expect(graphicsCardMemory(name), name).toBeNull();
  });

  it("names the maker in WebGPU's words", () => {
    expect([windows('NVIDIA', 'NVIDIA GeForce RTX 5090'), windows('AMD', 'AMD Radeon RX 7900 XTX'), 'Radeon R9 200 Series, or similar', windows('Intel', 'Intel(R) Arc(TM) B580 Graphics'), 'Apple GPU'].map(graphicsCardVendor)).toEqual(['nvidia', 'amd', 'amd', 'intel', null]);
  });
});
