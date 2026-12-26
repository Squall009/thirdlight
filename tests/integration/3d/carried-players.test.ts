/**
 * What the animators of a player are told while something carries them,
 * through the production game host with the Rapier port: how they move over
 * what they stand on. Who stands still on a lift, a ferry or a raft that
 * drifts stands still, and walks at their own pace on it.
 */
import { describe, expect, it } from 'vitest';

import { onStep, play, type PlayOptions } from './bodies-kit';
import { block, holdMove, STAND_Y, type Any } from './character-kit';

const ANIMATOR = {
  controllerId: 'legs',
  name: 'Legs',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'velocityY', type: 'float', default: 0 }],
  states: [{ id: 'legs', name: 'Legs', motion: { kind: 'clip', clip: { assetId: 'person', clip: 'Stand', duration: 1 } }, speed: 1, loop: true }],
  transitions: [],
  entry: 'legs',
  events: [],
};
/** Keeps what the player's animator was told in every fourth step (mm/s), and sends the raft off. */
const TOLD = onStep(`
  if (s % 4 === 0) note('told', [...(ctx.save.get('told') ?? []), ['speed', 'velocityY'].map((name) => Math.round(1000 * ctx.animator('player-0001').get(name)))]);
  if (s === 5) ctx.body.setVelocity('deck', [2, 0, 0.5]);
`);

/** A deck of 3 x 3 m whose top is half a metre over the floor. */
const deck = (more: Any): Any => {
  const b = block('deck', [0, 0.25, 0], [1.5, 0.25, 1.5]);
  return { ...b, components: { ...b.components, ...more } };
};
const ferry = deck({ mover: { waypoints: [[6, 0, 2]], speed: 2, mode: 'once' } });
const lift = deck({ mover: { waypoints: [[0, 4, 0]], speed: 1.5, mode: 'once' } });
const raft = deck({ physicsBody: { mass: 400, friction: 0 } });

const STEPS = 240;
/** The player on the deck for two seconds: where they came to, and what their animator was told once they were under way. */
async function ride(what: Any, o: PlayOptions = {}): Promise<{ at: number[]; told: number[][] }> {
  const r = await play('single', [what], STEPS, { script: TOLD, start: [0, STAND_Y + 0.5, 0], player: { model: { asset: { assetId: 'person' } }, animator: { controller: 'legs' } }, animators: [ANIMATOR], ...o });
  expect(r.errors).toEqual([]);
  await r.h.dispose();
  return { at: r.player.position, told: r.notes.told.slice(15).map((t: number[]) => t.map((v) => v / 1000)) };
}

describe('a player on something that moves', () => {
  it.each([['a ferry', ferry], ['a raft that glides', raft]])('stands still for their animator on %s', async (_name, what) => {
    const { at, told } = await ride(what);
    expect(at[0]).toBeGreaterThan(3);
    expect(told.length).toBeGreaterThan(40);
    for (const [speed, up] of told) {
      expect(speed).toBeLessThan(0.02);
      expect(Math.abs(up!)).toBeLessThan(0.05);
    }
  });

  it('neither rises nor falls for their animator on a lift', async () => {
    const { at, told } = await ride(lift);
    expect(at[1]).toBeGreaterThan(STAND_Y + 0.5 + 2.5);
    for (const [speed, up] of told) {
      expect(speed).toBeLessThan(0.02);
      expect(Math.abs(up!)).toBeLessThan(0.05);
    }
  });

  it.each([['a ferry', ferry], ['a raft that glides', raft]])('walks at their own pace on %s, against its way', async (_name, what) => {
    const { told } = await ride(what, { controller: { walkSpeed: 1.2 }, replay: holdMove(STEPS + 60, -0.5, 0) });
    // On the deck until they are at its end.
    const paces = told.slice(0, 8).map(([speed]) => speed!);
    expect(Math.min(...paces)).toBeGreaterThan(0.4);
    expect(Math.max(...paces) - Math.min(...paces)).toBeLessThan(0.05);
    const onFloor = await ride(deck({}), { controller: { walkSpeed: 1.2 }, replay: holdMove(STEPS + 60, -0.5, 0) });
    expect(paces.at(-1)).toBeCloseTo(onFloor.told[7]![0]!, 1);
  });
});
