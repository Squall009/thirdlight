import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { amdCardBytes, cardMemoryBytes, nvidiaCardBytes, registryCardBytes } from './card-memory';

const GIB = 2 ** 30;

describe("the graphics card's own memory from the operating system", () => {
  it("Windows: the largest card in DirectX's registry list, one listed twice counted once; an integrated GPU and the software one do not win", () => {
    const block = (id: string, name: string, bytes: number): string =>
      [`HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\DirectX\\{${id}}`, `    Description    REG_SZ    ${name}`, '    VendorId    REG_DWORD    0x10de', '    DedicatedSystemMemory    REG_QWORD    0x0', `    DedicatedVideoMemory    REG_QWORD    0x${bytes.toString(16)}`, '    SharedSystemMemory    REG_QWORD    0xfe3a00000', ''].join('\r\n');
    const text = ['', 'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\DirectX', '    MaxDedicatedVideoMemory    REG_QWORD    0x7dbb00000', '', block('a', 'Microsoft Basic Render Driver', 0), block('b', 'NVIDIA GeForce RTX 5090', 0x7dbb00000), block('d', 'NVIDIA GeForce RTX 5090', 0x7dbb00000), block('c', 'AMD Radeon(TM) Graphics', 512 * 2 ** 20)].join('\r\n');
    expect(registryCardBytes(text)).toBe(0x7dbb00000);
    for (const none of ['', 'ERROR: The system was unable to find the specified registry key or value.\r\n', block('a', 'Microsoft Basic Render Driver', 0)]) expect(registryCardBytes(none)).toBeNull();
  });

  it("Linux: NVIDIA's program's lines and the files of AMD's driver", () => {
    expect(nvidiaCardBytes('32607\n12288\n')! / GIB).toBeCloseTo(31.84, 2);
    for (const none of ['', '[N/A]\n', 'NVIDIA-SMI has failed because it could not communicate with the NVIDIA driver.\n']) expect(nvidiaCardBytes(none)).toBeNull();
    const drm = mkdtempSync(join(tmpdir(), 'drm-'));
    try {
      for (const [name, bytes] of [['card0', 512 * 2 ** 20], ['card1', 16 * GIB], ['card1-DP-1', 64 * GIB]] as const) {
        mkdirSync(join(drm, name, 'device'), { recursive: true });
        writeFileSync(join(drm, name, 'device', 'mem_info_vram_total'), `${bytes}\n`);
      }
      mkdirSync(join(drm, 'card2', 'device'), { recursive: true });
      expect(amdCardBytes(drm)).toBe(16 * GIB);
    } finally {
      rmSync(drm, { recursive: true });
    }
    expect(amdCardBytes(join(drm, 'gone'))).toBeNull();
  });

  it('answers null where the program is missing or the platform has no way to ask', async () => {
    expect(await cardMemoryBytes('win32')).toBeNull();
    expect(await cardMemoryBytes('darwin')).toBeNull();
  });
});
