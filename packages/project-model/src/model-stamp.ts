/**
 * Stamped objects: which scene objects a voxel world's prop overlay holds,
 * and the two voxel materials a model's stamped cells carry.
 *
 * **Which objects** (the rule every reader shares): an object marked Static
 * with a `model` component, unless the component says `stamp: false`, and
 * never a portal's leaf (a `voxelPortal` object: its opening stops what it
 * stops). It is stamped into its scene's one voxel world (a scene naming
 * none or several holds no stamped object, as a spline writes into its
 * scene's one world). Whether its model file has a stamp, and so whether it
 * writes any cell, is the backend's import cache to say.
 *
 * **The materials** are the model asset's `voxelStamp` (`solid`, `cover`:
 * voxel material ids): absent, the first stamp of the model in a project
 * makes both, plain terrain materials named after the model in the mean
 * colour of its solid and its cover parts.
 */
import { MATERIAL_ID_MAX, PROP_STAMP_VERSION } from '@thirdlight/voxel';

import type { ModelErrorV2 } from './errors';
import { fieldType, fieldValue, unexpectedField } from './validate';
import { decompose, worldMatrix, type HierarchyNode, type Mat4 } from './world-matrix';

/** The import cache's importer name of a model's prop stamp. */
export const PROP_STAMP_IMPORTER = 'prop-stamp';

/**
 * The import cache key of the prop stamp of the model file `sourceDigest`: the backend makes and finds the stamp by
 * it, and a build asks by it whether the stamp exists. `piece`: the stamp of that piece of the file alone (a dressing
 * species naming one piece stamps its plants with it).
 */
export function propStampKey(sourceDigest: string, piece?: string): { readonly sourceDigest: string; readonly importer: string; readonly importerVersion: string; readonly settings: Readonly<Record<string, unknown>> } {
  return { sourceDigest, importer: PROP_STAMP_IMPORTER, importerVersion: String(PROP_STAMP_VERSION), settings: piece === undefined ? {} : { piece } };
}

/**
 * Whether a model row is stamped: its static objects stand as a voxel world's prop cells (they leave the lit props
 * and the keep-clear boxes, and their model is cut past the detail reach). The row names stamp materials only where
 * the model has a stamp: a build ships `voxelStamp` for a model whose stamp the import cache holds, never for one
 * the stamp refused (too large), so such a model keeps its light shape, its keep-clear box and its model everywhere.
 */
export function isStampedModelRow(row: { readonly kind?: unknown; readonly voxelStamp?: unknown } | null | undefined): boolean {
  return row?.kind === 'model' && row.voxelStamp !== undefined && row.voxelStamp !== null;
}

/** A model asset's stamp materials: the voxel material its solid cells carry and its cover cells' (each absent: not chosen yet). */
export interface ModelVoxelStamp {
  solid?: number;
  cover?: number;
}

const isVoxelId = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MATERIAL_ID_MAX;

/** Validates a model asset record's `voxelStamp` (a model's only; its ids voxel material ids). */
export function validateVoxelStampField(a: Record<string, unknown>, path: string, errors: ModelErrorV2[], isModel: boolean): void {
  const v = a['voxelStamp'];
  if (v === undefined) return;
  if (!isModel) {
    errors.push(unexpectedField(`${path}/voxelStamp`, 'voxelStamp', 'only a model asset has stamp materials'));
    return;
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) {
    errors.push(fieldType(`${path}/voxelStamp`, v, 'object { solid?, cover? }'));
    return;
  }
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k !== 'solid' && k !== 'cover') errors.push(unexpectedField(`${path}/voxelStamp/${k}`, k, 'solid, cover'));
    else if (!isVoxelId(x)) errors.push(fieldValue(`${path}/voxelStamp/${k}`, x, `a voxel material id (1-${MATERIAL_ID_MAX})`, `voxelStamp.${k} is the voxel material id its ${k} cells carry`));
  }
}

/** `voxelStamp` rebuilt field by field (undefined: none set). */
export function canonicalVoxelStamp(v: unknown): ModelVoxelStamp | undefined {
  if (typeof v !== 'object' || v === null) return undefined;
  const o = v as Record<string, unknown>;
  const out: ModelVoxelStamp = { ...(isVoxelId(o['solid']) ? { solid: o['solid'] } : {}), ...(isVoxelId(o['cover']) ? { cover: o['cover'] } : {}) };
  return out.solid === undefined && out.cover === undefined ? undefined : out;
}

/** A stamped object as its scene holds it: where it stands in the world (its whole transform composed up its parents). */
export interface StampedObject {
  readonly sceneId: string | null;
  readonly entityId: string;
  /** The world it is stamped into: its scene's one voxel world. */
  readonly world: string;
  readonly assetId: string;
  /** Its world matrix (column-major), every parent's transform applied. */
  readonly matrix: Mat4;
  /** The grid of the structure it stands under (its nearest structure ancestor; null: none): its lattice where boxes overlap. */
  readonly grid: number | null;
}

/** The grid id of the nearest structure among `id`'s ancestors (null: none; stops on a cycle). */
function structureGridAbove(byId: ReadonlyMap<string, HierarchyNode>, id: string): number | null {
  const seen = new Set<string>();
  let cur = byId.get(id)?.parentId;
  while (cur !== undefined && cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const node = byId.get(cur);
    const grid = ((node?.components as Record<string, unknown> | undefined)?.['voxelStructure'] as { grid?: unknown } | undefined)?.grid;
    if (typeof grid === 'number') return grid;
    cur = node?.parentId;
  }
  return null;
}

type SceneEntity = { id?: unknown; parentId?: unknown; static?: unknown; components?: Record<string, unknown> } | null;

/** Whether an object is one the overlay stamps (Static, a model, not `stamp: false`, never a portal's leaf). */
export function isStampedObject(e: { readonly static?: unknown; readonly components?: Readonly<Record<string, unknown>> }): boolean {
  const model = e.components?.['model'] as { asset?: { assetId?: unknown }; stamp?: unknown } | undefined;
  return e.static === true && typeof model?.asset?.assetId === 'string' && model.stamp !== false && e.components?.['voxelPortal'] === undefined;
}

/**
 * Whether a stamped object's whole prop cells give no collision (its model component's `stampNoCollide`): it is
 * stamped for light, the walk graph, the far colour and cover as any other, and its own collider is what bodies meet.
 */
export function stampCellsPass(e: { readonly static?: unknown; readonly components?: Readonly<Record<string, unknown>> }): boolean {
  return isStampedObject(e) && (e.components!['model'] as { stampNoCollide?: unknown }).stampNoCollide === true;
}

/** Every stamped object of the scenes (a scene given twice read once), in scene and entity order. */
export function stampedObjects(scenes: readonly unknown[]): StampedObject[] {
  const out: StampedObject[] = [];
  const seen = new Set<string>();
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    const sceneId = typeof (sc as { sceneId?: unknown }).sceneId === 'string' ? (sc as { sceneId: string }).sceneId : null;
    if (sceneId !== null && seen.has(sceneId)) continue;
    if (sceneId !== null) seen.add(sceneId);
    const list = entities as SceneEntity[];
    const worlds = [...new Set(list.flatMap((e) => {
      const w = (e?.components?.['voxelWorld'] as { world?: unknown } | undefined)?.world;
      return typeof w === 'string' ? [w] : [];
    }))];
    if (worlds.length !== 1) continue;
    let byId: Map<string, HierarchyNode> | null = null;
    for (const e of list) {
      if (e === null || typeof e.id !== 'string' || !isStampedObject(e)) continue;
      byId ??= new Map(list.flatMap((x) => (x !== null && typeof x.id === 'string' ? [[x.id, { id: x.id, ...(typeof x.parentId === 'string' ? { parentId: x.parentId } : {}), components: (x.components ?? {}) as HierarchyNode['components'] }] as const] : [])));
      const assetId = (e.components!['model'] as { asset: { assetId: string } }).asset.assetId;
      out.push({ sceneId, entityId: e.id, world: worlds[0]!, assetId, matrix: worldMatrix(byId, e.id), grid: structureGridAbove(byId, e.id) });
    }
  }
  return out;
}

/** A world matrix as a position, a rotation (unit quaternion) and a scale per axis. */
export function matrixPlace(m: Mat4): { position: [number, number, number]; rotation: [number, number, number, number]; scale: [number, number, number] } {
  const t = decompose(m);
  return { position: [t.position[0], t.position[1], t.position[2]], rotation: [t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]], scale: [t.scale[0], t.scale[1], t.scale[2]] };
}

/** A linear RGB colour (0 … 1) as an sRGB `#rrggbb`. */
export function linearToHex(c: readonly [number, number, number]): string {
  const s = (v: number): string => {
    const x = Math.min(1, Math.max(0, v));
    const e = x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055;
    return Math.round(e * 255).toString(16).padStart(2, '0');
  };
  return `#${s(c[0])}${s(c[1])}${s(c[2])}`;
}

/** A model's stamp material as `setMaterial` takes it: a plain terrain material in the part's mean colour. */
export function stampMaterialRecord(materialId: string, name: string, voxelId: number, colour: readonly [number, number, number]): Record<string, unknown> {
  return { materialId, name, shader: 'standard', params: { color: linearToHex(colour) }, textures: {}, voxel: { id: voxelId, use: 'terrain' } };
}
