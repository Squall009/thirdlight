/**
 * The motion starter's movement, `setup/assets/Movement.glb`: an actor's captured
 * walks, runs, starts, stops and turns on the starter character's skeleton,
 * as clips a matching state searches. The file holds bones and clips only
 * (an animation file for the character's rig); the path each clip covers is
 * on its `root` bone.
 *
 * The captures are not kept here. They are the "Male 2" set of the Open
 * Motion Project of ACCAD, The Ohio State University (CC BY 3.0), one
 * download: https://accad.osu.edu/research/motion-lab/system-data
 *
 * Run (from the repository root), with the folder its zip was unpacked to:
 *   npx esbuild templates/starter-motion/tools/build-motion.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-starter-motion.mjs \
 *     && node node_modules/.cache/tl-starter-motion.mjs <folder>
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';

import { glbBytes, readGlb, type Quat } from '@thirdlight/shared';

import { readBvh, type BvhMotion } from './bvh.mts';
import type { Vec3 } from './math.mts';
import { Retarget, type Bone, type CharacterClip } from './retarget.mts';

const TEMPLATE = resolve('templates', 'starter-motion');
const CHARACTER = resolve('templates', 'starter', 'assets', 'Character.glb');

/** Each clip's name, its capture, and the part of it that is used (seconds; absent: to its end). */
const CLIPS: readonly { readonly name: string; readonly file: string; readonly from?: number; readonly to?: number }[] = [
  { name: 'Stand', file: 'A1_Stand' },
  { name: 'Walk start', file: 'B1_StandToWalk' },
  { name: 'Walk stop', file: 'B2_WalkToStand' },
  { name: 'Walk', file: 'B3_Walk' },
  { name: 'Walk left 90', file: 'B9_WalkTurnLeft90' },
  { name: 'Walk left 45', file: 'B10_WalkTurnLeft45' },
  { name: 'Walk left 135', file: 'B11_WalkTurnLeft135' },
  { name: 'Walk right 90', file: 'B12_WalkTurnRight90' },
  { name: 'Walk right 135', file: 'B13_WalkTurnRight135' },
  { name: 'Walk right 45', file: 'B14_WalkTurnRight45' },
  { name: 'Walk about', file: 'B15_WalkTurnAround' },
  { name: 'Walk change', file: 'B16_WalkTurnChange' },
  { name: 'Run start', file: 'C1_StandToRun' },
  { name: 'Run stop', file: 'C2_RunToStand' },
  { name: 'Run', file: 'C3_Run' },
  { name: 'Run to walk', file: 'C4_RunToWalk' },
  { name: 'Walk to run', file: 'C5_WalkToRun' },
  { name: 'Run left 90', file: 'C11_RunTurnLeft90' },
  { name: 'Run left 45', file: 'C12_RunTurnLeft45' },
  { name: 'Run left 135', file: 'C13_RunTurnLeft135' },
  { name: 'Run right 90', file: 'C14_RunTurnRight90' },
  { name: 'Run right 45', file: 'C15_RunTurnRight45' },
  { name: 'Run right 135', file: 'C16_RunTurnRight135' },
  { name: 'Run about', file: 'C16_RunTurnAround' },
  { name: 'Run change', file: 'C17_RunChangeDirection' },
];
/** The capture whose first second shows the actor standing still, and those that show how knees and elbows bend. */
const CALM = { file: 'A1_Stand', at: 1 };
const BENDS = ['B3_Walk', 'C3_Run', 'C1_StandToRun', 'B1_StandToWalk'];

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
function movementGlb(bones: readonly Bone[], clips: readonly { name: string; frameTime: number; clip: CharacterClip }[]): Uint8Array {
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
    asset: { version: '2.0', generator: 'templates/starter-motion/tools/build-motion.mts', copyright: 'Motion data: Open Motion Project by ACCAD/The Ohio State University, CC BY 3.0' },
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

function main(): void {
  const folder = process.argv[2];
  if (folder === undefined) throw new Error('name the folder of the captures (the unpacked Male2_bvh.zip)');
  const files = readdirSync(folder, { recursive: true }).map(String);
  const read = (file: string): BvhMotion => {
    const found = files.find((f) => f.endsWith(`Male2_${file}.bvh`));
    if (found === undefined) throw new Error(`no capture Male2_${file}.bvh in ${folder}`);
    return readBvh(readFileSync(join(folder, found), 'utf8'));
  };
  const bones = skeletonOf(CHARACTER);
  const calm = read(CALM.file);
  const retarget = new Retarget(bones, calm, Math.round(CALM.at / calm.frameTime), BENDS.map(read));
  let seconds = 0;
  const clips = CLIPS.map(({ name, file, from, to }) => {
    const motion = read(file);
    const last = motion.frames - 1;
    const clip = retarget.clip(motion, from === undefined ? 0 : Math.round(from / motion.frameTime), to === undefined ? last : Math.min(last, Math.round(to / motion.frameTime)));
    seconds += (clip.frames - 1) * motion.frameTime;
    const end = clip.translations.get('root')![clip.frames - 1]!;
    console.log(`${name.padEnd(16)} ${((clip.frames - 1) * motion.frameTime).toFixed(2)} s, ends at ${end[0].toFixed(2)}, ${end[2].toFixed(2)} m; standing feet slid ${(clip.slid * 100).toFixed(1)} cm/s, ${clip.short} frames with a leg too short`);
    return { name, frameTime: motion.frameTime, clip };
  });
  const glb = movementGlb(bones, clips);
  writeFileSync(join(TEMPLATE, 'setup', 'assets', 'Movement.glb'), glb);
  console.log(`${clips.length} clips, ${seconds.toFixed(1)} s, ${(glb.length / 1024).toFixed(0)} KB`);
}

main();
