/**
 * The names inside a model's file that a project goes by: its pieces (objects
 * show one of a pack), clips (animators play them), materials (a project's own
 * drawn in their place) and nodes (sockets, a look-at's bones). Before a new
 * version of a file takes the old one's place, `lostNames` says which of the
 * names in use it no longer has: each of those stops working, however well the
 * file imports.
 */
import { modelPieceNames, RESOURCE_KIND_TABLE, resourceRecordsOf, sanitizeRigNodeName } from '@thirdlight/project-model';
import { isPlainObject, readGlb } from '@thirdlight/shared';

import { graphInstanceId } from './glb-import-settings';

const KINDS = ['piece', 'clip', 'material', 'node'] as const;
type NameKind = (typeof KINDS)[number];

/** The names a model's file holds, by what they name. */
export type ModelNames = Readonly<Record<NameKind, readonly string[]>>;

/** A name in use that a new file lacks: how many things go by it, and the first of them as a person reads them. */
export interface LostName {
  readonly kind: NameKind;
  readonly name: string;
  readonly count: number;
  readonly users: readonly string[];
}

/** Users a lost name lists; the rest are counted. */
const USERS_NAMED = 3;

const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const textOf = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const field = (v: unknown, key: string): unknown => (isPlainObject(v) ? v[key] : undefined);

/** The names in a GLB (null: it is none). */
export function modelNamesOf(bytes: Uint8Array): ModelNames | null {
  const pieces = modelPieceNames(bytes);
  const chunks = readGlb(bytes);
  if (pieces === null || typeof chunks === 'string') return null;
  const named = (list: string): string[] => listOf(chunks.json[list]).flatMap((x) => textOf(field(x, 'name')) ?? []);
  return { piece: pieces, clip: named('animations'), material: named('materials'), node: named('nodes').flatMap((n) => [n, sanitizeRigNodeName(n)]) };
}

/** The asset an object of a document names: `{assetId}`, `{asset: {assetId}}`, or a species' `{model}`. */
const assetNamed = (o: Record<string, unknown>): string | null => textOf(o['assetId']) ?? textOf(field(o['asset'], 'assetId')) ?? textOf(o['model']);

/** Materials an import binds to a model by itself: they come and go with the file's own, nobody chose them. */
const boundByImport = (assetId: string, slot: string, materialId: string): boolean => materialId.startsWith(graphInstanceId(assetId, slot)) || /^foliage-wind-/.test(materialId);

/** What goes by a name: an object or a resource, and how a person reads it. */
interface User {
  readonly id: string;
  readonly named: string;
}

/** The names of one model in use, and what uses each. */
function namesInUse(content: unknown, scenes: readonly unknown[], assetId: string): Map<string, LostName> {
  const out = new Map<string, { kind: NameKind; name: string; ids: Set<string>; users: string[] }>();
  /** `by`: what goes by the name (an object, a resource), and how a person reads it. */
  const use = (kind: NameKind, name: unknown, by: User): void => {
    if (typeof name !== 'string' || name === '') return;
    const key = `${kind} ${name}`;
    let u = out.get(key);
    if (u === undefined) out.set(key, (u = { kind, name, ids: new Set(), users: [] }));
    if (u.ids.has(by.id)) return;
    u.ids.add(by.id);
    if (u.users.length < USERS_NAMED && !u.users.includes(by.named)) u.users.push(by.named);
  };
  const walk = (v: unknown, user: User): void => {
    if (Array.isArray(v)) for (const x of v) walk(x, user);
    if (!isPlainObject(v)) return;
    if (assetNamed(v) === assetId) for (const kind of ['piece', 'clip', 'node'] as const) use(kind, v[kind], user);
    for (const x of Object.values(v)) if (typeof x === 'object') walk(x, user);
  };
  const look = (entities: readonly unknown[], where: string): void => {
    const modelOf = new Map<unknown, string | null>(entities.map((e) => [field(e, 'id') ?? field(e, 'localId'), textOf(field(field(field(field(e, 'components'), 'model'), 'asset'), 'assetId'))]));
    for (const e of entities) {
      const components = field(e, 'components');
      if (!isPlainObject(components)) continue;
      const id = field(e, 'id') ?? field(e, 'localId');
      const user: User = { id: `${where} ${String(id)}`, named: `"${textOf(field(e, 'name')) ?? String(id)}" in ${where}` };
      walk(components, user);
      const socket = components['socketAttach'];
      if (modelOf.get(field(socket, 'target')) === assetId) use('node', field(socket, 'node'), user);
      if (modelOf.get(id) !== assetId) continue;
      if (isPlainObject(components['materials'])) for (const slot of Object.keys(components['materials'])) if (slot !== '*') use('material', slot, user);
      const lookAt = field(components['animator'], 'lookAt');
      if (isPlainObject(lookAt)) for (const bone of Object.values(lookAt)) use('node', field(bone, 'bone'), user);
    }
  };
  for (const sc of scenes) look(listOf(field(sc, 'entities')), `scene "${String(field(sc, 'sceneId'))}"`);
  for (const k of RESOURCE_KIND_TABLE) {
    // A voxel kit names its meshes by the file they are in: it follows a new one by its own setup.
    if (k.kind === 'voxelkit') continue;
    for (const r of resourceRecordsOf(content, k) ?? []) {
      const named = `${k.kind} "${textOf(r['name']) ?? textOf(r['displayName']) ?? String(r[k.idKey])}"`;
      if (k.kind === 'prefab') look(listOf(r['entities']), named);
      else walk(r, { id: `${k.kind} ${String(r[k.idKey])}`, named });
    }
  }
  const record = listOf(field(content, 'assets')).find((a) => field(a, 'assetId') === assetId);
  const bound = field(record, 'materials');
  if (isPlainObject(bound)) for (const [slot, id] of Object.entries(bound)) if (slot !== '*' && !boundByImport(assetId, slot, String(id))) use('material', slot, { id: `material ${String(id)}`, named: `material "${String(id)}"` });
  return new Map([...out].map(([key, { kind, name, ids, users }]) => [key, { kind, name, count: ids.size, users }]));
}

/** The pieces of a model that these scenes show, or that something shows which may stand in any scene (a prefab, a plant); null: something shows its whole file. */
export function piecesInUse(content: unknown, scenes: readonly unknown[], assetId: string): readonly string[] | null {
  const pieces = new Set<string>();
  let whole = false;
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) for (const x of v) walk(x);
    if (!isPlainObject(v)) return;
    if (assetNamed(v) === assetId) {
      const piece = textOf(v['piece']) ?? textOf(field(v['asset'], 'piece'));
      if (piece !== null) pieces.add(piece);
      else if (isPlainObject(v['asset']) || typeof v['model'] === 'string') whole = true;
    }
    for (const x of Object.values(v)) if (typeof x === 'object') walk(x);
  };
  for (const sc of scenes) walk(field(sc, 'entities'));
  for (const k of RESOURCE_KIND_TABLE) if (k.kind !== 'voxelkit') for (const r of resourceRecordsOf(content, k) ?? []) walk(r);
  return whole ? null : [...pieces];
}

/** What the project uses of a model's names that its file has (`had`) and the one to take its place (`has`) does not. */
export function lostNames(content: unknown, scenes: readonly unknown[], assetId: string, had: ModelNames, has: ModelNames): LostName[] {
  const gone = KINDS.flatMap((kind) => had[kind].filter((n) => !has[kind].includes(n)).map((n) => `${kind} ${n}`));
  if (gone.length === 0) return [];
  const used = namesInUse(content, scenes, assetId);
  return [...new Set(gone)].flatMap((key) => used.get(key) ?? []);
}

const WHAT: Readonly<Record<NameKind, string>> = { piece: 'the piece', clip: 'the clip', material: 'the material', node: 'the node' };

/** A lost name in words. */
export function lostNameLine({ kind, name, count, users }: LostName): string {
  const more = count - users.length;
  return `${WHAT[kind]} "${name}", which ${users.join(', ')}${more > 0 ? ` and ${more.toLocaleString('en-US')} more` : ''} ${count === 1 ? 'uses' : 'use'}`;
}
