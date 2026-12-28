/**
 * What the adapter reads of an entity's components before it realizes it:
 * the models, animations and instance sets it loads, and the overrides of
 * its graph materials' parameters (structural reads, no three.js).
 */
import { canonicalModelLod, instanceDensityOf, movesByItself, standsAsPlaced, type InstanceBounds, type InstancePaint, type ModelLodSettings, type PartSlot, type PathPaintGrid, type VertexPaintMesh } from '@thirdlight/project-model';

import type { MaterialOverridesLike } from './material-library';
import type { InstanceSetRef } from './models';

/** An entity's `materialParams` component (overrides of its graph materials' public parameters). */
export function materialParamsOf(components: unknown): MaterialOverridesLike | null {
  const v = (components as { materialParams?: unknown } | undefined)?.materialParams;
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as MaterialOverridesLike) : null;
}

/** An entity's vertex paint on generated meshes (`vertexPaint.paths`: its architecture's or spline's), or undefined. */
export function pathPaintOf(components: unknown): readonly PathPaintGrid[] | undefined {
  const paths = (components as { vertexPaint?: { paths?: unknown } } | undefined)?.vertexPaint?.paths;
  return Array.isArray(paths) && paths.length > 0 ? (paths as PathPaintGrid[]) : undefined;
}

/** The model, animation and instance-set references of some entities (structural reads), and the models' vertex paint. */
export function modelRefsOf(entities: readonly { id: string; components: unknown }[]): {
  models: Map<string, string>;
  pieces: Map<string, string>;
  /** `model` entities with switch points of their own (in place of their model's). */
  lods: Map<string, ModelLodSettings>;
  animations: Map<string, { readonly assetId: string; readonly version: number }>;
  instances: Map<string, InstanceSetRef>;
  paints: Map<string, readonly VertexPaintMesh[]>;
  /** The slots of `model` entities wearing parts (`parts.slots`). */
  parts: Map<string, Readonly<Record<string, PartSlot>>>;
} {
  const parts = new Map<string, Readonly<Record<string, PartSlot>>>();
  const paints = new Map<string, readonly VertexPaintMesh[]>();
  const models = new Map<string, string>();
  const pieces = new Map<string, string>();
  const lods = new Map<string, ModelLodSettings>();
  const animations = new Map<string, { readonly assetId: string; readonly version: number }>();
  const instances = new Map<string, InstanceSetRef>();
  for (const e of entities) {
    const comps = e.components as {
      model?: { asset?: { assetId?: unknown }; piece?: unknown; lod?: ModelLodSettings };
      parts?: { slots?: Readonly<Record<string, PartSlot>> };
      modelAnimation?: { assetId?: unknown; version?: unknown };
      instances?: { asset?: { assetId?: unknown; piece?: unknown }; buffer?: unknown; count?: unknown; chunkSize?: unknown; densityStart?: unknown; densityEnd?: unknown; densityMin?: unknown; lodPerCopy?: unknown; paint?: InstancePaint; bounds?: InstanceBounds; impostorSize?: unknown };
      vertexPaint?: { meshes?: unknown };
    };
    if (comps.model !== undefined && typeof comps.model.asset?.assetId === 'string') {
      models.set(e.id, comps.model.asset.assetId);
      if (typeof comps.model.piece === 'string') pieces.set(e.id, comps.model.piece);
      const lod = canonicalModelLod(comps.model.lod);
      if (lod !== undefined) lods.set(e.id, lod);
      if (comps.parts?.slots !== undefined) parts.set(e.id, comps.parts.slots);
      const meshes = comps.vertexPaint?.meshes;
      if (Array.isArray(meshes) && meshes.length > 0) paints.set(e.id, meshes as VertexPaintMesh[]);
    }
    if (comps.modelAnimation !== undefined && typeof comps.modelAnimation.assetId === 'string' && Number.isInteger(comps.modelAnimation.version)) {
      animations.set(e.id, { assetId: comps.modelAnimation.assetId, version: comps.modelAnimation.version as number });
    }
    const inst = comps.instances;
    if (inst !== undefined && typeof inst.asset?.assetId === 'string' && typeof inst.buffer === 'string' && Number.isInteger(inst.count)) {
      const piece = typeof inst.asset.piece === 'string' ? inst.asset.piece : undefined;
      instances.set(e.id, { assetId: inst.asset.assetId, ...(piece !== undefined ? { piece } : {}), buffer: inst.buffer, count: inst.count as number, ...(typeof inst.chunkSize === 'number' ? { chunkSize: inst.chunkSize } : {}), density: instanceDensityOf(inst), ...(inst.lodPerCopy === true ? { lodPerCopy: true } : {}), ...(inst.paint !== undefined ? { paint: inst.paint } : {}), ...(inst.bounds !== undefined ? { bounds: inst.bounds } : {}), ...(typeof inst.impostorSize === 'number' ? { impostorSize: inst.impostorSize } : {}) });
    }
  }
  return { models, pieces, lods, animations, instances, paints, parts };
}


type ChainDoc = { readonly id: string; readonly parentId?: string | null; readonly keepLoaded?: boolean; readonly components: unknown };

/** Whether an entity or one above it (its docs by id) carries a component that moves it by itself. */
export function chainMovesByItself(id: string, docOf: (id: string) => ChainDoc | undefined): boolean {
  const seen = new Set<string>();
  for (let at = docOf(id); at !== undefined && !seen.has(at.id); at = docOf(at.parentId ?? '')) {
    seen.add(at.id);
    if (movesByItself(at.components as Record<string, unknown> | undefined)) return true;
  }
  return false;
}

/**
 * Whether an entity stands where its scene placed it, as far as its data and that of all above it says
 * (`standsAsPlaced`). One kept loaded goes with the game from scene to scene, and one whose parent is not here is
 * placed by what nobody knows: neither does.
 */
export function chainStandsAsPlaced(id: string, docOf: (id: string) => ChainDoc | undefined): boolean {
  const seen = new Set<string>();
  for (let at = docOf(id); at !== undefined && !seen.has(at.id); at = docOf(at.parentId)) {
    if (at.keepLoaded === true || !standsAsPlaced(at.components as Record<string, unknown> | undefined)) return false;
    if (at.parentId === undefined || at.parentId === null) return true;
    seen.add(at.id);
  }
  return false;
}

/**
 * The instance sets of some entities that load by tile once realized (instance-set-residency.ts): those with bounds
 * that no entity of the list moves by itself, the set or one above it. A scene prepared ahead leaves them out; one of
 * them whose scene gives it no end loads whole once realized.
 */
export function tiledSetsOf(entities: readonly ChainDoc[]): Set<string> {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const e of entities) {
    if ((e.components as { instances?: { bounds?: unknown } } | undefined)?.instances?.bounds !== undefined && !chainMovesByItself(e.id, (id) => byId.get(id))) out.add(e.id);
  }
  return out;
}
