/**
 * Sockets in the simulation — the rig poser (three.js's
 * sampling and mixing rules), the socket pose maths (target world · node ·
 * offset, written relative to the entity's parent), attach/detach rules, and
 * the animator's per-instance playback speed and morph weights.
 */
import { describe, expect, it, vi } from 'vitest';

import { packRigChannels, type ModelRig, type ModelRigChannel } from '@thirdlight/project-model';

import { AnimatorMachine, type AnimatorControllerLike, type AnimatorPose } from './animator';
import { decomposeMat4, mat4 } from '@thirdlight/shared';
import { poseAhead } from './pose-ahead';
import { RigPoser, sampleChannel } from './rig-pose';
import { SocketSystem, type SocketHost } from './sockets';
import type { TransformState } from './types';

const qy = (deg: number): [number, number, number, number] => {
  const h = (deg * Math.PI) / 360;
  return [0, Math.sin(h), 0, Math.cos(h)];
};

/** base → arm (+0.5 y) → hand (+0.5 z); `slide` moves the arm 0 → 4 m along x over 4 s; `spin` turns it 0 → 180° about y over 2 s. */
const RIG: ModelRig = {
  nodes: [
    { name: 'base', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    { name: 'arm', parent: 0, t: [0, 0.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    { name: 'hand', parent: 1, t: [0, 0, 0.5], r: [0, 0, 0, 1], s: [1, 1, 1] },
  ],
  clips: [
    { assetId: 'model-a', name: 'slide', duration: 4, ...packRigChannels([{ node: 'arm', path: 'translation', interpolation: 'LINEAR', times: [0, 4], values: [0, 0.5, 0, 4, 0.5, 0] }]) },
    { assetId: 'model-a', name: 'spin', duration: 2, ...packRigChannels([{ node: 'arm', path: 'rotation', interpolation: 'LINEAR', times: [0, 1, 2], values: [...qy(0), ...qy(90), ...qy(180)] }]) },
  ],
};

const pose = (clips: { clip: string; time: number; weight: number }[], layers?: AnimatorPose['layers']): AnimatorPose => ({ state: 's', clips: clips.map((c) => ({ assetId: 'model-a', ...c })), ...(layers !== undefined ? { layers } : {}) });

function nodeAt(poser: RigPoser, name: string, p: AnimatorPose | null): { t: number[]; r: number[]; s: number[] } {
  const m = poser.nodeMatrix(poser.nodeIndex(name), p, mat4());
  const t = [0, 0, 0];
  const r = [0, 0, 0, 1];
  const s = [1, 1, 1];
  decomposeMat4(m, t, r, s);
  return { t, r, s };
}

describe('the rig poser', () => {
  it('samples like three.js: linear, step, cubic spline, and holds the ends', () => {
    const out = [0, 0, 0, 0];
    const f = (c: Omit<ModelRigChannel, 'times' | 'values'> & { times: number[]; values: number[] }): ModelRigChannel => ({ ...c, times: new Float32Array(c.times), values: new Float32Array(c.values) });
    const lin = f({ node: 'a', path: 'translation' as const, interpolation: 'LINEAR' as const, times: [1, 3], values: [0, 0, 0, 2, 4, 6] });
    sampleChannel(lin, 0, out);
    expect(out.slice(0, 3)).toEqual([0, 0, 0]);
    sampleChannel(lin, 2, out);
    expect(out.slice(0, 3)).toEqual([1, 2, 3]);
    sampleChannel(lin, 9, out);
    expect(out.slice(0, 3)).toEqual([2, 4, 6]);
    sampleChannel({ ...lin, interpolation: 'STEP' }, 2.9, out);
    expect(out.slice(0, 3)).toEqual([0, 0, 0]);
    // Hermite with zero tangents: smoothstep between the values.
    const cubic = f({ node: 'a', path: 'scale' as const, interpolation: 'CUBICSPLINE' as const, times: [0, 1], values: [0, 0, 0, 1, 1, 1, 0, 0, 0, 0, 0, 0, 3, 3, 3, 0, 0, 0] });
    sampleChannel(cubic, 0.5, out);
    expect(out[0]).toBeCloseTo(2, 12);
    const rot = f({ node: 'a', path: 'rotation' as const, interpolation: 'LINEAR' as const, times: [0, 1], values: [...qy(0), ...qy(90)] });
    sampleChannel(rot, 0.5, out);
    expect(out[1]).toBeCloseTo(Math.sin(Math.PI / 8), 6);
  });

  it('poses a node from its clip, mixes weights and the rest pose, and follows layer masks', () => {
    const poser = new RigPoser(RIG, 'model-a');
    expect(poser.nodeIndex('hand')).toBe(2);
    expect(poser.nodeIndex('nope')).toBe(-1);
    expect(nodeAt(poser, 'hand', null).t).toEqual([0, 0.5, 0.5]);
    const slid = nodeAt(poser, 'hand', pose([{ clip: 'slide', time: 1.5, weight: 1 }]));
    expect(slid.t[0]).toBeCloseTo(1.5, 12);
    expect(slid.t[2]).toBeCloseTo(0.5, 12);
    // Weight 0.5: the other half is the rest pose (three.js PropertyMixer).
    expect(nodeAt(poser, 'hand', pose([{ clip: 'slide', time: 2, weight: 0.5 }])).t[0]).toBeCloseTo(1, 12);
    // A quarter turn about y carries the hand from +z to +x.
    const spun = nodeAt(poser, 'hand', pose([{ clip: 'spin', time: 1, weight: 1 }]));
    expect(spun.t[0]).toBeCloseTo(0.5, 6);
    expect(spun.t[2]).toBeCloseTo(0, 6);
    // A crossfade of the same clip into itself is one contribution timed by the heavier part.
    expect(nodeAt(poser, 'hand', pose([{ clip: 'slide', time: 1, weight: 0.3 }, { clip: 'slide', time: 3, weight: 0.7 }])).t[0]).toBeCloseTo(3, 12);
    // An override layer on `arm` at full weight replaces the base clip there; one masked elsewhere does not.
    const layer = (mask: string[]) => [{ name: 'L', mask, weight: 1, state: 'x', clips: [{ assetId: 'model-a', clip: 'slide', time: 4, weight: 1 }] }];
    expect(nodeAt(poser, 'hand', pose([{ clip: 'slide', time: 1, weight: 1 }], layer(['arm']))).t[0]).toBeCloseTo(4, 12);
    expect(nodeAt(poser, 'hand', pose([{ clip: 'slide', time: 1, weight: 1 }], layer(['base']))).t[0]).toBeCloseTo(1, 12);
  });

  it('plays the clips of another model on the bones that have the same names', () => {
    // The same arm on another trunk, with something else at its end.
    const other: ModelRig = {
      nodes: [
        { name: 'trunk', parent: -1, t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        { name: 'arm', parent: 0, t: [0, 0.2, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        { name: 'claw', parent: 1, t: [0, 0, 1], r: [0, 0, 0, 1], s: [1, 1, 1] },
      ],
      clips: [],
    };
    const asked: string[] = [];
    const poser = new RigPoser(other, 'model-b', (asset) => (asked.push(asset), asset === 'model-a' ? RIG.clips : []));
    expect(nodeAt(poser, 'claw', pose([{ clip: 'slide', time: 2, weight: 1 }])).t).toEqual([2, 1.5, 1]);
    expect(nodeAt(poser, 'claw', pose([{ clip: 'spin', time: 1, weight: 1 }])).t).toEqual([1, 1.2, 0].map((v) => expect.closeTo(v, 6)));
    expect(poser.channelsOf('model-a', 'slide')?.filter((c) => c !== undefined)).toHaveLength(1);
    // A file nobody has leaves it at rest, and is asked for once.
    for (let i = 0; i < 2; i += 1) expect(nodeAt(poser, 'claw', { state: 's', clips: [{ assetId: 'model-c', clip: 'slide', time: 2 + i, weight: 1 }] }).t).toEqual([0, 1.2, 1]);
    expect(asked).toEqual(['model-a', 'model-c']);
  });

  it('places a node the same whichever others of a pose were asked for before it, and in which pose', () => {
    const [spun, slid] = [pose([{ clip: 'spin', time: 0.7, weight: 1 }]), pose([{ clip: 'slide', time: 3, weight: 0.5 }])];
    const looks: AnimatorPose = { ...slid, look: { yaw: 40, pitch: 0, bones: [{ node: 'arm', rotation: qy(40) }] } };
    const asked = new RigPoser(RIG, 'model-a');
    for (const p of [spun, slid, looks, null, spun, slid, null]) for (const name of ['base', 'hand', 'arm', 'hand']) {
      expect(nodeAt(asked, name, p), name).toEqual(nodeAt(new RigPoser(RIG, 'model-a'), name, p));
    }
  });

  it('mixes a clip that plays at two times at once, each part on its own', () => {
    const poser = new RigPoser(RIG, 'model-a');
    const parts = (list: { time: number; weight: number; part?: number }[]): AnimatorPose => ({ state: 's', clips: list.map((c) => ({ assetId: 'model-a', clip: 'slide', ...c })) });
    expect(nodeAt(poser, 'hand', parts([{ time: 1, weight: 0.25, part: 1 }, { time: 3, weight: 0.75, part: 2 }])).t[0]).toBeCloseTo(2.5, 12);
    // Beside the same clip of a state that plays it as one.
    expect(nodeAt(poser, 'hand', parts([{ time: 0, weight: 0.5 }, { time: 4, weight: 0.5, part: 1 }])).t[0]).toBeCloseTo(2, 12);
  });

  it('puts the bones a pose places where it says, after the clips, and turns the look-at on top', () => {
    const poser = new RigPoser(RIG, 'model-a');
    const played = pose([{ clip: 'slide', time: 4, weight: 1 }]);
    const turned = nodeAt(poser, 'hand', { ...played, placed: [{ node: 'arm', rotation: qy(90) }] });
    // The clip's place, the placed turn: the hand is half a metre along +x from it.
    expect(turned.t).toEqual([expect.closeTo(4.5, 9), expect.closeTo(0.5, 9), expect.closeTo(0, 9)]);
    const moved = nodeAt(poser, 'hand', { ...played, placed: [{ node: 'arm', translation: [1, 2, 3], rotation: qy(0) }] });
    expect(moved.t).toEqual([1, 2, 3.5].map((v) => expect.closeTo(v, 9)));
    const looking = nodeAt(poser, 'hand', { ...played, placed: [{ node: 'arm', translation: [1, 2, 3], rotation: qy(0) }], look: { yaw: 90, pitch: 0, bones: [{ node: 'arm', rotation: qy(90) }] } });
    expect(looking.t).toEqual([1.5, 2, 3].map((v) => expect.closeTo(v, 9)));
  });

  it('says how much of a node the base layer has, and mixes more into it there', () => {
    const poser = new RigPoser(RIG, 'model-a');
    const arm = poser.nodeIndex('arm');
    const over = (weight: number, share = 1): AnimatorPose => pose([{ clip: 'slide', time: 0, weight: 0.5 }], [{ name: 'L', mask: ['arm'], weight, state: 'x', clips: [{ assetId: 'model-a', clip: 'slide', time: 4, weight: share }] }]);
    expect(poser.baseShare(arm, pose([]))).toBe(1);
    expect(poser.baseShare(arm, over(0.25))).toBeCloseTo(0.75, 12);
    expect(poser.baseShare(arm, over(0.5, 0.5))).toBeCloseTo(0.75, 12);
    expect(poser.baseShare(poser.nodeIndex('base'), over(1))).toBe(1);
    // Half of the base layer is the clip at 0 m, the other half a place at 2 m; a quarter of the node is the layer's 4 m.
    const [t, r] = [[0, 0, 0], [0, 0, 0, 1]];
    poser.localWith(arm, over(0.25), [{ weight: 0.5, translation: [2, 0.5, 0], rotation: qy(0) }], t, r);
    expect(t[0]).toBeCloseTo(0.75 * (0.5 * 0 + 0.5 * 2) + 0.25 * 4, 9);
    // A layer that has all of it leaves nothing for the base.
    poser.localWith(arm, over(1), [{ weight: 0.5, translation: [2, 0.5, 0], rotation: qy(0) }], t, r);
    expect(t[0]).toBeCloseTo(4, 9);
  });
});

/** A small world of transforms for the socket system. */
function world(entities: { id: string; parentId?: string; t?: number[]; r?: number[]; s?: number[]; kinds?: string[] }[], poses: Map<string, AnimatorPose> = new Map()): { host: SocketHost; curr: Map<string, TransformState>; warnings: string[] } {
  const curr = new Map<string, TransformState>();
  const parent = new Map<string, string | null>();
  const kinds = new Map<string, string[]>();
  for (const e of entities) {
    curr.set(e.id, { position: [...(e.t ?? [0, 0, 0])] as [number, number, number], rotation: [...(e.r ?? [0, 0, 0, 1])] as [number, number, number, number], scale: [...(e.s ?? [1, 1, 1])] as [number, number, number] });
    parent.set(e.id, e.parentId ?? null);
    kinds.set(e.id, e.kinds ?? ['transform']);
  }
  const warnings: string[] = [];
  return {
    curr,
    warnings,
    host: { curr, parentOf: (id) => parent.get(id), componentsOf: (id) => kinds.get(id), poseOf: (id) => poses.get(id) ?? null, warn: (m) => warnings.push(m) },
  };
}
const entity = (id: string, components: Record<string, unknown>, parentId?: string) => ({ id, ...(parentId !== undefined ? { parentId } : {}), components: { transform: { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] }, ...components } }) as never;
const MODEL = { model: { asset: { assetId: 'model-a' } } };

describe('the socket system', () => {
  it('places an attached entity at targetWorld · node · offset, relative to its own parent, following the pose', () => {
    const poses = new Map<string, AnimatorPose>([['tt', pose([{ clip: 'slide', time: 2, weight: 1 }])]]);
    const w = world(
      [
        { id: 'tt', t: [10, 0, 0], r: qy(90), s: [2, 2, 2], kinds: ['transform', 'model'] },
        { id: 'holder', t: [0, 1, 0] },
        { id: 'item', parentId: 'holder', t: [5, 5, 5] },
      ],
      poses,
    );
    const sys = new SocketSystem({ 'model-a': RIG }, w.host);
    sys.add([entity('tt', MODEL), entity('holder', {}), entity('item', { socketAttach: { target: 'tt', node: 'hand', position: [0, 0.25, 0] } }, 'holder')]);
    expect(sys.list()).toEqual([{ entityId: 'item', target: 'tt', node: 'hand' }]);
    sys.resolve();
    // node (model space) at clip time 2: [2, 0.5, 0.5]; offset +0.25 y → [2, 0.75, 0.5]; ×2, turned 90° about y
    // ([x, y, z] → [z, y, −x]), + [10, 0, 0] → [11, 1.5, −4]; relative to the holder (+1 y) → [11, 0.5, −4].
    const g = w.curr.get('item')!;
    expect(g.position[0]).toBeCloseTo(11, 12);
    expect(g.position[1]).toBeCloseTo(0.5, 12);
    expect(g.position[2]).toBeCloseTo(-4, 12);
    expect(g.scale[0]).toBeCloseTo(2, 12);
    expect(g.rotation[1]).toBeCloseTo(Math.SQRT1_2, 12);
    // The pose moves on: so does the socket.
    poses.set('tt', pose([{ clip: 'slide', time: 3, weight: 1 }]));
    sys.resolve();
    expect(g.position[2]).toBeCloseTo(-6, 12);
    // The node's world pose for scripts.
    const p = [0, 0, 0];
    const r = [0, 0, 0, 1];
    expect(sys.nodeWorld('tt', 'hand', p, r)).toBe(true);
    expect(p[0]).toBeCloseTo(11, 12);
    expect(p[1]).toBeCloseTo(1, 12);
    expect(p[2]).toBeCloseTo(-6, 12);
  });

  it('detaches keeping the world pose or snapping back, and re-attaches authored sockets on reset', () => {
    const w = world([{ id: 'tt', kinds: ['transform', 'model'] }, { id: 'item', t: [7, 8, 9] }]);
    const sys = new SocketSystem({ 'model-a': RIG }, w.host);
    sys.add([entity('tt', MODEL), entity('item', { socketAttach: { target: 'tt', node: 'hand' } })]);
    sys.resolve();
    const g = w.curr.get('item')!;
    expect(g.position).toEqual([0, 0.5, 0.5]);
    // Snap back: to the transform it had when it was attached.
    expect(sys.detach('item', false)).toBe(true);
    expect(g.position).toEqual([7, 8, 9]);
    expect(sys.active).toBe(false);
    // Keep the world pose: it stays where the node left it.
    expect(sys.attach('item')).toBe(true);
    sys.resolve();
    expect(sys.detach('item')).toBe(true);
    expect(sys.detach('item')).toBe(false);
    expect(g.position).toEqual([0, 0.5, 0.5]);
    sys.reset();
    expect(sys.attachedTo('item')).toEqual({ entityId: 'item', target: 'tt', node: 'hand' });
  });

  it('puts back some objects that stay: they ride as authored, and only what a script put on them is let go', () => {
    const w = world([{ id: 'tt', kinds: ['transform', 'model'] }, { id: 'uu', kinds: ['transform', 'model'] }, { id: 'hat', t: [1, 0, 0] }, { id: 'sword' }, { id: 'found' }, { id: 'other' }]);
    const sys = new SocketSystem({ 'model-a': RIG }, w.host);
    sys.add([entity('tt', MODEL), entity('uu', MODEL), entity('hat', { socketAttach: { target: 'tt', node: 'arm' } }), entity('sword', { socketAttach: { target: 'tt', node: 'hand' } }), entity('found', {}), entity('other', {})]);
    // A script put the hat away, something it found into the hand, and something else on another character.
    sys.detach('hat');
    sys.attach('found', 'tt', 'hand');
    sys.attach('other', 'uu', 'hand');
    sys.resolve();
    const at = [...w.curr.get('found')!.position];
    sys.putBack(new Set(['tt', 'hat']));
    sys.resolve();
    expect(sys.list().map((a) => [a.entityId, a.target, a.node]).sort()).toEqual([['hat', 'tt', 'arm'], ['other', 'uu', 'hand'], ['sword', 'tt', 'hand']]);
    expect(w.curr.get('found')!.position).toEqual(at);
  });

  it('refuses unknown nodes, loops, physics bodies and a target without a rig, with a warning', () => {
    const w = world([
      { id: 'tt', kinds: ['transform', 'model'] },
      { id: 'uu', kinds: ['transform', 'model'] },
      { id: 'crate', kinds: ['transform', 'collider'] },
      { id: 'plain' },
    ]);
    const sys = new SocketSystem({ 'model-a': RIG }, w.host);
    sys.add([entity('tt', MODEL), entity('uu', MODEL), entity('crate', {}), entity('plain', {}), entity('other', { model: { asset: { assetId: 'model-b' } } })]);
    expect(sys.attach('plain', 'tt', 'finger')).toBe(false);
    expect(sys.attach('crate', 'tt', 'hand')).toBe(false);
    expect(sys.attach('plain', 'plain', 'hand')).toBe(false);
    expect(sys.attach('plain', 'nobody', 'hand')).toBe(false);
    expect(sys.attach('uu', 'tt', 'hand')).toBe(true);
    expect(sys.attach('tt', 'uu', 'hand')).toBe(false); // uu rides on tt
    expect(sys.attach('plain')).toBe(false); // no socket of its own
    expect(w.warnings.some((m) => /no node "finger"/.test(m))).toBe(true);
    expect(w.warnings.some((m) => /collider/.test(m))).toBe(true);
    expect(w.warnings.some((m) => /loop/.test(m))).toBe(true);
    // Chained sockets resolve in dependency order.
    expect(sys.attach('plain', 'uu', 'hand')).toBe(true);
    sys.resolve();
    expect(w.curr.get('plain')!.position[1]).toBeCloseTo(1, 12);
    expect(w.curr.get('plain')!.position[2]).toBeCloseTo(1, 12);
    // A removed target lets go of what rides on it.
    sys.remove(new Set(['uu']));
    expect(sys.list()).toEqual([]);
  });
});

describe('what somebody holds who is far from everybody who plays', () => {
  const HZ = 120;
  /** A person whose arm swings 35° to each side in a second and an eighth, a hand 0.6 m from the shoulder, and who sits down. */
  const swing = Array.from({ length: 37 }, (_, i) => i / 36);
  const about = (deg: number): [number, number, number, number] => [Math.sin((deg * Math.PI) / 360), 0, 0, Math.cos((deg * Math.PI) / 360)];
  const PERSON: ModelRig = {
    nodes: [
      { name: 'hips', parent: -1, t: [0, 1, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      { name: 'arm', parent: 0, t: [0.2, 0.5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      { name: 'hand', parent: 1, t: [0, -0.6, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
    ],
    clips: [
      { assetId: 'model-a', name: 'walk', duration: 1.125, ...packRigChannels([{ node: 'arm', path: 'rotation', interpolation: 'LINEAR', times: swing.map((k) => k * 1.125), values: swing.flatMap((k) => about(35 * Math.sin(2 * Math.PI * k))) }]) },
      { assetId: 'model-a', name: 'sit', duration: 0.5, ...packRigChannels([{ node: 'hips', path: 'translation', interpolation: 'LINEAR', times: [0, 0.5], values: [0, 1, 0, 0, 0.45, 0] }]) },
    ],
  };
  const played = (clips: AnimatorPose['clips'], since: number, settles?: number): AnimatorPose => ({ state: 's', since, clips, ...(settles !== undefined ? { settles } : {}) });
  const walks = (time: number, weight = 1, becomes?: number): AnimatorPose['clips'][number] => ({ assetId: 'model-a', clip: 'walk', time, weight, rate: 1, length: 1.125, loops: true, ...(becomes !== undefined ? { becomes } : {}) });

  it('goes with the hand in every step while they walk on, and pass into something else, and is worked out a few times a second', () => {
    const poses = new Map<string, AnimatorPose>();
    const w = world([{ id: 'person', kinds: ['transform', 'model'] }, { id: 'axe' }], poses);
    let now = 0;
    const sys = new SocketSystem({ 'model-a': PERSON }, { ...w.host, poseAge: (p) => now - p.since! });
    sys.add([entity('person', MODEL), entity('axe', { socketAttach: { target: 'person', node: 'hand' } })]);
    const asked = vi.spyOn(RigPoser.prototype, 'nodeMatrix');
    const exact = new RigPoser(PERSON, 'model-a');
    let worst = 0;
    let steps = 0;
    const walk = (seconds: number): void => {
      for (let i = 0; i < seconds * HZ; i += 1) {
        now += 1 / HZ;
        steps += 1;
        // The object itself walks, a step at a time.
        w.curr.get('person')!.position[2] += 1.4 / HZ;
        sys.resolve();
        const at = nodeAt(exact, 'hand', poseAhead(poses.get('person')!, now - poses.get('person')!.since!)).t;
        const axe = w.curr.get('axe')!.position;
        worst = Math.max(worst, Math.hypot(axe[0] - at[0]!, axe[1] - at[1]!, axe[2] - w.curr.get('person')!.position[2] - at[2]!));
      }
    };
    poses.set('person', played([walks(0.2)], 0));
    walk(3);
    poses.set('person', played([{ assetId: 'model-a', clip: 'sit', time: 0, weight: 0, becomes: 1, rate: 1, length: 0.5 }, { ...walks(0.95, 1, 0), part: 1 }], now, 0.2));
    walk(1);
    // (The exact places were asked for in every step, by the test.)
    expect(asked.mock.calls.length - steps).toBeLessThan(steps / 10);
    asked.mockRestore();
    // The hand goes 0.7 m to and fro; what it holds stays within 3 cm of it, half a pixel of a 1080p picture from 60 m away.
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThan(0.03);
    expect(w.curr.get('axe')!.position[1]).toBeCloseTo(0.45 + 0.5 - 0.6, 6);
    // A script that asks for the hand is told where it is now, to the last digit.
    const p = [0, 0, 0];
    poses.set('person', played([walks(0.2)], now));
    now += 0.077;
    expect(sys.nodeWorld('person', 'hand', p, [0, 0, 0, 1])).toBe(true);
    const at = nodeAt(exact, 'hand', pose([{ clip: 'walk', time: 0.277, weight: 1 }])).t;
    expect(p[1]).toBeCloseTo(at[1]!, 12);
    expect(p[2]).toBeCloseTo(at[2]! + w.curr.get('person')!.position[2], 12);
  });
});

describe('animator speed and morph weights', () => {
  const controller: AnimatorControllerLike = {
    controllerId: 'c',
    parameters: [{ name: 'smile', type: 'float', default: 0.25 }],
    states: [{ id: 'a', name: 'A', motion: { kind: 'clip', clip: { assetId: 'model-a', clip: 'slide', duration: 4 } }, speed: 1, loop: true }],
    transitions: [],
    entry: 'a',
    events: [],
    morphs: [{ target: 'mouth', parameter: 'smile' }],
  };
  it('scales the clip time by the per-instance speed (0 holds, 0.5 halves) and refuses a speed outside 0–10', () => {
    const full = new AnimatorMachine(controller);
    const half = new AnimatorMachine(controller);
    expect(half.setSpeed(0.5)).toBe(true);
    for (let i = 0; i < 120; i += 1) {
      full.step(1 / 120);
      half.step(1 / 120);
    }
    expect(full.pose().clips[0]!.time).toBeCloseTo(1, 9);
    expect(half.pose().clips[0]!.time).toBeCloseTo(0.5, 9);
    expect(half.speed()).toBe(0.5);
    expect(half.setSpeed(0)).toBe(true);
    half.step(1);
    expect(half.pose().clips[0]!.time).toBeCloseTo(0.5, 9);
    expect(half.setSpeed(-1)).toBe(false);
    expect(half.setSpeed(11)).toBe(false);
    expect(half.setSpeed(Number.NaN)).toBe(false);
  });
  it('reports morph weights from parameter bindings and scripts (clamped), only when there are some', () => {
    const m = new AnimatorMachine(controller);
    expect(m.pose().morphs).toEqual({ mouth: 0.25 });
    m.set('smile', 3);
    expect(m.morph('mouth')).toBe(1);
    expect(m.setMorph('blink', 0.4)).toBe(true);
    expect(m.setMorph('mouth', -2)).toBe(true);
    expect(m.pose().morphs).toEqual({ mouth: 0, blink: 0.4 });
    expect(m.setMorph('', 1)).toBe(false);
    const plain = new AnimatorMachine({ ...controller, morphs: undefined });
    expect(plain.pose().morphs).toBeUndefined();
  });
});

describe('sockets on models whose mesh nodes were renamed for LODs', () => {
  it('resolves <name>_LOD0 when <name> is absent, and prefers an exact <name> when both exist', () => {
    const lodOnly: ModelRig = {
      nodes: [
        { name: 'Root', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        { name: 'Body_LOD0', parent: 0, t: [0, 2, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      ],
      clips: [],
    };
    const both: ModelRig = {
      nodes: [
        { name: 'Root', parent: -1, t: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        { name: 'Body_LOD0', parent: 0, t: [0, 2, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
        { name: 'Body', parent: 0, t: [0, 5, 0], r: [0, 0, 0, 1], s: [1, 1, 1] },
      ],
      clips: [],
    };
    expect(new RigPoser(lodOnly, 'm').nodeIndex('Body')).toBe(1);
    expect(new RigPoser(lodOnly, 'm').nodeIndex('Missing')).toBe(-1);
    expect(new RigPoser(both, 'm').nodeIndex('Body')).toBe(2);

    const w = world([{ id: 'gun', kinds: ['transform', 'model'] }, { id: 'scope' }], new Map());
    const sys = new SocketSystem({ 'model-a': lodOnly }, w.host);
    sys.add([entity('gun', MODEL), entity('scope', {})]);
    expect(sys.attach('scope', 'gun', 'Body')).toBe(true);
    sys.resolve();
    expect(w.curr.get('scope')!.position[1]).toBeCloseTo(2, 9);

    const pos = [0, 0, 0];
    expect(sys.nodeWorld('gun', 'Body', pos, [0, 0, 0, 1])).toBe(true);
    expect(pos[1]).toBeCloseTo(2, 9);
  });
});
