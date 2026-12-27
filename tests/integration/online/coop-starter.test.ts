/**
 * The co-op starter played online: a server, and two machines with a player
 * each. The project is the one friends play at one machine, scripts and all:
 * what the course decides, the server decides for everybody.
 */
import { describe, expect, it } from 'vitest';

import { mustCommand } from '../../support/commands';
import { builtGame } from '../shooter/kit';
import { Party, stick, type Any, type Machine } from './kit';

/** What a machine's screen says to a player at a path: what is theirs, else what is everybody's. */
const says = (m: Machine, slot: number, path: string): Any => {
  const read = (model: Any): Any => path.split('.').reduce((o: Any, k) => o?.[k], model);
  const { model, players } = m.rt.uiView();
  return read(players?.find((p: Any) => p.slot === slot)?.model) ?? read(model);
};
const shown = (m: Machine): string[] => m.rt.uiView().shown.map((d: Any) => d.doc);

/** A server and two friends in its game, who start at `from`. */
async function friends(from: readonly number[], play: (o: { party: Party; server: Machine; ann: Machine; bob: Machine; id: (name: string) => string }) => Promise<void>): Promise<void> {
  const build = await builtGame('starter-coop', async (be) => {
    for (const entityId of ['model-000001', 'spawn-000001']) await mustCommand(be, 'setTransform', { entityId, transform: { position: from } });
  });
  const { entities } = JSON.parse(new TextDecoder().decode(build.sceneBytes)) as { entities: { id: string; name: string }[] };
  const party = Party.ofBuild(build);
  try {
    const server = await party.serve();
    const [ann, bob] = [await party.player('ann-000001'), await party.player('bob-000001')];
    await party.gather(ann, bob);
    await play({ party, server, ann, bob, id: (name) => entities.find((e) => e.name === name)!.id });
    expect([server, ann, bob].flatMap((m) => m.errors())).toEqual([]);
  } finally {
    await party.end();
  }
}

describe('the co-op starter online', () => {
  it('one friend\'s plate opens the gate for the other, and everybody has their own coins', async () => {
    await friends([0, 0.91, 13.9], async ({ party, server, ann, bob, id }) => {
      expect([says(ann, 1, 'me.name'), says(bob, 2, 'me.name')]).toEqual(['[color=#ff7a66]Player 1[/color]', '[color=#6cb0ff]Player 2[/color]']);
      const gate = (): number[] => [server, ann, bob].map((m) => Math.round(m.at(id('Gate'))![1]! * 10) / 10);
      expect(gate()).toEqual([0.8, 0.8, 0.8]);
      // Ann onto the plate; Bob past the three coins and through the gate.
      ann.hold = { move: stick(-0.55, 0.83) };
      bob.hold = { move: stick(1) };
      await party.run(0.45);
      bob.hold = { move: stick(0, 1) };
      await party.run(0.5);
      ann.hold = {};
      await party.run(1.5);
      bob.hold = {};
      await party.run(0.3);
      expect(gate()).toEqual([-0.8, -0.8, -0.8]);
      expect(ann.at(bob.character(2)!)![2]).toBeLessThan(7);
      expect([says(ann, 1, 'me.coins'), says(bob, 2, 'me.coins'), says(ann, 1, 'team.coins'), says(bob, 2, 'team.coins')]).toEqual([0, 3, 3, 3]);
      expect(says(bob, 2, 'team.time')).toBe(says(ann, 1, 'team.time'));
    });
  }, 120_000);

  it('the lift waits for both, and either starts the course again for everybody', async () => {
    await friends([0, 0.91, -11.5], async ({ party, server, ann, bob, id }) => {
      const ahead = { move: stick(0, 1) };
      ann.hold = ahead;
      await party.run(0.6);
      ann.hold = {};
      await party.run(0.5);
      expect([ann, bob].map((m, i) => says(m, i + 1, 'team.lift'))).toEqual(['1 of 2 aboard', '1 of 2 aboard']);
      expect(bob.at(id('Lift'))![1]).toBeCloseTo(-0.2, 1);
      bob.hold = ahead;
      await party.run(0.6);
      bob.hold = {};
      await party.until('the lift is up', () => [server, ann, bob].every((m) => m.at(id('Lift'))![1]! > 3.75), 6);
      ann.hold = ahead;
      bob.hold = ahead;
      await party.until('everybody is there', () => shown(ann).includes('done') && shown(bob).includes('done'), 5);
      ann.hold = {};
      bob.hold = {};
      bob.did = [{ kind: 'click', doc: 'done', widget: 'again', name: 'again', player: 2 } as Any];
      await party.until('they are back at the start', () => [ann, bob].every((m) => [1, 2].every((slot) => Math.abs(m.at(m.character(slot)!)![2]! + 11.5) < 0.5)), 5);
      await party.run(0.5);
      expect([shown(ann), shown(bob)]).toEqual([[], []]);
    });
  }, 120_000);
});
