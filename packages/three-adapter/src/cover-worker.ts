/**
 * What ground cover needs worked out off the page's main thread, with the
 * same rule code and the same surfaces the stored scatter is baked with:
 * for a mesh (a placed model's faces, architecture's floors), a cover rule's
 * point set over one square (`bakeCoverPoints`: every floor its conditions
 * keep, at the rule's full density), which the GPU thins; terrains' masks
 * and block layers' point sets are `cover-worker-level.ts`'s, which the
 * generator hands those sources to.
 *
 * The page hands each source over as it gets it, then asks for masks and
 * point sets one at a time, as the view reaches them and again when their
 * ground changes; each answer is handed over, not copied. It runs in the
 * view's worker script on its own worker; the page falls back to the same
 * `CoverGenerator` when no worker can run.
 *
 * This module imports no three.js: the worker bundle stays small.
 */
import { bakeCoverPoints, meshCoverChunkRect, meshScatterSurface, type CoverPointSet, type ScatterRule, type ScatterSurface } from '@thirdlight/project-model';

import { LevelCoverSources, type LevelCoverRequest, type LevelCoverSource } from './cover-worker-level';

/** A mesh: a placed model's faces or architecture's floors, 9 floats a triangle in the frame of `origin` (`meshScatterSurface`). */
export type MeshCoverSource = { readonly kind: 'mesh'; readonly origin: readonly number[]; readonly rules: readonly ScatterRule[]; readonly triangles: Float32Array };

/** A source as the generator holds it. */
export type CoverSource = MeshCoverSource | LevelCoverSource;

/** Page → worker. */
export type CoverRequest =
  | { readonly t: 'coverSource'; readonly id: string; readonly source: CoverSource }
  | { readonly t: 'coverDrop'; readonly id: string }
  | { readonly t: 'coverPoints'; readonly job: number; readonly id: string; readonly rule: string; readonly cx: number; readonly cz: number }
  | { readonly t: 'coverMask'; readonly job: number; readonly id: string; readonly rule: string; readonly tx: number; readonly tz: number }
  | LevelCoverRequest;

/** Worker → page. */
export type CoverReply =
  | { readonly t: 'coverPointed'; readonly job: number; readonly points: CoverPointSet | null; readonly message?: string }
  | { readonly t: 'coverMasked'; readonly job: number; readonly mask: Uint8Array | null; readonly message?: string };

/** The sources a generator hands on (the terrains' and block layers', `cover-worker-level.ts`). */
export interface CoverSourcesPart {
  setSource(id: string, source: LevelCoverSource): void;
  drop(id: string): void;
  apply(m: LevelCoverRequest): void;
  hasTile(digest: string): boolean;
  /** Undefined: not a source of this part. */
  points(id: string, rule: string, cx: number, cz: number): CoverPointSet | null | undefined;
  mask(id: string, rule: string, tx: number, tz: number): Uint8Array | null;
}

interface HeldMesh {
  source: MeshCoverSource;
  /** The surface, made on the first square asked and kept until the source changes. */
  surface: ScatterSurface | null;
}

/** The sources, tiles and types a generator holds, and the masks and point sets it makes. */
export class CoverGenerator {
  private readonly meshes = new Map<string, HeldMesh>();
  private readonly level: CoverSourcesPart = new LevelCoverSources();

  apply(m: Exclude<CoverRequest, { t: 'coverPoints' | 'coverMask' }>): void {
    switch (m.t) {
      case 'coverSource':
        if (m.source.kind === 'mesh') {
          this.level.drop(m.id);
          this.meshes.set(m.id, { source: m.source, surface: null });
        } else {
          this.meshes.delete(m.id);
          this.level.setSource(m.id, m.source);
        }
        break;
      case 'coverDrop':
        this.meshes.delete(m.id);
        this.level.drop(m.id);
        break;
      default:
        this.level.apply(m);
    }
  }

  /** Whether the generator holds a tile's data. */
  hasTile(digest: string): boolean {
    return this.level.hasTile(digest);
  }

  /** Rule `rule`'s points over chunk (cx, cz) of block layer or mesh `id` (null: no such source or rule). */
  points(id: string, rule: string, cx: number, cz: number): CoverPointSet | null {
    const h = this.meshes.get(id);
    if (h === undefined) return this.level.points(id, rule, cx, cz) ?? null;
    const r = h.source.rules.find((x) => x.id === rule);
    if (r === undefined) return null;
    // A mesh has no regions: its faces are its own.
    h.surface ??= meshScatterSurface(h.source.triangles, h.source.origin);
    const o = h.source.origin;
    return bakeCoverPoints(r, h.surface, meshCoverChunkRect(o, cx, cz), o);
  }

  /** Rule `rule`'s mask over tile (tx, tz) of terrain `id` (`coverMask`; null: none needed, or no such rule). */
  mask(id: string, rule: string, tx: number, tz: number): Uint8Array | null {
    return this.level.mask(id, rule, tx, tz);
  }
}

/** The endpoint a worker talks through (its global scope, or a port in tests). */
export interface CoverEndpoint {
  post(message: unknown, transfer?: readonly ArrayBuffer[]): void;
  listen(onMessage: (message: unknown) => void): void;
}

/** Run the cover generator on an endpoint (beside the block mesher and terrain packer on the same one: each ignores the others' messages). */
export function runCoverWorker(endpoint: CoverEndpoint): void {
  const gen = new CoverGenerator();
  endpoint.listen((raw) => {
    const m = raw as Partial<CoverRequest> | null;
    if (typeof m?.t !== 'string' || !m.t.startsWith('cover')) return;
    const req = m as CoverRequest;
    if (req.t === 'coverMask') {
      try {
        const mask = gen.mask(req.id, req.rule, req.tx, req.tz);
        endpoint.post({ t: 'coverMasked', job: req.job, mask } satisfies CoverReply, mask !== null ? [mask.buffer as ArrayBuffer] : undefined);
      } catch (e) {
        endpoint.post({ t: 'coverMasked', job: req.job, mask: null, message: e instanceof Error ? e.message : String(e) } satisfies CoverReply);
      }
      return;
    }
    if (req.t !== 'coverPoints') {
      gen.apply(req);
      return;
    }
    try {
      const points = gen.points(req.id, req.rule, req.cx, req.cz);
      endpoint.post({ t: 'coverPointed', job: req.job, points } satisfies CoverReply, points !== null ? [points.data.buffer as ArrayBuffer] : undefined);
    } catch (e) {
      endpoint.post({ t: 'coverPointed', job: req.job, points: null, message: e instanceof Error ? e.message : String(e) } satisfies CoverReply);
    }
  });
}
