/**
 * What the Inspector shows and offers when several objects are chosen, pure:
 * the other objects' values of each field (a field whose values differ is
 * drawn as such), how many of them carry a component, and the components
 * that can be added to at least one of them.
 */
import type { ComponentDescriptor, DescriptorRegistry } from '@thirdlight/project-model';

import { addEntries, fieldFits, getAt, type AddEntry, type FieldPath } from './descriptor-fields';
import type { ProjectedEntity } from './projection';

type ObjectParts = Pick<ProjectedEntity, 'id' | 'components'>;

/** The behavior an object's script component names (the objects of one script are edited together). */
const scriptOf = (o: ObjectParts): unknown => (o.components['behavior'] as { behaviorId?: unknown } | undefined)?.behaviorId;

/** The chosen objects an edit of a component reaches: the ones that carry it (a script: the same script as the object shown, the first). */
export function carriers<T extends ObjectParts>(chosen: readonly T[], component: string): T[] {
  const [shown] = chosen;
  if (shown === undefined) return [];
  return chosen.filter((o) => o.components[component] !== undefined && (component !== 'behavior' || scriptOf(o) === scriptOf(shown)));
}

/** What an object draws: a box, or a model (or the piece of one) whose own materials name its slots; null when no material goes on it. */
export function drawnShape(o: ProjectedEntity): string | null {
  if (o.kind === 'box') return 'box';
  const assetId = o.assetId ?? o.instances?.assetId;
  return assetId === undefined ? null : `${assetId}|${o.piece ?? o.instances?.piece ?? ''}`;
}

/**
 * The chosen objects an edit of a material slot goes to: "all materials"
 * (`*`) to every one that draws something, a named slot to the ones that draw
 * the same model as the object shown (its file names the slot).
 */
export function slotHolders(chosen: readonly ProjectedEntity[], slot: string): ProjectedEntity[] {
  const [shown] = chosen;
  if (shown === undefined) return [];
  const shape = drawnShape(shown);
  return chosen.filter((o) => (slot === '*' ? drawnShape(o) !== null : shape !== null && drawnShape(o) === shape));
}

/** The values a field has in the chosen objects beside the one shown. */
export interface OtherValues {
  /** The stored values of the field, for the objects it applies to (undefined: absent, its default). */
  at(component: string, path: FieldPath): readonly unknown[];
}

/**
 * The other chosen objects' values, read by component and field. Objects that
 * hold the same value of a component are read once, so a field of a thousand
 * equal lamps is compared once.
 */
export function otherValues(components: readonly ComponentDescriptor[], chosen: readonly ObjectParts[], alwaysShown: Readonly<Record<string, readonly string[]>> = {}): OtherValues {
  const [shown] = chosen;
  const distinct = new Map<string, readonly unknown[]>();
  const valuesOf = (component: string): readonly unknown[] => {
    let values = distinct.get(component);
    if (values === undefined) {
      const seen = new Map<string, unknown>();
      for (const o of carriers(chosen, component).slice(1)) seen.set(JSON.stringify(o.components[component]), o.components[component]);
      values = [...seen.values()];
      distinct.set(component, values);
    }
    return values;
  };
  return {
    at(component, path) {
      const desc = components.find((c) => c.name === component);
      if (desc === undefined || shown === undefined || shown.components[component] === undefined) return [];
      return valuesOf(component)
        .filter((v) => fieldFits(desc.value, v, path, shown.components[component], alwaysShown[component]))
        .map((v) => getAt(v, path));
    },
  };
}

/** One "+ Add component" entry for the chosen objects: offered when at least one of them can take it. */
export interface SelectionAddEntry extends AddEntry {
  /** The objects that can take it, by id. */
  readonly takers: readonly string[];
}

/** An object's component names as one text, kept while its components stay as they are (the list is made again with every draw). */
const nameKeys = new WeakMap<object, string>();
function nameKeyOf(components: Readonly<Record<string, unknown>>): string {
  let key = nameKeys.get(components);
  if (key === undefined) nameKeys.set(components, (key = Object.keys(components).sort().join('\n')));
  return key;
}

/**
 * The "+ Add component" list for the chosen objects (folders carry none and
 * are left out; with no object left, every entry is listed and none offered).
 * An entry only some of them can take says how many; one none can take gives
 * the reason of the object shown (the first).
 */
export function selectionAddEntries(reg: DescriptorRegistry, chosen: readonly (ObjectParts & Pick<ProjectedEntity, 'kind'>)[]): SelectionAddEntry[] {
  const objects = chosen.filter((o) => o.kind !== 'folder');
  // The list depends on the components an object carries only: made once for each different set of them.
  const sets = new Map<string, { entries: AddEntry[]; ids: string[] }>();
  for (const o of objects) {
    const key = nameKeyOf(o.components);
    const same = sets.get(key);
    if (same !== undefined) same.ids.push(o.id);
    else sets.set(key, { entries: addEntries(reg, new Set(Object.keys(o.components))), ids: [o.id] });
  }
  const all = [...sets.values()];
  return (all[0]?.entries ?? addEntries(reg, new Set())).map((entry, i) => {
    const takers = all.flatMap((s) => (s.entries[i]!.enabled ? s.ids : []));
    if (takers.length === 0) return { ...entry, takers, enabled: false, reason: entry.reason ?? 'no object is chosen' };
    return { ...entry, takers, enabled: true, reason: null, label: takers.length < objects.length ? `${entry.label} (${takers.length} of ${objects.length})` : entry.label };
  });
}
