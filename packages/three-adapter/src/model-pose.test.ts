/**
 * The poses of model-pose.ts are those of three's own `AnimationMixer`: every pose here is also mixed by a real mixer
 * on a twin of the model, an action for each clip (for each group of its tracks that takes another share, with
 * layers), and every node's world matrix is compared.
 */
import { mulberry32 } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createAnimatorPlayer, type AnimatorPlayerOptions, type AnimatorPoseLike } from './animator-player';
import { CharacterSkeleton, writeBones } from './character-skeleton';
import { ModelPose } from './model-pose';
import { RenderGraph } from './render-graph';
import { SpringBones } from './spring-bones';

const OWN = 'asset-rig';
const OTHER = 'asset-clips';
const TOLERANCE = 2e-6;

/** hips → spine → (head, arm_l → hand_l, arm_r → hand_r), hips → (leg_l → foot_l, leg_r → foot_r), and a face with two morph targets on the head. */
const BONES: readonly (readonly [string, string | null])[] = [['hips', null], ['spine', 'hips'], ['head', 'spine'], ['arm_l', 'spine'], ['hand_l', 'arm_l'], ['arm_r', 'spine'], ['hand_r', 'arm_r'], ['leg_l', 'hips'], ['foot_l', 'leg_l'], ['leg_r', 'hips'], ['foot_r', 'leg_r']];

const turnOf = (random: () => number, most: number): THREE.Quaternion => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(random() - 0.5, random() - 0.5, random() - 0.5).normalize(), (random() - 0.5) * 2 * most);

function model(): THREE.Object3D {
  const random = mulberry32(11);
  const root = new THREE.Group();
  const at = new Map<string, THREE.Object3D>();
  for (const [name, parent] of BONES) {
    const b = new THREE.Bone();
    b.name = name;
    b.position.set(random() - 0.5, random(), random() - 0.5);
    b.quaternion.copy(turnOf(random, 1));
    b.scale.setScalar(0.8 + random() * 0.4);
    (parent === null ? root : at.get(parent)!).add(b);
    at.set(name, b);
  }
  const face = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  face.name = 'face';
  face.morphTargetInfluences = [0, 0.25];
  at.get('head')!.add(face);
  return root;
}

/** Keys at even times, or (`uneven`) at times of each track's own. */
function clip(name: string, seed: number, o: { bones?: readonly string[]; uneven?: boolean; mode?: THREE.InterpolationModes; scales?: boolean; morphs?: boolean } = {}): THREE.AnimationClip {
  const random = mulberry32(seed);
  const tracks: THREE.KeyframeTrack[] = [];
  const timesOf = (): number[] => {
    if (o.uneven !== true) return [0, 0.5, 1, 1.5, 2];
    const inner = Array.from({ length: 6 }, () => random() * 2).sort((a, b) => a - b);
    // (Two keys at one time: a jump.)
    return [0.1, ...inner.slice(0, 3), inner[2]!, ...inner.slice(3), 2];
  };
  for (const bone of o.bones ?? BONES.map(([n]) => n)) {
    let times = timesOf();
    tracks.push(new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, times, times.flatMap(() => turnOf(random, 2.5).toArray()), o.mode === THREE.InterpolateSmooth ? undefined : o.mode));
    if (bone !== 'hips' && bone !== 'hand_l' && o.scales !== true) continue;
    times = timesOf();
    tracks.push(new THREE.VectorKeyframeTrack(`${bone}.position`, times, times.flatMap(() => [random(), random(), random()]), o.mode));
    if (o.scales === true) tracks.push(new THREE.VectorKeyframeTrack(`${bone}.scale`, times, times.flatMap(() => [0.5 + random(), 0.5 + random(), 0.5 + random()]), o.mode));
  }
  if (o.morphs === true) tracks.push(new THREE.NumberKeyframeTrack('face.morphTargetInfluences', [0, 2], [0, 1, 1, 0.5]));
  return new THREE.AnimationClip(name, 2, tracks);
}

const CLIPS = [
  clip('walk', 1),
  clip('run', 2, { uneven: true }),
  clip('hold', 3, { mode: THREE.InterpolateDiscrete, uneven: true }),
  clip('squash', 4, { scales: true, bones: ['spine', 'head', 'arm_l'] }),
  clip('curve', 5, { mode: THREE.InterpolateSmooth }),
  clip('talk', 6, { bones: ['head'], morphs: true }),
];
/** Another file's clips: one of them moves bones this model does not have. */
const OTHERS = [clip('wave', 7, { bones: ['arm_r', 'hand_r'] }), clip('swim', 8, { bones: ['tail', 'spine', 'leg_l', 'fin'] })];

/** What plays where: `share` by the name of the node a track moves. */
interface Mixed {
  readonly clip: THREE.AnimationClip;
  readonly time: number;
  readonly weight: number;
  readonly share?: (node: string) => number;
}

const nodesOf = (root: THREE.Object3D): THREE.Object3D[] => {
  const out: THREE.Object3D[] = [];
  root.traverse((o) => void out.push(o));
  return out;
};
/** Every node's world matrix, and the face's weights. */
function stand(root: THREE.Object3D): number[] {
  root.updateMatrixWorld(true);
  return [...nodesOf(root).flatMap((o) => o.matrixWorld.elements), ...(root.getObjectByName('face') as THREE.Mesh).morphTargetInfluences!];
}

/** How three's mixer has the model stand with these playing. */
function byThree(mixed: readonly Mixed[]): number[] {
  const root = model();
  const mixer = new THREE.AnimationMixer(root);
  for (const m of mixed) {
    const byShare = new Map<number, THREE.KeyframeTrack[]>();
    for (const t of m.clip.tracks) {
      const share = m.share?.(THREE.PropertyBinding.parseTrackName(t.name).nodeName) ?? 1;
      if (root.getObjectByName(THREE.PropertyBinding.parseTrackName(t.name).nodeName) === undefined) continue;
      byShare.set(share, [...(byShare.get(share) ?? []), t]);
    }
    for (const [share, tracks] of byShare) {
      if (share * m.weight === 0) continue;
      const action = mixer.clipAction(new THREE.AnimationClip('', m.clip.duration, tracks)).play();
      action.setEffectiveWeight(share * m.weight);
      action.time = m.time;
    }
  }
  mixer.update(0);
  return stand(root);
}

/** Its bones' matrices: there is room for more. */
const matricesOf = (s: THREE.Skeleton): number[] => [...s.boneMatrices!.subarray(0, s.bones.length * 16)];

const worst = (a: readonly number[], b: readonly number[]): number => {
  expect(a.length).toBe(b.length);
  return a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[i]!)), 0);
};
const entry = (c: THREE.AnimationClip, time: number, weight: number, part?: number): AnimatorPoseLike['clips'][number] => ({ assetId: OTHERS.includes(c) ? OTHER : OWN, clip: c.name, time, weight, ...(part !== undefined ? { part } : {}) });
const player = (root: THREE.Object3D, o: AnimatorPlayerOptions = {}): ReturnType<typeof createAnimatorPlayer> => createAnimatorPlayer(root, CLIPS, OWN, { clipsOf: (id) => (id === OTHER ? OTHERS : null), ...o });

/** Both ways of writing the matrices: three's composing, and the pose's own. */
const WAYS = [['composed by three', {}], ['written by the pose', { direct: true }]] as const;

describe.each(WAYS)("a model's pose, %s", (_name, options) => {
  it('is what three makes of one clip, before its first key, between keys, on one and past its last', () => {
    const root = model();
    const p = player(root, options);
    for (const c of CLIPS) {
      for (const time of [-1, 0, 0.05, 0.5, 0.77, 1.2345, 1.9999, 2, 5]) {
        p.apply({ clips: [entry(c, time, 1)] });
        expect(worst(stand(root), byThree([{ clip: c, time: Math.min(time, 2), weight: 1 }])), `${c.name} at ${time}`).toBeLessThan(TOLERANCE);
      }
    }
  });

  it('is what three makes of several clips at once, whatever they weigh together, one of them twice or in parts', () => {
    const root = model();
    const p = player(root, options);
    const random = mulberry32(21);
    for (let i = 0; i < 60; i += 1) {
      const picked = CLIPS.filter(() => random() < 0.4);
      const weights = picked.map(() => random());
      const sum = weights.reduce((a, b) => a + b, 0) * (i % 3 === 0 ? 1.5 : 1);
      const playing = picked.map((c, k) => ({ clip: c, time: random() * 2, weight: i % 5 === 4 ? weights[k]! : weights[k]! / sum }));
      // The pose may name them in any order: they are mixed as they stand in the file.
      const clips = playing.map((m) => entry(m.clip, m.time, m.weight)).reverse();
      const also: Mixed[] = [];
      if (i % 4 === 1) {
        const part = { clip: CLIPS[5]!, time: random() * 2, weight: 0.3 };
        clips.push(entry(part.clip, part.time, 0.3, 1), entry(part.clip, 2 - part.time, 0.2, 2));
        also.push(part, { ...part, time: 2 - part.time, weight: 0.2 });
      }
      p.apply({ clips });
      expect(worst(stand(root), byThree([...playing, ...also])), `pose ${i}`).toBeLessThan(TOLERANCE);
    }
    // Crossfaded into itself: one clip, at the heavier one's time.
    p.apply({ clips: [entry(CLIPS[0]!, 0.3, 0.4), entry(CLIPS[0]!, 1.7, 0.6)] });
    expect(worst(stand(root), byThree([{ clip: CLIPS[0]!, time: 1.7, weight: 1 }]))).toBeLessThan(TOLERANCE);
  });

  it("is what three makes of layers over each other and of another file's clips", () => {
    const root = model();
    const p = player(root, options);
    const random = mulberry32(31);
    const masks: readonly (readonly string[])[] = [['spine', 'head', 'arm_l', 'hand_l', 'arm_r', 'hand_r'], ['arm_r', 'hand_r', 'leg_l'], [], ['head']];
    // The order of mixing without layers: the model's own clips as in their file, then others' as they first came.
    const came = [...CLIPS];
    for (let i = 0; i < 80; i += 1) {
      const pick = (): THREE.AnimationClip => [...CLIPS, ...OTHERS][Math.floor(random() * 8)]!;
      const of = (sum: number, n: number): Mixed[] => {
        const list = Array.from({ length: n }, () => pick()).filter((c, k, all) => all.indexOf(c) === k);
        return list.map((c) => ({ clip: c, time: random() * 2, weight: sum / list.length }));
      };
      const base = of(1, 1 + (i % 3));
      const layers = Array.from({ length: i % 4 }, () => ({ mask: masks[Math.floor(random() * masks.length)]!, weight: i % 7 === 0 ? 1 : random(), clips: of(random() < 0.3 ? 0.6 : 1, Math.floor(random() * 3)) }));
      for (const m of [...base, ...layers.flatMap((l) => l.clips)]) if (!came.includes(m.clip)) came.push(m.clip);
      p.apply({ clips: base.map((m) => entry(m.clip, m.time, m.weight)), ...(layers.length > 0 ? { layers: layers.map((l) => ({ ...l, clips: l.clips.map((m) => entry(m.clip, m.time, m.weight)) })) } : {}) });
      const covers = (l: (typeof layers)[number], node: string): boolean => l.mask.length === 0 || l.mask.includes(node);
      const left = (node: string, from: number): number => layers.slice(from).reduce((f, l) => f * (covers(l, node) ? 1 - l.weight * Math.min(1, l.clips.reduce((n, m) => n + m.weight, 0)) : 1), 1);
      const order = layers.length > 0 ? base : [...base].sort((a, b) => came.indexOf(a.clip) - came.indexOf(b.clip));
      const mixed: Mixed[] = [...order.map((m) => ({ ...m, share: (n: string) => left(n, 0) })), ...layers.flatMap((l, k) => l.clips.map((m) => ({ ...m, share: (n: string) => (covers(l, n) ? l.weight * left(n, k + 1) : 0) })))];
      expect(worst(stand(root), byThree(mixed)), `pose ${i}`).toBeLessThan(TOLERANCE);
    }
  });

  it('is the rest pose for what nothing moves any more, and once it is given back', () => {
    const root = model();
    const before = stand(root);
    const flags = nodesOf(root).map((o) => [o.matrixAutoUpdate, o.matrixWorldAutoUpdate]);
    const p = player(root, options);
    p.apply({ clips: [entry(CLIPS[0]!, 0.4, 1)], placed: [{ node: 'hand_l', translation: [1, 2, 3], rotation: [0, 0, 0, 1] }], look: { bones: [{ node: 'head', rotation: [0, 0.6, 0, 0.8] }] } });
    expect(worst(stand(root), before)).toBeGreaterThan(0.1);
    p.apply({ clips: [] });
    expect(worst(stand(root), before)).toBeLessThan(TOLERANCE);
    p.apply({ clips: [entry(CLIPS[5]!, 0.9, 1)], morphs: {} });
    p.dispose();
    expect(worst(stand(root), before)).toBeLessThan(TOLERANCE);
    expect(nodesOf(root).map((o) => [o.matrixAutoUpdate, o.matrixWorldAutoUpdate])).toEqual(flags);
  });

  it('has the bones put in their place there, and those that look turned about their own place on top of their parents', () => {
    const root = model();
    const twin = model();
    const p = player(root, options);
    const q = player(twin);
    const spine = turnOf(mulberry32(5), 1);
    const head = turnOf(mulberry32(6), 1);
    const hand = turnOf(mulberry32(7), 1);
    const clips = [entry(CLIPS[1]!, 0.8, 1)];
    p.apply({ clips, placed: [{ node: 'hand_r', translation: [0.3, 0.2, 0.1], rotation: hand.toArray() }], look: { bones: [{ node: 'spine', rotation: spine.toArray() }, { node: 'head', rotation: head.toArray() }] } });
    q.apply({ clips });
    twin.updateMatrixWorld(true);
    const at = (r: THREE.Object3D, name: string): THREE.Object3D => r.getObjectByName(name)!;
    // On the twin by hand: each turned in the model's space, its parent's turn first (the scales are even: rotations carry over).
    const turned = (o: THREE.Object3D, turn: THREE.Quaternion): void => {
      const parent = o.parent!.getWorldQuaternion(new THREE.Quaternion());
      o.quaternion.premultiply(parent).premultiply(turn).premultiply(parent.invert());
      twin.updateMatrixWorld(true);
    };
    at(twin, 'hand_r').position.set(0.3, 0.2, 0.1);
    at(twin, 'hand_r').quaternion.copy(hand);
    turned(at(twin, 'spine'), spine);
    turned(at(twin, 'head'), head);
    expect(worst(stand(root), stand(twin))).toBeLessThan(TOLERANCE);
  });
});

describe('a pose that writes the matrices itself', () => {
  it("leaves the nodes' own transforms at rest, and three's walks over them change nothing", () => {
    const root = model();
    const parent = new THREE.Object3D();
    parent.position.set(4, 0, -2);
    parent.add(root);
    parent.updateMatrixWorld(true);
    const bones = nodesOf(root).filter((o) => o.name !== 'face');
    const own = bones.map((o) => [...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()]);
    const p = player(root, { direct: true });
    const hung = new THREE.Object3D();
    hung.position.set(0, 0.5, 0);
    root.getObjectByName('hand_r')!.add(hung);
    p.apply({ clips: [entry(CLIPS[0]!, 1.1, 1)] });
    expect(bones.map((o) => [...o.position.toArray(), ...o.quaternion.toArray(), ...o.scale.toArray()])).toEqual(own);
    const worlds = bones.map((o) => [...o.matrixWorld.elements]);
    parent.updateMatrixWorld(true);
    expect(bones.map((o) => [...o.matrixWorld.elements])).toEqual(worlds);
    // What hangs on a bone is composed by three, from the bone as posed.
    expect(hung.matrixWorld.elements.slice(12, 15)).toEqual(new THREE.Vector3(0, 0.5, 0).applyMatrix4(root.getObjectByName('hand_r')!.matrixWorld).toArray());
    // Its parent went elsewhere: the same pose there.
    parent.position.x = 10;
    parent.updateMatrixWorld(true);
    p.place();
    expect(root.getObjectByName('hips')!.matrixWorld.elements[12]! - worlds[1]![12]!).toBeCloseTo(6, 12);
  });

  it('gives joints that swing after it their pose in their own transform, and reads it from there', () => {
    const root = model();
    const twin = model();
    const arm = root.getObjectByName('arm_l')!;
    const p = player(root, { direct: true, handed: [arm] });
    const q = player(twin);
    const swing = turnOf(mulberry32(9), 1);
    for (const time of [0.2, 0.9]) {
      const pose = { clips: [entry(CLIPS[0]!, time, 1)] };
      p.apply(pose);
      q.apply(pose);
      const other = twin.getObjectByName('arm_l')!;
      expect(worst(arm.quaternion.toArray(), other.quaternion.toArray())).toBeLessThan(TOLERANCE);
      arm.quaternion.multiply(swing);
      other.quaternion.multiply(swing);
      p.place();
      expect(worst(stand(root), stand(twin))).toBeLessThan(TOLERANCE);
    }
  });

  it('has joints swing from where the clips put the bones they hang on and keep off', () => {
    /** The left arm swings, and keeps off the head. */
    const sprung = (direct: boolean) => {
      const scene = new THREE.Group();
      const { root, skeleton } = skinned();
      root.userData['thirdlight'] = { springs: { version: 1, colliders: [{ bone: 'head', a: [0, 0, 0], b: [0, 0.3, 0], ra: 0.2 }], chains: [{ kind: 'cloth', joints: ['arm_l', 'hand_l'], end: [0, 0.2, 0], from: 'clip', stiffness: [0.6, 0.4], damping: 3, gravity: 0.5, air: 1, radius: 0.02, limit: 80, colliders: [0] }] } };
      scene.add(root);
      scene.updateMatrixWorld(true);
      const springs = SpringBones.of(root)!;
      const p = player(root, direct ? { direct, skeleton, handed: springs.bones() } : {});
      p.read(springs.reads());
      return { scene, root, skeleton, springs, p };
    };
    const pair = [sprung(true), sprung(false)] as const;
    const still = pair.map(() => 0);
    for (let k = 0; k <= 30; k += 1) {
      const stands = pair.map(({ scene, root, skeleton, springs, p }, i) => {
        scene.position.set(k * 0.05, 0, 0);
        scene.updateMatrixWorld(true);
        springs.restore();
        p.apply({ clips: [entry(CLIPS[0]!, k / 30, 1)] }, false);
        p.place();
        const posed = root.getObjectByName('arm_l')!.quaternion.clone();
        springs.update(k / 30, {}, { x: 2, z: 0, turbulence: 0 });
        still[i] = Math.max(still[i]!, posed.angleTo(root.getObjectByName('arm_l')!.quaternion));
        p.place();
        skeleton.settle();
        return stand(scene);
      });
      expect(worst(stands[0]!, stands[1]!)).toBeLessThan(TOLERANCE);
    }
    // They do swing.
    for (const angle of still) expect(angle).toBeGreaterThan(0.1);
  });

  it('leaves a model whose nodes were hung elsewhere to three', () => {
    const root = model();
    const twin = model();
    const p = player(root, { direct: true });
    const q = player(twin);
    const pose = (time: number): AnimatorPoseLike => ({ clips: [entry(CLIPS[0]!, time, 1)] });
    p.apply(pose(0.3));
    for (const r of [root, twin]) r.getObjectByName('hips')!.add(r.getObjectByName('hand_l')!);
    // (As the render graph says when it hears of it.)
    p.read([]);
    for (const time of [0.6, 1.3]) {
      p.apply(pose(time));
      q.apply(pose(time));
      expect(worst(stand(root), stand(twin))).toBeLessThan(TOLERANCE);
    }
    expect(p.places(root.getObjectByName('hips')!)).toBe(false);
  });

  /** A model with a mesh on all its bones, one bound twice; `skew`: an inverse bind with a last row of its own. */
  const skinned = (skew = false): { root: THREE.Object3D; mesh: THREE.SkinnedMesh; skeleton: CharacterSkeleton } => {
    const root = model();
    root.updateMatrixWorld(true);
    const bones = nodesOf(root).filter((o): o is THREE.Bone => (o as THREE.Bone).isBone);
    const random = mulberry32(21);
    const inverses = [...bones, bones[1]!].map((b) => b.matrixWorld.clone().multiply(new THREE.Matrix4().compose(new THREE.Vector3(random(), random(), random()), turnOf(random, 1), new THREE.Vector3(1, 1 + random(), 1))).invert());
    if (skew) inverses[2]!.elements[7] = 0.01;
    const skeleton = new CharacterSkeleton([...bones, bones[1]!], inverses);
    const mesh = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
    mesh.bind(skeleton, new THREE.Matrix4());
    root.add(mesh);
    return { root, mesh, skeleton };
  };

  it("gives the model's skeleton its matrices, and the bones' own only where they are read or asked for", () => {
    const { root, skeleton } = skinned();
    const twin = skinned();
    const p = player(root, { direct: true, skeleton });
    const q = player(twin.root);
    const hand = root.getObjectByName('hand_r')!;
    const spine = root.getObjectByName('spine')!;
    p.read([hand]);
    const [rest, pool] = [spine.matrixWorld.toArray(), new Float32Array(3 + skeleton.bones.length * 16)];
    // It stands at rest until the pose is first placed.
    writeBones(skeleton, pool, 3);
    twin.skeleton.update();
    expect(worst([...pool.subarray(3)], matricesOf(twin.skeleton))).toBeLessThan(TOLERANCE);
    for (const [time, x] of [[0.3, 0], [1.2, 5]] as const) {
      for (const [r, to] of [[root, p], [twin.root, q]] as const) {
        r.position.x = x;
        to.apply({ clips: [entry(CLIPS[0]!, time, 1)] });
      }
      twin.root.updateMatrixWorld(true);
      twin.skeleton.update();
      expect(writeBones(skeleton, pool, 3)).toBe(true);
      expect(worst([...pool.subarray(3)], matricesOf(twin.skeleton))).toBeLessThan(TOLERANCE);
      expect(writeBones(skeleton, pool, 3)).toBe(false);
      // The mesh three draws by itself.
      skeleton.update();
      expect(matricesOf(skeleton)).toEqual([...pool.subarray(3)]);
      expect(worst(hand.matrixWorld.toArray(), twin.root.getObjectByName('hand_r')!.matrixWorld.toArray())).toBeLessThan(TOLERANCE);
      expect(spine.matrixWorld.toArray()).toEqual(rest);
    }
    skeleton.settle();
    expect(worst(stand(root), stand(twin.root))).toBeLessThan(TOLERANCE);
    // Its bones are read themselves again once nothing poses it.
    p.dispose();
    root.updateMatrixWorld(true);
    writeBones(skeleton, pool, 3);
    const still = skinned();
    still.root.position.x = 5;
    still.root.updateMatrixWorld(true);
    still.skeleton.update();
    expect(worst([...pool.subarray(3)], matricesOf(still.skeleton))).toBeLessThan(TOLERANCE);
  });

  it('writes every bone for a skeleton that cannot follow it', () => {
    const [{ root, skeleton }, twin] = [skinned(true), skinned(true)];
    const p = player(root, { direct: true, skeleton });
    const q = player(twin.root);
    for (const to of [p, q]) to.apply({ clips: [entry(CLIPS[0]!, 0.7, 1)] });
    twin.root.updateMatrixWorld(true);
    for (const s of [skeleton, twin.skeleton]) s.update();
    expect(worst(matricesOf(skeleton), matricesOf(twin.skeleton))).toBeLessThan(TOLERANCE);
  });

  /** Two scenes with one entity each showing `build()`: posed directly, and by three on the twin. */
  const twins = (build: () => THREE.Object3D, clips: readonly THREE.AnimationClip[]) => {
    const scenes = [true, false].map((direct) => {
      const graph = new RenderGraph(new THREE.Scene(), () => false);
      graph.addEntity('it', null);
      const root = build();
      graph.nodeFor('it')!.add(root);
      graph.ensureAnimated('it');
      const p = createAnimatorPlayer(root, clips, OWN, { direct });
      if (direct) graph.setPoser('it', p);
      return { graph, root, p };
    }) as [{ graph: RenderGraph; root: THREE.Object3D; p: ReturnType<typeof createAnimatorPlayer> }, { graph: RenderGraph; root: THREE.Object3D; p: ReturnType<typeof createAnimatorPlayer> }];
    const worlds = (root: THREE.Object3D): number[] => nodesOf(root).flatMap((o) => o.matrixWorld.elements);
    return {
      scenes,
      worlds: (): number[] => worlds(scenes[0].root),
      /** A frame with the entity at `x` and a clip at `time` (null: no animator): how far the two stand apart. */
      frame(x: number, clipName: string, time: number | null): number {
        for (const { graph, p } of scenes) {
          graph.world.setLocal('it', [x, 0, 1], [0, 0.6, 0, 0.8], [2, 2, 2]);
          graph.update();
          if (time !== null) p.apply({ clips: [{ assetId: OWN, clip: clipName, time, weight: 1 }] }, false);
          graph.poseAnimated();
        }
        return worst(worlds(scenes[0].root), worlds(scenes[1].root));
      },
    };
  };

  it('is one with the render graph: a character, and what is hung on its hand and taken off again while it plays', () => {
    const pair = twins(model, CLIPS);
    expect(pair.frame(0, 'walk', 0.1)).toBeLessThan(TOLERANCE);
    const hung = pair.scenes.map(({ root }) => {
      const grip = new THREE.Object3D();
      grip.position.set(0, 0.1, 0);
      const sword = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1, 0.1), new THREE.MeshBasicMaterial());
      sword.position.set(0, 0.5, 0);
      grip.add(sword);
      root.getObjectByName('hand_r')!.add(grip);
      return { grip, sword };
    });
    for (const [x, time] of [[1, 0.4], [2, 0.9]] as const) expect(pair.frame(x, 'walk', time)).toBeLessThan(TOLERANCE);
    // It is drawn where the hand is.
    const tip = new THREE.Vector3(0, 0.6, 0).applyMatrix4(pair.scenes[0].root.getObjectByName('hand_r')!.matrixWorld);
    expect(new THREE.Vector3().setFromMatrixPosition(hung[0]!.sword.matrixWorld).distanceTo(tip)).toBeLessThan(TOLERANCE);
    for (const h of hung) h.grip.removeFromParent();
    const left = [...hung[0]!.sword.matrixWorld.elements];
    expect(pair.frame(3, 'walk', 1.4)).toBeLessThan(TOLERANCE);
    expect(hung[0]!.sword.matrixWorld.elements).toEqual(left);
  });

  it('is one with the render graph: a bone hung elsewhere while it plays', () => {
    const pair = twins(model, CLIPS);
    expect(pair.frame(0, 'walk', 0.1)).toBeLessThan(TOLERANCE);
    for (const { root } of pair.scenes) root.getObjectByName('hips')!.add(root.getObjectByName('hand_l')!);
    for (const time of [0.4, 0.9]) expect(pair.frame(1, 'walk', time)).toBeLessThan(TOLERANCE);
  });

  it('is one with the render graph: a door and what is fixed on it, posed and moved about, and after its animator is gone', () => {
    const door = (): THREE.Object3D => {
      const root = new THREE.Group();
      const leaf = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 0.1), new THREE.MeshBasicMaterial());
      leaf.name = 'leaf';
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 0.1), new THREE.MeshBasicMaterial());
      handle.name = 'handle';
      handle.position.set(0.8, 1, 0.1);
      const frame = new THREE.Mesh(new THREE.BoxGeometry(1.2, 2.2, 0.05), new THREE.MeshBasicMaterial());
      frame.name = 'frame';
      frame.position.y = 0.1;
      leaf.add(handle);
      root.add(leaf, frame);
      return root;
    };
    const swing = new THREE.AnimationClip('swing', 1, [new THREE.QuaternionKeyframeTrack('leaf.quaternion', [0, 1], [0, 0, 0, 1, 0, Math.SQRT1_2, 0, Math.SQRT1_2])]);
    const pair = twins(door, [swing]);
    for (const [x, time] of [[0, 0], [1, 0.4], [3, 1]] as const) expect(pair.frame(x, 'swing', time)).toBeLessThan(TOLERANCE);
    // (A mesh is not told of what is hung on it later: it is drawn with the mesh all the same.)
    for (const { root } of pair.scenes) root.getObjectByName('leaf')!.add(new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), new THREE.MeshBasicMaterial()));
    expect(pair.frame(3, 'swing', 0.8)).toBeLessThan(TOLERANCE);
    const open = pair.worlds();
    for (const { graph, p } of pair.scenes) {
      p.dispose();
      graph.setPoser('it', null);
    }
    expect(pair.frame(3, 'swing', null)).toBeLessThan(TOLERANCE);
    expect(worst(pair.worlds(), open)).toBeGreaterThan(0.1);
    // Its parts are the graph's own again: they follow the entity.
    expect(pair.frame(9, 'swing', null)).toBeLessThan(TOLERANCE);
  });

  it('has the face a clip means, whatever the levels of detail of its file or of this one have it called', () => {
    // A bone, meshes that morph, what the clip calls the face, and the mesh that is it (`_1`: the loader told it from a bone, or the surfaces of a mesh from each other).
    const cases: readonly (readonly [bone: string, meshes: readonly string[], track: string, face: string | null])[] = [
      ['neck', ['Teeth_LOD0', 'Head_LOD0'], 'Head', 'Head_LOD0'],
      ['Head', ['Head_LOD0'], 'Head', 'Head_LOD0'],
      ['Head', ['Head_LOD0'], 'Head_1', 'Head_LOD0'],
      ['neck', ['Head_LOD0_1', 'Head_LOD0_2'], 'Head_2', 'Head_LOD0_2'],
      ['neck', ['Head', 'Teeth'], 'Head_LOD0', 'Head'],
      ['Head', ['Head_1'], 'Head_LOD0', 'Head_1'],
      ['neck', ['Head_1', 'Head_2'], 'Head_LOD0_2', 'Head_2'],
      ['neck', ['Lid_1_LOD0', 'Lid_LOD0'], 'Lid_1', 'Lid_1_LOD0'],
      ['Hat', ['Head_LOD0'], 'Hat', null],
    ];
    for (const [boneName, meshes, track, face] of cases) {
      const root = new THREE.Group();
      const bone = new THREE.Bone();
      bone.name = boneName;
      root.add(bone);
      for (const name of meshes) {
        const mesh = new THREE.Mesh();
        mesh.name = name;
        mesh.morphTargetInfluences = [0, 0.25];
        root.add(mesh);
      }
      const talk = new THREE.AnimationClip('talk', 1, [new THREE.NumberKeyframeTrack(`${track}.morphTargetInfluences`, [0, 1], [0, 0, 1, 0.5])]);
      createAnimatorPlayer(root, [talk], OWN, {}).apply({ clips: [{ assetId: OWN, clip: 'talk', time: 1, weight: 1 }] });
      expect(Object.fromEntries(meshes.map((name) => [name, (root.getObjectByName(name) as THREE.Mesh).morphTargetInfluences])), `${track} on ${meshes.join(', ')}`).toEqual(Object.fromEntries(meshes.map((name) => [name, name === face ? [1, 0.5] : [0, 0.25]])));
    }
  });

  it('reads the weights of a face once, though each surface of its mesh has a track of them', () => {
    const root = model();
    const face = root.getObjectByName('face') as THREE.Mesh;
    const teeth = new THREE.Mesh(face.geometry, face.material);
    teeth.name = 'face_1';
    teeth.morphTargetInfluences = face.morphTargetInfluences!;
    face.add(teeth);
    const talk = new THREE.AnimationClip('talk', 2, ['face_1', 'face'].map((name) => new THREE.NumberKeyframeTrack(`${name}.morphTargetInfluences`, [0, 2], [0, 1, 1, 0.5])));
    expect(new ModelPose(root, [talk]).clip(talk).morphs).toHaveLength(1);
  });

  it("lays a clip out once for all copies of a model, and again for one whose nodes differ", () => {
    const poses = [model(), model()].map((root) => new ModelPose(root, CLIPS));
    expect(poses[0]!.clip(CLIPS[0]!)).toBe(poses[1]!.clip(CLIPS[0]!));
    const other = model();
    other.add(new THREE.Object3D());
    expect(new ModelPose(other, CLIPS).clip(CLIPS[0]!)).not.toBe(poses[0]!.clip(CLIPS[0]!));
  });
});
