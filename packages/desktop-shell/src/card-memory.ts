/**
 * The graphics card's own memory, asked of the operating system: Chromium tells a page and Electron no figure without
 * its WebGPU developer features, which are not for a game that ships (they also turn off what keeps a page's timing
 * coarse). Windows keeps what DirectX found of each card in the registry; on Linux AMD's driver has a file for it and
 * NVIDIA's a program. A machine with several cards gives the largest: the page knows which one it draws on and takes no
 * more than that one has (three-adapter page-memory-machine.ts).
 *
 * The answer never holds the game back for longer than {@link CARD_ANSWER_MS}: without one the page goes by the card's
 * name.
 */
import { execFile } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';

/** How long the operating system may take to answer, from the program's start (ms). */
export const CARD_ANSWER_MS = 1500;

const largest = (bytes: readonly number[]): number | null => {
  const known = bytes.filter((b) => Number.isFinite(b) && b > 0);
  return known.length > 0 ? Math.max(...known) : null;
};

/** The largest `DedicatedVideoMemory` of an adapter (one card can be listed twice) in what `reg query …\DirectX /s` prints (bytes; null: none). */
export function registryCardBytes(text: string): number | null {
  return largest([...text.matchAll(/^\s+DedicatedVideoMemory\s+REG_QWORD\s+(0x[0-9a-f]+)\s*$/gim)].map((m) => Number(m[1])));
}

/** The largest figure in what `nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits` prints (MiB a line; bytes; null: none). */
export function nvidiaCardBytes(text: string): number | null {
  return largest(text.split('\n').map((line) => (/^\s*\d+\s*$/.test(line) ? Number(line) * 2 ** 20 : 0)));
}

/** The largest `mem_info_vram_total` (bytes) of the cards under `drm` (`/sys/class/drm`; null: none). */
export function amdCardBytes(drm: string): number | null {
  try {
    return largest(
      readdirSync(drm)
        .filter((name) => /^card\d+$/.test(name))
        .map((name) => {
          try {
            return Number(readFileSync(join(drm, name, 'device', 'mem_info_vram_total'), 'utf8'));
          } catch {
            return 0;
          }
        }),
    );
  } catch {
    return null;
  }
}

/** What a program prints ('' where it is not there, fails without a word or takes too long). */
function printed(program: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve) => {
    try {
      execFile(program, [...args], { timeout: CARD_ANSWER_MS, windowsHide: true, encoding: 'utf8' }, (_error, stdout) => resolve(stdout));
    } catch {
      resolve('');
    }
  });
}

/** The graphics card's own memory in bytes (null: the operating system does not say, or not in time). */
export async function cardMemoryBytes(platform: string = process.platform): Promise<number | null> {
  if (platform === 'win32') {
    const reg = win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
    return registryCardBytes(await printed(reg, ['query', 'HKLM\\SOFTWARE\\Microsoft\\DirectX', '/s']));
  }
  if (platform !== 'linux') return null;
  const nvidia = nvidiaCardBytes(await printed('nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits']));
  return largest([nvidia ?? 0, amdCardBytes('/sys/class/drm') ?? 0]);
}
