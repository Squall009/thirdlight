/**
 * Ground cover's terrains off the page's main thread (the level geometry's
 * part of `cover-worker.ts`): a cover rule's mask over one tile
 * (`coverMask`: what the GPU cannot read from the terrain's texels), with
 * the same rule code and the same surfaces the stored scatter is baked with.
 *
 * The page hands each terrain over as it gets it (its tile list and, before
 * it asks for a mask, the decoded tiles under it).
 *
 * This module imports no three.js: the worker bundle stays small.
 */
import { TerrainField, SplineScatterBands, terrainScatterSurface, terrainSplineInputs, type CoverPointSet, type ScatterRule, type ScatterSurface, type SplineComponent, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';

import { coverMask, coverMaskSide } from './cover-placement';
import type { CoverSourcesPart } from './cover-worker';

/** A spline whose scatter band terrain cover keeps clear of: its object id, component and position. */
export interface CoverSpline {
  readonly id: string;
  readonly component: SplineComponent;
  readonly origin: readonly number[];
}

/** A terrain as the generator holds it. */
export type LevelCoverSource = { readonly kind: 'terrain'; readonly component: TerrainComponent; readonly origin: readonly number[]; readonly rules: readonly ScatterRule[] };

/** Page → worker: the level geometry's messages. */
export type LevelCoverRequest =
  | { readonly t: 'coverTile'; readonly digest: string; readonly tile: TerrainTile }
  | { readonly t: 'coverForget'; readonly digest: string }
  | { readonly t: 'coverSplines'; readonly splines: readonly CoverSpline[] };

interface Held {
  source: LevelCoverSource;
  /** The surface, made on the first square asked and kept until the source or its data change. */
  surface: ScatterSurface | null;
}

/** The terrains and tiles a generator holds, and the masks it makes of them. */
export class LevelCoverSources implements CoverSourcesPart {
  private readonly sources = new Map<string, Held>();
  private readonly tiles = new Map<string, TerrainTile>();
  /** The splines' scatter bands (terrain cover keeps clear of them, as the stored scatter does). */
  private bands: SplineScatterBands | null = null;

  setSource(id: string, source: LevelCoverSource): void {
    this.sources.set(id, { source, surface: null });
  }

  drop(id: string): void {
    this.sources.delete(id);
  }

  apply(m: LevelCoverRequest): void {
    switch (m.t) {
      case 'coverTile':
        this.tiles.set(m.digest, m.tile);
        for (const h of this.sources.values()) h.surface = null;
        break;
      case 'coverForget':
        this.tiles.delete(m.digest);
        break;
      case 'coverSplines': {
        const bands = new SplineScatterBands(terrainSplineInputs(m.splines.map((s) => ({ id: s.id, components: { spline: s.component, transform: { position: s.origin } } }))));
        this.bands = bands.empty ? null : bands;
        for (const h of this.sources.values()) h.surface = null;
        break;
      }
    }
  }

  /** Whether the generator holds a tile's data. */
  hasTile(digest: string): boolean {
    return this.tiles.has(digest);
  }

  /** A terrain's cover has no point sets (its masks are asked for); undefined: not a source of this part. */
  points(id: string, _rule: string, _cx: number, _cz: number): CoverPointSet | null | undefined {
    return this.sources.has(id) ? null : undefined;
  }

  /** Rule `rule`'s mask over tile (tx, tz) of terrain `id` (`coverMask`; null: none needed, or no such rule). */
  mask(id: string, rule: string, tx: number, tz: number): Uint8Array | null {
    const h = this.sources.get(id);
    if (h === undefined) return null;
    const r = h.source.rules.find((x) => x.id === rule);
    if (r === undefined) return null;
    h.surface ??= this.surfaceOf(h);
    const c = h.source.component;
    const size = (c.tileSamples - 1) * c.spacing;
    return coverMask(r, h.surface, (h.source.origin[0] ?? 0) + tx * size, (h.source.origin[2] ?? 0) + tz * size, size, coverMaskSide(c.tileSamples));
  }

  private surfaceOf(h: Held): ScatterSurface {
    const s = h.source;
    const tiles = new Map<string, TerrainTile>();
    for (const t of s.component.tiles) {
      const tile = t.data !== undefined ? this.tiles.get(t.data) : undefined;
      if (tile !== undefined) tiles.set(`${t.x},${t.z}`, tile);
    }
    const bands = this.bands;
    const cleared = bands === null ? undefined : (x: number, z: number, rule: string): boolean => bands.cleared(x, z, rule);
    return terrainScatterSurface(new TerrainField(s.component, s.origin, tiles), undefined, cleared);
  }
}
