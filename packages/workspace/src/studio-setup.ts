/**
 * How an asset from Thirdlight Studio is set up in a project it is new to. A
 * lamp is its model with a light in it, a car a body with its doors and
 * wheels, a sign some marks for the decal tool, grass a model with a material
 * of its own and a scatter that strews it. The file Studio delivers beside
 * such an asset holds the commands a person would give, with a blank wherever
 * only the project knows ("<the scene>"). Read here they become the records
 * and objects they ask for, under names that are free in this project; the
 * backend runs them as the ordinary commands they are. An asset without such
 * a file is its model.
 *
 * The file is another program's, so only what is named here is taken from it.
 * What else it asks for is said, not done.
 */
import { planModelDrop, voxelSetTextures, type MaterialVoxel, type VoxelTextureMap } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import { namedHere, namingNow, SETUP_SUFFIX } from './kit-setup';
import type { ModelPiece } from './model-shapes';

type Doc = Record<string, unknown>;
type Vec3 = readonly [number, number, number];
type Change = Readonly<Record<string, (v: unknown) => unknown>>;

/** What ends the name of a file that holds a scatter by itself: small things that lie on a ground. */
const SCATTER_SUFFIX = '_dressing.json';

/** The records a set-up makes, by the command that makes one: the argument that holds it, its id, and the project's list of them. */
const RECORDS: Readonly<Record<string, { readonly arg: string; readonly id: string; readonly list: string }>> = {
  setMaterial: { arg: 'material', id: 'materialId', list: 'materials' },
  setVoxelKit: { arg: 'kit', id: 'voxelKitId', list: 'voxelKits' },
  setDressing: { arg: 'dressing', id: 'dressingId', list: 'dressings' },
};

/** What each picture of a voxel material is compressed as. */
const COMPRESSED_AS = { albedo: 'color', normal: 'normal', orm: 'data' } as const satisfies Record<VoxelTextureMap, string>;

/** A model's collision parts as its collider: they follow the model when it is updated. */
const SOLID = { shape: { type: 'model' } };

/** A floor that is a mere sheet lies this far over the ground it is put on (metres): at the same height the ground would show through it. */
const SHEET_OVER_GROUND = 0.02;

/** How a mark lies on the ground: its picture's front (+Z) looks up and its top to −Z, as the decal tool puts one there. */
const FACE_UP = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

/** The commands that set an asset up in a project. */
export interface StudioSetup {
  /** The records it needs, in this order. */
  readonly records: readonly { readonly op: string; readonly args: Doc }[];
  /**
   * The objects it is put together of, as `createEntities` takes them, each after its parent: at their place, or round
   * the origin when a prefab is made of them. None: it is no object but something the project builds or strews with.
   */
  readonly objects: readonly Doc[];
  /** What an object's model is given once it is there: the object's place in the list, and the model's new values. */
  readonly models: readonly { readonly object: number; readonly value: Doc }[];
  /** It is made to be placed again and again: the prefab, and the object it is made of. */
  readonly prefab: { readonly prefabId: string; readonly displayName: string; readonly object: number } | null;
  /** Where a copy of the prefab goes: the place asked for, or above it for what hangs from its top. */
  readonly at: Vec3;
  /** What of it is left to a person, in words. */
  readonly left: readonly string[];
}

export interface SetupContext {
  /** What the asset is called. */
  readonly name: string;
  /** Where it is to be placed. */
  readonly at: Vec3;
  /** The project's content block, the asset's files imported. */
  readonly content: unknown;
  /** The asset a file of the delivery is in this project, by the file's name without its ending. */
  readonly assetOf: (stem: string) => string | undefined;
  /** The source digest of a model's current version. */
  readonly digestOf: (assetId: string) => string | undefined;
  /** The delivery's models, and the pieces each has. */
  readonly models: ReadonlyMap<string, readonly ModelPiece[]>;
}

const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const docsIn = (v: unknown): Doc[] => (Array.isArray(v) ? v.filter(isPlainObject) : []);
/** `doc` with some of its fields changed, the ones it has. */
const having = (doc: Doc, change: Change): Doc => ({ ...doc, ...Object.fromEntries(Object.entries(change).flatMap(([k, f]) => (doc[k] === undefined ? [] : [[k, f(doc[k])]]))) });
/** The same for a field that holds a document of its own. */
const within = (change: Change) => (v: unknown): unknown => (isPlainObject(v) ? having(v, change) : v);
/** A position with its blanks ("<x>") at the origin. */
const filled = (v: unknown): unknown => (Array.isArray(v) ? v.map((x) => (typeof x === 'number' ? x : 0)) : v);

interface SetupFile {
  readonly file: string;
  readonly commands: readonly Doc[];
  /** What else the file says. */
  readonly more: Doc;
}

/** The set-up files of a delivery, by name, as the commands they hold (a scatter by itself is one command). */
function setupsIn(files: ReadonlyMap<string, string>): SetupFile[] {
  return [...files].flatMap(([file, text]): SetupFile[] => {
    const scatter = file.endsWith(SCATTER_SUFFIX);
    if (!scatter && !file.endsWith(SETUP_SUFFIX)) return [];
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      return [];
    }
    if (!isPlainObject(doc)) return [];
    return [scatter ? { file, commands: [{ op: 'setDressing', args: { dressing: doc } }], more: {} } : { file, commands: docsIn(doc['commands']), more: doc }];
  });
}

/** The record a command makes (null: it makes none, or not one that can be read). */
function recordOf(op: unknown, args: unknown): Doc | null {
  const kind = typeof op === 'string' ? RECORDS[op] : undefined;
  const doc = kind === undefined || !isPlainObject(args) ? undefined : args[kind.arg];
  return isPlainObject(doc) && typeof doc[kind!.id] === 'string' ? doc : null;
}

/**
 * The pictures of a delivery that have to be compressed when they are imported, by their files' names without the
 * ending: a voxel material takes no others, and a Studio without an encoder delivers a wall's plain.
 */
export function compressedPictures(files: ReadonlyMap<string, string>): Map<string, 'color' | 'normal' | 'data'> {
  const found = new Map<string, 'color' | 'normal' | 'data'>();
  for (const { op, args } of setupsIn(files).flatMap((s) => s.commands)) {
    const voxel = op === 'setMaterial' ? recordOf(op, args)?.['voxel'] : undefined;
    if (!isPlainObject(voxel) || !isPlainObject(voxel['surfaces'])) continue;
    for (const { map, texture } of voxelSetTextures(voxel as unknown as MaterialVoxel)) found.set(texture, COMPRESSED_AS[map]);
  }
  return found;
}

/** An id nobody in `taken` has yet, which is taken from then on. */
function freeId(id: string, taken: Set<string>): string {
  let free = id;
  for (let n = 2; taken.has(free); n += 1) free = `${id}-${n}`;
  taken.add(free);
  return free;
}

/** What each record of a delivery is called here: a record of the project's own is never written over. */
function recordNames(setups: readonly SetupFile[], content: Doc): (op: string, id: unknown) => unknown {
  const taken = new Map(Object.entries(RECORDS).map(([op, { id, list }]) => [op, new Set(docsIn(content[list]).flatMap((r) => textOf(r[id]) ?? []))]));
  const names = new Map<string, string>();
  for (const { op, args } of setups.flatMap((s) => s.commands)) {
    const doc = recordOf(op, args);
    if (doc === null) continue;
    const id = doc[RECORDS[op as string]!.id] as string;
    if (!names.has(`${op as string} ${id}`)) names.set(`${op as string} ${id}`, freeId(id, taken.get(op as string)!));
  }
  return (op, id) => names.get(`${op} ${String(id)}`) ?? id;
}

/** The model an object shows, and the pieces of its file (undefined: it shows none of the delivery's). */
function shownBy(model: unknown, ctx: SetupContext): readonly ModelPiece[] | undefined {
  if (!isPlainObject(model) || !isPlainObject(model['asset'])) return undefined;
  const { piece } = model;
  return ctx.models.get(String(model['asset']['assetId']))?.filter((p) => piece === undefined || p.name === piece);
}

/** The files of a set-up read command by command. */
function readSetups(setups: readonly SetupFile[], ctx: SetupContext) {
  const content = isPlainObject(ctx.content) ? ctx.content : {};
  const called = recordNames(setups, content);
  const asset = (v: unknown): unknown => (typeof v === 'string' ? (ctx.assetOf(v) ?? v) : v);
  const material = (v: unknown): unknown => called('setMaterial', v);
  const modelOf = (v: unknown): unknown => within({ asset: within({ assetId: asset }) })(v);

  const records: { op: string; args: Doc }[] = [];
  const objects: Doc[] = [];
  const models: { object: number; value: Doc }[] = [];
  const left: string[] = [];
  let prefab: StudioSetup['prefab'] = null;

  const refs = new Map<unknown, number>();
  /** The object a blank or a ref speaks of. */
  const spokenOf = (v: unknown): number | undefined => {
    const named = typeof v === 'string' ? /^<(?:the )?id of (.+)>$/.exec(v)?.[1] : undefined;
    const at =
      v === '<the id the command before gave>' ? objects.length - 1
      : v === '<the id of the model>' ? objects.findIndex((o) => o['kind'] === 'model')
      : named !== undefined ? objects.findIndex((o) => o['name'] === named)
      : (refs.get(v) ?? -1);
    return at < 0 ? undefined : at;
  };
  const addObject = (said: Doc): void => {
    const { ref, parentId, sceneId: _scene, ...own } = said;
    const parent = spokenOf(parentId);
    const o = having(own, {
      model: modelOf,
      transform: within({ position: filled }),
      components: within({ light: within({ cookie: asset }), decal: within({ material }) }),
    });
    const components = isPlainObject(o['components']) ? o['components'] : {};
    // What can be stood on or bumped into is solid, whether its set-up says so or not.
    const solid = components['collider'] === undefined && shownBy(o['model'], ctx)?.some((p) => p.solid) === true;
    if (typeof ref === 'string') refs.set(ref, objects.length);
    objects.push({ ...o, ...(solid ? { components: { ...components, collider: SOLID } } : {}), ref: String(objects.length), ...(parent !== undefined ? { parentId: String(parent) } : {}) });
  };
  /** What a wall turns into as it breaks. */
  const damage = within({ looks: (list) => docsIn(list).map((l) => having(l, { material })), inside: material, rubble: within({ material }) });
  /** A record as it is here: under its name in this project, and naming what is in this project. */
  const recordHere = (op: string, doc: Doc): Doc => {
    const own = { ...namedHere(op, doc, ctx.assetOf), [RECORDS[op]!.id]: called(op, doc[RECORDS[op]!.id]) };
    if (op === 'setVoxelKit') return namingNow(having(own, { material }), ctx.digestOf);
    if (op === 'setMaterial') return having(own, { voxel: within({ kit: (id) => called('setVoxelKit', id), damage }), decal: within({ sheet: material }) });
    return having(own, { species: (list) => docsIn(list).map((s) => having(s, { model: asset })) });
  };

  /** Take one command in; false: it does not say what it has to. */
  const take = (op: string, args: Doc, file: string): boolean => {
    if (RECORDS[op] !== undefined) {
      const doc = recordOf(op, args);
      if (doc !== null) records.push({ op, args: { [RECORDS[op].arg]: recordHere(op, doc) } });
      return doc !== null;
    }
    switch (op) {
      // Its files are in the project already.
      case 'importAssets':
        return true;
      case 'setAssetOptions': {
        const { materials } = args;
        if (!isPlainObject(materials)) return false;
        records.push({ op, args: { assetId: asset(args['assetId']), materials: Object.fromEntries(Object.entries(materials).map(([slot, id]) => [slot, material(id)])) } });
        return true;
      }
      case 'createEntity':
        addObject(args);
        return true;
      case 'createEntities':
        docsIn(args['entities']).forEach(addObject);
        return true;
      case 'setComponent': {
        if (args['component'] !== 'model') break;
        const [more, values] = [args['entityIds'], args['values']].map((v) => (Array.isArray(v) ? (v as unknown[]) : []));
        for (const [i, id] of [args['entityId'], ...more!].entries()) {
          const object = spokenOf(id);
          const value = i === 0 ? args['value'] : (values![i - 1] ?? args['value']);
          if (object === undefined || !isPlainObject(value)) return false;
          models.push({ object, value: modelOf(value) as Doc });
        }
        return true;
      }
      case 'createPrefab': {
        const { prefabId } = args;
        const object = spokenOf(args['sourceEntityId']);
        if (object === undefined || typeof prefabId !== 'string') return false;
        prefab = { prefabId: freeId(prefabId, new Set(docsIn(content['prefabs']).flatMap((p) => textOf(p['prefabId']) ?? []))), displayName: textOf(args['displayName']) ?? prefabId, object };
        return true;
      }
    }
    left.push(`${file} also asks for "${op}", which was left out.`);
    return true;
  };
  for (const { file, commands, more } of setups) {
    for (const { op, args } of commands) {
      if (typeof op !== 'string' || !isPlainObject(args) || !take(op, args, file)) left.push(`Part of ${file} cannot be read (${String(op)}) and was left out.`);
    }
    if (isPlainObject(more['script'])) left.push(`The script that comes with it is not set up: a script runs in a project only once a person allows it. ${file} says how it is set up.`);
    if (isPlainObject(more['crew'])) left.push(`The people who sit in it are not set up: their characters have to be in the project first. ${file} says how they are.`);
  }
  return { records, objects, models, prefab: prefab as StudioSetup['prefab'], left };
}

/** A flat piece at the height of its origin: the floor of a room, a tile of a ground. */
const isSheet = (p: ModelPiece): boolean => Math.max(Math.abs(p.min[1]), Math.abs(p.max[1])) < 0.001;

/**
 * Where something shown by `pieces` has its origin when it is put on the ground at `at`: what hangs from its top (more
 * of it is under its origin than over it) stands there, and a floor lies on it.
 */
function standing(at: Vec3, pieces: readonly ModelPiece[] = []): Vec3 {
  const [low, high] = [Math.min(...pieces.map((p) => p.min[1])), Math.max(...pieces.map((p) => p.max[1]))];
  const up = -low > high ? -low : pieces.some(isSheet) ? SHEET_OVER_GROUND : 0;
  return [at[0], Math.round((at[1] + up) * 1000) / 1000, at[2]];
}

/** A model as it is placed when nothing says more about it: one thing, or its pieces in a row. */
function plainModel(assetId: string, pieces: readonly ModelPiece[], { name, at }: SetupContext): Doc {
  const facts = pieces.map((p) => ({ name: p.name, bounds: { min: [...p.min] as [number, number, number], max: [...p.max] as [number, number, number] }, collider: p.solid ? SOLID : null, skinned: false }));
  const [x, y, z] = standing(at, pieces);
  return planModelDrop({ assetId, displayName: name, pieces: facts, wholeCollider: facts[0]?.collider ?? null, position: [x, y, z], parentId: null }).args;
}

/** What sets an asset up, out of its files `files` (their names and their text). */
export function studioSetup(files: ReadonlyMap<string, string>, ctx: SetupContext): StudioSetup {
  const { at, name } = ctx;
  const read = readSetups(setupsIn(files), ctx);
  const { prefab, objects } = read;
  if (prefab !== null) return { ...read, at: standing(at, shownBy(objects[prefab.object]!['model'], ctx)) };
  const tops = objects.filter((o) => o['parentId'] === undefined);
  if (tops.length > 1) {
    // Pieces that stand together as one example: a group of their own carries them, so they are moved and turned as one.
    const all = { ref: 'all', kind: 'group', name, transform: { position: [...standing(at, tops.flatMap((o) => shownBy(o['model'], ctx) ?? []))] } };
    return { ...read, at, objects: [all, ...objects.map((o) => ({ parentId: 'all', ...o }))], models: read.models.map((m) => ({ ...m, object: m.object + 1 })) };
  }
  const isMark = (o: Doc): boolean => isPlainObject(o['components']) && o['components']['decal'] !== undefined;
  const moved = (o: Doc): Doc => ({ ...o, transform: { ...(isMark(o) ? { rotation: FACE_UP } : {}), ...(isPlainObject(o['transform']) ? o['transform'] : {}), position: [...standing(at, shownBy(o['model'], ctx))] } });
  if (tops.length === 1) return { ...read, at, objects: objects.map((o) => (o === tops[0] ? moved(o) : o)) };
  // Its set-up makes something to build or to strew with: its models are only the parts of that.
  if (read.records.length > 0) return { ...read, at };
  return { ...read, at, objects: [...ctx.models].map(([assetId, pieces]) => plainModel(assetId, pieces, ctx)) };
}
