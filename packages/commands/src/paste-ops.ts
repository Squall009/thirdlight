/**
 * `pasteEntities`: create copies of full entity values — the editor's
 * Duplicate and Copy/Paste, also across scenes — in one transaction (one
 * undo). Objects named by id are read into values first (`copy-values.ts`).
 *
 * The given entities keep their relative hierarchy: an entity whose
 * `parentId` names another given entity stays its child. Every copy gets a new
 * id (the usual derived prefix). References that point inside the copy name
 * the copies (a camera's target, a script's object property, a trigger's
 * spawn; a part of a copied prefab copy is the new copy's part, in what the
 * copy overrides too); references outside it are kept as they are, and the
 * result must validate like any other edit. The roots go under
 * `args.parentId` when it is given (null = scene root), where they stay where
 * they are in the world, else under their own `parentId`. `offset` moves the
 * copies in the world.
 */

import { isPrefabLink, mapComponentRefs, mapOverrideRefs, prefabPartId, type EntityV3, type TransformComponent } from '@thirdlight/project-model';

import { fieldUnexpected, fieldValue, idExhaustion, type CommandError } from './errors';
import { committedOf, deepClone, derivedPrefix, entitiesById, gateResultState, idAllocator, type OpOutcome } from './ops';
import { locateCopies, objectPropertyKeys } from './prefab-copy-edit';
import type { ContentDocument, PastedObject, PasteEntitiesArgs, PasteEntitiesChange, SceneDocument } from './types';
import { entityIdsError } from './validate-selection';
import { localUnder, type HierarchyNode } from './world-transform';

/** The given objects, parents before children: the roots first, then what is under them. Null: the parent links form a cycle. */
function parentsFirst(given: readonly PastedObject[]): { ordered: PastedObject[]; roots: PastedObject[] } | null {
  const ids = new Set(given.map((e) => e.id));
  const children = new Map<string, PastedObject[]>();
  const roots: PastedObject[] = [];
  for (const e of given) {
    if (e.parentId !== undefined && ids.has(e.parentId)) (children.get(e.parentId) ?? children.set(e.parentId, []).get(e.parentId)!).push(e);
    else roots.push(e);
  }
  const ordered = [...roots];
  for (let i = 0; i < ordered.length; i += 1) for (const c of children.get((ordered[i] as PastedObject).id) ?? []) ordered.push(c);
  return ordered.length === given.length ? { ordered, roots } : null;
}

/**
 * What an id inside the copied values names in the copies: a copied object's
 * copy, a part of a copied prefab copy as the new copy's part, or (undefined)
 * something that was not copied.
 */
function copiedNames(given: readonly PastedObject[], newIds: ReadonlyMap<string, string>, content: ContentDocument | undefined): (id: string) => string | undefined {
  // The prefab copies are only made to find a part some value names.
  let copies: ReturnType<typeof locateCopies> | undefined;
  return (id) => {
    const own = newIds.get(id);
    if (own !== undefined) return own;
    copies ??= locateCopies({ entities: given } as unknown as SceneDocument, content);
    const part = copies?.find(id) ?? null;
    return part === null ? undefined : prefabPartId(newIds.get(part.copyId) as string, part.key);
  };
}

/** Whether a given transform is whole (a malformed one is the result check's to refuse). */
function isTransform(t: unknown): t is TransformComponent {
  const v = t as Partial<TransformComponent> | undefined;
  const numbers = (list: unknown, n: number): boolean => Array.isArray(list) && list.length === n && list.every((x) => typeof x === 'number' && Number.isFinite(x));
  return typeof v === 'object' && v !== null && numbers(v.position, 3) && numbers(v.rotation, 4) && numbers(v.scale, 3);
}

/** A copied value's references mapped (in place), and its prefab link made a new copy's: its parts take ids of their own. */
function mapRefs(components: Record<string, unknown>, map: (id: string) => string | undefined, objectKeys: ReadonlySet<string>): void {
  mapComponentRefs(components, map);
  const values = (components['behavior'] as { values?: Record<string, unknown> } | undefined)?.values;
  if (values !== undefined) for (const [k, v] of Object.entries(values)) if (typeof v === 'string') values[k] = map(v) ?? v;
  const link = components['prefab'];
  if (!isPrefabLink(link)) return;
  const { partIds: _p, ...own } = link;
  void _p;
  components['prefab'] = own.overrides === undefined ? own : { ...own, overrides: own.overrides.map((o) => mapOverrideRefs(o, map, objectKeys)) };
}

export function applyPasteEntities(scene: SceneDocument, args: PasteEntitiesArgs, content?: ContentDocument, reservedIds?: ReadonlySet<string>): OpOutcome {
  const given = args.entities ?? [];
  if (new Set(given.map((e) => e.id)).size !== given.length) return { ok: false, error: fieldValue('/args/entities', given.length, 'distinct entity ids', 'two given entities share an id') };
  const order = parentsFirst(given);
  if (order === null) return { ok: false, error: fieldValue('/args/entities', given.length, 'an acyclic set of entities', 'the given parent links form a cycle') };
  const roots = new Set(order.roots);

  // New ids (unique in this scene and across the project).
  const allocate = idAllocator(scene, reservedIds);
  const newIds = new Map<string, string>();
  for (const e of order.ordered) {
    const prefix = e.components['folder'] !== undefined ? 'folder' : derivedPrefix(e.components);
    const id = allocate(prefix);
    if (id === undefined) return { ok: false, error: idExhaustion(prefix) };
    newIds.set(e.id, id);
  }

  const inScene = entitiesById(scene) as ReadonlyMap<string, HierarchyNode>;
  const map = copiedNames(given, newIds, content);
  const objectKeys = objectPropertyKeys(content);
  /** Copied folders with only folders above them: what is in them stands in the world as a root does. */
  const folders = new Set<string>();
  const created: PastedObject[] = [];
  for (const e of order.ordered) {
    const copy = deepClone(e);
    const own = e.parentId ?? null;
    const isRoot = roots.has(e);
    const parent = isRoot ? (args.parentId !== undefined ? args.parentId : own) : (newIds.get(own as string) as string);
    copy.id = newIds.get(e.id) as string;
    if (parent === null) delete copy.parentId;
    else copy.parentId = parent;
    // An object added under a copy's part keeps that part only while it stays under the same copy.
    if (isRoot && parent !== own) delete copy['parentPart'];
    const comps = copy.components;
    if (comps['camera'] !== undefined) {
      return { ok: false, error: fieldValue('/args/entities', e.id, 'entities without a camera', 'a scene has one camera; copy the objects without it') };
    }
    mapRefs(comps, map, objectKeys);
    if (isRoot || folders.has(own as string)) {
      const local = comps['transform'];
      if (local === undefined) folders.add(e.id);
      // A root under another parent stays where it is in the world; one whose parent this scene has not stands where its transform says.
      else if (isTransform(local)) comps['transform'] = localUnder(inScene, local, isRoot && own !== null && inScene.has(own) ? own : null, isRoot ? parent : null, args.offset) ?? local;
    }
    created.push(copy);
  }

  const result = { ...scene, revision: scene.revision + 1, entities: [...scene.entities, ...(created as unknown as SceneDocument['entities'])] };
  const gate = gateResultState({ scene, content }, result, content);
  if (!gate.ok) return gate;
  const committed: EntityV3[] = committedOf(gate.scene, created);
  const copies = order.roots.map((e) => ({ from: e.id, id: newIds.get(e.id) as string }));
  const change: PasteEntitiesChange = { type: 'pasteEntities', entities: committed as unknown as PasteEntitiesChange['entities'] };
  return { ok: true, op: { scene: gate.scene, change, inverse: { kind: 'removeEntities', ids: committed.map((c) => c.id) }, createdId: copies[0]?.id as string, copies } };
}

const PASTE_FIELDS = ['entities', 'entityIds', 'parentId', 'offset'];

/** Why `entities` is no list of values to paste (null: it is one). No count: a whole selection pastes in one command, bounded by the request's bytes. */
function valuesError(entities: unknown): CommandError | null {
  if (!Array.isArray(entities) || entities.length < 1) return fieldValue('/args/entities', Array.isArray(entities) ? entities.length : entities, 'array of entity values', 'a paste creates at least one entity');
  for (let i = 0; i < entities.length; i += 1) {
    const e = entities[i] as Record<string, unknown> | null;
    if (typeof e !== 'object' || e === null || Array.isArray(e) || typeof e['id'] !== 'string' || typeof e['components'] !== 'object' || e['components'] === null) {
      return fieldValue(`/args/entities/${i}`, e, 'an entity value { id, components, ... }', 'each pasted entity is a full entity value');
    }
  }
  return null;
}

/** Arg validation for `pasteEntities` (shape only; values are the model's job). */
export function validatePasteArgs(args: Record<string, unknown>):
  | { ok: true; args: PasteEntitiesArgs }
  | { ok: false; error: CommandError } {
  for (const key of Object.keys(args)) if (!PASTE_FIELDS.includes(key)) return { ok: false, error: fieldUnexpected(`/args/${key}`, key, 'entities or entityIds, parentId (optional), offset (optional)') };
  const { entities, entityIds, parentId, offset } = args;
  if (entities !== undefined && entityIds !== undefined) return { ok: false, error: fieldUnexpected('/args/entityIds', 'entityIds', 'entities (values) or entityIds (objects of the project), one of the two') };
  const bad = entityIds !== undefined ? entityIdsError(entityIds) : valuesError(entities);
  if (bad !== null) return { ok: false, error: bad };
  if (parentId !== undefined && parentId !== null && typeof parentId !== 'string') {
    return { ok: false, error: fieldValue('/args/parentId', parentId, 'an entity id or null', 'parentId names the parent of the pasted roots') };
  }
  if (offset !== undefined && (!Array.isArray(offset) || offset.length !== 3 || !offset.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e6))) {
    return { ok: false, error: fieldValue('/args/offset', offset, '[x, y, z] finite numbers', 'offset moves the pasted roots') };
  }
  return {
    ok: true,
    args: {
      ...(entityIds !== undefined ? { entityIds: entityIds as string[] } : { entities: entities as PastedObject[] }),
      ...(parentId !== undefined ? { parentId: parentId as string | null } : {}),
      ...(offset !== undefined ? { offset: offset as [number, number, number] } : {}),
    },
  };
}
