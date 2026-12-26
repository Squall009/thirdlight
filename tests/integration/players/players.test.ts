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
