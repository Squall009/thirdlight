/**
 * The Problems lines of what a project still holds of the formats the voxel
 * world retired (retired-formats.ts): one line a scene and kind naming its
 * objects, one a content kind naming its entries, in a fixed order. They are
 * computed from the project as it is, so a line goes when the last of its
 * kind does (an object deleted, a component removed, an entry deleted) and
 * changes when what it names does.
 *
 * Each line says what was removed and where, that nothing draws or collides
 * with it, that its data is kept as stored, and where the voxel chapter of the
 * manual is. The names come last: the log keeps a line's first 256
 * characters.
 */
import { isPlainObject } from '@thirdlight/shared';

import { RETIRED_CONTENT_KEYS, RETIRED_GRAPH_KINDS, RETIRED_SETTINGS, RETIRED_SPLINE_SECTIONS, VOXEL_CHAPTER_TOPIC, isRetiredNodeType, type RetiredContentKey } from './retired-formats';
import { namedList } from './upgrade-linked-copies';

/** The problem code of the lines (their source is `retired-systems`). */
export const RETIRED_SYSTEMS_PROBLEM = 'retired_systems';

const KEPT = `data kept as stored; rebuild with voxel worlds (tl_docs "${VOXEL_CHAPTER_TOPIC}")`;

/** The scene kinds, in their line order: what it was, and what it does now. */
const SCENE_KINDS: readonly { readonly kind: string; readonly what: string; readonly now: string; readonly has: (c: Record<string, unknown>) => boolean }[] = [
  { kind: 'blockLayer', what: 'Block layers were removed', now: 'nothing draws or collides with them', has: (c) => c['blockLayer'] !== undefined },
  { kind: 'blockFootprint', what: 'Block footprints were removed', now: 'the props stay, the footprints do nothing', has: (c) => c['blockFootprint'] !== undefined },
  { kind: 'terrain', what: 'Heightfield terrain was removed', now: 'nothing draws or collides with it', has: (c) => c['terrain'] !== undefined },
  { kind: 'architecture', what: 'Generated architecture was removed', now: 'nothing draws or collides with it', has: (c) => c['architecture'] !== undefined },
  {
    kind: 'spline',
    what: 'Spline terrain and scatter sections were removed',
    now: 'the splines stay, the sections do nothing',
    has: (c) => isPlainObject(c['spline']) && RETIRED_SPLINE_SECTIONS.some((k) => (c['spline'] as Record<string, unknown>)[k] !== undefined),
  },
];

const CONTENT_KINDS: Readonly<Record<RetiredContentKey, { readonly what: string; readonly idOf: (e: Record<string, unknown>) => unknown }>> = {
  blockTypes: { what: 'Block types were removed', idOf: (e) => e['blockId'] },
  cellFields: { what: 'Block cell fields were removed', idOf: (e) => e['key'] },
  blockStamps: { what: 'Block stamps were removed', idOf: (e) => e['stampId'] },
  kits: { what: 'Level kits were removed', idOf: (e) => e['kitId'] },
};

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** The project's retired-systems lines (none: it holds none of them). */
export function retiredSystemsProblemLines(scenes: readonly unknown[], content: unknown): string[] {
  const lines: string[] = [];
  for (const sc of scenes) {
    if (!isPlainObject(sc) || !Array.isArray(sc['entities'])) continue;
    const sceneId = String(sc['sceneId']);
    for (const k of SCENE_KINDS) {
      const ids = (sc['entities'] as unknown[]).filter((e) => isPlainObject(e) && isPlainObject(e['components']) && k.has(e['components'] as Record<string, unknown>)).map((e) => String((e as Record<string, unknown>)['id']));
      if (ids.length > 0) lines.push(`${k.what} with the voxel world (scene "${sceneId}", ${count(ids.length, 'object', 'objects')}): ${k.now}; ${KEPT}. ${namedList(ids)}`);
    }
  }
  const c = isPlainObject(content) ? content : {};
  for (const key of RETIRED_CONTENT_KEYS) {
    const list = Array.isArray(c[key]) ? (c[key] as unknown[]).filter(isPlainObject) : [];
    if (list.length === 0) continue;
    const t = CONTENT_KINDS[key];
    lines.push(`${t.what} with the voxel world (${count(list.length, 'entry', 'entries')}): nothing draws or collides with them; ${KEPT}. ${namedList(list.map((e) => String(t.idOf(e))))}`);
  }
  const graphs = Array.isArray(c['graphs']) ? (c['graphs'] as unknown[]).filter(isPlainObject) : [];
  for (const kind of RETIRED_GRAPH_KINDS) {
    const ids = graphs.filter((g) => g['kind'] === kind).map((g) => String(g['graphId']));
    if (ids.length > 0) lines.push(`Generated architecture's ${kind} graphs were removed with the voxel world (${count(ids.length, 'graph', 'graphs')}): nothing reads them; ${KEPT}. ${namedList(ids)}`);
  }
  const settings = isPlainObject(c['settings']) ? c['settings'] : {};
  const held = RETIRED_SETTINGS.filter((k) => settings[k] !== undefined);
  if (held.length > 0) lines.push(`Settings of the removed block layers and world streaming were removed with the voxel world (${count(held.length, 'setting', 'settings')}): nothing reads them; ${KEPT}. ${namedList([...held])}`);
  const behaviors = Array.isArray(c['behaviors']) ? (c['behaviors'] as unknown[]).filter(isPlainObject) : [];
  const scripts = behaviors.filter((b) => isPlainObject(b['graph']) && Array.isArray((b['graph'] as Record<string, unknown>)['nodes']) && ((b['graph'] as Record<string, unknown>)['nodes'] as unknown[]).some((n) => isPlainObject(n) && isRetiredNodeType(n['type']))).map((b) => String(b['behaviorId']));
  if (scripts.length > 0) lines.push(`Visual scripts hold nodes of block layers, terrain surfaces or scatter, removed with the voxel world (${count(scripts.length, 'script', 'scripts')}): they do not compile until the nodes go; ${KEPT}. ${namedList(scripts)}`);
  return lines;
}
