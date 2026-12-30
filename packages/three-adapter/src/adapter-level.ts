/**
 * The adapter's level: rule scatter and ground cover, splines, generated
 * architecture and its rooms, clipped decals, and see-through round the
 * view's subjects — each made with what it needs from the rest of the
 * adapter.
 *
 * Kept apart from the adapter so the level's views are wired in one place.
 */
import type * as THREE from 'three';
import { type ResourceManager } from '@thirdlight/runtime';
import { memoryBudgetBytes, type InteractorOverride, type MachineMemory, type ModelLodSettings, type QualityLevelConfig } from '@thirdlight/project-model';

import type { SceneAdapterOptions } from './adapter-types';
import type { AutoBatcher } from './batching';
import { buildPacerOf } from './build-pacer';
import { createBrowserMeshWorker } from './worker-port';
import { CLIPPED_DECALS_KEY, ClippedDecals } from './clipped-decals';
import { DecalClipWorkers } from './decal-clip-workers';
import { SceneMovers } from './scene-movers';
import { attachVoxelWorldDecals, VoxelWorldDecals } from './voxel-world-decals';
import { materialParamsOf } from './entity-refs';
import type { LightmapSet } from './lightmaps';
import type { SceneLights } from './lights-shadows';
import type { MaterialLibrary } from './material-library';
import type { ModelsRealization } from './models';
import type { PrecompileGate } from './precompile-gate';
import type { RenderGraph } from './render-graph';
import { createScatterHost, type ScatterHost } from './scatter-host';
import { InteractorView } from './interactors';
import type { CameraView } from './scene-picture';
import { SeeThroughView, seeThroughEntitiesOf } from './see-through';
import type { SeeThroughAbout } from './see-through-picture';
import { sunReachesFar, type StaticShadowRevision } from './shadow-casters';
import { SplineView } from './spline-view';
import { ProgramWarmer, warmSetShadowsFromUrl } from './program-warmer';
import type { SceneAdapterDiagnostics } from './adapter-types';
import { pageSearch, type AnyRenderer } from './renderer-factory';
import { bothMemberships, type ViewCuller } from './view-cull';

type Mapping = Readonly<Record<string, string>>;

/** What the level's views reach in the rest of the adapter. */
export interface AdapterLevelDeps {
  readonly opts: SceneAdapterOptions;
  readonly scene: THREE.Scene;
  readonly resources: ResourceManager;
  readonly canvas: unknown;
  readonly graph: RenderGraph;
  readonly materialLibrary: MaterialLibrary | null;
  /** An object's mapping with the swap it wears over it. */
  effectiveMaterials(entityId: string, own: Mapping | undefined): Mapping | undefined;
  /** A realized object's components (undefined: not realized). */
  components(entityId: string): SceneAdapterOptions['snapshot']['scene']['entities'][number]['components'] | undefined;
  realization(): ModelsRealization | null;
  lightmaps(): LightmapSet | null;
  readonly staticShadows: StaticShadowRevision | null;
  readonly batcher: AutoBatcher | null;
  readonly viewCull: ViewCuller;
  /** The live renderer (null: none yet). */
  renderer(): AnyRenderer | null;
  /** The page's quality level now (null: none yet; its tier's budgets are low's). */
  qualityLevel(): QualityLevelConfig | null;
  /** The page's machine figure (null: the floor). */
  machine(): MachineMemory | null;
  readonly lights: SceneLights;
  precompile(): PrecompileGate;
  /** The start scenes' models have settled. */
  startModelsIn(): boolean;
  /** The objects with an `interactor` component shown now. */
  interactors(): Iterable<string>;
  /** The interactor values a running game's scripts wrote, by object. */
  interactorWrites(): ReadonlyMap<string, InteractorOverride>;
  /** What the game says of the view of a further picture (1 and up) this frame. */
  view(slot: number): CameraView | null;
}

export interface AdapterLevel {
  readonly scatter: ScatterHost;
  readonly splines: SplineView;
  /** What moved since the last drawn frame (the shadowed lamps near it draw their maps again). */
  readonly movers: SceneMovers;
  readonly clipped: ClippedDecals | null;
  /** The clipped decals' workers (stopped with the adapter). */
  readonly clipWorkers: DecalClipWorkers;
  /** The scene's voxel worlds' decal layers and their surfaces' way to the clipped decals (voxel-world-decals.ts). */
  readonly voxelDecals: VoxelWorldDecals;
  readonly seeThrough: SeeThroughView;
  /** What presses into the interaction field: every object with an interactor and every view's subjects (see-through's list, on or not). */
  readonly interactors: InteractorView;
  /** Draws made hidden have their programs built by the precompile ahead of their first draw (once a frame, after the views). */
  readonly warmer: ProgramWarmer;
  /** An asset's material mapping (its import's, else the host's row of it). */
  assetMaterials(assetId: string): Mapping | undefined;
  diagnostics(d: SceneAdapterDiagnostics): void;
}

export function createAdapterLevel(d: AdapterLevelDeps): AdapterLevel {
  const { opts, scene, graph, materialLibrary, staticShadows, batcher, lights } = d;
  const assetMaterials = (assetId: string): Mapping | undefined => (opts.models?.assets.find((a) => a.assetId === assetId) ?? opts.models?.rowOf?.(assetId))?.materials;
  const template = (assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings) => d.realization()?.blockInstance?.(assetId, piece, onReady, lod) ?? null;
  const read = opts.resolveBuffer ?? opts.models?.resolveBuffer ?? null;
  const dress = (root: THREE.Object3D, assetId: string) => {
    const mapping = assetMaterials(assetId);
    return materialLibrary !== null && mapping !== undefined && Object.keys(mapping).length > 0 ? materialLibrary.apply(root, mapping, null) : null;
  };
  const place = (root: THREE.Object3D, shown: boolean): void => (shown ? graph.listStatic(root) : graph.unlistStatic(root));
  const changed = (): void => opts.onChange?.();
  const movers = new SceneMovers(staticShadows);
  if (staticShadows !== null && sunReachesFar(pageSearch())) staticShadows.standing = movers;
  const warmer = new ProgramWarmer({
    idle: () => d.precompile().idle(),
    generation: () => d.precompile().generation(),
    goesOn: () => d.precompile().goesOn(),
    starting: () => d.precompile().awaitsHidden(),
    want: () => d.precompile().want(),
    wantGroups: (g, done) => d.precompile().wantGroups(g, done),
    wantBackground: (g, done, need) => d.precompile().wantBackground(g, done, need),
    // The lamps are told in the next frame: a host drawing on demand is asked for it.
    shown: (objects) => (movers.shown(objects), changed()),
    hurry: () => {
      const r = d.renderer();
      if (r !== null) buildPacerOf(r).hurry();
    },
    ...(warmSetShadowsFromUrl(pageSearch()) ? {
      // The device's part of a group ends between frames: a host drawing on demand is asked for the one that shows its draws.
      wantShadows: (g: readonly (readonly THREE.Object3D[])[], presents: boolean, done?: (ok?: boolean) => void) => d.precompile().wantShadows(g, presents, (ok) => (done?.(ok), changed())),
    } : {}),
  });
  // Rule scatter: stored copies and ground cover (scatter-host.ts).
  const scatter = createScatterHost({
    template, dress, place,
    shapeChanged: () => staticShadows?.bump(),
    copiesMoved: (spheres) => movers.noteMoved(spheres),
    rebound: (meshes) => meshes.forEach((m) => movers.rebound(m)),
    ...(opts.meshWorkerUrl !== undefined ? { worker: () => createBrowserMeshWorker(opts.meshWorkerUrl!, 'thirdlight-cover'), scatterWorker: () => createBrowserMeshWorker(opts.meshWorkerUrl!, 'thirdlight-scatter') } : {}),
    tuning: graph.lodTuning, renderer: () => d.renderer(),
    ...(materialLibrary?.texturesArriving !== undefined ? {
      // While the start's models still come in nothing is drawn: a far copy's bake would only take time they need.
      texturesArriving: (root: THREE.Object3D) => !d.startModelsIn() || materialLibrary.texturesArriving!(root),
    } : {}),
    impostorBudgetBytes: () => memoryBudgetBytes(d.qualityLevel() ?? {}, 'impostors', d.machine()),
    ...(opts.impostorProblem !== undefined ? { impostorProblem: opts.impostorProblem } : {}),
    changed,
    drawn: opts.scatter !== false,
    worldMatrix: (id, out) => graph.worldMatrixOf(id, out),
    warm: (w) => warmer.add(w),
    scene: () => scene,
  });
  // Splines: what they make (meshes, pieces' copies).
  const splines = new SplineView({
    read, template, dress,
    materials: (root, id) => {
      const c = d.components(id) as { materials?: Record<string, string> } | undefined;
      const mapping = d.effectiveMaterials(id, c?.materials);
      return materialLibrary !== null && mapping !== undefined ? materialLibrary.apply(root, mapping, materialParamsOf(c)) : null;
    },
    place,
    shapeChanged: () => staticShadows?.bump(),
    tuning: graph.lodTuning,
    changed,
    drawn: opts.splines !== false,
    ...(materialLibrary !== null ? { water: () => materialLibrary.fluid.meshWater() } : {}),
  });
  // They hear what enters and leaves the scene and what moved from the render graph (none walks the scene).
  graph.setMembership(bothMemberships(movers, bothMemberships(batcher, d.viewCull)));
  // Clipped decals: cut from the surfaces the graph holds, on workers of their own (the page clips without them).
  const clipWorkers = new DecalClipWorkers(opts.meshWorkerUrl !== undefined ? () => createBrowserMeshWorker(opts.meshWorkerUrl!, 'thirdlight-decals') : undefined);
  const clipped = opts.clippedDecals !== false ? new ClippedDecals({ node: (id) => graph.nodeFor(id) ?? null, dress: (mesh, id) => materialLibrary?.apply(mesh, { '*': id }, null) ?? null, workers: clipWorkers, changed, surfacesIn: () => d.startModelsIn() && !splines.making() }) : null;
  graph.onSurfaces(clipped);
  // A measurement reads their diagnostics from the scene (as the projected decals').
  if (clipped !== null) scene.userData[CLIPPED_DECALS_KEY] = { diagnostics: () => clipped.diagnostics() };
  // Voxel worlds draw under the scene outside the graph: their chunks reach the clipped decals through this link.
  const voxelDecals = new VoxelWorldDecals(clipped);
  attachVoxelWorldDecals(scene, voxelDecals);
  // See-through round the subjects (the camera's target unless a host names others); off: nothing armed, nothing built.
  const about = (view: () => CameraView | null | undefined): SeeThroughAbout => ({
    cameraTarget: () => view()?.target ?? null, targetsBeside: () => view()?.beside ?? [],
    scripted: () => view()?.seeThrough ?? null, cameraOcclusion: () => view()?.occlusion ?? null, cameraLoaded: () => view()?.seeThroughLoaded === true,
  });
  const own = about(() => (opts.runtime as { cameraView?: () => CameraView | null }).cameraView?.());
  const st = opts.seeThrough;
  const seeThrough = new SeeThroughView({ ...seeThroughEntitiesOf(graph), components: (id) => d.components(id), ...own, further: (slot) => about(() => d.view(slot)), ...(st?.pinned !== undefined ? { pinned: st.pinned } : {}), ...(st?.pinnedCut !== undefined ? { pinnedCut: st.pinnedCut } : {}), ...(st?.rooms !== undefined ? { rooms: () => st.rooms ?? null } : {}), ...(st?.prebuild === true ? { prebuild: true } : {}), requestPrecompile: () => d.precompile().want(), onChange: changed, regroup: (o) => batcher?.touch(o), drawOf: (m) => batcher?.drawOf(m) ?? null, ...(st?.onProblem !== undefined ? { onProblem: st.onProblem } : {}) }, st?.settings);
  // Every object with an interactor presses into the interaction field, and so do the same subjects, see-through on or off.
  const interactors = new InteractorView({ ...seeThroughEntitiesOf(graph), components: (id) => d.components(id), ...own, named: () => seeThrough.subjects(), beside: () => seeThrough.beside(), interactors: () => d.interactors(), written: (id) => d.interactorWrites().get(id), onChange: changed }, materialLibrary?.interactions ?? null);
  return {
    scatter, splines, movers, clipped, clipWorkers, voxelDecals, seeThrough, interactors, warmer, assetMaterials,
    diagnostics(out) {
      if (splines.ids().length > 0) out.splines = splines.diagnostics();
    },
  };
}
