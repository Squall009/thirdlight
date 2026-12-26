/**
 * Clips made from a body's poses, as a file: bones and clips only, for the
 * rig of the character whose skeleton they were made on.
 */
import { readFileSync } from 'node:fs';

import { glbBytes, readGlb, type Quat } from '@thirdlight/shared';

import type { Body, BodyRig, Bone } from './body.mts';
import type { Track } from './keys.mts';
import { add, turns as turnedBy, yawTurn, type Vec3 } from '../../starter-motion/tools/math.mts';

/** Frames a second in the file. */
const RATE = 30;

/** How far a character's object has gone and turned (radians, to its left) since a move began. */
export interface Way {
  readonly at: Vec3;
  readonly yaw: number;
}

/** A move: what the body does over its time (0–1), and where the character's object is meanwhile. */
export interface BodyClip {
  readonly name: string;
  readonly seconds: number;
  readonly loop: boolean;
  readonly origin: Track<Vec3>;
  readonly body: Track<Body>;
  /** The way of the object, for the file's `root` bone (absent: that stays where it is, only the game moves the object). */
  readonly way?: Track<Way>;
}

/** The skeleton's bones from the character's file, from its `root` bone on. */
export function skeletonOf(path: string): Bone[] {
  const glb = readGlb(readFileSync(path));
  if (typeof glb === 'string') throw new Error(`${path}: ${glb}`);
  const nodes = glb.json['nodes'] as { name: string; children?: number[]; translation?: Vec3; rotation?: Quat }[];
  const bones: Bone[] = [];
  const visit = (index: number, parent: number): void => {
    const n = nodes[index]!;
    const at = bones.push({ name: n.name, parent, translation: n.translation ?? [0, 0, 0], rotation: n.rotation ?? [0, 0, 0, 1] }) - 1;
    for (const child of n.children ?? []) visit(child, at);
  };
  visit(nodes.findIndex((n) => n.name === 'root'), -1);
  return bones;
}

export interface Baked {
  readonly name: string;
  readonly times: Float32Array;
  readonly hips: Float32Array;
  /** The root bone's places (absent: it rests). */
  readonly root?: Float32Array;
  readonly turns: ReadonlyMap<string, Int16Array>;
}

export function bake(rig: BodyRig, clip: BodyClip): Baked {
  const frames = Math.max(2, Math.round(clip.seconds * RATE) + 1);
  const times = new Float32Array(frames);
  const hips = new Float32Array(frames * 3);
  const root = clip.way === undefined ? undefined : new Float32Array(frames * 3);
  const rest = rig.bones.find((b) => b.name === 'root')!;
  const turns = new Map(rig.bones.map((b) => [b.name, new Int16Array(frames * 4)]));
  const before = new Map<string, Quat>();
  for (let f = 0; f < frames; f += 1) {
    const at = f / (frames - 1);
    times[f] = at * clip.seconds;
    const s = rig.solve(clip.body(at), clip.origin(at));
    hips.set(s.hips, f * 3);
    const way = clip.way?.(at);
    if (way !== undefined) root!.set(add(rest.translation, way.at), f * 3);
    for (const [name, own] of s.pose) {
      const q = name === 'root' && way !== undefined ? turnedBy(yawTurn(way.yaw), own) : own;
      // Neighbouring frames take the short way round.
      const last = before.get(name);
      const sign = last !== undefined && q[0] * last[0] + q[1] * last[1] + q[2] * last[2] + q[3] * last[3] < 0 ? -1 : 1;
      const near: Quat = [q[0] * sign, q[1] * sign, q[2] * sign, q[3] * sign];
      before.set(name, near);
      turns.get(name)!.set(near.map((v) => Math.round(v * 32767)), f * 4);
    }
  }
  const miss = rig.takeMiss();
  // A pose that is only held needs no frames between its first and its last.
  const held = [hips, ...(root !== undefined ? [root] : []), ...turns.values()].every((v) => v.every((x, i) => x === v[i % (v.length / frames)]));
  console.log(`${clip.name.padEnd(16)} ${clip.seconds.toFixed(2)} s, ${held ? 2 : frames} frames${miss.by > 0.004 ? `, ${miss.what} is ${(miss.by * 100).toFixed(1)} cm from where it was set` : ''}`);
  if (held) return { name: clip.name, times: new Float32Array([0, clip.seconds]), hips: hips.slice(0, 6), ...(root !== undefined ? { root: root.slice(0, 6) } : {}), turns: new Map([...turns].map(([bone, v]) => [bone, v.slice(0, 8)])) };
  return { name: clip.name, times, hips, ...(root !== undefined ? { root } : {}), turns };
}

/** A GLB of the bones and the clips: turns as normalized 16-bit numbers, places as floats. `madeBy`: the script that makes it. */
export function clipsGlb(bones: readonly Bone[], clips: readonly Baked[], madeBy: string): Uint8Array {
  const parts: Uint8Array[] = [];
  const views: object[] = [];
  const accessors: object[] = [];
  let at = 0;
  const store = (data: Float32Array | Int16Array, type: string, size: number, extra: object = {}): number => {
    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    views.push({ buffer: 0, byteOffset: at, byteLength: bytes.length });
    parts.push(bytes);
    at += bytes.length;
    return accessors.push({ bufferView: views.length - 1, componentType: data instanceof Int16Array ? 5122 : 5126, count: data.length / size, type, ...(data instanceof Int16Array ? { normalized: true } : {}), ...extra }) - 1;
  };
  const animations = clips.map((clip) => {
    const input = store(clip.times, 'SCALAR', 1, { min: [0], max: [clip.times[clip.times.length - 1]] });
    const samplers: object[] = [];
    const channels: object[] = [];
    const track = (bone: string, path: string, output: number): void => {
      samplers.push({ input, output, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: bones.findIndex((b) => b.name === bone), path } });
    };
    track('hips', 'translation', store(clip.hips, 'VEC3', 3));
    if (clip.root !== undefined) track('root', 'translation', store(clip.root, 'VEC3', 3));
    for (const b of bones) track(b.name, 'rotation', store(clip.turns.get(b.name)!, 'VEC4', 4));
    return { name: clip.name, samplers, channels };
  });
  const bin = new Uint8Array(at);
  let o = 0;
  for (const p of parts) {
    bin.set(p, o);
    o += p.length;
  }
  const json = {
    asset: { version: '2.0', generator: madeBy },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: bones.map((b, i) => {
      const children = bones.flatMap((c, k) => (c.parent === i ? [k] : []));
      return { name: b.name, translation: b.translation, rotation: b.rotation, ...(children.length > 0 ? { children } : {}) };
    }),
    animations,
    buffers: [{ byteLength: bin.length }],
    bufferViews: views,
    accessors,
  };
  return glbBytes(JSON.stringify(json), bin);
}
