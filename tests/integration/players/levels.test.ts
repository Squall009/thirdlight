/**
 * Players across scenes and runs, through the production composition: who is
 * in the game when a level comes in gets a character there (the one placed
 * for them, or a copy beside the others), a copy goes along to the next
 * level, a restarted run is the first one again with whoever is there, and a
 * client's player has a character only once it is handed one. Every step's
 * digest agrees in page and worker.
 */
import { describe, expect, it } from 'vitest';

import { box, DT, join, leave, play, recording, start, stepOf, stick, T, STAND_Y, type Any, type Level } from './kit';

/** Notes where everybody is every 10 steps and runs `script`. */
const noting = (script: string): string => `
export default {
  instantiate() { return {}; },
  step(_s, ctx) {
    if (ctx.phase !== 'intent') return;
    const n = ctx.stepIndex;
    ${script}
    if (n % 10 === 0) note(ctx, 'log' + Math.floor(n / 100), [n, ...ctx.players.list.map((p) => [p.slot, p.entityId, p.entityId === null ? null : spot(ctx, p.entityId)])]);
  },
};
`;
const at = (notes: Record<string, Any[]>, step: number, slot: number): Any[] => (notes[`log${Math.floor(step / 100)}`] ?? []).find((r) => r[0] === step)?.slice(1).find((p: Any[]) => p[0] === slot) ?? [];
const near = (a: number[], b: number[]): number => Math.hypot(a[0]! - b[0]!, a[2]! - b[2]!);

const director = (id = 'director'): Any => ({ id, components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } });
const FLOOR = (id: string, x: number): Any => box(id, [x, -0.5, 0], [30, 0.5, 20]);

describe('players and levels', () => {
  const LEVELS: Record<string, Any[]> = {
    'level-a': [{ id: 'hero-a', components: { transform: T([2, STAND_Y, 0]), controller: {} } }, FLOOR('floor-a', 0)],
    'level-b': [{ id: 'hero-b', components: { transform: T([100, STAND_Y, 0]), controller: {} } }, { id: 'hero-b2', components: { transform: T([110, STAND_Y, 0]), controller: { player: 3 } } }, FLOOR('floor-b', 100)],
  };
  const title: Level = {
    entities: [director()],
    players: { max: 3, start: 2, character: 'friend' },
    scripts: { director: noting(`
      if (n === 20) ctx.scenes.load('level-a');
      if (n === 120) { ctx.scenes.load('level-b'); ctx.scenes.unload('level-a'); }
    `) },
    snapshot: { scenes: [{ sceneId: 'scene-main', start: true, entityIds: ['director'] }, { sceneId: 'level-a', start: false }, { sceneId: 'level-b', start: false }] },
    harness: { loadScene: async (id: string) => structuredClone(LEVELS[id]) },
  };

  it('get a character when a level brings one or somewhere to come to, and go along to the next; page and worker agree', async () => {
    const single = await play('single', title, 260, (s) => (s === 180 ? { roster: [join(3)] } : {}));
    expect(single.errors).toEqual([]);
    // On the title screen there is nobody to be.
    expect([at(single.notes, 10, 1), at(single.notes, 10, 2)]).toEqual([[1, null, null], [2, null, null]]);
    // The level has a character for the first player; the second comes in beside it as a copy.
    const [one, two] = [at(single.notes, 100, 1), at(single.notes, 100, 2)];
    expect(one.slice(0, 2)).toEqual([1, 'hero-a']);
    expect(two[1]).toMatch(/^spawn-/);
    expect(near(one[2], two[2])).toBeCloseTo(0.95, 2);
    // The next level brings the first another one, and the same copy goes along to it.
    const [oneB, twoB] = [at(single.notes, 170, 1), at(single.notes, 170, 2)];
    expect(oneB.slice(0, 2)).toEqual([1, 'hero-b']);
    expect(twoB[1]).toBe(two[1]);
    expect(near(oneB[2], twoB[2])).toBeCloseTo(0.95, 2);
    // Who joins there plays the one placed for them, beside the others.
    const three = at(single.notes, 200, 3);
    expect(three[1]).toBe('hero-b2');
    expect(near(three[2], oneB[2])).toBeLessThan(1);
    const worker = await play('worker', title, 260, (s) => (s === 180 ? { roster: [join(3)] } : {}));
    expect(worker.errors).toEqual([]);
    expect(worker.notes).toEqual(single.notes);
  }, 60_000);
});

describe('players and a change of level', () => {
  it('who sits down while everybody is on the way to it comes along, on the character placed for them or a copy', async () => {
    const door = { id: 'door-1', components: { transform: T([2, 1, 0]), trigger: { size: [1, 2, 2], signal: 'through', sceneTransition: { scene: 'level-b', spawn: 'spawn-b', fade: 0.3 } } } };
    const NEXT = [FLOOR('floor-b', 100), { id: 'spawn-b', components: { transform: T([100, STAND_Y, 0]), playerSpawn: {} } }];
    const entities = [
      { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
      { id: 'hero-2', components: { transform: T([-6, STAND_Y, 0]), controller: { player: 2 } } },
      FLOOR('floor-1', 0),
      door,
      director(),
    ];
    let arrive: () => void = () => undefined;
    const level: Level = {
      entities,
      players: { max: 3, character: 'friend' },
      scripts: { director: noting(`if (ctx.scenes.transition() !== null) note(ctx, 'way', n);`) },
      snapshot: { scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }, { sceneId: 'level-b', start: false }] },
      // It is read for as long as the test says.
      harness: { loadScene: () => new Promise((resolve) => void (arrive = () => resolve(structuredClone(NEXT)))) },
    };
    let left = 0;
    const run = await play('single', level, 400, (s) => ({ ...(s === 150 ? { roster: [join(2)] } : s === 180 ? { roster: [join(3)] } : {}), ...(s >= 10 && s < 110 ? { own: { move: stick(1) } } : {}) }), (_h, step) => {
      if (step < 220) left = step;
      else arrive();
    });
    expect(run.errors).toEqual([]);
    const way = Object.values(run.notes['way']!);
    expect([way[0]! < 150, way.at(-1)! > left]).toEqual([true, true]);
    // On the way nobody sees them yet, wherever the first is.
    expect([at(run.notes, 210, 2), at(run.notes, 210, 3)]).toEqual([[2, null, null], [3, null, null]]);
    const [one, two, three] = [1, 2, 3].map((slot) => at(run.notes, 390, slot)) as [Any[], Any[], Any[]];
    expect(one[2][0]).toBeCloseTo(100, 0);
    expect([two[1], three[1].replace(/\d+$/, '')]).toEqual(['hero-2', 'spawn-']);
    for (const them of [two, three]) expect(near(one[2], them[2])).toBeCloseTo(0.95, 1);
    expect(near(two[2], three[2])).toBeGreaterThan(0.5);
  }, 60_000);
});

describe('players and runs', () => {
  it('a restarted run starts everybody where a first one would, told nothing to drive', async () => {
    const entities = [
      { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
      { id: 'hero-2', components: { transform: T([12, STAND_Y, 0]), controller: { player: 2 } } },
      { id: 'cart', components: { transform: T([3, 1, 0]) } },
      FLOOR('floor-1', 0),
      director(),
    ];
    const level: Level = {
      entities,
      players: { max: 3, start: 3, character: 'friend' },
      scripts: { director: noting(`
        if (n === 100) ctx.players.drive(1, 'cart');
        if (n === 150) ctx.lifecycle.restart();
      `) },
    };
    const h = await start('single', level, recording(400, (s) => (s >= 60 && s < 90 ? { own: { move: stick(1) }, others: { 2: { move: stick(1) }, 3: { move: stick(0, 1) } } } : {})));
    try {
      /** Who drives what and where they are, to the last bit. */
      const spots = (): Any => (h.rt as Any).players.view().map((p: Any) => [p.slot, p.entityId.replace(/\d+$/, ''), ...(h.rt as Any).curr.get(p.entityId).position]);
      const seen: Record<string, Any> = {};
      for (let now = 10; stepOf(h) < 230; ) {
        await h.tick((now += DT));
        const run = (h.rt as Any).runStart();
        if (stepOf(h) - run.step === 40) seen[`run ${run.run}`] = spots();
        if (stepOf(h) === 149) seen['before'] = spots();
      }
      expect(seen['run 0'].map((p: Any[]) => p[1])).toEqual(['hero-', 'hero-', 'spawn-']);
      expect(seen['before'].map((p: Any[]) => p[1])).toEqual(['cart', 'hero-', 'spawn-']);
      expect(seen['run 1']).toEqual(seen['run 0']);
    } finally {
      await h.dispose();
    }
  }, 60_000);

  it('a loaded save puts the first player where they were and brings everybody else there, who came since included', async () => {
    const entities = [
      { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
      { id: 'hero-2', components: { transform: T([12, STAND_Y, 0]), controller: { player: 2 } } },
      FLOOR('floor-1', 0),
      director(),
    ];
    const level: Level = {
      entities,
      players: { max: 3, character: 'friend' },
      snapshot: { saveSchema: { version: 1, slots: 1, sections: ['world', 'components', 'storage'] } },
      scripts: { director: noting(`
        if (n === 100) ctx.saves.save(1);
        if (n === 240) ctx.saves.load(1);
      `) },
    };
    const seen: Record<number, Any> = {};
    const run = await play(
      'single',
      level,
      300,
      (s) => (s === 120 ? { roster: [join(2), join(3)] } : s >= 40 && s < 90 ? { own: { move: stick(1) } } : s >= 130 && s < 220 ? { own: { move: stick(-1) }, others: { 2: { move: stick(0, 1) }, 3: { move: stick(0, -1) } } } : {}),
      (h, step) => {
        if (step === 95 || step === 230 || step === 290) seen[step] = { at: (h.rt as Any).players.view().map((p: Any) => [p.entityId.replace(/\d+$/, ''), [...(h.rt as Any).curr.get(p.entityId).position]]), hidden: [...(h.rt as Any).hiddenEntities()] };
      },
    );
    expect(run.errors).toEqual([]);
    expect(seen[95].hidden).toEqual(['hero-2']);
    const [saved, apart, loaded] = [seen[95].at[0][1], seen[230].at, seen[290].at];
    expect(near(apart[0][1], saved)).toBeGreaterThan(1);
    expect(near(apart[1][1], apart[2][1])).toBeGreaterThan(2);
    // The save was made while the second player's character waited: it is in the game all the same, beside the first with the third.
    expect(seen[290].hidden).toEqual([]);
    expect(loaded.map((p: Any[]) => p[0])).toEqual(['hero-', 'hero-', 'spawn-']);
    expect(near(loaded[0][1], saved)).toBeLessThan(0.05);
    for (const p of loaded.slice(1)) expect(near(p[1], loaded[0][1])).toBeCloseTo(0.95, 1);
    expect(near(loaded[1][1], loaded[2][1])).toBeGreaterThan(1);
  }, 60_000);
});

describe('a client whose server hands out the characters', () => {
  it('has a player with no character until it is told what they drive, and keeps nobody waiting for the first slot', async () => {
    const entities = [
      { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
      { id: 'other', components: { transform: T([4, STAND_Y, 0]), controller: { player: 3 } } },
      FLOOR('floor-1', 0),
      director(),
    ];
    const given = (slot: number, local: boolean): Any => ({ op: 'join', slot, id: `p${slot}`, name: '', local, character: 'given' });
    const level: Level = { entities, players: { max: 8, start: 0, character: 'friend' }, scripts: { director: noting('') } };
    const hidden: Record<number, string[]> = {};
    // The player at this machine is the third; the frame's own fields are theirs.
    const run = await play(
      'single',
      level,
      200,
      (s) => ({
        ...(s === 30 ? { roster: [given(3, true), given(5, false)] } : s === 60 ? { roster: [{ op: 'drive', slot: 3, entityId: 'other' }] } : s === 160 ? { roster: [leave(5)] } : {}),
        ...(s >= 40 && s < 140 ? { own: { move: stick(1) } } : {}),
      }),
      (h, step) => {
        if (step === 25 || step === 50) hidden[step] = [...(h.rt as Any).hiddenEntities()].sort();
      },
    );
    expect(run.errors).toEqual([]);
    expect(at(run.notes, 10, 3)).toEqual([]);
    expect([at(run.notes, 50, 3), at(run.notes, 50, 5)]).toEqual([[3, null, null], [5, null, null]]);
    expect(at(run.notes, 70, 3).slice(0, 2)).toEqual([3, 'other']);
    expect(at(run.notes, 150, 3)[2][0]).toBeGreaterThan(4.7);
    expect(at(run.notes, 180, 5)).toEqual([]);
    // A placed character is in the game once its player is (as on the server), whoever drives it here.
    expect(hidden).toEqual({ 25: ['hero-1', 'other'], 50: ['hero-1'] });
  }, 60_000);
});
