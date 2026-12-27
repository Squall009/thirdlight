/**
 * The adapter's models: the model realization (models.ts) made when the
 * `models` option is given, the animator poses the runtime committed played
 * on the models, and the one per-frame animation step with the host's frame
 * delta clamped to the accepted range.
 *
 * Kept apart from the adapter so the model path is wired in one place.
 */
import { poseAhead, type AnimatorPose, type ResourceManager } from '@thirdlight/runtime';
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three';

import { frameTimeMs } from './frame-time';
import type { SetImpostors } from './scatter-host';

import type { SceneAdapterOptions } from './adapter-types';
import { ANIMATION_MAX_DELTA_SECONDS, type AnimationRoleView } from './animation';
import { createAnimatorPlayer, type AnimatorPlayer } from './animator-player';
import { carriedIn, carrierOf, strayOf, type Carrier } from './carried-body';
import { modelRefsOf } from './entity-refs';
import type { AdapterError } from './errors';
import type { CopyBandEnd } from './copies-gpu';
import { HangingCloth, HangingPicture, springAmountsOf, type HangingCounts, type HangingDeps } from './hanging-cloth';
import type { MaterialLibrary } from './material-library';
import { rigSkeletonOf } from './model-parts';
import { createModelsRealization, type ModelsRealization, type ModelsSettledResult } from './models';
import { PartWritesSync, type PartWritesLike } from './part-writes';
import { PoseSeen, type PoseCounts, type PoseViews } from './pose-seen';
import type { WarmDraw } from './program-warmer';
import type { RenderGraph } from './render-graph';
import type { SkinPalettes } from './skin-palettes';
import { SpringBones, type SpringView } from './spring-bones';
import type { ModelInstance } from './visual';

const _world = new THREE.Matrix4();

/** What the realization reaches in the rest of the adapter. */
export interface AdapterModelsHost {
  readonly graph: RenderGraph;
  readonly materialLibrary: MaterialLibrary | null;
  readonly resources: ResourceManager;
  /** An object's material mapping as worn now (null: none), and its graph materials' values. */
  entityMaterials(entityId: string): Readonly<Record<string, string>> | null;
  entityMaterialParams(entityId: string): ReturnType<typeof import('./entity-refs').materialParamsOf>;
  /** Where an instance set's copies end by their size now (null: no end). */
  instanceEnd(entityId: string): CopyBandEnd | null;
  /** What an instance set's end depends on, changing whenever `instanceEnd` may answer otherwise. */
  instanceEndStamp(entityId: string): number;
  /** Monotonic version covering all instance-set draw ends. */
  instanceEndVersion?(): number;
  /** Whether an entity or one above it is moved by a component of its own. */
  movesByItself(entityId: string): boolean;
  /** The scene's static shadow casters' revision instance sets cast into (null: sets cast as their marks say). */
  readonly staticShadows?: import('./shadow-casters').StaticShadowRevision | null;
  /** The page's impostors, for sets with `impostorSize` (absent: those sets keep their meshes). */
  readonly impostors?: SetImpostors;
  /** Copies dragged in place: the shadowed lamps near them draw their maps again. */
  copiesMoved(spheres: Parameters<NonNullable<Parameters<typeof createModelsRealization>[0]['copiesMoved']>>[0]): void;
  /** Painted again in place: batches and merged cells take the new paint. */
  repainted(entityId: string): void;
  /** A model's root attached to its entity's node (`hangs`: some of it swings by itself, so it never stands still for good). */
  attached(entityId: string, root: THREE.Object3D, hangs: boolean): void;
  /** What a model's shared draws (instance sets of one model) show changed. */
  sharedChanged?(root: THREE.Object3D): void;
  /** Build a draw's programs ahead of its first draw (program-warmer.ts). */
  warm?(d: WarmDraw): void;
  /** The page's time between frames, for models that arrive (absent: attached at once). */
  readonly arrivals?: { turn(): Promise<void>; between(run: () => void): boolean };
  /** The palette pool characters may be drawn instanced from (null: none). */
  readonly skinPalettes: SkinPalettes | null;
  /** The batch a mesh is drawn through now (absent: no batching). */
  readonly drawOf?: (mesh: THREE.Mesh) => THREE.Object3D | null;
  /** Who walks into cloth: those who press into the interaction field. */
  readonly pressing: HangingDeps['pressing'];
}

/** A model an animator plays: its instance, and what plays on it (null until a frame first draws it). */
interface Player {
  readonly instance: ModelInstance;
  readonly assetId: string;
  readonly root: THREE.Object3D;
  playing: Playing | null;
  /** The bone a matching motion carries its body with (null: not asked for yet). */
  carrier: Carrier | null;
}

/** An animator's player on a model, and the model's spring joints (null: its file has none, or they are off). */
interface Playing {
  readonly player: AnimatorPlayer;
  readonly springs: SpringBones | null;
}

export class AdapterModels {
  /** The realization (null: no `models` option, a config error, or disposed). */
  realization: ModelsRealization | null = null;
  /**
   * The start scenes' models have settled (the blocking assets of the first picture): the first present waits
   * for them, so it shows the whole world and its precompile covers the models' programs. The rest — instance
   * buffers, textures, clips, later scenes — stream in.
   */
  startIn = true;
  private configError: AdapterError | null = null;
  /** The animator poses the runtime committed, played on the models. */
  private readonly animatorPlayers = new Map<string, Player>();
  /** What this frame's springs read (null: spring joints are off), and how many swung in it. */
  private springView: SpringView | null = null;
  private swung = { characters: 0, joints: 0 };
  /** The parts the running game wrote on its characters, worn through the realization. */
  private readonly partWrites: PartWritesSync;
  /** The previous frame's time (ms) for the clamped role-controller delta (null: a fresh anchor). */
  private lastFrameNow: number | null = null;
  /** Which characters a frame draws, asked before their poses (null: `?poseSkip=off`, every one posed every frame). */
  private readonly seen: PoseSeen | null;
  /** The characters whose poses this frame skipped. */
  private readonly skipped = new Set<string>();
  /** What swings on models no animator plays (null: spring joints are off). */
  private readonly hanging: HangingPicture | null;
  /** Whose hierarchies this frame leaves as they are: the skipped characters', and the cloth's that hangs still. */
  readonly asBefore: Pick<ReadonlySet<string>, 'has'> = { has: (id) => this.skipped.has(id) || this.hanging?.rests(id) === true };
  /** Characters whose drawn pose is older than the runtime's (skipped since): a reader of their bones poses them first. */
  private readonly stale = new Set<string>();
  /** An object's components as the page holds them now (the frame gives it). */
  private componentsOf: ((entityId: string) => unknown) | null = null;
  /** The graph the poses go to (the last `animate`'s). */
  private graph: RenderGraph | null = null;

  /**
   * The entity nodes are made on demand (`holderFor`); the prepared ModelInstance roots attach as their
   * children. Config validation surfaces through `settled` and the structured result; the base scene keeps
   * rendering (degraded, never a throw).
   */
  constructor(private readonly opts: SceneAdapterOptions, host: AdapterModelsHost) {
    this.partWrites = new PartWritesSync(opts.partProblem ?? null);
    this.seen = opts.poseSkip === false ? null : new PoseSeen();
    this.hanging = opts.springs === false ? null : new HangingPicture(opts.cloth ?? new HangingCloth(), { graph: host.graph, pressing: host.pressing, astray: (id, out) => this.astray(id, out) });
    if (opts.models === undefined) return;
    // Structural reads over the (deep-frozen, runtime-validated) snapshot — never re-validated.
    const { models: modelEntities, pieces: modelPieces, lods: modelLods, parts: modelParts, animations: modelAnimationEntities, instances: instanceEntities, paints: modelPaint } = modelRefsOf(opts.snapshot.scene.entities);
    const graph = host.graph;
    const result = createModelsRealization({
      schemaVersion: opts.snapshot.scene.schemaVersion,
      models: opts.models,
      loader: opts.modelsLoader,
      modelEntities,
      modelAnimationEntities,
      instanceEntities,
      modelPaint,
      vertexPaint: opts.vertexPaint !== false,
      modelPieces,
      modelLods,
      modelParts,
      materialLibrary: host.materialLibrary,
      resources: host.resources,
      entityMaterials: (entityId: string) => host.entityMaterials(entityId),
      entityMaterialParams: (entityId: string) => host.entityMaterialParams(entityId),
      ...(opts.snapshot.scenes !== undefined ? { allowAbsent: true } : {}),
      holderFor: (entityId: string) => graph.nodeFor(entityId) ?? null,
      viewFor: (entityId) => this.viewFor(entityId),
      lodTuning: graph.lodTuning,
      copiesMoved: (spheres) => host.copiesMoved(spheres),
      instanceEnd: (entityId) => host.instanceEnd(entityId),
      instanceEndStamp: (entityId) => host.instanceEndStamp(entityId),
      ...(host.instanceEndVersion !== undefined ? { instanceEndVersion: () => host.instanceEndVersion!() } : {}),
      tracksMoves: true,
      movesByItself: (entityId) => host.movesByItself(entityId),
      staticShadows: host.staticShadows ?? null,
      ...(host.impostors !== undefined ? { impostors: host.impostors } : {}),
      onRepainted: (entityId: string) => host.repainted(entityId),
      onAttached: (entityId: string, root: THREE.Object3D) => {
        this.animatorPlayers.get(entityId)?.playing?.player.remeshed();
        // (What it puts on later hangs below the model itself.)
        if (root.parent === graph.node(entityId)) this.hanging?.attached(entityId, root);
        host.attached(entityId, root, this.hanging?.has(entityId) === true);
      },
      onDetached: (entityId: string) => this.hanging?.detached(entityId),
      // A model's shared draws are a loose object of the scene (no entity of their own).
      ...(opts.shareRows !== false ? { placeShared: (root: THREE.Object3D, shown: boolean) => (shown ? graph.listStatic(root) : graph.unlistStatic(root)) } : {}),
      sharedChanged: (root: THREE.Object3D) => host.sharedChanged?.(root),
      parkShared: (mesh: THREE.Object3D, on: boolean) => graph.park(mesh, on),
      ...(host.warm !== undefined ? { warmShared: (d: WarmDraw) => host.warm!(d) } : {}),
      skinPalettes: host.skinPalettes,
      budgetedSetAttach: true,
      ...(host.arrivals !== undefined ? { arrivals: host.arrivals } : {}),
      ...(host.drawOf !== undefined ? { drawOf: host.drawOf } : {}),
      draws: (mesh) => graph.draws(mesh),
    });
    if (result.ok === true) {
      const realization = result.realization;
      this.realization = realization;
      this.graph = graph;
      graph.onEntityMoved((id) => {
        this.realization?.notifyMoved?.(id);
        this.hanging?.moved(id);
      });
      this.startIn = false;
      void realization.settled().then(() => {
        this.startIn = true;
      });
    } else {
      this.configError = result.error;
    }
  }

  /** Where the view's eye is this frame: the instance sets loaded by tile follow it. */
  focusSets(eye: THREE.Vector3): void {
    this.realization?.focusSets?.(eye.x, eye.y, eye.z, typeof performance !== 'undefined' ? performance.now() : 0);
  }

  /** Whether instance sets whose models arrived are still to be attached. */
  get setsWait(): boolean {
    return (this.realization?.pendingSetCount?.() ?? 0) > 0;
  }

  /** Instance sets whose models arrived are attached: all of them before the first picture, or as frames have time for it (`goesOn`: a picture does, which none may hold up). */
  attachSets(goesOn: boolean): void {
    const r = this.realization;
    if ((r?.pendingSetCount?.() ?? 0) === 0) return;
    const slice = goesOn ? frameArbiter.grant('instanceAttach') : Infinity;
    if (slice <= 0) return;
    const t0 = performance.now();
    r!.drainPendingSets!(slice);
    if (goesOn) frameArbiter.took('instanceAttach', performance.now() - t0);
  }

  /** The parts the runtime's written slots name, put on (once a frame, before the draw). */
  syncParts(writes: PartWritesLike | undefined, components: (entityId: string) => unknown): void {
    this.componentsOf = components;
    if (this.realization !== null) this.partWrites.update(writes, components, this.realization);
  }

  /**
   * No game session drives the roles (the idle/run/airborne profile of an older project): every animated entity
   * gets the constant neutral motion at the runtime's step, so the accepted pure selector yields `idle` — no
   * blending, no run/airborne. The selector reads no runtime internals.
   */
  private viewFor(entityId: string): AnimationRoleView | null {
    void entityId;
    let stepIndex = 0;
    try {
      const d = this.opts.runtime.getDiagnostics?.();
      if (d?.ok === true && Number.isFinite(d.diagnostics.stepIndex)) stepIndex = Math.trunc(d.diagnostics.stepIndex);
    } catch {
      return null;
    }
    return { stepIndex, playerMotion: { speed: 0, grounded: true } };
  }

  /**
   * One host-driven update per rendered frame, after the transform sync and before the render: every live role
   * controller advanced once with the real frame delta clamped to [0, ANIMATION_MAX_DELTA_SECONDS] (the first
   * frame after mount or a suspend/resume is a fresh anchor: no fast-forward), then the animator poses, then what hangs.
   * The controllers install no rAF, no timer, no mixer listener — there is no second loop.
   */
  animate(graph: RenderGraph, views: PoseViews | null = null, springs: SpringView | null = null): void {
    this.springView = springs;
    this.swung = { characters: 0, joints: 0 };
    this.skipped.clear();
    const realization = this.realization;
    if (realization === null) return;
    this.graph = graph;
    let delta = 0;
    const now = frameTimeMs();
    if (this.lastFrameNow !== null) delta = (now - this.lastFrameNow) / 1000;
    this.lastFrameNow = now;
    if (!Number.isFinite(delta) || delta < 0) delta = 0;
    if (delta > ANIMATION_MAX_DELTA_SECONDS) delta = ANIMATION_MAX_DELTA_SECONDS;
    // The role controllers integrate time: they step every frame, seen or not.
    realization.update(delta);
    const { drawnSeconds, isPaused } = this.opts.runtime;
    if (drawnSeconds !== undefined) this.hanging?.begin(isPaused === true);
    this.seen?.begin(views, graph, drawnSeconds ?? now / 1000);
    this.applyAnimatorPoses(realization, graph, views === null ? null : this.seen);
    this.seen?.end();
    // (Without a running game nothing swings: a model being placed hangs as it was made.)
    this.hanging?.swing(drawnSeconds === undefined ? null : springs, views);
  }

  private posesNow(): ReadonlyMap<string, AnimatorPose> | undefined {
    return (this.opts.runtime as { animatorPoses?: () => ReadonlyMap<string, AnimatorPose> }).animatorPoses?.();
  }

  /** How far over the ground the character of an object is drawn from where the object stands (m, in the world), into `out`. */
  private astray(id: string, out: THREE.Vector3): void {
    out.set(0, 0, 0);
    const { graph } = this;
    const poses = this.posesNow();
    if (graph === null || poses === undefined) return;
    // (A player's model hangs below what is moved.)
    const who = poses.has(id) ? id : graph.subtreeNodes(id).find((n) => poses.has(n.entityId))?.entityId;
    if (who === undefined) return;
    const rec = this.animatorPlayers.get(who), now = carriedIn(poses.get(who)!);
    if (rec === undefined || now === null || !graph.worldMatrixOf(who, _world)) return;
    if (rec.carrier?.node !== now.node) rec.carrier = carrierOf(rec.root, now.node);
    strayOf(rec.carrier, now.translation, _world, out);
  }

  private applyAnimatorPoses(realization: ModelsRealization, graph: RenderGraph, seen: PoseSeen | null): void {
    const poses = this.posesNow();
    if (poses === undefined) return;
    for (const [id, rec] of this.animatorPlayers) {
      const now = realization.instanceOf(id);
      if (!poses.has(id) || now === null || now.instance !== rec.instance) {
        this.endPlaying(id, rec, graph);
        this.animatorPlayers.delete(id);
        this.stale.delete(id);
        this.seen?.forget(id);
      }
    }
    for (const [id, pose] of poses) {
      let rec = this.animatorPlayers.get(id);
      if (rec === undefined) {
        const found = realization.instanceOf(id);
        if (found === null) continue;
        this.animatorPlayers.set(id, (rec = { instance: found.instance, assetId: found.assetId, root: found.instance.root, playing: null, carrier: null }));
        this.hanging?.detached(id);
      }
      const node = graph.node(id);
      if (seen !== null && node !== undefined && !seen.wanted(id, node, rec.root, graph.isHidden(id))) {
        this.skipped.add(id);
        this.stale.add(id);
        continue;
      }
      this.pose(id, rec, pose, graph, node === undefined);
      this.stale.delete(id);
      if (node !== undefined) this.seen?.posedNow(id, node, rec.root, rec.playing?.player.waits !== true);
    }
  }

  /** What plays on a character, made when it is first posed: of a crowd, those a frame never draws cost nothing. */
  private playingOn(id: string, rec: Player): Playing {
    if (rec.playing !== null) return rec.playing;
    // The springs first: they read the joints at rest, before any clip.
    const springs = this.opts.springs === false ? null : SpringBones.of(rec.root);
    const player = createAnimatorPlayer(rec.root, rec.instance.animationClips(), rec.assetId, {
      // Clips of an animation-only asset marked "clips for" this model's asset.
      clipsOf: (clipAssetId) => this.realization?.clipsOf(clipAssetId, rec.assetId, id) ?? null,
      direct: true,
      skeleton: rigSkeletonOf(rec.instance.glbRoot)?.skeleton ?? null,
      ...(springs !== null ? { handed: springs.bones() } : {}),
    });
    if (springs !== null) player.read(springs.reads());
    this.hanging?.worn(springs, true);
    return (rec.playing = { player, springs });
  }

  private endPlaying(id: string, rec: Player, graph: RenderGraph | null): void {
    this.hanging?.worn(rec.playing?.springs ?? null, false);
    rec.playing?.player.dispose();
    rec.playing = null;
    graph?.setPoser(id, null);
  }

  /** The clips' pose, then what swings on it. */
  private pose(id: string, rec: Player, pose: AnimatorPose, graph: RenderGraph, compose: boolean): void {
    // Poses for an object taken in as static (its animator came later): posed from now on, not baked. Its player binds
    // to the nodes as they hang then.
    graph.ensureAnimated(id);
    const { player, springs } = this.playingOn(id, rec);
    graph.setPoser(id, player);
    springs?.restore();
    // Far from everybody who plays the runtime makes a pose now and then: it is played on to the moment this frame draws.
    const now = this.opts.runtime.drawnSeconds;
    player.apply(pose.since === undefined || now === undefined ? pose : poseAhead(pose, now - pose.since), compose);
    if (springs === null || this.springView === null) return;
    // They swing from where the clips put the bones.
    player.place();
    if (!springs.frame(this.springView, springAmountsOf(this.componentsOf?.(id)), this.hanging?.near(id, springs))) return;
    this.swung.characters += 1;
    this.swung.joints += springs.joints;
    if (!compose) return;
    player.place();
    rec.root.updateMatrixWorld(true);
  }

  /** The characters whose spring joints swung this frame, and their joints. */
  springCounts(): { readonly characters: number; readonly joints: number } {
    return this.swung;
  }

  /** The hanging cloth of this picture (null: spring joints are off). */
  hangingCounts(): HangingCounts | null {
    return this.hanging?.counts() ?? null;
  }

  /** This frame's pose counts (null: skipping is off). */
  poseCounts(): PoseCounts | null {
    return this.seen?.counts() ?? null;
  }

  /**
   * Pose a character whose pose a frame skipped from the runtime's newest pose, and compose its hierarchy (a reader
   * of its bones asks: what it reads is what a frame that drew it would show). Nothing for one posed this frame.
   */
  poseNow(entityId: string): void {
    if (!this.stale.has(entityId)) return;
    const rec = this.animatorPlayers.get(entityId);
    const pose = this.posesNow()?.get(entityId);
    const graph = this.graph;
    if (rec === undefined || pose === undefined || graph === null) return;
    this.pose(entityId, rec, pose, graph, false);
    graph.poseEntity(entityId);
    this.stale.delete(entityId);
    this.skipped.delete(entityId);
    const node = graph.node(entityId);
    if (node !== undefined) this.seen?.posedNow(entityId, node, rec.root, rec.playing?.player.waits !== true);
  }

  /** The poses an animator gave a model's named nodes (null: it has no animator player); a skipped pose is set first. */
  nodePoses(entityId: string, names: Parameters<AnimatorPlayer['nodePoses']>[0]): ReturnType<AnimatorPlayer['nodePoses']> | null {
    this.poseNow(entityId);
    return this.animatorPlayers.get(entityId)?.playing?.player.nodePoses(names) ?? null;
  }

  /**
   * The settle surface: a config-invalid block resolves the structured failure; a realized block resolves when
   * every prepare has settled. Never rejects.
   */
  settled(): Promise<ModelsSettledResult> {
    if (this.realization !== null) return this.realization.settled();
    if (this.configError !== null) return Promise.resolve({ ok: false as const, code: this.configError.code, message: this.configError.message });
    // `models` present but no realization or config error (disposed before the realization attached).
    return Promise.resolve({ ok: false as const, code: 'adapter_disposed', message: 'the adapter carries no live model realization' });
  }

  disposePlayers(): void {
    for (const [id, rec] of this.animatorPlayers) this.endPlaying(id, rec, this.graph);
    this.animatorPlayers.clear();
    this.hanging?.dispose();
  }

  /**
   * Cancel every in-flight prepare, dispose the attached instances (cloned materials + controllers + instances)
   * and the store (a late completion is discarded and released, never applied).
   */
  dispose(): void {
    if (this.realization === null) return;
    this.graph?.onEntityMoved(null);
    try {
      this.realization.dispose();
    } catch {
      /* best effort */
    }
    this.realization = null;
    this.lastFrameNow = null;
  }
}
