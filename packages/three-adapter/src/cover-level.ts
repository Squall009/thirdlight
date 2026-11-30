/**
 * Ground cover's terrains (the level geometry's part of `cover-view.ts`): it
 * hands the sources over to the GPU (`cover-gpu.ts`) and feeds it what only
 * the stored scatter's surface code can work out, made on the cover worker
 * (`cover-worker-level.ts`): a terrain rule's masks per tile (spline bands,
 * regions, cavity). An edit of the ground (a terrain tile changed, a
 * spline's scatter band moved) makes the masks over it again; the old ones
 * are drawn until the new ones arrive, so an edit never blinks the cover away.
 *
 * The terrain views hand the sources over (`ScatterSink`), as they do to the
 * stored scatter's view.
 */
import { coverScatterRules, scatterReach, splineScatterRect, terrainSplineInputs, type ScatterRect, type ScatterRule, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';

import type { CoverGpu } from './cover-gpu';
import { coverGrowsOnTerrain, coverReadsMask } from './cover-placement';
import type { CoverReply, CoverRequest } from './cover-worker';
import type { CoverSpline } from './cover-worker-level';

/** What the level's cover needs of the view it is part of. */
export interface CoverLevelHost {
  readonly gpu: CoverGpu;
  /** A message to the worker (or the page's own generator). */
  send(m: CoverRequest): void;
  /** Ask the worker for a mask or a point set; `reply` gets the answer. */
  ask(m: Extract<CoverRequest, { t: 'coverMask' | 'coverPoints' }>, reply: (r: CoverReply) => void): void;
  /** A terrain tile's decoded data by digest (the page's tile store), when decoded. */
  tile(digest: string): TerrainTile | undefined;
}

/** A terrain with cover rules (its masks are asked for here). */
interface TerrainSource {
  readonly id: string;
  terrain: TerrainComponent;
  origin: [number, number, number];
  /** What a mask reads past its own box (m). */
  margin: number;
}

/** The terrains' ground cover. */
export class LevelCover {
  private readonly terrains = new Map<string, TerrainSource>();
  private readonly sentTiles = new Set<string>();
  /** The splines with a scatter band, by id: what each was (JSON) and the box its band keeps clear (null: none). */
  private splines = new Map<string, { key: string; rect: ScatterRect | null }>();
  private splineList: readonly CoverSpline[] = [];

  constructor(private readonly host: CoverLevelHost) {}

  /** The terrain tiles handed to the worker. */
  get tilesSent(): number {
    return this.sentTiles.size;
  }

  /**
   * The splines whose scatter bands terrain cover keeps clear of (all of
   * them, each time any changes): the masks under the bands of those that
   * changed — where they were and where they are now — are made again.
   */
  setSplines(splines: readonly CoverSpline[]): void {
    const next = new Map<string, { key: string; rect: ScatterRect | null }>();
    for (const s of splines) {
      const input = terrainSplineInputs([{ id: s.id, components: { spline: s.component, transform: { position: s.origin } } }])[0];
      next.set(s.id, { key: JSON.stringify(s), rect: input === undefined ? null : splineScatterRect(input) });
    }
    const changed: ScatterRect[] = [];
    for (const [id, was] of this.splines) if (next.get(id)?.key !== was.key && was.rect !== null) changed.push(was.rect);
    for (const [id, now] of next) if (this.splines.get(id)?.key !== now.key && now.rect !== null) changed.push(now.rect);
    const same = next.size === this.splines.size && [...next].every(([id, n]) => this.splines.get(id)?.key === n.key);
    this.splines = next;
    this.splineList = splines;
    if (same) return;
    this.host.send({ t: 'coverSplines', splines });
    for (const t of this.terrains.values()) for (const r of changed) this.remakeRect(t, r);
  }

  setTerrain(id: string, component: TerrainComponent, origin: readonly number[]): void {
    // Every rule that can grow on a terrain is drawn on the GPU; the worker holds the terrain for its masks.
    const rules = coverScatterRules(component.scatter).filter(coverGrowsOnTerrain);
    this.host.gpu.setRules(id, rules);
    const o: [number, number, number] = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
    const before = this.terrains.get(id);
    if (rules.length === 0) {
      if (before !== undefined) this.dropTerrain(id);
      return;
    }
    const t: TerrainSource = { id, terrain: component, origin: o, margin: scatterReach(rules) + 2 * component.spacing };
    this.terrains.set(id, t);
    this.host.send({ t: 'coverSource', id, source: { kind: 'terrain', component, origin: o, rules } });
    const moved = before !== undefined && !before.origin.every((v, i) => v === o[i]);
    if (before === undefined || moved || JSON.stringify(coverScatterRules(before.terrain.scatter)) !== JSON.stringify(coverScatterRules(component.scatter))) {
      this.host.gpu.invalidateMasks(id, null);
      return;
    }
    // A tile whose data changed: the masks over it are made again.
    const size = (component.tileSamples - 1) * component.spacing;
    const old = new Map(before.terrain.tiles.map((x) => [`${x.x},${x.z}`, x.data]));
    for (const x of component.tiles) if (old.get(`${x.x},${x.z}`) !== x.data) this.remakeRect(t, [o[0] + x.x * size, o[2] + x.z * size, o[0] + (x.x + 1) * size, o[2] + (x.z + 1) * size]);
  }

  setOrigin(id: string, origin: readonly number[]): void {
    const t = this.terrains.get(id);
    if (t !== undefined) this.setTerrain(id, t.terrain, origin);
  }

  /** A source goes (before the GPU lets it go). */
  remove(id: string): void {
    this.dropTerrain(id);
  }

  private dropTerrain(id: string): void {
    if (!this.terrains.delete(id)) return;
    this.host.send({ t: 'coverDrop', id });
  }

  /** The masks whose ground a changed world box reaches are made again. */
  private remakeRect(t: TerrainSource, rect: ScatterRect): void {
    const m = t.margin;
    this.host.gpu.invalidateMasks(t.id, [rect[0] - m, rect[1] - m, rect[2] + m, rect[3] + m]);
  }

  /** A terrain's tiles under a box (and its margin) handed to the worker; false: one is not decoded yet. */
  private sendTiles(t: TerrainSource, rect: ScatterRect): boolean {
    const c = t.terrain;
    const size = (c.tileSamples - 1) * c.spacing;
    const m = t.margin;
    for (const x of c.tiles) {
      if (x.data === undefined) continue;
      const box: ScatterRect = [t.origin[0] + x.x * size, t.origin[2] + x.z * size, t.origin[0] + (x.x + 1) * size, t.origin[2] + (x.z + 1) * size];
      if (!overlaps(box, [rect[0] - m, rect[1] - m, rect[2] + m, rect[3] + m])) continue;
      if (this.sentTiles.has(x.data)) continue;
      const tile = this.host.tile(x.data);
      if (tile === undefined) return false;
      this.sentTiles.add(x.data);
      // A copy each (the page keeps its own arrays for drawing and collision).
      this.host.send({ t: 'coverTile', digest: x.data, tile: { samples: tile.samples, heights: tile.heights.slice(), weights: tile.weights?.slice() ?? null, holes: tile.holes?.slice() ?? null, paint: tile.paint?.slice() ?? null } });
    }
    return true;
  }

  /** Whether a terrain rule needs a mask over a tile: it reads one, or a spline's band lies on the tile. */
  maskWanted(id: string, rule: ScatterRule, tx: number, tz: number): boolean {
    if (coverReadsMask(rule)) return true;
    const t = this.terrains.get(id);
    if (t === undefined) return false;
    const c = t.terrain;
    const size = (c.tileSamples - 1) * c.spacing;
    const box: ScatterRect = [t.origin[0] + tx * size, t.origin[2] + tz * size, t.origin[0] + (tx + 1) * size, t.origin[2] + (tz + 1) * size];
    return [...this.splines.values()].some((sp) => sp.rect !== null && overlaps(sp.rect, box));
  }

  /** Ask the worker for a terrain rule's mask over a tile (false: a tile under it is not decoded yet). */
  askMask(id: string, rule: ScatterRule, tx: number, tz: number, reply: (mask: Uint8Array | null) => void): boolean {
    const t = this.terrains.get(id);
    if (t === undefined) return false;
    const size = (t.terrain.tileSamples - 1) * t.terrain.spacing;
    if (!this.sendTiles(t, [t.origin[0] + tx * size, t.origin[2] + tz * size, t.origin[0] + (tx + 1) * size, t.origin[2] + (tz + 1) * size])) return false;
    this.host.ask({ t: 'coverMask', job: 0, id, rule: rule.id, tx, tz }, (r) => reply(r.t === 'coverMasked' ? r.mask : null));
    return true;
  }

  /** The worker failed: what it held is handed to the page's own generator (before the meshes are). */
  restartSources(): void {
    this.sentTiles.clear();
    if (this.splineList.length > 0) this.host.send({ t: 'coverSplines', splines: this.splineList });
  }

  /** After the meshes: every terrain's masks asked again. */
  restartAsks(): void {
    for (const t of this.terrains.values()) {
      this.host.send({ t: 'coverSource', id: t.id, source: { kind: 'terrain', component: t.terrain, origin: t.origin, rules: coverScatterRules(t.terrain.scatter).filter(coverGrowsOnTerrain) } });
      this.host.gpu.invalidateMasks(t.id, null);
    }
  }
}

const overlaps = (a: ScatterRect, b: ScatterRect): boolean => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
