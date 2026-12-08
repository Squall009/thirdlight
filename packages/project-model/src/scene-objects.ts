/**
 * The objects of a project's scenes that carry one component, read from the
 * scenes as stored: what the backend's writers of voxels from a record (a
 * water body, a fog body) walk to find their records and where each stands.
 *
 * Pure data.
 */

/** An object holding the component: its scene, its id, the component's stored value and its position (null: no transform). */
export interface SceneObjectWith {
  readonly sceneId: string | null;
  readonly entityId: string;
  readonly value: unknown;
  readonly position: readonly [number, number, number] | null;
  /** Its parent's id (null: a root object). */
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
    for (const e of entities as Array<{ id?: unknown; parentId?: unknown; components?: Record<string, unknown> } | null>) {
      const value = e?.components?.[component];
      if (value === undefined || typeof e?.id !== 'string') continue;
      const p = (e.components?.['transform'] as { position?: unknown } | undefined)?.position;
      const position = Array.isArray(p) && p.length >= 3 && p.slice(0, 3).every((v) => typeof v === 'number') ? ([p[0], p[1], p[2]] as [number, number, number]) : null;
      out.push({ sceneId, entityId: e.id, value, position, parentId: typeof e.parentId === 'string' ? e.parentId : null });
    }
  }
  return out;
}
