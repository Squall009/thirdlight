/**
 * The numbers the objects of an online game travel under. They are the same
 * on every machine without a word said: an object of a scene goes by its
 * place among the scene's ids, an object of a spawned copy by its spawn
 * number.
 */
import { sharedObjects, sharingOf, type PrefabDefinition, type SharedObject } from '@thirdlight/project-model';

import { SPAWN_ID_PREFIX } from '../spawn';

/** Machines a game's numbers have room for (the server's own among them): a machine's spawn numbers lie this far apart. */
export const MACHINES_MAX = 128;

/** The number of a copy's object, by its spawn number. */
export const copyRef = (serial: number): number => serial * 2 + 1;
/** The spawn number of the object of a copy that travels as a number. */
export const serialOfRef = (ref: number): number => (ref - 1) / 2;
/** The machine whose script made the copy an object belongs to (null: it is no copy's). */
export const makerOf = (ref: number): number | null => (ref % 2 === 1 ? serialOfRef(ref) % MACHINES_MAX : null);

export const copyId = (serial: number): string => `${SPAWN_ID_PREFIX}${serial}`;
/** The spawn number in a copy's object id (NaN: it is none). */
export const serialOf = (id: string): number => (id.startsWith(SPAWN_ID_PREFIX) ? Number(id.slice(SPAWN_ID_PREFIX.length)) : Number.NaN);

/** The scenes of a game as numbers, in the order its catalog has them (a game of one fixed scene: that one). */
export class SceneNumbers {
  private readonly byId: ReadonlyMap<string, number>;

  constructor(private readonly ids: readonly string[]) {
    this.byId = new Map(ids.map((id, i) => [id, i]));
  }

  /** A scene's number (-1: the game has no such scene). */
  of(sceneId: string): number {
    return this.byId.get(sceneId) ?? -1;
  }

  id(scene: number): string | undefined {
    return this.ids[scene];
  }

  /** The number of the object at a place among a scene's objects (in the order of their ids). */
  ref(scene: number, place: number): number {
    return (place * this.ids.length + scene) * 2;
  }

  /** The scene an object was authored in (-1: it is a copy's). */
  sceneOf(ref: number): number {
    return ref % 2 === 1 ? -1 : (ref / 2) % this.ids.length;
  }

  /** Its place among that scene's objects. */
  placeOf(ref: number): number {
    return Math.floor(ref / 2 / this.ids.length);
  }
}

/** How a prefab's copies are shared: who decides them, and which of its objects (by place) are part of it. */
export interface PrefabSharing {
  readonly by: SharedObject['by'];
  readonly places: readonly number[];
}

/**
 * How copies of a prefab are shared (null: every machine makes its own). A
 * copy is one shared object, decided as its root is (else as the first of its
 * objects that is shared); an object that says it is every machine's own is
 * left out with what is under it.
 */
export function prefabSharing(def: PrefabDefinition): PrefabSharing | null {
  const objects = def.entities.map((e) => ({ id: e.localId, components: e.components as unknown as Readonly<Record<string, unknown>>, ...(e.parentLocalId !== undefined ? { parentId: e.parentLocalId } : {}) }));
  if (sharingOf(objects[0]!.components) === 'none') return null;
  const shared = sharedObjects(objects);
  const by = shared.get(objects[0]!.id)?.by ?? objects.map((o) => shared.get(o.id)?.by).find((x) => x !== undefined);
  if (by === undefined) return null;
  const left = new Set<string>();
  const places: number[] = [];
  // Parents come before children.
  objects.forEach((o, i) => {
    if (sharingOf(o.components) === 'none' || (o.parentId !== undefined && left.has(o.parentId))) left.add(o.id);
    else places.push(i);
  });
  return { by, places };
}
