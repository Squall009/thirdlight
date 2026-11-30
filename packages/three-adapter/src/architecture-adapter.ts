/**
 * The adapter's generated architecture wired to the rest of the adapter: the
 * object's materials (over the trim sheets its presets name) and their row
 * tables, kit models' templates, the static drawables and the cached
 * shadow, the generator workers, world streaming's arrival time, the style
 * and preset graphs and the rooms its objects make (room-culling.ts).
 */
import type * as THREE from 'three';
import { architectureSheets, type ArchitectureGraphLike } from '@thirdlight/project-model';

import { ArchitectureView, type ArchitectureChunkStore, type ArchitectureViewDeps } from './architecture-view';
import { createBrowserMeshWorker } from './worker-port';
import { RoomCulling } from './room-culling';
import type { MaterialLibrary } from './material-library';
import type { RenderGraph } from './render-graph';
import type { StaticShadowRevision } from './shadow-casters';
import type { ModelInstance } from './visual';

export interface AdapterArchitectureDeps {
  /** A realized object's components. */
  components(entityId: string): object | undefined;
  /** The object's material mapping as worn now (its own with a script's swaps), and its graph materials' values. */
  effectiveMaterials(entityId: string, own: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> | undefined;
  materialParams(components: unknown): Parameters<MaterialLibrary['apply']>[2];
  materialLibrary: MaterialLibrary | null;
  assetMaterials(assetId: string): Readonly<Record<string, string>> | undefined;
  template(assetId: string, piece: string | undefined, onReady: () => void): ModelInstance | null;
  read: ((digest: string) => Promise<ArrayBuffer>) | null;
  graph: Pick<RenderGraph, 'listStatic' | 'unlistStatic' | 'lodTuning'>;
  staticShadows: StaticShadowRevision | null;
  arrival: { left(): number; spent(ms: number): void } | null;
  meshWorkerUrl: string | undefined;
  store: ArchitectureChunkStore | null;
  styles: readonly ArchitectureGraphLike[] | undefined;
  drawn: boolean;
  changed(): void;
  /** An object's expanded component, its floors read for ground cover (null: it is gone). */
  cover?: ArchitectureViewDeps['cover'];
  /** What the rooms need from the adapter: the scene, regrouping, the lights' room binding, `?portals`. */
  rooms: { scene: THREE.Scene; regroup(o: THREE.Object3D): void; roomLights(on: boolean): void; culling: boolean; canvas: { setAttribute?(k: string, v: string): void } | null };
}

export interface AdapterArchitecture {
  readonly view: ArchitectureView;
  /** The rooms the objects make: what is drawn and lit per room (the render graph's membership, updated each drawn frame). */
  readonly rooms: RoomCulling;
  dispose(): void;
}

export function createAdapterArchitecture(d: AdapterArchitectureDeps): AdapterArchitecture {
  const lib = d.materialLibrary;
  const r = d.rooms;
  // No block layer is drawn: no door piece stands on a cell edge and no layer places rooms.
  const rooms = new RoomCulling({ scene: r.scene, edgeClosed: () => false, layerPlacement: () => false, regroup: r.regroup, roomLights: r.roomLights, culling: r.culling, canvas: r.canvas, changed: d.changed });
  const mapping = (id: string, extra: Readonly<Record<string, string>>): Readonly<Record<string, string>> | undefined => {
    const own = d.effectiveMaterials(id, (d.components(id) as { materials?: Record<string, string> } | undefined)?.materials);
    return Object.keys(extra).length === 0 ? own : { ...extra, ...(own ?? {}) };
  };
  const view = new ArchitectureView({
    sheets: (id, c, extra) => architectureSheets(c, mapping(id, extra), (m) => lib?.trimSheetOf?.(m) ?? null),
    // An object not realized yet (a scene prepared ahead) wears its own mapping: no script has swapped it.
    sheetsOf: (own, c, extra) => architectureSheets(c, Object.keys(extra).length === 0 ? own : { ...extra, ...(own ?? {}) }, (m) => lib?.trimSheetOf?.(m) ?? null),
    materials: (root: THREE.Object3D, id, extra) => {
      const m = mapping(id, extra);
      return lib !== null && m !== undefined ? lib.apply(root, m, d.materialParams(d.components(id))) : null;
    },
    template: d.template,
    dress: (root, assetId) => (lib !== null && Object.keys(d.assetMaterials(assetId) ?? {}).length > 0 ? lib.apply(root, d.assetMaterials(assetId)!, null) : null),
    read: d.read,
    place: (root, shown) => (shown ? d.graph.listStatic(root) : d.graph.unlistStatic(root)),
    shapeChanged: () => d.staticShadows?.bump(),
    changed: d.changed,
    ...(d.meshWorkerUrl !== undefined ? { worker: () => createBrowserMeshWorker(d.meshWorkerUrl!, 'thirdlight-architecture') } : {}),
    store: d.store,
    arrival: d.arrival,
    tuning: d.graph.lodTuning,
    drawn: d.drawn,
    styles: d.styles ?? null,
    rooms: (id, origin, component, plans) => {
      rooms.setObject(id, origin, plans, component.layer ?? null);
    },
    ...(d.cover !== undefined ? { cover: d.cover } : {}),
    // Kit copies (furniture) are drawn per room, so they light and cull with it.
    copyRoomAt: (x, y, z) => rooms.copyRoomAt(x, y, z),
  });
  const stopDefinitions = lib?.onDefinitions?.(() => view.restyleAll());
  return {
    view,
    rooms,
    dispose() {
      stopDefinitions?.();
      view.dispose();
      rooms.dispose();
    },
  };
}
