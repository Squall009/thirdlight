/**
 * Plays an animator pose on a model instance.
 *
 * The runtime's animator (a deterministic state machine stepped with the
 * simulation) decides which clips play, at which time and with which
 * weight; this only poses the model: one `THREE.AnimationMixer` per
 * instance, every action enabled with its time and weight set directly (no
 * time integration here, so Play and a replay look the same).
 *
 * - Override layers with bone masks. The tracks of every clip are split by
 *   which layers cover their bone (a layer covers the bones of its mask, or
 *   every bone when the mask is empty) and each part gets its own action, so
 *   a bone gets `base × (1 − L)` plus the layer's clips × L, where L is the
 *   layer's weight times how much of its state machine is playing (an
 *   `empty` state plays nothing). Later layers override earlier ones.
 * - Clips of another asset (an animation-only file marked "clips for" this
 *   model's asset) come from `clipsOf`; they bind to this model's bones by
 *   name. Until they are loaded the pose skips them.
 * A pose without layers plays exactly as before (the whole clip, one action).
 * - A matching state plays one clip at several times at once: each `part` of a
 *   clip gets an action of its own.
 * - The bones a pose puts in their place (`placed`: a matching state's root bone
 *   and the legs of standing feet) take their rotation and translation from
 *   there after the mixer, and get the mixer's back before the next pose.
 * - The look-at turn (the runtime's look-at constraint) rotates its bones
 *   after the mixer posed them: bone i's local rotation becomes
 *   P⁻¹·D·P·local, D its model-space turn and P its parent's rotation in the
 *   model's space, so it turns about its own pivot on top of its parents'
 *   turns (the simulation's rig poser does the same for sockets). A bone the
 *   clips do not animate gets its local rotation back before the next pose,
 *   so turns never pile up.
 */
import * as THREE from 'three';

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
  /** Morph target weights by target name (the model's meshes that have that target). */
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
  /**
   * Named nodes of the model as drawn now (after the clips and the look-at
   * turn); absent names are left out. Without names: its bones (the first 64).
   */
  nodePoses(names?: readonly string[]): Record<string, RenderedNodePose>;
  dispose(): void;
}

export interface AnimatorPlayerOptions {
  /** The clips of another asset for this model (null = not available, or not yet). */
  readonly clipsOf?: (assetId: string) => readonly THREE.AnimationClip[] | null;
}

/** The node a track animates (`bone.quaternion` → `bone`). */
function trackNode(track: THREE.KeyframeTrack): string {
  try {
    return THREE.PropertyBinding.parseTrackName(track.name).nodeName;
  } catch {
    return '';
  }
}

export function createAnimatorPlayer(root: THREE.Object3D, clips: readonly THREE.AnimationClip[], assetId: string, options: AnimatorPlayerOptions = {}): AnimatorPlayer {
  const mixer = new THREE.AnimationMixer(root);
  const actions = new Map<string, THREE.AnimationAction>();
  for (const clip of clips) {
    const action = mixer.clipAction(clip);
    action.play();
    action.setEffectiveWeight(0);
    action.setEffectiveTimeScale(0);
    actions.set(clip.name, action);
  }

  // ---- Layered poses ------------------------------------------------
  /** Whether layered parts are currently active (null: unlayered). */
  let layeredActive = false;
  /** Layer masks as last built (compared entry-by-entry before rebuilding). */
  let lastMaskLists: string[][] = [];
  /** Layer masks as sets (null = every bone). */
  let masks: (ReadonlySet<string> | null)[] = [];
  /** `${layer}|${assetId}|${clip}|${coverage}|${part}` → the action of that part of the clip. */
  const parts = new Map<string, THREE.AnimationAction>();
  /** Unlayered actions of foreign clips and of clips that play in parts, by clip instance and part, to avoid string keys per frame. */
  const unlayeredParts = new Map<THREE.AnimationClip, (THREE.AnimationAction | undefined)[]>();
  /** Cached name-indexed clip maps per foreign asset (invalidated on array ref change). */
  const foreignClipCache = new Map<string, { readonly list: readonly THREE.AnimationClip[]; readonly byName: Map<string, THREE.AnimationClip> }>();
  /** `${assetId}|${clip}` → the clip's tracks grouped by coverage (bit i = layer i covers the bone). */
  const groups = new Map<string, Map<number, THREE.KeyframeTrack[]>>();
  // Reusable per-frame scratch maps and arrays (zero steady-state allocations).
  const baseWeights = new Map<string, number>();
  const baseTimes = new Map<string, number>();
  const partWeights = new Map<THREE.AnimationAction, number>();
  const partTimes = new Map<THREE.AnimationAction, number>();
  const wantedWeights = new Map<THREE.AnimationAction, number>();
  const wantedTimes = new Map<THREE.AnimationAction, number>();
  const wantedBest = new Map<THREE.AnimationAction, number>();
  const influenceScratch: number[] = [];

  const sourceClip = (clipAssetId: string, name: string): THREE.AnimationClip | null => {
    if (clipAssetId === assetId) return actions.get(name)?.getClip() ?? null;
    const list = options.clipsOf?.(clipAssetId) ?? null;
    if (list === null) {
      foreignClipCache.delete(clipAssetId);
      return null;
    }
    let cached = foreignClipCache.get(clipAssetId);
    if (cached === undefined || cached.list !== list) {
      const byName = new Map<string, THREE.AnimationClip>();
      for (let i = 0; i < list.length; i += 1) {
        const c = list[i]!;
        if (!byName.has(c.name)) byName.set(c.name, c);
      }
      cached = { list, byName };
      foreignClipCache.set(clipAssetId, cached);
    }
    return cached.byName.get(name) ?? null;
  };
  const coverage = (node: string): number => {
    let k = 0;
    for (let i = 0; i < masks.length; i += 1) {
      const m = masks[i];
      if (m === null || m === undefined || m.has(node)) k |= 1 << i;
    }
    return k;
  };
  const groupsOf = (clipAssetId: string, clip: THREE.AnimationClip): Map<number, THREE.KeyframeTrack[]> => {
    const key = `${clipAssetId}|${clip.name}`;
    let g = groups.get(key);
    if (g === undefined) {
      g = new Map();
      for (const track of clip.tracks) {
        const k = coverage(trackNode(track));
        const list = g.get(k) ?? [];
        list.push(track);
        g.set(k, list);
      }
      groups.set(key, g);
    }
    return g;
  };
  const partAction = (layer: number, clipAssetId: string, clip: THREE.AnimationClip, k: number, tracks: THREE.KeyframeTrack[], part = 0): THREE.AnimationAction => {
    const key = `${layer}|${clipAssetId}|${clip.name}|${k}|${part}`;
    let a = parts.get(key);
    if (a === undefined) {
      a = mixer.clipAction(new THREE.AnimationClip(`${clip.name}#${layer}.${k}.${part}`, clip.duration, tracks));
      a.play();
      a.setEffectiveTimeScale(0);
      a.setEffectiveWeight(0);
      parts.set(key, a);
    }
    return a;
  };
  const clearParts = (): void => {
    for (const a of parts.values()) {
      a.stop();
      mixer.uncacheAction(a.getClip());
      mixer.uncacheClip(a.getClip());
    }
    parts.clear();
    unlayeredParts.clear();
    groups.clear();
  };

  const masksMatch = (layers: NonNullable<AnimatorPoseLike['layers']>): boolean => {
    if (!layeredActive || layers.length !== lastMaskLists.length) return false;
    for (let i = 0; i < layers.length; i += 1) {
      const a = layers[i]!.mask;
      const b = lastMaskLists[i]!;
      if (a.length !== b.length) return false;
      for (let j = 0; j < a.length; j += 1) if (a[j] !== b[j]) return false;
    }
    return true;
  };

  const applyLayered = (pose: AnimatorPoseLike & { layers: NonNullable<AnimatorPoseLike['layers']> }): void => {
    const layers = pose.layers;
    if (!masksMatch(layers)) {
      clearParts();
      layeredActive = true;
      lastMaskLists = layers.map((l) => l.mask.slice());
      masks = layers.map((l) => (l.mask.length === 0 ? null : new Set(l.mask)));
    }
    // L_i: how much layer i replaces what is under it.
    // (Clips not loaded yet do not count: the layers under show through meanwhile.)
    influenceScratch.length = layers.length;
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]!;
      let sum = 0;
      for (let j = 0; j < l.clips.length; j += 1) {
        const c = l.clips[j]!;
        if (sourceClip(c.assetId, c.clip) !== null && c.weight > 0) sum += c.weight;
      }
      influenceScratch[i] = Math.min(1, Math.max(0, l.weight)) * Math.min(1, sum);
    }
    /** Π (1 − L_j) over the layers j > from that cover coverage k. */
    const keep = (k: number, from: number): number => {
      let f = 1;
      for (let j = from + 1; j < influenceScratch.length; j++) if ((k & (1 << j)) !== 0) f *= 1 - influenceScratch[j]!;
      return f;
    };
    wantedWeights.clear();
    wantedTimes.clear();
    wantedBest.clear();
    const add = (layer: number, list: readonly AnimatorPoseClipLike[], scale: number): void => {
      for (let ci = 0; ci < list.length; ci += 1) {
        const c = list[ci]!;
        if (c.weight <= 0) continue;
        const clip = sourceClip(c.assetId, c.clip);
        if (clip === null) continue;
        for (const [k, tracks] of groupsOf(c.assetId, clip)) {
          // A layer's clip only drives the bones the layer covers.
          if (layer >= 0 && (k & (1 << layer)) === 0) continue;
          const w = c.weight * scale * keep(k, layer);
          if (w <= 0) continue;
          const action = partAction(layer, c.assetId, clip, k, tracks, c.part);
          const haveW = wantedWeights.get(action);
          if (haveW === undefined) {
            wantedWeights.set(action, w);
            wantedTimes.set(action, c.time);
            wantedBest.set(action, c.weight);
          } else {
            const best = wantedBest.get(action)!;
            if (c.weight > best) {
              wantedTimes.set(action, c.time);
              wantedBest.set(action, c.weight);
            }
            wantedWeights.set(action, haveW + w);
          }
        }
      }
    };
    add(-1, pose.clips, 1);
    for (let i = 0; i < layers.length; i += 1) {
      const l = layers[i]!;
      add(i, l.clips, Math.min(1, Math.max(0, l.weight)));
    }
    for (const a of actions.values()) a.setEffectiveWeight(0);
    for (const a of parts.values()) {
      const w = wantedWeights.get(a);
      if (w === undefined) {
        a.setEffectiveWeight(0);
      } else {
        a.setEffectiveWeight(w);
        a.time = Math.min(wantedTimes.get(a)!, a.getClip().duration);
      }
    }
    mixer.update(0);
  };

  // ---- Morph target weights ----------------------------------------------
  let applyMorphsAfter: Readonly<Record<string, number>> | undefined;
  /** The meshes with morph targets (found once). */
  let morphMeshes: THREE.Mesh[] | null = null;
  /** The target names the last pose set (a name that goes away returns to 0). */
  let morphNames: string[] = [];
  const applyMorphs = (morphs: Readonly<Record<string, number>> | undefined): void => {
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

  // ---- What moves bones after the mixer -------------------------------------
  /** The bones the last pose moved after the mixer, in order, and how each stood before. */
  const savedBones: THREE.Object3D[] = [];
  const savedQuats: THREE.Quaternion[] = [];
  const savedPlaces: THREE.Vector3[] = [];
  let savedCount = 0;
  const save = (bone: THREE.Object3D): void => {
    (savedQuats[savedCount] ??= new THREE.Quaternion()).copy(bone.quaternion);
    (savedPlaces[savedCount] ??= new THREE.Vector3()).copy(bone.position);
    savedBones[savedCount] = bone;
    savedCount += 1;
  };
  /** The mixer writes a bone only when its value changes: it finds every bone as it left it. */
  const restoreBones = (): void => {
    for (let i = savedCount - 1; i >= 0; i -= 1) {
      savedBones[i]!.quaternion.copy(savedQuats[i]!);
      savedBones[i]!.position.copy(savedPlaces[i]!);
    }
    savedBones.length = 0;
    savedCount = 0;
  };
  const boneByName = new Map<string, THREE.Object3D | null>();
  const boneNamed = (name: string): THREE.Object3D | null => {
    let bone = boneByName.get(name);
    if (bone === undefined) boneByName.set(name, (bone = root.getObjectByName(name) ?? null));
    return bone;
  };
  const applyPlaced = (placed: NonNullable<AnimatorPoseLike['placed']>): void => {
    for (let i = 0; i < placed.length; i += 1) {
      const p = placed[i]!;
      const bone = boneNamed(p.node);
      if (bone === null) continue;
      save(bone);
      if (p.translation !== undefined) bone.position.set(p.translation[0]!, p.translation[1]!, p.translation[2]!);
      bone.quaternion.set(p.rotation[0]!, p.rotation[1]!, p.rotation[2]!, p.rotation[3]!);
    }
  };

  // ---- The look-at turn ----------------------------------------------------
  const qRoot = new THREE.Quaternion();
  const qRootInv = new THREE.Quaternion();
  const qParent = new THREE.Quaternion();
  const qParentInv = new THREE.Quaternion();
  const qTurn = new THREE.Quaternion();
  const applyLook = (look: AnimatorPoseLike['look'], compose: boolean): void => {
    if (look === undefined || look.bones.length === 0) return;
    root.updateWorldMatrix(true, false);
    root.getWorldQuaternion(qRoot);
    qRootInv.copy(qRoot).invert();
    for (let i = 0; i < look.bones.length; i += 1) {
      const b = look.bones[i]!;
      const bone = boneNamed(b.node);
      if (bone === null) continue;
      save(bone);
      // P: the parent's rotation in the model's space (its earlier turns included).
      if (bone.parent !== null) {
        bone.parent.updateWorldMatrix(true, false);
        bone.parent.getWorldQuaternion(qParent);
        qParent.premultiply(qRootInv);
      } else qParent.identity();
      qParentInv.copy(qParent).invert();
      qTurn.set(b.rotation[0]!, b.rotation[1]!, b.rotation[2]!, b.rotation[3]!);
      // local' = P⁻¹ · D · P · local
      bone.quaternion.premultiply(qParent).premultiply(qTurn).premultiply(qParentInv);
    }
    if (compose) root.updateMatrixWorld(true);
  };

  return {
    apply(pose, compose = true) {
      restoreBones();
      try {
        applyPose(pose);
      } finally {
        if (pose.placed !== undefined) applyPlaced(pose.placed);
        applyLook(pose.look, compose);
      }
    },
    nodePoses(names) {
      const out: Record<string, RenderedNodePose> = {};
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
    dispose() {
      restoreBones();
      foreignClipCache.clear();
      unlayeredParts.clear();
      mixer.stopAllAction();
      mixer.uncacheRoot(root);
    },
  };

  function applyPose(pose: AnimatorPoseLike): void {
    applyMorphsAfter = pose.morphs;
    if (pose.layers !== undefined && pose.layers.length > 0) {
      applyLayered(pose as AnimatorPoseLike & { layers: NonNullable<AnimatorPoseLike['layers']> });
      applyMorphs(applyMorphsAfter);
      return;
    }
    if (layeredActive) {
      // Back from a layered pose: its per-layer parts go.
      clearParts();
      layeredActive = false;
      lastMaskLists = [];
    }
    baseWeights.clear();
    baseTimes.clear();
    partWeights.clear();
    partTimes.clear();
    for (let i = 0; i < pose.clips.length; i += 1) {
      const c = pose.clips[i]!;
      if (c.assetId !== assetId || c.part !== undefined) {
        const clip = sourceClip(c.assetId, c.clip);
        if (clip === null) continue;
        const part = c.part ?? 0;
        let ofClip = unlayeredParts.get(clip);
        if (ofClip === undefined) unlayeredParts.set(clip, (ofClip = []));
        const action = (ofClip[part] ??= partAction(-1, c.assetId, clip, -1, clip.tracks, part));
        const haveW = partWeights.get(action);
        if (haveW === undefined) {
          partWeights.set(action, c.weight);
          partTimes.set(action, c.time);
        } else {
          if (c.weight > haveW) partTimes.set(action, c.time);
          partWeights.set(action, haveW + c.weight);
        }
        continue;
      }
      if (!actions.has(c.clip)) continue;
      const haveW = baseWeights.get(c.clip);
      // The same clip twice (a crossfade into itself): the heavier one sets the time.
      if (haveW === undefined) {
        baseWeights.set(c.clip, c.weight);
        baseTimes.set(c.clip, c.time);
      } else {
        if (c.weight > haveW) baseTimes.set(c.clip, c.time);
        baseWeights.set(c.clip, haveW + c.weight);
      }
    }
    for (const [name, action] of actions) {
      const w = baseWeights.get(name);
      if (w === undefined) {
        action.setEffectiveWeight(0);
      } else {
        action.setEffectiveWeight(w);
        action.time = Math.min(baseTimes.get(name)!, action.getClip().duration);
      }
    }
    for (const a of parts.values()) {
      const w = partWeights.get(a);
      if (w === undefined) {
        a.setEffectiveWeight(0);
      } else {
        a.setEffectiveWeight(w);
        a.time = Math.min(partTimes.get(a)!, a.getClip().duration);
      }
    }
    mixer.update(0);
    applyMorphs(applyMorphsAfter);
  }
}
