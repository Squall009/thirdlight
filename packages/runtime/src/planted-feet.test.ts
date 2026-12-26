/** Feet that stand hold their spot while the object goes on; the leg reaches it, and lets go in time. */
import { mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorPose } from './animator';
import { PlantedFeet, type Stand } from './planted-feet';
import { RigPoser } from './rig-pose';
import { WALKER_NODES, walkerRig } from './test-walker';

const DT = 1 / 60;
const POSER = new RigPoser(walkerRig(), 'walker');
/** The walker standing with its knees a little bent. */
const STANDING: AnimatorPose = { state: 'Stand', clips: [{ assetId: 'walker', clip: 'Stand', time: 0, weight: 1 }] };
const FACING = 0.7;

/** Where a node is in the world. */
function place(node: string, pose: AnimatorPose, at: Stand): [number, number, number] {
  const m = POSER.nodeMatrix(POSER.nodeIndex(node), pose, mat4());
  const [c, s] = [Math.cos(at.yaw), Math.sin(at.yaw)];
  return [at.x + (m[12]! * c + m[14]! * s) * at.scale, m[13]! * at.scale, at.z + (m[14]! * c - m[12]! * s) * at.scale];
}
const planted = (): PlantedFeet => PlantedFeet.of(POSER, ['foot_L', 'foot_R'])!;
const bones = (pose: AnimatorPose, placed: AnimatorPose['placed']): AnimatorPose => ({ ...pose, placed });
/** The body slides on by a centimetre a step. */
const slid = (i: number, scale = 1): Stand => ({ x: 3 + 0.01 * i, z: -2, yaw: FACING, scale });
/** A step on: how far each ball is drawn beside and over where the clip has it. */
const off = (feet: PlantedFeet, at: Stand, down: readonly [boolean, boolean], rests = false): { beside: number; over: number }[] => {
  const pose = bones(STANDING, feet.step(STANDING, at, down, DT, rests));
  return ['toe_L', 'toe_R'].map((toe) => {
    const [a, b] = [place(toe, pose, at), place(toe, STANDING, at)];
    return { beside: Math.hypot(a[0] - b[0], a[2] - b[2]), over: a[1] - b[1] };
  });
};
/** Feet that stand while the body goes on by so many centimetres, and then stops. */
const behind = (centimetres: number): PlantedFeet => {
  const feet = planted();
  for (let i = 0; i <= centimetres + 10; i += 1) feet.step(STANDING, slid(Math.min(i, centimetres)), [true, true], DT);
  return feet;
};

describe('feet that stand', () => {
  it('stay on their spot while the body goes on, at their height and turned as animated', () => {
    for (const scale of [1, 1.6]) {
      const feet = planted();
      const start = place('toe_L', STANDING, slid(0, scale));
      for (let i = 0; i <= 12; i += 1) {
        const at = slid(i, scale);
        const pose = bones(STANDING, feet.step(STANDING, at, [true, false], DT));
        const [x, y, z] = place('toe_L', pose, at);
        expect(Math.hypot(x - start[0], z - start[2]), `after ${i} steps`).toBeLessThan(1e-6);
        expect(y).toBeCloseTo(start[1], 6);
        // The other foot goes along with the body, and the held one keeps its rotation.
        expect(place('toe_R', pose, at)[0]).toBeCloseTo(place('toe_R', STANDING, at)[0], 9);
        const [a, b] = [pose, STANDING].map((p) => POSER.nodeMatrix(POSER.nodeIndex('foot_L'), p, mat4()));
        for (const k of [0, 1, 2, 8, 9, 10]) expect(a![k]).toBeCloseTo(b![k]!, 6);
      }
    }
  });

  it('bend the knee to the side it bends already, and keep the bones their length', () => {
    const feet = planted();
    let pose = STANDING;
    for (let i = 0; i <= 12; i += 1) pose = bones(STANDING, feet.step(STANDING, slid(i), [true, false], DT));
    const at = slid(12);
    const [hip, knee, ankle] = ['thigh_L', 'shin_L', 'foot_L'].map((n) => place(n, pose, at));
    const apart = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
    expect(apart(hip!, knee!)).toBeCloseTo(0.45, 6);
    expect(apart(knee!, ankle!)).toBeCloseTo(0.45, 6);
    // The knee is in front of the line from the hip to the ankle.
    const k = (hip![1] - knee![1]) / (hip![1] - ankle![1]);
    const [dx, dz] = [knee![0] - (hip![0] + (ankle![0] - hip![0]) * k), knee![2] - (hip![2] + (ankle![2] - hip![2]) * k)];
    expect(dx * Math.sin(FACING) + dz * Math.cos(FACING)).toBeGreaterThan(0.01);
  });

  it('let go once the animation lifts them: the leg goes back to it within a few steps', () => {
    const feet = planted();
    for (let i = 0; i <= 10; i += 1) feet.step(STANDING, slid(i), [true, true], DT);
    const at = slid(10);
    const off: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const pose = bones(STANDING, feet.step(STANDING, at, [false, false], DT));
      off.push(Math.abs(place('toe_L', pose, at)[0] - place('toe_L', STANDING, at)[0]));
    }
    expect(off[0]).toBeGreaterThan(0.05);
    for (let i = 1; i < off.length; i += 1) expect(off[i]).toBeLessThanOrEqual(off[i - 1]!);
    expect(off[15]).toBeLessThan(0.01);
    expect(feet.step(STANDING, at, [false, false], DT)).toEqual([]);
  });

  it('set off from rest when they are let go: the leg does not jump after the body', () => {
    const feet = behind(10);
    let [last, went] = [0.1, 0];
    for (let i = 0; i < 30; i += 1) {
      const { beside } = off(feet, slid(10), [false, false])[0]!;
      // No faster in one step than two thirds of a metre a second more.
      expect(Math.abs(last - beside - went), `after ${i} steps`).toBeLessThan(0.011);
      [last, went] = [beside, last - beside];
    }
    expect(last).toBeLessThan(1e-4);
  });

  it('are put in their places one after the other when the character has come to rest', () => {
    const feet = behind(12);
    expect(off(feet, slid(12), [true, true]).map((f) => f.beside > 0.11)).toEqual([true, true]);
    const highest = [0, 0];
    for (let i = 0; i < 60; i += 1) {
      const now = off(feet, slid(12), [true, true], true);
      expect(now.filter((f) => f.over > 1e-6).length, `after ${i} steps`).toBeLessThanOrEqual(1);
      now.forEach((f, side) => (highest[side] = Math.max(highest[side]!, f.over)));
    }
    for (const h of highest) expect(h).toBeGreaterThan(0.03);
    for (const f of off(feet, slid(12), [true, true], true)) expect(f.beside).toBeLessThan(1e-6);
    // One that stands a little off stays where it is.
    const near = behind(5);
    for (let i = 0; i < 60; i += 1) for (const f of off(near, slid(5), [true, true], true)) expect(f).toMatchObject({ beside: expect.closeTo(0.05, 6), over: expect.closeTo(0, 6) });
  });

  it('let go of a spot no leg could hold, go along with the ground, and forget it when put elsewhere', () => {
    const feet = planted();
    feet.step(STANDING, slid(0), [true, true], DT);
    const far = { ...slid(0), x: 3.5 };
    for (let i = 0; i < 20; i += 1) feet.step(STANDING, far, [i === 0, false], DT);
    expect(place('toe_L', bones(STANDING, feet.step(STANDING, far, [false, false], DT)), far)[0]).toBeCloseTo(place('toe_L', STANDING, far)[0], 1);

    const carried = planted();
    carried.step(STANDING, slid(0), [true, true], DT);
    carried.carry(0.1, 0);
    expect(place('toe_L', bones(STANDING, carried.step(STANDING, slid(10), [true, true], DT)), slid(10))[0]).toBeCloseTo(place('toe_L', STANDING, slid(10))[0], 9);
    carried.reset();
    expect(carried.step(STANDING, slid(30), [true, true], DT)).toEqual([]);
  });

  it('need a thigh and a shin above them', () => {
    const rig = { nodes: WALKER_NODES.filter((n) => n.name === 'root' || n.name === 'hips').concat({ name: 'foot_L', parent: 1, t: [0.1, -0.9, 0], r: [0, 0, 0, 1], s: [1, 1, 1] }), clips: [] };
    expect(PlantedFeet.of(new RigPoser(rig, 'walker'), ['foot_L', 'foot_L'])).toBeNull();
    expect(PlantedFeet.of(POSER, ['foot_L', 'nothing'])).toBeNull();
  });
});
