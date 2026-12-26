/**
 * Two players at one machine of an online game, where each looks through a
 * view of their own: they join the server together, each has their own camera
 * and their own part of the interface there, and what a script on the server
 * says to one of them is not on the other's part of the screen.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, Party, STAND_Y, stick, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const hero = (id: string, x: number, player: number): Any => ({ id, components: { transform: T([x, STAND_Y, 0]), controller: { player }, behavior: { behaviorId: 'hud', values: {} } } });
const does = (body: string): { text: string; owns: string[] } => ({ owns: [], text: `export default { instantiate() { return {}; }, step(state, ctx) { if (ctx.phase !== 'intent') return; const { ui, players, online } = ctx; ${body} } }` });

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const views = (m: Machine): Any[] => m.rt.players.views().map((v: Any) => [v.slot, m.rt.cameraView(v.id)?.live, m.rt.cameraView(v.id)?.target]);
/** What a player at a machine sees in their part of its screen: their own values, their own documents. */
const own = (m: Machine, slot: number): Any => m.rt.uiView().players?.find((p: Any) => p.slot === slot) ?? { model: {}, shown: [] };
const docs = (m: Machine, slot: number): string[] => own(m, slot).shown.map((s: Any) => s.doc);

describe('two players at one machine of an online game', () => {
  it('have a view and a part of the interface each, and a server speaks to one of them', async () => {
    party = await Party.of({
      entities: [
        FLOOR,
        hero('hero-1', 0, 1),
        hero('hero-2', 2, 2),
        hero('hero-3', 4, 3),
        { id: 'follow', components: { transform: T([0, 5, 9]), virtualCamera: { rig: 'follow', distance: 6, damping: 0, occlusion: 'none', target: 'hero-1', priority: 10 } } },
        { id: 'top', components: { transform: T([0, 30, 0]), virtualCamera: { rig: 'fixed', priority: 0, blend: 'cut' } } },
        { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, behavior: { behaviorId: 'keeper', values: {} } } },
      ],
      settings: SETTINGS,
      content: {
        players: { max: 4, local: 2, start: 1, screen: { mode: 'split' } },
        uiDocuments: ['bag', 'news'].map((id) => ({ uiDocumentId: id, name: id, ...(id === 'bag' ? { perPlayer: true } : {}), root: { id: 'root', type: 'panel', children: [{ id: 'b', type: 'button', text: 'B', onClick: { do: 'event', name: 'press' } }] } })),
      },
      scripts: {
        // On every character, at the machine of whoever plays it.
        hud: does(`ui.set('hud.who', ctx.entityId);`),
        // The server's: what it says to whom, and what it hears of whom.
        keeper: does(`
          for (const e of ui.events()) if (e.name === 'press') { online.showTo(e.player); ui.set('greeting', 'Hello ' + e.player); ui.show('bag'); online.showTo(0); }
          for (const p of players.list) if (p.input.pressed('jump')) { p.ui.set('hud.jumped', p.ui.get('hud.jumped') === null ? 1 : 2); p.camera.setPriority('top', 20); }
          if (players.list.length === 3) ui.set('all', true);`),
      },
    });
    const server = await party.serve();
    const duo = await party.player('duo');
    const eve = await party.player('eve');
    if (duo.rt.online.join({ address: 'here', names: ['Di', 'Do'] }) !== null) throw new Error('not joined');
    await party.until('both are in', () => duo.state === 'in' && duo.character(2) !== null);
    await party.gather(eve);
    await party.run(0.5);
    // A camera made for one character is each one's own; nobody looks at the server.
    expect(views(duo)).toEqual([[1, 'follow', 'hero-1'], [2, 'follow', 'hero-2']]);
    expect(views(eve)).toEqual([[3, 'follow', 'hero-3']]);
    expect(server.rt.players.views()).toEqual([{ id: 'main', slot: null }]);
    // What their characters' scripts say is each one's own, at their machine alone.
    expect([1, 2, 3].map((s) => own(duo, s).model)).toEqual([{ hud: { who: 'hero-1' } }, { hud: { who: 'hero-2' } }, {}]);
    expect([1, 2, 3].map((s) => own(eve, s).model)).toEqual([{}, {}, { hud: { who: 'hero-3' } }]);
    for (const m of [duo, eve]) expect(m.rt.uiView().model).toEqual({ all: true });

    // The second at that machine presses a button in their part: the server hears who, and answers them alone.
    duo.rt.queueUiEvent({ kind: 'click', doc: 'bag', widget: 'b', name: 'press', player: 2, own: true });
    await party.run(0.5);
    expect(own(duo, 2)).toMatchObject({ model: { greeting: 'Hello 2' }, shown: [{ doc: 'bag' }] });
    expect([own(duo, 1).model.greeting, docs(duo, 1), docs(eve, 3), eve.rt.uiView().model]).toEqual([undefined, [], [], { all: true }]);
    // The first of them, who presses in something that is there once.
    duo.rt.queueUiEvent({ kind: 'click', doc: 'news', widget: 'b', name: 'press' });
    await party.run(0.5);
    expect([own(duo, 1).model.greeting, own(duo, 2).model.greeting, docs(duo, 1)]).toEqual(['Hello 1', 'Hello 2', ['bag']]);

    // `player.ui` and `player.camera` reach a player wherever they play.
    duo.others = { 2: { jump: { v: 1, p: 'pressed' } } };
    await party.run(1 / 120);
    duo.others = { 2: { jump: { v: 1, p: 'held' } } };
    await party.run(0.2);
    duo.others = {};
    await party.run(0.5);
    expect([own(duo, 1).model.hud, own(duo, 2).model.hud]).toEqual([{ who: 'hero-1' }, { who: 'hero-2', jumped: 1 }]);
    expect(views(duo).map((v) => v[1])).toEqual(['follow', 'top']);
    expect(views(eve)).toEqual([[3, 'follow', 'hero-3']]);

    // Each walks their own way.
    duo.hold = { move: stick(1, 0) };
    duo.others = { 2: { move: stick(-1, 0) } };
    await party.run(1);
    duo.hold = {};
    duo.others = {};
    await party.run(0.5);
    for (const m of [server, duo, eve]) {
      expect(m.at('hero-1')![0]).toBeGreaterThan(1.5);
      expect(m.at('hero-2')![0]).toBeLessThan(0.5);
    }
    for (const m of [server, duo, eve]) expect([m.errors(), m.problems]).toEqual([[], []]);
    // What that machine ran on is all it takes to see the same again.
    const again = await party.replay(duo);
    expect(again.rt.uiView()).toEqual(duo.rt.uiView());
    expect(views(again)).toEqual(views(duo));
    await again.game.dispose();
  });
});
