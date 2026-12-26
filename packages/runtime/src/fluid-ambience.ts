/**
 * Ambient water sound, placed on the simulation thread from the fluids near
 * the listener (where the camera looks, else the first character) and
 * played as looping positional sounds on the sfx bus:
 *
 * - **What sounds**: the fall points (flow.ts `fallPointsIn`: a lip pouring
 *   at least {@link AMBIENT_MIN_DROP_M} onto ground found under it), the
 *   flowing surfaces and the shores (water/ambient.ts `surfaceSoundsIn`,
 *   a column every {@link AMBIENT_STRIDE_CELLS} cells), in a box round the
 *   listener swept one row of cells a step (so no step reads the whole box,
 *   and of a row only the chunks that hold liquid).
 * - **Pooled**: one emitter for each kind and liquid in each cell of a
 *   {@link AMBIENT_POOL_M} grid, at the middle of what it pools, louder the
 *   more it pools (falls by their width and height, flowing surfaces by
 *   their speed, shores by their length); the nearest
 *   {@link AMBIENT_MAX_EMITTERS} play, chosen again at each sweep's end.
 * - **The sound**: the liquid's fluid block's `sound` set (falls the
 *   `falling` asset, flowing surfaces `flowing`, shores `still`); a liquid
 *   naming none is silent (the engine ships no water sound).
 *
 * The emitters go to the audio intent log as loops of handles of their own
 * (negative, never a script's; not in the scripts' audio state), started
 * and stopped as the chosen set changes. The choice is the simulation's (its
 * camera, its cells, in a fixed order), so a replay places the same sounds.
 */
import { FALL_SEARCH_CELLS, VOXEL_SIZE_M, type CellBox, type FallPoint, type SurfaceSoundPoint } from '@thirdlight/voxel';

import type { AudioSpatial } from './audio-mixer';

/** Metres round the listener (across, and up or down) ambient water is placed from. */
export const AMBIENT_RADIUS_M = 32;
export const AMBIENT_HEIGHT_M = 12;
/** Cells between the surface columns read (a column a metre). */
export const AMBIENT_STRIDE_CELLS = 2;
/** The pooling grid's cell (metres): one emitter of a kind and liquid a cell. */
export const AMBIENT_POOL_M = 8;
/** Emitters sounding at once (the nearest). */
export const AMBIENT_MAX_EMITTERS = 8;
/** A fall must drop at least this far (metres) to sound. */
export const AMBIENT_MIN_DROP_M = 1;
/** Seconds an emitter fades in and out over. */
export const AMBIENT_FADE_S = 1;
/** How an emitter fades with distance: full within a few metres, silent past the placing radius. */
export const AMBIENT_SPATIAL: AudioSpatial = Object.freeze({ distanceModel: 'linear', refDistance: 3, maxDistance: AMBIENT_RADIUS_M, rolloff: 1 });

/** How a pooled emitter sounds: a fall, a flowing surface, a shore. */
export type AmbientKind = 'falling' | 'flowing' | 'shore';

/** One emitter chosen to sound. */
export interface AmbientEmitter {
  /** Its pool cell, kind and liquid (what keeps it playing from one sweep to the next). */
  readonly key: string;
  readonly kind: AmbientKind;
  readonly material: number;
  readonly assetId: string;
  /** Metres: the middle of what it pools. */
  readonly at: readonly [number, number, number];
  /** 0 … 1. */
  readonly volume: number;
  /** Falls, surface columns or shore columns it pools. */
  readonly count: number;
}

/** Each liquid's sound set (by voxel id): still, flowing, falling asset ids. */
export type AmbientSounds = (material: number) => { readonly still?: string; readonly flowing?: string; readonly falling?: string } | undefined;

/** The asset a kind of emitter of a liquid plays (undefined: the liquid names none). */
function assetOf(sounds: AmbientSounds, material: number, kind: AmbientKind): string | undefined {
  const s = sounds(material);
  return kind === 'falling' ? s?.falling : kind === 'flowing' ? s?.flowing : s?.still;
}

/**
 * The emitters for a listener at `listener` from the falls and sounding surfaces found round it: pooled by kind,
 * liquid and grid cell, those with a sound, the nearest {@link AMBIENT_MAX_EMITTERS} (ties in the order found).
 */
export function poolAmbient(listener: readonly number[], falls: readonly FallPoint[], surfaces: readonly SurfaceSoundPoint[], sounds: AmbientSounds): AmbientEmitter[] {
  interface Pool {
    kind: AmbientKind;
    material: number;
    sum: [number, number, number];
    count: number;
    loud: number;
    order: number;
  }
  const pools = new Map<string, Pool>();
  const add = (kind: AmbientKind, material: number, at: readonly number[], loud: number): void => {
    if (assetOf(sounds, material, kind) === undefined) return;
    const key = `${kind}:${material}:${Math.floor(at[0]! / AMBIENT_POOL_M)},${Math.floor(at[1]! / AMBIENT_POOL_M)},${Math.floor(at[2]! / AMBIENT_POOL_M)}`;
    let p = pools.get(key);
    if (p === undefined) pools.set(key, (p = { kind, material, sum: [0, 0, 0], count: 0, loud: 0, order: pools.size }));
    p.sum[0] += at[0]!;
    p.sum[1] += at[1]!;
    p.sum[2] += at[2]!;
    p.count += 1;
    p.loud += loud;
  };
  for (const f of falls) if (f.height >= AMBIENT_MIN_DROP_M) add('falling', f.material, f.at, f.width * Math.min(f.height, 8));
  for (const s of surfaces) add(s.kind, s.material, s.at, s.kind === 'flowing' ? s.speed : 1);
  const out: (AmbientEmitter & { d: number; order: number })[] = [];
  for (const [key, p] of pools) {
    const at = [p.sum[0] / p.count, p.sum[1] / p.count, p.sum[2] / p.count] as const;
    // Falls by width × height (a 4 m-wide, 4 m-high fall at full), flowing by speed summed (8 m of a 1 m/s stream), shores by length (16 m).
    const volume = Math.min(1, p.kind === 'falling' ? p.loud / 16 : p.kind === 'flowing' ? p.loud / 8 : p.loud / 16);
    const d = (at[0] - listener[0]!) ** 2 + (at[1] - listener[1]!) ** 2 + (at[2] - listener[2]!) ** 2;
    out.push({ key, kind: p.kind, material: p.material, assetId: assetOf(sounds, p.material, p.kind)!, at, volume: Math.round(volume * 1000) / 1000, count: p.count, d, order: p.order });
  }
  out.sort((a, b) => a.d - b.d || a.order - b.order);
  return out.slice(0, AMBIENT_MAX_EMITTERS).map((e) => ({ key: e.key, kind: e.kind, material: e.material, assetId: e.assetId, at: e.at, volume: e.volume, count: e.count }));
}

/** What the ambience reads of the simulation. */
export interface FluidAmbienceSource {
  /** Where the listener is (null: none). */
  listener(): readonly number[] | null;
  fallsIn(box: CellBox): readonly FallPoint[];
  surfacesIn(box: CellBox, stride: number): readonly SurfaceSoundPoint[];
  readonly sounds: AmbientSounds;
  /** False: no liquid of the build names a sound, so nothing can sound and no step sweeps (the sweep reads a row of cells every step). */
  readonly anySound: boolean;
}

/** Where the ambience's loops go: the audio intent log's engine loops. */
export interface FluidAmbienceSink {
  ambientPlay(assetId: string, position: readonly [number, number, number], volume: number, spatial: AudioSpatial, fadeIn: number): number;
  ambientStop(handle: number, fade: number): void;
}

export class FluidAmbience {
  /** The sweep over the box round the listener: its box, the next row, and what it found so far. */
  private sweep: { box: CellBox; row: number; falls: FallPoint[]; surfaces: SurfaceSoundPoint[] } | null = null;
  /** The emitters sounding, by key, with their handles. */
  private readonly playing = new Map<string, { readonly handle: number; readonly emitter: AmbientEmitter }>();
  private sink: FluidAmbienceSink | null = null;

  constructor(private readonly src: FluidAmbienceSource) {}

  /** The emitters sounding now (diagnostics, tests). */
  emitters(): readonly AmbientEmitter[] {
    return [...this.playing.values()].map((p) => p.emitter);
  }

  /** One row of the sweep a step; at its end the nearest emitters are chosen, the new ones started, the rest stopped. */
  step(sink: FluidAmbienceSink): void {
    this.sink = sink;
    if (!this.src.anySound) return;
    if (this.sweep === null) {
      const c = this.src.listener();
      if (c === null) {
        this.choose([]);
        return;
      }
      const m = VOXEL_SIZE_M;
      const box: CellBox = {
        minX: Math.floor((c[0]! - AMBIENT_RADIUS_M) / m),
        maxX: Math.floor((c[0]! + AMBIENT_RADIUS_M) / m),
        minY: Math.floor((c[1]! - AMBIENT_HEIGHT_M) / m),
        maxY: Math.floor((c[1]! + AMBIENT_HEIGHT_M) / m),
        minZ: Math.floor((c[2]! - AMBIENT_RADIUS_M) / m),
        maxZ: Math.floor((c[2]! + AMBIENT_RADIUS_M) / m),
      };
      this.sweep = { box, row: box.minY, falls: [], surfaces: [] };
    }
    const s = this.sweep;
    const row = { ...s.box, minY: s.row, maxY: s.row };
    // A fall whose foot was not found (off a world's edge, into a chasm) is not near: it does not sound.
    for (const f of this.src.fallsIn(row)) if (f.height < FALL_SEARCH_CELLS * VOXEL_SIZE_M) s.falls.push(f);
    s.surfaces.push(...this.src.surfacesIn(row, AMBIENT_STRIDE_CELLS));
    s.row += 1;
    if (s.row <= s.box.maxY) return;
    this.sweep = null;
    const c = this.src.listener();
    this.choose(c === null ? [] : poolAmbient(c, s.falls, s.surfaces, this.src.sounds));
  }

  /** A new run: every loop stopped, the sweep begun again. */
  reset(): void {
    this.choose([]);
    this.sweep = null;
  }

  private choose(next: readonly AmbientEmitter[]): void {
    const sink = this.sink;
    const want = new Map(next.map((e) => [e.key, e] as const));
    for (const [key, p] of this.playing) {
      if (want.has(key)) continue;
      sink?.ambientStop(p.handle, AMBIENT_FADE_S);
      this.playing.delete(key);
    }
    if (sink === null) return;
    for (const [key, e] of want) if (!this.playing.has(key)) this.playing.set(key, { handle: sink.ambientPlay(e.assetId, e.at as [number, number, number], e.volume, AMBIENT_SPATIAL, AMBIENT_FADE_S), emitter: e });
  }
}
