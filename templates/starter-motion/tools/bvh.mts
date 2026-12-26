/**
 * A BVH motion capture file as joint positions and rotations in the world,
 * frame by frame: its skeleton (nested joints with offsets and channels) and
 * its table of channel values. Lengths stay in the file's unit.
 */
import { quatMultiply, type Quat } from '@thirdlight/shared';

import { rotate, type Vec3 } from './math.mts';

export interface BvhMotion {
  /** Seconds a frame. */
  readonly frameTime: number;
  readonly frames: number;
  /** A joint's place in the world in each frame. */
  readonly position: ReadonlyMap<string, readonly Vec3[]>;
  /** A joint's turn in the world in each frame. */
  readonly rotation: ReadonlyMap<string, readonly Quat[]>;
}

interface Joint {
  readonly name: string;
  readonly parent: number;
  offset: Vec3;
  channels: string[];
}

const AXIS: Readonly<Record<string, Vec3>> = { X: [1, 0, 0], Y: [0, 1, 0], Z: [0, 0, 1] };

function skeletonOf(lines: readonly string[]): { joints: Joint[]; at: number } {
  const joints: Joint[] = [];
  const open: number[] = [];
  let current = -1;
  for (let at = 0; at < lines.length; at += 1) {
    const [word, ...rest] = lines[at]!.trim().split(/\s+/);
    if (word === 'MOTION') return { joints, at: at + 1 };
    if (word === 'ROOT' || word === 'JOINT' || word === 'End') {
      const parent = open.length > 0 ? open[open.length - 1]! : -1;
      // The end of a chain has no name of its own.
      const name = word === 'End' ? `${joints[parent]!.name}End` : rest[0]!;
      current = joints.push({ name, parent, offset: [0, 0, 0], channels: [] }) - 1;
    } else if (word === '{') open.push(current);
    else if (word === '}') open.pop();
    else if (word === 'OFFSET') joints[current]!.offset = rest.slice(0, 3).map(Number) as Vec3;
    else if (word === 'CHANNELS') joints[current]!.channels = rest.slice(1);
  }
  throw new Error('the BVH file has no MOTION part');
}

export function readBvh(text: string): BvhMotion {
  const lines = text.split(/\r?\n/);
  const { joints, at } = skeletonOf(lines);
  const frames = Number(lines[at]!.split(':')[1]);
  const frameTime = Number(lines[at + 1]!.split(':')[1]);
  const position = new Map(joints.map((j) => [j.name, [] as Vec3[]]));
  const rotation = new Map(joints.map((j) => [j.name, [] as Quat[]]));
  for (let f = 0; f < frames; f += 1) {
    const values = lines[at + 2 + f]!.trim().split(/\s+/).map(Number);
    let next = 0;
    const places: Vec3[] = [];
    const turns: Quat[] = [];
    for (const joint of joints) {
      const t: Vec3 = [...joint.offset];
      let r: Quat = [0, 0, 0, 1];
      for (const channel of joint.channels) {
        const value = values[next++]!;
        const axis = AXIS[channel[0]!]!;
        if (channel.endsWith('position')) t['XYZ'.indexOf(channel[0]!)] = value;
        else {
          const half = (value * Math.PI) / 360;
          r = quatMultiply(r, [axis[0] * Math.sin(half), axis[1] * Math.sin(half), axis[2] * Math.sin(half), Math.cos(half)]);
        }
      }
      const parent = joint.parent;
      const moved = parent < 0 ? t : rotate(turns[parent]!, t);
      places.push(parent < 0 ? moved : [places[parent]![0] + moved[0], places[parent]![1] + moved[1], places[parent]![2] + moved[2]]);
      turns.push(parent < 0 ? r : quatMultiply(turns[parent]!, r));
      position.get(joint.name)!.push(places[places.length - 1]!);
      rotation.get(joint.name)!.push(turns[turns.length - 1]!);
    }
  }
  return { frameTime, frames, position, rotation };
}
