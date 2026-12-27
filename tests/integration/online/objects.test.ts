/**
 * What scripts and gameplay parts do to objects and to the game while others
 * play in it: it happens once, on the machine it belongs to, and everybody
 * has it the same, whoever did it and whenever they came.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { box, DT, FRIEND, Party, STAND_Y, stick, T, type Any, type Machine } from './kit';

const FLOOR = box('floor', [0, -0.5, 0], [60, 0.5, 60]);
const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const spawnAt = (id: string, at: number[]): Any => ({ id, components: { transform: T(at), playerSpawn: {} } });
const scripted = (behaviorId: string): Any => ({ behavior: { behaviorId, values: {} } });
/** A script that does this in every step's intent phase; `once(key)` is true the first time. */
const does = (step: string): { text: string; owns: string[] } => ({
  owns: [],
  text: `export default { instantiate() { return { seen: {} }; }, step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const once = (key) => state.seen[key] === undefined && (state.seen[key] = true);
    const { game, health, look, save, signals, input, spawn, destroy } = ctx;
    ${step}
  } };\n`,
});
/** The players' character, with a script. */
const PLAYER = { ...FRIEND, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {}, health: { max: 5 }, ...scripted('player') } }] };
const PLAYERS = { players: { max: 4, character: 'friend' }, prefabs: [PLAYER] };

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});

const nothingWrong = (...machines: Machine[]): void => {
  for (const m of machines) expect([m.errors(), m.problems]).toEqual([[], []]);
};
/** A button pressed for one step. */
async function tap(m: Machine, action: string): Promise<void> {
  m.hold = { [action]: { v: 1, p: 'pressed' } };
  await party!.run(DT);
  m.hold = {};
}
const counters = (m: Machine): Record<string, number> => m.rt.gameCounters().counters;
const hidden = (m: Machine, id: string): boolean => m.rt.hiddenEntities().has(id);

describe('what happens to objects in a game played together', () => {
  it('counts once what one script does, wherever it runs, and what every machine does by itself', async () => {
    party = await Party.of({
      entities: [FLOOR, spawnAt('spawn-1', [0, STAND_Y, 0]), { id: 'director', components: { transform: T([0, -5, 0]), ...scripted('director') } }],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        // Runs on the machine of its player.
        player: does(`if (input.pressed('interact')) { game.add('coins', 1); save.set('last', ctx.players.of(ctx.entityId).name); }`),
        // Runs on every machine.
        director: does(`if (ctx.stepIndex % 60 === 0) game.add('ticks', 1); if (once('began')) save.set('began', true);`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const before = counters(server)['ticks']!;
    await tap(ann, 'interact');
    await tap(bob, 'interact');
    await tap(bob, 'interact');
    await party.run(2);
    expect(counters(server)['coins']).toBe(3);
    // One and the same count: each half second once.
    expect(counters(server)['ticks']! - before).toBeGreaterThanOrEqual(4);
    expect(counters(server)['ticks']! - before).toBeLessThanOrEqual(5);
    await party.run(0.2);
    for (const m of [ann, bob]) expect(counters(m)['coins']).toBe(3);
    for (const m of [ann, bob]) expect(Math.abs(counters(m)['ticks']! - counters(server)['ticks']!)).toBeLessThanOrEqual(1);
    // Who comes later has it all.
    const cat = await party.player('cat');
    await party.gather(cat);
    await party.run(0.3);
    expect(counters(cat)['coins']).toBe(3);
    nothingWrong(server, ann, bob, cat);
  });

  it('changes an object where it is decided: health, looks, what is seen and on, told to who is there and who comes', async () => {
    party = await Party.of({
      entities: [
        FLOOR,
        spawnAt('spawn-1', [0, STAND_Y, 0]),
        { id: 'crate', components: { transform: T([5, 0.5, 0]), box: { size: [1, 1, 1] }, health: { max: 4 } } },
        // Nobody's: every machine has its own.
        { id: 'gate', components: { transform: T([8, 0.5, 0]), box: { size: [1, 1, 1] } } },
        { id: 'lamp', components: { transform: T([9, 0.5, 0]), box: { size: [1, 1, 1] } } },
        { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, ...scripted('keeper') } },
      ],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        player: does(`
          if (input.pressed('interact')) health.damage('crate', 1, ctx.entityId);
          if (input.pressed('jump')) { look.set('crate', { tint: '#ff0000' }); ctx.entity('gate').set('object', { visible: false }); }
        `),
        // The server's alone.
        keeper: does(`if (ctx.stepIndex === 600) ctx.entity('lamp').set('object', { active: false });`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    await tap(ann, 'interact');
    await tap(bob, 'interact');
    const all = [server, ann, bob];
    const saw = all.map(() => 0);
    await party.run(0.5, () => all.forEach((m, i) => (saw[i]! += m.rt.blocks.primitives.healthEvents().filter((e: Any) => e.entity === 'crate' && e.type === 'damaged').length)));
    const crate = (m: Machine): Any => m.rt.healthsView()['crate'].current;
    expect(all.map(crate)).toEqual([2, 2, 2]);
    expect(saw).toEqual([2, 2, 2]);
    await tap(ann, 'jump');
    await party.run(1.5);
    expect(all.map((m) => m.rt.entityLooks().get('crate')?.tint)).toEqual(['#ff0000', '#ff0000', '#ff0000']);
    expect(all.map((m) => hidden(m, 'gate'))).toEqual([true, true, true]);
    await party.until('the keeper switched the lamp off', () => all.every((m) => m.rt.inactiveEntities().has('lamp')));
    const cat = await party.player('cat');
    await party.gather(cat);
    await party.run(0.5);
    expect([crate(cat), cat.rt.entityLooks().get('crate')?.tint, hidden(cat, 'gate'), cat.rt.inactiveEntities().has('lamp')]).toEqual([2, '#ff0000', true, true]);
    nothingWrong(server, ann, bob, cat);
  });

  it('makes a copy once for everybody, whoever asks for it, and leaves what is a machine\'s own to it', async () => {
    const prefab = (prefabId: string, components: Any): Any => ({ prefabId, displayName: prefabId, createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), box: { size: [0.5, 0.5, 0.5] }, ...components } }] });
    party = await Party.of({
      entities: [
        FLOOR,
        spawnAt('spawn-1', [0, STAND_Y, 0]),
        { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, ...scripted('keeper') } },
        { id: 'director', components: { transform: T([0, -5, 0]), ...scripted('director') } },
      ],
      settings: SETTINGS,
      content: { ...PLAYERS, prefabs: [PLAYER, prefab('coin', { collectible: { counter: 'coins', size: [1, 1, 1] } }), prefab('bomb', { sharing: { by: 'player' }, ...scripted('bomb') }), prefab('chest', { health: { max: 2 } }), prefab('spark', {})] },
      scripts: {
        // A bomb and a chest a player asks for: the first stays theirs, the second is the server's.
        player: does(`
          if (input.pressed('interact')) { spawn('bomb', { position: [2, 1, 0] }); state.chest = spawn('chest', { position: [0, 1, 3] }); }
          if (input.pressed('jump')) destroy(state.chest);
        `),
        bomb: { text: `export default { instantiate() { return { at: 1 }; }, step(state, ctx) { if (ctx.phase === 'transform') ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { y: (state.at += 0.01) } }); } };\n` },
        keeper: does(`if (signals.on('drop')) spawn('coin', { position: [0, 1, -3] });`),
        // On every machine, each for itself.
        director: does(`if (once('spark')) spawn('spark', { position: [4, 1, 0] });`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const all = [server, ann, bob];
    const copies = (m: Machine, prefabId: string): string[] => [...m.rt.entities.spawned.values()].filter((e: Any) => e.components.prefab?.prefabId === prefabId).map((e: Any) => e.id).sort();
    for (const m of all) expect(copies(m, 'spark')).toHaveLength(1);
    await tap(ann, 'interact');
    // It is there at once where it was asked for and is that machine's.
    await party.run(DT);
    expect([copies(ann, 'bomb').length, copies(ann, 'chest').length]).toEqual([1, 0]);
    await party.run(0.5);
    const [bomb] = copies(ann, 'bomb');
    const [chest] = copies(server, 'chest');
    for (const m of all) expect([copies(m, 'bomb'), copies(m, 'chest')]).toEqual([[bomb], [chest]]);
    expect([server, ann, bob].map((m) => m.rt.online.away.has(bomb!))).toEqual([true, false, true]);
    expect([server, ann, bob].map((m) => m.rt.online.away.has(chest!))).toEqual([false, true, true]);
    // Its script runs where it is decided; the others see where it goes.
    const y = ann.at(bomb!)![1]!;
    expect(y).toBeGreaterThan(1.3);
    for (const m of [server, bob]) expect(y - m.at(bomb!)![1]!).toBeLessThan(0.5);
    await tap(ann, 'jump');
    await party.run(0.5);
    for (const m of all) expect(copies(m, 'chest')).toEqual([]);
    // Who comes later gets what there is.
    const cat = await party.player('cat');
    await party.gather(cat);
    await party.run(0.3);
    expect([copies(cat, 'bomb'), copies(cat, 'chest'), copies(cat, 'spark').length]).toEqual([[bomb], [], 1]);
    nothingWrong(server, ann, bob, cat);
  });

  it('begins a character anew with whoever comes to play it, on every machine, and never runs its scripts without them', async () => {
    const begins = (step: string): { text: string; owns: string[] } => ({
      owns: [],
      text: `export default {
        instantiate() { return { began: false }; },
        onDestroy(_s, ctx) { ctx.log('info', 'goes'); },
        step(s, ctx) {
          if (ctx.phase !== 'intent') return;
          if (!s.began) ctx.log('info', 'plays ' + ctx.players.of(ctx.entityId)?.slot + ' ' + ctx.online.state);
          s.began = true;
          ${step}
        },
      };\n`,
    });
    party = await Party.of({
      entities: [
        FLOOR,
        { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {}, health: { max: 5 }, ...scripted('hero') } },
        { id: 'hat', parentId: 'hero-1', components: { transform: T([0, 1, 0]), light: { type: 'point', color: '#ffffff', intensity: 2, range: 4 }, ...scripted('hat') } },
      ],
      settings: SETTINGS,
      content: PLAYERS,
      scripts: {
        player: begins(''),
        hat: begins(''),
        hero: begins(`
          if (!ctx.input.pressed('interact')) return;
          ctx.health.damage(ctx.entityId, 3);
          ctx.entity('hat').set('light', { intensity: 7 });
          ctx.entity('hat').set('object', { visible: false });
        `),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    /** What a script said while its machine was in the server's game. */
    const said = (m: Machine, id: string): string[] => m.rt.getDiagnostics().diagnostics.errors.filter((e: Any) => e.code === 'behavior_log' && e.moduleId === `thirdlight.behavior:${id}`).map((e: Any) => e.message).filter((text: string) => !text.endsWith(' alone'));
    const is = (m: Machine): Any[] => [m.rt.healthsView()['hero-1'].current, m.rt.lightOverrides().get('hat')?.intensity ?? 2, !m.rt.blocks.isHidden('hat')];
    const worn = [2, 7, false];
    const fresh = [5, 2, true];
    await party.gather(ann, bob);
    await tap(ann, 'interact');
    await party.run(0.5);
    expect([server, ann, bob].map(is)).toEqual([worn, worn, worn]);
    expect([said(ann, 'hero'), said(ann, 'hat'), said(ann, 'player'), said(bob, 'hero'), said(bob, 'player')]).toEqual([['plays 1 in'], ['plays 1 in'], [], [], ['plays 2 in']]);
    ann.rt.online.leave();
    await party.run(0.5);
    expect([server, bob].map(is)).toEqual([fresh, fresh]);
    // The last word of its scripts is said once: by the server, which had it last.
    expect([said(server, 'hero'), said(server, 'hat'), said(bob, 'hero')]).toEqual([['goes'], ['goes'], []]);
    const eve = await party.player('eve');
    await party.gather(eve);
    await party.run(0.5);
    expect([server, bob, eve].map((m) => [m.character(1), ...is(m)])).toEqual([server, bob, eve].map(() => ['hero-1', ...fresh]));
    await tap(eve, 'interact');
    await party.run(0.5);
    expect([server, bob, eve].map(is)).toEqual([worn, worn, worn]);
    expect(said(eve, 'hero')).toEqual(['plays 1 in']);
    nothingWrong(server, ann, bob, eve);
  });

  it('counts a hit once, as the player saw it, and gives a thing to the first who takes it', async () => {
    const sword = { ...PLAYER, entityCount: 2, depth: 2, entities: [{ localId: 'root', components: { ...PLAYER.entities[0]!.components, controller: { faceMovement: true } } }, { localId: 'sword', parentLocalId: 'root', components: { transform: T([0, 0, 1]), hitbox: { size: [0.4, 0.4, 1], damage: 1 } } }] };
    party = await Party.of({
      entities: [
        FLOOR,
        spawnAt('spawn-1', [0, STAND_Y, 0]),
        { id: 'enemy', components: { transform: T([0, 1, 6]), hitbox: { size: [1, 2, 1], damage: 2 }, health: { max: 9 } } },
        { id: 'coin', components: { transform: T([4, 1, 0]), collectible: { counter: 'coins', size: [1, 1, 1], onCollect: 'got' } } },
        { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, ...scripted('keeper') } },
      ],
      settings: SETTINGS,
      content: { ...PLAYERS, prefabs: [sword] },
      scripts: { player: does(''), keeper: does(`if (signals.on('got')) game.add('heard', 1);`) },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const all = [server, ann, bob];
    const a = server.character(1)!;
    const life = (m: Machine, id: string): number => m.rt.healthsView()[id].current;
    // Her sword reaches the enemy first; walking on, she runs into it.
    ann.hold = { move: stick(0, -1) };
    await party.until('the sword met the enemy', () => life(ann, 'enemy') < 9, 5);
    await party.until('she ran into it', () => life(ann, a) < 5, 5);
    ann.hold = {};
    await party.run(0.5);
    expect(all.map((m) => [life(m, 'enemy'), life(m, a)])).toEqual([[8, 3], [8, 3], [8, 3]]);
    // Bob takes the coin: it is gone for everybody and counted once.
    bob.hold = { move: stick(1) };
    await party.until('the coin is taken', () => hidden(server, 'coin'), 5);
    bob.hold = {};
    await party.run(0.5);
    expect(all.map((m) => [hidden(m, 'coin'), m.rt.blocks.primitives.isCollected('coin'), counters(m)['coins'], counters(m)['heard']])).toEqual([[true, true, 1, 1], [true, true, 1, 1], [true, true, 1, 1]]);
    nothingWrong(...all);
  });

  it('puts on every screen what the server\'s objects show, leaves a player\'s own alone, and lets everybody hear a signal', async () => {
    party = await Party.of({
      entities: [
        FLOOR,
        spawnAt('spawn-1', [0, STAND_Y, 0]),
        { id: 'gate', components: { transform: T([8, 1, 0]), box: { size: [1, 1, 1] } } },
        { id: 'keeper', components: { transform: T([0, -5, 0]), sharing: {}, ...scripted('keeper') } },
        { id: 'director', components: { transform: T([0, -5, 0]), ...scripted('director') } },
      ],
      settings: SETTINGS,
      content: {
        ...PLAYERS,
        timelines: [{ timelineId: 'raise', name: 'Raise', duration: 0.5, slots: [{ name: 'gate', entity: 'gate' }], tracks: [{ trackId: 'move', type: 'transform', target: 'gate', keys: [{ time: 0, position: [8, 1, 0] }, { time: 0.5, position: [8, 4, 0] }] }] }],
      },
      scripts: {
        player: does(`
          if (input.pressed('interact')) { signals.emit('lever'); ctx.ui.set('hint', 'pulled'); }
        `),
        keeper: does(`if (signals.on('lever')) { ctx.ui.set('wave', 2); ctx.timeline.play('raise'); game.add('levers', 1); }`),
        // Everybody's own: what they heard.
        director: does(`if (signals.on('lever')) ctx.ui.set('heard', true);`),
      },
    });
    const server = await party.serve();
    const ann = await party.player('ann');
    const bob = await party.player('bob');
    await party.gather(ann, bob);
    const all = [server, ann, bob];
    await tap(ann, 'interact');
    await party.run(1.2);
    const values = (m: Machine): Any => m.rt.uiView().model;
    const hint = (m: Machine): unknown => values(m)['hint'] ?? m.rt.uiView().players?.map((p: Any) => p.model['hint'] ?? null).join() ?? null;
    expect(all.map((m) => [values(m)['wave'], values(m)['heard'], hint(m)])).toEqual([[2, true, null], [2, true, 'pulled'], [2, true, null]]);
    expect(counters(bob)['levers']).toBe(1);
    // Every machine plays the timeline itself; who comes later finds the gate where it ended.
    for (const m of all) expect(m.at('gate')![1]).toBeCloseTo(4, 3);
    const cat = await party.player('cat');
    await party.gather(cat);
    await party.run(0.5);
    expect([values(cat)['wave'], values(cat)['heard'] ?? null, cat.at('gate')![1]]).toEqual([2, null, expect.closeTo(4, 2)]);
    nothingWrong(...all, cat);
    // Each machine's part of it plays again from its recording alone.
    for (const m of [...all, cat]) {
      const again = await party.replay(m);
      const seen = (x: Machine): Any => [values(x), counters(x), x.at('gate'), x.rt.healthsView()];
      expect(seen(again)).toEqual(seen(m));
      expect(again.errors()).toEqual([]);
      await again.game.dispose();
    }
  });
});
