/**
 * Copying objects of a scene: their values as `pasteEntities` takes them.
 * One reading for Duplicate (the command names the objects, `entityIds`), for
 * a copy into another scene, and for what the editor's Copy keeps.
 *
 * Everything under a copied object comes along. A linked prefab copy stays
 * one, as in Unity and Godot: its stored root is copied with its overrides,
 * and what hangs from one of its parts keeps that part. A part copied without
 * its copy's root is an ordinary object (it is no part of a prefab any more);
 * a copy nested in the prefab stays a copy of its own prefab, with what it is
 * changed to there.
 */
import { copyNames } from '@thirdlight/shared';
import { isPrefabLink, relinkCopy, type AssemblyEntity, type EntityV3 } from '@thirdlight/project-model';
import { NAME_MAX } from '@thirdlight/project-model/limits';

import { entityNotFound, type CommandError } from './errors';
import { deepClone, entitiesById } from './ops';
import { contentOf } from './content-ops';
import { expandCopies, locateCopies, type CopyLocator } from './prefab-copy-edit';
import type { ContentDocument, PastedObject, PasteEntitiesArgs, SceneDocument } from './types';
import { worldKeepingLocal, type HierarchyNode } from './world-transform';

type Obj = Record<string, unknown>;

/** The copied objects of one scene, read once. */
interface ObjectCopies {
  /** Their values and those of everything under them, in document order. */
  values: PastedObject[];
  /** The ones no other copied object is above. */
  roots: ReadonlySet<string>;
  /** The scene they are in, by id, with the prefab copies the copied parts belong to assembled. */
  byId: ReadonlyMap<string, HierarchyNode>;
}

const linkOf = (e: { components: object }): unknown => (e.components as { prefab?: unknown }).prefab;

/** The ids of these objects and of everything under them. */
function withAllUnder(entities: readonly { id: string; parentId?: string }[], ids: Iterable<string>): Set<string> {
  const children = new Map<string, string[]>();
  for (const e of entities) if (e.parentId !== undefined) (children.get(e.parentId) ?? children.set(e.parentId, []).get(e.parentId)!).push(e.id);
  const out = new Set<string>();
  const left = [...ids];
  for (let id = left.pop(); id !== undefined; id = left.pop()) {
    if (out.has(id)) continue;
    out.add(id);
    for (const child of children.get(id) ?? []) left.push(child);
  }
  return out;
}

/**
 * The scene as the objects are copied from it: the prefab copies some part of
 * which is copied without its root, and those a copied object hangs from, are
 * assembled into plain objects; every other copy is its stored root.
 */
function sceneToCopyFrom(scene: SceneDocument, loc: CopyLocator | null, ids: readonly string[]): { ok: true; entities: readonly EntityV3[]; inside: Set<string>; assembled: ReadonlySet<string> } | { ok: false; error: CommandError } {
  const stored = entitiesById(scene);
  const assembled = new Set<string>();
  for (const id of ids) {
    const e = stored.get(id) as (EntityV3 & { parentPart?: string }) | undefined;
    if (e?.parentPart !== undefined && e.parentId !== undefined) assembled.add(e.parentId);
    if (e !== undefined) continue;
    const part = loc?.find(id) ?? null;
    if (part === null) return { ok: false, error: entityNotFound(id) };
    assembled.add(part.copyId);
  }
  for (;;) {
    const entities = loc === null || assembled.size === 0 ? (scene.entities as EntityV3[]) : expandCopies(scene, loc, assembled);
    const inside = withAllUnder(entities, ids);
    // A copy that comes along whole is copied as a copy: the parts named in it are its own.
    const whole = [...assembled].filter((id) => inside.has(id));
    if (whole.length === 0) return { ok: true, entities, inside, assembled };
    for (const id of whole) assembled.delete(id);
  }
}

/**
 * The nested copies among the parts of an assembled copy, linked to their own
 * prefabs again: the value of each one's root, and for each of its parts the
 * root and key an object hanging from it names.
 */
function nestedCopies(content: ContentDocument | undefined, loc: CopyLocator, copyId: string, byId: ReadonlyMap<string, EntityV3>, inside: ReadonlySet<string>, out: { linked: Map<string, Obj>; parts: Map<string, { copyId: string; key: string }> }): void {
  const rootOf = new Map(contentOf(content).prefabs.map((p) => [p.prefabId, p.entities[0]?.localId]));
  const { partIds } = loc.made(copyId);
  for (const [key, id] of partIds) {
    // The outermost ones: what is nested in them is theirs.
    if (id === copyId || !inside.has(id) || out.parts.has(id)) continue;
    const e = byId.get(id) as EntityV3;
    const marker = linkOf(e) as { prefabId: string; localId?: string } | undefined;
    if (marker?.localId === undefined || rootOf.get(marker.prefabId) !== marker.localId) continue;
    const own = [...partIds].filter(([k]) => k.startsWith(`${key}/`)).map(([k, partId]) => [k.slice(key.length + 1), partId] as const);
    const stored = { id, components: { transform: e.components.transform, prefab: { prefabId: marker.prefabId, partIds: Object.fromEntries(own) } } };
    const made = relinkCopy(loc.assembler, stored as unknown as AssemblyEntity, (x) => byId.get(x) as unknown as Obj | undefined);
    // Changed in a way a copy cannot hold: plain objects, as any part.
    if (!made.ok) continue;
    out.linked.set(id, made.root);
    for (const [k, partId] of own) out.parts.set(partId, { copyId: id, key: k });
  }
}

/** Read what copying these objects of one scene copies. */
function objectCopies(scene: SceneDocument, content: ContentDocument | undefined, ids: readonly string[]): { ok: true; copies: ObjectCopies } | { ok: false; error: CommandError } {
  const loc = locateCopies(scene, content);
  const from = sceneToCopyFrom(scene, loc, ids);
  if (!from.ok) return from;
  const { entities, inside, assembled } = from;
  const byId = new Map(entities.map((e) => [e.id, e]));
  const nested = { linked: new Map<string, Obj>(), parts: new Map<string, { copyId: string; key: string }>() };
  const parts = new Set<string>();
  if (loc !== null) {
    for (const copyId of assembled) {
      nestedCopies(content, loc, copyId, byId, inside, nested);
      for (const id of loc.made(copyId).partIds.values()) parts.add(id);
    }
  }
  const values: PastedObject[] = [];
  const roots = new Set<string>();
  for (const e of entities) {
    if (!inside.has(e.id)) continue;
    if (e.parentId === undefined || !inside.has(e.parentId)) roots.add(e.id);
    if (nested.parts.has(e.id)) continue;
    const linked = nested.linked.get(e.id);
    const value = deepClone(linked ?? (e as unknown as Obj)) as unknown as PastedObject;
    // What a part of a prefab says it is goes: the copy is no part of one.
    if (linked === undefined && parts.has(e.id)) delete value.components['prefab'];
    const under = e.parentId === undefined ? undefined : nested.parts.get(e.parentId);
    if (under !== undefined) {
      value.parentId = under.copyId;
      value['parentPart'] = under.key;
    }
    values.push(value);
  }
  return { ok: true, copies: { values, roots, byId: byId as ReadonlyMap<string, HierarchyNode> } };
}

/** The copies by themselves, as they are pasted anywhere: each root where it stands in the world, under nothing. */
function copiesInWorld(copies: ObjectCopies): PastedObject[] {
  return copies.values.map((v) => {
    if (!copies.roots.has(v.id)) return v;
    const { parentId: _p, parentPart: _q, ...own } = v;
    void _p;
    void _q;
    const transform = worldKeepingLocal(copies.byId, v.id, null);
    return transform === null ? own : { ...own, components: { ...own.components, transform } };
  });
}

/** An object as a list of the scene's shows it. */
interface Listed {
  id: string;
  name?: string;
  components: object;
}

/** The name each object of a scene is listed under: its own, a prefab copy's else its prefab's, else its id. */
function listedNames(scene: SceneDocument, content: ContentDocument | undefined): (e: Listed) => string {
  const loc = locateCopies(scene, content);
  const ofPrefab = new Map<string, string | undefined>();
  return (e) => {
    if (e.name !== undefined) return e.name;
    const link = linkOf(e);
    if (loc === null || !isPrefabLink(link) || !loc.links.has(e.id)) return e.id;
    const shown = (): string | undefined => loc.made(e.id).entities[0]?.name;
    // A copy may change its name as an override (a cleared one); every other copy of the prefab shows the same.
    if ((link.overrides ?? []).some((o) => 'path' in o && o.path === 'name')) return shown() ?? e.id;
    if (!ofPrefab.has(link.prefabId)) ofPrefab.set(link.prefabId, shown());
    return ofPrefab.get(link.prefabId) ?? e.id;
  };
}

/** Give each copy whose name is taken where it goes a copy's name. `roots`: the copied objects and what they are listed under. */
function nameCopies(values: readonly PastedObject[], roots: readonly CopiedRoot[], taken: Iterable<string>): void {
  const names = copyNames(roots.map((r) => r.name), taken, NAME_MAX);
  const byId = new Map(values.map((v) => [v.id, v]));
  roots.forEach((r, i) => {
    if (names[i] !== r.name) (byId.get(r.id) as PastedObject).name = names[i];
  });
}

/** A copied object and the name it is listed under (its own, a prefab copy's prefab's, its id). */
export interface CopiedRoot {
  id: string;
  name: string;
}

/** Objects of one scene to copy; of an open prefab its stage as a scene (`stageScene`). */
export interface CopySource {
  scene: SceneDocument;
  ids: readonly string[];
}

/**
 * Objects of any scenes as they are pasted anywhere: the values
 * `pasteEntities` takes, each copied object at its place in the world and
 * under nothing.
 */
export function copiedObjects(sources: readonly CopySource[], content: ContentDocument | undefined): { ok: true; entities: PastedObject[]; roots: CopiedRoot[] } | { ok: false; error: CommandError } {
  const entities: PastedObject[] = [];
  const roots: CopiedRoot[] = [];
  for (const { scene, ids } of sources) {
    const read = objectCopies(scene, content, ids);
    if (!read.ok) return read;
    const nameOf = listedNames(scene, content);
    for (const v of copiesInWorld(read.copies)) {
      entities.push(v);
      if (read.copies.roots.has(v.id)) roots.push({ id: v.id, name: nameOf(read.copies.byId.get(v.id) as Listed) });
    }
  }
  return { ok: true, entities, roots };
}

type CopyArgs = PasteEntitiesArgs & { entityIds: string[] };
type PasteOutcome = { ok: true; args: PasteEntitiesArgs } | { ok: false; error: CommandError };

const withValues = (args: CopyArgs, entities: PastedObject[]): PasteEntitiesArgs => {
  const { entityIds: _ids, ...rest } = args;
  void _ids;
  return { ...rest, entities };
};

/** `pasteEntities` naming objects of the scene it edits as the paste of their values: each copy beside its original (or under `parentId`), named a copy of it. */
export function pasteBeside(args: CopyArgs, scene: SceneDocument, content: ContentDocument | undefined): PasteOutcome {
  const read = objectCopies(scene, content, args.entityIds);
  if (!read.ok) return read;
  const { values, roots, byId } = read.copies;
  const nameOf = listedNames(scene, content);
  const listed = [...byId.values()].map((e) => ({ id: e.id, name: nameOf(e as Listed) }));
  nameCopies(values, listed.filter((e) => roots.has(e.id)), listed.map((e) => e.name));
  return { ok: true, args: withValues(args, values) };
}

/**
 * `pasteEntities` naming objects of other scenes than the one they go into,
 * as the paste of their values: each where it stands in the world. `shown`:
 * the objects of the scene (or open prefab) they go into, as it lists them.
 */
export function pasteElsewhere(args: CopyArgs, sources: readonly CopySource[], content: ContentDocument | undefined, shown: readonly { id: string; name?: string }[]): PasteOutcome {
  const read = copiedObjects(sources, content);
  if (!read.ok) return read;
  nameCopies(read.entities, read.roots, shown.map((e) => e.name ?? e.id));
  return { ok: true, args: withValues(args, read.entities) };
}
