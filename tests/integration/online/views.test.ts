/**
 * What each player of an online game sees: a camera made for the one player
 * of a game for one machine follows everybody's own character at their own
 * machine, and what is on another player's character (their camera, what they
 * hold before it) stays out of the picture.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, Party, STAND_Y, stick, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const START = { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } };
const FOLLOW = { rig: 'follow', distance: 6, damping: 0, occlusion: 'none' };
/** A character with a head to look at, a view of its own that is not on screen, and something it holds in it. */
const PARTS = [
  { id: 'head', components: { transform: T([0, 0.7, 0]) } },
  { id: 'eyes', components: { transform: T([0, 0.6, 0]), virtualCamera: { rig: 'fixed', priority: 0 } } },
  { id: 'hand', components: { transform: T([0, 0, 0]), viewAttach: { camera: 'eyes', position: [0.2, -0.2, -0.5] } } },
];
const HERO = {
  prefabId: 'hero', displayName: 'Hero', createdRevision: 1, entityCount: 4, depth: 2,
  entities: [
    { localId: 'root', components: { transform: T([0, 0, 0]), controller: {} } },
    ...PARTS.map(({ id, components }) => ({ localId: id, parentLocalId: 'root', name: id, components: { ...components, ...((components as Any).viewAttach !== undefined ? { viewAttach: { camera: 'eyes', position: [0.2, -0.2, -0.5] } } : {}) } })),
  ],
};

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const slotOf = (m: Machine): number => m.rt.players.view().find((p: Any) => p.local).slot;
const own = (m: Machine): string => m.character(slotOf(m))!;
const view = (m: Machine): Any => m.rt.cameraView();

describe('what a player of an online game sees', () => {
  it('is their own character, through the camera that was made for one player', async () => {
    party = await Party.of({
      entities: [
        FLOOR,
        START,
        { id: 'hero', components: { transform: T([0, STAND_Y, 0]), controller: { player: 1 } } },
        ...PARTS.map((p) => ({ ...p, name: p.id, parentId: 'hero' })),
        { id: 'cam', components: { transform: T([0, 5, 9]), virtualCamera: { ...FOLLOW, target: 'head', priority: 10 } } },
      ],
      settings: SETTINGS,
      content: { players: { max: 4, character: 'hero' }, prefabs: [HERO] },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    expect(own(ann)).toBe('hero');
    expect(own(bob)).not.toBe('hero');
    bob.hold = { move: stick(1, 0) };
    await party.run(1.5);
    bob.hold = {};
    await party.run(0.3);
    const x = (m: Machine): number => m.at(own(m))![0]!;
    expect(Math.abs(x(bob) - x(ann))).toBeGreaterThan(1.5);
    for (const m of [ann, bob]) {
      const v = view(m);
      expect(v.live).toBe('cam');
      // The head of their own character, not of the one it was aimed at in the editor.
      expect(m.rt.sim.parentOf(v.target)).toBe(own(m));
      expect(v.position[0]).toBeCloseTo(x(m), 0);
    }
    expect(view(ann).target).toBe('head');
    for (const m of [server, ann, bob]) expect([m.errors(), m.problems]).toEqual([[], []]);
  });
});
