/**
 * A model node's pose in the simulation — the rig (project-model
 * `ModelRig`, read from the GLB by the play/export closure) posed by the
 * animator's pose the way the renderer poses the drawn model
 * (`three-adapter/src/model-pose.ts`; both give the numbers of three.js's
 * `AnimationMixer`), so a socket sits where the node is drawn.
 *
 * - Sampling: three.js's interpolants — linear (quaternions slerped),
 *   step (the key at or before the time), glTF cubic spline (Hermite with the
 *   stored tangents, quaternions normalized); before the first key the first
 *   value, after the last key the last.
 * - Mixing (three.js `PropertyMixer`): per node property, every playing clip
 *   that animates it is accumulated in clip order as a weighted running mix
 *   (lerp, or slerp for rotations); a total weight under 1 is mixed with the
 *   rest value by the remainder.
 * - Override layers: a clip of layer i drives only the nodes
 *   the layer covers; a clip's weight is scaled by Π(1 − L_j) over the later
 *   layers j covering the node, L_j = layer weight × min(1, its clip
 *   weights) — the same factors the renderer's layered actions get.
 * - Node matrices compose parent-first (column-major 4×4, like three.js).
 * - The bones a pose puts in their place (`placed`) take their rotation and
 *   translation from there, whatever the clips say.
 * - A pose's look-at turn (`look`) rotates its bones about their pivots in
 *   the model's space after the clips, as the renderer does.
 *
 * Pure and deterministic (plain doubles, fixed order): page, worker and
 * export compute the same pose.
 *
 * Why a poser beside the renderer's: the simulation runs without three.js
 * (worker, Node), must give the same bits everywhere, and asks for one node at
 * a time; the renderer's works a whole crowd's bones into the matrices the GPU
 * reads. tests/integration/sockets/rig-parity.test.ts holds the two together.
 */
import { composeMat4, decomposeMat4, mat4, mulMat4, quatMultiply, type Mat4 } from '@thirdlight/shared';
import { rigClipChannels, type ModelRig, type ModelRigChannel, type ModelRigClip } from '@thirdlight/project-model';

import type { AnimatorPose } from './animator';
import { quatConj } from './look-at';

/** three.js `Quaternion.slerpFlat`: dst[d..d+3] := slerp(src0[a..], src1[b..], t). */
export function slerpFlat(dst: number[] | Float64Array, d: number, src0: ArrayLike<number>, a: number, src1: ArrayLike<number>, b: number, t: number): void {
  let x0 = src0[a]!, y0 = src0[a + 1]!, z0 = src0[a + 2]!, w0 = src0[a + 3]!;
  const x1 = src1[b]!, y1 = src1[b + 1]!, z1 = src1[b + 2]!, w1 = src1[b + 3]!;
  if (t === 0) {
    dst[d] = x0;
    dst[d + 1] = y0;
    dst[d + 2] = z0;
    dst[d + 3] = w0;
    return;
  }
  if (t === 1) {
    dst[d] = x1;
    dst[d + 1] = y1;
    dst[d + 2] = z1;
    dst[d + 3] = w1;
    return;
  }
  if (w0 !== w1 || x0 !== x1 || y0 !== y1 || z0 !== z1) {
    let s = 1 - t;
    const cos = x0 * x1 + y0 * y1 + z0 * z1 + w0 * w1;
    const dir = cos >= 0 ? 1 : -1;
    const sqrSin = 1 - cos * cos;
    if (sqrSin > Number.EPSILON) {
      const sin = Math.sqrt(sqrSin);
      const len = Math.atan2(sin, cos * dir);
      s = Math.sin(s * len) / sin;
      t = Math.sin(t * len) / sin;
    }
    const tDir = t * dir;
    x0 = x0 * s + x1 * tDir;
    y0 = y0 * s + y1 * tDir;
    z0 = z0 * s + z1 * tDir;
    w0 = w0 * s + w1 * tDir;
    if (s === 1 - t) {
      const f = 1 / Math.sqrt(x0 * x0 + y0 * y0 + z0 * z0 + w0 * w0);
      x0 *= f;
      y0 *= f;
      z0 *= f;
      w0 *= f;
    }
  }
  dst[d] = x0;
  dst[d + 1] = y0;
  dst[d + 2] = z0;
  dst[d + 3] = w0;
}

/** Sample one channel at `time` into `out` (three.js's interpolants). */
export function sampleChannel(ch: ModelRigChannel, time: number, out: number[]): void {
  const size = ch.path === 'rotation' ? 4 : 3;
  const times = ch.times;
  const values = ch.values;
  const n = times.length;
  const cubic = ch.interpolation === 'CUBICSPLINE';
  const stride = cubic ? size * 3 : size;
  const valueAt = (i: number): number => i * stride + (cubic ? size : 0);
  // Before the first key / after the last: that key's value.
  if (!(time > times[0]!)) {
    const o = valueAt(0);
    for (let k = 0; k < size; k += 1) out[k] = values[o + k]!;
    return;
  }
  if (time >= times[n - 1]!) {
    const o = valueAt(n - 1);
    for (let k = 0; k < size; k += 1) out[k] = values[o + k]!;
    return;
  }
  // i1: the first key after `time` (binary search; keys are non-decreasing).
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! <= time) lo = mid + 1;
    else hi = mid;
  }
  const i1 = lo;
  const t0 = times[i1 - 1]!;
  const t1 = times[i1]!;
  if (ch.interpolation === 'STEP') {
    const o = valueAt(i1 - 1);
    for (let k = 0; k < size; k += 1) out[k] = values[o + k]!;
    return;
  }
  if (cubic) {
    const td = t1 - t0;
    const p = (time - t0) / td;
    const pp = p * p;
    const ppp = pp * p;
    const s2 = -2 * ppp + 3 * pp;
    const s3 = ppp - pp;
    const s0 = 1 - s2;
    const s1 = s3 - pp + p;
    const off1 = i1 * stride;
    const off0 = off1 - stride;
    for (let k = 0; k < size; k += 1) {
      const p0 = values[off0 + k + size]!;
      const m0 = values[off0 + k + size * 2]! * td;
      const p1 = values[off1 + k + size]!;
      const m1 = values[off1 + k]! * td;
      out[k] = s0 * p0 + s1 * m0 + s2 * p1 + s3 * m1;
    }
    if (size === 4) {
      const len = Math.hypot(out[0]!, out[1]!, out[2]!, out[3]!);
      if (len > 0) for (let k = 0; k < 4; k += 1) out[k] = out[k]! / len;
    }
    return;
  }
  const alpha = (time - t0) / (t1 - t0);
  const o0 = (i1 - 1) * size;
  const o1 = i1 * size;
  if (size === 4) {
    slerpFlat(out, 0, values, o0, values, o1, alpha);
    return;
  }
  for (let k = 0; k < size; k += 1) out[k] = values[o0 + k]! * (1 - alpha) + values[o1 + k]! * alpha;
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
/** Whether an override layer drives a node. */
const covers = (layer: { readonly mask: readonly string[] }, name: string): boolean => layer.mask.length === 0 || layer.mask.includes(name);

type NodeProperty = 'translation' | 'rotation' | 'scale';
/** A node's property as a place in a clip's channels: three to a node. */
const PROPERTY: Readonly<Record<NodeProperty, number>> = { translation: 0, rotation: 1, scale: 2 };

/** A clip of the rig, its place among the rig's clips (the renderer's action order) and its channels by node and property, bound when it first moves a node asked for. */
interface HeldClip {
  readonly clip: ModelRigClip;
  readonly order: number;
  channels: readonly (ModelRigChannel | undefined)[] | null;
}

/** What a clip gives a pose: at which time, how much, and through which layer (−1: the base layer). */
interface Contribution {
  readonly held: HeldClip;
  readonly part: number | undefined;
  readonly layer: number;
  time: number;
  /** The heaviest entry's weight (it sets the time) and all of them together. */
  heaviest: number;
  weight: number;
}

/** The pose of one model's nodes (one per rig; reused for every entity showing that model). */
export class RigPoser {
  private readonly parent: Int32Array;
  private readonly byName = new Map<string, number>();
  /** By asset, then by name; and how many there are. */
  private readonly clips = new Map<string, Map<string, HeldClip>>();
  private held = 0;
  private readonly scratchLocal = mat4();
  private readonly scratchOut = mat4();
  private readonly tmp: number[] = [0, 0, 0, 0];
  /** The pose read last (one pose is read node by node), what plays in it, and how much each of its layers replaces what is under it. */
  private lastPose: AnimatorPose | null = null;
  private playing: Contribution[] = [];
  private influence: number[] = [];
  private readonly acc: number[] = [0, 0, 0, 0];
  /** Where the nodes asked for so far stand in one pose (what hangs on somebody hangs on several, whose parents are the same), and in which reading each was found. */
  private stoodIn: AnimatorPose | null | undefined = undefined;
  private readonly stood: Mat4[] = [];
  private readonly foundIn: Int32Array;
  private reading = 0;

  constructor(
    readonly rig: ModelRig,
    private readonly ownAssetId: string,
    /** The clips of a file that are not among the rig's: another model's, or made for one. They move the bones that have the same names here. */
    private readonly others: (assetId: string) => readonly ModelRigClip[] = () => [],
  ) {
    this.parent = Int32Array.from(rig.nodes.map((n) => n.parent));
    this.foundIn = new Int32Array(rig.nodes.length);
    rig.nodes.forEach((n, i) => {
      if (n.name !== '' && !this.byName.has(n.name)) this.byName.set(n.name, i);
    });
    this.hold(rig.clips);
  }

  private hold(clips: readonly ModelRigClip[]): void {
    for (const clip of clips) {
      let byName = this.clips.get(clip.assetId);
      if (byName === undefined) this.clips.set(clip.assetId, (byName = new Map()));
      byName.set(clip.name, { clip, order: byName.get(clip.name)?.order ?? this.held, channels: null });
      this.held += 1;
    }
  }

  private heldOf(assetId: string, clip: string): HeldClip | undefined {
    if (!this.clips.has(assetId)) {
      this.clips.set(assetId, new Map());
      this.hold(this.others(assetId));
    }
    return this.clips.get(assetId)!.get(clip);
  }

  /** A clip's channels by node and property (three to a node: translation, rotation, scale); null: there is no such clip. */
  channelsOf(assetId: string, clip: string): readonly (ModelRigChannel | undefined)[] | null {
    const held = this.heldOf(assetId, clip);
    return held === undefined ? null : this.bound(held);
  }

  private bound(held: HeldClip): readonly (ModelRigChannel | undefined)[] {
    if (held.channels !== null) return held.channels;
    const { clip } = held;
    const out: (ModelRigChannel | undefined)[] = new Array<undefined>(this.rig.nodes.length * 3).fill(undefined);
    for (const ch of rigClipChannels(clip) ?? []) {
      let node: number | undefined;
      if (ch.node.startsWith('#')) {
        // An unnamed node of the same file (a clip of another file cannot name it).
        if (clip.assetId === this.ownAssetId) {
          const i = Number(ch.node.slice(1));
          if (Number.isInteger(i) && i >= 0 && i < this.rig.nodes.length) node = i;
        }
      } else node = this.byName.get(ch.node);
      if (node !== undefined) out[node * 3 + PROPERTY[ch.path]] ??= ch;
    }
    held.channels = out;
    return out;
  }

  /** A node's index by name (−1 when the model has no such node). Exact match wins; `<name>_LOD0` matches when LODs renamed a mesh node. */
  nodeIndex(name: string): number {
    return this.byName.get(name) ?? this.byName.get(`${name}_LOD0`) ?? -1;
  }

  /**
   * The node's matrix in the model's space (its ancestors' and its own posed
   * local transforms, parents first) into `out`. `pose` null: the rest pose.
   */
  nodeMatrix(node: number, pose: AnimatorPose | null, out: Mat4): Mat4 {
    if (pose !== this.stoodIn) {
      this.stoodIn = pose;
      this.reading += 1;
    }
    // The chain root → node, from the last one whose place in this pose is known.
    const chain: number[] = [];
    let known = node;
    for (let guard = 0; known >= 0 && this.foundIn[known] !== this.reading && guard < 4096; known = this.parent[known]!, guard += 1) chain.push(known);
    if (known >= 0) out.set(this.stood[known]!);
    else {
      out.fill(0);
      out[0] = 1;
      out[5] = 1;
      out[10] = 1;
      out[15] = 1;
    }
    const t: number[] = [0, 0, 0];
    let r: number[] = [0, 0, 0, 1];
    const s: number[] = [1, 1, 1];
    const look = pose?.look;
    for (let k = chain.length - 1; k >= 0; k -= 1) {
      const i = chain[k]!;
      this.localTRS(i, pose, t, r, s);
      const turn = look === undefined ? undefined : look.bones.find((b) => b.node === this.rig.nodes[i]!.name);
      if (turn !== undefined) {
        // The look-at's model-space turn about the bone's pivot: local' = P⁻¹·D·P·local (P: the parent's model rotation).
        const pt: number[] = [0, 0, 0];
        const pr: number[] = [0, 0, 0, 1];
        const ps: number[] = [1, 1, 1];
        decomposeMat4(out, pt, pr, ps);
        r = quatMultiply(quatConj(pr), quatMultiply(turn.rotation, quatMultiply(pr, r)));
      }
      composeMat4(this.scratchLocal, t, r, s);
      mulMat4(this.scratchOut, out, this.scratchLocal);
      out.set(this.scratchOut);
      (this.stood[i] ??= mat4()).set(out);
      this.foundIn[i] = this.reading;
    }
    return out;
  }

  /**
   * A node's translation and rotation when the base layer plays more than its clips say there: `also`, each with its
   * weight among them, is mixed in where the layers over it leave it.
   */
  localWith(node: number, pose: AnimatorPose, also: readonly { readonly weight: number; readonly translation: readonly number[]; readonly rotation: readonly number[] }[], t: number[], r: number[]): void {
    const n = this.rig.nodes[node]!;
    const left = this.baseShare(node, pose);
    for (const path of ['translation', 'rotation'] as const) {
      let total = this.mixClips(node, path, pose);
      for (const a of also) if (a.weight * left > 0) total = this.mixIn(a[path], path, total, a.weight * left);
      this.fill(path === 'rotation' ? n.r : n.t, path, total, path === 'rotation' ? r : t);
    }
  }

  /** One node's posed local translation, rotation and scale. */
  localTRS(node: number, pose: AnimatorPose | null, t: number[], r: number[], s: number[]): void {
    const n = this.rig.nodes[node]!;
    const placed = pose?.placed?.find((p) => p.node === n.name);
    if (placed?.translation !== undefined) for (let k = 0; k < 3; k += 1) t[k] = placed.translation[k]!;
    else this.mixProperty(node, 'translation', pose, n.t, t);
    if (placed !== undefined) for (let k = 0; k < 4; k += 1) r[k] = placed.rotation[k]!;
    else this.mixProperty(node, 'rotation', pose, n.r, r);
    this.mixProperty(node, 'scale', pose, n.s, s);
  }

  /**
   * What plays in a pose. One entry per clip of a layer, as the renderer has one action: the same clip twice (a crossfade
   * into itself) is one contribution with the summed weight, timed by the heavier part, unless the two are parts of a
   * matching motion. Without layers they stand in the rig's (file) order.
   */
  private read(pose: AnimatorPose): readonly Contribution[] {
    if (pose === this.lastPose) return this.playing;
    const out: Contribution[] = [];
    const take = (layer: number, clips: AnimatorPose['clips']): void => {
      for (const c of clips) {
        const held = this.heldOf(c.assetId, c.clip);
        if (held === undefined) continue;
        const have = out.find((m) => m.held === held && m.part === c.part && m.layer === layer);
        if (have === undefined) out.push({ held, part: c.part, layer, time: c.time, heaviest: c.weight, weight: c.weight });
        else {
          if (c.weight > have.heaviest) {
            have.time = c.time;
            have.heaviest = c.weight;
          }
          have.weight += c.weight;
        }
      }
    };
    take(-1, pose.clips);
    pose.layers?.forEach((l, i) => take(i, l.clips));
    if (pose.layers === undefined || pose.layers.length === 0) out.sort((a, b) => a.held.order - b.held.order);
    this.lastPose = pose;
    this.playing = out;
    // Its clips must exist in this rig.
    this.influence = (pose.layers ?? []).map((l, i) => clamp01(l.weight) * clamp01(out.reduce((sum, c) => (c.layer === i ? sum + Math.max(0, c.weight) : sum), 0)));
    return out;
  }

  /** How much of a node the base layer's clips make in a pose (1: no layer plays over it). */
  baseShare(node: number, pose: AnimatorPose): number {
    this.read(pose);
    return this.leftUnder(this.rig.nodes[node]!.name, pose.layers ?? [], 0);
  }

  /** What the layers from `from` on leave of what is under them at a node. */
  private leftUnder(name: string, layers: NonNullable<AnimatorPose['layers']>, from: number): number {
    let left = 1;
    for (let j = from; j < layers.length; j += 1) if (covers(layers[j]!, name)) left *= 1 - this.influence[j]!;
    return left;
  }

  private mixProperty(node: number, path: NodeProperty, pose: AnimatorPose | null, rest: readonly number[], out: number[]): void {
    this.fill(rest, path, pose === null ? 0 : this.mixClips(node, path, pose), out);
  }

  /** Mix what a pose's clips give a node's property into `acc`; their whole weight (0: none moves it). */
  private mixClips(node: number, path: NodeProperty, pose: AnimatorPose): number {
    let total = 0;
    const playing = this.read(pose);
    const layers = pose.layers ?? [];
    const { name } = this.rig.nodes[node]!;
    const slot = node * 3 + PROPERTY[path];
    for (const c of playing) {
      if (!(c.weight > 0) || (c.layer >= 0 && !covers(layers[c.layer]!, name))) continue;
      const ch = this.bound(c.held)[slot];
      if (ch === undefined) continue;
      let w = c.layer >= 0 ? c.weight * clamp01(layers[c.layer]!.weight) : c.weight;
      if (layers.length > 0) w *= this.leftUnder(name, layers, c.layer + 1);
      if (!(w > 0)) continue;
      sampleChannel(ch, c.time, this.tmp);
      total = this.mixIn(this.tmp, path, total, w);
    }
    return total;
  }

  /** One more value into the running mix `acc`, which weighs `total` so far; the weight then. */
  private mixIn(value: readonly number[], path: NodeProperty, total: number, w: number): number {
    const { acc } = this;
    const size = path === 'rotation' ? 4 : 3;
    if (total === 0) {
      for (let k = 0; k < size; k += 1) acc[k] = value[k]!;
      return w;
    }
    const mix = w / (total + w);
    if (size === 4) slerpFlat(acc, 0, acc, 0, value, 0, mix);
    else for (let k = 0; k < size; k += 1) acc[k] = acc[k]! * (1 - mix) + value[k]! * mix;
    return total + w;
  }

  /** The mix into `out`: the rest value makes up the weight it lacks. */
  private fill(rest: readonly number[], path: NodeProperty, total: number, out: number[]): void {
    const { acc } = this;
    const size = path === 'rotation' ? 4 : 3;
    if (total === 0) {
      for (let k = 0; k < size; k += 1) out[k] = rest[k]!;
      return;
    }
    if (total < 1) {
      if (size === 4) slerpFlat(acc, 0, acc, 0, rest, 0, 1 - total);
      else for (let k = 0; k < size; k += 1) acc[k] = acc[k]! * total + rest[k]! * (1 - total);
    }
    for (let k = 0; k < size; k += 1) out[k] = acc[k]!;
  }
}
