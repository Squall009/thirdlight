/**
 * Ground cover drawn — the cover rules (`scatter.ts`, `cover: true`) of the
 * terrains and block layers, placed while the game runs and never stored.
 *
 * Every copy is placed and thinned on the GPU (`cover-gpu.ts`); this view
 * hands the sources over to it and feeds it what only the stored scatter's
 * surface code can work out, made on a worker (`cover-worker.ts`). The
 * terrains' and block layers' sources are `cover-level.ts`'s.
 *
 * Meshes carry cover rules too: a model object's faces that look up
 * (`cover-models.ts`, read once the object settles) and generated
 * architecture's floors (its view hands them over when it expands). Their
 * triangles go to the worker, which bakes their point sets per square
 * ({@link MESH_COVER_CHUNK_METRES}) as it does a block layer's chunks.
 */
import type * as THREE from 'three';

import { MESH_COVER_CHUNK_METRES, coverScatterRules, meshCoverChunks, type BlockChunk, type BlockLayerComponent, type BlockType, type CoverPointSet, type ScatterRule, type TerrainComponent, type TerrainTile } from '@thirdlight/project-model';

import type { MeshWorkerPort } from './worker-port';
import { CoverGpu, type CoverGpuDiagnostics } from './cover-gpu';
import { CoverModels, type CoverModelLike } from './cover-models';
import { LevelCover } from './cover-level';
import { CoverGenerator, type CoverReply, type CoverRequest } from './cover-worker';
import type { CoverSpline } from './cover-worker-level';
import type { LodTuning } from './lod-switch';
import type { WarmDraw } from './program-warmer';
import type { TerrainCoverSurface } from './terrain-view';
import type { CullView } from './view-cull';
import type { ModelInstance } from './visual';
import { VoxelCover, type VoxelCoverStats } from './voxel-cover';

export interface CoverViewDeps {
  /** A model instance to draw a rule's copies with (null while it loads; `onReady` then). */
  template(assetId: string, piece: string | undefined, onReady: () => void): ModelInstance | null;
  /** Dress a built set with the asset's materials; returns what takes them off. */
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  /** A draw enters or leaves the scene. */
  place(root: THREE.Object3D, shown: boolean): void;
  /** A terrain tile's decoded data by digest (the page's tile store), when decoded. */
  tile(digest: string): TerrainTile | undefined;
  /** Makes the worker (null, or absent: masks and point sets are made on the page). */
  worker?: () => MeshWorkerPort | null;
  tuning?: LodTuning;
  /** Something changed (a frame should be drawn). */
  changed?(): void;
  /** A terrain as its view draws it (null: not drawn yet). */
  surface(id: string): TerrainCoverSurface | null;
  /** An object's world matrix (false: not placed; absent: models carry no cover). */
  worldMatrix?(id: string, out: THREE.Matrix4): boolean;
  /** Build a ring's draws' programs ahead of their first draw (absent: built when first drawn). */
  warm?(d: WarmDraw): void;
}

export interface CoverViewDiagnostics {
  /** Terrains, block layers and meshes with cover rules, and the terrain tiles handed to the worker. */
  sources: number;
  tilesSent: number;
  /** What the GPU draws. */
  gpu?: CoverGpuDiagnostics;
  /** Voxel worlds' cover as it arrived with their draws (absent: none). */
  voxels?: VoxelCoverStats;
}

/** A mesh's cover as last handed over: its object, place, rules and faces. */
interface HeldMesh {
  readonly entity: string;
  readonly origin: [number, number, number];
  readonly rules: ScatterRule[];
  readonly triangles: Float32Array;
}

/** The suffixes of an object's mesh sources: its model's faces and its architecture's floors (one object may have both). */
const MODEL_MESH = '|model';
const ARCHITECTURE_MESH = '|architecture';

export class CoverView {
  private port: MeshWorkerPort | null | undefined = undefined;
  private local: CoverGenerator | null = null;
  private serial = 0;
  private disposed = false;
  private readonly gpu: CoverGpu;
  /** The terrains' and block layers' cover. */
  private readonly level: LevelCover;
  /** Answers asked of the worker, by job: where each goes. */
  private readonly jobs = new Map<number, (r: CoverReply) => void>();
  /** The meshes with cover, by source id (object id and suffix). */
  private readonly meshSources = new Map<string, HeldMesh>();
  private readonly models: CoverModels | null;
  /** The objects the simulation hides (a mesh's cover handed over later starts hidden with its object). */
  private hiddenObjects: ReadonlySet<string> = new Set();
  /** Voxel worlds' cover: the point sets their draw batches bring, as point sources of the same path (voxel-cover.ts). */
  readonly voxels: VoxelCover;

  constructor(private readonly deps: CoverViewDeps) {
    this.gpu = new CoverGpu({
      template: deps.template,
      ...(deps.dress !== undefined ? { dress: deps.dress } : {}),
      place: deps.place,
      surface: deps.surface,
      ...(deps.tuning !== undefined ? { tuning: deps.tuning } : {}),
      ...(deps.changed !== undefined ? { changed: deps.changed } : {}),
      ...(deps.warm !== undefined ? { warm: deps.warm } : {}),
      maskWanted: (id, rule, tx, tz) => this.level.maskWanted(id, rule, tx, tz),
      mask: (id, rule, tx, tz, reply) => this.level.askMask(id, rule, tx, tz, reply),
      // A voxel world's sets came with its draws; the others' are baked when asked for.
      points: (id, rule, cx, cz, reply) => (this.voxels.owns(id) ? this.voxels.ask(id, cx, cz, reply) : this.ask({ t: 'coverPoints', job: 0, id, rule: rule.id, cx, cz }, (r) => reply(r.t === 'coverPointed' ? r.points : null))),
    });
    this.voxels = new VoxelCover(this.gpu);
    this.level = new LevelCover({ gpu: this.gpu, send: (m) => this.send(m), ask: (m, reply) => this.ask(m, reply), tile: (digest) => deps.tile(digest) });
    const worldMatrix = deps.worldMatrix;
    this.models = worldMatrix === undefined ? null : new CoverModels({ template: deps.template, worldMatrix, setMesh: (id, rules, origin, tris) => this.setMesh(`${id}${MODEL_MESH}`, id, rules, origin, tris), ...(deps.changed !== undefined ? { changed: deps.changed } : {}) });
  }

  // ---- meshes ------------------------------------------------------------------------------

  /** Object `id`'s model and its cover rules (null: it has none, or was let go). */
  setModel(id: string, model: CoverModelLike | null): void {
    this.models?.set(id, model);
  }

  /** Object `id`'s architecture floors (object frame, 9 floats a triangle) at `origin` and its cover rules (null: none). */
  setArchitecture(id: string, rules: readonly ScatterRule[] | undefined, origin: readonly number[], floors: Float32Array | null): void {
    this.setMesh(`${id}${ARCHITECTURE_MESH}`, id, rules ?? [], origin, floors);
  }

  /** A mesh source's faces, rules and place; the same values change nothing, new ones make every set again. */
  private setMesh(id: string, entity: string, all: readonly ScatterRule[], origin: readonly number[], triangles: Float32Array | null): void {
    const rules = coverScatterRules(all);
    if (rules.length === 0 || triangles === null || triangles.length === 0) {
      if (this.meshSources.delete(id)) {
        this.send({ t: 'coverDrop', id });
        this.gpu.remove(id);
      }
      return;
    }
    const o: [number, number, number] = [origin[0] ?? 0, origin[1] ?? 0, origin[2] ?? 0];
    const was = this.meshSources.get(id);
    if (was !== undefined && was.origin.every((v, i) => v === o[i]) && JSON.stringify(was.rules) === JSON.stringify(rules) && sameFloats(was.triangles, triangles)) return;
    const held: HeldMesh = { entity, origin: o, rules, triangles };
    this.meshSources.set(id, held);
    this.sendMesh(id, held);
    this.gpu.setPoints(id, rules, o, [MESH_COVER_CHUNK_METRES, MESH_COVER_CHUNK_METRES], meshCoverChunks(triangles));
    this.gpu.invalidatePoints(id, null);
    if (this.hiddenObjects.has(entity)) this.gpu.setHidden(id, true);
  }

  private sendMesh(id: string, held: HeldMesh): void {
    this.send({ t: 'coverSource', id, source: { kind: 'mesh', origin: held.origin, rules: held.rules, triangles: held.triangles } });
  }

  /** The objects the simulation hides: their meshes' cover with them. */
  setMeshesHidden(hidden: ReadonlySet<string>): void {
    this.hiddenObjects = hidden;
    for (const [id, m] of this.meshSources) this.gpu.setHidden(id, hidden.has(m.entity));
  }

  // ---- the sources (ScatterSink) -----------------------------------------------------

  setTypes(types: readonly BlockType[]): void {
    this.level.setTypes(types);
  }

  /** The splines whose scatter bands terrain cover keeps clear of (all of them, each time any changes). */
  setSplines(splines: readonly CoverSpline[]): void {
    this.level.setSplines(splines);
  }

  setBlockLayer(id: string, component: BlockLayerComponent, origin: readonly number[], chunks: Iterable<BlockChunk>): void {
    this.level.setBlockLayer(id, component, origin, chunks);
  }

  replaceBlockChunks(id: string, chunks: readonly { cx: number; cz: number; chunk: BlockChunk | null }[]): void {
    this.level.replaceBlockChunks(id, chunks);
  }

  setTerrain(id: string, component: TerrainComponent, origin: readonly number[]): void {
    this.level.setTerrain(id, component, origin);
  }

  setOrigin(id: string, origin: readonly number[]): void {
    this.level.setOrigin(id, origin);
  }

  setHidden(id: string, hidden: boolean): void {
    this.gpu.setHidden(id, hidden);
  }

  remove(id: string): void {
    this.level.remove(id);
    if (this.meshSources.delete(id)) this.send({ t: 'coverDrop', id });
    this.gpu.remove(id);
  }

  ids(): string[] {
    return this.gpu.ids();
  }

  // ---- the frame ------------------------------------------------------------------------

  /** List the GPU's patches and blocks round the view's eye (call once a frame). */
  update(view: CullView): void {
    if (this.disposed) return;
    this.models?.update();
    this.voxels.frame();
    this.gpu.update(view);
  }

  diagnostics(): CoverViewDiagnostics {
    const voxels = this.voxels.stats();
    return { sources: this.gpu.ids().length, tilesSent: this.level.tilesSent, ...(this.gpu.ids().length > 0 ? { gpu: this.gpu.diagnostics() } : {}), ...(voxels.species > 0 || voxels.received > 0 ? { voxels } : {}) };
  }

  meshes(): THREE.Mesh[] {
    return this.gpu.meshes();
  }

  dispose(): void {
    if (this.disposed) return;
    this.voxels.dispose();
    for (const id of this.ids()) this.remove(id);
    this.gpu.dispose();
    this.disposed = true;
    this.port?.terminate();
    this.port = null;
  }

  // ---- internals ------------------------------------------------------------------------

  /** Ask the worker (or the page's own generator) for a mask or a point set; `reply` gets the answer. */
  private ask(m: Extract<CoverRequest, { t: 'coverMask' | 'coverPoints' }>, reply: (r: CoverReply) => void): void {
    const job = ++this.serial;
    this.jobs.set(job, reply);
    this.send({ ...m, job });
  }

  private received(r: CoverReply): void {
    const reply = this.jobs.get(r.job);
    this.jobs.delete(r.job);
    if (r.message !== undefined) console.warn(`ground cover: ${r.message}`);
    reply?.(r);
  }

  /** A message to the worker, else the page's own generator. */
  private send(m: CoverRequest): void {
    if (this.port === undefined) {
      this.port = this.deps.worker?.() ?? null;
      if (this.port !== null) {
        this.port.listen((raw) => {
          const r = raw as Partial<CoverReply> | null;
          if (r?.t === 'coverMasked' || r?.t === 'coverPointed') this.received(r as CoverReply);
        });
        this.port.onError((message) => {
          console.warn(`ground cover worker: ${message}; made on the page instead`);
          this.port?.terminate();
          this.port = null;
          this.restart();
        });
      }
    }
    if (this.port !== null) {
      this.port.post(m, m.t === 'coverTile' ? [m.tile.heights.buffer as ArrayBuffer, ...[m.tile.weights, m.tile.holes, m.tile.paint].flatMap((a) => (a !== null ? [a.buffer as ArrayBuffer] : []))] : undefined);
      return;
    }
    this.local ??= new CoverGenerator();
    const local = this.local;
    if (m.t === 'coverMask') {
      const mask = local.mask(m.id, m.rule, m.tx, m.tz);
      queueMicrotask(() => this.received({ t: 'coverMasked', job: m.job, mask }));
    } else if (m.t === 'coverPoints') {
      const points: CoverPointSet | null = local.points(m.id, m.rule, m.cx, m.cz);
      queueMicrotask(() => this.received({ t: 'coverPointed', job: m.job, points }));
    } else local.apply(m);
  }

  /** The worker failed: everything it held handed to the page's own generator, and every mask and point set asked again. */
  private restart(): void {
    this.jobs.clear();
    this.level.restartSources();
    for (const [id, held] of this.meshSources) {
      this.sendMesh(id, held);
      this.gpu.invalidatePoints(id, null);
    }
    this.level.restartAsks();
  }
}

const sameFloats = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
