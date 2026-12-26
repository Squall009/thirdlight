/**
 * People near the player and people a kilometre off, in a whole game, with the
 * simulation on the page and in its worker: the page shows those far away do
 * what those near do, and hears of them only when they start to do something
 * else.
 */
import { describe, expect, it } from 'vitest';

import { physics3DConfigOf, poseAhead, type AnimatorPose } from '@thirdlight/runtime';

import { MODES, startHarness, type Mode } from '../m22-worker/harness';

type Any = any;
const HZ = 120;
const SETTINGS = { run_speed: 5, jump_velocity: 8, gravity_y: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const WALK = 1.04;

const state = (id: string, duration: number) => ({ id, name: id, motion: { kind: 'clip', clip: { assetId: 'person', clip: id, duration } }, speed: 1, loop: true });
/** Somebody who stands or walks, by how fast they go. */
const PERSON = {
  controllerId: 'person',
  name: 'Person',
  parameters: [{ name: 'speed', type: 'float', default: 0 }],
  states: [state('stand', 2.5), state('walk', WALK)],
  transitions: [
    { from: 'stand', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.2 }], duration: 0.2 },
    { from: 'walk', to: 'stand', conditions: [{ parameter: 'speed', op: 'less', value: 0.2 }], duration: 0.2 },
  ],
  entry: 'stand',
  events: [],
};

const at = (x: number, y: number, z = 0) => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** Somebody who walks up and down for ever, or stands a second and a half at either end. */
const walker = (id: string, x: number, wait = 0): Any => ({
  id,
  components: { transform: at(x, 0.9), model: { asset: { assetId: 'person' } }, characterBody: {}, animator: { controller: 'person' }, patrol: { mode: 'waypoints', waypoints: [[0, 0, 4]], speed: 2, ...(wait > 0 ? { wait } : {}) } },
});

/** A long floor with the player at its one end, and the people of the test on it. */
function level(people: readonly Any[]): { snapshot: Any; physics: Any } {
  const entities: Any[] = [
    { id: 'eye', components: { transform: at(0, 4, 12), camera: { type: 'perspective', fovY: 45, near: 0.1, far: 200 } } },
    { id: 'player', components: { transform: at(0, 0.91), controller: {} } },
    { id: 'start', components: { transform: at(0, 0.91), playerSpawn: {} } },
    { id: 'floor', components: { transform: at(600, -0.5), collider: { shape: { type: 'box', hx: 650, hy: 0.5, hz: 20 } } } },
    ...people,
  ];
  return {
    snapshot: { snapshotId: 'crowds@r1', projectId: 'crowds', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities }, animators: [PERSON] },
    physics: physics3DConfigOf(entities, SETTINGS as never),
  };
}

/** Frames of so many steps each: a display does not keep time with the simulation. */
const FRAMES = [2, 2, 1, 3, 2, 0, 2, 3, 1, 2];

interface Seen {
  /** What is shown of somebody in the frame drawn now. */
  shown(id: string): AnimatorPose;
  /** Those the page was told of since the frame before. */
  readonly told: readonly string[];
  /** Those the page plays on by itself. */
  readonly far: readonly string[];
}

/** Plays the level for some seconds, and looks at every frame of it; the digests of its steps. */
async function play(mode: Mode, people: readonly Any[], seconds: number, look: (seen: Seen, at: number) => void, settings: Any = SETTINGS): Promise<string[]> {
  const h = await startHarness(mode, { ...level(people), settings, digestSteps: true });
  try {
    let now = 10;
    let before = new Map<string, AnimatorPose>();
    for (let i = 0; now < 10 + seconds; i += 1) {
      now += (FRAMES[i % FRAMES.length]! + 0.3 * ((i % 3) - 1)) / HZ;
      await h.tick(now);
      const poses = (h.rt as Any).animatorPoses() as ReadonlyMap<string, AnimatorPose>;
      const shown = (id: string): AnimatorPose => {
        const pose = poses.get(id)!;
        return pose.since === undefined ? pose : poseAhead(pose, h.rt.drawnSeconds! - pose.since);
      };
      const those = (which: (id: string, pose: AnimatorPose) => boolean): string[] => [...poses].filter(([id, pose]) => which(id, pose)).map(([id]) => id);
      look({ shown, told: those((id, pose) => before.get(id) !== pose), far: those((_, pose) => pose.since !== undefined) }, now - 10);
      before = new Map(poses);
    }
    return [...h.digests];
  } finally {
    await h.dispose();
  }
}

/** The clips that show, with their times and weights. */
const shows = (pose: AnimatorPose): readonly (readonly [string, number, number])[] => pose.clips.filter((c) => c.weight > 1e-9).map((c) => [c.clip, c.time, c.weight] as const);

describe('people far from everybody who plays', () => {
  it('walk as those near do, frame by frame, and the page is told nothing new of them as long as they go on', async () => {
    const crowd = Array.from({ length: 58 }, (_, i) => walker(`far-${i}`, 1002 + i * 2));
    const films: string[][] = [];
    const digests: string[][] = [];
    for (const mode of MODES) {
      const film: string[] = [];
      const late: number[] = [];
      const heardOf = new Set<string>();
      digests.push(await play(mode, [walker('near', 10), walker('far', 1000), ...crowd], 6, ({ shown, told }, t) => {
        const [near, far] = [shows(shown('near')), shows(shown('far'))];
        film.push(JSON.stringify([near, far]));
        if (t < 1) return;
        for (const list of [near, far]) expect(list.map(([clip]) => clip)).toEqual(['walk']);
        // The same walk, which the far one began up to a turn later (to the step: the picture stands between two).
        const behind = near[0]![1] - far[0]![1];
        late.push(behind - WALK * Math.round(behind / WALK));
        for (const id of told) heardOf.add(id);
      }));
      films.push(film);
      expect(late.length).toBeGreaterThan(250);
      expect(Math.min(...late)).toBeGreaterThan(-1.01 / HZ);
      expect(Math.max(...late)).toBeLessThan(0.27);
      // Neither catches up with the other.
      expect(Math.max(...late) - Math.min(...late)).toBeLessThan(1.01 / HZ);
      expect([...heardOf]).toEqual(['near']);
    }
    expect(films[1]).toEqual(films[0]);
    // (The worker may be a frame ahead of what the page shows.)
    const steps = Math.min(...digests.map((d) => d.length));
    expect(steps).toBeGreaterThan(5.9 * HZ);
    expect(digests[1]!.slice(0, steps)).toEqual(digests[0]!.slice(0, steps));
  }, 60_000);

  it('stop and go as those near do, at most a turn later, and no clip comes or goes at once', async () => {
    const films: string[][] = [];
    for (const mode of MODES) {
      const film: string[] = [];
      const changes: Record<string, number[]> = { near: [], far: [] };
      const last: Record<string, ReadonlyMap<string, number>> = {};
      let most = 0;
      await play(mode, [walker('near', 10, 1.5), walker('far', 1000, 1.5)], 8, ({ shown }, t) => {
        for (const id of ['near', 'far']) {
          const list = shows(shown(id));
          film.push(JSON.stringify(list));
          const now = new Map(list.map(([clip, , weight]) => [clip, weight]));
          const was = last[id];
          last[id] = now;
          if (was === undefined) continue;
          for (const clip of new Set([...now.keys(), ...was.keys()])) most = Math.max(most, Math.abs((now.get(clip) ?? 0) - (was.get(clip) ?? 0)));
          // Which of the two shows more: it changes as they stop, and as they go.
          if (((now.get('walk') ?? 0) > 0.5) !== ((was.get('walk') ?? 0) > 0.5)) changes[id]!.push(t);
        }
      });
      films.push(film);
      expect(changes['near']!.length).toBeGreaterThanOrEqual(4);
      expect(changes['far']!.length).toBe(changes['near']!.length);
      changes['far']!.forEach((t, i) => {
        expect(t - changes['near']![i]!).toBeGreaterThan(-0.05);
        expect(t - changes['near']![i]!).toBeLessThan(0.35);
      });
      // A fade takes a fifth of a second, and a frame here is up to 3.6 steps long.
      expect(most).toBeLessThan(3.7 / (0.2 * HZ) + 0.01);
    }
    expect(films[1]).toEqual(films[0]);
  }, 60_000);

  it('are those farther off than the game says, and who others bump into is none of them', async () => {
    const people = [walker('close', 8), walker('street', 20), walker('town', 90)];
    for (const mode of MODES) {
      const far = async (settings: Any): Promise<readonly string[]> => {
        let last: readonly string[] = [];
        await play(mode, people, 0.5, (seen) => (last = seen.far), { ...SETTINGS, ...settings });
        return last;
      };
      expect(await far({})).toEqual(['town']);
      expect(await far({ animation_range_m: 100 })).toEqual([]);
      expect(await far({ animation_range_m: 15 })).toEqual(['town']);
      expect(await far({ animation_range_m: 15, bump_range_m: 15 })).toEqual(['street', 'town']);
    }
  }, 60_000);
});
