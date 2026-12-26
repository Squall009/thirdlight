/**
 * Somebody who walks and notices others by themselves in a game played
 * together: the server decides where they go and whom they see, every
 * player's machine shows it, and what a player does at their own machine (a
 * shot, hiding) reaches them there.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, DT, FRIEND, Party, STAND_Y, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [40, 0.5, 40]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const START = { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } };
const does = (step: string): { text: string; owns: string[] } => ({
  owns: [],
  text: `export default { instantiate() { return { log: [] }; }, step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const { senses, walker, input, players, ui } = ctx;
    const note = (text) => { state.log.push(text); ui.set(ctx.entityId, state.log.join('|')); };
    const name = (id) => players.list.find((p) => p.entityId === id)?.name ?? '?';
    ${step}
  } };\n`,
});
/** What everybody hears of the guard, and what they are told when they ask. */
const HEARS = `for (const e of ctx.events) if (['noticed', 'lost', 'heard', 'arrived'].includes(e.type) && e.entity === 'guard') note(e.type + (e.other === undefined ? '' : ' ' + name(e.other)));`;

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});
async function tap(m: Machine, action: string): Promise<void> {
  m.hold = { [action]: { v: 1, p: 'pressed' } };
  await party!.run(DT);
  m.hold = {};
}
const shown = (m: Machine, name: string): Any => m.rt.uiView().model[name];

describe('a guard in a game played together', () => {
  it('sees, hears and walks on the server, and every machine knows of it', async () => {
    const hero = { ...FRIEND, entities: [{ ...FRIEND.entities[0], components: { ...FRIEND.entities[0]!.components, behavior: { behaviorId: 'hero', values: {} } } }] };
    party = await Party.of({
      entities: [
        FLOOR,
        START,
        { id: 'guard', components: { transform: T([0, STAND_Y, -14]), characterBody: {}, walker: {}, senses: {}, behavior: { behaviorId: 'guard', values: {} } } },
        { id: 'hud', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'hud', values: { whom: 'guard' } } } },
      ],
      settings: SETTINGS,
      content: { players: { max: 4, character: 'friend' }, prefabs: [hero] },
      scripts: {
        guard: does(`${HEARS}
          for (const e of ctx.events) if (e.type === 'noticed' && walker.get('guard').status === 'idle') walker.go('guard', [e.at[0], e.at[1], e.at[2] - 4], 3);`),
        // Runs on every machine by itself, and on none twice.
        hud: {
          ...does(`${HEARS}
          const best = senses.best('guard');
          ui.set('best', best === null ? '' : name(best.other) + ', seen: ' + best.seen + ', sure: ' + best.sure);
          ui.set('walks', walker.get('guard').status);`),
          properties: [{ key: 'whom', label: 'Whom', type: 'entityRef', default: null }],
        },
        hero: does(`
          if (input.pressed('fire')) senses.noise([0, 1, 30], 80, 'shot', ctx.entityId);
          if (input.pressed('interact')) senses.visible(ctx.entityId, 0);`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann', { online: { options: {} } });
    await party.gather(ann);
    await party.until('the guard has noticed her, walked up and stopped', () => String(shown(server, 'guard')).includes('arrived'));
    // Who comes later is told what it knows and where it is.
    const bob = await party.player('bob');
    await party.gather(bob);
    await party.run(1);
    const names = server.rt.players.view().map((p: Any) => p.name) as string[];
    for (const m of [server, ann, bob]) {
      expect([shown(m, 'best'), shown(m, 'walks')]).toEqual([shown(server, 'best'), 'arrived']);
      expect(names).toContain(/^(.*), seen: true, sure: 1$/.exec(shown(m, 'best'))?.[1]);
      const at = m.at('guard')!;
      expect(Math.hypot(at[0]!, at[2]! + 4)).toBeLessThan(0.6);
    }
    // A shot at bob's machine, far behind him.
    await tap(bob, 'fire');
    await party.run(0.5);
    // Both hide: the guard loses them, and everybody hears it once.
    await tap(ann, 'interact');
    await tap(bob, 'interact');
    await party.run(1.5);
    const told = String(shown(server, 'guard')).split('|');
    expect(told.filter((x) => x.startsWith('heard'))).toEqual([`heard ${names[1]}`]);
    expect(told.filter((x) => x.startsWith('lost')).sort()).toEqual([`lost ${names[0]}`, `lost ${names[1]}`].sort());
    expect(shown(ann, 'hud').split('|')).toEqual(told);
    for (const m of [server, ann, bob]) {
      expect(shown(m, 'guard')).toBe(shown(server, 'guard'));
      expect(shown(m, 'best')).toMatch(/, seen: false, sure: 1$/);
      expect([m.errors(), m.problems]).toEqual([[], []]);
    }
  });
});
