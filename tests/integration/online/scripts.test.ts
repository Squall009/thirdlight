/**
 * What a game's own scripts do about playing together: they join, host and
 * leave, read the options of whoever runs the server, walk a character
 * another machine moves, and speak to one player's screen.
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
    const { online, input, players, ui, character, signals } = ctx;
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
const slotOf = (m: Machine): number => m.rt.players.view().find((p: Any) => p.local)?.slot;
/** What a script put on a machine's screen: what is its player's alone, else what is there for whoever plays. */
const shown = (m: Machine, name: string): unknown => m.rt.uiView().players?.find((p: Any) => p.slot === slotOf(m))?.model[name] ?? m.rt.uiView().model[name];

describe('a game\'s scripts and playing together', () => {
  it('walk a player\'s character from the server, and see it arrive', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('usher', 'usher', SHARED)],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        usher: does(`
          if (state.walk === undefined) { const p = players.list[0]; if (p === undefined || !input.pressed('fire')) return; state.walk = character.walkTo([6, 0, 4], { entityId: p.entityId, facing: 90 }); note('asked ' + (state.walk > 0)); }
          const how = character.walkState(state.walk);
          if (how !== state.how) note(String(how));
          state.how = how;`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    await tap(bob, 'fire');
    await party.run(4);
    const walked = server.character(slotOf(ann))!;
    for (const m of [server, ann, bob]) {
      const at = m.at(walked)!;
      expect(Math.hypot(at[0]! - 6, at[2]! - 4)).toBeLessThan(0.2);
      expect(shown(m, 'usher')).toBe('asked true|walking|arrived');
    }
    nothingWrong(server, ann, bob);
  });

  it('put the players\' characters somewhere from the server, each on the machine that moves it', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('usher', 'usher', SHARED)],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: { usher: does(`if (input.pressed('fire')) players.list.forEach((p, i) => note(String(character.place([6, ${STAND_Y}, 4 * i], 90, p.entityId))));`) },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    await tap(bob, 'fire');
    await party.run(0.6);
    for (const m of [server, ann, bob]) {
      const there = [ann, bob].map((who) => m.at(m.character(slotOf(who))!)!.map((v) => Math.round(v)));
      expect(there).toEqual([[6, 1, 0], [6, 1, 4]]);
      expect(shown(m, 'usher')).toBe('true|true');
    }
    nothingWrong(server, ann, bob);
  });

  it('read the server\'s options and its name, join it and leave it', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('menu', 'menu')],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        menu: does(`
          ui.set('now', { state: online.state, server: online.server === null ? '' : online.server.name + ': ' + online.server.message, lives: online.option('lives'), none: online.option('nothing'), why: online.ended === null ? '' : online.ended.code });
          if (input.pressed('fire') && online.state === 'alone') note('joins ' + online.join('here', { password: 'sesame', name: 'Ann Other' }));
          if (input.pressed('interact') && online.state === 'in') online.leave();
          if (input.pressed('jump') && online.state === 'alone') note('joins ' + online.join('here', { password: 'wrong' }));`),
      },
    });
    const server = await party.serve({ name: 'The Cave', message: 'Mind your head', password: 'sesame', options: { lives: 5 } });
    const ann = await party.player('ann', { online: { options: { lives: 3 } } });
    const bob = await party.player('bob', { online: { options: { lives: 3 } } });
    await party.run(0.1);
    expect(shown(server, 'now')).toEqual({ state: 'server', server: 'The Cave: Mind your head', lives: 5, none: null, why: '' });
    expect(shown(ann, 'now')).toEqual({ state: 'alone', server: '', lives: 3, none: null, why: '' });
    await tap(ann, 'fire');
    await party.until('ann is in', () => ann.state === 'in');
    await party.run(0.3);
    expect(shown(ann, 'now')).toEqual({ state: 'in', server: 'The Cave: Mind your head', lives: 5, none: null, why: '' });
    expect(server.rt.players.view().map((p: Any) => p.name)).toEqual(['Ann Other']);
    // The wrong password: the script reads why.
    await tap(bob, 'jump');
    await party.run(1);
    expect(shown(bob, 'now')).toMatchObject({ state: 'alone', lives: 3, why: 'password' });
    // Leaving: her own game again, from its start.
    await tap(ann, 'interact');
    await party.run(0.5);
    expect(shown(ann, 'now')).toEqual({ state: 'alone', server: '', lives: 3, none: null, why: '' });
    expect([ann.rt.players.view().length, server.rt.players.view().length]).toEqual([1, 0]);
    nothingWrong(server, ann, bob);
  });

  it('host the game beside them, find it on the network, and close it when they leave', async () => {
    const source = {
      entities: [FLOOR, START, object('menu', 'menu')],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        menu: does(`
          ui.set('now', { state: online.state, can: online.canHost, hosted: online.hosted === null ? '' : online.hosted.state + ' ' + online.hosted.port, games: online.games.map((g) => g.name + (g.locked ? '*' : '')).join(',') });
          if (input.pressed('fire')) note('hosts ' + online.host({ name: 'Ann\\'s cave', password: 'x', options: { lives: 9 } }));
          if (input.pressed('interact')) note('looks ' + online.find(true));
          if (input.pressed('jump') && online.games.length > 0) online.join(online.games[0].address, { password: 'x' });
          if (input.pressed('crouch')) online.leave();`),
      },
    };
    party = await Party.of(source);
    const here = party;
    let server: Machine | null = null;
    let ann: Machine | null = null;
    // What a desktop build's window does: a server of the same game, started beside it.
    const hosting = {
      host: (o: Any): void => {
        ann!.rt.online.hosted({ state: 'starting', port: 27750, message: '' });
        void here.serve({ name: o.name, password: o.password, options: o.options }).then((s) => {
          server = s;
          ann!.rt.online.hosted({ state: 'open', port: 27750, message: '' }, { address: 'here', password: o.password, names: ['Ann'] });
        });
      },
      stop: (): void => {
        server!.rt.online.close('The host left.');
        ann!.rt.online.hosted(null);
      },
      find: (): void => undefined,
    };
    const look = (m: () => Machine): Any => ({ host: () => undefined, stop: () => undefined, find: (on: boolean) => m().rt.online.found(on && server !== null ? [{ name: server.rt.online.view().server.name, address: 'here', players: 1, maxPlayers: 8, locked: true, fits: true }] : []) });
    ann = await party.player('ann', { online: { hosting } });
    let bob: Machine | null = null;
    bob = await party.player('bob', { online: { hosting: look(() => bob!) } });
    const cat = await party.player('cat');
    await party.run(0.1);
    expect([ann, bob, cat].map((m) => (shown(m, 'now') as Any).can)).toEqual([true, true, false]);
    await tap(cat, 'fire');
    await tap(ann, 'fire');
    await party.until('ann plays on her own server', () => ann!.state === 'in');
    await party.run(0.2);
    expect(shown(cat, 'menu')).toBe('hosts false');
    expect(shown(ann, 'now')).toMatchObject({ state: 'in', hosted: 'open 27750' });
    expect(server!.rt.online.served.rules.options).toEqual({ lives: 9 });
    await tap(bob, 'interact');
    await party.run(0.1);
    expect(shown(bob, 'now')).toMatchObject({ state: 'alone', games: 'Ann\'s cave*' });
    await tap(bob, 'jump');
    await party.until('bob is in', () => bob!.state === 'in');
    // Whoever hosts closes it for everybody, and everybody is told.
    await tap(ann, 'crouch');
    await party.until('everybody is on their own again', () => ann!.state === 'alone' && bob!.state === 'alone');
    await party.run(0.1);
    expect([ann.rt.online.view().ended, bob.rt.online.view().ended]).toEqual([null, { code: 'closed', message: 'The host left.' }]);
    expect(shown(ann, 'now')).toMatchObject({ state: 'alone', hosted: '' });
    nothingWrong(server!, ann, bob, cat);
    // What she asked for plays again as it went, with nobody starting a server.
    const again = await party.replay(ann);
    expect([shown(again, 'now'), shown(again, 'menu')]).toEqual([shown(ann, 'now'), shown(ann, 'menu')]);
    await again.game.dispose();
  });

  it('speak to one player\'s screen, and only that player hears, sees and answers it', async () => {
    const node = (id: string, type: string, data?: Any): Any => ({ id, type, position: [0, 0], ...(data !== undefined ? { data } : {}) });
    party = await Party.of({
      entities: [FLOOR, START, object('keeper', 'keeper', SHARED), object('herald', 'herald'), object('ears', 'ears')],
      settings: SETTINGS,
      content: {
        ...PLAYERS,
        uiDocuments: [{ uiDocumentId: 'shop', name: 'Shop', root: { id: 'root', type: 'panel', children: [] } }],
        dialogues: [{ dialogueId: 'hello', name: 'Hello', graph: { nodes: [node('start', 'start'), node('line', 'line', { text: 'You there!' }), node('done', 'end')], edges: [{ id: 'a', from: { node: 'start', port: 'next' }, to: { node: 'line', port: 'in' } }, { id: 'b', from: { node: 'line', port: 'next' }, to: { node: 'done', port: 'in' } }] } }],
        dialogueSettings: { textSpeed: 0 },
      },
      scripts: {
        // The server's: whoever knocks sees the shop and is spoken to; the last line is for everybody again.
        keeper: does(`
          for (const p of players.list) if (p.input.pressed('fire')) { note('knock ' + online.showTo(p.slot)); ui.show('shop'); ui.set('greeting', 'Hello ' + p.slot); ctx.dialogue.start('hello'); signals.emit('door'); online.showTo(0); ui.set('open', true); }
          if (input.pressed('crouch')) { const there = online.showTo(9); ui.set('lost', true); online.showTo(0); note('nobody ' + there); }`),
        // Every machine's: who presses calls the player with number 2.
        herald: does(`if (input.pressed('interact')) { online.showTo(2); ui.set('called', 'you'); }`),
        ears: does(`if (signals.on('door')) note('door');`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    const cat = await party.player('cat');
    await party.gather(ann, bob, cat);
    const sees = (m: Machine): Any[] => [m.rt.uiView().shown.map((s: Any) => s.doc).includes('shop'), shown(m, 'greeting') ?? null, m.rt.dialogueView()?.running === true, shown(m, 'ears') ?? null, shown(m, 'open') ?? null];
    await tap(bob, 'fire');
    await party.run(0.5);
    const slot = slotOf(bob);
    expect(sees(bob)).toEqual([true, `Hello ${slot}`, true, 'door', true]);
    for (const m of [ann, cat]) expect(sees(m)).toEqual([false, null, false, null, true]);
    bob.rt.queueDialogueInput({ kind: 'advance' });
    await party.run(0.5);
    expect([bob.rt.dialogueView()?.running === true, server.rt.dialogueView()?.running === true]).toEqual([false, false]);
    await tap(ann, 'interact');
    await party.run(0.5);
    // (The server's own screen, which nobody sees, has what it told a player of.)
    for (const m of [ann, bob, cat]) expect(shown(m, 'called')).toBe(slotOf(m) === 2 ? 'you' : undefined);
    await tap(ann, 'crouch');
    await party.run(0.5);
    for (const m of [server, ann, bob, cat]) expect([shown(m, 'lost'), String(shown(m, 'keeper')).split('|').pop()]).toEqual([undefined, 'nobody false']);
    nothingWrong(server, ann, bob, cat);
  });

  it('have a player\'s gamepad shake where that player sits, and everybody\'s for what happens to all', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('trap', 'trap', SHARED), object('gun', 'gun')],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        // The server's: who touches it feels it, then whoever it speaks to, then everybody.
        trap: does(`
          for (const p of players.list) {
            if (p.input.pressed('fire')) p.input.rumble(1, 0, 0.5);
            if (p.input.pressed('interact')) { online.showTo(p.slot); input.rumble(0, 1, 0.5); online.showTo(0); }
            if (p.input.pressed('crouch')) { input.rumble(1, 1, 2); input.setTriggerResistance('right', 0.25, 0.5); }
          }`),
        // Every machine's: whoever pulls the trigger there feels it at once.
        gun: does(`if (input.pressed('jump')) input.setTriggerClick('left', 0.25, 0.5, 1);`),
      },
    });
    /** What the gamepads at a machine are asked to do from now on (said of whom, if it is not who sits there). */
    const felt = (m: Machine): string[] => {
      const all: string[] = [];
      const take = m.rt.takePadRequests.bind(m.rt);
      m.rt.takePadRequests = () => {
        const taken = take();
        for (const { op, player, strong, weak, side, effect } of taken.requests as Any[]) {
          if (op !== 'newRun') all.push([op, ...(op === 'rumble' ? [strong, weak] : [side, effect.kind]), ...(player === null || player === m.rt.players.here()[0] ? [] : [`of ${player}`])].join(' '));
        }
        return taken;
      };
      return all;
    };
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const [atServer, atAnn, atBob] = [server, ann, bob].map(felt) as [string[], string[], string[]];
    await tap(bob, 'fire');
    await party.run(0.5);
    await tap(ann, 'interact');
    await party.run(0.5);
    expect([atAnn, atBob]).toEqual([['rumble 0 1'], ['rumble 1 0']]);
    await tap(ann, 'jump');
    expect([atAnn.at(-1), atBob.length]).toEqual(['trigger left click', 1]);
    await party.run(0.5);
    await tap(ann, 'crouch');
    await party.run(0.5);
    for (const at of [atAnn.slice(2), atBob.slice(1)]) expect(at.sort()).toEqual(['rumble 1 1', 'trigger right resistance']);
    // Whoever comes later finds the trigger as it is by now; the shaking is over.
    const cat = await party.player('cat');
    await party.run(0.1);
    const atCat = felt(cat);
    await party.gather(cat);
    await party.run(0.5);
    expect(atCat).toEqual(['trigger right resistance']);
    expect(atServer.filter((what) => what.includes(' of '))).toEqual([]);
    nothingWrong(server, ann, bob, cat);
  });

  it('end the game of the player who wants to quit, not everybody\'s', async () => {
    party = await Party.of({
      entities: [FLOOR, START, object('menu', 'menu'), object('boss', 'boss', SHARED)],
      settings: SETTINGS,
      content: { ...PLAYERS, uiDocuments: [{ uiDocumentId: 'pause', name: 'Pause', root: { id: 'root', type: 'panel', children: [] } }] },
      scripts: {
        menu: does(`if (ui.event('quit') !== null) ctx.app.quit();`),
        boss: does(`if (ui.event('surrender') !== null) ctx.app.quit(); if (signals.on('over')) ctx.app.quit();`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    const cat = await party.player('cat');
    await party.gather(ann, bob, cat);
    const click = (m: Machine, name: string): void => void expect(m.rt.queueUiEvent({ kind: 'click', doc: 'pause', widget: 'root', name }).ok).toBe(true);
    click(ann, 'quit');
    await party.run(1);
    expect([ann, bob, cat, server].map((m) => m.game.ended)).toEqual(['quit', null, null, null]);
    expect(server.rt.players.view().length).toBe(2);
    // Heard by the server's own script only: still that player's wish.
    click(bob, 'surrender');
    await party.run(1);
    expect([bob, cat, server].map((m) => m.game.ended)).toEqual(['quit', null, null]);
    nothingWrong(server, cat);
  });
});
