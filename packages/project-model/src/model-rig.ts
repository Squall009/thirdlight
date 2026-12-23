/**
 * A model's rig as simulation data — its node hierarchy (rest
 * transforms) and the node animation channels of its clips, read from the
 * GLB bytes.
 *
 * Why: sockets (an entity attached to a named node of another entity's
 * model) are resolved in the simulation step, so the page, the simulation
 * worker and the static export place an attached entity identically and a
 * replay reproduces it. The runtime never loads models, so the play/export
 * closure reads the rig once from the asset's bytes (the digest-verified
 * blob) and ships it as data; the runtime evaluates the animator's pose on it
 * (`runtime/src/rig-pose.ts`) the way three.js's mixer poses the rendered
 * model.
 *
 * - Nodes: the default scene's nodes in depth-first order (parents first),
 *   each with its parent index (−1 at the root) and its rest translation,
 *   rotation and scale (a node `matrix` is decomposed like three.js does).
 * - Names follow three.js's GLTFLoader naming (so the node a designer picks
 *   is the node the renderer draws): whitespace → `_`, `[ ] . : /` removed,
 *   a repeated name gets `_1`, `_2`, … in the loader's order (scene names,
 *   then each scene's nodes depth-first; a node's camera and light names
 *   right after it). Unnamed nodes have the name `''` (not addressable).
 * - Clips: every animation (`name`, else `animation_<index>`), its
 *   translation/rotation/scale channels (morph `weights` are not node
 *   poses), key times and values as stored (normalized integers scaled like
 *   three.js), the interpolation, and the duration (the last key time).
 *   A channel names its node (`#<index>` for an unnamed node of the same
 *   file), so clips of an animation-only file bind by name to another rig.
 * - A clip's channels are packed ({@link ModelRigClip.keys}): a game's rigs
 *   are all in its start files and in its simulation's memory, and few of
 *   their clips ever move a socket. {@link rigClipChannels} reads one.
 *
 * Pure: bytes in, data out; no I/O, no three.js.
 */

import { base64ToBytes, bytesToBase64, composeMat4, decomposeMat4, invertMat4, isPlainObject, mat4, mulMat4, readGlb } from '@thirdlight/shared';

export type RigPath = 'translation' | 'rotation' | 'scale';
export type RigInterpolation = 'LINEAR' | 'STEP' | 'CUBICSPLINE';

export interface ModelRigNode {
  name: string;
  /** The parent's index in `nodes` (−1: a root of the scene). */
  parent: number;
  t: [number, number, number];
  r: [number, number, number, number];
  s: [number, number, number];
}

export interface ModelRigChannel {
  /** The node's name, or `#<index>` (an unnamed node of the clip's own file). */
  node: string;
  path: RigPath;
  interpolation: RigInterpolation;
  times: Float32Array;
  /** 3 (translation, scale) or 4 (rotation) values per key; ×3 for CUBICSPLINE (in-tangent, value, out-tangent). */
  values: Float32Array;
}

export interface ModelRigClip {
  /** The asset whose file holds the clip (a model's own, or an animation-only file for its rig). */
  assetId: string;
  name: string;
  /** Seconds (the last key time of any channel). */
  duration: number;
  /** The nodes the channels drive, as {@link ModelRigChannel.node}. */
  nodes: string[];
  /**
   * The channels as base64 of little-endian 32-bit words: how many, then four words each (the node's index in
   * `nodes` with the path at bit 24 and the interpolation at bit 28; the keys; where the times start; where the
   * values start), then the times and values as floats. Channels with equal times share them; a channel that stays
   * still holds its first key only.
   */
  keys: string;
}

export interface ModelRig {
  nodes: ModelRigNode[];
  clips: ModelRigClip[];
  /** Clips were left out: the rig's key data passed {@link MODEL_RIG_LIMITS}.keyNumbers. */
  truncated?: true;
}

/**
 * Engine limits of a rig as data: a guard against a broken file, far above
 * what a character needs (a body with 250 clips of 60 bones holds about a
 * million numbers). Key numbers are those a clip stores once packed (times
 * and values; 4,194,304 is 22 MB of text). Clips are per file. Clips past
 * the limit are left out and the rig is
 * marked `truncated` (a socket on it then warns once in the play log). The
 * budget is per model (its animation-only files included), never shared
 * across the project, so a game's hundredth character is read like its first.
 */
export const MODEL_RIG_LIMITS = Object.freeze({ nodes: 4096, clips: 1024, keyNumbers: 4_194_304 });

type Json = Record<string, unknown>;

/** three.js `PropertyBinding.sanitizeNodeName`. */
export function sanitizeRigNodeName(name: string): string {
  return name.replace(/\s/g, '_').replace(/[[\].:/]/g, '');
}

export const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
/** Bytes per component and the normalized scale three.js applies (`getNormalizedComponentScale`). */
export const COMPONENT_TYPES: Record<number, { bytes: number; read: (v: DataView, o: number) => number; norm: number }> = {
  5120: { bytes: 1, read: (v, o) => v.getInt8(o), norm: 1 / 127 },
  5121: { bytes: 1, read: (v, o) => v.getUint8(o), norm: 1 / 255 },
  5122: { bytes: 2, read: (v, o) => v.getInt16(o, true), norm: 1 / 32767 },
  5123: { bytes: 2, read: (v, o) => v.getUint16(o, true), norm: 1 / 65535 },
  5125: { bytes: 4, read: (v, o) => v.getUint32(o, true), norm: 1 },
  5126: { bytes: 4, read: (v, o) => v.getFloat32(o, true), norm: 1 },
};

/** Whether a GLB has a skin (its meshes follow bones: a world-space projector would slide over them). */
export function glbHasSkins(bytes: Uint8Array): boolean {
  const c = readGlb(bytes);
  return typeof c !== 'string' && Array.isArray(c.json['skins']) && c.json['skins'].length > 0;
}

/** An accessor's numbers (normalized integers scaled; null when it cannot be read). */
function readAccessor(json: Json, bin: DataView | null, index: unknown): { data: number[]; size: number } | null {
  const accessors = Array.isArray(json['accessors']) ? (json['accessors'] as unknown[]) : [];
  const views = Array.isArray(json['bufferViews']) ? (json['bufferViews'] as unknown[]) : [];
  if (typeof index !== 'number' || !Number.isInteger(index)) return null;
  const a = accessors[index];
  if (!isPlainObject(a) || a['sparse'] !== undefined || typeof a['bufferView'] !== 'number') return null;
  const size = COMPONENTS[String(a['type'])];
  const ct = COMPONENT_TYPES[Number(a['componentType'])];
  const count = a['count'];
  if (size === undefined || ct === undefined || typeof count !== 'number' || !Number.isInteger(count) || count < 0) return null;
  const view = views[a['bufferView'] as number];
  if (!isPlainObject(view) || bin === null || (view['buffer'] ?? 0) !== 0) return null;
  const base = (typeof view['byteOffset'] === 'number' ? view['byteOffset'] : 0) + (typeof a['byteOffset'] === 'number' ? a['byteOffset'] : 0);
  const elem = size * ct.bytes;
  const stride = typeof view['byteStride'] === 'number' && view['byteStride'] > 0 ? view['byteStride'] : elem;
  if (count > 0 && base + stride * (count - 1) + elem > bin.byteLength) return null;
  const scale = a['normalized'] === true ? ct.norm : 1;
  const data: number[] = new Array<number>(count * size);
  for (let i = 0; i < count; i += 1) {
    for (let k = 0; k < size; k += 1) {
      const v = ct.read(bin, base + i * stride + k * ct.bytes);
      data[i * size + k] = scale === 1 ? v : Math.fround(v * scale);
    }
  }
  return { data, size };
}

const RIG_PATHS: readonly RigPath[] = ['translation', 'rotation', 'scale'];
const INTERPOLATIONS: readonly RigInterpolation[] = ['LINEAR', 'STEP', 'CUBICSPLINE'];
const PATH_SHIFT = 24;
const INTERPOLATION_SHIFT = 28;
const CHANNEL_WORDS = 4;

const sameNumbers = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

/** The part of a channel's largest number its keys may differ by and still count as one value: the rounding a tool that bakes or retargets a clip leaves (3 µm on a 30 cm bone). */
const STILL = 1e-5;

/** Whether every key holds the first one's value (exporters write a track for each bone's translation and scale, and few of those move). */
const constant = (keys: number, values: ArrayLike<number>): boolean => {
  const size = values.length / keys;
  let largest = 0;
  let moved = 0;
  for (let i = 0; i < values.length; i += 1) {
    largest = Math.max(largest, Math.abs(values[i]!));
    moved = Math.max(moved, Math.abs(values[i]! - values[i % size]!));
  }
  return moved <= largest * STILL;
};

/** Channels as a clip holds them ({@link rigClipChannels} is the way back). */
export function packRigChannels(channels: readonly { node: string; path: RigPath; interpolation: RigInterpolation; times: ArrayLike<number>; values: ArrayLike<number> }[]): Pick<ModelRigClip, 'nodes' | 'keys'> & { keyNumbers: number } {
  const nodes: string[] = [];
  const nodeAt = new Map<string, number>();
  const head: number[] = [channels.length];
  const runs: ArrayLike<number>[] = [];
  const times: { run: ArrayLike<number>; at: number }[] = [];
  let at = 1 + channels.length * CHANNEL_WORDS;
  const put = (run: ArrayLike<number>): number => {
    runs.push(run);
    at += run.length;
    return at - run.length;
  };
  for (const channel of channels) {
    let c = channel;
    if (c.interpolation !== 'CUBICSPLINE' && c.times.length > 1 && constant(c.times.length, c.values)) {
      const size = c.values.length / c.times.length;
      c = { ...c, times: [c.times[0]!], values: Array.from({ length: size }, (_, k) => c.values[k]!) };
    }
    let node = nodeAt.get(c.node);
    if (node === undefined) {
      nodeAt.set(c.node, (node = nodes.length));
      nodes.push(c.node);
    }
    let shared = times.find((t) => sameNumbers(t.run, c.times));
    if (shared === undefined) times.push((shared = { run: c.times, at: put(c.times) }));
    head.push(node | (RIG_PATHS.indexOf(c.path) << PATH_SHIFT) | (INTERPOLATIONS.indexOf(c.interpolation) << INTERPOLATION_SHIFT), c.times.length, shared.at, put(c.values));
  }
  const words = new Uint32Array(at);
  words.set(head);
  const floats = new Float32Array(words.buffer);
  let o = head.length;
  for (const run of runs) {
    floats.set(run, o);
    o += run.length;
  }
  return { nodes, keys: bytesToBase64(new Uint8Array(words.buffer)), keyNumbers: at - head.length };
}

/** A clip's channels, read from its packed keys (their numbers are views of one buffer); null when they are not what a build packs. */
export function rigClipChannels(clip: Pick<ModelRigClip, 'nodes' | 'keys'>): ModelRigChannel[] | null {
  const bytes = base64ToBytes(clip.keys);
  if (bytes === null || bytes.length < 4 || bytes.length % 4 !== 0) return null;
  const words = new Uint32Array(bytes.buffer);
  const n = words[0]!;
  if (1 + n * CHANNEL_WORDS > words.length) return null;
  const out: ModelRigChannel[] = [];
  for (let i = 0; i < n; i += 1) {
    const [what, keys, times, values] = words.subarray(1 + i * CHANNEL_WORDS, 1 + (i + 1) * CHANNEL_WORDS) as unknown as [number, number, number, number];
    const node = clip.nodes[what & ((1 << PATH_SHIFT) - 1)];
    const path = RIG_PATHS[(what >>> PATH_SHIFT) & 15];
    const interpolation = INTERPOLATIONS[what >>> INTERPOLATION_SHIFT];
    if (node === undefined || path === undefined || interpolation === undefined || keys === 0) return null;
    const count = keys * PATHS[path]!.size * (interpolation === 'CUBICSPLINE' ? 3 : 1);
    if (times + keys > words.length || values + count > words.length) return null;
    out.push({ node, path, interpolation, times: new Float32Array(bytes.buffer, times * 4, keys), values: new Float32Array(bytes.buffer, values * 4, count) });
  }
  return out;
}

const PATHS: Record<string, { path: RigPath; size: number }> = {
  translation: { path: 'translation', size: 3 },
  rotation: { path: 'rotation', size: 4 },
  scale: { path: 'scale', size: 3 },
};

/**
 * Every node's name as three.js's GLTFLoader gives it (its createUniqueName,
 * in its order: scene names, then each scene's nodes depth-first with a
 * node's camera and light names right after it), by node index; `''` for an
 * unnamed node. Nodes no scene reaches have no entry.
 */
function loaderNodeNames(json: Json): Map<number, string> {
  const nodesDef = Array.isArray(json['nodes']) ? (json['nodes'] as unknown[]) : [];
  const scenes = Array.isArray(json['scenes']) ? (json['scenes'] as unknown[]) : [];
  const cameras = Array.isArray(json['cameras']) ? (json['cameras'] as unknown[]) : [];
  const lightsExt = isPlainObject(json['extensions']) ? (json['extensions'] as Json)['KHR_lights_punctual'] : undefined;
  const lights = isPlainObject(lightsExt) && Array.isArray(lightsExt['lights']) ? (lightsExt['lights'] as unknown[]) : [];
  const used = new Map<string, number>();
  const unique = (original: string): string => {
    const s = sanitizeRigNodeName(original);
    const n = used.get(s);
    if (n !== undefined) {
      used.set(s, n + 1);
      return `${s}_${n + 1}`;
    }
    used.set(s, 0);
    return s;
  };
  const nodeName = new Map<number, string>();
  const namedCameras = new Set<number>();
  const namedLights = new Set<number>();
  const reserve = (index: number, depth: number): void => {
    if (depth > 256 || nodeName.has(index)) return;
    const def = nodesDef[index];
    if (!isPlainObject(def)) return;
    nodeName.set(index, typeof def['name'] === 'string' && def['name'] !== '' ? unique(def['name']) : '');
    const cam = def['camera'];
    if (typeof cam === 'number' && !namedCameras.has(cam)) {
      namedCameras.add(cam);
      const c = cameras[cam];
      if (isPlainObject(c) && typeof c['name'] === 'string' && c['name'] !== '') unique(c['name']);
    }
    const lx = isPlainObject(def['extensions']) ? (def['extensions'] as Json)['KHR_lights_punctual'] : undefined;
    if (isPlainObject(lx) && typeof lx['light'] === 'number' && !namedLights.has(lx['light'])) {
      const li = lx['light'];
      namedLights.add(li);
      const l = lights[li];
      unique(isPlainObject(l) && typeof l['name'] === 'string' && l['name'] !== '' ? l['name'] : `light_${li}`);
    }
    const kids = Array.isArray(def['children']) ? (def['children'] as unknown[]) : [];
    for (const k of kids) if (typeof k === 'number') reserve(k, depth + 1);
  };
  for (const sc of scenes) {
    if (!isPlainObject(sc)) continue;
    if (typeof sc['name'] === 'string' && sc['name'] !== '') unique(sc['name']);
    for (const n of Array.isArray(sc['nodes']) ? (sc['nodes'] as unknown[]) : []) if (typeof n === 'number') reserve(n, 0);
  }

  return nodeName;
}

/**
 * Read a model's rig from its GLB bytes. `assetId` stamps the clips (the
 * runtime looks a pose clip up by asset and name). Never throws.
 */
export function readModelRig(bytes: Uint8Array, assetId: string, keyBudget: number = MODEL_RIG_LIMITS.keyNumbers): { ok: true; rig: ModelRig; keyNumbers: number } | { ok: false; message: string } {
  const chunks = readGlb(bytes);
  if (typeof chunks === 'string') return { ok: false, message: chunks };
  const json = chunks.json;
  const bin = chunks.bin === null ? null : new DataView(chunks.bin.buffer, chunks.bin.byteOffset, chunks.bin.byteLength);
  const nodesDef = Array.isArray(json['nodes']) ? (json['nodes'] as unknown[]) : [];
  const scenes = Array.isArray(json['scenes']) ? (json['scenes'] as unknown[]) : [];

  const nodeName = loaderNodeNames(json);

  // The default scene's hierarchy, depth-first.
  const sceneIndex = typeof json['scene'] === 'number' ? json['scene'] : 0;
  const scene = scenes[sceneIndex];
  const nodes: ModelRigNode[] = [];
  const rigIndex = new Map<number, number>();
  const visit = (index: number, parent: number, depth: number): void => {
    if (depth > 256 || rigIndex.has(index) || nodes.length >= MODEL_RIG_LIMITS.nodes) return;
    const def = nodesDef[index];
    if (!isPlainObject(def)) return;
    let t: [number, number, number] = [0, 0, 0];
    let r: [number, number, number, number] = [0, 0, 0, 1];
    let s: [number, number, number] = [1, 1, 1];
    const nums = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null);
    const m = nums(def['matrix'], 16);
    if (m !== null) {
      decomposeMat4(m, t, r, s);
    } else {
      const tt = nums(def['translation'], 3);
      const rr = nums(def['rotation'], 4);
      const ss = nums(def['scale'], 3);
      if (tt !== null) t = [tt[0]!, tt[1]!, tt[2]!];
      if (rr !== null) r = [rr[0]!, rr[1]!, rr[2]!, rr[3]!];
      if (ss !== null) s = [ss[0]!, ss[1]!, ss[2]!];
    }
    const at = nodes.length;
    rigIndex.set(index, at);
    nodes.push({ name: nodeName.get(index) ?? '', parent, t, r, s });
    const kids = Array.isArray(def['children']) ? (def['children'] as unknown[]) : [];
    for (const k of kids) if (typeof k === 'number') visit(k, at, depth + 1);
  };
  if (isPlainObject(scene)) for (const n of Array.isArray(scene['nodes']) ? (scene['nodes'] as unknown[]) : []) if (typeof n === 'number') visit(n, -1, 0);

  // Clips (node channels only), within the key budget.
  const animations = Array.isArray(json['animations']) ? (json['animations'] as unknown[]) : [];
  const clips: ModelRigClip[] = [];
  let keyNumbers = 0;
  let truncated = false;
  for (let ai = 0; ai < animations.length && clips.length < MODEL_RIG_LIMITS.clips; ai += 1) {
    const anim = animations[ai];
    if (!isPlainObject(anim)) continue;
    const samplers = Array.isArray(anim['samplers']) ? (anim['samplers'] as unknown[]) : [];
    const channels: Parameters<typeof packRigChannels>[0][number][] = [];
    let duration = 0;
    for (const ch of Array.isArray(anim['channels']) ? (anim['channels'] as unknown[]) : []) {
      if (!isPlainObject(ch) || !isPlainObject(ch['target'])) continue;
      const target = ch['target'] as Json;
      const p = PATHS[String(target['path'])];
      const nodeIndex = target['node'];
      if (p === undefined || typeof nodeIndex !== 'number' || !rigIndex.has(nodeIndex)) continue;
      const sampler = samplers[ch['sampler'] as number];
      if (!isPlainObject(sampler)) continue;
      const interp = sampler['interpolation'] === 'STEP' || sampler['interpolation'] === 'CUBICSPLINE' ? (sampler['interpolation'] as RigInterpolation) : 'LINEAR';
      const input = readAccessor(json, bin, sampler['input']);
      const output = readAccessor(json, bin, sampler['output']);
      if (input === null || output === null || input.size !== 1 || output.size !== p.size || input.data.length === 0) continue;
      const perKey = p.size * (interp === 'CUBICSPLINE' ? 3 : 1);
      if (output.data.length !== input.data.length * perKey) continue;
      const name = nodeName.get(nodeIndex) ?? '';
      channels.push({ node: name !== '' ? name : `#${rigIndex.get(nodeIndex)!}`, path: p.path, interpolation: interp, times: input.data, values: output.data });
      duration = Math.max(duration, input.data[input.data.length - 1]!);
    }
    // A caller that wants the nodes alone gives no budget: nothing is packed for it.
    const packed = keyBudget > 0 || channels.length === 0 ? packRigChannels(channels) : null;
    if (packed === null || keyNumbers + packed.keyNumbers > keyBudget) {
      truncated = true;
      continue;
    }
    keyNumbers += packed.keyNumbers;
    clips.push({ assetId, name: typeof anim['name'] === 'string' && anim['name'] !== '' ? anim['name'] : `animation_${ai}`, duration, nodes: packed.nodes, keys: packed.keys });
  }
  return { ok: true, rig: { nodes, clips, ...(truncated ? { truncated: true as const } : {}) }, keyNumbers };
}

/** One skin's bones: joint names in joint order and their inverse bind matrices (16 numbers each, column-major; null: stored in a form this reader does not decode, such as a compressed view). */
export interface ModelSkinBones {
  joints: string[];
  inverseBinds: number[] | null;
}

/**
 * The bones of a model's skins, read from its GLB bytes, in skin order then
 * joint order, named as {@link readModelRig} names nodes (the loader's
 * names, so a part's joints and a rig's match as the renderer binds them).
 * A skin without `inverseBindMatrices` has identity binds, as glTF says.
 *
 * A file with no mesh and no skin (a bare skeleton) gives one skin of all
 * its nodes in file order, each bound at its rest pose: its inverse bind is
 * the inverse of the node's world matrix with every node at rest. A file
 * with meshes and no skin gives no skins. `fromNodes` says the second case.
 * Never throws.
 */
export function readModelSkins(bytes: Uint8Array): { ok: true; skins: ModelSkinBones[]; fromNodes: boolean } | { ok: false; message: string } {
  const chunks = readGlb(bytes);
  if (typeof chunks === 'string') return { ok: false, message: chunks };
  return readSkinsOf(chunks.json, chunks.bin === null ? null : new DataView(chunks.bin.buffer, chunks.bin.byteOffset, chunks.bin.byteLength));
}

/** {@link readModelSkins} of a container already read. */
export function readSkinsOf(json: Json, bin: DataView | null): ReturnType<typeof readModelSkins> {
  const nodesDef = Array.isArray(json['nodes']) ? (json['nodes'] as unknown[]) : [];
  const names = loaderNodeNames(json);
  const nameOf = (i: number): string => {
    const known = names.get(i);
    if (known !== undefined) return known;
    const def = nodesDef[i];
    return isPlainObject(def) && typeof def['name'] === 'string' ? sanitizeRigNodeName(def['name']) : '';
  };
  const skinsDef = Array.isArray(json['skins']) ? (json['skins'] as unknown[]) : [];
  if (skinsDef.length > 0) {
    const skins: ModelSkinBones[] = [];
    for (let si = 0; si < skinsDef.length; si += 1) {
      const skin = skinsDef[si];
      const joints = isPlainObject(skin) && Array.isArray(skin['joints']) ? (skin['joints'] as unknown[]) : null;
      if (joints === null || joints.length === 0) return { ok: false, message: `skin ${si} lists no joints` };
      const bad = joints.findIndex((j) => typeof j !== 'number' || !Number.isInteger(j) || j < 0 || j >= nodesDef.length);
      if (bad >= 0) return { ok: false, message: `skin ${si} joint ${bad} names no node of the file` };
      let inverseBinds: number[] | null;
      if ((skin as Json)['inverseBindMatrices'] === undefined) {
        inverseBinds = joints.flatMap(() => Array.from(mat4()));
      } else {
        const ibm = readAccessor(json, bin, (skin as Json)['inverseBindMatrices']);
        inverseBinds = ibm !== null && ibm.size === 16 && ibm.data.length === joints.length * 16 ? ibm.data : null;
      }
      skins.push({ joints: joints.map((j) => nameOf(j as number)), inverseBinds });
    }
    return { ok: true, skins, fromNodes: false };
  }
  const meshless = nodesDef.every((n) => !isPlainObject(n) || n['mesh'] === undefined);
  if (!meshless || nodesDef.length === 0) return { ok: true, skins: [], fromNodes: false };
  // A bare skeleton: every node a bone, bound where it stands at rest.
  const parentOf = new Map<number, number>();
  nodesDef.forEach((n, i) => {
    if (isPlainObject(n) && Array.isArray(n['children'])) for (const c of n['children'] as unknown[]) if (typeof c === 'number' && !parentOf.has(c)) parentOf.set(c, i);
  });
  const local = (i: number): number[] => {
    const def = nodesDef[i];
    const out = Array.from(mat4());
    if (!isPlainObject(def)) return out;
    const nums = (v: unknown, n: number): number[] | null => (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null);
    const m = nums(def['matrix'], 16);
    if (m !== null) return [...m];
    return composeMat4(out, nums(def['translation'], 3) ?? [0, 0, 0], nums(def['rotation'], 4) ?? [0, 0, 0, 1], nums(def['scale'], 3) ?? [1, 1, 1]);
  };
  const world = new Map<number, number[]>();
  const worldOf = (i: number, depth: number): number[] => {
    const known = world.get(i);
    if (known !== undefined) return known;
    const parent = parentOf.get(i);
    const own = local(i);
    const w = parent === undefined || depth > 256 ? own : mulMat4(Array.from(mat4()), worldOf(parent, depth + 1), own);
    world.set(i, w);
    return w;
  };
  const inverseBinds: number[] = [];
  for (let i = 0; i < nodesDef.length; i += 1) inverseBinds.push(...invertMat4(Array.from(mat4()), worldOf(i, 0)));
  return { ok: true, skins: [{ joints: nodesDef.map((_, i) => nameOf(i)), inverseBinds }], fromNodes: true };
}

/** The addressable node names of a rig, in order (unnamed nodes left out). */
export function rigNodeNames(rig: ModelRig): string[] {
  return rig.nodes.map((n) => n.name).filter((n) => n !== '');
}

/** A shape check of rig data (a manifest or snapshot carries it); null when it is well-formed. */
export function validateModelRig(v: unknown): string | null {
  if (!isPlainObject(v)) return 'a rig is { nodes, clips }';
  const nodes = v['nodes'];
  const clips = v['clips'];
  if (!Array.isArray(nodes) || nodes.length > MODEL_RIG_LIMITS.nodes) return `rig nodes must be a list of at most ${MODEL_RIG_LIMITS.nodes}`;
  const fin = (x: unknown, n: number): boolean => Array.isArray(x) && x.length === n && x.every((y) => typeof y === 'number' && Number.isFinite(y));
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (!isPlainObject(n) || typeof n['name'] !== 'string' || typeof n['parent'] !== 'number' || !Number.isInteger(n['parent']) || n['parent'] < -1 || n['parent'] >= i || !fin(n['t'], 3) || !fin(n['r'], 4) || !fin(n['s'], 3)) {
      return `rig node ${i} must be { name, parent (an earlier index or -1), t [3], r [4], s [3] }`;
    }
  }
  if (!Array.isArray(clips) || clips.length > MODEL_RIG_LIMITS.clips * 4) return 'rig clips must be a list';
  for (let i = 0; i < clips.length; i += 1) {
    const c = clips[i];
    if (!isPlainObject(c) || typeof c['assetId'] !== 'string' || typeof c['name'] !== 'string' || typeof c['duration'] !== 'number' || !Number.isFinite(c['duration']) || !Array.isArray(c['nodes']) || !c['nodes'].every((n) => typeof n === 'string') || typeof c['keys'] !== 'string' || c['keys'].length % 4 !== 0) {
      return `rig clip ${i} must be { assetId, name, duration, nodes, keys (base64) }`;
    }
  }
  if (v['truncated'] !== undefined && v['truncated'] !== true) return 'truncated is true or absent';
  return null;
}
