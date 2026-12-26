/**
 * An online game between real games: a server with nobody at it and players
 * who come, move, leave and come back, over a line that takes its time.
 */
import { sha256HexOfText } from '@thirdlight/shared';
import { afterEach, describe, expect, it } from 'vitest';

import { box, DT, FRIEND, Party, script, STAND_Y, stick, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const HERO = { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } };
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const PLAYERS = { players: { max: 4, local: 2, character: 'friend' }, prefabs: [FRIEND] };
const spawnAt = (id: string, at: number[]): Any => ({ id, components: { transform: T(at), playerSpawn: {} } });
const door = (id: string, at: number[], to: Any): Any => ({ id, components: { transform: T(at), trigger: { size: [1, 3, 20], signal: 'through', sceneTransition: to } } });

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const far = (a: number[] | null, b: number[] | null): number => (a === null || b === null ? Infinity : Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!));
/** What a player is known by to the others, back to what their machine calls itself. */
const KNOWN = new Map(['ann', 'bob', 'duo', 'eve'].map((own) => [sha256HexOfText(own).slice(0, 24), own]));
const seats = (m: Machine): Any[] => m.rt.players.view().map((p: Any) => [p.slot, p.id.replace(/^[0-9a-f]{24}/, (x: string) => KNOWN.get(x)), p.local]);
const nothingWrong = (...machines: Machine[]): void => {
  for (const m of machines) expect([m.errors(), m.problems]).toEqual([[], []]);
};

describe('players on a server', () => {
  it('come in, each with a character of their own that everybody sees move', async () => {
    party = await Party.of({ entities: [FLOOR, HERO], settings: SETTINGS, content: PLAYERS });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.run(0.5);
    expect(seats(server)).toEqual([]);
    await party.gather(ann, bob);
    await party.run(1);
    expect(seats(server)).toEqual([[1, 'ann', false], [2, 'bob', false]]);
    expect(seats(ann)).toEqual([[1, 'ann', true], [2, 'bob', false]]);
    expect(seats(bob)).toEqual([[1, 'ann', false], [2, 'bob', true]]);
    // One character each, the same object on every machine.
    const [a, b] = [server.character(1)!, server.character(2)!];
    expect(a).toBe('hero-1');
    expect(b).not.toBe(a);
    for (const m of [ann, bob]) expect([m.character(1), m.character(2)]).toEqual([a, b]);

    const from = bob.at(b)!;
    bob.hold = { move: stick(1) };
    await party.run(1.5);
    // The others see it on its way, a moment behind, and never ahead.
    for (const m of [server, ann]) {
      const behind = bob.at(b)![0]! - m.at(b)![0]!;
      expect(behind).toBeGreaterThan(0.05);
      expect(behind).toBeLessThan(0.4);
    }
    bob.hold = {};
    await party.run(0.5);
    const to = bob.at(b)!;
    expect(to[0]! - from[0]!).toBeGreaterThan(2.5);
    for (const m of [server, ann]) expect(far(m.at(b), to)).toBeLessThan(0.02);
    for (const m of [server, bob]) expect(far(m.at(a), ann.at(a))).toBeLessThan(0.02);
    nothingWrong(server, ann, bob);
  });

  it('crouch, and are as low on every machine, for who joins meanwhile too', async () => {
    const low = (e: Any): Any => ({ ...e, components: { ...e.components, controller: { crouch: true } } });
    party = await Party.of({ entities: [FLOOR, low(HERO)], settings: SETTINGS, content: { ...PLAYERS, prefabs: [{ ...FRIEND, entities: FRIEND.entities.map(low) }] } });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    const eve = await party.player('eve');
    await party.gather(ann, bob);
    const heights = (m: Machine): number[] => [1, 2].map((slot) => {
      const { bottom, top } = m.rt.controllers.bodyOf(m.character(slot)!);
      return top - bottom;
    });
    const standing = heights(ann);
    // One plays the character that was placed, the other a copy.
    for (const m of [ann, bob]) m.hold = { crouch: { v: 1, p: 'held' } };
    await party.run(1);
    const crouched = heights(ann);
    expect(Math.max(...crouched)).toBeLessThan(0.8 * Math.min(...standing));
    await party.gather(eve);
    await party.run(0.5);
    for (const m of [server, bob, eve]) expect(heights(m)).toEqual(crouched);
    for (const m of [ann, bob]) m.hold = {};
    await party.run(1);
    for (const m of [server, ann, bob, eve]) expect(heights(m)).toEqual(standing);
    nothingWrong(server, ann, bob, eve);
  });

  it('leave with their character, play on alone, and get their place back when they return', async () => {
    party = await Party.of({ entities: [FLOOR, HERO], settings: SETTINGS, content: PLAYERS });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const b = server.character(2)!;
    ann.rt.online.leave();
    await party.run(0.5);
    // The placed character waits for its player again; the one who left has their own game from its start.
    expect(seats(server)).toEqual([[2, 'bob', false]]);
    expect(seats(bob)).toEqual([[2, 'bob', true]]);
    expect(bob.character(2)).toBe(b);
    expect([ann.state, ann.rt.online.view().ended]).toEqual(['alone', null]);
    expect(seats(ann)).toEqual([[1, 'local-1', true]]);
    expect(ann.character(1)).toBe('hero-1');
    ann.hold = { move: stick(1) };
    await party.run(0.5);
    ann.hold = {};
    expect(ann.at('hero-1')![0]!).toBeGreaterThan(0.5);
    await party.gather(ann);
    expect(seats(server)).toEqual([[1, 'ann', false], [2, 'bob', false]]);
    await party.run(0.5);
    expect(far(ann.at('hero-1'), bob.at('hero-1'))).toBeLessThan(0.02);
    // A line that breaks is no goodbye: they are back by themselves.
    bob.socket.drop();
    await party.run(0.1);
    expect(bob.state).toBe('lost');
    await party.until('the lost one is back', () => bob.state === 'in' && bob.character(2) !== null);
    expect(seats(server)).toEqual([[1, 'ann', false], [2, 'bob', false]]);
    nothingWrong(server, ann, bob);
  });

  it('come in from a paused game, which goes on while they are in, and stands still again once they are out', async () => {
    party = await Party.of({ entities: [FLOOR, HERO], settings: SETTINGS, content: PLAYERS });
    const server = await party.serve({ password: 'open' });
    const ann = await party.player('ann');
    await party.run(0.5);
    const now = (): number[] => [ann.rt.runStart().run, ann.rt.getDiagnostics().diagnostics.stepIndex];
    const stands = async (): Promise<number[]> => {
      const at = now();
      await party!.run(0.2);
      expect(now()).toEqual(at);
      return at;
    };
    ann.rt.setPaused(true);
    // What is found on the network meanwhile wakes nothing, and of all of it the last is what counts.
    for (let i = 0; i < 20; i += 1) ann.rt.online.found([{ name: `Game ${i}`, address: 'here', players: 0, maxPlayers: 4, locked: false, fits: true }]);
    const before = await stands();
    // Not let in: the steps of asking, and no more.
    expect(ann.rt.online.join({ address: 'here', password: 'no' })).toBeNull();
    await party.run(0.5);
    expect(ann.rt.online.view()).toMatchObject({ state: 'alone', ended: { code: 'password' } });
    expect(ann.rt.online.api.games.map((g: Any) => g.name)).toEqual(['Game 19']);
    const asked = await stands();
    expect(asked[0]).toBe(before[0]);
    expect(asked[1]! - before[1]!).toBeLessThan(0.4 / DT);
    // Let in: the server's game waits for nobody.
    expect(ann.rt.online.join({ address: 'here', password: 'open' })).toBeNull();
    await party.until('ann is in', () => ann.state === 'in' && ann.character(1) !== null);
    ann.hold = { move: stick(1) };
    await party.run(0.5);
    ann.hold = {};
    expect(server.at('hero-1')![0]!).toBeGreaterThan(0.5);
    // Out again: her own game is back at its start, and paused as before.
    const run = now()[0]!;
    ann.rt.online.leave();
    await party.run(0.1);
    const out = await stands();
    expect([out[0], ann.state, ann.rt.isPaused]).toEqual([run + 1, 'alone', true]);
    expect(far(ann.at('hero-1'), [0, STAND_Y, 0])).toBeLessThan(0.02);
    ann.rt.setPaused(false);
    await party.run(0.2);
    expect(now()[1]).toBeGreaterThan(out[1]!);
    nothingWrong(server, ann);
  });

  it('go to the next level together, and who joins later finds it', async () => {
    party = await Party.of({
      settings: SETTINGS,
      content: PLAYERS,
      scenes: [
        { sceneId: 'scene-main', start: true, entities: [FLOOR, HERO, door('door-1', [4, 1, 0], { scene: 'scene-two', spawn: 'spawn-two', unload: ['scene-main'] })] },
        { sceneId: 'scene-two', entities: [box('floor-two', [200, -0.5, 0], [30, 0.5, 30]), spawnAt('spawn-two', [200, STAND_Y, 0]), { id: 'hero-two', components: { transform: T([190, STAND_Y, 5]), controller: {} } }] },
      ],
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const copy = server.character(2)!;
    // The copy walks through the door: both are taken along.
    bob.hold = { move: stick(1) };
    await party.until('they are in the next level', () => [server, ann, bob].every((m) => m.rt.sceneSet().status['scene-two'] === 'loaded' && m.rt.sceneSet().status['scene-main'] === 'unloaded'));
    bob.hold = {};
    await party.run(1);
    for (const m of [server, ann, bob]) {
      // The level brings the first player another character; the copy came along.
      expect([m.character(1), m.character(2)]).toEqual(['hero-two', copy]);
      expect(m.at(copy)![0]!).toBeGreaterThan(185);
      expect(far(m.at('hero-two'), m.at(copy))).toBeLessThan(2);
      expect(far(m.at(copy), bob.at(copy))).toBeLessThan(0.02);
    }
    const cid = await party.player('cid');
    await party.gather(cid);
    await party.run(0.5);
    expect([cid.character(1), cid.character(2)]).toEqual(['hero-two', copy]);
    const c = cid.character(3)!;
    expect(cid.at(c)![0]!).toBeGreaterThan(185);
    for (const m of [server, ann, bob]) expect(far(m.at(c), cid.at(c))).toBeLessThan(0.02);
    nothingWrong(server, ann, bob, cid);
  });

  it('start over together when the server does, and see a level that is loaded again', async () => {
    party = await Party.of({
      settings: SETTINGS,
      content: PLAYERS,
      scenes: [
        { sceneId: 'scene-main', start: true, entities: [FLOOR, HERO, spawnAt('spawn-1', [0, STAND_Y, 0])] },
        { sceneId: 'scene-more', entities: [{ id: 'crate', components: { transform: T([5, 3, 5]), collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }, physicsBody: {} } }] },
      ],
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    await party.gather(ann);
    server.rt.requestScene('load', 'scene-more');
    await party.until('the crate is there', () => ann.at('crate') !== null && ann.at('crate')![1]! < 0.6);
    ann.hold = { move: stick(1) };
    await party.run(1);
    ann.hold = {};
    // The scene again: its crate falls anew on both.
    server.rt.requestScene('unload', 'scene-more');
    await party.until('the crate is gone', () => ann.at('crate') === null);
    server.rt.requestScene('load', 'scene-more');
    await party.until('the crate is back', () => ann.at('crate') !== null);
    await party.run(1.5);
    expect(far(ann.at('crate'), server.at('crate'))).toBeLessThan(0.02);
    // A player asks for a new game: everybody starts over, and stays in.
    const x = ann.at('hero-1')![0]!;
    expect(x).toBeGreaterThan(1.5);
    ann.rt.queueUiEvent({ kind: 'restart', doc: '', widget: '', name: '' });
    await party.until('the run started over', () => server.rt.runStart().run === 1 && ann.state === 'in' && Math.abs(ann.at('hero-1')![0]!) < 0.5);
    await party.run(0.5);
    expect(seats(server)).toEqual([[1, 'ann', false]]);
    expect(far(ann.at('hero-1'), server.at('hero-1'))).toBeLessThan(0.02);
    expect([server.at('crate'), ann.at('crate')]).toEqual([null, null]);
    nothingWrong(server, ann);
  });

  it('begin in the level the server begins in, without the start scene it leaves out', async () => {
    party = await Party.of({
      settings: SETTINGS,
      content: { ...PLAYERS, uiDocuments: [{ uiDocumentId: 'title', name: 'Title', root: { id: 'root', type: 'panel', children: [] } }] },
      scenes: [
        { sceneId: 'scene-title', start: true, entities: [{ id: 'title', components: { transform: T([0, 0, 0]), behavior: { behaviorId: 'title', values: {} } } }] },
        { sceneId: 'scene-level', entities: [box('ground', [50, -0.5, 0], [30, 0.5, 30]), { id: 'hero-level', components: { transform: T([50, STAND_Y, 0]), controller: {} } }] },
      ],
      scripts: { title: script("ctx.ui.show('title'); ctx.ui.set('title.open', true);") },
    });
    const server = await party.serve({}, { startScene: 'scene-level' });
    const ann = await party.player('ann');
    await party.run(0.2);
    const scenes = (m: Machine): string[] => Object.entries(m.rt.sceneSet().status).filter(([, s]) => s !== 'unloaded').map(([id]) => id);
    const shown = (m: Machine): string[] => m.rt.uiView().shown.map((d: Any) => d.doc);
    expect([scenes(server), scenes(ann)]).toEqual([['scene-level'], ['scene-title']]);
    expect([shown(server), shown(ann)]).toEqual([[], ['title']]);
    const seen = new Set<string>();
    ann.rt.online.join({ address: 'here' });
    await party.until('ann is let in', () => ann.state === 'loading');
    // From the moment she is in the server's game, its scenes are all she sees on her way into it.
    for (let i = 0; i < 20 && ann.state !== 'in'; i += 1) {
      await party.run(0.05);
      for (const id of [...scenes(ann), ...shown(ann)]) seen.add(id);
    }
    await party.run(0.5);
    expect([...seen]).toEqual(['scene-level']);
    expect([ann.rt.readEnvironmentBlend()?.scene?.active, ann.character(1)]).toEqual(['scene-level', 'hero-level']);
    expect(far(ann.at('hero-level'), [50, STAND_Y, 0])).toBeLessThan(0.05);
    // A new run begins there again, and leaving leads back to one's own start.
    server.rt.queueUiEvent({ kind: 'restart', doc: '', widget: '', name: '' });
    await party.until('the run started over', () => server.rt.runStart().run === 1 && ann.state === 'in');
    expect([scenes(server), scenes(ann)]).toEqual([['scene-level'], ['scene-level']]);
    ann.rt.online.leave();
    await party.run(0.2);
    expect([scenes(ann), shown(ann)]).toEqual([['scene-title'], ['title']]);
    nothingWrong(server, ann);
  });

  it('ride on what the server moves, two at one machine too, and a recording of it plays the same', async () => {
    party = await Party.of({
      entities: [FLOOR, { id: 'hero-1', components: { transform: T([0, 1.41, 0]), controller: {} } }, { id: 'hero-2', components: { transform: T([1, 1.41, 0]), controller: { player: 2 } } }, box('lift', [0, 0.25, 0], [3, 0.25, 3], { mover: { waypoints: [[8, 0, 0]], speed: 1, mode: 'pingpong' } })],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: { idle: script('') },
    });
    const server = await party.serve();
    const duo = await party.player('duo');
    const eve = await party.player('eve');
    if (duo.rt.online.join({ address: 'here', names: ['Di', 'Do'] }) !== null) throw new Error('not joined');
    await party.until('both are in', () => duo.state === 'in' && duo.character(2) !== null);
    await party.gather(eve);
    expect(seats(server)).toEqual([[1, 'duo', false], [2, 'duo.2', false], [3, 'eve', false]]);
    duo.others = { 2: { move: stick(0, 1) } };
    await party.run(1);
    duo.others = {};
    await party.run(2);
    for (const m of [server, duo, eve]) {
      const lift = m.at('lift')!;
      expect(lift[0]).toBeGreaterThan(1);
      // They stand on it, each where they stood on their own machine.
      for (const id of ['hero-1', 'hero-2']) {
        const [here, there] = [m.at(id)!, duo.at(id)!];
        const [on, off] = [here.map((v, i) => v - lift[i]!), there.map((v, i) => v - duo.at('lift')![i]!)];
        expect(far(on, off), id).toBeLessThan(0.03);
      }
    }
    nothingWrong(server, duo, eve);
    // What each ran on is all it takes: no connection, the same game.
    for (const m of [server, duo, eve]) {
      const again = await party.replay(m);
      expect(again.errors()).toEqual([]);
      const at = (x: Machine): Any => ['hero-1', 'hero-2', x.character(3)!, 'lift'].map((id) => [id, x.at(id)]);
      expect(at(again)).toEqual(at(m));
      expect(seats(again)).toEqual(seats(m));
      await again.game.dispose();
    }
  });
});
