/**
 * Objects copied by id (`pasteEntities {entityIds}`, the editor's Copy): what
 * holds each of them, and where the copies go.
 *
 * Copies beside their originals are the command's own work: it reads the one
 * scene it runs on. For copies that go elsewhere (into another scene, into a
 * prefab open on its own or out of one) the command is given the values read
 * here, each object where it stands in the world.
 */
import { copiedObjects, pasteBeside, pasteElsewhere, prefabStage, stageScene, validatePasteArgs, type CommandError, type CopiedRoot, type CopySource, type PastedObject, type PasteEntitiesArgs, type SceneDocument } from '@thirdlight/commands';

import { commandContentOf } from './content-shapes';
import type { PrefabView } from './prefab-view';
import type { V4State } from './store-v4';

/** The named objects by what holds them (a scene by its id, an open prefab by its stage's root), each holder once, in the order they were named. An id nothing holds is left to the primary scene's reading, which names it. */
function holdersOf(state: V4State, view: PrefabView | null, ids: readonly string[]): Map<string, { scene: SceneDocument; ids: string[] }> {
  const content = commandContentOf(state.content);
  const left = new Set(ids);
  const at = new Map<string, string>();
  for (const [sceneId, scene] of state.scenes) for (const e of scene.entities) if (left.delete(e.id)) at.set(e.id, sceneId);
  const first = [...state.scenes.keys()][0] as string;
  const out = new Map<string, { scene: SceneDocument; ids: string[] }>();
  for (const id of new Set(ids)) {
    const own = at.get(id) ?? view?.derived.get(id)?.sceneId;
    const stage = own === undefined ? stageScene(content, id) : null;
    const key = stage !== null ? stage.scene.sceneId : (own ?? first);
    const held = out.get(key);
    if (held !== undefined) held.ids.push(id);
    else out.set(key, { scene: stage !== null ? stage.scene : ({ ...(state.scenes.get(key) as object), revision: state.revision } as SceneDocument), ids: [id] });
  }
  return out;
}

/** The objects as they are pasted anywhere (what the editor's Copy keeps), whichever scenes or open prefab hold them. */
export function readCopiedObjects(state: V4State, view: PrefabView | null, ids: readonly string[]): { ok: true; entities: PastedObject[]; roots: CopiedRoot[] } | { ok: false; error: CommandError } {
  return copiedObjects([...holdersOf(state, view, ids).values()], commandContentOf(state.content));
}

/**
 * A `pasteEntities` naming objects, as the paste of their values into
 * `sceneId` (the scene the command edits) or the open prefab `parentId` names.
 * `beside`: also when the copies stand in the scene their originals are in
 * (else null: the command reads them itself). Null too for a paste of values
 * and for arguments the command refuses.
 */
export function pastedValues(state: V4State, view: PrefabView | null, args: Record<string, unknown>, sceneId: string, beside: boolean): { ok: true; args: PasteEntitiesArgs } | { ok: false; error: CommandError } | null {
  const { sceneId: named, ...own } = args;
  const valid = validatePasteArgs(own);
  if (!valid.ok || valid.args.entityIds === undefined) return null;
  const paste = { ...valid.args, entityIds: valid.args.entityIds };
  const content = commandContentOf(state.content);
  const holders = holdersOf(state, view, paste.entityIds);
  // Into the open prefab whose object the parent is; else into the scene, where one was named or the parent is in one; else beside the originals.
  const into = typeof paste.parentId === 'string' ? stageScene(content, paste.parentId) : null;
  const [holder] = holders.keys();
  const to = into !== null ? into.scene.sceneId : named !== undefined || typeof paste.parentId === 'string' ? sceneId : (holder as string);
  if (holders.size === 1 && holder === to) {
    if (!beside) return null;
    const { scene } = holders.get(holder) as CopySource;
    return pasteBeside(paste, scene, content);
  }
  const shown = into !== null ? (prefabStage(content, into.prefabId)?.entities ?? []) : ((view?.scenes ?? state.scenes).get(sceneId)?.entities ?? []);
  return pasteElsewhere(paste, [...holders.values()], content, shown);
}
