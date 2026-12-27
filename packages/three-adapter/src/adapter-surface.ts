/**
 * The adapter's surface (`SceneAdapter`): what pages, the editor and tools
 * call, each a short delegation to the part that owns it, and the one
 * dispose that releases every part in the order their lifetimes need.
 */
import * as THREE from 'three';
import type { EnvironmentBlendView } from '@thirdlight/runtime';
import { memoryBudgetBytes } from '@thirdlight/project-model';

import { adapterDiagnostics } from './adapter-diagnostics';
import type { AdapterFrame } from './adapter-frame';
import type { LightingReport } from './adapter-lighting-views';
import type { AdapterParts } from './adapter-parts';
import type { SceneAdapter } from './adapter-types';
import { createFrameCapture } from './capture';
import type { QualityLevel } from './environment';
import { ENV_STALE } from './environment-look';
import { gpuMeasureTarget, type GpuMeasureTargetLike } from './gpu-measure-target';
import { gpuPassHides } from './gpu-pass-hides';
import type { LightingBakeLike, LightmapSet } from './lightmaps';
import { entityOfObject } from './render-graph';
import type { ScenePreparations } from './scene-preparation';
import { programsStateOf } from './program-warmer';
import { PaintChannelView } from './vertex-paint-channel-view';
import { PATH_PAINT_ENTITY_KEY } from './vertex-paint-paths-view';

/** What only the surface needs from the root. */
export interface AdapterSurfaceExtras {
  /** Lightmaps of new bakes (null: none). */
  lightmapSetOf(bakes: Readonly<Record<string, LightingBakeLike>> | null): LightmapSet | null;
  readonly unitBox: THREE.BufferGeometry;
  readonly preparations: ScenePreparations;
  /** The adapter's own resource manager (null: the page's, which the page releases). */
  readonly ownResources: { dispose(): void } | null;
}

/** What the lighting does now (an editor's pass-time overlay; `adapter-lighting-views.ts`). */
function lightingReportOf(p: AdapterParts, disposed: boolean): LightingReport | null {
  const light = p.surfaceLight;
  const host = p.surfaceCache;
  if (disposed || light === null || host === null) return null;
  const starting = p.renderer.backend === null;
  const relight = host.relight.diagnostics();
  const probes = host.probes.count > 0 ? host.probes.diagnostics() : null;
  const env = p.environment.renderer?.diagnostics().render;
  return {
    level: p.qualityControl.level().id,
    tier: p.qualityControl.tier(),
    live: light.live,
    off: light.offReason,
    settled: !starting && light.settled,
    relight: light.live ? { msUsed: relight.msUsed, budgetMs: relight.budgetMs, stalePages: relight.stalePages, staleTexels: relight.staleTexels } : null,
    probes: light.live && probes !== null ? { msUsed: probes.msUsed, count: probes.probes, stale: probes.stale } : null,
    reflections: light.reflectionsTraced(),
    taau: env?.upscale === 'taau',
    view: { ...light.lightingView(), clusters: p.clusters.heatView, clusterLights: p.clusters.heatLights() },
  };
}

export function createAdapterSurface(p: AdapterParts, frame: AdapterFrame, x: AdapterSurfaceExtras): SceneAdapter {
  const { opts, graph, state, level, models, materials } = p;
  /** The paint tool's channel view (made the first time it is shown). */
  let channelView: PaintChannelView | null = null;
  const projectScratch = new THREE.Vector3();
  const projectWorld: number[] = [0, 0, 0];
  const projectScratch2 = new THREE.Vector3();
  let measureTarget: GpuMeasureTargetLike | undefined;
  const { captureScreenshot, captureThumbnail } = createFrameCapture({ canvas: p.renderer.canvas, drawFrame: () => frame.draw(true), skipped: () => frame.skipped, gpuCheck: () => p.renderer.gpuErrors.captureCheck() });

  function dispose(): { ok: true; alreadyDisposed?: true } {
    if (state.disposed) return { ok: true, alreadyDisposed: true };
    state.disposed = true;
    p.afterReady.dispose();
    p.scenes.dispose();
    channelView?.dispose();
    p.isolation.dispose();
    p.leftOut.dispose();
    p.held.dispose();
    p.gpuLoad.dispose();
    models.disposePlayers();
    p.effects.dispose();
    state.lightmaps?.dispose();
    level.clipped?.dispose();
    p.probes.dispose();
    x.preparations.clear();
    materials.dispose();
    p.environment.dispose();
    p.lights.dispose();
    p.clusters.dispose();
    p.turns.dispose();
    level.seeThrough.dispose();
    // The model realization first of what holds assets: every in-flight prepare cancelled, a late completion released.
    models.dispose();
    // A manager of the adapter's own goes with it (the page's is the page's).
    x.ownResources?.dispose();
    // Release ALL owned Object3D/material/renderer lifetimes (repeatable disposal, as in runtime.md: no leaked
    // loop, no stale GPU state).
    // The cache's GPU work before its device goes with the renderer.
    p.surfaceLight?.dispose();
    p.renderer.dispose();
    p.entities.dispose();
    p.batcher?.dispose();
    p.skinPalettes?.dispose();
    p.sprites?.dispose();
    p.viewCull.dispose();
    p.occlusion.dispose();
    level.splines.dispose();
    level.clipWorkers.dispose();
    level.scatter.dispose();
    p.entities.disposeBoxMaterials();
    x.unitBox.dispose();
    p.entities.docs.clear();
    // The handle disposes the renderer (WebGPURenderer's WebGL 2 backend drops its context).
    p.renderer.disposeRenderer();
    graph.dispose();
    p.scene.clear();
    state.camera = null;
    return { ok: true };
  }

  const api: SceneAdapter = {
    renderFrame: (force) => frame.draw(force === true),
    keepUp: (exposure) => frame.keepUp(exposure),
    adaptedExposure: () => p.environment.renderer?.adaptedExposure() ?? null,
    exposeNear: (exposure, share) => p.environment.renderer?.exposeNear(exposure, share),
    captureScreenshot,
    captureThumbnail,
    rendererStarting: (): boolean => !state.disposed && p.renderer.starting(),
    diagnostics: () => ({ ok: true, diagnostics: adapterDiagnostics(p, frame) }),
    frameStats: () => ({ frame: { drawCalls: frame.counts.drawCalls, triangles: frame.counts.triangles }, occlusion: p.occlusion.summary() }),
    dispose: () => p.renderer.inPicture(dispose),
    renderedNodes: (entityId, names) => (state.disposed ? null : models.nodePoses(entityId, names)),
    setLodTuning(tuning: { readonly bias?: number; readonly hysteresis?: number }): void {
      p.qualityControl.setProjectLod(tuning);
    },
    setRenderSettings(settings, layer) {
      p.renderControl.set(settings, layer);
      opts.onChange?.();
    },
    setQuality: (level: QualityLevel | null): boolean => p.qualityControl.choose(level),
    qualityLevel: (): QualityLevel => p.qualityControl.level().id,
    qualityLevelSettings: () => p.qualityControl.level(),
    qualityLevelSettled: () => p.qualityControl.settled() || p.renderer.failed(),
    pageMemory: () => p.qualityControl.memory,
    setTextureMemory: (scale) => p.qualityControl.memory.setPlayer(scale),
    farGpuBudgetBytes: () => memoryBudgetBytes(p.qualityControl.level(), 'farGpu', p.qualityControl.memory.machine()),
    materialLibrary: () => p.materials.library,
    underwaterEye: () => p.materials.library?.fluid.underwater.eye ?? null,
    qualityFrameRateCap: () => p.qualityControl.level().frameRateCap ?? null,
    lightingState: () => {
      const light = p.surfaceLight;
      const starting = state.disposed || p.renderer.backend === null;
      return { tier: p.qualityControl.tier(), live: light?.live === true, settled: !starting && (light === null || light.settled), programs: programsStateOf(frame.pipelinesReady && p.precompile.idle() && p.scenes.whole && !p.turns.underway, p.level.warmer.stats()) };
    },
    prepared: () => {
      const w = p.level.warmer.stats();
      const fx = p.effects.player?.prepared() ?? { done: 0, total: 0 };
      return { done: w.warmed + fx.done, total: w.warmed + w.waiting + fx.total };
    },
    warm: (d) => p.level.warmer.add(d),
    scenesReady: (ready) => {
      // The loading screen still covers this frame: the room a walk will ask for is made now.
      if (ready && !p.afterReady.scenesReady) p.occlusion.spareRoom();
      p.afterReady.setReady(ready);
    },
    localLights: () => p.clusters.lights,
    takeGpuTime: () => p.gpuTiming.take(),
    gpuPasses: () => p.gpuTiming.lastPasses(),
    gpuLoad: () => p.gpuLoad,
    gpuMeasure: () => (measureTarget ??= gpuMeasureTarget(p.gpuLoad, gpuPassHides, p.renderControl, () => p.renderer.current(), () => state.disposed || p.renderer.starting())),
    cameraEye(): readonly number[] | null {
      const camera = state.camera;
      if (state.disposed || camera === null) return null;
      const e = camera.matrixWorld.elements;
      return [e[12]!, e[13]!, e[14]!];
    },
    projectToScreen(target, out): boolean {
      const camera = state.camera;
      if (state.disposed || camera === null) return false;
      const v = projectScratch;
      if (typeof target.entityId === 'string') {
        if (!graph.world.position(target.entityId, projectWorld)) return false;
        v.set(projectWorld[0]!, projectWorld[1]!, projectWorld[2]!);
      } else if (target.point !== undefined && target.point.length === 3) v.set(target.point[0]!, target.point[1]!, target.point[2]!);
      else return false;
      if (target.offset !== undefined && target.offset.length === 3) v.set(v.x + target.offset[0]!, v.y + target.offset[1]!, v.z + target.offset[2]!);
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) return false;
      camera.updateMatrixWorld();
      // In front: the point's depth in camera space is negative (cameras look down −Z).
      const front = projectScratch2.copy(v).applyMatrix4(camera.matrixWorldInverse).z < 0;
      v.project(camera);
      // A place behind the camera projects mirrored through the middle of the view: turned back, it is on the side one
      // turns to for seeing it.
      const side = front ? 1 : -1;
      const { x: ax, y: ay } = camera.aim;
      out[0] = 0.5 + ax + side * (v.x / 2 - ax);
      out[1] = 0.5 - ay - side * (v.y / 2 - ay);
      out[2] = front ? 1 : 0;
      return true;
    },
    previewEnvironmentBlend(view: EnvironmentBlendView | null, tagBits?: ReadonlyMap<string, number>): void {
      const look = p.environment.look;
      look.preview = view;
      // The editor previews with the project's tags as they are now (presets name lights by tag).
      if (tagBits !== undefined) {
        look.tagBits.clear();
        for (const [name, bit] of tagBits) look.tagBits.set(name.toLowerCase(), bit);
        look.appliedKey = ENV_STALE;
      }
    },
    prepareScene: (sceneId, entities, textures) => x.preparations.prepare(sceneId, entities, textures),
    holdAssets: (modelIds, textures) => x.preparations.hold(modelIds, textures),
    presentedSceneRevision: (): number => p.scenes.presentedRevision,
    setEnvironment(value): void {
      if (!state.disposed) p.environment.setValue(value, (v) => p.qualityControl.setProject(v));
    },
    setBakes(bakes): void {
      if (state.disposed) return;
      // Every scene is realized again with the new bakes (the lights they hold leave realtime, the objects take
      // their lightmaps), and every block chunk is re-meshed to take its own.
      p.scenes.releaseAll();
      state.lightmaps?.dispose();
      state.lightmaps = x.lightmapSetOf(bakes);
      p.probes.setBakes(bakes);
      p.surfaceLight?.setBakes(bakes);
    },
    setLightingView: (view) => {
      p.surfaceLight?.setLightingView(view);
      p.clusters.setHeatView(view.clusters === true);
    },
    setLiveLighting: (on) => p.liveLighting.set(on),
    lightingReport: () => lightingReportOf(p, state.disposed),
    bakeLighting: (o) => (state.disposed || p.surfaceLight === null ? Promise.resolve({ ok: false as const, message: 'this view has no surface cache' }) : p.surfaceLight.bake(o)),
    materialsChanged(): void {
      p.materials.changes += 1;
      state.lightmaps?.refresh();
      // What the probes bounce is the surfaces' colours.
      p.surfaceCache?.colours.all();
    },
    sync(): void {
      if (!state.disposed) frame.syncWorld();
    },
    worldMatrix(entityId, out): boolean {
      const i = graph.world.indexOf(entityId);
      if (i === undefined || state.disposed) return false;
      out.fromArray(graph.world.world, i * 16);
      return true;
    },
    entityObject: (entityId, create) => (state.disposed ? null : ((create === true ? graph.nodeFor(entityId) : graph.node(entityId)) ?? null)),
    entityOf: (object) => entityOfObject(object),
    occlusion: () => p.occlusion,
    setIsolation(ids): void {
      if (!state.disposed && p.isolation.set(ids)) opts.onChange?.();
    },
    isolationDiagnostics: () => p.isolation.diagnostics(),
    threeScene: () => p.scene,
    probeLighting: () => p.probes.light(),
    pickables: () => graph.pickables(),
    clippedDecalMesh: (entityId) => level.clipped?.meshOf(entityId) ?? null,
    clippedDecalWaits: (entityId, wait) => level.clipped?.waitForSurfaces(entityId, wait),
    paintPreview(entityId, target) {
      if (state.disposed || opts.vertexPaint === false) return null;
      if ('path' in target) return target.path === 'spline' ? level.splines.paintPreview(entityId, target.side) : null;
      return models.realization?.paintPreview(entityId, target.copy) ?? null;
    },
    paintOwnerOf(object): string | null {
      for (let o: THREE.Object3D | null = object; o !== null; o = o.parent) if (typeof o.userData[PATH_PAINT_ENTITY_KEY] === 'string') return o.userData[PATH_PAINT_ENTITY_KEY] as string;
      return api.entityOf?.(object) ?? null;
    },
    paintChannelView: (channel) => (channelView ??= new PaintChannelView(p.scene)).set(channel),
    attachOverlay: (entityId, object): void => p.entities.attachOverlay(entityId, object),
    detachOverlay: (entityId, object): void => p.entities.detachOverlay(entityId, object),
    instanceSet: (entityId) => models.realization?.instanceSet(entityId) ?? null,
    instanceBuffer: (digest) => models.realization?.instanceBuffer(digest),
    modelFailures: () => models.realization?.failures() ?? new Map(),
    seeThrough: () => level.seeThrough,
    scatter: () => level.scatter.stored,
    cover: () => level.scatter.cover,
    plants: () => level.scatter.plants,
    currentRenderer: () => (state.disposed ? null : p.renderer.current()),
    rendererHandle: () => p.renderer.handle,
    captureCheck: () => p.renderer.gpuErrors.captureCheck(),
    renderScale: () => p.renderControl.diagnostics().scale,
    asked: () => {
      const effects = p.effects.player === null ? [] : p.effects.player.asked();
      return effects === null ? null : { effects, decals: p.materials.projectors?.asked() ?? [], materials: p.materials.runtime?.asked() ?? [] };
    },
    frameSkipped: () => frame.skipped || p.precompile.active(),
    lightSettling: () => p.surfaceLight?.settling === true,
    lastFrame: () => ({ drawCalls: frame.counts.drawCalls, triangles: frame.counts.triangles, samples: frame.msaaMark, batching: p.batcher !== null && frame.drawn ? p.batcher.diagnostics() : null }),
  };
  // The settle surface — present iff the `models` option was given; never rejects.
  if (opts.models !== undefined) api.modelsSettled = () => models.settled();
  return api;
}
