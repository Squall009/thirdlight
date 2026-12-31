/**
 * Three.js scene adapter (runtime.md frame ordering, adapter diagnostics
 * and environment; the dependencies.md surface row:
 * `createSceneAdapter(canvas, opts) → SceneAdapter { renderFrame,
 * captureScreenshot(maxWidth), diagnostics, dispose }`, `ERROR_CODES`).
 *
 * The adapter owns ALL Object3D/material/renderer lifetimes for the
 * scene graph: box primitives (unit-geometry scaled by `size`, simple
 * Lambert material from `material.color`), the view's perspective camera
 * (posed by the runtime's camera brain: the engine owns the view), and a fixed
 * component→Object3D table (no registration API — out of scope per
 * dependencies.md). One renderer path: three's WebGPURenderer from the renderer
 * factory — WebGPU where it starts, else its WebGL 2 backend (the SELECTED
 * backend is reported in diagnostics).
 *
 * Frame ordering (normative): the RUNTIME owns the single
 * frame driver; `renderFrame` runs as the runtime's `onFrame` — after
 * the step update it reads `getInterpolatedState()`, copies the values
 * into Object3Ds, and renders. The adapter never installs its own
 * animation loop (one loop owner = the runtime).
 *
 * `createSceneAdapter` never throws: renderer creation is deferred
 * to the first `renderFrame`; in non-browser environments the structured
 * `render_unsupported`/`canvas_invalid` results and the
 * `renderBackend: null` diagnostics value are reported (the absent
 * backend), never a throw.
 *
 * This is the composition root: each subsystem has its own module
 * (adapter-*.ts) and is made here in the order the scene depends on.
 */
import { buildPacerOf, type BuildPacer } from './build-pacer';
import * as THREE from 'three';
import { resolveVoxelWorld, type QualityLevelConfig, type VoxelWorldComponent } from '@thirdlight/project-model';
import { frameArbiter, pageFlagOn } from '@thirdlight/shared';
import { createResourceManager, type ResourceManager } from '@thirdlight/runtime';

import { AdapterEffects } from './adapter-effects';
import { AdapterEntities, type EntityDoc } from './adapter-entities';
import { AdapterEnvironment } from './adapter-environment';
import { AdapterFrame } from './adapter-frame';
import { createAdapterLevel } from './adapter-level';
import { AdapterMaterials } from './adapter-materials';
import { AdapterModels } from './adapter-models';
import type { AdapterParts, AdapterState } from './adapter-parts';
import { AdapterRenderer } from './adapter-renderer';
import type { CanvasFitHost, CanvasLike } from './canvas-fit';
import { AdapterScenes } from './adapter-scenes';
import { AdapterSprites } from './adapter-sprites';
import { createAdapterSurface } from './adapter-surface';
import { createAtRest } from './at-rest';
import { createAutoBatcher, markBatchable, unitBoxGeometry } from './batching';
import type { PoolDeviceLimits } from './occlusion-instances-rule';
import { SkinPalettes } from './skin-palettes';
import { AdapterClusters } from './cluster-frame';
import { attachDecalPrograms, awaitedWarmDraw, DecalPrograms } from './decal-programs';
import { attachFirstDraws, FirstDraws } from './first-draws';
import { compileIntoTarget, type Precompile } from './environment-nodes';
import { chainMovesByItself, materialParamsOf } from './entity-refs';
import { applyEntityRenderFlags } from './entity-render-flags';
import { createGpuTiming } from './gpu-timing';
import { GpuLoad } from './gpu-headroom';
import { drawOwner, IsolationView } from './isolation-view';
import { LeftOutView } from './left-out-view';
import { addBoxLightmapUv, createLightmapSet, type LightingBakeLike, type LightmapSet } from './lightmaps';
import { sceneTurns } from './lighting-turns';
import { createSceneLights } from './lights-shadows';
import { LOD_TUNING_KEY } from './lod-switch';
import { OcclusionCuller } from './occlusion';
import { OCCLUSION_ORACLE_KEY, runOcclusionOracle, type OracleOptions } from './occlusion-oracle';
import { TextureRoom } from './texture-room';
import { TEXTURE_UNIT_PROBLEM_KEY } from './texture-unit-guard';
import { PrecompileGate } from './precompile-gate';
import { rebuildPrograms } from './quality-programs';
import { kindBatchWarm, warmSetShadowsFromUrl, warmShownModels } from './program-warmer';
import { colourWriteMissed } from './surface-cache-read';
import { NextPicture } from './next-picture';
import { UnseenScene } from './unseen-scene';
import { listenBuildReleased, pinBuilds } from './node-builds';
import { HeldObjects } from './held-objects';
import { INSTANCE_SET_KEY } from './instancing';
import { ProgramsAfterReady } from './programs-after-ready';
import { createProbeLightingHost } from './probe-grids';
import { PageMemory, pageMemoryOptions } from './page-memory-machine';
import { createQualityControl, deviceGpuInfoOf } from './quality-control';
import { createAdapterSurfaceCache, markStaticModelRead, surfaceCacheBytes } from './adapter-surface-cache';
import { AdapterSurfaceLight } from './adapter-surface-light';
import { SURFACE_CACHE_KEY } from './surface-cache-host';
import { createRenderControl } from './render-control';
import { RenderGraph } from './render-graph';
import { pageSearch, type AnyRenderer } from './renderer-factory';
import { PROBES_URL_PARAM } from './probe-lighting';
import { createScenePreparations } from './scene-preparation';
import { NO_HIDDEN } from './pictures-hidden';
import { ScenePicture, ScenePictures, type PictureRuntime } from './scene-picture';
import { attachSceneShadows, isStaticCaster, StaticShadowRevision } from './shadow-casters';
import { markStatic, staticScopeOf } from './static-merge';
import { textureHolds } from './texture-holds';
import { drawTransparentInRuns } from './transparent-runs';
import { ViewCuller } from './view-cull';
import { drawEndBand } from './voxel-plants-draw';
import { createBrowserMeshWorker } from './worker-port';
import { isGpuCopySetGroup, type CopyBandEnd } from './copies-gpu';
import type { SceneAdapter, SceneAdapterOptions } from './adapter-types';

export type { ScreenshotResult } from './capture';
export { PRECOMPILE_STALL_MS, PRECOMPILE_WAIT_MS, QUALITY_HOLD_MS, type FrameDrawnInfo, type SceneAdapter, type SceneAdapterDiagnostics, type SceneAdapterOptions } from './adapter-types';

/** A fluid stage for the post stack: while its views draw something for it (`expected`: or may come to; it rests until then). */
function stageOf<S>(of: { readonly included: boolean; readonly expected: boolean; stage(): S } | undefined, expected?: boolean): S | null {
  return of !== undefined && (of.included || (expected === true && of.expected)) ? of.stage() : null;
}

/** Each voxel world object's end band at the level last asked (an instance set asks when its scene's worlds or the level changed). */
const setEnds = new WeakMap<VoxelWorldComponent, { readonly level: QualityLevelConfig | null; readonly band: CopyBandEnd }>();

/** Where a world's instance sets end by their size at `level` (the large plants' band). */
function setEndOf(c: VoxelWorldComponent, level: QualityLevelConfig | null): CopyBandEnd {
  const kept = setEnds.get(c);
  if (kept !== undefined && kept.level === level) return kept.band;
  const band = drawEndBand(resolveVoxelWorld(c, level).draw);
  setEnds.set(c, { level, band });
  return band;
}

export function createSceneAdapter(canvas: unknown, opts: SceneAdapterOptions): SceneAdapter {
  const scene = new THREE.Scene();
  /**
   * What this adapter loads from assets is held in the page's resource
   * manager (the page settles it after each frame); without one, the
   * adapter's own, settled after each change.
   */
  const resources: ResourceManager = opts.resources ?? createResourceManager({ schedule: (run) => queueMicrotask(run) });
  if (opts.background !== undefined) scene.background = new THREE.Color(opts.background);
  const state: AdapterState = { disposed: false, lightmaps: null, camera: null, hiddenIds: NO_HIDDEN };
  // Project materials (shared by boxes, models and instance sets), node materials, decals.
  const materials = new AdapterMaterials(scene, resources, opts, () => state.lightmaps);
  const materialLibrary = materials.library;
  /** The documents of every realized entity (the loaded scenes). */
  const entityDocs = new Map<string, EntityDoc>();
  /** Lightmaps of the baked static objects; the lights a bake holds are not realtime (an editing host replaces the bakes). */
  const lightmapSetOf = (bakes: Readonly<Record<string, LightingBakeLike>> | null): LightmapSet | null =>
    opts.lighting !== undefined && bakes !== null && Object.keys(bakes).length > 0
      ? createLightmapSet(bakes, textureHolds(resources, opts.lighting.loadTexture), (ids) =>
          ids.some((id) => {
            const t = (entityDocs.get(id)?.components as { light?: { type?: string } } | undefined)?.light?.type;
            return t === 'ambient' || t === 'hemisphere';
          }),
          // Its meshes wear lightmapped copies now: they leave their groups.
          (root) => batcher?.touch(root),
        )
      : null;
  state.lightmaps = lightmapSetOf(opts.lighting?.bakes ?? null);
  /** The loaded scenes' baked probe tiles (they follow the realized scenes) and the probe light every material samples; `?probes=off` (a diagnostic comparison) reads none of their files. */
  const probes = createProbeLightingHost(scene, resources, pageFlagOn(pageSearch(), PROBES_URL_PARAM) ? opts.lighting?.loadBytes : undefined, { onChange: () => opts.onChange?.(), ...(opts.lighting?.onProblem !== undefined ? { onProblem: opts.lighting.onProblem } : {}) });
  probes.setBakes(opts.lighting?.bakes ?? null);
  /** The look drawn and the environment renderer (made with the renderer). */
  const environment = new AdapterEnvironment(scene, resources, opts, { lights: () => lights, lightmaps: () => state.lightmaps, materials: materialLibrary });
  const clockStart = typeof performance !== 'undefined' ? performance.now() : 0;
  /**
   * The entities' world matrices, and the scene as a flat list of drawables
   * (render-graph.ts): an entity that shows something has a node outside the
   * scene that holds what it shows; one that shows nothing has no Object3D.
   */
  const graph = new RenderGraph(scene, (entityId) => {
    const c = entityDocs.get(entityId)?.components as { animator?: unknown; modelAnimation?: unknown; sprite?: unknown } | undefined;
    // An animator that plays a sprite's pictures poses nothing.
    return (c?.animator !== undefined && c.sprite === undefined) || c?.modelAnimation !== undefined;
  });
  if (opts.lod !== undefined) graph.lodTuning.set(opts.lod);
  // Tools reading the scene (the perf harness) find the frame's LOD switches with it.
  scene.userData[LOD_TUNING_KEY] = graph.lodTuning;
  // The perf harness measures how much of the view's drawn work no pixel shows (occlusion-oracle.ts).
  scene.userData[OCCLUSION_ORACLE_KEY] = (renderer: Parameters<typeof runOcclusionOracle>[0], camera: THREE.Camera, options?: OracleOptions) => runOcclusionOracle(renderer, scene, camera, options);
  // A material past the GPU's texture units drawn in this scene is the host's problem to show (texture-unit-guard.ts).
  if (opts.textureUnitProblem !== undefined) scene.userData[TEXTURE_UNIT_PROBLEM_KEY] = opts.textureUnitProblem;
  // The values scripts set go on one object's own meshes (its child objects have nodes of their own).
  materials.trackRuntime((entityId) => {
    const out: THREE.Object3D[] = [];
    graph.node(entityId)?.traverse((o) => void ((o as THREE.Mesh).isMesh === true && out.push(o)));
    return out;
  });
  const effects = new AdapterEffects(scene, resources, opts, materialLibrary, (d) => level.warmer.add(d));
  const gpuTiming = createGpuTiming();
  const gpuLoad = new GpuLoad(scene, () => environment.renderer?.drawsStack() === true);
  // AO kind, render scale and dynamic resolution, applied to the environment renderer.
  const renderControl = createRenderControl(opts.render);
  // Where the view starts (the runtime's camera brain resolved it before the first frame; the shots move it from there).
  const startView: [number, number, number] = [0, 0, 0];
  (opts.runtime as { readCameraView?: (p: number[], r: number[]) => unknown }).readCameraView?.(startView, [0, 0, 0, 1]);
  /** What the cached static shadow map shows changed (null: every caster drawn into one map every frame). */
  const staticShadows = opts.shadowCache === false ? null : new StaticShadowRevision();
  const staticSets = opts.staticSets !== false && staticShadows !== null;
  const staticChanged = staticShadows === null ? null : (where: Parameters<StaticShadowRevision['touched']>[0] | null) => (where === null ? staticShadows.bump() : staticShadows.touched(where));
  graph.onStaticChange(staticShadows === null ? null : (where, level) => (level ? staticShadows.levelled(where!) : staticChanged!(where)));
  // Draws under the scene outside the graph (voxel worlds) report their static casters' changes and the ground here.
  attachSceneShadows(scene, { revision: staticShadows, ground: null });
  const unseen = new UnseenScene();
  // What is on the screen when the scene's lights change keeps the programs it has until the new ones are there.
  const turns = sceneTurns({ scene, unseen: () => unseen.on, gate: () => precompile, warmer: () => level.warmer, camera: () => state.camera, drawAgain: () => opts.onChange?.() });
  const nextPicture = new NextPicture({
    turns,
    build: (groups, done) => precompile.wantBackground(groups, done, 'ahead', true),
    besides: () => level.warmer.representatives(),
    landed: () => precompile.turned(),
    drawAgain: () => opts.onChange?.(),
  });
  /** The loaded scenes' lights and the key light's shadow (lights-shadows.ts): a point or spot light hangs on its entity's node; the scene has one of each other kind. */
  const lights = createSceneLights({
    scene, staticShadows, turns, resources,
    ...(opts.staticShift !== undefined ? { staticShift: opts.staticShift } : {}),
    loadCookie: opts.lights?.loadTexture ?? opts.materials?.loadTexture ?? opts.environment?.loadTexture ?? null,
    bakedLight: (id) => state.lightmaps?.isBakedLight(id) === true,
    place: (id, light) => graph.nodeFor(id)?.add(light),
    shadingChanged: () => {
      precompile.turned();
      opts.onChange?.();
    },
    tagBits: environment.look.tagBits,
  });
  /** The unit box every box is drawn through when batched. */
  const unitBox = unitBoxGeometry(addBoxLightmapUv);
  /** What batches, instance-set chunks and merged cells draw is culled inside against the frame's camera. */
  const viewCull = new ViewCuller();
  /** Repeated objects drawn instanced (absent when the option turns it off). */
  /** A skinned batch's program is its own (the pool's skinning), and so is a batch of sprites': built ahead of its first draw, once a program key. */
  const warmed = (warm: ReturnType<typeof kindBatchWarm>) => (mesh: THREE.Mesh): void => level.warmer.add(warm(mesh));
  const [skinnedMade, spritesMade] = [warmed(kindBatchWarm('skinned-batch', new Set())), warmed(kindBatchWarm('sprites', new Set()))];
  const batcher = opts.batching === false ? null : createAutoBatcher(scene, { merging: opts.merging ?? 'load', viewCull, park: (o, on, sideBySide) => graph.park(o, on, sideBySide), drawOwner: (m) => drawOwner(m, (o) => surface.entityOf?.(o) ?? null), skinnedMade, spritesMade, follower: drawTransparentInRuns(scene), ...(staticChanged !== null ? { staticChanged, staticApart: () => staticShadows?.staticApart(), changedInPlace: (o) => level.movers.changedInPlace(o) } : {}) });
  /** The bone palettes characters' parts are drawn instanced from (the device's limits read when the first character comes). */
  const skinPalettes = batcher === null || opts.skinBatching === false ? null : new SkinPalettes(() => (renderer.current() as { backend?: { device?: { limits?: PoolDeviceLimits } | null } } | null)?.backend?.device?.limits);
  // A scene dump (the perf harness's plain page) reads the parked drawables with the scene.
  scene.userData['tlParked'] = graph.parkedObjects().all;
  // The world matrices are brought up to date right before every render (the batcher's update, else the frame,
  // so the view culls with them): the renderer's own pass is left out.
  scene.matrixWorldAutoUpdate = false;
  const regroupEntity = (id: string): void => {
    const node = batcher === null ? undefined : graph.node(id);
    if (node !== undefined) batcher!.touch(node);
  };
  // An editor's edit mode drawing only the objects it edits.
  const isolation = new IsolationView({ scene, entityOf: (o) => surface.entityOf?.(o) ?? null, node: (id) => graph.node(id), regroup: (o) => batcher?.touch(o), shadowsChanged: () => staticShadows?.bump() });
  const leftOut = new LeftOutView({ nodes: (id) => graph.subtreeNodes(id), regroup: (o) => batcher?.touch(o) });
  const held = new HeldObjects({ ids: () => entities.heldIds, nodes: (id) => graph.subtreeNodes(id), world: graph.world, update: () => graph.update(), regroup: (o) => batcher?.touch(o), shadowsChanged: () => staticShadows?.bump() });
  // Redefined project materials: block chunks' UVs follow, then the meshes wearing them are grouped again.
  materials.listenReassigned(batcher === null ? null : (root) => batcher.touch(root));
  const level = createAdapterLevel({
    opts, scene, resources, canvas, graph, materialLibrary, effectiveMaterials: materials.effective, components: (id) => entityDocs.get(id)?.components,
    realization: () => models.realization, lightmaps: () => state.lightmaps, staticShadows, batcher, viewCull, renderer: () => renderer.current(), lights,
    qualityLevel: () => qualityControl.level(),
    machine: () => qualityControl.memory.machine(),
    precompile: () => precompile, startModelsIn: () => models.startIn, interactors: () => entities.interactorsNow(), interactorWrites: () => entities.interactorOverrides,
    view: (slot) => pictures.shown.find((q) => q.slot === slot)?.view ?? null,
  });
  // An object a decal comes to reach keeps its own program until the one with decals is built.
  const buildAwaited = (kind: 'decals' | 'first-draw') => (object: THREE.Object3D, done: (tried: boolean) => void): void => {
    level.warmer.add(awaitedWarmDraw(kind, object, (tried) => {
      done(tried);
      opts.onChange?.();
    }));
    opts.onChange?.();
  };
  attachDecalPrograms(scene, new DecalPrograms(buildAwaited('decals'), undefined, () => !precompile.goesOn()));
  // What is drawn for the first time waits for its program, out of the picture (or its members drawn for it).
  attachFirstDraws(scene, new FirstDraws(buildAwaited('first-draw'), undefined, turns, colourWriteMissed));
  effects.connectInteractors(level.interactors);
  const sprites = opts.sprites === undefined ? null : new AdapterSprites({
    option: opts.sprites, resources, nodeFor: (id) => graph.nodeFor(id), regroup: (o) => batcher?.touch(o), whole: (t) => opts.textureStreamer?.pin(t), changed: () => opts.onChange?.(), now: () => performance.now(),
    // The lamps hear of what never moves with the sun's kept map, and of the rest with what moves.
    shadowChanged: (mesh, { center: c, radius }) => (staticChanged !== null && isStaticCaster(mesh) ? staticChanged(mesh) : level.movers.noteMoved([c.x, c.y, c.z, radius])),
  });
  graph.onEntityMoved('after', (id) => materials.projectors?.moved(id));
  const atRest = createAtRest(batcher !== null && (opts.merging ?? 'load') === 'load', graph, {
    docOf: (id) => entityDocs.get(id), leaves: (mesh) => staticChanged?.(mesh), stirred: (id, root) => (regroupEntity(id), level.movers.castsNow(root)),
  });
  const entities = new AdapterEntities(entityDocs, {
    atRest, graph, lights, splines: level.splines, cover: level.scatter.drawn ? level.scatter.cover : null, clipped: level.clipped, voxelDecals: level.voxelDecals, effects, sprites, materials,
    lightmaps: () => state.lightmaps, realization: () => models.realization, unitBox, vertexPaint: opts.vertexPaint !== false,
  });
  // A stamped model coming, going or near its end is drawn by its fade copies (beside the scene's listed drawables).
  entities.partFades.attachTo(scene);
  graph.setFader(entities.partFades);
  // Each subtree an entity shows (a model arriving: every LOD level and cut part with it) has its programs built ahead.
  // An instance set loaded by tile arrives warmed in the background (asked of the models once they exist).
  const tiledSet: { of: (id: string) => boolean } = { of: () => false };
  warmShownModels(graph, level.warmer, (id) => entities.stampCut.isCandidate(id), (id) => tiledSet.of(id));
  {
    // The start scenes' entities, each with its scene (the snapshot's own scene when the runtime has no scene set).
    const sceneOf = new Map<string, string>();
    for (const b of opts.runtime.sceneSet?.()?.batches ?? []) for (const e of b.entities) sceneOf.set((e as { id: string }).id, b.sceneId);
    const own = (opts.snapshot.scene as { sceneId?: string }).sceneId ?? null;
    for (const e of opts.snapshot.scene.entities) entities.realize(e, sceneOf.get(e.id) ?? own);
  }
  materials.createSwaps({
    components: (id) => entityDocs.get(id)?.components,
    disposed: () => state.disposed,
    assetMaterials: (assetId) => (assetId === undefined ? undefined : opts.models?.assets.find((a) => a.assetId === assetId)?.materials),
    restyleView: (entityId, c) => {
      // A spline's object: its view's meshes wear it (no entity node of their own).
      if ((c as { spline?: unknown }).spline !== undefined) level.splines.restyle(entityId);
      else return false;
      return true;
    },
    node: (id) => graph.node(id),
    lightmaps: () => state.lightmaps,
    reapplyModel: (id) => models.realization?.reapplyMaterials(id) ?? null,
    regroup: regroupEntity,
  }, opts.materials?.textureRefs);
  let unlistenBuildReleased: (() => void) | null = null;
  // The renderer, made on the first frame (WebGPURenderer initialises asynchronously; set up once ready).
  const canvasFit: CanvasFitHost = { pixelRatioCap: () => qualityControl.pixelRatioCap(), sharpPixels: () => renderControl.sharpPixels() };
  const renderer: AdapterRenderer = new AdapterRenderer(canvas as CanvasLike | null, opts, {
    ...canvasFit,
    dropRendererState: () => {
      unlistenBuildReleased?.();
      unlistenBuildReleased = null;
      environment.drop();
    },
    adopted: (r, api) => {
      unlistenBuildReleased?.();
      unlistenBuildReleased = listenBuildReleased(r as unknown as object, (o) => level.warmer.forgetObject(o));
      // The effect executors follow the renderer (compute on WebGPU, the CPU on WebGL 2).
      effects.player?.setRenderer(r, api);
      lights.rendererReplaced();
      // A new renderer (a lost device) builds its programs ahead of its first present too.
      precompile.restart();
      // The device's tier picks the quality level when nobody chose one.
      qualityControl.setDevice(deviceGpuInfoOf(r, api));
    },
  });
  const pictures = new ScenePictures(new ScenePicture(renderer.fit, () => opts.runtime as unknown as PictureRuntime));
  state.camera = pictures.first.camera;
  state.camera.position.set(startView[0], startView[1], startView[2]);
  // Occlusion culling (occlusion.ts): the project's or quality level's setting, the renderer's path, the page's pin.
  const occlusion = new OcclusionCuller({ scene, setting: () => renderControl.occlusionCulling(), renderer: () => renderer.backend, pinned: opts.occlusion ?? null, showPyramid: opts.occlusionPyramid ?? null, lateCopies: opts.lateCopies ?? 'next', rowMerge: opts.rowMerge ?? true, view: viewCull.view, gpu: () => (renderer.backend === 'webgpu' ? renderer.current() : null), computeMs: () => gpuTiming.computeMs(), gameBytes: () => qualityControl.memory.gameBytes(), canvas: renderer.canvas, changed: () => opts.onChange?.(), keep: { scene, entityOf: (o) => surface.entityOf?.(o) ?? null, node: (id) => graph.node(id), drawOf: (m) => batcher?.drawOf(m) ?? null }, fades: (o, c) => level.seeThrough.bitsFor(o, c) !== 0, ...(opts.occlusionProblem !== undefined ? { onProblem: opts.occlusionProblem } : {}) });
  /** Scenes prepared ahead of their load (released once realized). */
  const preparations = createScenePreparations({ disposed: () => state.disposed, realization: () => models.realization, materialLibrary, light: (sceneId) => surfaceLightNow?.expectScene(sceneId) ?? null });
  /** The realized scenes as last followed, and the live light that draws their saved lighting (made after the scenes). */
  let followed: string[] = [];
  let surfaceLightNow: AdapterSurfaceLight | null = null;
  /** The light clusters (made after the first selection of the lights). */
  let clustersNow: AdapterClusters | null = null;
  const scenes: AdapterScenes = new AdapterScenes({
    runtime: opts.runtime, entities, realization: () => models.realization, lightmaps: () => state.lightmaps, forgetLook: (id) => frame.forgetLook(id), preparations,
    requestPrecompile: () => (unseen.came(), precompile.want()), arrived: () => (unseen.came(), precompile.arrived()),
    realizeMs: () => (opts.slicedScenes === true && precompile.presents() ? frameArbiter.grant('sceneRealize', frameArbiter.intervalMs ?? 1000 / 60) : Infinity),
    releaseLights: (ids) => {
      for (const id of ids) lights.release(id);
    },
    selectLights, followProbes: (ids) => {
      // The realized scenes: their probe tiles and their saved lighting.
      followed = [...ids];
      probes.follow(followed);
      surfaceLightNow?.followScenes(followed);
    }, vertexPaint: opts.vertexPaint !== false,
    ownScene: (opts.snapshot.scene as { sceneId?: string }).sceneId,
    // Instance sets' builds stay while their scenes are loaded: a walk back to props let go builds nothing again.
    ...(warmSetShadowsFromUrl(pageSearch()) ? { pinBuilds: () => pinBuilds((o) => (o as THREE.Object3D | null)?.userData?.[INSTANCE_SET_KEY] === true, true) } : {}),
  });
  /** The loaded scenes' lights switched (the most recently loaded scene's directional, ambient and hemisphere light, local ones within the budget). */
  function selectLights(): void {
    lights.select(scenes.rankOf, state.hiddenIds);
    // The clustered lights' object follows the realized point and spot lights.
    clustersNow?.syncLight();
  }
  selectLights();
  /** The static surfaces' light resident round the view, within the quality level's budget. */
  const surfaceCache = createAdapterSurfaceCache({ opts, scene, level, entities, docs: entityDocs, graph, matrix: new THREE.Matrix4() });
  const { meshWorkerUrl } = opts;
  const surfaceLight =
    surfaceCache !== null
      ? new AdapterSurfaceLight(surfaceCache, scene, entityDocs, graph, probes, {
          bakes: opts.lighting?.bakes ?? null,
          loadBytes: opts.lighting?.loadBytes,
          ...(meshWorkerUrl !== undefined ? { worker: () => createBrowserMeshWorker(meshWorkerUrl, 'thirdlight-light') } : {}),
          changed: () => opts.onChange?.(),
        })
      : null;
  surfaceLightNow = surfaceLight;
  surfaceLight?.followScenes(followed);
  if (surfaceLight !== null) Object.assign(scene.userData[SURFACE_CACHE_KEY] as object, { setView: (on: boolean) => surfaceLight.setView(on), light: () => surfaceLight.diagnostics() });
  /** The level's live-light time, and whether a host holds the light to its saved result (an editor's "live lighting" off). */
  const liveLight = { ms: 0, on: true };
  const liveLighting = {
    get on(): boolean {
      return liveLight.on;
    },
    set(on: boolean): void {
      liveLight.on = on;
      surfaceCache?.setRelightBudget(on ? liveLight.ms : 0);
      opts.onChange?.();
    },
  };
  /** The local lights' cluster lists for the camera drawn (`?clusterView=1`: their heat map from the start). */
  const clusters = new AdapterClusters({
    scene, lights, docs: entityDocs, graph,
    hidden: () => state.hiddenIds,
    roomSeen: () => true,
    bakedLight: (id) => state.lightmaps?.isBakedLight(id) === true,
    sceneNames: () => (followed.length > 0 ? followed : [(opts.snapshot.scene as { sceneId?: string }).sceneId ?? '']),
    canvas: renderer.canvas as { setAttribute?(name: string, value: string): void } | null,
    shadingChanged: () => {
      precompile.turned();
      opts.onChange?.();
    },
    turns,
    movers: (lamps) => level.movers.movers(lamps),
    standsSince: (o) => level.movers.standsSince(o),
    staticRevision: () => staticShadows?.value ?? 0,
    staticChanges: () => staticShadows?.takeLocal() ?? null,
    drawAgain: () => opts.onChange?.(),
  }, new URLSearchParams(pageSearch()).get('clusterView') === '1');
  const textureRoom = opts.textureStreamer === undefined ? null : new TextureRoom((bytes) => opts.textureStreamer!.setBudget(bytes));
  /** The quality level drawn and its renderer settings (quality-control.ts). */
  const qualityControl = createQualityControl(
    {
      renderControl, lodTuning: graph.lodTuning,
      setLightLimits: (limits) => lights.setLimits(limits),
      programsChanged: () => void rebuildPrograms(scene, precompile, level.warmer),
      setPixelRatioCap: (cap) => {
        renderer.setPixelRatioCap(cap);
        for (const q of pictures.further) q.canvas.setCap(cap);
      },
      environment: () => environment.renderer,
      setShadowAtlas: (side: number) => clusters.setShadowAtlas(side), setTextureRoom: (roomOf) => textureRoom?.follow(roomOf),
      ...(surfaceCache !== null ? { setSurfaceCacheMiB: (mib: number) => surfaceCache.setBudget(surfaceCacheBytes(mib)), setSurfaceLightMs: (ms: number) => {
        liveLight.ms = ms;
        surfaceCache.setRelightBudget(liveLight.on ? ms : 0);
      }, setSurfaceDetail: (rays: number, reach: number) => surfaceCache.cache.setDetail(rays, reach) } : {}),
      changed: () => {
        // The level (or the project's LOD) was applied again: every instance set asks its end once more.
        entities.stampCut.touchSetDraws();
        opts.onChange?.();
      },
    },
    { project: environment.look.value, ...(opts.lod !== undefined ? { lod: opts.lod } : {}), pinned: opts.qualityPinned ?? null, memory: (changed) => new PageMemory(pageMemoryOptions(pageSearch(), changed)) },
  );
  /** The pacer of the renderer that draws now (null: none yet, so nothing waits for its frames). */
  const pacer = (): BuildPacer | null => {
    const r = renderer.handle?.current() ?? null;
    return r === null ? null : buildPacerOf(r as unknown as object);
  };
  // The models are made once the quality level is: their realization starts at once, and an instance set asks its
  // end at that level as it is realized.
  const models = new AdapterModels(opts, {
    graph, materialLibrary, resources, skinPalettes,
    arrivals: { turn: () => pacer()?.turn('arrival') ?? Promise.resolve(), between: (run) => pacer()?.between(run) ?? false },
    ...(batcher !== null ? { drawOf: (m: THREE.Mesh) => batcher.drawOf(m) } : {}),
    entityMaterials: (entityId) => materials.effective(entityId, (entityDocs.get(entityId)?.components as { materials?: Record<string, string> } | undefined)?.materials) ?? null,
    entityMaterialParams: (entityId) => materialParamsOf(entityDocs.get(entityId)?.components),
    // A copy dragged in place: the shadowed lamps near it draw their maps again.
    copiesMoved: (spheres) => level.movers.noteMoved(spheres),
    // An instance set's copies end by their size at its scene's world's draw distances, as the large plants do.
    instanceEnd: (entityId): CopyBandEnd | null => entities.stampCut.setDrawOf(entityId, qualityControl.level(), setEndOf),
    instanceEndStamp: (entityId): number => entities.stampCut.setDrawRevision(entityId),
    instanceEndVersion: (): number => entities.stampCut.setDrawVersion(),
    movesByItself: (entityId) => chainMovesByItself(entityId, (id) => entityDocs.get(id)),
    // Instance sets cast into the static shadow map unless they move, and report where they arrive and go themselves.
    staticShadows: staticSets ? staticShadows : null,
    // A set's impostors come from the scatter rules' one store (one budget, one atlas a model).
    impostors: level.scatter.setImpostors,
    // Painted again in place (stored paint, a brush's preview): batches and merged cells take the new paint.
    repainted: (entityId) => {
      regroupEntity(entityId);
      opts.onChange?.();
    },
    pressing: level.interactors,
    attached: (entityId, root, hangs) => {
      // Models and instance sets cast and receive the key light's shadow (their data), in their light layers.
      applyEntityRenderFlags(root, entityDocs.get(entityId)?.components);
      materials.modelArrived(entityId);
      // A model's meshes may be drawn together with other placements' (instance sets already are), or merged when static.
      markBatchable(root);
      const scope = hangs ? undefined : entities.staticScopeOf(entityId);
      if (scope !== undefined) {
        markStatic(root, scope);
        if (entities.staticScopes.has(entityId)) markStaticModelRead(surfaceCache, opts, entityDocs, entityId, root);
        // Marked after its meshes came into the scene: the static shadows take them now (a set reports where it arrives).
        if (!staticSets || !isGpuCopySetGroup(root)) staticShadows?.arrivedUnder(root);
      } else level.movers.castsNow(root);
      state.lightmaps?.apply(entityId, root);
      opts.onChange?.();
    },
    // Sets of a static entity drawn through their model's shared draws: the static shadow map takes what they show now.
    sharedChanged: (root) => {
      let marked = false;
      root.traverse((o) => void (marked ||= staticScopeOf(o) !== null));
      if (marked && !staticSets) staticShadows?.bump();
      opts.onChange?.();
    },
    warm: (d) => level.warmer.add(d),
  });
  tiledSet.of = (id) => models.realization?.isTiledSet?.(id) === true;
  scenes.followProbes();
  // Pipelines precompiled ahead of a present (precompile-gate.ts).
  const precompile = new PrecompileGate(() => state.disposed, () => renderer.backend === 'webgpu', () => opts.onChange?.(), () => unseen.on);
  // The clustered lights' object for the lights realized so far (its shading change asks for the precompile).
  clustersNow = clusters;
  clusters.syncLight();
  const parts: AdapterParts = {
    opts, scene, state, graph, materials, effects, entities, sprites, scenes, models, renderer, pictures, environment, lights, clusters, probes, level, surfaceCache, surfaceLight, liveLighting, batcher, skinPalettes, viewCull, isolation, leftOut, held, occlusion, precompile, unseen, turns, qualityControl, textureRoom, renderControl, gpuTiming, gpuLoad,
    afterReady: new ProgramsAfterReady(),
    clockStart, selectLights, regroupEntity,
    environmentFrame: {
      // A view drawing liquid draws through the post stack too: the eye may go under its surface.
      needed: () => qualityControl.needsEnvironment() || renderControl.needsEnvironment() || occlusion.needsEnvironment() || materialLibrary?.fluid.underwater.present === true || materialLibrary?.fluid.fogMarch.included === true,
      scenePasses: () => occlusion.scenePasses(),
      created: (env) => qualityControl.applyEnvironment(env),
      apply: (env) => renderControl.apply(env),
      keyDirection: () => lights.keyDirection(),
      fogVolumes: () => entities.fogVolumesNow(),
      underwater: (expected) => stageOf(materialLibrary?.fluid.underwater, expected),
      fogMarch: (expected) => stageOf(materialLibrary?.fluid.fogMarch, expected),
      turns,
      // Only there do frames go on with the programs they have.
      next: () => (renderer.backend === 'webgpu' ? nextPicture : undefined),
      scenes: () => scenes.ids,
    },
    // The scene as the frame would draw it, compiled: the environment renderer's scene pass, or the canvas.
    compileFrame: (r: AnyRenderer, objects?: readonly THREE.Object3D[], held?: boolean): Precompile => (environment.renderer !== null ? environment.renderer.compileAsync(state.camera!, objects, held) : compileIntoTarget(r, scene, state.camera!, r.getRenderTarget(), r.getMRT(), objects)),
  };
  const frame: AdapterFrame = new AdapterFrame(parts);
  const surface: SceneAdapter = createAdapterSurface(parts, frame, { lightmapSetOf, unitBox, preparations, canvasFit, ownResources: opts.resources === undefined ? resources : null });
  return surface;
}
