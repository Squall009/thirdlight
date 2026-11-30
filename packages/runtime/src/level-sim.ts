/**
 * The level the simulation holds besides its voxel worlds: the splines (what
 * they make collides; `ctx.splines`) and, kept as read, the heightfield
 * terrains' colliders, their scatter copies (`ctx.scatter`), their ground
 * (`ctx.surface`), generated architecture's colliders and world streaming.
 *
 * Their colliders are built in one batch point (`flushCollision`, before a
 * step's physics phase and at the end of the step), the data they collide
 * with arrives decoded from the page (`addTerrainData`: terrain tiles and
 * their layers, scatter blobs, splines' made data, tiles let go of), and the
 * renderer follows the scatter copies scripts changed and the tiles the
 * collision rings want (`takeRenderChanges`).
 *
 * Deterministic: the page and the simulation worker run the same code on
 * the same data.
 */
import type { ArchitectureGraphLike, EntityV3, ModelColliderTable, TerrainComponent } from '@thirdlight/project-model';

import type { PhysicsPort3D } from './ports';
import { TerrainColliders, type TerrainLayerData, type TerrainTileData } from './terrain-collision';
import { RuntimeSurface } from './surface';
import { RuntimeScatter, type ScatterCopyChange, type TerrainScatterData, type TerrainSimData } from './scatter-copies';
import { RuntimeSplines, type SplineSimData } from './splines';
import { RuntimeArchitecture } from './architecture';
import { SimWorldStream, type StreamRingChange } from './world-stream';


/**
 * A streamed terrain's tiles its collision ring holds or waits for, all of
 * them now: the page reads them (decodes and hands them over) round a
 * character far from the camera too.
 */
export interface LevelCollisionRingChange {
  readonly collisionRing: string;
  readonly tiles: readonly string[];
}

/** What the renderer follows: a scatter copy scripts hid, showed or removed, or the tiles a terrain's collision ring wants. */
export type LevelRenderChange = ScatterCopyChange | LevelCollisionRingChange;

export class RuntimeLevel {
  /** World streaming: which streamed tiles collide. */
  readonly stream: SimWorldStream;
  /** The terrains' colliders. */
  readonly terrain: TerrainColliders;
  /** The terrains' scatter copies (`ctx.scatter`). */
  readonly scatter: RuntimeScatter;
  /** The loaded splines (`ctx.splines`; what they make collides). */
  readonly splines: RuntimeSplines;
  /** Generated architecture's colliders (made from its parameters here). */
  readonly architecture: RuntimeArchitecture;
  /** The terrains' ground (`ctx.surface`). */
  readonly surface: RuntimeSurface;
  /** Per streamed terrain, the tiles its collision ring wanted when the page was last told (joined), and the looks then. */
  private ringSent = new Map<string, string>();
  private ringLooks = -1;
  private ringChanges: LevelCollisionRingChange[] = [];

  /** `streamSources` gives world streaming's sources at a step boundary (absent: streamed objects stream around nothing). */
  constructor(private readonly collide: boolean, modelColliders?: ModelColliderTable, streamSources?: () => number[][], architectureStyles?: readonly ArchitectureGraphLike[]) {
    this.stream = new SimWorldStream(streamSources ?? null);
    const collisionRing = (entityId: string, x: number, z: number): boolean => this.stream.has(entityId, 'collision', `${x},${z}`);
    this.terrain = new TerrainColliders(collisionRing);
    this.scatter = new RuntimeScatter(collide, modelColliders, collisionRing);
    this.splines = new RuntimeSplines(collide, modelColliders);
    this.architecture = new RuntimeArchitecture(collide, modelColliders, architectureStyles);
    this.surface = new RuntimeSurface(this.terrain);
  }

  /** Data decoded on the page (by digest): terrain tiles and their layers, scatter blobs, splines' made data; tiles it let go of. */
  addTerrainData(items: readonly TerrainSimData[]): void {
    const dropped = items.flatMap((t) => ('dropped' in t ? [t.digest] : []));
    if (dropped.length > 0) this.terrain.dropTiles(dropped);
    const tiles = items.filter((t): t is TerrainTileData => !('scatter' in t) && !('spline' in t) && !('dropped' in t) && !('layer' in t));
    if (tiles.length > 0) this.terrain.addTiles(tiles);
    const layers = items.filter((t): t is TerrainLayerData => 'layer' in t);
    if (layers.length > 0) this.terrain.addLayerData(layers);
    const blobs = items.filter((t): t is TerrainScatterData => 'scatter' in t);
    if (blobs.length > 0) this.scatter.addBlobs(blobs);
    const made = items.filter((t): t is SplineSimData => 'spline' in t);
    if (made.length > 0) this.splines.addMade(made);
  }

  /** A ray's hit on a collider that is not an object's own: a scatter copy's address. */
  hitDetail(colliderId: string): { scatter?: string } {
    const scatter = this.scatter.addressOfCollider(colliderId);
    return scatter !== undefined ? { scatter } : {};
  }

  /** The level parts of loaded entities; returns the ids of those that got colliders. */
  add(entities: readonly EntityV3[]): string[] {
    this.scatter.add(entities);
    this.splines.add(entities);
    this.architecture.add(entities);
    this.surface.add(entities);
    for (const e of entities) {
      const t = (e.components as { terrain?: TerrainComponent }).terrain;
      if (t !== undefined) this.stream.addTerrain(e.id, t, e.components.transform?.position ?? [0, 0, 0], this.collide && t.collision !== false);
    }
    return this.collide ? this.terrain.add(entities) : [];
  }

  /** Forget unloaded objects; returns their collider ids (the caller removes them from the port). */
  remove(ids: ReadonlySet<string>): string[] {
    const colliders: string[] = [...this.terrain.remove(ids), ...this.scatter.remove(ids), ...this.splines.remove(ids), ...this.architecture.remove(ids)];
    this.surface.remove(ids);
    for (const id of ids) {
      this.stream.remove(id);
      this.ringSent.delete(id);
    }
    return colliders;
  }

  /** A new run (start, replay): the scatter copies back as authored, streaming started over. */
  reset(): void {
    this.scatter.reset();
    // The rings empty now (their colliders go with the restart's flush) and fill again at the next step boundary
    // from the run's start. The page is not told of the empty rings (it keeps its tiles).
    if (this.stream.active) {
      this.stream.restart();
      this.applyStreamChanges(this.stream.takeChanges());
    }
  }

  /** At the start of a step: world streaming's rings at the step boundary (what entered and left them is built or taken off at the next flush). */
  beginStep(stepIndex: number): void {
    if (!this.stream.active) return;
    this.stream.advance(stepIndex);
    const changes = this.stream.takeChanges();
    if (changes.length > 0 || this.stream.looks !== this.ringLooks) this.noteRings();
    this.applyStreamChanges(changes);
  }

  private applyStreamChanges(changes: readonly StreamRingChange[]): void {
    for (const c of changes) {
      if (c.ring === 'live') continue;
      this.terrain.markDirty(c.entityId);
      for (const k of [...c.entered, ...c.left]) this.scatter.markDirty(c.entityId, k);
    }
  }

  /** The streamed terrains whose collision ring wants other tiles than the page was last told: told again. */
  private noteRings(): void {
    this.ringLooks = this.stream.looks;
    for (const id of this.stream.terrainIds()) {
      const tiles = this.stream.terrainWanted(id)!;
      const joined = tiles.join(';');
      if (this.ringSent.get(id) === joined) continue;
      this.ringSent.set(id, joined);
      this.ringChanges = this.ringChanges.filter((c) => c.collisionRing !== id);
      this.ringChanges.push({ collisionRing: id, tiles: Object.freeze(tiles) });
    }
  }

  /** Build the colliders of what changed since the last flush. */
  flushCollision(port: PhysicsPort3D | undefined): void {
    if (this.collide) this.terrain.flush(port);
    this.scatter.flush(this.collide ? port : undefined);
    this.splines.flush(this.collide ? port : undefined);
    this.architecture.flush(this.collide ? port : undefined);
  }

  /** What the renderer follows since the last call. */
  takeRenderChanges(): LevelRenderChange[] {
    const copies: LevelRenderChange[] = this.scatter.takeChanges();
    if (this.ringChanges.length === 0) return copies;
    const out = [...copies, ...this.ringChanges];
    this.ringChanges = [];
    return out;
  }
}
