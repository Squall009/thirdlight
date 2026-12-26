/**
 * A building kit kept in step with its new files. A kit is more than its
 * files: the project keeps a record of which piece goes where, naming the
 * model by its digest, and a material for each wall and roof. The set-up file
 * Thirdlight Studio delivers beside the kit holds the commands that made
 * those. When the files are replaced, what the old commands said is compared
 * with what the new ones say, and the difference goes into the project's own
 * records by the same commands; whatever was changed there since stays.
 */
import { canonicalMaterials, canonicalVoxelKit, type MaterialDef, type VoxelKit, type VoxelKitMesh } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

/** What a set-up file's name ends with. */
export const SETUP_SUFFIX = '_setup.json';

type Doc = Record<string, unknown>;

/** The commands a kit is set up by: the argument that holds the record, its id, its list in the project, and how the project writes it. */
const KINDS: Readonly<Record<string, { readonly arg: string; readonly id: string; readonly list: string; readonly canonical: (d: Doc) => Doc }>> = {
  setMaterial: { arg: 'material', id: 'materialId', list: 'materials', canonical: (d) => canonicalMaterials([d as unknown as MaterialDef])[0] as unknown as Doc },
  setVoxelKit: { arg: 'kit', id: 'voxelKitId', list: 'voxelKits', canonical: (d) => canonicalVoxelKit(d as unknown as VoxelKit) as unknown as Doc },
};

/** What there is to do in the project after a kit's files, and what a person should know. */
export interface KitSteps {
  readonly commands: readonly { readonly op: string; readonly args: Record<string, unknown> }[];
  readonly notes: readonly string[];
}

export interface KitContext {
  /** The project's content block, the kit's assets at their new versions. */
  readonly content: unknown;
  /** The asset a file of the delivery is in this project, by the file's name without its ending. */
  readonly assetOf: (stem: string) => string | undefined;
  /** The source digest of a model's current version. */
  readonly digestOf: (assetId: string) => string | undefined;
}

/** `now`, but what differs between `mine` and `was` stays mine (undefined: not there). */
function merged(mine: unknown, was: unknown, now: unknown): unknown {
  if (JSON.stringify(mine) === JSON.stringify(was)) return now;
  if (!isPlainObject(mine) || !isPlainObject(now)) return mine;
  const before = isPlainObject(was) ? was : {};
  const out: Doc = {};
  for (const k of new Set([...Object.keys(mine), ...Object.keys(now)])) {
    const v = merged(mine[k], before[k], now[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

interface Asked {
  readonly op: string;
  readonly id: string;
  readonly doc: Doc;
}

/** The records a set-up file's commands make (null: it cannot be read). */
function askedBy(text: string | null): Map<string, Asked> | null {
  let file: unknown;
  try {
    file = JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
  if (!isPlainObject(file) || !Array.isArray(file['commands'])) return null;
  const out = new Map<string, Asked>();
  for (const c of file['commands']) {
    const kind = isPlainObject(c) && typeof c['op'] === 'string' ? KINDS[c['op']] : undefined;
    const doc = kind === undefined || !isPlainObject(c['args']) ? undefined : c['args'][kind.arg];
    if (kind !== undefined && isPlainObject(doc) && typeof doc[kind.id] === 'string') out.set(`${c['op']} ${doc[kind.id] as string}`, { op: c['op'] as string, id: doc[kind.id] as string, doc });
  }
  return out;
}

/** A material or kit of a delivery as it is here: what names one of its files names the asset that file is in this project. */
export function namedHere(op: string, doc: Doc, assetOf: KitContext['assetOf']): Doc {
  const id = (v: unknown): unknown => (typeof v === 'string' ? (assetOf(v) ?? v) : v);
  const each = (v: unknown, f: (x: unknown) => unknown): unknown => (isPlainObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, f(x)])) : v);
  if (op === 'setVoxelKit') return { ...doc, slots: each(doc['slots'], (s) => onMeshes(s, (m) => ({ ...m, assetId: id(m.assetId) as string }))) };
  const voxel = doc['voxel'];
  return {
    ...doc,
    ...(doc['textures'] !== undefined ? { textures: each(doc['textures'], id) } : {}),
    ...(isPlainObject(voxel) && voxel['surfaces'] !== undefined ? { voxel: { ...voxel, surfaces: each(voxel['surfaces'], (part) => each(part, id)) } } : {}),
  };
}

/** A kit that names its models as they are now (`digestOf` undefined: that one stays as it is named). */
export function namingNow(kit: Doc, digestOf: KitContext['digestOf']): Doc {
  if (!isPlainObject(kit['slots'])) return kit;
  const mesh = (m: VoxelKitMesh): VoxelKitMesh => ({ ...m, digest: digestOf(m.assetId) ?? m.digest });
  return { ...kit, slots: Object.fromEntries(Object.entries(kit['slots']).map(([slot, s]) => [slot, onMeshes(s, mesh)])) };
}

/** A slot with each of its meshes changed by `f`. */
function onMeshes(slot: unknown, f: (m: VoxelKitMesh) => VoxelKitMesh): unknown {
  if (!isPlainObject(slot) || !Array.isArray(slot['meshes'])) return slot;
  return { ...slot, meshes: slot['meshes'].map((m: unknown) => (isPlainObject(m) && isPlainObject(m['mesh']) ? { ...m, mesh: f(m['mesh'] as unknown as VoxelKitMesh) } : m)) };
}

/** What follows from a kit's set-up file `before` becoming `after` (their text; `before` null: there was none); null: it sets up no kit. */
export function kitSteps(file: string, before: string | null, after: string, ctx: KitContext): KitSteps | null {
  const now = askedBy(after);
  const kits = [...(now?.values() ?? [])].filter((a) => a.op === 'setVoxelKit');
  if (now === null || kits.length === 0) return null;
  const readable = askedBy(before);
  const was = readable ?? new Map<string, Asked>();
  const records = (op: string): readonly Doc[] => ((ctx.content as Record<string, unknown> | null)?.[KINDS[op]!.list] ?? []) as readonly Doc[];
  const inProject = ({ op, id }: Asked): Doc | undefined => records(op).find((r) => r[KINDS[op]!.id] === id);
  if (kits.every((k) => inProject(k) === undefined)) return { commands: [], notes: [`The building kit is not set up in this project, so only its files changed (${file} holds the commands that set it up).`] };

  /** The kit's own models, and the pieces they have now. */
  const pieces = new Map<string, Set<unknown>>();
  for (const k of kits) {
    const slots = namedHere(k.op, k.doc, ctx.assetOf)['slots'];
    for (const s of Object.values(isPlainObject(slots) ? slots : {})) onMeshes(s, (m) => (pieces.set(m.assetId, (pieces.get(m.assetId) ?? new Set()).add(m.node)), m));
  }
  /** A kit's record naming its models as they are now, in the slots changed by hand too. */
  const current = (op: string, doc: Doc): Doc => (op === 'setVoxelKit' ? namingNow(doc, (id) => (pieces.has(id) ? ctx.digestOf(id) : undefined)) : doc);
  /** What a delivery asks for, as it is in this project. */
  const here = ({ op, doc }: Asked): Doc => KINDS[op]!.canonical(current(op, namedHere(op, doc, ctx.assetOf)));

  const commands: { op: string; args: Record<string, unknown> }[] = [];
  const notes = readable === null ? [`The kit's old set-up is not there to compare with, so its record in this project keeps the pieces it names (${file} says what the new one would be).`] : [];
  // The materials first: a kit names one.
  for (const [key, asked] of [...now].sort(([, a], [, b]) => Number(a.op === 'setVoxelKit') - Number(b.op === 'setVoxelKit'))) {
    const { op, id } = asked;
    const { arg, canonical } = KINDS[op]!;
    const mine = inProject(asked);
    const old = was.get(key);
    // One that was part of it and is not in the project was taken out by somebody.
    if (mine === undefined && old !== undefined) continue;
    const next = here(asked);
    const got = mine === undefined ? next : canonical(merged(current(op, mine), old === undefined ? undefined : here(old), next) as Doc);
    if (JSON.stringify(got) !== JSON.stringify(mine)) commands.push({ op, args: { [arg]: got } });
    if (op !== 'setVoxelKit') continue;
    const lost = Object.entries(got['slots'] as Record<string, { meshes: readonly { mesh: VoxelKitMesh }[] }>).filter(([, s]) => s.meshes.some(({ mesh }) => pieces.get(mesh.assetId)?.has(mesh.node) === false));
    if (lost.length > 0) notes.push(`In the kit "${id}", slots changed by hand name pieces it no longer has: ${lost.map(([slot]) => slot).join(', ')}.`);
  }
  return { commands, notes };
}
