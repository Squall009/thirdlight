/**
 * Where a test start puts the player character (Play from here): standing
 * at a place once its scene is loaded, facing the way asked, while respawns
 * keep using the scene's spawn; a player that only comes later starts there
 * too, and a restarted run does not remember it.
 */
import { describe, expect, it } from 'vitest';
import type { EntityV3 } from '@thirdlight/project-model';

import { CharacterPlacement, ControllerPlacements } from './character-placement';

type Vec3 = [number, number, number];

/** Players (their controller data), one spawn, and the scenes still loading. */
function world(players: Record<string, unknown>) {
  const loading = new Set<string>();
  const at = new Map<string, { position: Vec3; rotation: [number, number, number, number]; scale: Vec3 }>();
  const docs = new Map<string, EntityV3>();
  const put = (id: string, position: Vec3, components: Record<string, unknown>): void => {
    at.set(id, { position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    docs.set(id, { id, components } as unknown as EntityV3);
  };
  for (const [id, controller] of Object.entries(players)) put(id, [0, 0, 0], { controller });
  put('spawn-b', [40, 1, 0], { playerSpawn: { yaw: 90 } });
  const placed: [string, number, number, number][] = [];
  const seen = { spawn: null as string | null, missed: [] as string[] };
  const make = (id: string): CharacterPlacement => {
    const intents = { characterPlace: null as { x: number; y: number; z: number } | null };
    return new CharacterPlacement({
      controllerId: () => id,
      transform: (e) => at.get(e),
      entityDocument: (e) => docs.get(e),
      sceneLoading: (s) => loading.has(s),
      setActiveSpawn: (s) => (seen.spawn = s),
      arrivalMissed: (m) => seen.missed.push(m),
      isKept: () => false,
      listedSpawnOf: () => undefined,
      place3D: (x, y, z) => {
        placed.push([id, x, y, z]);
        intents.characterPlace = null;
      },
      intents: () => intents as never,
      intentsChanged: () => undefined,
      setImpulse: () => undefined,
      lastMotion: () => ({}),
      hz: () => 60,
    });
  };
  const placements = new ControllerPlacements(Object.keys(players), make, (s) => loading.has(s), { first: () => Object.keys(players)[0], isCopy: () => false, elsewhere: () => null });
  const step = (): void => {
    placements.atBoundary();
    placements.beginStep();
    placements.afterIntentPhase();
  };
  const round = (p: [string, number, number, number]): unknown[] => [p[0], ...p.slice(1).map((v) => Math.round((v as number) * 1000) / 1000)];
  return { placements, loading, put, step, seen, placed: () => placed.map(round) };
}

describe("a start's place", () => {
  it('stands the character there once its scene is loaded, facing as asked; respawns use that scene\'s spawn', () => {
    const w = world({ player: {} });
    w.loading.add('scene-b');
    w.placements.startAt({ spawnId: 'spawn-b', place: { position: [10, 2, -4], yaw: 180 } }, 'scene-b');
    w.step();
    expect(w.placed()).toEqual([]);
    w.loading.clear();
    w.step();
    // The default capsule is 1.8 m high round the object's origin: its feet are 0.9 m below, just over the place.
    expect(w.placed()).toEqual([['player', 10, 3, -4]]);
    expect(w.placements.of('player')!.stepFacing).toBeCloseTo(Math.PI, 6);
    expect(w.seen).toEqual({ spawn: 'spawn-b', missed: [] });
    w.step();
    expect(w.placed()).toHaveLength(1);
  });

  it("measures from the character's own capsule, whose origin may be at its feet; without a yaw it keeps its way", () => {
    const w = world({ player: { capsule: { radius: 0.4, height: 2, offset: [0.5, 1, 0.25] } } });
    w.placements.startAt({ place: { position: [10, 2, -4] } }, 'scene-a');
    w.step();
    expect(w.placed()).toEqual([['player', 9.5, 2.1, -4.25]]);
    expect(w.placements.of('player')!.stepFacing).toBeNull();
    expect(w.seen.spawn).toBeNull();
  });

  it('a start at a spawn still puts it at the spawn, and says when the spawn is not there', () => {
    const w = world({ player: {} });
    w.placements.startAt({ spawnId: 'spawn-b' }, 'scene-b');
    w.step();
    expect(w.placed()).toEqual([['player', 40, 1, 0]]);
    expect(w.placements.of('player')!.stepFacing).toBeCloseTo(Math.PI / 2, 6);
    w.placements.startAt({ spawnId: 'spawn-none' }, 'scene-b');
    w.step();
    expect(w.placed()).toHaveLength(1);
    expect(w.seen.missed).toHaveLength(1);
  });

  it('a game whose player comes later (a scene or a script brings it) starts that one there, and only that one', () => {
    const w = world({});
    w.placements.startAt({ place: { position: [10, 2, -4] } }, 'scene-b');
    w.step();
    w.put('late', [0, 0, 0], { controller: {} });
    w.placements.add('late');
    w.step();
    expect(w.placed()).toEqual([['late', 10, 3, -4]]);
    w.put('second', [0, 0, 0], { controller: {} });
    w.placements.add('second');
    w.step();
    expect(w.placed()).toHaveLength(1);
  });

  it('a restarted run begins where the character is authored: the place does not outlive the run', () => {
    const w = world({ player: {} });
    w.loading.add('scene-b');
    w.placements.startAt({ place: { position: [10, 2, -4] } }, 'scene-b');
    w.placements.restartRun();
    w.loading.clear();
    w.step();
    expect(w.placed()).toEqual([]);
  });
});
