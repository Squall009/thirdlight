/**
 * Plays an animator pose on a model instance.
 *
 * The runtime's animator (a deterministic state machine stepped with the
 * simulation) decides which clips play, at which time and with which
 * weight; this only poses the model (model-pose.ts): the clips are mixed at
 * the times and weights given (no time integration here, so Play and a replay
 * look the same), in the order they have in the model's file.
 *
 * - Override layers with bone masks: a layer covers the bones of its mask, or
 *   every bone when the mask is empty, and a bone gets `base × (1 − L)` plus
 *   the layer's clips × L, where L is the layer's weight times how much of its
 *   state machine is playing (an `empty` state plays nothing). Later layers
 *   override earlier ones.
 * - Clips of another asset (an animation-only file, or another model) come
 *   from `clipsOf`; they bind to this model's bones by name. Until they are
 *   loaded the pose skips them.
 * - A matching state plays one clip at several times at once: each `part` of a
 *   clip is mixed in by itself.
 * - The bones a pose puts in their place (`placed`: a matching state's root bone
 *   and the legs of standing feet) take their rotation and translation from
 *   there after the clips, for that pose alone.
 * - The look-at turn (the runtime's look-at constraint) rotates its bones
 *   after the clips posed them: bone i's local rotation becomes
 *   P⁻¹·D·P·local, D its model-space turn and P its parent's rotation in the
 *   model's space, so it turns about its own pivot on top of its parents'
 *   turns (the simulation's rig poser does the same for sockets).
 */
import * as THREE from 'three';

import { ModelPose, type ModelPoseOptions } from './model-pose';
import type { PoseClip } from './pose-clips';

export interface AnimatorPoseClipLike {
  readonly assetId: string;
  readonly clip: string;
  readonly time: number;
  readonly weight: number;
  /** Which of the clip's parts it is (from 1) when the clip plays at several times at once; none: the clip plays as one. */
  readonly part?: number;
}

export interface AnimatorPoseLike {
  readonly clips: readonly AnimatorPoseClipLike[];
  /** Override layers, in order (absent = the base layer only). */
  readonly layers?: readonly { readonly mask: readonly string[]; readonly weight: number; readonly clips: readonly AnimatorPoseClipLike[] }[];
  /** Morph target weights by target name (the model's meshes that have that target, and its worn parts'). */
  readonly morphs?: Readonly<Record<string, number>>;
  /** Bones put in their place after the clips: their own rotation, and translation where one is given. */
  readonly placed?: readonly { readonly node: string; readonly translation?: readonly number[]; readonly rotation: readonly number[] }[];
  /** The look-at turn: model-space rotations applied about each bone's pivot after the clips, root first. */
  readonly look?: { readonly bones: readonly { readonly node: string; readonly rotation: readonly number[] }[] };
}

/** A node of the drawn model in the world: position and rotation [x, y, z, w]. */
export interface RenderedNodePose {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number, number];
}

export interface AnimatorPlayer {
  apply(pose: AnimatorPoseLike, compose?: boolean): void;
  /** The pose applied last has a clip of another asset that is not available (yet). */
  readonly waits: boolean;
  /** A `direct` player: work out where the nodes it {@link places} stand, as posed last, from where the model stands now. */
  place(): void;
  /** Whether it places a node itself (three composes the others), and how many it does. */
  places(o: THREE.Object3D): boolean;
  readonly placed: number;
  /** These nodes' own world matrices are read once they are placed (asked again when what hangs on them changed). */
  read(nodes: Iterable<THREE.Object3D>): void;
  /** The model draws other meshes now (a part was put on or taken off): those with morph targets are looked for again, and take the last pose's weights. */
  remeshed(): void;
  /**
   * Named nodes of the model as drawn now (after the clips and the look-at
   * turn); absent names are left out. Without names: its bones (the first 64).
   */
  nodePoses(names?: readonly string[]): Record<string, RenderedNodePose>;
  dispose(): void;
}

export interface AnimatorPlayerOptions extends ModelPoseOptions {
  /** The clips of another asset for this model (null = not available, or not yet). */
  readonly clipsOf?: (assetId: string) => readonly THREE.AnimationClip[] | null;
}

/** A clip and its place in the order of mixing: the model's own as in their file, then others' as they first came. */
interface Source {
  readonly clip: THREE.AnimationClip;
  readonly order: number;
}

/** A clip of a pose, all its entries in one layer together. */
interface Take {
  source: Source;
  part: number;
  /** -1: the base layer. */
  layer: number;
  time: number;
  /** The heaviest entry's weight (it sets the time) and all of them together. */
  heaviest: number;
  weight: number;
}

/** Every node takes the whole of a clip's weight (no layers). */
const ALL_OF_IT = [1];
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

/** A model's player: `model` does the placing, `does` the rest. Of one class, as each frame asks one of every posed figure. */
class Player implements AnimatorPlayer {
  readonly apply: AnimatorPlayer['apply'];
  readonly remeshed: AnimatorPlayer['remeshed'];
  readonly nodePoses: AnimatorPlayer['nodePoses'];

  constructor(
    private readonly model: ModelPose,
    private readonly waitsNow: () => boolean,
    does: Pick<AnimatorPlayer, 'apply' | 'remeshed' | 'nodePoses'>,
  ) {
    this.apply = does.apply;
    this.remeshed = does.remeshed;
    this.nodePoses = does.nodePoses;
  }

  get waits(): boolean {
    return this.waitsNow();
  }

  place(): void {
    this.model.place();
  }

  places(o: THREE.Object3D): boolean {
    return this.model.has(o);
  }

  get placed(): number {
    return this.model.count;
  }

  read(nodes: Iterable<THREE.Object3D>): void {
    this.model.read(nodes);
  }

  dispose(): void {
    this.model.dispose();
  }
}

export function createAnimatorPlayer(root: THREE.Object3D, clips: readonly THREE.AnimationClip[], assetId: string, options: AnimatorPlayerOptions = {}): AnimatorPlayer {
  const model = new ModelPose(root, clips, options);
  const own = new Map<string, Source>();
  // (Of two clips of one name the last plays, where the first stood.)
  clips.forEach((clip, i) => own.set(clip.name, { clip, order: own.get(clip.name)?.order ?? i }));

  /** The clips of other assets by asset (made again when the asset gives another list) and by clip. */
  const foreign = new Map<string, { readonly list: readonly THREE.AnimationClip[]; readonly byName: Map<string, Source> }>();
  const foreignOrder = new Map<THREE.AnimationClip, number>();
  let waits = false;
  const sourceOf = (clipAssetId: string, name: string): Source | null => {
    if (clipAssetId === assetId) return own.get(name) ?? null;
    const list = options.clipsOf?.(clipAssetId) ?? null;
    if (list === null) {
      foreign.delete(clipAssetId);
      waits = true;
      return null;
    }
    let of = foreign.get(clipAssetId);
    if (of === undefined || of.list !== list) foreign.set(clipAssetId, (of = { list, byName: new Map() }));
    let source = of.byName.get(name);
    if (source === undefined) {
      const clip = list.find((c) => c.name === name);
      if (clip === undefined) return null;
      const order = foreignOrder.get(clip) ?? clips.length + foreignOrder.size;
      foreignOrder.set(clip, order);
      of.byName.set(name, (source = { clip, order }));
    }
    return source;
  };

  // ---- What plays ------------------------------------------------------------
  /** The pose's clips (the first `taken`; the entries are used again). */
  const takes: Take[] = [];
  let taken = 0;
  /** Take in a layer's clips; how much they weigh together (those not loaded yet do not count: what is under them shows through meanwhile). */
  const take = (layer: number, list: readonly AnimatorPoseClipLike[]): number => {
    const from = taken;
    let sum = 0;
    for (let i = 0; i < list.length; i += 1) {
      const { assetId: of, clip, time, weight, part = 0 } = list[i]!;
      if (!(weight > 0)) continue;
      const source = sourceOf(of, clip);
      if (source === null) continue;
      sum += weight;
      let at = from;
      while (at < taken && (takes[at]!.source !== source || takes[at]!.part !== part)) at += 1;
      if (at < taken) {
        // The same clip twice (a crossfade into itself): the heavier one sets the time.
        const t = takes[at]!;
        if (weight > t.heaviest) {
          t.time = time;
          t.heaviest = weight;
        }
        t.weight += weight;
        continue;
      }
      const t = (takes[at] ??= { source, part, layer, time, heaviest: weight, weight });
      t.source = source;
      t.part = part;
      t.layer = layer;
      t.time = time;
      t.heaviest = weight;
      t.weight = weight;
      taken += 1;
    }
    return sum;
  };
  /** The base layer's clips in the order of mixing (few, and mostly in it already). */
  const sortTakes = (): void => {
    for (let i = 1; i < taken; i += 1) {
      const t = takes[i]!;
      let at = i;
      for (; at > 0 && takes[at - 1]!.source.order > t.source.order; at -= 1) takes[at] = takes[at - 1]!;
      takes[at] = t;
    }
  };

  // ---- Layers ------------------------------------------------------------------
  /** The layers' masks as the nodes were last grouped by (none: every node in one group). */
  let grouped: readonly (readonly string[])[] = [];
  /** By group: which layers cover its nodes (bit i: layer i). */
  let covered: number[] = [0];
  /** By layer (the base first), then by group: how much of a clip's weight a node takes. */
  let shares: Float64Array[] = [];
  const influence: number[] = [];
  const groupBy = (masks: readonly (readonly string[])[]): void => {
    if (masks.length === grouped.length && masks.every((m, i) => m.length === grouped[i]!.length && m.every((name, k) => name === grouped[i]![k]))) return;
    grouped = masks.map((m) => [...m]);
    const sets = grouped.map((m) => (m.length === 0 ? null : new Set(m)));
    covered = [];
    model.group((name) => {
      let k = 0;
      sets.forEach((m, i) => {
        if (m === null || m.has(name)) k |= 1 << i;
      });
      const at = covered.indexOf(k);
      return at >= 0 ? at : covered.push(k) - 1;
    });
    shares = Array.from({ length: masks.length + 1 }, () => new Float64Array(covered.length));
  };
  /** What each group of nodes takes of each layer's clips: what the layers over it leave, times the layer's own weight. */
  const shareOut = (layers: NonNullable<AnimatorPoseLike['layers']>): void => {
    for (let g = 0; g < covered.length; g += 1) {
      let left = 1;
      for (let layer = layers.length - 1; layer >= -1; layer -= 1) {
        const covers = layer < 0 || (covered[g]! & (1 << layer)) !== 0;
        shares[layer + 1]![g] = covers ? left * (layer < 0 ? 1 : clamp01(layers[layer]!.weight)) : 0;
        if (covers && layer >= 0) left *= 1 - influence[layer]!;
      }
    }
  };

  const applyClips = (pose: AnimatorPoseLike): void => {
    const layers = pose.layers ?? [];
    taken = 0;
    waits = false;
    take(-1, pose.clips);
    if (layers.length === 0) sortTakes();
    for (let i = 0; i < layers.length; i += 1) influence[i] = clamp01(layers[i]!.weight) * Math.min(1, take(i, layers[i]!.clips));
    if (layers.length !== grouped.length || layers.length > 0) groupBy(layers.map((l) => l.mask));
    if (layers.length > 0) shareOut(layers);
    model.begin();
    for (let i = 0; i < taken; i += 1) {
      const t = takes[i]!;
      const clip: PoseClip = model.clip(t.source.clip);
      model.play(clip, Math.min(t.time, clip.duration), t.weight, layers.length === 0 ? ALL_OF_IT : shares[t.layer + 1]!);
    }
    model.end();
  };

  // ---- Morph target weights ----------------------------------------------
  /** The meshes with morph targets (null: to be looked for). */
  let morphMeshes: THREE.Mesh[] | null = null;
  /** What the last pose set, and by which target names (a name that goes away returns to 0). */
  let morphsNow: AnimatorPoseLike['morphs'];
  let morphNames: string[] = [];
  const applyMorphs = (morphs: AnimatorPoseLike['morphs']): void => {
    morphsNow = morphs;
    if (morphs === undefined && morphNames.length === 0) return;
    if (morphMeshes === null) {
      morphMeshes = [];
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh === true && m.morphTargetDictionary !== undefined && m.morphTargetInfluences !== undefined) morphMeshes!.push(m);
      });
    }
    const next = morphs === undefined ? [] : Object.keys(morphs);
    for (const m of morphMeshes) {
      const dict = m.morphTargetDictionary!;
      const inf = m.morphTargetInfluences!;
      for (const name of morphNames) if (morphs?.[name] === undefined && dict[name] !== undefined) inf[dict[name]!] = 0;
      if (morphs !== undefined) for (const name of next) if (dict[name] !== undefined) inf[dict[name]!] = morphs[name]!;
    }
    morphNames = next;
  };

  return new Player(model, () => waits, {
    apply(pose, compose = true) {
      applyClips(pose);
      applyMorphs(pose.morphs);
      for (const p of pose.placed ?? []) {
        const node = model.nodeOf(p.node);
        if (node >= 0) model.put(node, p.rotation, p.translation);
      }
      const turned = pose.look?.bones ?? [];
      for (const b of turned) {
        const node = model.nodeOf(b.node);
        if (node >= 0) model.turn(node, b.rotation);
      }
      model.write();
      if (!compose) return;
      model.place();
      if (turned.length > 0) root.updateMatrixWorld(true);
    },
    remeshed() {
      morphMeshes = null;
      applyMorphs(morphsNow);
    },
    nodePoses(names) {
      const out: Record<string, RenderedNodePose> = {};
      model.place();
      model.settle();
      root.updateMatrixWorld(true);
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      let list = names;
      if (list === undefined) {
        const bones: string[] = [];
        root.traverse((o) => {
          if ((o as THREE.Bone).isBone === true && o.name !== '' && bones.length < 64) bones.push(o.name);
        });
        list = bones;
      }
      for (const name of list) {
        const o = root.getObjectByName(name);
        if (o === undefined) continue;
        o.getWorldPosition(p);
        o.getWorldQuaternion(q);
        out[name] = { position: [p.x, p.y, p.z], rotation: [q.x, q.y, q.z, q.w] };
      }
      return out;
    },
  });
}
