/**
 * Component fields that name another object (a camera's target, the path a
 * rail rides, a socket's model). Inside a prefab such a value may name a part
 * of the prefab by its local id; every copy (placed, spawned, a live block's
 * object) then names its own part, as a script's object property does. A
 * value naming anything else (an object of the scene) is kept as written.
 *
 * Paths are relative to an object's components. The descriptors' entity
 * fields are the source; a test keeps this list equal to them.
 */

import { isPlainObject } from '@thirdlight/shared';
import type { PrefabOverride } from './prefab-links';

export const COMPONENT_ENTITY_REFS: readonly string[] = Object.freeze([
  'virtualCamera/target',
  'virtualCamera/path',
  'cameraRegion/camera',
  'socketAttach/target',
  'viewAttach/camera',
  'animator/lookAt/target',
  'trigger/sceneTransition/spawn',
  'blockFootprint/layer',
]);

/** The value at a `/`-joined path under `root` (undefined when it is not there). */
export function valueAtPath(root: Record<string, unknown>, path: string): unknown {
  let at: unknown = root;
  for (const seg of path.split('/')) {
    if (!isPlainObject(at)) return undefined;
    at = at[seg];
  }
  return at;
}

/** Set the value at a path whose parent exists (a no-op otherwise). */
export function setValueAtPath(root: Record<string, unknown>, path: string, value: unknown): void {
  const segs = path.split('/');
  let at: unknown = root;
  for (const seg of segs.slice(0, -1)) {
    if (!isPlainObject(at)) return;
    at = at[seg];
  }
  if (isPlainObject(at)) at[segs[segs.length - 1] as string] = value;
}

/** The component reference paths whose value names an object `names` knows. */
export function componentRefsNaming(components: Record<string, unknown>, names: (id: string) => boolean): string[] {
  const out: string[] = [];
  for (const path of COMPONENT_ENTITY_REFS) {
    const v = valueAtPath(components, path);
    if (typeof v === 'string' && names(v)) out.push(path);
  }
  return out;
}

/** Map every component reference `map` knows (in place); the others stay. */
export function mapComponentRefs(components: Record<string, unknown>, map: (id: string) => string | undefined): void {
  for (const path of COMPONENT_ENTITY_REFS) {
    const v = valueAtPath(components, path);
    if (typeof v !== 'string') continue;
    const to = map(v);
    if (to !== undefined) setValueAtPath(components, path, to);
  }
}

/**
 * An override's value with the component references in it mapped (`path`
 * relative to the components: a whole component, an object in it, or the
 * reference itself). Values that hold no reference come back unchanged.
 */
function mapRefsInValue(path: string, value: unknown, map: (id: string) => string | undefined): unknown {
  let out = value;
  for (const ref of COMPONENT_ENTITY_REFS) {
    if (ref === path) {
      const to = typeof value === 'string' ? map(value) : undefined;
      return to ?? value;
    }
    if (!ref.startsWith(`${path}/`) || !isPlainObject(out)) continue;
    const rest = ref.slice(path.length + 1);
    const v = valueAtPath(out, rest);
    const to = typeof v === 'string' ? map(v) : undefined;
    if (to === undefined) continue;
    if (out === value) out = structuredClone(value);
    setValueAtPath(out as Record<string, unknown>, rest, to);
  }
  return out;
}

/**
 * A linked copy's override with every object its value names mapped: an
 * object property of a script (`refKeys`: the keys of those) and a component
 * reference (a camera's target). The same override when it names none `map`
 * knows.
 */
export function mapOverrideRefs(o: PrefabOverride, map: (id: string) => string | undefined, refKeys: ReadonlySet<string>): PrefabOverride {
  if (!('value' in o)) return o;
  const segs = o.path.split('/');
  if (segs[0] !== 'components') return o;
  if (segs[1] !== 'behavior') return { ...o, value: mapRefsInValue(segs.slice(1).join('/'), o.value, map) };
  const one = (v: unknown): unknown => (typeof v === 'string' ? (map(v) ?? v) : v);
  const all = (values: unknown): unknown => (isPlainObject(values) ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, refKeys.has(k) ? one(v) : v])) : values);
  // One value, every value, or the whole component.
  if (segs.length === 4 && segs[2] === 'values') return refKeys.has(segs[3] as string) ? { ...o, value: one(o.value) } : o;
  if (segs.length === 3 && segs[2] === 'values') return { ...o, value: all(o.value) };
  return segs.length === 2 && isPlainObject(o.value) ? { ...o, value: { ...o.value, values: all(o.value['values']) } } : o;
}
