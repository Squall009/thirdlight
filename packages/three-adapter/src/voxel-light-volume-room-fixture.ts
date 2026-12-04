/**
 * The bench room of the light volume's estimator tests: a room lit through a window by the sky and a low sun (a sun
 * patch on its floor, a lit sill), the surface faces the read takes, and the readings those tests compare (the
 * neighbours' spread, the mean error and the mean against the path-traced reference). Test-only (not exported).
 */
import { SH_Y0 } from './surface-probes';
import { volumeSolidAt } from './voxel-light-volume-layout';
import { VolumeUpdateModel, volumePredicateSource, volumeReferenceFace, type VolumeLightWorld, type VolumeModelFilter } from './voxel-light-volume-reference';

/** A sky of the same radiance `l` every way (the pass's 12 words). */
export function uniformSky(l: number): Float32Array {
  const s = new Float32Array(12);
  for (let k = 0; k < 3; k++) s[k] = l / SH_Y0;
  return s;
}

/** The bench room: 4 × 2.5 × 5 m inside (cells x 0 … 7, y 0 … 4, z 0 … 9), walls a cell thick, a 1 × 1 m window in its west wall. */
export const benchRoomSolid = (x: number, y: number, z: number): boolean => {
  if (y < 0) return true;
  const inside = x >= 0 && x < 8 && y >= 0 && y < 5 && z >= 0 && z < 10;
  const shell = x >= -1 && x < 9 && y >= 0 && y < 6 && z >= -1 && z < 11;
  const window = x === -1 && y >= 2 && y < 4 && z >= 4 && z < 6;
  return shell && !inside && !window;
};

/** The room's cells the model updates: the inside. */
export const BENCH_ROOM_BOX: readonly [readonly number[], readonly number[]] = [[0, 0, 0], [8, 5, 10]];

/** The room under a sky of radiance `skyL` and the sun low from the west through the window (intensity `sunI`). */
export function benchRoomWorld(skyL: number, sunI: number): VolumeLightWorld {
  const sun = new Float32Array(7);
  const d = [-0.7, 0.5, 0.1];
  const len = Math.hypot(d[0]!, d[1]!, d[2]!);
  sun.set([d[0]! / len, d[1]! / len, d[2]! / len, 1, sunI, sunI, sunI]);
  return { src: volumePredicateSource(benchRoomSolid, [-2, -2, -2], [2, 2, 2]), sky: uniformSky(skyL), sun, lamps: new Float32Array(0), lampCount: 0, albedo: () => [0.6, 0.6, 0.6] };
}

export const grey = (c: readonly number[] | null | undefined): number => (c === null || c === undefined ? 0 : (c[0]! + c[1]! + c[2]!) / 3);
export const mean = (v: readonly number[]): number => v.reduce((s, x) => s + x, 0) / v.length;

/** A cell face: x, y, z and the face. */
export type BenchFace = [number, number, number, number];

/** The surface faces of a model's cells (a solid behind the face): what the read takes. */
export function surfaceFaces(m: VolumeUpdateModel, w: VolumeLightWorld): BenchFace[] {
  const out: BenchFace[] = [];
  for (const cell of m.cells.values()) for (let f = 0; f < 6; f++) {
    const back = [...cell.c];
    back[f >> 1]! -= (f & 1) === 1 ? -1 : 1;
    if (volumeSolidAt(w.src, back[0]!, back[1]!, back[2]!)) out.push([cell.c[0], cell.c[1], cell.c[2], f]);
  }
  return out;
}

/** The bench's `cells` measure over the surface faces: the mean relative difference of same-face neighbours (each pair once). */
export function neighbourSpread(m: VolumeUpdateModel, faces: readonly BenchFace[]): number {
  const on = new Set(faces.map((f) => f.join(',')));
  const out: number[] = [];
  for (const [x, y, z, f] of faces) for (const t of [((f >> 1) + 1) % 3, ((f >> 1) + 2) % 3]) {
    const nb = [x, y, z];
    nb[t]! += 1;
    if (!on.has([...nb, f].join(','))) continue;
    const a = grey(m.held([x, y, z], f));
    const b = grey(m.held(nb, f));
    if ((a + b) / 2 >= 1e-3) out.push(Math.abs(a - b) / ((a + b) / 2));
  }
  return mean(out);
}

/** A model's reading on the room: the neighbours' spread, the mean relative error and the mean against the reference. */
export interface BenchReading {
  readonly spread: number;
  readonly error: number;
  readonly bias: number;
}

/** The reference's light (grey) at every sixth surface face of the room (1,024 rays, 5 bounces). */
export function benchRoomReference(w: VolumeLightWorld, faces: readonly BenchFace[]): Map<string, number> {
  return new Map(faces.filter((_, i) => i % 6 === 0).map(([x, y, z, f]) => [`${x},${y},${z},${f}`, grey(volumeReferenceFace(w, [x, y, z], f, { rays: 1024, bounces: 5, reach: 24, sunReach: 48 }))]));
}

/** The model on the room (the low tier's 4 rays) at 8 and 64 updates, with the sun's aimed ray or not and the filter given. */
export function benchRoomReadings(w: VolumeLightWorld, sun: boolean, filter: boolean | VolumeModelFilter, seed: number, faces: readonly BenchFace[], ref: ReadonlyMap<string, number>): [BenchReading, BenchReading] {
  const m = new VolumeUpdateModel(w, BENCH_ROOM_BOX[0], BENCH_ROOM_BOX[1], { rays: 4, reach: 24, sunReach: 48, filter, sun, seed });
  const out: BenchReading[] = [];
  for (let u = 1; u <= 64; u++) {
    m.step();
    if (u !== 8 && u !== 64) continue;
    const got = [...ref].map(([k, r]) => {
      const [x, y, z, f] = k.split(',').map(Number);
      return [grey(m.held([x!, y!, z!], f!)), r] as const;
    });
    out.push({ spread: neighbourSpread(m, faces), error: mean(got.map(([g, r]) => Math.abs(g - r) / Math.max(r, 1e-3))), bias: mean(got.map(([g]) => g)) / mean(got.map(([, r]) => r)) });
  }
  return [out[0]!, out[1]!];
}
