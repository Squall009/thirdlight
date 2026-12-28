/**
 * Ground cover drawn — the cover rules (`scatter.ts`, `cover: true`) of
 * meshes and voxel worlds, placed while the game runs and never stored.
 *
 * Every copy is placed and thinned on the GPU (`cover-gpu.ts`); this view
 * hands the sources over to it and feeds it what only the stored scatter's
 * surface code can work out, made on a worker (`cover-worker.ts`).
 *
 * Meshes carry cover rules too: a model object's faces that look up
 * (`cover-models.ts`, read once the object settles). Their triangles go to
 * the worker, which bakes their point sets per square
 * ({@link MESH_COVER_CHUNK_METRES}).
 */
import type * as THREE from 'three';

import { MESH_COVER_CHUNK_METRES, coverScatterRules, meshCoverChunks, type CoverPointSet, type ModelLodSettings, type ScatterRule } from '@thirdlight/project-model';

import type { MeshWorkerPort } from './worker-port';
import { CoverGpu, type CoverGpuDiagnostics } from './cover-gpu';
import { CoverModels, type CoverModelLike } from './cover-models';
import { CoverGenerator, type CoverReply, type CoverRequest } from './cover-worker';
import type { LodTuning } from './lod-switch';
import type { WarmDraw } from './program-warmer';
import type { CullView } from './view-cull';
import type { ModelInstance } from './visual';
import { coverSetShare, VoxelCover, type VoxelCoverStats } from './voxel-cover';

export interface CoverViewDeps {
  /** A model instance to draw a rule's copies with (null while it loads; `onReady` then; `lod`: a rule's own switch points, a template of their own). */
  template(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null;
  /** Dress a built set with the asset's materials; returns what takes them off. */
  dress?(root: THREE.Object3D, assetId: string): (() => void) | null;
  /** A draw enters or leaves the scene. */
  place(root: THREE.Object3D, shown: boolean): void;
  /** Makes the worker (null, or absent: masks and point sets are made on the page). */
  worker?: () => MeshWorkerPort | null;
  tuning?: LodTuning;
  /** Something changed (a frame should be drawn). */
  changed?(): void;
  /** An object's world matrix (false: not placed; absent: models carry no cover). */
  worldMatrix?(id: string, out: THREE.Matrix4): boolean;
  /** Build cover draws' programs ahead of their first draw (absent: built when first drawn). */
  warm?(d: WarmDraw): void;
  /** The scene the draws are drawn in (`CoverGpuDeps.scene`). */
  scene?(): THREE.Object3D | null;
}

export interface CoverViewDiagnostics {
  /** Meshes and voxel worlds with cover rules. */
  sources: number;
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

/** The suffix of an object's mesh source (its model's faces), apart from the object's own id. */
const MODEL_MESH = '|model';

export class CoverView {
  private port: MeshWorkerPort | null | undefined = undefined;
  private local: CoverGenerator | null = null;
  private serial = 0;
  private disposed = false;
  private readonly gpu: CoverGpu;
  /** Answers asked of the worker, by job: where each goes. */
  private readonly jobs = new Map<number, (r: CoverReply) => void>();
  /** The meshes with cover, by source id (object id and suffix). */
  private readonly meshSources = new Map<string, HeldMesh>();
  private readonly models: CoverModels | null;
  /** The objects the simulation hides (a mesh's cover handed over later starts hidden with its object). */
  private hiddenObjects: ReadonlySet<string> = new Set();
  /** Voxel worlds' cover: the point sets their draw batches bring, as point sources of the same path (voxel-cover.ts). */
  readonly voxels: VoxelCover;
  /** The share of each mesh's points drawn ({@link setDensity}). */
  private density = 1;

  constructor(private readonly deps: CoverViewDeps) {
    this.gpu = new CoverGpu({
      template: deps.template,
      ...(deps.dress !== undefined ? { dress: deps.dress } : {}),
      place: deps.place,
      ...(deps.tuning !== undefined ? { tuning: deps.tuning } : {}),
      ...(deps.changed !== undefined ? { changed: deps.changed } : {}),
      ...(deps.warm !== undefined ? { warm: deps.warm } : {}),
      ...(deps.scene !== undefined ? { scene: deps.scene } : {}),
      // A voxel world's sets came with its draws; the others' are baked when asked for.
      points: (id, rule, cx, cz, reply) => (this.voxels.owns(id) ? this.voxels.ask(id, cx, cz, reply) : this.ask({ t: 'coverPoints', job: 0, id, rule: rule.id, cx, cz }, (r) => reply(r.t === 'coverPointed' ? coverSetShare(r.points, this.density) : null))),
    });
    this.voxels = new VoxelCover(this.gpu);
    const worldMatrix = deps.worldMatrix;
    this.models = worldMatrix === undefined ? null : new CoverModels({ template: deps.template, worldMatrix, setMesh: (id, rules, origin, tris) => this.setMesh(`${id}${MODEL_MESH}`, id, rules, origin, tris), ...(deps.changed !== undefined ? { changed: deps.changed } : {}) });
  }

  // ---- meshes ------------------------------------------------------------------------------

  /** Object `id`'s model and its cover rules (null: it has none, or was let go). */
  setModel(id: string, model: CoverModelLike | null): void {
    this.models?.set(id, model);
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

  // ---- the sources ------------------------------------------------------------------------

  setHidden(id: string, hidden: boolean): void {
    this.gpu.setHidden(id, hidden);
  }

  /** All cover hidden (true) or drawn as each source's own flag says (a GPU measurement's `cover` ring). */
  hideAll(hidden: boolean): void {
    this.gpu.hideAll(hidden);
  }

  remove(id: string): void {
    if (this.meshSources.delete(id)) this.send({ t: 'coverDrop', id });
    this.gpu.remove(id);
  }

  ids(): string[] {
    return this.gpu.ids();
  }

  // ---- the frame ------------------------------------------------------------------------

  /**
   * The farthest each voxel world's cover reaches (`of(world)`: its draw distances' cover reach at the level drawn;
   * null: none known, each species' own distance). A species draws to the nearer of its own and its world's; a mesh's
   * cover is in no world and keeps its rules' own.
   */
  setReach(of: (world: string) => number | null): void {
    this.gpu.setReach((id) => {
      const world = this.voxels.worldOf(id);
      return world === null ? null : of(world);
    });
  }

  /**
   * The share of every source's copies that is drawn (0–1; the drawn level's ground cover): when it changes each set is
   * asked for again, and keeps drawing as it is until its thinner or fuller one arrives.
   */
  setDensity(share: number): void {
    if (share === this.density) return;
    this.density = share;
    this.voxels.setDensity(share);
    for (const id of this.meshSources.keys()) this.gpu.invalidatePoints(id, null);
  }

  /** List the GPU's patches and blocks round the view's eye (call once a frame). */
  update(view: CullView): void {
    if (this.disposed) return;
    this.models?.update();
    this.voxels.frame();
    this.gpu.update(view);
  }

  diagnostics(): CoverViewDiagnostics {
    const voxels = this.voxels.stats();
    return { sources: this.gpu.ids().length, ...(this.gpu.ids().length > 0 ? { gpu: this.gpu.diagnostics() } : {}), ...(voxels.species > 0 || voxels.received > 0 ? { voxels } : {}) };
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

  /** Ask the worker (or the page's own generator) for a point set; `reply` gets the answer. */
  private ask(m: Extract<CoverRequest, { t: 'coverPoints' }>, reply: (r: CoverReply) => void): void {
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
          if (r?.t === 'coverPointed') this.received(r as CoverReply);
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
      this.port.post(m);
      return;
    }
    this.local ??= new CoverGenerator();
    const local = this.local;
    if (m.t === 'coverPoints') {
      const points: CoverPointSet | null = local.points(m.id, m.rule, m.cx, m.cz);
      queueMicrotask(() => this.received({ t: 'coverPointed', job: m.job, points }));
    } else local.apply(m);
  }

  /** The worker failed: everything it held handed to the page's own generator, and every point set asked again. */
  private restart(): void {
    this.jobs.clear();
    for (const [id, held] of this.meshSources) {
      this.sendMesh(id, held);
      this.gpu.invalidatePoints(id, null);
    }
  }
}

const sameFloats = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
