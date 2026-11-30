/**
 * No command creates or edits a format the voxel world retired (project-model
 * retired-formats.ts); removing one is allowed, so a project can be cleaned
 * up by hand (`deleteEntity`, `setComponent` with value null, deleting a
 * content entry or a graph) and its Problems lines go.
 *
 * Checked on what an op did rather than on its arguments, so every path is
 * held to it (a paste, a prefab, a pack's command, a footprint that followed
 * a prop): every retired item the op leaves must be one the project already
 * held, unchanged and where it was. Undo and redo put back what was there and
 * are not checked.
 */
import {
  RETIRED_COMPONENTS,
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

/** The id an entry of a retired content list goes by (its index when it has none). */
const ENTRY_ID: Readonly<Record<string, string>> = { blockTypes: 'blockId', cellFields: 'key', blockStamps: 'stampId', kits: 'kitId' };

function sceneItems(scene: unknown, out: Items): void {
  if (!isPlainObject(scene)) return;
  const sid = String(scene['sceneId']);
  for (const e of Array.isArray(scene['entities']) ? scene['entities'] : []) {
    if (!isPlainObject(e) || !isPlainObject(e['components'])) continue;
    const c = e['components'];
    const id = String(e['id']);
    for (const name of RETIRED_COMPONENTS) if (c[name] !== undefined) out.set(`${sid}|object ${id}|${name}`, c[name]);
    const sp = c['spline'];
    if (isPlainObject(sp)) for (const k of RETIRED_SPLINE_SECTIONS) if (sp[k] !== undefined) out.set(`${sid}|object ${id}|spline.${k}`, sp[k]);
  }
  const blocks = scene[RETIRED_SCENE_KEY];
  if (Array.isArray(blocks)) for (const b of blocks) if (isPlainObject(b)) out.set(`${sid}|cells of ${String(b['entityId'])}`, b);
}

function contentItems(content: unknown, out: Items): void {
  if (!isPlainObject(content)) return;
  for (const key of RETIRED_CONTENT_KEYS) {
    const list = content[key];
    if (Array.isArray(list)) list.forEach((v, i) => out.set(`${key} ${String(isPlainObject(v) ? (v[ENTRY_ID[key]!] ?? i) : i)}`, v));
  }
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
  sceneItems(before.scene, was);
  sceneItems(before.otherScene, was);
  const now: Items = new Map();
  sceneItems(after.scene, now);
  sceneItems(after.otherScene, now);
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
