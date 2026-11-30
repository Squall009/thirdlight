/**
 * The terrain follow-ups of a command (the terrain half of the spline
 * follow-ups, `spline-follows.ts`): where a spline that shapes terrain or
 * keeps scatter clear was added, moved, changed or removed, each terrain it
 * reached or reaches is shaped again over the band round the curve before
 * and after; where a terrain's edit layers changed (a stamp placed, a layer
 * switched, weighed or moved), over what they reach
 * (`planTerrainSplineRebake`): new tile blobs (the drawn form and the
 * hand-made one beside it) and scatter blobs. Each re-bake's milliseconds
 * are kept on the session (`lastSplineRebake`) for diagnostics and the perf
 * tools.
 */
import { blocksUvOrigin, planTerrainSplineRebake, splineRebakeRects, terrainTilesAfter, type CommandError, type ComponentFollow, type ContentDocument, type SceneDocument } from '@thirdlight/commands';
import { scatterBlobOf, scatterCellOfBlob, terrainFlatStep, terrainTileKey, type ScatterCell, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';

import { readSourceBlob } from './content-store';
import { sha256HexNative } from './digest';
import type { HeldBlob } from './held-blobs';
import { contentCtx } from './service-content';
import type { Core, ProjectSession } from './session';
import { terrainBlobOf, terrainTileOfBlob } from './terrain-edits';
import { terrainLayerReads } from './terrain-layer-reads';

/** One re-bake's figures: terrains and tiles shaped, scatter tiles, milliseconds. */
export interface SplineRebakeReport {
  terrains: number;
  tiles: number;
  scatter: number;
  ms: number;
}

function readTile(core: Core, s: ProjectSession, digest: string): { ok: true; tile: TerrainTile } | { ok: false; error: CommandError } {
  const r = readSourceBlob(core, contentCtx(s), { digest });
  if (!r.ok) return r;
  try {
    return { ok: true, tile: terrainTileOfBlob(r.bytes) };
  } catch (e) {
    return { ok: false, error: { code: 'field_value', cls: 'validation', path: '/args', message: `terrain tile ${digest.slice(0, 12)}…: ${e instanceof Error ? e.message : String(e)}`.slice(0, 256), expected: 'a terrain tile blob' } as CommandError };
  }
}

function readScatter(core: Core, s: ProjectSession, digest: string): { ok: true; cell: ScatterCell } | { ok: false; error: CommandError } {
  const r = readSourceBlob(core, contentCtx(s), { digest });
  if (!r.ok) return r;
  try {
    return { ok: true, cell: scatterCellOfBlob(r.bytes) };
  } catch (e) {
    return { ok: false, error: { code: 'field_value', cls: 'validation', path: '/args', message: `terrain scatter ${digest.slice(0, 12)}…: ${e instanceof Error ? e.message : String(e)}`.slice(0, 256), expected: 'a terrain scatter blob' } as CommandError };
  }
}

/**
 * The terrain follow-ups of a change from `before` to `after` (the edited
 * scene), with the blobs they name; `content` the project's after the change
 * (the block types a blocks layer reads).
 */
export function planSplineFollows(core: Core, s: ProjectSession, before: SceneDocument, after: SceneDocument, content?: ContentDocument | null): { ok: true; follows: ComponentFollow[]; blobs: HeldBlob[] } | { ok: false; error: CommandError } {
  const started = performance.now();
  const rects = splineRebakeRects(before, after);
  const reads = terrainLayerReads(core, s, content);
  const follows: ComponentFollow[] = [];
  const blobs: HeldBlob[] = [];
  let tiles = 0;
  let scattered = 0;
  for (const [terrainId, list] of rects) {
    const planned = planTerrainSplineRebake(after, terrainId, list, (d) => readTile(core, s, d), (d) => readScatter(core, s, d), reads);
    if (!planned.ok) return planned;
    const plan = planned.plan;
    if (plan === null) continue;
    const comp = plan.component;
    const digests = new Map<string, string | null>();
    const flat = terrainFlatStep(comp.heightRange);
    for (const [key, tile] of plan.tiles) {
      // A drawn tile flat at 0 m and bare is stored without data (as an edit stores it).
      if (tile.weights === null && tile.holes === null && tile.paint === null && tile.heights.every((h) => h === flat)) {
        digests.set(key, null);
        continue;
      }
      const blob = terrainBlobOf(tile);
      blobs.push(blob);
      digests.set(key, blob.digest);
    }
    const bases = new Map<string, string | null>();
    for (const [key, tile] of plan.bases) {
      if (tile === null) {
        bases.set(key, null);
        continue;
      }
      // The hand-made form is always a blob (flat or not): its absence means "the drawn tile is the hand-made one".
      const blob = terrainBlobOf(tile);
      blobs.push(blob);
      bases.set(key, blob.digest);
    }
    const scatterDigests = new Map<string, string | null>();
    for (const [key, cell] of plan.scatter) {
      const bytes = scatterBlobOf(cell);
      const digest = bytes === null ? null : sha256HexNative(bytes);
      if (bytes !== null) blobs.push({ digest: digest!, bytes });
      scatterDigests.set(key, digest);
    }
    // A tile whose drawn form is flat and bare again and has no hand-made form beside it is stored without data.
    const value: TerrainComponent = withUvOrigin(after, { ...comp, tiles: terrainTilesAfter(comp, digests, scatterDigests, bases) });
    const old = new Map(comp.tiles.map((t) => [terrainTileKey(t.x, t.z), t]));
    const changed = value.tiles.some((t) => JSON.stringify(t) !== JSON.stringify(old.get(terrainTileKey(t.x, t.z))));
    if (!changed) continue;
    tiles += plan.tiles.size;
    scattered += plan.scatter.size;
    follows.push({ entityId: terrainId, component: 'terrain', restore: comp, next: value });
  }
  // A terrain meeting block layers counts its texture coordinates from the first one's origin (also with nothing to re-bake).
  for (const e of after.entities as unknown as Entity[]) {
    const comp = e.components['terrain'] as TerrainComponent | undefined;
    if (comp === undefined || follows.some((f) => f.entityId === e.id)) continue;
    const value = withUvOrigin(after, comp);
    if (value !== comp) follows.push({ entityId: e.id, component: 'terrain', restore: comp, next: value });
  }
  if (follows.length > 0) s.lastSplineRebake = { terrains: follows.length, tiles, scatter: scattered, ms: performance.now() - started };
  return { ok: true, follows, blobs };
}

/** The terrain with the texture origin its blocks layers ask for (the same object when it has it, or asks for none). */
function withUvOrigin(scene: SceneDocument, comp: TerrainComponent): TerrainComponent {
  const want = blocksUvOrigin(scene, comp);
  if (want === null || (comp.uvOrigin !== undefined && comp.uvOrigin[0] === want[0] && comp.uvOrigin[1] === want[1])) return comp;
  return { ...comp, uvOrigin: want };
}

type Entity = { id: string; components: Record<string, unknown> };
