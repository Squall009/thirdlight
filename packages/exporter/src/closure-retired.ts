/**
 * Play and the export build a game without the formats the voxel world
 * retired (project-model retired-formats.ts): the project keeps them as
 * stored, but nothing draws, simulates, collides, streams or ships them. The
 * build reads the scenes and the content through these views, so no later
 * stage sees a block layer, a terrain, generated architecture, block types,
 * cell fields, stamps, level kits, their graphs, settings or a spline's
 * terrain and scatter sections, in a scene object or a prefab's part.
 *
 * A view is made once per document object (the captured documents are
 * frozen and shared between builds), so a build remembered from an earlier
 * one keeps finding its scenes by identity.
 */
import { RETIRED_COMPONENTS, RETIRED_CONTENT_KEYS, RETIRED_SCENE_KEY, RETIRED_SETTINGS, RETIRED_SPLINE_SECTIONS, isRetiredGraphKind } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

type Obj = Record<string, unknown>;

const sceneViews = new WeakMap<object, unknown>();
const contentViews = new WeakMap<object, unknown>();

/** Components that only dress another one: they go when nothing they dress is left. */
const MATERIAL_HOSTS = ['model', 'box', 'instances', 'spline'] as const;

function entityWithout(e: Obj): Obj {
  const c = e['components'];
  if (!isPlainObject(c)) return e;
  const holds = RETIRED_COMPONENTS.some((k) => c[k] !== undefined) || (isPlainObject(c['spline']) && RETIRED_SPLINE_SECTIONS.some((k) => (c['spline'] as Obj)[k] !== undefined));
  if (!holds) return e;
  const out: Obj = {};
  for (const [k, v] of Object.entries(c)) if (!(RETIRED_COMPONENTS as readonly string[]).includes(k)) out[k] = v;
  if (isPlainObject(out['spline'])) out['spline'] = Object.fromEntries(Object.entries(out['spline']).filter(([k]) => !(RETIRED_SPLINE_SECTIONS as readonly string[]).includes(k)));
  // A terrain's or generated architecture's materials and painted paths had nothing else to dress.
  if (!MATERIAL_HOSTS.some((k) => out[k] !== undefined)) {
    delete out['materials'];
    delete out['materialParams'];
  }
  // Paint along generated architecture's paths had nothing else to paint.
  const vp = out['vertexPaint'];
  if (c['architecture'] !== undefined && isPlainObject(vp) && vp['paths'] !== undefined) {
    if (vp['meshes'] === undefined) delete out['vertexPaint'];
    else out['vertexPaint'] = { meshes: vp['meshes'] };
  }
  return { ...e, components: out };
}

/** A prefab as the build reads it: its parts without the retired formats (itself when none holds one). */
function prefabWithout(p: unknown): unknown {
  if (!isPlainObject(p) || !Array.isArray(p['entities'])) return p;
  const parts = p['entities'] as unknown[];
  const out = parts.map((e) => (isPlainObject(e) ? entityWithout(e) : e));
  return out.some((e, i) => e !== parts[i]) ? { ...p, entities: out } : p;
}

/** A scene (stored or merged) as the build reads it: without the retired formats. */
export function sceneWithoutRetired<T>(scene: T): T {
  if (!isPlainObject(scene)) return scene;
  const hit = sceneViews.get(scene);
  if (hit !== undefined) return hit as T;
  const entities = Array.isArray(scene['entities']) ? (scene['entities'] as unknown[]) : null;
  const ents = entities?.map((e) => (isPlainObject(e) ? entityWithout(e) : e)) ?? null;
  const changed = scene[RETIRED_SCENE_KEY] !== undefined || (ents !== null && ents.some((e, i) => e !== entities![i]));
  let view: Obj = scene;
  if (changed) {
    const { [RETIRED_SCENE_KEY]: _blocks, ...rest } = scene;
    const made = { ...rest, ...(ents !== null ? { entities: ents } : {}) };
    view = Object.isFrozen(scene) ? Object.freeze(made) : made;
  }
  sceneViews.set(scene, view);
  return view as T;
}

/** The content block as the build reads it: without the retired lists, graphs and settings. */
export function contentWithoutRetired<T>(content: T): T {
  if (!isPlainObject(content)) return content;
  const hit = contentViews.get(content);
  if (hit !== undefined) return hit as T;
  const graphs = Array.isArray(content['graphs']) ? (content['graphs'] as unknown[]) : null;
  const settings = isPlainObject(content['settings']) ? content['settings'] : null;
  const prefabs = Array.isArray(content['prefabs']) ? (content['prefabs'] as unknown[]) : null;
  const stripped = prefabs?.map(prefabWithout) ?? null;
  const changed =
    RETIRED_CONTENT_KEYS.some((k) => content[k] !== undefined) ||
    (graphs?.some((g) => isPlainObject(g) && isRetiredGraphKind(g['kind'])) ?? false) ||
    (settings !== null && RETIRED_SETTINGS.some((k) => settings[k] !== undefined)) ||
    (stripped !== null && stripped.some((p, i) => p !== prefabs![i]));
  let view: Obj = content;
  if (changed) {
    const out: Obj = {};
    for (const [k, v] of Object.entries(content)) if (!(RETIRED_CONTENT_KEYS as readonly string[]).includes(k)) out[k] = v;
    if (graphs !== null) out['graphs'] = graphs.filter((g) => !(isPlainObject(g) && isRetiredGraphKind(g['kind'])));
    if (settings !== null) out['settings'] = Object.fromEntries(Object.entries(settings).filter(([k]) => !(RETIRED_SETTINGS as readonly string[]).includes(k)));
    if (stripped !== null) out['prefabs'] = stripped;
    // Frozen like the captured block it stands for (the build remembers its derivations by a frozen content).
    view = Object.isFrozen(content) ? Object.freeze(out) : out;
  }
  contentViews.set(content, view);
  return view as T;
}

/** A build's input without the retired formats: its merged scene, its scenes and its content. */
export function closureInputWithoutRetired<T extends { scene: unknown; content: unknown; scenes?: readonly unknown[] }>(stored: T): T {
  return { ...stored, scene: sceneWithoutRetired(stored.scene), content: contentWithoutRetired(stored.content), ...(stored.scenes !== undefined ? { scenes: stored.scenes.map(sceneWithoutRetired) } : {}) };
}
