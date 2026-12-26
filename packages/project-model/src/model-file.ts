/**
 * A model file read for drawing, as plain data that crosses threads cheaply.
 *
 * Why: a character's animation file is mostly index: some forty clips of a
 * hundred and forty channels are thousands of accessor objects in a megabyte
 * of JSON, and a loader that makes an object and a promise for each held the
 * page for a tenth of a second whenever a new kind of character came near.
 * Here the file is read once, on whatever thread calls (a page's view worker,
 * or the page without one): the clips' keys come out as one float array with
 * a few numbers a channel, and what is left of the file (its nodes, meshes
 * and materials, without the accessors only clips used) is a small document
 * and a small buffer for the model loader.
 *
 * Clips are taken out only where every one of them is plain (node
 * translations, rotations and scales, stepped or linear, over ordinary
 * accessors, with key times in order); any other file is handed over whole, and the loader reads and
 * judges its clips itself.
 *
 * Pure: bytes in, data out; no I/O, no three.js.
 */
import { isPlainObject, readGlb } from '@thirdlight/shared';
import { COMPONENTS, COMPONENT_TYPES, readSkinsOf, type ModelSkinBones } from './model-rig';

type Json = Record<string, unknown>;

/** Numbers a channel takes in {@link ModelFileClip.channels}: node, path, interpolation, where its times start and how many, where its values start and how many. */
export const MODEL_CHANNEL_WORDS = 7;
/** A channel's path and interpolation by the number it is stored as. */
export const MODEL_CHANNEL_PATHS = ['translation', 'rotation', 'scale'] as const;
export const MODEL_CHANNEL_INTERPOLATIONS = ['LINEAR', 'STEP'] as const;

export interface ModelFileClip {
  readonly name: string;
  /** Seconds (the last key time of any channel). */
  readonly duration: number;
  /** {@link MODEL_CHANNEL_WORDS} numbers a channel; starts and counts are in floats of {@link ModelFile.keys}. */
  readonly channels: Uint32Array<ArrayBuffer>;
  readonly extras?: Json;
}

export interface ModelFile {
  /** The file's document; the clips and the accessors only they used are gone from it when `clips` holds them. */
  readonly json: Json;
  /** The bytes `json`'s one buffer names (null: nothing left in it needs any). */
  readonly bin: ArrayBuffer | null;
  /** Every clip, or null: the file has clips this reader leaves to the loader (they are still in `json`). */
  readonly clips: readonly ModelFileClip[] | null;
  /** The clips' key times and values (`clips` index it). */
  readonly keys: Float32Array<ArrayBuffer>;
  /** The skins of a file no mesh of which is skinned (a bare skeleton). */
  readonly skins?: readonly ModelSkinBones[];
}

const list = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const at = (v: readonly unknown[], i: unknown): Json | null => {
  const x = typeof i === 'number' ? v[i] : undefined;
  return isPlainObject(x) ? (x as Json) : null;
};
const num = (v: unknown, missing: number): number => (typeof v === 'number' ? v : missing);

/** Read a GLB for drawing; a string says why it cannot be read. */
export function readModelFile(bytes: Uint8Array): ModelFile | string {
  const parts = readGlb(bytes);
  if (typeof parts === 'string') return parts;
  const { json, bin } = parts;
  const view = bin === null ? null : new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
  const nodes = list(json['nodes']);
  const skinnedMesh = nodes.some((n) => isPlainObject(n) && n['mesh'] !== undefined && n['skin'] !== undefined);
  const read = skinnedMesh ? null : readSkinsOf(json, view);
  const skins = read !== null && read.ok && read.skins.length > 0 ? { skins: read.skins } : {};
  const taken = takeClips(json, bin, view);
  if (taken !== null) return { ...taken, ...skins };
  return { json, bin: bin === null ? null : bin.slice().buffer, clips: list(json['animations']).length === 0 ? [] : null, keys: new Float32Array(0), ...skins };
}

/** The buffers of a file read for drawing, to hand over to another thread without a copy. */
export function modelFileBuffers(f: ModelFile): ArrayBuffer[] {
  const out = [f.keys.buffer];
  if (f.bin !== null) out.push(f.bin);
  for (const c of f.clips ?? []) out.push(c.channels.buffer);
  return out;
}

interface Source {
  readonly start: number;
  readonly count: number;
  readonly size: number;
}

function takeClips(json: Json, bin: Uint8Array | null, view: DataView | null): Omit<ModelFile, 'skins'> | null {
  const animations = list(json['animations']);
  if (animations.length === 0 || bin === null || view === null) return null;
  const accessors = list(json['accessors']);
  const views = list(json['bufferViews']);
  const nodes = list(json['nodes']);
  // A compressed view names its bytes in its own extension: moving the views would lose them.
  if (views.some((v) => !isPlainObject(v) || v['extensions'] !== undefined || num(v['buffer'], 0) !== 0)) return null;
  let keys = new Float32Array(1024);
  let used = 0;
  const sources = new Map<number, Source>();
  /** An accessor's numbers in `keys` (read once however many channels share it); null: not one this reads. */
  const source = (index: unknown): Source | null => {
    if (typeof index !== 'number') return null;
    const known = sources.get(index);
    if (known !== undefined) return known;
    const a = at(accessors, index);
    const v = a === null ? null : at(views, a['bufferView']);
    if (a === null || v === null || a['sparse'] !== undefined || a['extensions'] !== undefined) return null;
    const size = COMPONENTS[String(a['type'])];
    const type = COMPONENT_TYPES[Number(a['componentType'])];
    const count = num(a['count'], -1);
    if (size === undefined || type === undefined || !Number.isInteger(count) || count < 1) return null;
    const base = num(v['byteOffset'], 0) + num(a['byteOffset'], 0);
    const elem = size * type.bytes;
    const stride = num(v['byteStride'], 0) || elem;
    if (base < 0 || base + stride * (count - 1) + elem > view.byteLength) return null;
    const n = count * size;
    if (used + n > keys.length) {
      const next = new Float32Array(Math.max(keys.length * 2, used + n));
      next.set(keys.subarray(0, used));
      keys = next;
    }
    const from = bin.byteOffset + base;
    if (Number(a['componentType']) === 5126 && stride === elem && from % 4 === 0) keys.set(new Float32Array(bin.buffer, from, n), used);
    else {
      const scale = a['normalized'] === true ? type.norm : 1;
      for (let i = 0; i < count; i += 1) for (let k = 0; k < size; k += 1) keys[used + i * size + k] = type.read(view, base + i * stride + k * type.bytes) * scale;
    }
    const made = { start: used, count: n, size };
    used += n;
    sources.set(index, made);
    return made;
  };
  const inOrder = new Set<number>();
  const clips: ModelFileClip[] = [];
  for (const [i, def] of animations.entries()) {
    if (!isPlainObject(def) || def['extensions'] !== undefined) return null;
    const samplers = list(def['samplers']);
    const words: number[] = [];
    let duration = 0;
    for (const ch of list(def['channels'])) {
      const target = isPlainObject(ch) ? ch['target'] : null;
      const sampler = isPlainObject(ch) ? at(samplers, ch['sampler']) : null;
      if (!isPlainObject(target) || sampler === null || target['extensions'] !== undefined) return null;
      // A channel that names no node moves nothing (the loader passes it over too).
      if (target['node'] === undefined) continue;
      const path = (MODEL_CHANNEL_PATHS as readonly unknown[]).indexOf(target['path']);
      const interpolation = (MODEL_CHANNEL_INTERPOLATIONS as readonly unknown[]).indexOf(sampler['interpolation'] ?? 'LINEAR');
      const times = source(sampler['input']);
      const values = source(sampler['output']);
      if (path < 0 || interpolation < 0 || times === null || values === null || at(nodes, target['node']) === null) return null;
      const each = path === 1 ? 4 : 3;
      if (times.size !== 1 || values.size !== each || values.count !== times.count * each) return null;
      if (!inOrder.has(times.start)) {
        let last = Number.NEGATIVE_INFINITY;
        for (let k = times.start; k < times.start + times.count; k += 1) {
          const t = keys[k]!;
          if (!Number.isFinite(t) || t < last) return null;
          last = t;
        }
        inOrder.add(times.start);
      }
      duration = Math.max(duration, keys[times.start + times.count - 1]!);
      words.push(target['node'] as number, path, interpolation, times.start, times.count, values.start, values.count);
    }
    const name = typeof def['name'] === 'string' && def['name'] !== '' ? def['name'] : `animation_${i}`;
    clips.push({ name, duration, channels: Uint32Array.from(words), ...(isPlainObject(def['extras']) ? { extras: def['extras'] as Json } : {}) });
  }
  return { ...withoutClips(json, bin, accessors, views, new Set(sources.keys())), clips, keys: keys.slice(0, used) };
}

/** The document without its clips, the accessors only they used, and the bytes only those named. Indices stay as they were. */
function withoutClips(json: Json, bin: Uint8Array, accessors: readonly unknown[], views: readonly unknown[], animated: ReadonlySet<number>): { json: Json; bin: ArrayBuffer | null } {
  const { animations: _clips, ...rest } = json;
  // Every accessor outside the clips keeps its place; one a clip shares with a mesh is kept too.
  const shared = accessorsBesideClips(rest);
  const keepAccessor = (i: number): boolean => !animated.has(i) || shared.has(i);
  const keptAccessors = accessors.map((a, i) => (keepAccessor(i) ? a : null));
  const clipViews = new Set<unknown>();
  for (const i of animated) if (!keepAccessor(i)) clipViews.add((accessors[i] as Json)['bufferView']);
  for (const a of keptAccessors) for (const view of viewsOf(a)) clipViews.delete(view);
  // Trailing gaps go: most files keep their clips' accessors last, and a list of nothing is still copied between threads.
  while (keptAccessors.length > 0 && keptAccessors[keptAccessors.length - 1] === null) keptAccessors.pop();
  let size = 0;
  const places: number[] = [];
  for (const [i, v] of views.entries()) {
    places.push(size);
    if (!clipViews.has(i)) size += Math.ceil(num((v as Json)['byteLength'], 0) / 4) * 4;
  }
  const out = new Uint8Array(size);
  const keptViews = views.map((raw, i) => {
    if (clipViews.has(i)) return null;
    const v = raw as Json;
    const from = num(v['byteOffset'], 0);
    out.set(bin.subarray(from, from + num(v['byteLength'], 0)), places[i]);
    return { ...v, byteOffset: places[i] };
  });
  while (keptViews.length > 0 && keptViews[keptViews.length - 1] === null) keptViews.pop();
  return { json: { ...rest, accessors: keptAccessors, bufferViews: keptViews, buffers: [{ byteLength: size }] }, bin: size > 0 ? out.buffer : null };
}

/** The views an accessor names: its own, and those of its sparse part. */
function viewsOf(accessor: unknown): unknown[] {
  if (!isPlainObject(accessor)) return [];
  const { indices, values } = isPlainObject(accessor['sparse']) ? accessor['sparse'] : ({} as Json);
  return [accessor, indices, values].map((part) => (isPlainObject(part) ? part['bufferView'] : undefined));
}

/** The accessors meshes and skins name (attributes in extensions included). */
function accessorsBesideClips(json: Json): Set<number> {
  const out = new Set<number>();
  const add = (v: unknown): void => {
    if (typeof v === 'number') out.add(v);
  };
  const addAll = (v: unknown): void => {
    if (isPlainObject(v)) for (const x of Object.values(v)) add(x);
  };
  for (const s of list(json['skins'])) if (isPlainObject(s)) add(s['inverseBindMatrices']);
  for (const m of list(json['meshes'])) {
    for (const p of isPlainObject(m) ? list(m['primitives']) : []) {
      if (!isPlainObject(p)) continue;
      add(p['indices']);
      addAll(p['attributes']);
      for (const t of list(p['targets'])) addAll(t);
    }
  }
  for (const n of list(json['nodes'])) {
    const ext = isPlainObject(n) && isPlainObject(n['extensions']) ? n['extensions'] : null;
    for (const e of ext === null ? [] : Object.values(ext)) if (isPlainObject(e)) addAll(e['attributes']);
  }
  return out;
}
