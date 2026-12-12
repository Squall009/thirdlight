/**
 * How fast a biome rule change reaches a large world made by one import (`layer-costs speed`, layer-costs-cli.ts):
 * a generated heightmap and a three-biome colour map made into one layered world by `createVoxelWorld {start:
 * layers}` on a real backend over HTTP, the camera put in its middle, the world's first compile, plant tiles and whole
 * far build let finish, then one biome's slope rule changed by `setBiome`. Recorded, never asserted: the time until
 * the ring round the camera (out to 64 m) is compiled and until the whole compile settles (the Layers panel's read,
 * polled), until the plant tiles and the far field land (their files watched on disk, nothing asked of the backend
 * that would change its order), the order each went in (the first change of each region file, plant tile and finest
 * far file, by its ring of distance from the camera), and the backend's peak memory.
 *
 * Engine-owned test data for a measurement, not a product feature.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The ground in metres at (x, z) metres: hills of a few hundred metres, ridges and gullies, slopes 0° to about 60°. */
export function benchGroundM(x: number, z: number): number {
  return 70 + 50 * Math.sin(x / 170) * Math.cos(z / 130) + 22 * Math.sin((x + 2 * z) / 70) + 6 * Math.cos((3 * x - z) / 23);
}

/** A raw 16-bit heightmap of n × n pixels at `mpp` metres a pixel, `metresPerUnit` a sample unit, x fastest. */
export function writeBenchHeightmap(path: string, n: number, mpp: number, metresPerUnit: number): void {
  const px = Buffer.alloc(n * n * 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) px.writeUInt16LE(Math.max(0, Math.min(65535, Math.round(benchGroundM(i * mpp, j * mpp) / metresPerUnit))), (j * n + i) * 2);
  writeFileSync(path, px);
}

/** The three biomes' key colours, in the order of the map's sectors. */
export const BENCH_BIOME_COLOURS = [0xff0000, 0x00ff00, 0x0000ff] as const;

/** The map's colour at pixel (i, j) of n: three sectors round the middle, their borders wavy. */
export function benchBiomeColour(i: number, j: number, n: number): number {
  const dx = i - n / 2;
  const dz = j - n / 2;
  const r = Math.hypot(dx, dz);
  const a = (Math.atan2(dz, dx) + Math.PI + 0.35 * Math.sin(r / 60)) / (2 * Math.PI);
  return BENCH_BIOME_COLOURS[((Math.floor(a * 3) % 3) + 3) % 3]!;
}

/** An uncompressed 24-bit BMP of the biome map, n × n, top row first. */
export function writeBenchBiomeMap(path: string, n: number): void {
  const row = Math.ceil((n * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * n);
  b.write('BM', 0, 'latin1');
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(n, 18);
  b.writeInt32LE(-n, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const c = benchBiomeColour(i, j, n);
      const o = 54 + j * row + i * 3;
      b[o] = c & 255;
      b[o + 1] = (c >> 8) & 255;
      b[o + 2] = (c >> 16) & 255;
    }
  }
  writeFileSync(path, b);
}

/** A watched file's place (metres of its middle) and the first time (ms after the watch's start) it changed. */
interface Watched {
  readonly x: number;
  readonly z: number;
  readonly mtime: number;
  first: number | null;
}

/**
 * Watches the files of some folders for their first change after a start: each file's modification time read again
 * at every `poll` (a stat a file, no read), so nothing is asked of the backend. `place` names a file's middle in
 * metres, or null to leave it out.
 */
export class FileWatch {
  private readonly files = new Map<string, Watched>();
  private readonly t0 = performance.now();
  /** Times (ms) a single named file changed, each change. */
  readonly changes: number[] = [];

  constructor(
    private readonly folders: ReadonlyArray<{ readonly dir: string; readonly place: (name: string) => readonly [number, number] | null }>,
    private readonly single: string | null = null,
  ) {
    for (const f of this.list()) this.files.set(f.path, { x: f.x, z: f.z, mtime: f.mtime, first: null });
    this.singleMtime = this.single !== null && existsSync(this.single) ? statSync(this.single).mtimeMs : 0;
  }

  private singleMtime: number;

  private list(): Array<{ path: string; x: number; z: number; mtime: number }> {
    const out: Array<{ path: string; x: number; z: number; mtime: number }> = [];
    for (const { dir, place } of this.folders) {
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const at = place(name);
        if (at === null) continue;
        try {
          out.push({ path: join(dir, name), x: at[0], z: at[1], mtime: statSync(join(dir, name)).mtimeMs });
        } catch {
          // Replaced between the listing and the stat: read at the next poll.
        }
      }
    }
    return out;
  }

  /** Reads every file's time again; a file new since the start counts as changed now. */
  poll(): void {
    const now = performance.now() - this.t0;
    for (const f of this.list()) {
      const w = this.files.get(f.path);
      if (w === undefined) this.files.set(f.path, { x: f.x, z: f.z, mtime: -1, first: now });
      else if (w.first === null && f.mtime !== w.mtime) w.first = now;
    }
    if (this.single !== null && existsSync(this.single)) {
      const m = statSync(this.single).mtimeMs;
      if (m !== this.singleMtime) {
        this.singleMtime = m;
        this.changes.push(Math.round(now));
      }
    }
  }

  /** The first change of the files by ring of `ringM` metres (Chebyshev distance from `focus`): count, changed, first / median / last seconds. */
  rings(focus: readonly [number, number], ringM: number): Array<{ ring: number; files: number; changed: number; firstS: number | null; medianS: number | null; lastS: number | null }> {
    const by = new Map<number, Watched[]>();
    for (const w of this.files.values()) {
      const ring = Math.floor(Math.max(Math.abs(w.x - focus[0]), Math.abs(w.z - focus[1])) / ringM);
      by.set(ring, [...(by.get(ring) ?? []), w]);
    }
    const s = (ms: number | undefined): number | null => (ms === undefined ? null : +(ms / 1000).toFixed(1));
    return [...by.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([ring, ws]) => {
        const t = ws.map((w) => w.first).filter((v): v is number => v !== null).sort((a, b) => a - b);
        return { ring, files: ws.length, changed: t.length, firstS: s(t[0]), medianS: s(t[Math.floor(t.length / 2)]), lastS: s(t[t.length - 1]) };
      });
  }

  /**
   * Seconds after the start until every file of side `fileM` meeting the square of `radiusM` round `focus` that
   * changed at all had changed (null: none did).
   */
  doneWithin(focus: readonly [number, number], radiusM: number, fileM: number): number | null {
    let last: number | null = null;
    for (const w of this.files.values()) {
      if (w.first === null || Math.max(Math.abs(w.x - focus[0]), Math.abs(w.z - focus[1])) > radiusM + fileM / 2) continue;
      last = Math.max(last ?? 0, w.first);
    }
    return last === null ? null : +(last / 1000).toFixed(1);
  }
}

/** A region file's middle in metres (`r.<rx>.<ry>.<rz>.vxr`, regions of `regionM`), or null for any other name. */
export function regionPlace(regionM: number): (name: string) => readonly [number, number] | null {
  return (name) => {
    const m = /^r\.(-?\d+)\.(-?\d+)\.(-?\d+)\.vxr$/.exec(name);
    return m === null ? null : [(Number(m[1]) + 0.5) * regionM, (Number(m[3]) + 0.5) * regionM];
  };
}

/** A plant tile's middle in metres (`tile_<x>_<z>.json`, tiles of `tileM`). */
export function tilePlace(tileM: number): (name: string) => readonly [number, number] | null {
  return (name) => {
    const m = /^tile_(-?\d+)_(-?\d+)\.json$/.exec(name);
    return m === null ? null : [(Number(m[1]) + 0.5) * tileM, (Number(m[2]) + 0.5) * tileM];
  };
}

/** The finest far level folder of a far cache (`L<n>` of the smallest n), or null when none is built. */
export function finestFarLevel(farDir: string): { dir: string; level: number } | null {
  if (!existsSync(farDir)) return null;
  const levels = readdirSync(farDir).map((d) => /^L(\d+)$/.exec(d)).filter((m): m is RegExpExecArray => m !== null).map((m) => Number(m[1])).sort((a, b) => a - b);
  return levels.length === 0 ? null : { dir: join(farDir, `L${levels[0]}`), level: levels[0]! };
}

/** The backend's peak resident memory so far (MB), from its VmHWM. */
export function peakRssMb(pid: number): number | null {
  try {
    const m = /VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'));
    return m === null ? null : Math.round(Number(m[1]) / 1024);
  } catch {
    return null;
  }
}

/** The memory peak of the cgroup this process runs in (MB: its scope, page cache included), or null when unreadable. */
export function scopePeakMb(): number | null {
  try {
    const path = readFileSync('/proc/self/cgroup', 'utf8').trim().split('\n').find((l) => l.startsWith('0::'))?.slice(3);
    if (path === undefined) return null;
    return Math.round(Number(readFileSync(join('/sys/fs/cgroup', path, 'memory.peak'), 'utf8')) / 2 ** 20);
  } catch {
    return null;
  }
}

/** Makes `dir` (and its parents). */
export function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true });
  return dir;
}
