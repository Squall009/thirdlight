/**
 * Where sounds are heard when each player has a view of their own: by the
 * nearest view, as that view alone would hear them; and what the host tells
 * the audio owner of the views and the players' characters.
 */
import { listenerRelative } from '@thirdlight/runtime';
import { describe, expect, it } from 'vitest';

import type { AudioContextLike, AudioSpatialLike } from './audio';
import { AudioSpace, UNHEARD, type ListeningView, type PlacedSound } from './audio-space';
import { createHostAudio } from './host-audio';

type Any = any;

const LINEAR: AudioSpatialLike = { distanceModel: 'linear', refDistance: 1, maxDistance: 40, rolloff: 1 };
const param = (): { value: number } => ({ value: 0 });
const context = (): AudioContextLike =>
  ({
    listener: Object.fromEntries(['positionX', 'positionY', 'positionZ', 'forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ'].map((k) => [k, param()])),
    createPanner: () => ({ positionX: param(), positionY: param(), positionZ: param() }),
  }) as Any;
const yaw = (deg: number): number[] => [0, Math.sin((deg * Math.PI) / 360), 0, Math.cos((deg * Math.PI) / 360)];
const view = (name: string, position: number[], deg = 0): ListeningView => ({ view: name, position, rotation: yaw(deg) });
const sound = (): PlacedSound => ({ panner: null, by: UNHEARD });

/** A sound at `at` as the views hear it. */
function heard(views: readonly ListeningView[], at: readonly [number, number, number], s = sound()) {
  const ctx = context();
  const space = new AudioSpace();
  space.listen(views, ctx);
  const panner = space.pannerFor(s, ctx, LINEAR, at)!;
  return { ctx, space, panner, s, info: space.infoOf(s, LINEAR, at) };
}

describe('sounds in the world, for one pair of speakers', () => {
  it('are where they are, for a game with one view', () => {
    const { ctx, panner, info } = heard([view('main', [0, 2, 10])], [3, 0, 0]);
    expect([panner.positionX!.value, panner.positionY!.value, panner.positionZ!.value]).toEqual([3, 0, 0]);
    expect([ctx.listener!.positionZ!.value, ctx.listener!.forwardZ!.value]).toEqual([10, -1]);
    expect(info.pan).toBeGreaterThan(0);
    expect(info).not.toHaveProperty('heardBy');
  });

  it('are heard by the view they are nearest to, as loud and from the side they have there', () => {
    const first = view('main', [0, 2, 10], 30);
    const second = view('player-2', [60, 5, -20], 200);
    const all: [readonly [number, number, number], ListeningView][] = [
      [[4, 0, 6], first],
      [[58, 1, -12], second],
      [[70, 9, -30], second],
    ];
    for (const [at, who] of all) {
      const alone = heard([who], at).info;
      const { info, panner, s, space } = heard([first, second], at);
      expect(info).toEqual({ ...alone, heardBy: who.view });
      expect(alone.distanceGain).toBeGreaterThan(0.5);
      // The panner itself is that far from, and on that side of, the context's one listener.
      const p = [panner.positionX!.value, panner.positionY!.value, panner.positionZ!.value];
      const there = listenerRelative(first.position, first.rotation, p).local;
      listenerRelative(who.position, who.rotation, at).local.forEach((x, i) => expect(there[i]).toBeCloseTo(x, 9));
      // The browser has no panner: the same is said of it.
      expect(space.infoOf({ ...s, panner: null }, LINEAR, at)).toEqual(info);
    }
  });

  it('are kept by who hears them until another is clearly nearer, and heard by who is left', () => {
    const at = [0, 0, 0] as const;
    const [left, right] = [view('main', [-5, 0, 0]), view('player-2', [5, 0, 0])];
    const { ctx, space, s } = heard([left, right], at);
    expect(s.by).toBe(0);
    space.listen([left, view('player-2', [4.8, 0, 0])], ctx);
    space.put(s, at);
    expect(s.by).toBe(0);
    space.listen([left, view('player-2', [4, 0, 0])], ctx);
    space.put(s, at);
    expect(s.by).toBe(1);
    space.listen([view('main', [-4.2, 0, 0]), view('player-2', [4.4, 0, 0])], ctx);
    space.put(s, at);
    expect(s.by).toBe(1);
    expect(space.observe().listeners?.map((l) => l.view)).toEqual(['main', 'player-2']);
    // The second player leaves.
    space.listen([left], ctx);
    space.put(s, at);
    expect(s.by).toBe(0);
    expect(space.observe()).not.toHaveProperty('listeners');
  });
});

describe('what the host tells the sound of the players', () => {
  const at: Record<string, number[]> = { left: [0, 0, 0], right: [50, 0, 0], guest: [20, 0, 0], brook: [30, 0, 0] };
  const run = (players: Any, panner = false) => {
    const loops: number[] = [];
    const views: (readonly ListeningView[])[] = [];
    const host = createHostAudio({
      audio: { setLoop: (_k: string, id: string | null, gain: number) => void (id !== null && loops.push(gain)), command: () => undefined, spatialFrame: (v: readonly ListeningView[]) => void views.push(v.map((x) => ({ ...x, position: [...x.position] }))) } as Any,
      snapshot: { scene: { entities: [{ id: 'left', components: { controller: {} } }, { id: 'brook', components: { audioSource: { assetId: 'brook', volume: 1, range: 40 } } }] } },
      panner,
      readTransform: (_rt, id, out) => {
        if (at[id] === undefined) return false;
        out.position = at[id]!;
        return true;
      },
      live: () => true,
    });
    const poses: Record<string, number[]> = { main: [0, 2, 8], 'player-2': [50, 2, 8] };
    host.frame({ players, readCameraView: (p: number[], _r: number[], v: string) => (poses[v] === undefined ? null : (p.splice(0, 3, ...poses[v]!), {})) } as Any);
    return { loops, views: views[0]! };
  };

  it('the view of each, the first player\'s first; one that has no camera yet hears nothing', () => {
    expect(run(undefined).views.map((v) => [v.view, v.position])).toEqual([['main', [0, 2, 8]]]);
    const players = { view: () => [], views: () => [{ id: 'main', slot: 1 }, { id: 'player-2', slot: 2 }, { id: 'player-3', slot: 3 }] };
    expect(run(players).views.map((v) => [v.view, v.position])).toEqual([['main', [0, 2, 8]], ['player-2', [50, 2, 8]]]);
  });

  it('an audio source by its distance across is as loud as the nearest player here has it', () => {
    const one = run(undefined).loops[0]!;
    // The first alone is 30 m away, the second 20 m; the third plays at another machine.
    const player = (slot: number, entityId: string | null, local = true) => ({ slot, entityId, local });
    const views = () => [{ id: 'main', slot: 1 }];
    const two = run({ view: () => [player(1, 'left'), player(2, 'right'), player(3, 'guest', false)], views }).loops[0]!;
    expect(one).toBeCloseTo(1 - 20 / 30, 9);
    expect(two).toBeCloseTo(1 - 10 / 30, 9);
    // Nobody here has a character: the game's first is who hears it.
    expect(run({ view: () => [player(1, null)], views }).loops[0]).toBe(one);
  });
});
