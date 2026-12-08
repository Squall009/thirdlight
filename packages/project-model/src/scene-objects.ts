/**
 * The objects of a project's scenes that carry one component, read from the
 * scenes as stored: what the backend's writers of voxels from a record (a
 * water body, a fog body) walk to find their records and where each stands.
 *
 * Pure data.
 */
import { nearestObjectAncestor } from './hierarchy-v3';

/** An object holding the component: its scene, its id, the component's stored value and its position (null: no transform). */
export interface SceneObjectWith {
  readonly sceneId: string | null;
  readonly entityId: string;
  readonly value: unknown;
  readonly position: readonly [number, number, number] | null;
  /** Its nearest ancestor that is not a folder (null: a root object, or one in folders only): a folder carries no frame. */
  readonly parentId: string | null;
}

/** Every object of the scenes holding `component`, in scene and entity order; a scene given twice (a project's read names its main scene among its scenes too) is read once. */
export function sceneObjectsWith(scenes: readonly unknown[], component: string): SceneObjectWith[] {
  const out: SceneObjectWith[] = [];
  const seen = new Set<string>();
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    const sceneId = typeof (sc as { sceneId?: unknown }).sceneId === 'string' ? (sc as { sceneId: string }).sceneId : null;
    if (sceneId !== null && seen.has(sceneId)) continue;
    if (sceneId !== null) seen.add(sceneId);
    const list = entities as Array<{ id?: unknown; parentId?: unknown; components?: Record<string, unknown> } | null>;
    let parents: Map<string, string> | null = null;
    let folders: Set<string> | null = null;
    for (const e of list) {
      const value = e?.components?.[component];
      if (value === undefined || typeof e?.id !== 'string') continue;
      const p = (e.components?.['transform'] as { position?: unknown } | undefined)?.position;
      const position = Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every((v) => typeof v === 'number') ? ([p[0], p[1], p[2]] as [number, number, number]) : null;
      let parentId: string | null = null;
      if (typeof e.parentId === 'string') {
        if (parents === null || folders === null) {
          parents = new Map();
          folders = new Set();
          for (const x of list) {
            if (typeof x?.id !== 'string') continue;
            if (typeof x.parentId === 'string' && !parents.has(x.id)) parents.set(x.id, x.parentId);
            if (x.components?.['folder'] !== undefined) folders.add(x.id);
          }
        }
        const [pm, fs] = [parents, folders];
        parentId = nearestObjectAncestor(e.parentId, (id) => pm.get(id), (id) => fs.has(id));
      }
      out.push({ sceneId, entityId: e.id, value, position, parentId });
    }
  }
  return out;
}
