/**
 * Several players in one game through the production composition: placed
 * characters that wait for their player, players who join beside the others
 * and leave again, copies of the project's character prefab, each moved by
 * their own input only, scripts that read their own player's input, tell a
 * player to drive something else and hear who came and went. Every step's
 * digest agrees in page and worker.
 */
import { describe, expect, it } from 'vitest';

import { box, FRIEND, join, leave, level, play, pressed, STAND_Y, stick, T, type Any, type Happens, type Level } from './kit';

/** Notes who plays every 10 steps, and everybody who came and went. */
const WATCH = `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    const seat = (p) => [p.slot, p.name, p.local, p.entityId === null ? null : p.entityId.startsWith('spawn-') ? 'copy' : p.entityId, p.entityId === null ? null : spot(ctx, p.entityId)];
    for (const p of ctx.players.joined) note(ctx, 'joined', [ctx.stepIndex, ...seat(p)]);
    for (const p of ctx.players.left) note(ctx, 'left', [ctx.stepIndex, p.slot, p.name]);
    for (const e of ctx.events ?? []) if (e.trigger !== undefined) note(ctx, 'gate', [e.type, e.by]);
    if (ctx.stepIndex % 10 === 0) note(ctx, 'log' + Math.floor(ctx.stepIndex / 100), [ctx.stepIndex, ...ctx.players.list.map(seat)]);
  },
};
`;
const watcher = { id: 'watcher', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'watch', values: {} } } };
const base = (extra: Partial<Level> = {}): Level => ({ entities: level([watcher]), players: { max: 4, character: 'friend' }, scripts: { watch: WATCH }, ...extra });

/** The players the watcher noted at a step, by slot: [slot, name, local, object, position]. */
const seatsAt = (notes: Record<string, Any[]>, step: number): Any[] => (notes[`log${Math.floor(step / 100)}`] ?? []).find((r) => r[0] === step)?.slice(1) ?? [];
const seat = (notes: Record<string, Any[]>, step: number, slot: number): Any => seatsAt(notes, step).find((s) => s[0] === slot);

describe('players who join and leave', () => {
  it('come in beside the first on their own character, move by their own input only, and go; page and worker agree', async () => {
    const at = (s: number): Happens => ({
      ...(s === 30 ? { roster: [join(2, 'Bo'), join(3, 'Cy')] } : s === 260 ? { roster: [leave(2), leave(3)] } : {}),
      ...(s >= 60 && s < 120 ? { own: { move: stick(1) } } : {}),
      ...(s >= 120 && s < 180 ? { others: { 2: { move: stick(0, 1) } } } : s >= 180 && s < 240 ? { others: { 3: { move: stick(0, -1) }, 2: {} } } : {}),
    });
    const seen: Record<number, string[]> = {};
    const single = await play('single', base(), 330, at, (h, step) => {
      if (step === 20 || step === 100 || step === 300) seen[step] = [...(h.rt as Any).hiddenEntities()];
    });
    expect(single.errors).toEqual([]);
    // Nobody but the first is there at the start: the second's placed character is not in the game.
    expect(seatsAt(single.notes, 20).map((s) => s[0])).toEqual([1]);
    expect(seen).toEqual({ 20: ['hero-2'], 100: [], 300: ['hero-2'] });
    // They joined together at the start of the step after the recorded entry: the second on their placed character, the third as a copy, on different sides of the first.
    const [bo, cy] = single.notes['joined']!;
    expect([bo.slice(0, 5), cy.slice(0, 5)]).toEqual([[31, 2, 'Bo', true, 'hero-2'], [31, 3, 'Cy', true, 'copy']]);
    for (const [, , , , , p] of [bo, cy]) expect(Math.hypot(p[0], p[2])).toBeCloseTo(0.95, 2);
    expect(bo[5][0] * cy[5][0]).toBeLessThan(0);
    // The first walks to the right alone, then the second away from the view, then the third towards it.
    const [x1, z2, z3] = [seat(single.notes, 50, 1)[4][0], seat(single.notes, 50, 2)[4][2], seat(single.notes, 50, 3)[4][2]];
    expect(seat(single.notes, 120, 1)[4][0]).toBeGreaterThan(x1 + 0.7);
    expect(seat(single.notes, 120, 2)[4][2]).toBeCloseTo(z2, 2);
    expect(seat(single.notes, 190, 2)[4][2]).toBeLessThan(z2 - 0.7);
    expect(seat(single.notes, 180, 3)[4][2]).toBeCloseTo(z3, 2);
    expect(seat(single.notes, 250, 3)[4][2]).toBeGreaterThan(z3 + 0.7);
    expect(seat(single.notes, 250, 1)[4][0]).toBeCloseTo(seat(single.notes, 150, 1)[4][0], 2);
    // They went: the placed character waits again, the copy is gone.
    expect(single.notes['left']).toEqual([[261, 2, 'Bo'], [261, 3, 'Cy']]);
    expect(seatsAt(single.notes, 300).map((s) => s[0])).toEqual([1]);
    const worker = await play('worker', base(), 330, at);
    expect(worker.errors).toEqual([]);
    // The worker's last step may still be on its way.
    expect(worker.digests.length).toBeGreaterThan(single.digests.length - 5);
    expect(worker.digests).toEqual(single.digests.slice(0, worker.digests.length));
  }, 60_000);

  it('arrive round the spawn where the project says so: the first at it, the others on sides of their own', async () => {
    const spawn = { id: 'spawn-at', components: { transform: T([4, STAND_Y, 0]), playerSpawn: {} } };
    const entities = [box('floor-1', [0, -0.5, 0], [40, 0.5, 40]), spawn, watcher];
    const { notes, errors } = await play('single', base({ entities, players: { max: 4, start: 3, character: 'friend', arrive: 'spawn' } }), 40, () => ({}));
    expect(errors).toEqual([]);
    expect(seatsAt(notes, 30).map((s) => Math.round(s[4][0] * 100) / 100)).toEqual([4, 4.95, 3.05]);
  }, 60_000);

  it('a placed character is no player to a trigger until somebody plays it', async () => {
    const gate = { id: 'gate-1', components: { transform: T([12, 1, 0]), trigger: { size: [2, 2, 2], signal: 'gate' }, behavior: { behaviorId: 'watch', values: {} } } };
    const level1 = base({ entities: level([gate]) });
    const run = await play('single', level1, 160, (s) => (s === 60 ? { roster: [join(2)] } : {}));
    // It came in beside the first player, so it never was in the gate.
    expect(run.notes['gate']).toBeUndefined();
    const stays = await play('single', { ...level1, players: { max: 4, character: 'friend', unplayed: 'stay' } }, 60, () => ({}));
    expect(stays.notes['gate']).toEqual([['enter', 'hero-2']]);
  }, 60_000);

  it('who leaves the game inside a trigger has left that too, a copy and the last of all included', async () => {
    const gate = { id: 'gate-1', components: { transform: T([0, 1, 0]), trigger: { size: [6, 2, 6], signal: 'gate', exitSignal: 'empty' }, behavior: { behaviorId: 'watch', values: {} } } };
    const empty = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) { if (ctx.phase === 'intent' && ctx.signals.on('empty')) note(ctx, 'empty', ctx.stepIndex); },
      };`;
    const door = { id: 'door', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'empty', values: {} } } };
    // (One player stands far off in the meantime: an empty game is one where nobody is in any trigger either.)
    const leaves: Record<number, readonly Any[]> = { 20: [join(2), join(3)], 60: [leave(3)], 80: [leave(1)], 100: [leave(2)] };
    const run = await play('single', base({ entities: level([gate, door]), scripts: { watch: WATCH, empty } }), 140, (s) => (leaves[s] !== undefined ? { roster: leaves[s] } : {}));
    expect(run.errors).toEqual([]);
    const kinds = run.notes['gate']!.map(([type, by]) => [type, by.startsWith('spawn-') ? 'copy' : by]);
    expect(kinds).toEqual([['enter', 'hero-1'], ['enter', 'hero-2'], ['enter', 'copy'], ['exit', 'copy'], ['exit', 'hero-1'], ['exit', 'hero-2']]);
    // Only the last of them leaves it empty.
    expect(run.notes['empty']).toEqual([102]);
  }, 60_000);

  it('somebody who takes a number in the step it is given back is somebody new: their character, what they drive, their interface and their mouse', async () => {
    const boss = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          const n = ctx.stepIndex;
          if (n === 40) ctx.players.drive(2, 'cart');
          if (n === 41) ctx.players.get(1).ui.set('coat', 'red');
          for (const p of ctx.players.list) if ([90, 105, 135].includes(n)) note(ctx, 'own' + p.slot, [n, p.name, p.input.pointer()?.x ?? null, p.input.pointerHeld('left'), p.ui.get('coat') ?? null]);
        },
      };`;
    const cart = { id: 'cart', components: { transform: T([3, 1, 0]), behavior: { behaviorId: 'boss', values: {} } } };
    const at = (s: number): Happens => ({
      ...(s === 20 ? { roster: [join(2, 'Bo'), join(3, 'Cy')] } : {}),
      // Two swaps in one step, then the first: whoever sits down there is not the first any more.
      ...(s === 100 ? { roster: [leave(2), join(2, 'Di'), leave(3), join(3, 'Ed')] } : s === 120 ? { roster: [leave(1), join(1, 'Flo')] } : {}),
      ...(s >= 30 && s < 90 ? { others: { 3: { move: stick(-1) } } } : { others: { 1: {}, 2: {}, 3: {} } }),
      ...(s === 50 ? { pointer: { x: 0.8, y: 0.5, buttons: 1 } } : {}),
    });
    const game = base({ entities: level([watcher, cart]), scripts: { watch: WATCH, boss } });
    const run = await play('single', game, 160, at);
    expect(run.errors).toEqual([]);
    expect(run.notes['left']).toEqual([[101, 2, 'Bo'], [101, 3, 'Cy'], [121, 1, '']]);
    expect(run.notes['joined']!.slice(2).map((j) => j.slice(0, 5))).toEqual([[101, 2, 'Di', true, 'hero-2'], [101, 3, 'Ed', true, 'copy'], [121, 1, 'Flo', true, 'hero-1']]);
    // Bo drove the cart and Cy walked away; who came instead stands beside the first on their own feet.
    expect(seat(run.notes, 90, 2)[3]).toBe('cart');
    expect(seat(run.notes, 90, 3)[4][0]).toBeLessThan(-1.5);
    for (const slot of [2, 3]) expect(Math.hypot(seat(run.notes, 110, slot)[4][0], seat(run.notes, 110, slot)[4][2]), `player ${slot}`).toBeLessThan(1.2);
    // The first's mouse and coat went with them.
    expect(run.notes['own1']).toEqual([[90, '', 0.8, true, 'red'], [105, '', 0.8, true, 'red'], [135, 'Flo', null, false, null]]);
    expect(run.notes['own2']!.at(-1)).toEqual([135, 'Di', null, false, null]);
    const worker = await play('worker', game, 160, at);
    expect(worker.errors).toEqual([]);
    expect(worker.digests).toEqual(run.digests.slice(0, worker.digests.length));
  }, 60_000);
});

describe('a placed character whose player left', () => {
  /** Counts its own steps, says once who plays it, and at its 30th step hurts itself, puts its hat away and hangs its lamp elsewhere. */
  const self = `
    export default {
      instantiate() { return { n: 0 }; },
      onEnable(s, ctx) { note(ctx, 'life', [ctx.stepIndex, 'on', s.n]); },
      onDisable(s, ctx) { note(ctx, 'life', [ctx.stepIndex, 'off', s.n]); },
      onDestroy(s, ctx) { note(ctx, 'life', [ctx.stepIndex, 'gone', s.n]); },
      step(s, ctx) {
        if (ctx.phase !== 'intent') return;
        if (s.n === 0) ctx.ui.set('who', ctx.players.of(ctx.entityId)?.name ?? null);
        s.n += 1;
        if (s.n !== 30) return;
        ctx.health.damage(ctx.entityId, 3);
        ctx.entity('hat').set('object', { active: false });
        ctx.entity('lamp').set('object', { visible: false });
        ctx.entity('lamp').set('transform', { position: [0, 5, 0] });
        ctx.entity('lamp').set('light', { intensity: 7 });
      },
    };`;
  const look = `
    export default {
      instantiate() { return {}; },
      step(_s, ctx) {
        const n = ctx.stepIndex;
        if (ctx.phase !== 'intent' || ![30, 75, 95, 115, 160].includes(n)) return;
        const of = (id) => ctx.entity(id).get('object');
        note(ctx, 'seen', [n, ctx.health.get('hero-2').current, of('hat').active, of('lamp').visible, spot(ctx, 'lamp')[1], ctx.entity('lamp').get('light').intensity, ctx.players.get(2)?.ui.get('who') ?? null]);
      },
    };`;
  const [one, two, floor] = level();
  const under = (id: string, more: Any): Any => ({ id, parentId: 'hero-2', components: { transform: T([0, 1, 0]), ...more } });
  const game = (unplayed: 'away' | 'stay'): Level => base({
    entities: [
      one, { ...two, components: { ...two.components, health: { max: 5 }, behavior: { behaviorId: 'self', values: {} } } }, floor,
      under('hat', { box: { size: [0.2, 0.2, 0.2], material: { color: '#aa0000' } } }), under('lamp', { light: { type: 'point', color: '#ffffff', intensity: 2, range: 4 } }),
      { id: 'boss', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'look', values: {} } } },
    ],
    players: { max: 4, character: 'friend', unplayed },
    scripts: { self, look },
  });
  const at = (s: number): Happens => ({ ...(s === 20 ? { roster: [join(2, 'Bo')] } : s === 80 ? { roster: [leave(2)] } : s === 100 ? { roster: [join(2, 'Di')] } : {}), others: { 2: {} } });

  it('begins anew with the next one, as a copy made for them: its scripts, its health and what scripts changed on it', async () => {
    const run = await play('single', game('away'), 170, at);
    expect(run.errors).toEqual([]);
    const start = [5, true, true, 1, 2];
    const later = [2, false, false, 5, 7];
    expect(run.notes['seen']).toEqual([[30, ...start, 'Bo'], [75, ...later, 'Bo'], [95, ...start, null], [115, ...start, 'Di'], [160, ...later, 'Di']]);
    expect(run.notes['life']).toEqual([[21, 'on', 0], [81, 'off', 60], [81, 'gone', 60], [101, 'on', 0]]);
    const worker = await play('worker', game('away'), 170, at);
    expect(worker.errors).toEqual([]);
    expect(worker.digests).toEqual(run.digests.slice(0, worker.digests.length));
  }, 60_000);

  it('goes on as it is where it stays in the game without one', async () => {
    const run = await play('single', game('stay'), 170, at);
    expect(run.errors).toEqual([]);
    // (Its scripts run from the start, whoever plays it.)
    expect(run.notes['life']!.map((l) => l[1])).toEqual(['on']);
    expect(run.notes['seen']!.map((s) => s[1])).toEqual([2, 2, 2, 2, 2]);
  }, 60_000);
});

describe('scripts and players', () => {
  it("a script on a player's character reads that player's input, any other the first local player's", async () => {
    const reader = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase === 'intent' && ctx.input.pressed('jump')) note(ctx, 'jumps', [ctx.stepIndex, ctx.entityId, ctx.players.of(ctx.entityId)?.slot ?? 0]);
        },
      };`;
    const reads: Any = { behaviorId: 'reader', values: {} };
    const entities = level([
      { id: 'hat-2', parentId: 'hero-2', components: { transform: T([0, 1, 0]), behavior: reads } },
      { id: 'lamp', components: { transform: T([3, 1, 0]), behavior: reads } },
    ]);
    const run = await play('single', { entities, players: { max: 2, start: 2 }, scripts: { reader } }, 80, (s) => (s === 20 ? { own: { jump: pressed } } : s === 40 ? { others: { 2: { jump: pressed } } } : {}));
    expect(run.errors).toEqual([]);
    expect(run.notes['jumps']).toEqual([[20, 'lamp', 0], [40, 'hat-2', 2]]);
  }, 60_000);

  it("a call that names no player means the character its script is on, placed or a copy; from any other script, the first player's", async () => {
    const hop = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          if (ctx.input.pressed('interact')) ctx.character.impulse([0, 6, 0]);
          if (ctx.stepIndex === 50) note(ctx, 'stands', [ctx.players.of(ctx.entityId)?.slot ?? 0, ctx.physics.characterState().grounded]);
          if (ctx.stepIndex === 70) ctx.emit({ kind: 'character_place', position: [ctx.players.of(ctx.entityId)?.slot ?? 5, 2, 0] });
          if (ctx.stepIndex === 73) note(ctx, 'put', [ctx.players.of(ctx.entityId)?.slot ?? 0, Math.round(spot(ctx, ctx.entityId)[0])]);
        },
      };`;
    const hops: Any = { behaviorId: 'hop', values: {} };
    const entities = level().map((e) => (e.id === 'hero-1' ? { ...e, components: { ...e.components, behavior: hops } } : e));
    const friend = { ...FRIEND, entities: [{ ...FRIEND.entities[0]!, components: { ...FRIEND.entities[0]!.components, behavior: hops } }] };
    const at = (s: number): Happens => (s === 20 ? { roster: [join(3)] } : s === 40 ? { others: { 3: { interact: pressed } } } : {});
    const run = await play('single', { entities, prefabs: [friend], players: { max: 3, character: 'friend' }, scripts: { hop } }, 80, at);
    expect(run.errors).toEqual([]);
    // The third player's copy is in the air by their press alone, and each was put where their own script said.
    expect(run.notes['stands']).toEqual([[1, true], [3, false]]);
    expect(run.notes['put']).toEqual([[1, 1], [3, 3]]);
  }, 60_000);

  it('a script lets somebody join, drive another object and leave', async () => {
    const boss = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent') return;
          const n = ctx.stepIndex;
          if (n === 10) note(ctx, 'said', [ctx.players.join({ name: 'Bo' }), ctx.players.join(), ctx.players.max]);
          if (n === 20) note(ctx, 'said', [ctx.players.drive(1, 'cart'), ctx.players.drive(4, 'cart')]);
          if (n === 21) note(ctx, 'said', [ctx.players.get(1).entityId, ctx.players.of('cart')?.slot, ctx.players.of('hero-1'), ctx.players.nearest([12, 0, 0])?.slot]);
          if (n === 80) ctx.players.drive(1, 'hero-1');
          if (n === 81) note(ctx, 'said', [ctx.players.get(1).entityId, spot(ctx, 'hero-1')[0]]);
          if (n === 130) note(ctx, 'said', [spot(ctx, 'hero-1')[0] > 0.5, ctx.players.leave(2), ctx.players.leave(2)]);
          if (n === 132) note(ctx, 'said', [ctx.players.count, ctx.players.leave(2)]);
        },
      };`;
    const entities = level([{ id: 'cart', components: { transform: T([3, 1, 0]), behavior: { behaviorId: 'boss', values: {} } } }]);
    const run = await play('single', { entities, players: { max: 2 }, scripts: { boss } }, 160, (s) => (s >= 30 ? { own: { move: stick(1) } } : {}));
    expect(run.errors).toEqual([]);
    expect(run.notes['said']).toEqual([
      [2, 0, 2],
      [true, false],
      ['cart', 1, null, 1],
      // The character stood still while its player drove the cart, whatever they pressed.
      ['hero-1', 0],
      [true, true, false],
      [1, false],
    ]);
  }, 60_000);

  it('people bump into each other where any of the players is and beside what one drives, and nowhere else', async () => {
    // One stands on the line another walks to and fro.
    const pair = (name: string, x: number): Any[] => [
      box(`ground-${name}`, [x, -0.5, 0], [8, 0.5, 8]),
      { id: `${name}-stands`, components: { transform: T([x, STAND_Y, 0]), characterBody: {} } },
      { id: `${name}-walks`, components: { transform: T([x - 1.2, STAND_Y, 0.05]), characterBody: {}, patrol: { mode: 'waypoints', waypoints: [[2.4, 0, 0]], speed: 3 } } },
    ];
    const entities = [
      { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
      { id: 'hero-2', components: { transform: T([2, STAND_Y, 0]), controller: { player: 2 } } },
      { id: 'cart', components: { transform: T([600, 1, 5]), behavior: { behaviorId: 'boss', values: {} } } },
      box('floor-1', [0, -0.5, 0], [8, 0.5, 8]),
      ...pair('second', 300),
      ...pair('cart', 600),
      ...pair('nobody', 900),
    ];
    // Where the walker went through the other: while there is one player, once a second has come and is put far away, and while the first drives the cart.
    const boss = `
      const apart = (ctx, name) => { const [a, b] = ['-stands', '-walks'].map((who) => spot(ctx, name + who)); return Math.hypot(a[0] - b[0], a[2] - b[2]); };
      export default {
        instantiate() { return { through: new Set() }; },
        step(state, ctx) {
          if (ctx.phase !== 'intent') return;
          const n = ctx.stepIndex % 200;
          if (ctx.stepIndex === 210) ctx.character.place([300, 1, 5], undefined, 'hero-2');
          if (ctx.stepIndex === 400) ctx.players.drive(1, 'cart');
          if (n >= 60) for (const name of ['second', 'cart', 'nobody']) if (apart(ctx, name) < 0.3) state.through.add(name);
          if (n === 199) { note(ctx, 'through', [...state.through].sort()); state.through.clear(); }
        },
      };`;
    const run = await play('single', { entities, players: { max: 2 }, scripts: { boss } }, 620, (s) => (s === 200 ? { roster: [join(2)] } : {}));
    expect(run.errors).toEqual([]);
    expect(run.notes['through']).toEqual([['cart', 'nobody', 'second'], ['cart', 'nobody'], ['nobody']]);
  }, 60_000);

  it('a game without player settings has one player, who drives every controller', async () => {
    const say = `
      export default {
        instantiate() { return {}; },
        step(_s, ctx) {
          if (ctx.phase !== 'intent' || ctx.stepIndex !== 5) return;
          note(ctx, 'said', [ctx.players.count, ctx.players.max, ctx.players.get(1)?.entityId, ctx.players.of('hero-2')?.slot, ctx.players.join()]);
        },
      };`;
    let ends: number[][] = [];
    const run = await play('single', { entities: level([{ id: 'say', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'say', values: {} } } }]), players: null, scripts: { say } }, 100, (s) => (s >= 10 ? { own: { move: stick(0, 1) } } : {}), (h) => {
      ends = ['hero-1', 'hero-2'].map((id) => [...(h.rt as Any).curr.get(id).position]);
    });
    expect(run.errors).toEqual([]);
    expect(run.notes['said']).toEqual([[1, 1, 'hero-1', 1, 0]]);
    // Both walked away from the view, as they did before there were players.
    expect(ends.map((p) => [Math.round(p[0]! * 100) + 0, p[2]! < -0.7])).toEqual([[0, true], [1200, true]]);
  }, 60_000);
});
