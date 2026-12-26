/**
 * Recorded people on the starter character's skeleton, as clips a matching
 * state searches (`takes.mts`): `setup/assets/Movement.glb`, who walk, run,
 * stop, turn, go sideways and jump, and `Pushes.glb`, who are pushed. The files
 * hold bones and clips only (animation files for the character's rig); the
 * path each clip covers is on its `root` bone. The climbing and the street
 * starter link to them.
 *
 * The recordings are not kept here: `captures.mts` says where they are from.
 *
 * Run (from the repository root), with the folder they were unpacked to:
 *   npx esbuild templates/starter-motion/tools/build-motion.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-starter-motion.mjs \
 *     && node node_modules/.cache/tl-starter-motion.mjs <folder>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';

import { glbBytes, readGlb, type Quat } from '@thirdlight/shared';

import { aroundPush, Captures, CREDIT, mirrored } from './captures.mts';
import type { BvhMotion } from './bvh.mts';
import type { Vec3 } from './math.mts';
import { Retarget, type Bone, type CharacterClip } from './retarget.mts';
import { CALM, MOVEMENT, PUSHES, type Take } from './takes.mts';

const TEMPLATE = resolve('templates', 'starter-motion');
const CHARACTER = resolve('templates', 'starter', 'assets', 'Character.glb');

/** The skeleton's bones from the character's file, from its `root` bone on. */
function skeletonOf(path: string): Bone[] {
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

/** A GLB of the bones and the clips: rotations as normalized 16-bit numbers, places as floats. */
function movementGlb(bones: readonly Bone[], clips: readonly { name: string; frameTime: number; clip: CharacterClip }[], copyright: string): Uint8Array {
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
  const animations = clips.map(({ name, frameTime, clip }) => {
    const times = Float32Array.from({ length: clip.frames }, (_, f) => f * frameTime);
    const input = store(times, 'SCALAR', 1, { min: [0], max: [times[times.length - 1]] });
    const samplers: object[] = [];
    const channels: object[] = [];
    const track = (bone: string, path: string, output: number): void => {
      samplers.push({ input, output, interpolation: 'LINEAR' });
      channels.push({ sampler: samplers.length - 1, target: { node: bones.findIndex((b) => b.name === bone), path } });
    };
    for (const [bone, places] of clip.translations) track(bone, 'translation', store(Float32Array.from(places.flat()), 'VEC3', 3));
    for (const { name: bone } of bones) track(bone, 'rotation', store(Int16Array.from(clip.rotations.get(bone)!.flat(), (v) => Math.round(v * 32767)), 'VEC4', 4));
    return { name, samplers, channels };
  });
  const bin = new Uint8Array(at);
  let o = 0;
  for (const p of parts) {
    bin.set(p, o);
    o += p.length;
  }
  const json = {
    asset: { version: '2.0', generator: 'templates/starter-motion/tools/build-motion.mts', copyright },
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

/** Half the width of the smoothing of a push's path (seconds): it sets in at once. */
const PUSH_PATH = 0.12;

function main(): void {
  const folder = process.argv[2];
  if (folder === undefined) throw new Error('name the folder the captures were unpacked to');
  const captures = new Captures(folder);
  const bones = skeletonOf(CHARACTER);
  const read = ({ source, mirror }: Pick<Take, 'source' | 'mirror'>, file: string): BvhMotion => (mirror === true ? mirrored(captures.of(source, file)) : captures.of(source, file));
  const actors = new Map<string, Retarget>();
  const actorOf = (take: Take): Retarget => {
    const key = `${take.source} ${take.mirror === true}`;
    let actor = actors.get(key);
    if (actor === undefined) {
      const { file, at, bends } = CALM[take.source];
      const calm = read(take, file);
      actors.set(key, (actor = new Retarget(bones, calm, Math.round(at / calm.frameTime), bends.map((b) => read(take, b)))));
    }
    return actor;
  };
  for (const [file, takes] of [['Movement.glb', MOVEMENT], ['Pushes.glb', PUSHES]] as const) {
    let seconds = 0;
    const clips = takes.map((take) => {
      const { name, source, from, to } = take;
      const motion = read(take, take.file);
      const last = motion.frames - 1;
      const frame = (time: number): number => Math.min(last, Math.max(0, Math.round(time / motion.frameTime)));
      const [first, end] = source === 'pushes' ? aroundPush(motion) : [frame(from ?? 0), frame(to ?? Infinity)];
      const clip = actorOf(take).clip(motion, first, end, source === 'pushes' ? PUSH_PATH : undefined);
      const long = (clip.frames - 1) * motion.frameTime;
      seconds += long;
      const way = clip.translations.get('root')![clip.frames - 1]!;
      console.log(`${name.padEnd(28)} ${long.toFixed(2)} s, ends at ${way[0].toFixed(2)}, ${way[2].toFixed(2)} m; standing feet slid ${(clip.slid * 100).toFixed(1)} cm/s, ${clip.short} frames with a leg too short`);
      return { name, frameTime: motion.frameTime, clip };
    });
    const glb = movementGlb(bones, clips, [...new Set(takes.map(({ source }) => CREDIT[source]))].join('; '));
    writeFileSync(join(TEMPLATE, 'setup', 'assets', file), glb);
    console.log(`${file}: ${clips.length} clips, ${seconds.toFixed(1)} s, ${(glb.length / 1024).toFixed(0)} KB`);
  }
}

main();
