/**
 * The pose of one drawn model: every node's position, rotation and scale within its parent, mixed from the clips that
 * play, and the matrices that follow from them.
 *
 * It gives the numbers of three's `AnimationMixer`, worked out over flat lists instead of an object a track: the
 * running mix of the clips in their order, the rest pose for what their weights leave, straight lines between two
 * keys and arcs between two rotations. The clips are laid out once for all copies of the model (pose-clips.ts).
 *
 * The matrices are written in one of two ways. **By three** (the default): the nodes get their position, rotation and
 * scale, and whoever draws the model has three compose them. **By place()** (`direct`, for models the render graph
 * poses): where the nodes stand in the world is worked out from the pose, parents first, into one flat list, and a
 * bone's own position, rotation, scale and `matrix` stay at rest. That leaves out what three does for each node on the
 * way (a rotation is turned into angles whenever it is set, and every node is walked to, wherever it lies in memory),
 * which for a crowd is most of the work. The model's skeleton takes its matrices from the list too
 * (character-skeleton.ts), so a bone's own `matrixWorld` is written only where something reads it (`read`): what
 * hangs on a bone is composed by three, below a world matrix that is right by then.
 */
import * as THREE from 'three';

import { PLACE_FLOATS, placeOf, placeTo, type CharacterSkeleton, type PosedPlaces } from './character-skeleton';
import { NODE_FLOATS, PART_AT, PARTS, poseLayoutOf, POSITION, ROTATION, type KeyRow, type KeyTracks, type MorphTrack, type PoseClip, type PoseLayout } from './pose-clips';

/** Weights that sum to this take nothing of the rest pose in (what their sum's rounding leaves is no share of it). */
const WHOLE = 1 - 1e-9;
/** Rotations less far apart than this (1 less the cosine of half their angle: 51°) are read by the arc's series. */
const NEAR = 0.1;

/** sin(t × angle) ÷ sin(angle) by its series in `apart`, which is 1 − cos(angle): nine digits below {@link NEAR}. */
function along(t: number, apart: number): number {
  const q = t * t;
  return t * (1 + apart * T1 * (1 - q) * (1 + apart * T2 * (4 - q) * (1 + apart * T3 * (9 - q) * (1 + apart * T4 * (16 - q) * (1 + apart * T5 * (25 - q) * (1 + apart * T6 * (36 - q)))))));
}
/** Term i's divisor: i × (2i + 1). */
const T1 = 1 / 3, T2 = 1 / 10, T3 = 1 / 21, T4 = 1 / 36, T5 = 1 / 55, T6 = 1 / 78;

/**
 * The rotation `t` of the way along the shorter arc from a to b, into `out` from `o` on, as three's
 * `Quaternion.slerpFlat`. Two keys of a clip lie near each other, and mostly two clips' poses do: for those the arc's
 * two sines come from a short series, where an arc tangent and two sines would cost several times the rest.
 */
function arc(out: Float64Array, o: number, ax: number, ay: number, az: number, aw: number, bx: number, by: number, bz: number, bw: number, t: number): void {
  const dot = ax * bx + ay * by + az * bz + aw * bw;
  const cos = Math.abs(dot);
  const apart = 1 - cos;
  let a: number;
  let b: number;
  if (apart < 1e-7) {
    a = 1 - t;
    b = t;
  } else if (apart < 0.002) {
    const s = 1 - t;
    const qs = s * s;
    const qt = t * t;
    a = s * (1 + apart * T1 * (1 - qs) * (1 + apart * T2 * (4 - qs)));
    b = t * (1 + apart * T1 * (1 - qt) * (1 + apart * T2 * (4 - qt)));
  } else if (apart < 0.015) {
    const s = 1 - t;
    const qs = s * s;
    const qt = t * t;
    a = s * (1 + apart * T1 * (1 - qs) * (1 + apart * T2 * (4 - qs) * (1 + apart * T3 * (9 - qs))));
    b = t * (1 + apart * T1 * (1 - qt) * (1 + apart * T2 * (4 - qt) * (1 + apart * T3 * (9 - qt))));
  } else if (apart < NEAR) {
    a = along(1 - t, apart);
    b = along(t, apart);
  } else {
    const sin = Math.sqrt(1 - cos * cos);
    const angle = Math.atan2(sin, cos);
    a = Math.sin((1 - t) * angle) / sin;
    b = Math.sin(t * angle) / sin;
  }
  if (dot < 0) b = -b;
  out[o] = ax * a + bx * b;
  out[o + 1] = ay * a + by * b;
  out[o + 2] = az * a + bz * b;
  out[o + 3] = aw * a + bw * b;
}

/** Where a clip's rows of key times stand at the moment at hand: the key before it, and how far on to the next (0: at it). */
let rowKey = new Int32Array(32);
let rowOn = new Float64Array(32);

function seekRows(rows: readonly KeyRow[], time: number): void {
  if (rows.length > rowKey.length) {
    rowKey = new Int32Array(rows.length * 2);
    rowOn = new Float64Array(rows.length * 2);
  }
  for (let r = 0; r < rows.length; r += 1) {
    const { times, held } = rows[r]!;
    const last = times.length - 1;
    const first = times[0]!;
    rowOn[r] = 0;
    if (!(time > first) || time >= times[last]!) {
      rowKey[r] = time > first ? last : 0;
      continue;
    }
    // Keys mostly come evenly spaced: looked for where it would be then.
    let k = Math.floor(((time - first) / (times[last]! - first)) * last);
    if (!(times[k]! <= time && time < times[k + 1]!)) {
      k = 0;
      for (let end = last; end - k > 1; ) {
        const mid = (k + end) >>> 1;
        if (times[mid]! <= time) k = mid;
        else end = mid;
      }
    }
    rowKey[r] = k;
    if (!held) rowOn[r] = (time - times[k]!) / (times[k + 1]! - times[k]!);
  }
}

/**
 * The place at `to` in the list `w`: the one at `from` × the matrix of the position, rotation and scale at `at` in `p`
 * (three's `Matrix4.compose`).
 */
function placeInto(w: Float64Array, to: number, from: number, p: Float64Array, at: number): void {
  const x = p[at + 3]!, y = p[at + 4]!, z = p[at + 5]!, r = p[at + 6]!;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const rx = r * x2, ry = r * y2, rz = r * z2;
  const w0 = w[from]!, w1 = w[from + 1]!, w2 = w[from + 2]!, w3 = w[from + 3]!, w4 = w[from + 4]!, w5 = w[from + 5]!, w6 = w[from + 6]!, w7 = w[from + 7]!, w8 = w[from + 8]!;
  let s = p[at + 7]!;
  let i = (1 - (yy + zz)) * s, j = (xy + rz) * s, k = (xz - ry) * s;
  w[to] = w0 * i + w3 * j + w6 * k;
  w[to + 1] = w1 * i + w4 * j + w7 * k;
  w[to + 2] = w2 * i + w5 * j + w8 * k;
  s = p[at + 8]!;
  i = (xy - rz) * s; j = (1 - (xx + zz)) * s; k = (yz + rx) * s;
  w[to + 3] = w0 * i + w3 * j + w6 * k;
  w[to + 4] = w1 * i + w4 * j + w7 * k;
  w[to + 5] = w2 * i + w5 * j + w8 * k;
  s = p[at + 9]!;
  i = (xz + ry) * s; j = (yz - rx) * s; k = (1 - (xx + yy)) * s;
  w[to + 6] = w0 * i + w3 * j + w6 * k;
  w[to + 7] = w1 * i + w4 * j + w7 * k;
  w[to + 8] = w2 * i + w5 * j + w8 * k;
  i = p[at]!; j = p[at + 1]!; k = p[at + 2]!;
  w[to + 9] = w0 * i + w3 * j + w6 * k + w[from + 9]!;
  w[to + 10] = w1 * i + w4 * j + w7 * k + w[from + 10]!;
  w[to + 11] = w2 * i + w5 * j + w8 * k + w[from + 11]!;
}

/** Where a node (-1: what the model hangs on) stands in the list of places. */
const placeAt = (node: number): number => (node + 1) * PLACE_FLOATS;

/** The morph target weights of a mesh some clip moves. */
interface Morphs {
  /** The mesh's own list, written to. */
  readonly weights: number[];
  readonly rest: Float64Array;
  readonly now: Float64Array;
  weight: number;
}

export interface ModelPoseOptions {
  /** Where the nodes stand is worked out by {@link ModelPose.place} (absent: they get their own transforms, for three to compose). */
  readonly direct?: boolean;
  /**
   * With `direct`: the model's skeleton, which takes the bones from this pose from then on; their own world matrices
   * are written only where they are {@link ModelPose.read} (absent: every node's is).
   */
  readonly skeleton?: CharacterSkeleton | null;
  /**
   * Nodes something else turns after the clips (spring joints): the clips' pose is written to their own position,
   * rotation and scale whatever `direct` says, and their place is made from those.
   */
  readonly handed?: readonly THREE.Object3D[];
}

const _m = new THREE.Matrix4();
const _l = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _r = new THREE.Quaternion();
const _t = new THREE.Quaternion();

export class ModelPose implements PosedPlaces {
  /** Every node, each after its parent, and its parent's place in the list (-1: the model's root). */
  private readonly nodes: THREE.Object3D[] = [];
  private readonly parents: Int32Array;
  private readonly layout: PoseLayout;
  /** {@link NODE_FLOATS} a node: at rest, and as posed. */
  private readonly rest: Float64Array;
  private readonly now: Float64Array;
  /** {@link PARTS} a node: the weight mixed so far; and whether anything moves it, with a list of those. */
  private readonly weights: Float64Array;
  private readonly moves: Uint8Array;
  private readonly slots: number[] = [];
  private readonly known = new Set<PoseClip>();
  /** By the node a clip knows them by. */
  private readonly morphs = new Map<number, Morphs>();
  /** The share group of each node ({@link play}). */
  private readonly groups: Uint16Array;
  private readonly index = new Map<THREE.Object3D, number>();
  /** Nodes whose own transform has the pose, and is what their place is made from: those handed on, and the model's root (its owner puts it where it stands). */
  private readonly own: readonly number[];
  private readonly isOwn: Uint8Array;
  /** The nodes this places, by their place in the list, and how three's update flags stood on them (null: three composes them all). */
  private placed: Map<number, readonly [matrix: boolean, world: boolean]> | null;
  private order: Int32Array | null = null;
  /** Where they stand in the world ({@link placeAt}), and where what the model hangs on does. */
  readonly places: Float64Array;
  /** The nodes whose own world matrix {@link read} asked for, and all that get it when placed (null: to be listed). */
  private readonly asked = new Set<number>();
  private shown: readonly { readonly at: number; readonly elements: number[] }[] | null = null;
  /** What was placed since its own world matrices were last all written (null: they are right). */
  private unsettled: Int32Array | null = null;
  /** The parent each node had, looked at again before the next placing. */
  private readonly above: (THREE.Object3D | null)[];
  private hangs = false;
  private readonly skeleton: CharacterSkeleton | null;

  /** A model standing at rest; `file`: the clips of its file (its copies share what is made of them). */
  constructor(
    private readonly root: THREE.Object3D,
    file: readonly THREE.AnimationClip[],
    options: ModelPoseOptions = {},
  ) {
    const { nodes, index } = this;
    root.traverse((o) => {
      index.set(o, nodes.length);
      nodes.push(o);
    });
    this.parents = Int32Array.from(nodes, (o) => (o === root ? -1 : index.get(o.parent!)!));
    this.layout = poseLayoutOf(file, nodes);
    this.rest = new Float64Array(nodes.length * NODE_FLOATS);
    nodes.forEach((o, i) => {
      o.position.toArray(this.rest, i * NODE_FLOATS);
      o.quaternion.toArray(this.rest, i * NODE_FLOATS + PART_AT[ROTATION]);
      o.scale.toArray(this.rest, i * NODE_FLOATS + PART_AT[2]);
    });
    this.now = this.rest.slice();
    this.weights = new Float64Array(nodes.length * PARTS);
    this.moves = new Uint8Array(nodes.length * PARTS);
    this.groups = new Uint16Array(nodes.length);
    this.own = [0, ...(options.handed ?? []).flatMap((o) => index.get(o) ?? [])];
    this.isOwn = new Uint8Array(nodes.length);
    for (const node of this.own) this.isOwn[node] = 1;
    this.above = nodes.map((o) => o.parent);
    this.placed = options.direct === true ? new Map() : null;
    this.places = new Float64Array(this.placed === null ? 0 : placeAt(nodes.length));
    // Until they are first placed they are where they stand now.
    if (this.placed !== null) nodes.forEach((o, i) => placeOf(o.matrixWorld.elements, this.places, placeAt(i)));
    this.skeleton = this.placed !== null && options.skeleton?.follow(this, (bone) => (index.has(bone) ? placeAt(index.get(bone)!) : -1)) === true ? options.skeleton : null;
    // The bones no clip moves lie among those one does.
    if (this.placed !== null) nodes.forEach((o, i) => void ((o as THREE.Bone).isBone === true && this.take(i)));
  }

  /** A node by its name (-1: the model has none). */
  nodeOf(name: string): number {
    return this.layout.nodeOf(name);
  }

  /** A clip as this model plays it. */
  clip(clip: THREE.AnimationClip): PoseClip {
    return this.layout.clip(clip);
  }

  /** Put the nodes in share groups by their names ({@link play}). */
  group(of: (name: string) => number): void {
    this.layout.names.forEach((name, i) => {
      this.groups[i] = of(name);
    });
  }

  /** A new pose: nothing plays yet. */
  begin(): void {
    const { slots, weights } = this;
    for (let i = 0, len = slots.length; i < len; i += 1) weights[slots[i]!] = 0;
    if (this.morphs.size > 0) for (const m of this.morphs.values()) m.weight = 0;
  }

  /** Mix in what `clip` says at `time`: with `weight`, times the share its node's group has in it. */
  play(clip: PoseClip, time: number, weight: number, shares: ArrayLike<number>): void {
    if (!this.known.has(clip)) {
      this.known.add(clip);
      for (const slot of clip.slots) this.move(slot);
    }
    const sLen = shares.length;
    const s0 = sLen > 0 ? shares[0]! : 1;
    let uniform = true;
    for (let g = 1; g < sLen; g += 1) {
      if (shares[g] !== s0) {
        uniform = false;
        break;
      }
    }
    if (uniform) {
      const w = weight * s0;
      if (!(w > 0) && clip.morphs.length === 0) return;
      seekRows(clip.rows, time);
      if (w > 0) {
        this.playLinesUniform(clip.lines, w);
        this.playTurnsUniform(clip.turns, w);
        const curves = clip.curves;
        for (let i = 0, len = curves.length; i < len; i += 1) {
          const c = curves[i]!;
          const v = c.read(time);
          const before = this.weights[c.slot]!;
          this.weights[c.slot] = before + w;
          const { now } = this;
          if (before === 0) for (let k = 0; k < (c.turns ? 4 : 3); k += 1) now[c.at + k] = v[k]!;
          else if (c.turns) this.turnTowards(c.at, v, 0, w / (before + w));
          else this.moveTowards(now, c.at, 3, v, 0, w / (before + w));
        }
      }
      const morphs = clip.morphs;
      for (let i = 0, len = morphs.length; i < len; i += 1) {
        const track = morphs[i]!;
        this.playMorphs(track, time, w);
      }
      return;
    }
    seekRows(clip.rows, time);
    this.playLines(clip.lines, weight, shares);
    this.playTurns(clip.turns, weight, shares);
    const curves = clip.curves;
    for (let i = 0, len = curves.length; i < len; i += 1) {
      const c = curves[i]!;
      const w = weight * shares[this.groups[c.nodeIndex]!]!;
      if (!(w > 0)) continue;
      const v = c.read(time);
      const before = this.weights[c.slot]!;
      this.weights[c.slot] = before + w;
      const { now } = this;
      if (before === 0) for (let k = 0; k < (c.turns ? 4 : 3); k += 1) now[c.at + k] = v[k]!;
      else if (c.turns) this.turnTowards(c.at, v, 0, w / (before + w));
      else this.moveTowards(now, c.at, 3, v, 0, w / (before + w));
    }
    const morphs = clip.morphs;
    for (let i = 0, len = morphs.length; i < len; i += 1) {
      const track = morphs[i]!;
      this.playMorphs(track, time, weight * shares[this.groups[track.nodeIndex]!]!);
    }
  }

  private playLinesUniform({ nodes, at, slot, row, values }: KeyTracks, w: number): void {
    const { now, weights } = this;
    const rKey = rowKey;
    const rOn = rowOn;
    for (let i = 0, len = nodes.length; i < len; i += 1) {
      const v = values[i]!;
      const r = row[i]!;
      const k = rKey[r]! * 3;
      const on = rOn[r]!;
      let x = v[k]!, y = v[k + 1]!, z = v[k + 2]!;
      if (on > 0) {
        const s = 1 - on;
        x = x * s + v[k + 3]! * on;
        y = y * s + v[k + 4]! * on;
        z = z * s + v[k + 5]! * on;
      }
      const o = at[i]!;
      const sIdx = slot[i]!;
      const before = weights[sIdx]!;
      weights[sIdx] = before + w;
      if (before === 0) {
        now[o] = x;
        now[o + 1] = y;
        now[o + 2] = z;
        continue;
      }
      const mix = w / (before + w);
      const s = 1 - mix;
      now[o] = now[o]! * s + x * mix;
      now[o + 1] = now[o + 1]! * s + y * mix;
      now[o + 2] = now[o + 2]! * s + z * mix;
    }
  }

  private playTurnsUniform({ nodes, at, slot, row, values }: KeyTracks, w: number): void {
    const { now, weights } = this;
    const rKey = rowKey;
    const rOn = rowOn;
    for (let i = 0, len = nodes.length; i < len; i += 1) {
      const v = values[i]!;
      const r = row[i]!;
      const k = rKey[r]! * 4;
      const on = rOn[r]!;
      const o = at[i]!;
      const sIdx = slot[i]!;
      const before = weights[sIdx]!;
      weights[sIdx] = before + w;
      if (before === 0) {
        if (on > 0) arc(now, o, v[k]!, v[k + 1]!, v[k + 2]!, v[k + 3]!, v[k + 4]!, v[k + 5]!, v[k + 6]!, v[k + 7]!, on);
        else {
          now[o] = v[k]!;
          now[o + 1] = v[k + 1]!;
          now[o + 2] = v[k + 2]!;
          now[o + 3] = v[k + 3]!;
        }
        continue;
      }
      if (on > 0) {
        arc(TURN, 0, v[k]!, v[k + 1]!, v[k + 2]!, v[k + 3]!, v[k + 4]!, v[k + 5]!, v[k + 6]!, v[k + 7]!, on);
        arc(now, o, now[o]!, now[o + 1]!, now[o + 2]!, now[o + 3]!, TURN[0]!, TURN[1]!, TURN[2]!, TURN[3]!, w / (before + w));
      } else this.turnTowards(o, v, k, w / (before + w));
    }
  }

  private playLines({ nodes, at, slot, row, values }: KeyTracks, weight: number, shares: ArrayLike<number>): void {
    const { now, weights, groups } = this;
    const rKey = rowKey;
    const rOn = rowOn;
    for (let i = 0, len = nodes.length; i < len; i += 1) {
      const w = weight * shares[groups[nodes[i]!]!]!;
      if (!(w > 0)) continue;
      const v = values[i]!;
      const r = row[i]!;
      const k = rKey[r]! * 3;
      const on = rOn[r]!;
      let x = v[k]!, y = v[k + 1]!, z = v[k + 2]!;
      if (on > 0) {
        const s = 1 - on;
        x = x * s + v[k + 3]! * on;
        y = y * s + v[k + 4]! * on;
        z = z * s + v[k + 5]! * on;
      }
      const o = at[i]!;
      const sIdx = slot[i]!;
      const before = weights[sIdx]!;
      weights[sIdx] = before + w;
      if (before === 0) {
        now[o] = x;
        now[o + 1] = y;
        now[o + 2] = z;
        continue;
      }
      const mix = w / (before + w);
      const s = 1 - mix;
      now[o] = now[o]! * s + x * mix;
      now[o + 1] = now[o + 1]! * s + y * mix;
      now[o + 2] = now[o + 2]! * s + z * mix;
    }
  }

  private playTurns({ nodes, at, slot, row, values }: KeyTracks, weight: number, shares: ArrayLike<number>): void {
    const { now, weights, groups } = this;
    const rKey = rowKey;
    const rOn = rowOn;
    for (let i = 0, len = nodes.length; i < len; i += 1) {
      const w = weight * shares[groups[nodes[i]!]!]!;
      if (!(w > 0)) continue;
      const v = values[i]!;
      const r = row[i]!;
      const k = rKey[r]! * 4;
      const on = rOn[r]!;
      const o = at[i]!;
      const sIdx = slot[i]!;
      const before = weights[sIdx]!;
      weights[sIdx] = before + w;
      if (before === 0) {
        if (on > 0) arc(now, o, v[k]!, v[k + 1]!, v[k + 2]!, v[k + 3]!, v[k + 4]!, v[k + 5]!, v[k + 6]!, v[k + 7]!, on);
        else {
          now[o] = v[k]!;
          now[o + 1] = v[k + 1]!;
          now[o + 2] = v[k + 2]!;
          now[o + 3] = v[k + 3]!;
        }
        continue;
      }
      if (on > 0) {
        arc(TURN, 0, v[k]!, v[k + 1]!, v[k + 2]!, v[k + 3]!, v[k + 4]!, v[k + 5]!, v[k + 6]!, v[k + 7]!, on);
        arc(now, o, now[o]!, now[o + 1]!, now[o + 2]!, now[o + 3]!, TURN[0]!, TURN[1]!, TURN[2]!, TURN[3]!, w / (before + w));
      } else this.turnTowards(o, v, k, w / (before + w));
    }
  }

  private playMorphs(track: MorphTrack, time: number, w: number): void {
    let m = this.morphs.get(track.nodeIndex);
    if (m === undefined) {
      const weights = (this.nodes[track.nodeIndex] as THREE.Mesh).morphTargetInfluences!;
      this.morphs.set(track.nodeIndex, (m = { weights, rest: Float64Array.from(weights), now: Float64Array.from(weights), weight: 0 }));
    }
    if (!(w > 0)) return;
    m.weight += w;
    this.moveTowards(m.now, 0, Math.min(track.size, m.now.length), track.read(time), 0, w / m.weight);
  }

  private moveTowards(out: Float64Array, o: number, size: number, v: ArrayLike<number>, k: number, t: number): void {
    const s = 1 - t;
    for (let c = 0; c < size; c += 1) out[o + c] = out[o + c]! * s + v[k + c]! * t;
  }

  private turnTowards(o: number, v: ArrayLike<number>, k: number, t: number): void {
    const { now } = this;
    arc(now, o, now[o]!, now[o + 1]!, now[o + 2]!, now[o + 3]!, v[k]!, v[k + 1]!, v[k + 2]!, v[k + 3]!, t);
  }

  /** Every clip of the pose is in: the rest pose makes up what their weights lack. */
  end(): void {
    const { slots, weights, now, rest } = this;
    for (let i = 0; i < slots.length; i += 1) {
      const slot = slots[i]!;
      const w = weights[slot]!;
      if (w >= WHOLE) continue;
      const node = Math.floor(slot / PARTS);
      const part = slot - node * PARTS;
      const o = node * NODE_FLOATS + PART_AT[part]!;
      const size = part === ROTATION ? 4 : 3;
      if (w === 0) for (let c = 0; c < size; c += 1) now[o + c] = rest[o + c]!;
      else if (part === ROTATION) this.turnTowards(o, rest, o, 1 - w);
      else this.moveTowards(now, o, 3, rest, o, 1 - w);
    }
    if (this.morphs.size > 0) {
      for (const m of this.morphs.values()) {
        if (m.weight < WHOLE) this.moveTowards(m.now, 0, m.now.length, m.rest, 0, 1 - m.weight);
        for (let c = 0; c < m.now.length; c += 1) m.weights[c] = m.now[c]!;
      }
    }
  }

  /** Put a node in its place, whatever the clips say: its rotation within its parent, and its position where one is given. */
  put(node: number, rotation: readonly number[], position?: readonly number[]): void {
    const o = node * NODE_FLOATS;
    if (position !== undefined) {
      this.move(node * PARTS + POSITION);
      for (let c = 0; c < 3; c += 1) this.now[o + c] = position[c]!;
    }
    this.move(node * PARTS + ROTATION);
    for (let c = 0; c < 4; c += 1) this.now[o + PART_AT[ROTATION] + c] = rotation[c]!;
  }

  /**
   * Turn a node about its own place by a rotation of the model's space, on top of what turned its parents: its
   * rotation becomes P⁻¹ · turn · P · its own, P being its parent's rotation in the model.
   */
  turn(node: number, turn: readonly number[]): void {
    this.move(node * PARTS + ROTATION);
    _m.identity();
    for (let p = this.parents[node]!; p > 0; p = this.parents[p]!) {
      const at = p * NODE_FLOATS;
      _m.premultiply(_l.compose(_p.fromArray(this.now, at), _q.fromArray(this.now, at + PART_AT[ROTATION]), _s.fromArray(this.now, at + PART_AT[2])));
    }
    _m.decompose(_p, _q, _s);
    _t.set(turn[0]!, turn[1]!, turn[2]!, turn[3]!);
    const at = node * NODE_FLOATS + PART_AT[ROTATION];
    _r.fromArray(this.now, at).premultiply(_q).premultiply(_t).premultiply(_q.invert()).toArray(this.now, at);
  }

  /**
   * The joints of a model no clip plays on, whose rotations something else writes from now on: into the list returned,
   * four numbers for each joint from the place named for it. {@link write} and {@link place} go by them.
   */
  turned(joints: readonly THREE.Object3D[]): { readonly list: Float64Array; readonly at: Int32Array } {
    const at = Int32Array.from(joints, (o) => {
      const node = this.index.get(o)!;
      this.move(node * PARTS + ROTATION);
      return node * NODE_FLOATS + PART_AT[ROTATION];
    });
    return { list: this.now, at };
  }

  /** The pose is as it is to be: the nodes three composes, or those whose own transform is to have it, get it. */
  write(): void {
    if (this.placed === null) this.writeOut(this.now, () => true);
    else for (const node of this.own) if (this.moved(node)) this.writeNode(node, this.now);
  }

  /** What moves gets `from` as its own transform. */
  private writeOut(from: Float64Array, which: (node: number) => boolean): void {
    for (let node = 0; node < this.nodes.length; node += 1) if (this.moved(node) && which(node)) this.writeNode(node, from);
  }

  private writeNode(node: number, from: Float64Array): void {
    const o = this.nodes[node]!;
    const at = node * NODE_FLOATS;
    o.position.set(from[at]!, from[at + 1]!, from[at + 2]!);
    o.quaternion.set(from[at + 3]!, from[at + 4]!, from[at + 5]!, from[at + 6]!);
    o.scale.set(from[at + 7]!, from[at + 8]!, from[at + 9]!);
  }

  /** Whether something moves a node (else it stands as its own transform says). */
  private moved(node: number): boolean {
    const s = node * PARTS;
    return this.moves[s] === 1 || this.moves[s + 1] === 1 || this.moves[s + 2] === 1;
  }

  /** A slot something moves from now on. */
  private move(slot: number): void {
    if (this.moves[slot] === 1) return;
    this.moves[slot] = 1;
    this.slots.push(slot);
    if (this.placed !== null) this.take(Math.floor(slot / PARTS));
  }

  /** How many nodes {@link place} places. */
  get count(): number {
    return this.placed?.size ?? 0;
  }

  /** Whether `o` is one of them. */
  has(o: THREE.Object3D): boolean {
    const node = this.index.get(o);
    return node !== undefined && this.placed?.has(node) === true;
  }

  /** Place a node from now on, and the nodes above it: three's own walks leave them as they are. */
  private take(node: number): void {
    for (let i = node; i >= 0 && !this.placed!.has(i); i = this.parents[i]!) {
      const o = this.nodes[i]!;
      this.placed!.set(i, [o.matrixAutoUpdate, o.matrixWorldAutoUpdate]);
      o.matrixAutoUpdate = false;
      o.matrixWorldAutoUpdate = false;
      this.order = null;
      this.shown = null;
    }
  }

  /** Give the nodes back to three (a flag that is on again was put so by who holds the node now). */
  private give(): void {
    if (this.placed === null) return;
    this.settle();
    this.skeleton?.follow(null);
    for (const [i, [matrix, world]] of this.placed) {
      const o = this.nodes[i]!;
      o.matrixAutoUpdate ||= matrix;
      o.matrixWorldAutoUpdate ||= world;
    }
    this.placed = null;
    this.order = null;
    this.shown = null;
  }

  /**
   * These nodes' own world matrices are read once they are placed (something hangs there, or springs off them): they
   * are written from now on. Asked again whenever something came to hang there or left, so where this one's own nodes
   * hang is looked at again too.
   */
  read(nodes: Iterable<THREE.Object3D>): void {
    for (const o of nodes) {
      const node = this.index.get(o);
      if (node !== undefined) this.asked.add(node);
    }
    this.shown = null;
    this.hangs = false;
  }

  /** The nodes to write each time: all but bones only the skeleton reads. */
  private toShow(): NonNullable<ModelPose['shown']> {
    const { nodes, asked, skeleton } = this;
    return [...this.placed!.keys()].filter((i) => skeleton === null || asked.has(i) || (nodes[i] as THREE.Bone).isBone !== true).map((i) => ({ at: placeAt(i), elements: nodes[i]!.matrixWorld.elements }));
  }

  /** Work out where the nodes this places stand, from where what the model hangs on stands now (nothing when three composes them). */
  place(): void {
    if (this.placed === null) return;
    const { nodes, parents, above, isOwn, now, places } = this;
    if (!this.hangs) {
      for (const i of this.placed.keys()) {
        if (i === 0 || nodes[i]!.parent === above[i]) continue;
        // Its nodes were hung elsewhere: from here on three composes them, wherever that is.
        this.give();
        this.writeOut(now, (node) => isOwn[node] === 0);
        return;
      }
      this.hangs = true;
    }
    const order = (this.order ??= Int32Array.from(this.placed.keys()).sort());
    placeOf((nodes[0]!.parent?.matrixWorld ?? NOWHERE).elements, places, 0);
    const orderLen = order.length;
    for (let n = 0; n < orderLen; n += 1) {
      const i = order[n]!;
      const to = (i + 1) * PLACE_FLOATS;
      const from = (parents[i]! + 1) * PLACE_FLOATS;
      if (isOwn[i] === 0) placeInto(places, to, from, now, i * NODE_FLOATS);
      else {
        const o = nodes[i]!;
        const p = o.position;
        const q = o.quaternion;
        const s = o.scale;
        OWN[0] = p.x;
        OWN[1] = p.y;
        OWN[2] = p.z;
        const qr = PART_AT[ROTATION];
        OWN[qr] = q.x;
        OWN[qr + 1] = q.y;
        OWN[qr + 2] = q.z;
        OWN[qr + 3] = q.w;
        const qs = PART_AT[2];
        OWN[qs] = s.x;
        OWN[qs + 1] = s.y;
        OWN[qs + 2] = s.z;
        placeInto(places, to, from, OWN, 0);
      }
    }
    this.unsettled = order;
    const shown = (this.shown ??= this.toShow());
    for (let n = 0, sLen = shown.length; n < sLen; n += 1) {
      const sh = shown[n]!;
      placeTo(sh.elements, places, sh.at);
    }
  }

  /** Whether what the model hangs on stands elsewhere than when it was last placed. */
  get left(): boolean {
    if (this.placed === null) return false;
    const e = (this.nodes[0]!.parent?.matrixWorld ?? NOWHERE).elements;
    const { places } = this;
    for (let c = 0; c < 4; c += 1) for (let r = 0; r < 3; r += 1) if (places[c * 3 + r] !== e[c * 4 + r]) return true;
    return false;
  }

  /** Every node this placed has its own world matrix right, until the next {@link place}. */
  settle(): void {
    if (this.unsettled === null) return;
    for (const i of this.unsettled) placeTo(this.nodes[i]!.matrixWorld.elements, this.places, placeAt(i));
    this.unsettled = null;
  }

  /** The model stands at rest again, and three composes it. */
  dispose(): void {
    this.give();
    this.writeOut(this.rest, () => true);
    for (const m of this.morphs.values()) m.rest.forEach((w, c) => void (m.weights[c] = w));
  }
}

/** A rotation read between two keys, on its way into the mix. */
const TURN = new Float64Array(4);
/** A node's own position, rotation and scale. */
const OWN = new Float64Array(NODE_FLOATS);
const NOWHERE = new THREE.Matrix4();
