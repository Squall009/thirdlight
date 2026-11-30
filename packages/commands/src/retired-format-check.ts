/**
 * No command creates or edits a format the voxel world retired (project-model
 * retired-formats.ts); removing one is allowed, so a project can be cleaned
 * up by hand (`deleteEntity`, `setComponent` with value null, deleting a
 * content entry or a graph) and its Problems lines go.
 *
 * Checked on what an op did rather than on its arguments, so every path is
 * held to it (a paste, a prefab and its parts, a pack's command, a footprint
 * that followed a prop): every retired item the op leaves must be one the project already
 * held, unchanged and where it was. Undo and redo put back what was there and
 * are not checked.
 */
import {
  RETIRED_COMPONENTS,
  RETIRED_CONTENT_ENTRY_ID,
  RETIRED_CONTENT_KEYS,
  RETIRED_FORMAT_CODE,
  RETIRED_SCENE_KEY,
  RETIRED_SETTINGS,
  RETIRED_SPLINE_SECTIONS,
  VOXEL_CHAPTER_TOPIC,
  isRetiredGraphKind,
  isRetiredNodeType,
} from '@thirdlight/project-model';
import { canonicalJsonText, isPlainObject } from '@thirdlight/shared';

import type { CommandError } from './types';

type Items = Map<string, unknown>;
type Obj = Record<string, unknown>;

/** The retired parts of an object's (or a prefab part's) components, each under `<where>|<name>`. */
function componentItems(c: Obj, where: string, out: Items): void {
  for (const name of RETIRED_COMPONENTS) if (c[name] !== undefined) out.set(`${where}|${name}`, c[name]);
  const sp = c['spline'];
  if (isPlainObject(sp)) for (const k of RETIRED_SPLINE_SECTIONS) if (sp[k] !== undefined) out.set(`${where}|spline.${k}`, sp[k]);
}

const copiedPrefab = (c: Obj): string | undefined => (isPlainObject(c['prefab']) && typeof c['prefab']['prefabId'] === 'string' ? c['prefab']['prefabId'] : undefined);

/**
 * The prefabs of a content block that hold a retired part, by id, each with
 * those parts: its own, and a nested copy of a prefab that holds one (a
 * variant is a nested copy of its base).
 */
function prefabsHolding(content: unknown): Map<string, Obj> {
  const out = new Map<string, Obj>();
  if (!isPlainObject(content)) return out;
  const prefabs = (Array.isArray(content['prefabs']) ? content['prefabs'] : []).filter(isPlainObject);
  const partsOf = (p: Obj): Obj[] => (Array.isArray(p['entities']) ? p['entities'] : []).filter((e): e is Obj => isPlainObject(e) && isPlainObject(e['components']));
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of prefabs) {
      const id = String(p['prefabId']);
      if (out.has(id)) continue;
      const parts: Items = new Map();
      for (const e of partsOf(p)) {
        const c = e['components'] as Obj;
        componentItems(c, `part ${String(e['localId'])}`, parts);
        const nested = copiedPrefab(c);
        if (nested !== undefined && out.has(nested)) parts.set(`part ${String(e['localId'])}|(a copy of prefab ${nested})`, out.get(nested));
      }
      if (parts.size > 0) {
        out.set(id, Object.fromEntries(parts));
        grew = true;
      }
    }
  }
  return out;
}

function sceneItems(scene: unknown, out: Items, content?: unknown): void {
  if (!isPlainObject(scene)) return;
  const sid = String(scene['sceneId']);
  let holding: Map<string, Obj> | null = null;
  for (const e of Array.isArray(scene['entities']) ? scene['entities'] : []) {
    if (!isPlainObject(e) || !isPlainObject(e['components'])) continue;
    const c = e['components'];
    componentItems(c, `${sid}|object ${String(e['id'])}`, out);
    // A placed copy of a prefab carries its parts: a copy of one holding a retired part is one more object holding it.
    const pid = copiedPrefab(c);
    if (pid === undefined) continue;
    holding ??= prefabsHolding(content);
    const parts = holding.get(pid);
    if (parts !== undefined) out.set(`${sid}|object ${String(e['id'])}|(a copy of prefab ${pid})`, parts);
  }
  const blocks = scene[RETIRED_SCENE_KEY];
  if (Array.isArray(blocks)) for (const b of blocks) if (isPlainObject(b)) out.set(`${sid}|cells of ${String(b['entityId'])}`, b);
}

function contentItems(content: unknown, out: Items): void {
  if (!isPlainObject(content)) return;
  for (const key of RETIRED_CONTENT_KEYS) {
    const list = content[key];
    if (Array.isArray(list)) list.forEach((v, i) => out.set(`${key} ${String(isPlainObject(v) ? (v[RETIRED_CONTENT_ENTRY_ID[key]] ?? i) : i)}`, v));
  }
  // A prefab is held to the rule as a scene object is: a copy placed from it would carry what it holds.
  for (const [id, parts] of prefabsHolding(content)) for (const [part, v] of Object.entries(parts)) out.set(`prefab|prefab ${id} ${part.replace('|', ' ')}`, v);
  for (const g of Array.isArray(content['graphs']) ? content['graphs'] : []) if (isPlainObject(g) && isRetiredGraphKind(g['kind'])) out.set(`graph ${String(g['graphId'])}`, g);
  const settings = content['settings'];
  if (isPlainObject(settings)) for (const k of RETIRED_SETTINGS) if (settings[k] !== undefined) out.set(`setting ${k}`, settings[k]);
  for (const b of Array.isArray(content['behaviors']) ? content['behaviors'] : []) {
    if (!isPlainObject(b) || !isPlainObject(b['graph'])) continue;
    for (const n of Array.isArray(b['graph']['nodes']) ? b['graph']['nodes'] : []) if (isPlainObject(n) && isRetiredNodeType(n['type'])) out.set(`node ${String(n['id'])} of script ${String(b['behaviorId'])}`, n);
  }
}

const same = (a: unknown, b: unknown): boolean => a === b || canonicalJsonText(a) === canonicalJsonText(b);

/** The refusal of an op that created or changed a retired item (null: it held to the rule). */
export function retiredFormatEdit(
  before: { scene: unknown; otherScene?: unknown; content?: unknown },
  after: { scene: unknown; otherScene?: unknown; content?: unknown },
): CommandError | null {
  const was: Items = new Map();
  sceneItems(before.scene, was, before.content);
  sceneItems(before.otherScene, was, before.content);
  const now: Items = new Map();
  sceneItems(after.scene, now, after.content);
  sceneItems(after.otherScene, now, after.content);
  if (after.content !== before.content) {
    contentItems(before.content, was);
    contentItems(after.content, now);
  }
  for (const [key, value] of now) {
    const old = was.get(key);
    if (old !== undefined && same(old, value)) continue;
    return retiredOpRefusal(key.split('|').slice(1).join(' ') || key);
  }
  return null;
}

/** The refusal naming what the op would have made or changed. */
export function retiredOpRefusal(what: string): CommandError {
  return {
    code: RETIRED_FORMAT_CODE,
    cls: 'validation',
    path: '/args',
    message: `${what} is a retired format (removed with the voxel world): it is kept as stored and can only be removed (deleteEntity, setComponent with value null, or deleting the entry); build with voxel worlds instead (tl_docs "${VOXEL_CHAPTER_TOPIC}")`.slice(0, 512),
  } as CommandError;
}
