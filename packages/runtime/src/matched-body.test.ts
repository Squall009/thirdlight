/** A matching state in the game: a player character steered over the ground, its model under it, and what plays over and beside the state. */
import type { EntityV3, ModelRig } from '@thirdlight/project-model';
import { composeMat4, mat4, mulMat4, type Mat4 } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { AnimatorControllerLike } from './animator';
import { AnimatorSystem } from './animator-system';
import { angleDelta, approach2, turnToward } from './character-moves';
import { ON_FOOT } from './motion-path';
import { RigPoser } from './rig-pose';
import { clipRef, WALKER_CLIPS, walkerClip, walkerRig, type WalkerClip } from './test-walker';
import type { TransformState } from './types';

const HZ = 60;
const DT = 1 / HZ;
/** A clip played on the spot: both legs swung forward (as a jump has them). */
const HOP: WalkerClip = { name: 'Hop', duration: 1, path: () => ({ x: 0, z: 0, yaw: 0 }), stands: [[{ from: -1, to: 9, at: 0 }], [{ from: -1, to: 9, at: 0 }]] };
const RIG: ModelRig = { ...walkerRig(), clips: [...walkerRig().clips, walkerClip(HOP, 'walker')] };
const clips = WALKER_CLIPS.map((c) => clipRef(c, 'walker'));
const hop = { kind: 'clip' as const, clip: clipRef(HOP, 'walker') };

function controller(extra: Partial<AnimatorControllerLike> = {}, match: Record<string, unknown> = {}): AnimatorControllerLike {
  return {
    controllerId: 'walker',
    parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'grounded', type: 'bool', default: true }],
    states: [
      { id: 'move', name: 'Move', motion: { kind: 'match', clips, ...match }, speed: 1, loop: true },
      { id: 'air', name: 'Air', motion: hop, speed: 1, loop: true },
    ],
    transitions: [
      { from: 'move', to: 'air', duration: 0.2, conditions: [{ parameter: 'grounded', op: 'false' }] },
      { from: 'air', to: 'move', duration: 0.2, conditions: [{ parameter: 'grounded', op: 'true' }] },
    ],
    entry: 'move',
    events: [],
    ...extra,
  } as AnimatorControllerLike;
}

interface Setup {
  controller?: AnimatorControllerLike;
  rig?: ModelRig | null;
  /** The model's yaw under the player (radians). */
  turned?: number;
  /** Whether a controller steers the player. */
  steered?: boolean;
}

function game({ controller: c = controller(), rig = RIG, turned = 0, steered = true }: Setup = {}) {
  const player: { position: [number, number, number]; rotation: [number, number, number, number]; scale: [number, number, number] } = { position: [2, 0, 1], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
  const at = { yaw: 0, vx: 0, vz: 0, toX: 0, toZ: 0, turn: 0, grounded: true, carry: [0, 0, 0] as [number, number, number] };
  const poser = rig === null ? null : new RigPoser(rig, 'walker');
  const warnings: string[] = [];
  const worldMatrix = (id: string, out: Mat4): boolean => {
    if (id !== 'player' && id !== 'model') return false;
    const p = composeMat4(mat4(), player.position, player.rotation, player.scale);
    if (id === 'player') out.set(p);
    else mulMat4(out, p, composeMat4(mat4(), [0, 0, 0], [0, Math.sin(turned / 2), 0, Math.cos(turned / 2)], [1, 1, 1]));
    return true;
  };
  const sys = new AnimatorSystem([c], {
    hz: HZ, seed: 7, characterIds: () => (steered ? ['player'] : []), transformOf: (id) => (id === 'player' ? (player as unknown as TransformState) : undefined), grounded: () => at.grounded,
    going: { has: (id) => steered && id === 'player', of: () => ({ steering: { vx: at.vx, vz: at.vz, toX: at.toX, toZ: at.toZ, acceleration: 4, deceleration: 4, turn: at.turn, turnSpeed: 4 }, does: ON_FOOT, carry: at.carry, turned: 0 }) },
    inactive: () => new Set(), stepIndex: () => 0, rigOf: (id) => (id === 'model' ? poser : null), worldMatrix, warn: (m) => warnings.push(m),
  });
  sys.add([
    { id: 'player', name: 'player', components: { transform: { position: [2, 0, 1] } } },
    { id: 'model', name: 'model', parentId: 'player', components: { transform: { position: [0, 0, 0] }, model: { asset: { assetId: 'walker' } }, animator: { controller: 'walker', lookAt: { head: { bone: 'hips', yaw: 40, pitch: 20 }, point: [0, 1, 50], weight: 0 } } } },
  ] as unknown as EntityV3[]);
  /** Go on for a while: `speed` metres a second toward `heading` (null: let go). */
  const go = (seconds: number, speed = 0, heading: number | null = null, each?: () => void): void => {
    for (let i = 0; i < Math.round(seconds * HZ); i += 1) {
      [at.toX, at.toZ] = heading === null ? [0, 0] : [Math.sin(heading) * speed, Math.cos(heading) * speed];
      [at.vx, at.vz] = approach2(at.vx, at.vz, at.toX, at.toZ, 4 * DT);
      if (heading !== null) at.yaw = turnToward(at.yaw, heading, 4 * DT);
      at.turn = heading === null ? 0 : angleDelta(at.yaw, heading);
      player.position = [player.position[0] + at.vx * DT + at.carry[0], 0, player.position[2] + at.vz * DT + at.carry[2]];
      player.rotation = [0, Math.sin(at.yaw / 2), 0, Math.cos(at.yaw / 2)];
      sys.step();
      each?.();
    }
  };
  /** Where a bone is in the world. */
  const bone = (name: string): [number, number, number] => {
    const world = mat4();
    worldMatrix('model', world);
    const m = mulMat4(mat4(), world, poser!.nodeMatrix(poser!.nodeIndex(name), sys.poseOf('model'), mat4()));
    return [m[12]!, m[13]!, m[14]!];
  };
  const facing = (name: string): number => {
    const world = mat4();
    worldMatrix('model', world);
    const m = mulMat4(mat4(), world, poser!.nodeMatrix(poser!.nodeIndex(name), sys.poseOf('model'), mat4()));
    return Math.atan2(m[8]!, m[10]!);
  };
  const pose = () => sys.poseOf('model')!;
  return { sys, at, player, go, bone, facing, pose, warnings, off: (): number => Math.hypot(bone('hips')[0] - player.position[0], bone('hips')[2] - player.position[2]) };
}
const heaviest = (g: ReturnType<typeof game>): string => [...g.pose().clips].sort((a, b) => b.weight - a.weight)[0]!.clip;

describe('a player with a matching state', () => {
  it('stands before the first step, walks and runs with the clips, and stays with its object', () => {
    const g = game();
    expect(heaviest(g)).toBe('Stand');
    expect(g.off()).toBeLessThan(1e-9);
    g.go(1);
    expect(heaviest(g)).toBe('Stand');
    let most = 0;
    const watch = (): void => void (most = Math.max(most, g.off()));
    g.go(4, 1, 0.5, watch);
    expect(heaviest(g)).toBe('Walk');
    expect(g.off()).toBeLessThan(0.05);
    expect(g.facing('hips')).toBeCloseTo(0.5, 1);
    g.go(3, 3, 0.5, watch);
    expect(heaviest(g)).toBe('Run');
    g.go(3, 0, null, watch);
    expect(most).toBeLessThan(0.35);
    expect(g.warnings).toEqual([]);
  });

  it('begins where its first step finds its object, whoever drew it before that', () => {
    const [drawn, unseen] = [game(), game()];
    // The simulation in its worker is drawn before it steps, the one in the page is not.
    expect(drawn.off()).toBeLessThan(1e-9);
    for (const g of [drawn, unseen]) {
      g.player.position[0] += 0.3;
      g.go(DT);
      expect(g.off()).toBeLessThan(1e-9);
      g.go(0.5, 1, 0.5);
    }
    expect(drawn.pose()).toEqual(unseen.pose());
  });

  it('keeps the feet that stand on their spots', () => {
    const g = game();
    g.go(2, 1, 0.5);
    // The slower toe of the two moves less than a centimetre a second, but for the steps in which a foot changes.
    let [fast, n] = [0, 0];
    let last = [g.bone('toe_L'), g.bone('toe_R')];
    g.go(4, 1, 0.5, () => {
      const now = [g.bone('toe_L'), g.bone('toe_R')];
      const least = Math.min(...now.map((p, i) => Math.hypot(p[0] - last[i]![0], p[2] - last[i]![2]))) * HZ;
      last = now;
      n += 1;
      if (least > 0.01) fast += 1;
    });
    expect(fast / n).toBeLessThan(0.15);
  });

  it('goes the way its object faces when the model is turned under it', () => {
    const g = game({ turned: Math.PI });
    g.go(3, 1, 0);
    // It looks backward and walks backward: no clip does, but the body stays, facing as the model does.
    expect(Math.abs(angleDelta(g.facing('hips'), Math.PI))).toBeLessThan(1.1);
    expect(g.off()).toBeLessThan(0.35);
  });

  it('is watched when nothing steers it', () => {
    const g = game({ steered: false });
    g.go(4, 1, 0);
    expect(heaviest(g)).toBe('Walk');
    expect(g.off()).toBeLessThan(0.1);
  });

  it('stands still on what carries it', () => {
    const g = game();
    g.go(0.5);
    const from = g.bone('toe_L');
    g.at.carry = [0.05, 0, 0];
    g.go(1);
    expect(heaviest(g)).toBe('Stand');
    expect(g.bone('toe_L')[0] - from[0]).toBeCloseTo(3, 6);
    expect(g.off()).toBeLessThan(1e-6);
  });

  it('is where it is put: its body and its feet go there at once', () => {
    const g = game();
    g.go(2, 3, 0);
    g.at.vx = 0;
    g.at.vz = 0;
    g.player.position = [90, 0, 90];
    g.go(DT);
    expect(g.off()).toBeLessThan(1e-6);
    expect(Math.abs(g.bone('toe_L')[0] - 90)).toBeLessThan(0.5);
  });
});

describe('beside other states and layers', () => {
  it('fades to a state of its own clip and back: the body stays with its object all the way', () => {
    const g = game();
    g.go(3, 3, 0);
    g.at.grounded = false;
    let most = 0;
    const seen = new Set<string>();
    const watch = (): void => {
      most = Math.max(most, g.off());
      seen.add(g.pose().clips.map((c) => `${c.clip}${c.part === undefined ? '' : '#'}`).join('+'));
    };
    g.go(0.5, 3, 0, watch);
    expect(g.pose().clips.map((c) => c.clip)).toEqual(['Hop']);
    expect(g.pose().placed).toBeUndefined();
    // In the air its own clip has the feet: right under the hips.
    expect(g.bone('toe_L')[2] - g.bone('hips')[2]).toBeCloseTo(0.12, 6);
    g.at.grounded = true;
    g.go(1, 3, 0, watch);
    expect(heaviest(g)).toBe('Run');
    expect(most).toBeLessThan(0.35);
    expect([...seen].some((s) => s.includes('Run#') && s.includes('Hop'))).toBe(true);
  });

  it('leaves the legs to an override layer that has them, and its root bone to one that has that', () => {
    const legs = ['thigh_L', 'shin_L', 'foot_L', 'thigh_R', 'shin_R', 'foot_R'];
    const layer = (mask: string[]) => ({ layers: [{ name: 'Over', blend: 'override' as const, weight: 1, mask, states: [{ id: 'hop', name: 'Hop', motion: hop, speed: 1, loop: true }], transitions: [], entry: 'hop' }] });
    const legged = game({ controller: controller(layer(legs)) });
    legged.go(3, 1, 0);
    expect(legged.pose().placed!.map((p) => p.node)).toEqual(['root']);
    expect(legged.bone('toe_L')[2] - legged.bone('hips')[2]).toBeCloseTo(0.12, 6);
    const rooted = game({ controller: controller(layer(['root'])) });
    rooted.go(3, 1, 0);
    expect(rooted.off()).toBeLessThan(1e-9);
  });

  it('turns its head after the body is in its place', () => {
    const g = game();
    g.sys.control.of('model')!.setLookWeight(1);
    g.player.position = [2, 0, 1];
    g.go(3, 1, 0.5);
    // The hips (this rig's head) look at the point 50 m ahead, not where the walk faces.
    const [x, , z] = g.bone('hips');
    expect(g.facing('hips')).toBeCloseTo(Math.atan2(-x, 50 - z), 1);
  });
});

describe('when there is nothing to match', () => {
  const said = (g: ReturnType<typeof game>): string => {
    g.go(1, 1, 0);
    expect(g.pose().clips.map((c) => c.clip)).toEqual(['Stand']);
    expect(g.pose().placed).toBeUndefined();
    expect(g.warnings).toHaveLength(1);
    return g.warnings[0]!;
  };

  it('shows the first clip and says why once: no rig, no such feet, clips that go nowhere', () => {
    expect(said(game({ rig: null }))).toMatch(/rig is not in the build/);
    expect(said(game({ controller: controller({}, { feet: ['paw_L', 'paw_R'] }) }))).toMatch(/no bone "paw_L"/);
    const inPlace = WALKER_CLIPS.map((c): WalkerClip => ({ ...c, path: () => ({ x: 0, z: 0, yaw: 0 }), stands: HOP.stands }));
    expect(said(game({ rig: walkerRig(inPlace) }))).toMatch(/none of its clips goes anywhere/);
  });
});

describe('saves', () => {
  it('keep the state and no frame of it: a restored player goes on from where it stands', () => {
    const g = game();
    g.go(2, 1, 0);
    g.at.grounded = false;
    g.go(0.05, 1, 0);
    const save = JSON.parse(JSON.stringify(g.sys.saveState())) as ReturnType<typeof g.sys.saveState>;
    // Which frame it matched is looked for again.
    expect(JSON.stringify(save)).not.toContain('Walk');
    expect(g.sys.checkState(save)).toBeNull();
    const other = game();
    other.player.position = [...g.player.position];
    other.sys.restoreState(save);
    // In the middle of the same crossfade.
    expect(other.pose().clips.map((c) => c.clip)).toEqual(['Stand', 'Hop']);
    expect(other.pose().clips[1]!.weight).toBeCloseTo(g.pose().clips.find((c) => c.clip === 'Hop')!.weight, 9);
    expect(other.off()).toBeLessThan(1e-6);
    other.go(0.5, 1, 0);
    expect(other.off()).toBeLessThan(0.35);
    expect(heaviest(other)).toMatch(/Walk|Start/);
  });
});

describe('two runs', () => {
  it('are the same', () => {
    const run = (): string => {
      const g = game();
      const out: unknown[] = [];
      g.go(1, 1, 1);
      g.go(1, 3, -1);
      g.go(0.5);
      out.push(g.pose());
      return JSON.stringify(out);
    };
    expect(run()).toBe(run());
  });
});
