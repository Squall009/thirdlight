/**
 * Matching states far from everybody who plays: their body, too, is moved a
 * few times a second, and goes on in between as anybody's does.
 */
import type { EntityV3 } from '@thirdlight/project-model';
import { composeMat4, mat4, mulMat4, type Mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from './animator';
import { AnimatorSystem } from './animator-system';
import { approach2, turnToward } from './character-moves';
import { NearPlayers } from './near-players';
import { poseAhead } from './pose-ahead';
import { RigPoser } from './rig-pose';
import { clipRef, WALKER_CLIPS, walkerClip, walkerRig, type WalkerClip } from './test-walker';

const HZ = 120;
const DT = 1 / HZ;
/** A clip played on the spot: both legs swung forward (as a jump has them). */
const HOP: WalkerClip = { name: 'Hop', duration: 1, path: () => ({ x: 0, z: 0, yaw: 0 }), stands: [[{ from: -1, to: 9, at: 0 }], [{ from: -1, to: 9, at: 0 }]] };
const RIG = { ...walkerRig(), clips: [...walkerRig().clips, walkerClip(HOP, 'walker')] };
const WALKER: AnimatorControllerLike = {
  controllerId: 'walker',
  parameters: [{ name: 'hops', type: 'bool', default: false }],
  states: [
    { id: 'move', name: 'Move', motion: { kind: 'match', clips: WALKER_CLIPS.map((c) => clipRef(c, 'walker')) }, speed: 1, loop: true },
    { id: 'hop', name: 'Hop', motion: { kind: 'clip', clip: clipRef(HOP, 'walker') }, speed: 1, loop: true },
  ],
  transitions: [
    { from: 'move', to: 'hop', duration: 0.2, conditions: [{ parameter: 'hops', op: 'true' }] },
    { from: 'hop', to: 'move', duration: 0.2, conditions: [{ parameter: 'hops', op: 'false' }] },
  ],
  entry: 'move',
  events: [],
} as unknown as AnimatorControllerLike;
const BONES = ['hips', 'foot_L', 'foot_R', 'toe_L', 'toe_R'];
type Vec3 = readonly [number, number, number];

/** Somebody ten metres from the player and somebody a kilometre away, who go the same way, and a crowd out there. */
function level() {
  const poser = new RigPoser(RIG, 'walker');
  const nearby = new NearPlayers(60, HZ, (add) => add(0, 0));
  const ids = ['near', 'far', ...Array.from({ length: 58 }, (_, i) => `crowd${i}`)];
  const one = { x: 0, z: 0, yaw: 0, vx: 0, vz: 0 };
  const placed = (id: string, out: Mat4): void => {
    const away = id === 'near' ? 10 : 1000 + ids.indexOf(id);
    composeMat4(out, [away + one.x, 0, one.z], [0, Math.sin(one.yaw / 2), 0, Math.cos(one.yaw / 2)], [1, 1, 1]);
  };
  let index = 0;
  const system = new AnimatorSystem([WALKER], {
    hz: HZ, seed: 7, nearby, characterIds: () => [], transformOf: () => undefined, grounded: () => true, inactive: () => new Set(), stepIndex: () => index, rigOf: () => poser,
    worldMatrix: (id, out) => (placed(id, out), true), warn: (m) => { throw new Error(m); },
  });
  system.add(ids.map((id) => ({ id, name: id, components: { transform: { position: [0, 0, 0] }, model: { asset: { assetId: 'walker' } }, animator: { controller: 'walker' } } })) as unknown as EntityV3[]);
  /** Where the bones show from the object's place on the ground, as the page plays them on. */
  const bones = (id: string): Vec3[] => {
    const pose = system.poseOf(id)!;
    const shown = poseAhead(pose, system.poseAge(pose));
    const world = mat4();
    placed(id, world);
    return BONES.map((name) => {
      const m = mulMat4(mat4(), world, poser.nodeMatrix(poser.nodeIndex(name), shown, mat4()));
      return [m[12]! - (id === 'near' ? 10 : 1000 + ids.indexOf(id)), m[13]!, m[14]!];
    });
  };
  const go = (seconds: number, speed: number, heading: number, each: () => void): void => {
    for (let i = 0; i < seconds * HZ; i += 1) {
      [one.vx, one.vz] = approach2(one.vx, one.vz, Math.sin(heading) * speed, Math.cos(heading) * speed, 4 * DT);
      if (speed > 0) one.yaw = turnToward(one.yaw, heading, 4 * DT);
      one.x += one.vx * DT;
      one.z += one.vz * DT;
      nearby.step();
      index += 1;
      system.step();
      each();
    }
  };
  return { system, one, go, bones };
}

/** What is seen of somebody who goes about. */
class Seen {
  /** m/s: the fastest any bone goes. */
  fastest = 0;
  /** m: the farthest the hips are from where the object is, and how high the feet are lifted. */
  off = 0;
  lifted = 0;
  /** s: how long each clip showed most. */
  readonly clips = new Map<string, number>();
  private last: readonly Vec3[] | null = null;

  constructor(private readonly l: ReturnType<typeof level>, private readonly id: string) {}

  look(): void {
    const now = this.l.bones(this.id);
    now.forEach((b, i) => {
      const was = this.last?.[i] ?? b;
      this.fastest = Math.max(this.fastest, Math.hypot(b[0] - was[0], b[1] - was[1], b[2] - was[2]) * HZ);
    });
    this.last = now;
    const [hips, left, right] = now as [Vec3, Vec3, Vec3];
    this.off = Math.max(this.off, Math.hypot(hips[0] - this.l.one.x, hips[2] - this.l.one.z));
    this.lifted = Math.max(this.lifted, left[1], right[1]);
    for (const c of this.l.system.poseOf(this.id)!.clips) if ((c.becomes ?? c.weight) > 0.5) this.clips.set(c.clip, (this.clips.get(c.clip) ?? 0) + DT);
  }
}

describe('somebody with a matching state far from everybody who plays', () => {
  it('goes about as somebody near does: the same clips, over the object, and no bone jumps', () => {
    const l = level();
    const [near, far] = [new Seen(l, 'near'), new Seen(l, 'far')];
    const go = (seconds: number, speed: number, heading: number): void => l.go(seconds, speed, heading, () => [near, far].forEach((s) => s.look()));
    go(1, 0, 0);
    go(3, 1, 0.5);
    go(2, 3, 0.5);
    go(2, 1, 2);
    go(2, 0, 2);
    // A foot that swings while they run is the fastest there is.
    expect(near.fastest).toBeGreaterThan(5);
    expect(far.fastest).toBeLessThan(near.fastest * 1.15);
    expect(far.off).toBeLessThan(0.3);
    expect(far.lifted).toBeCloseTo(near.lifted, 1);
    for (const clip of ['Stand', 'Walk', 'Run', 'Stop']) expect(far.clips.get(clip) ?? 0, clip).toBeGreaterThan(0.5 * near.clips.get(clip)!);
  });

  it('is not sent across the ground by its clips while another state takes over from them, and back', () => {
    const l = level();
    const [near, far] = [new Seen(l, 'near'), new Seen(l, 'far')];
    const look = (): void => [near, far].forEach((s) => s.look());
    l.go(2, 1, 0, look);
    for (const hops of [true, false, true]) {
      for (const id of ['near', 'far']) l.system.control.of(id)!.set('hops', hops);
      l.go(1.1, 1, 0, look);
      expect(l.system.poseOf('far')!.state).toBe(hops ? 'Hop' : 'Move');
    }
    // The hop is made on the spot: nothing but its legs shows then, and no bone is put in its place any more.
    expect(l.system.poseOf('far')!.placed).toBeUndefined();
    expect(far.off).toBeLessThan(0.3);
    expect(far.fastest).toBeLessThan(near.fastest * 1.15);
  });

  it('says where the bone that carries its clips goes until the next turn, and is told to the page only then', () => {
    const l = level();
    l.go(1, 1, 0, () => undefined);
    let said = 0;
    let last = l.system.poseOf('far');
    l.go(2, 1, 0, () => {
      const now = l.system.poseOf('far');
      if (now !== last) said += 1;
      last = now;
      expect(now!.placed).toHaveLength(1);
      expect(now!.placed![0]).toMatchObject({ node: 'root', then: { in: 0.25 } });
    });
    expect(said).toBeGreaterThan(5);
    expect(said).toBeLessThan(10);
  });
});
