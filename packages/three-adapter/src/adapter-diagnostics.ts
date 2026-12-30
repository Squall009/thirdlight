/**
 * The adapter's diagnostics block (the runtime.md adapter block the session
 * layer composes for the play relay): the renderer's choice, shadows and
 * lights, and each part's counters. Works after dispose too (the last known
 * backend, or null).
 */
import type * as THREE from 'three';

import { threadProfiler } from '@thirdlight/shared';
import { INTERACTION_SPAN, type AdapterFrame } from './adapter-frame';
import { frameParts } from './frame-parts';
import type { AdapterParts } from './adapter-parts';
import type { PoseCounts } from './pose-seen';
import type { SceneAdapterDiagnostics } from './adapter-types';
import type { InstanceSetCounters, ModelsRealization } from './models';
import { INSTANCE_MATRIX_ATTRIBUTE } from './attribute-instancing';
import { GPU_COPIES_KEY } from './copies-gpu';
import type { CopyRowsDiagnostics } from './copy-rows';
import { rendererMemory } from './renderer-factory';
import { buildReuseOf } from './node-builds';
import { sharedEncoderCounts } from './shared-encoder';
import { vertexPaintDiagnostics } from './vertex-paint-draw';

type RenderObjects = Iterable<{ object?: THREE.Object3D; geometry?: THREE.BufferGeometry; _nodeBuilderState?: unknown }>;

/** The parts that could not be worn listed in the diagnostics (the counters count them all). */
const PARTS_FAILURES_LISTED = 16;

/** The renderer's render objects (three 0.186 internals, guarded). */
const renderObjectsOf = (renderer: unknown): RenderObjects | undefined => (renderer as { _objects?: { _renderObjects?: RenderObjects } } | null)?._objects?._renderObjects;

/**
 * The parts block of the diagnostics and of `tl_game_observe` (undefined while no character wears or failed a part and
 * no animator posed one), with the last frame's pose counts when poses are skipped (`poses`; null: skipping is off).
 */
export function partsDiagnostics(realization: Pick<ModelsRealization, 'partsCounters' | 'failures'>, poses: PoseCounts | null = null, springs: { readonly characters: number; readonly joints: number } | null = null): SceneAdapterDiagnostics['parts'] {
  const parts = realization.partsCounters();
  const posing = poses !== null && poses.posed + poses.skipped + poses.kept > 0;
  if (parts.characters === 0 && parts.failed === 0 && !posing) return undefined;
  const failures = [...realization.failures()].filter(([, f]) => f.code.startsWith('part_')).slice(0, PARTS_FAILURES_LISTED).map(([assetId, f]) => ({ assetId, code: f.code, message: f.message }));
  return { ...parts, failures, ...(poses !== null ? { posed: poses.posed, poseSkipped: poses.skipped, poseKept: poses.kept, poseOccluded: poses.occluded } : {}), ...(springs !== null && springs.characters > 0 ? { springs: springs.characters, springJoints: springs.joints } : {}) };
}

export function adapterDiagnostics(p: AdapterParts, frame: AdapterFrame): SceneAdapterDiagnostics {
  const disposed = p.state.disposed;
  const lit = p.lights.diagnostics();
  const d: SceneAdapterDiagnostics = {
    renderBackend: p.renderer.backend,
    rendererInfo: p.renderer.info,
    canvasSize: p.renderer.fit.canvasSize(),
    pixelRatio: p.renderer.pixelRatio,
    shadows: lit.shadows,
  };
  const pre = p.precompile.diagnostics();
  if (pre !== null) d.precompile = pre;
  if (!disposed) {
    const pinned = buildReuseOf(p.renderer.current())?.held().pinned;
    d.warm = { ...p.level.warmer.stats(), ...(pinned !== undefined ? { pinned } : {}) };
  }
  if (!disposed) d.programsAfterReady = p.afterReady.reading();
  const handle = p.renderer.handle;
  const choice = handle !== null && !disposed ? handle.info() : p.renderer.lastInfo;
  if (choice !== null) d.renderer = choice;
  if (choice !== null) d.gpuErrors = p.renderer.gpuErrors.diagnostics();
  // `shadowReason` is present iff `shadows === 'off'`; the lights that are on.
  if (lit.shadowReason !== undefined) d.shadowReason = lit.shadowReason;
  if (lit.shadowMaps !== undefined && !disposed) d.shadowMaps = lit.shadowMaps;
  if (lit.lights !== undefined && !disposed) d.lights = lit.lights;
  // The `models` counters block — present iff the `models` option was given and the adapter is not disposed.
  const realization = p.models.realization;
  if (realization !== null && !disposed) d.models = realization.counters();
  const parts = realization !== null && !disposed ? partsDiagnostics(realization, p.models.poseCounts(), p.models.springCounts()) : undefined;
  if (parts !== undefined) d.parts = parts;
  const characters = realization !== null && !disposed ? realization.characterCounts() : null;
  if (characters !== null && characters.characters > 0) d.characters = characters;
  const cloth = disposed ? null : p.models.hangingCounts();
  if (cloth !== null && cloth.objects > 0) d.cloth = cloth;
  const liveRenderer = handle !== null && !disposed ? handle.current() : null;
  if (liveRenderer !== null) d.gpu = rendererMemory(liveRenderer);
  const fx = disposed ? null : p.effects.diagnostics();
  if (fx !== null) d.effects = fx;
  if (!disposed && p.sprites !== null) d.sprites = p.sprites.diagnostics();
  const occlusion = disposed ? null : p.occlusion.diagnostics();
  if (!disposed && frame.drawn) drawnDiagnostics(p, d, liveRenderer, occlusion?.copies ?? null);
  const clusters = disposed ? null : p.clusters.diagnostics();
  if (clusters !== null) d.clusters = clusters;
  if (frameParts.on && !disposed) d.frameParts = frameParts.diagnostics();
  if (!disposed) {
    p.level.diagnostics(d);
    d.occlusion = occlusion!;
    p.level.scatter.diagnostics(d);
  }
  const { library, runtime, swaps } = p.materials;
  if (!disposed && library !== null && runtime !== null) d.materials = { graphMaterials: library.graphMaterialCount(), ...(swaps !== null && (swaps.applied > 0 || swaps.pending() > 0) ? { swapsApplied: swaps.applied, swapsPending: swaps.pending() } : {}), ...runtime.diagnostics() };
  const env = p.environment.renderer;
  const envDiagnostics = env !== null && !disposed ? env.diagnostics() : null;
  if (envDiagnostics !== null) d.environment = envDiagnostics;
  if (!disposed && frame.drawn) {
    const r = envDiagnostics?.render;
    // The temporal upscale stands in for the render control's upscale filter where it draws.
    d.render = { ...p.renderControl.diagnostics(), ...(r?.upscale === 'taau' ? { upscale: 'taau' as const } : {}), internal: r?.internal ?? null, taauHolding: r?.taauHolding ?? null };
  }
  if (!disposed) d.quality = { ...p.qualityControl.diagnostics(), ...(lit.shadowMapSize !== undefined ? { keyShadowMapSize: lit.shadowMapSize } : {}) };
  const probeState = disposed ? null : p.probes.observe();
  if (probeState !== null) d.probes = probeState;
  // The surface cache once the loaded scene has a static surface for it.
  const cache = p.surfaceCache !== null && !disposed ? p.surfaceCache.diagnostics() : null;
  if (cache !== null && (cache.tiles.offered > 0 || cache.preparing > 0 || cache.reading > 0)) d.surfaceCache = { ...cache, ...(p.surfaceLight !== null ? { light: p.surfaceLight.diagnostics() } : {}) };
  if (p.opts.textureStreamer !== undefined && !disposed) d.textures = p.opts.textureStreamer.observe();
  decalDiagnostics(p, d);
  const painted = disposed ? null : vertexPaintDiagnostics(p.scene);
  if (painted !== null) d.vertexPaint = painted;
  if (p.level.seeThrough.diagnostics().armed) d.seeThrough = p.level.seeThrough.diagnostics();
  const interaction = interactionDiagnostics(p.level.interactors.objects(), p.materials.library?.interaction.state(), p.materials.library?.fluid.fogMarch.presence?.state());
  if (interaction !== undefined) d.interaction = interaction;
  if (liveRenderer !== null && frame.drawn) d.frame = { drawCalls: frame.counts.drawCalls, triangles: frame.counts.triangles };
  if (!disposed) d.sceneGraph = p.graph.counts();
  const submits = liveRenderer === null ? null : sharedEncoderCounts(liveRenderer);
  if (submits !== null) d.submits = submits;
  const stamped = p.entities.stampCut.counts;
  if (!disposed && stamped.drawn + stamped.cut > 0) d.stampedModels = { ...stamped };
  return d;
}

/** What presses into the interaction field, the field's state and its stage's page time (undefined: nothing presses). */
export function interactionDiagnostics(pressing: { id: string; ease: number }[], field: InteractionDiagnostics['field'], fog: InteractionDiagnostics['fogPresence']): InteractionDiagnostics | undefined {
  if (pressing.length === 0 && field?.live !== true) return undefined;
  // As the frame profiler measured it: the GPU's share is in the page's GPU measurement, with the particles.
  const pass = threadProfiler.spanTime(INTERACTION_SPAN);
  return { objects: pressing, ...(field !== undefined ? { field } : {}), ...(fog !== undefined && fog.passes > 0 ? { fogPresence: fog } : {}), ...(pass.frames > 0 ? { pageTime: pass } : {}) };
}

type InteractionDiagnostics = NonNullable<SceneAdapterDiagnostics['interaction']>;

/** What a drawn frame tells: instanced and batched programs, the view cull, LOD switches. */
/**
 * The instance sets by how they load, with the culled table's rows of stored copies in the last frame and the sets
 * drawn through their model's shared rows (absent: no realization, or it does not tell; no table: 0 rows, 0 shared).
 */
const setsOf = (r: ModelsRealization | null, copies: Pick<CopyRowsDiagnostics, 'rows' | 'shared'> | null): { sets?: InstanceSetsDiagnostics } => {
  const sets = r?.setCounters?.();
  return sets === undefined ? {} : { sets: instanceSetsDiagnostics(sets, copies) };
};

type InstanceSetsDiagnostics = NonNullable<NonNullable<SceneAdapterDiagnostics['lod']>['instances']['sets']>;

/** `lod.instances.sets`: the sets by how they load, the table's rows of stored copies and the sets drawing through shared rows (no table: 0). */
export function instanceSetsDiagnostics(sets: InstanceSetCounters, copies: Pick<CopyRowsDiagnostics, 'rows' | 'shared'> | null): InstanceSetsDiagnostics {
  return { ...sets, rows: copies?.rows ?? 0, shared: copies?.shared ?? 0 };
}

function drawnDiagnostics(p: AdapterParts, d: SceneAdapterDiagnostics, liveRenderer: unknown, copies: Pick<CopyRowsDiagnostics, 'rows' | 'shared'> | null): void {
  const ros = renderObjectsOf(liveRenderer);
  if (ros !== undefined) {
    const meshes = new Set<unknown>();
    const states = new Set<unknown>();
    for (const ro of ros) {
      // Copies drawn through instance-matrix columns, or placed from a GPU copy set's texture.
      if (ro.geometry?.getAttribute?.(`${INSTANCE_MATRIX_ATTRIBUTE}0`) === undefined && ro.object?.userData[GPU_COPIES_KEY] === undefined) continue;
      meshes.add(ro.object);
      if (ro._nodeBuilderState != null) states.add(ro._nodeBuilderState);
    }
    d.instanced = { meshes: meshes.size, programs: states.size };
  }
  if (p.batcher !== null) {
    d.batching = p.batcher.diagnostics();
    // Distinct node programs of the batch meshes' render objects.
    if (ros !== undefined) {
      const states = new Set<unknown>();
      for (const ro of ros) if (ro.object?.userData['tlBatch'] === true && ro._nodeBuilderState != null) states.add(ro._nodeBuilderState);
      d.batching = { ...d.batching, programs: states.size };
    }
  }
  d.viewCull = p.viewCull.diagnostics();
  const t = p.graph.lodTuning;
  d.lod = { bias: t.bias, hysteresis: t.hysteresis, switches: t.switches, copySwitches: t.copySwitches, instances: { ...(p.models.realization?.instanceStats() ?? { copies: 0, inView: 0, byLevel: [], culled: 0, thinned: 0 }), ...setsOf(p.models.realization, copies) } };
}

/** The decal pages, projected and clipped decals (each only when there are decals). */
function decalDiagnostics(p: AdapterParts, d: SceneAdapterDiagnostics): void {
  if (p.state.disposed) return;
  const decalState = p.materials.decalPages?.observe() ?? null;
  if (decalState !== null && decalState.decals > 0) d.decals = decalState;
  const projected = p.materials.projectors?.observe() ?? null;
  if (projected !== null && projected.decals > 0) d.projectedDecals = projected;
  const clips = p.level.clipped?.diagnostics() ?? null;
  if (clips !== null && clips.decals > 0) d.clippedDecals = clips;
}
