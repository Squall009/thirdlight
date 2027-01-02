/**
 * The adapter's rule scatter: the stored copies' view (`stored-scatter.ts`)
 * and ground cover's (`cover-view.ts`); the voxel worlds' large plants are
 * sources of the stored copies' view (voxel-plants-draw.ts).
 */
import type * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';

import type { MeshWorkerPort } from './worker-port';
import { ImpostorCompressor, impostorCompressFromUrl } from './impostor-compress';
import { ImpostorStore } from './impostor';
import { CoverView } from './cover-view';
import type { LodTuning } from './lod-switch';
import type { WarmDraw } from './program-warmer';
import { StoredScatter } from './stored-scatter';
import { VoxelPlants } from './voxel-plants-draw';
import { propCellsFromUrl } from './stamped-draw-cut';
import { gpuPassHides } from './gpu-pass-hides';
import { pageSearch } from './renderer-factory';
import type { CullView } from './view-cull';
import type { ModelLodSettings } from '@thirdlight/project-model';
import type { ModelInstance } from './visual';

export interface ScatterHostDeps {
  /** A model's template to copy (`lod`: a rule's own switch points, a template of their own). */
  template(assetId: string, piece: string | undefined, onReady: () => void, lod?: ModelLodSettings): ModelInstance | null;
  dress(root: THREE.Object3D, assetId: string): (() => void) | null;
  place(root: THREE.Object3D, shown: boolean): void;
  shapeChanged(): void;
  /** Copies that cast came, went or moved in a set that stays drawn (spheres: x, y, z, r each; world), and its meshes' bounds are others (`StoredScatter`'s). */
  copiesMoved?(spheres: readonly number[]): void;
  rebound?(meshes: readonly THREE.Mesh[]): void;
  /** Makes ground cover's worker. */
  worker?: () => MeshWorkerPort | null;
  /** Makes the worker the stored copies' sets are prepared on. */
  scatterWorker?: () => MeshWorkerPort | null;
  tuning: LodTuning;
  /** The page's renderer the models' impostors are baked with (absent or null: none yet). */
  renderer?: () => WebGPURenderer | null;
  /** Whether a texture of the materials worn under `root` is still on its way (an impostor's bake waits for it). */
  texturesArriving?: (root: THREE.Object3D) => boolean;
  /** The bytes the impostors' atlases may take (the level's `impostors` memory budget). */
  impostorBudgetBytes: () => number;
  /** A problem for the game's author from the impostors (a model past their budget), once a model. */
  impostorProblem?: (code: string, message: string) => void;
  changed(): void;
  /** False: no scatter is drawn (a diagnostic comparison). */
  drawn: boolean;
  /** An object's world matrix (a model's ground cover is baked where it stands). */
  worldMatrix?: (id: string, out: THREE.Matrix4) => boolean;
  /** Build draws' programs ahead of their first draw (program-warmer.ts). */
  warm?: (d: WarmDraw) => void;
  /** The scene the draws are drawn in (ground cover finds its culled-instance table there before it draws). */
  scene?: () => THREE.Object3D | null;
}

/** What an instance set asks of the page's impostors (the one store the scatter rules draw theirs from). */
export interface SetImpostors {
  /**
   * A loaded set with `impostorSize` draws its model's impostor: the store wants the model's atlas (baked if it is
   * not) until `release`; `quad` is the quad to draw (held while the set draws it), null while it is baked or when it
   * cannot be (`onReady` once it is there: the set is made again with it).
   */
  use(assetId: string, piece: string | undefined, onReady: () => void): { readonly quad: THREE.Mesh | null; release(): void };
}

export interface ScatterHost {
  readonly stored: StoredScatter;
  /** The impostors instance sets draw (the scatter rules' store). */
  readonly setImpostors: SetImpostors;
  readonly cover: CoverView;
  /** The voxel worlds' large plants, drawn as the stored copies' sources. */
  readonly plants: VoxelPlants;
  /** False: no scatter is drawn (a diagnostic comparison). */
  readonly drawn: boolean;
  /** Put both views' figures on the adapter's diagnostics. */
  diagnostics(d: { scatter?: unknown; cover?: unknown }): void;
  dispose(): void;
}

export function createScatterHost(deps: ScatterHostDeps): ScatterHost {
  // The models' impostors (far copies), baked with the page's renderer when a rule first asks for one.
  const impostors = new ImpostorStore({
    renderer: () => deps.renderer?.() ?? null, template: deps.template, dress: deps.dress, budgetBytes: deps.impostorBudgetBytes,
    ...(deps.texturesArriving !== undefined ? { arriving: deps.texturesArriving } : {}),
    ...(impostorCompressFromUrl(pageSearch()) ? { compressor: (r) => ImpostorCompressor.of(r) } : {}),
    ...(deps.impostorProblem !== undefined ? { onProblem: deps.impostorProblem } : {}),
  });
  // The models whose impostor a loaded instance set wants (key: asset and piece → sets). Their atlases are kept, or
  // waited for, as a scatter rule's are: the stored copies' once-a-frame step lets go of every other model's.
  const setWants = new Map<string, number>();
  const keyOf = (assetId: string, piece: string | undefined): string => `${assetId}\u0000${piece ?? ''}`;
  const setImpostors: SetImpostors = {
    use(assetId, piece, onReady) {
      const key = keyOf(assetId, piece);
      setWants.set(key, (setWants.get(key) ?? 0) + 1);
      const quad = impostors.get(assetId, piece, onReady);
      const unhold = quad !== null ? impostors.hold(quad) : null;
      let held = true;
      return {
        quad,
        release(): void {
          if (!held) return;
          held = false;
          unhold?.();
          const n = (setWants.get(key) ?? 1) - 1;
          if (n > 0) setWants.set(key, n);
          else setWants.delete(key);
        },
      };
    },
  };
  const wanted = (rules: (assetId: string, piece: string | undefined) => boolean) => (assetId: string, piece: string | undefined): boolean => rules(assetId, piece) || setWants.has(keyOf(assetId, piece));
  const shared = { get: impostors.get.bind(impostors), hold: impostors.hold.bind(impostors), update: (rules?: (assetId: string, piece: string | undefined) => boolean) => impostors.update(rules === undefined ? undefined : wanted(rules)) };
  const stored = new StoredScatter({ template: deps.template, dress: deps.dress, place: deps.place, shapeChanged: deps.shapeChanged, copiesMoved: deps.copiesMoved?.bind(deps), rebound: deps.rebound?.bind(deps), tuning: deps.tuning, changed: deps.changed, impostors: shared, ...(deps.warm !== undefined ? { warm: deps.warm } : {}), ...(deps.scatterWorker !== undefined ? { worker: deps.scatterWorker } : {}) });
  const plants = new VoxelPlants(stored, { impostors: () => impostors.diagnostics(), levelZeroCut: propCellsFromUrl(pageSearch()) !== null });
  // The large plants' own GPU time is read by hiding their copies (their selection pass is the culled table's).
  const offPlants = gpuPassHides.register({ category: 'plants', ring: 'stamped', name: 'large plants (stored copies)', present: () => plants.stats().drawn + plants.stats().leaving > 0, hide: (h) => plants.hide(h) });
  const cover = new CoverView({ template: deps.template, dress: deps.dress, place: deps.place, ...(deps.worker !== undefined ? { worker: deps.worker } : {}), tuning: deps.tuning, changed: deps.changed, ...(deps.worldMatrix !== undefined ? { worldMatrix: deps.worldMatrix } : {}), ...(deps.warm !== undefined ? { warm: deps.warm } : {}), ...(deps.scene !== undefined ? { scene: deps.scene } : {}) });
  // Ground cover was in no category: its time is read with the plants', as a ring of its own.
  const offCover = gpuPassHides.register({ category: 'plants', ring: 'cover', name: 'ground cover', present: () => cover.ids().length > 0, hide: (h) => cover.hideAll(h) });
  return {
    stored,
    setImpostors,
    cover,
    plants,
    drawn: deps.drawn,
    diagnostics(d): void {
      if (stored.ids().length > 0 || setWants.size > 0) d.scatter = { ...stored.diagnostics(), impostors: impostors.diagnostics() };
      if (cover.ids().length > 0) d.cover = cover.diagnostics();
    },
    dispose(): void {
      offPlants();
      offCover();
      plants.dispose();
      stored.dispose();
      cover.dispose();
      impostors.dispose();
    },
  };
}

