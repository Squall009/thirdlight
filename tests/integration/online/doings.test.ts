/**
 * What a player presses, clicks and answers at their machine, for the
 * scripts that run on the server: a lever only it decides, a shop, somebody
 * to talk to.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, DT, FRIEND, Party, STAND_Y, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const PLAYERS = { players: { max: 4, character: 'friend' }, prefabs: [FRIEND] };
const START = { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } };
const object = (id: string, script: string, more: Any = {}): Any => ({ id, components: { transform: T([0, -5, 0]), behavior: { behaviorId: script, values: {} }, ...more } });
const SHARED = { sharing: {} };
/** A script that does this in every step's intent phase, and keeps `state.log`. */
const does = (step: string): { text: string; owns: string[] } => ({
  owns: [],
  text: `export default { instantiate() { return { log: [] }; }, step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const { game, input, players, ui, dialogue, save, audio, signals } = ctx;
    const note = (text) => { state.log.push(text); ui.set(ctx.entityId, state.log.join('|')); };
    ${step}
  } };\n`,
});

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});
const nothingWrong = (...machines: Machine[]): void => {
  for (const m of machines) expect([m.errors(), m.problems]).toEqual([[], []]);
};
async function tap(m: Machine, action: string): Promise<void> {
  m.hold = { [action]: { v: 1, p: 'pressed' } };
  await party!.run(DT);
  m.hold = {};
}
/** What a script wrote for a machine's screen. */
const wrote = (m: Machine, id: string): string => String(m.rt.uiView().model[id] ?? '');
const counters = (m: Machine): Record<string, number> => m.rt.gameCounters().counters;

describe('what players do at their machines', () => {
  it('reaches what the server decides: by who it was, everybody as one, and a switch they stand on', async () => {
    party = await Party.of({
      entities: [
        FLOOR,
        START,
        object('lever', 'lever', SHARED),
        object('bell', 'bell', SHARED),
        { id: 'plate', components: { transform: T([0, STAND_Y, 0]), switch: { mode: 'interact', signal: 'plate', size: [3, 3, 3] } } },
        object('keeper', 'keeper', SHARED),
      ],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        lever: does(`for (const p of players.list) if (p.input.pressed('fire')) { note(p.name); game.add('pulled', 1); }`),
        bell: does(`if (input.pressed('fire')) note('rung'); if (input.released('fire')) note('let-go'); if (input.vector('move')[0] > 0.5) save.set('moved', true);`),
        keeper: does(`if (signals.on('plate')) game.add('plates', 1);`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob', { online: { playerId: 'bob' } });
    await party.gather(ann, bob);
    const name = (m: Machine): string => m.rt.players.view().find((p: Any) => p.local).name;
    await tap(ann, 'fire');
    await party.run(0.5);
    await tap(bob, 'fire');
    await party.run(0.5);
    // Two at once are two for who asks each of them, and one press for who does not ask.
    ann.hold = { fire: { v: 1, p: 'pressed' } };
    bob.hold = { fire: { v: 1, p: 'pressed' } };
    await party.run(DT);
    ann.hold = { fire: { v: 1, p: 'held' }, move: { v: 1, x: 1, y: 0, p: 'none' } };
    bob.hold = {};
    await party.run(0.4);
    ann.hold = {};
    await party.run(0.5);
    for (const m of [server, ann, bob]) {
      expect(wrote(m, 'lever').split('|').sort()).toEqual([name(ann), name(ann), name(bob), name(bob)].sort());
      expect(wrote(m, 'bell').split('|').filter((x) => x === 'rung').length).toBeGreaterThanOrEqual(3);
      expect(m.rt.saves?.variables?.()?.moved ?? true).toBe(true);
    }
    expect([counters(server)['pulled'], counters(ann)['pulled'], counters(bob)['pulled']]).toEqual([4, 4, 4]);
    await tap(ann, 'interact');
    await party.run(0.5);
    expect([counters(server)['plates'], counters(bob)['plates']]).toEqual([1, 1]);
    // Who is gone holds nothing down any more.
    ann.hold = { fire: { v: 1, p: 'held' } };
    await party.run(0.3);
    ann.rt.online.leave();
    await party.run(0.5);
    const before = wrote(server, 'lever');
    await party.run(0.5);
    expect(wrote(server, 'lever')).toBe(before);
    nothingWrong(server, ann, bob);
    const again = await party.replay(server);
    expect([wrote(again, 'lever'), wrote(again, 'bell'), counters(again)]).toEqual([wrote(server, 'lever'), wrote(server, 'bell'), counters(server)]);
    await again.game.dispose();
  });

  it('is told on where one player did it at something every machine has for itself', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('horn', 'horn'), { id: 'lamp', components: { transform: T([4, 1, 0]), box: { size: [1, 1, 1] } } }, object('listener', 'listener')],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        // On every machine: a player's own press there, and everybody's on the server.
        horn: does(`if (input.pressed('fire')) { signals.emit('honk'); ctx.look.set('lamp', { tint: '#ff0000' }); game.add('honks', 1); }`),
        listener: does(`if (signals.on('honk')) note('honk');`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    const cat = await party.player('cat');
    await party.gather(ann, bob, cat);
    await tap(ann, 'fire');
    await party.run(0.6);
    // Once everywhere: her own machine did it by itself and is not told again.
    for (const m of [server, ann, bob, cat]) expect([wrote(m, 'listener'), counters(m)['honks'], m.rt.entityLooks().get('lamp')?.tint]).toEqual(['honk', 1, '#ff0000']);
    nothingWrong(server, ann, bob, cat);
  });

  it('is what the server hears of an interface and of a conversation', async () => {
    const node = (id: string, type: string, data?: Any): Any => ({ id, type, position: [0, 0], ...(data !== undefined ? { data } : {}) });
    const wire = (from: string, to: string): Any => {
      const [n, port] = from.split('.') as [string, string | undefined];
      return { id: `${n}-${to}`, from: { node: n, port: port ?? 'next' }, to: { node: to, port: 'in' } };
    };
    party = await Party.of({
      entities: [FLOOR, START, object('shop', 'shop', SHARED), object('elder', 'elder', SHARED), object('guide', 'guide')],
      settings: SETTINGS,
      content: {
        ...PLAYERS,
        uiDocuments: [{ uiDocumentId: 'counter', name: 'Counter', root: { id: 'root', type: 'panel', children: [] } }],
        dialogues: [
          { dialogueId: 'elder', name: 'Elder', graph: { nodes: [node('start', 'start'), node('hello', 'line', { text: 'Take it.' }), node('gift', 'signal', { name: 'give', value: 'key' }), node('done', 'end')], edges: [wire('start', 'hello'), wire('hello', 'gift'), wire('gift', 'done')] } },
          { dialogueId: 'guide', name: 'Guide', graph: { nodes: [node('start', 'start'), node('ask', 'choice'), node('yes', 'option', { text: 'Yes', effects: 'agreed = true' }), node('no', 'option', { text: 'No' }), node('done', 'end')], edges: [wire('start', 'ask'), wire('ask.options', 'yes'), wire('ask.options', 'no'), wire('yes', 'done'), wire('no', 'done')] } },
        ],
        dialogueSettings: { textSpeed: 0 },
      },
      scripts: {
        shop: does(`for (const e of ui.events()) if (e.name === 'buy') { game.add('sold', e.value); note(players.get(e.player).name + ':' + e.value); }`),
        // The server's own: everybody talks to them.
        elder: does(`if (input.pressed('fire') && !dialogue.isRunning()) state.talk = dialogue.start('elder');
          for (const e of dialogue.events()) if (e.dialogueId === 'elder') { if (e.kind === 'signal') { game.add('keys', 1); note(e.value + (e.conversation === state.talk ? '!' : '?')); } if (e.kind === 'end') note('done'); }`),
        // Every machine's own: whoever asks talks to them alone.
        guide: does(`if (input.pressed('interact')) dialogue.start('guide');
          for (const e of dialogue.events()) if (e.kind === 'chosen') game.add(e.name, 1);`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const names = [ann, bob].map((m) => m.rt.players.view().find((p: Any) => p.local).name as string);
    for (const [m, n] of [[bob, 2], [ann, 3]] as const) expect(m.rt.queueUiEvent({ kind: 'click', doc: 'counter', widget: 'root', name: 'buy', value: n }).ok).toBe(true);
    await party.run(0.5);
    expect(counters(server)['sold']).toBe(5);
    for (const m of [server, ann, bob]) expect(wrote(m, 'shop').split('|').sort()).toEqual([`${names[0]}:3`, `${names[1]}:2`].sort());

    // Both hear the elder, each at their own pace; the key is given once.
    const talking = (m: Machine): string | null => (m.rt.dialogueView()?.running === true ? m.rt.dialogueView().dialogueId : null);
    await tap(ann, 'fire');
    await party.run(0.5);
    expect([talking(server), talking(ann), talking(bob)]).toEqual([null, 'elder', 'elder']);
    ann.rt.queueDialogueInput({ kind: 'advance' });
    await party.run(0.5);
    expect([talking(ann), talking(bob), counters(server)['keys'], wrote(server, 'elder')]).toEqual([null, 'elder', 1, 'key!']);
    bob.rt.queueDialogueInput({ kind: 'advance' });
    await party.run(0.5);
    expect([talking(bob), counters(server)['keys'], wrote(server, 'elder')]).toEqual([null, 1, 'key!|done']);

    // The guide speaks to bob alone; what he answers counts for everybody.
    await tap(bob, 'interact');
    await party.run(0.5);
    expect([talking(ann), talking(bob)]).toEqual([null, 'guide']);
    const options = String(bob.rt.uiView().model.dialogue.choices.map((c: Any) => c.text));
    bob.rt.queueDialogueInput({ kind: 'choose', index: options.split(',').indexOf('Yes') });
    await party.run(0.5);
    for (const m of [server, ann, bob]) expect([counters(m)['yes'], counters(m)['keys']]).toEqual([1, 1]);
    for (const m of [server, ann, bob]) expect(m.rt.dialogueState()).toContain('["agreed",true]');
    nothingWrong(server, ann, bob);
  });
});
