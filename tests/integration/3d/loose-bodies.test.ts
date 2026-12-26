/**
 * Loose objects (the `physicsBody` component) in the whole game: the
 * production host with the Rapier port, in the page and in the simulation
 * worker.
 *
 * A character walks through light crates without slowing down, shoves along
 * what its strength allows and is stopped by what is too heavy. A table is
 * one body with its legs, and a crate keeps its place in the world whatever
 * its parents do. Scripts push, throw, place and blow things up, hear what
 * hit what, and move an object themselves when they own it. A save brings
 * each back to where it lay, a run started over repeats the first one, and
 * the worker computes what the page does.
 */
import { describe, expect, it } from 'vitest';

import { behaviorModule, type Mode } from '../m22-worker/harness';
import { block, holdMove, HZ, runScene, sceneOf, STAND_Y, T, tiltZ, type Any, type Run } from './character-kit';

/** A cube with a physics body (its id, its centre, half its width). */
function crate(id: string, at: number[], half: number, body: Any = {}, extra: Any = {}): Any {
  const b = block(id, at, [half, half, half], extra.rotation);
  b.components.physicsBody = body;
  if (extra.parentId !== undefined) b.parentId = extra.parentId;
  return b;
}
/** Rows of crates standing side by side across the way of who walks along x. */
function wall(x: number, rows: number, columns: number, half = 0.25): Any[] {
  const out: Any[] = [];
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < columns; c += 1) out.push(crate(`brick-${r}-${c}`, [x, half + r * 2 * half, (c - (columns - 1) / 2) * 2 * half], half));
  return out;
}

const transformOf = (r: Run, id: string): { position: number[]; rotation: number[] } => r.h.rt.getInterpolatedState().state.transforms.find((t: Any) => t.id === id);
/** How far an object's own up leans from the world's (degrees). */
const lean = (q: number[]): number => (Math.acos(Math.min(1, 1 - 2 * (q[0]! ** 2 + q[2]! ** 2))) * 180) / Math.PI;

interface PlayOptions {
  script?: string;
  /** The objects that carry the script (absent: one of its own), which moves them itself when `owns`. */
  on?: string[];
  owns?: boolean;
  /** Where the player starts (absent: out of the way), its controller and what it does. */
  start?: number[];
  controller?: Any;
  replay?: Any[];
  saves?: boolean;
}

/** The scene run for some steps; `notes` is what the script put into `ctx.save`. */
async function play(mode: Mode, extra: Any[], steps: number, o: PlayOptions = {}): Promise<Run & { notes: Any }> {
  const script = { behavior: { behaviorId: 'script', values: {} } };
  const carried = extra.map((e) => (o.on?.includes(e.id) === true ? { ...e, components: { ...e.components, ...script } } : e));
  if (o.script !== undefined && o.on === undefined) carried.push({ id: 'script-obj', components: { transform: T([0, 0, 0]), ...script } });
  const scene = sceneOf(o.controller ?? {}, o.start ?? [20, STAND_Y, 20], carried);
  Object.assign(scene.snapshot, {
    scenes: [{ sceneId: 'scene-main', start: true, entityIds: scene.entities.map((e) => e.id) }],
    sceneList: [{ scene: 'scene-main' }],
    ...(o.saves === true ? { saveSchema: { version: 1, slots: 1, sections: ['components', 'storage'] } } : {}),
  });
  const mod = o.script === undefined ? null : behaviorModule('script', o.script);
  const r = await runScene(mode, scene, o.replay ?? holdMove(0, 0, 0), steps, {
    storage: true,
    ...(mod !== null ? { behaviors: [{ ...mod, row: { ...mod.row, ownedTransforms: o.owns === true ? ['@self'] : [] } }] } : {}),
  });
  return { ...r, notes: mod === null ? {} : await r.h.storage() };
}

/** A script that runs `body` in the intent phase: `s` is the step, `note` keeps a value for the test. */
const onStep = (body: string, more = ''): string => `
export default {
  instantiate() { return { n: 0 }; },
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const note = (k, v) => ctx.save.set(k, v);
    const at = (id) => ctx.world.transform(id, { space: 'world' });
    ${body}
  },
  ${more}
};
`;

describe('a character among loose objects', () => {
  it('runs light ones over, shoves heavier ones along slower, and is stopped by what is too heavy', async () => {
    const pace: number[] = [];
    for (const mass of [5, 40, 100, 1000]) {
      const r = await play('single', [crate('crate', [3, 0.4, 0], 0.4, { mass })], 480, { start: [0, STAND_Y, 0], replay: holdMove(600, 1, 0) });
      expect(r.errors).toEqual([]);
      // The mean speed in the last second.
      pace.push((r.path[479]![0]! - r.path[359]![0]!) / (120 / HZ));
      expect(transformOf(r, 'crate').position[1]).toBeGreaterThan(0.38);
      await r.h.dispose();
    }
    // The default walk: 2 m/s.
    expect(pace[0]).toBeCloseTo(2, 2);
    expect(pace[1]).toBeCloseTo(2, 2);
    expect(pace[2]).toBeGreaterThan(1);
    expect(pace[2]).toBeLessThan(1.7);
    expect(Math.abs(pace[3]!)).toBeLessThan(0.02);
  });

  it('breaks through a wall of crates that stood still until then', async () => {
    const bricks = wall(3, 3, 3);
    const quiet = await play('single', bricks, 240);
    for (const b of bricks) transformOf(quiet, b.id).position.forEach((x, k) => expect(x).toBeCloseTo(b.components.transform.position[k], 2));
    await quiet.h.dispose();
    const run = await play('single', bricks, 480, { start: [0, STAND_Y, 0], replay: holdMove(600, 1, 0) });
    expect(run.errors).toEqual([]);
    expect(run.player.position[0]).toBeGreaterThan(6);
    for (const b of bricks) {
      const p = transformOf(run, b.id).position;
      // The middle column went with it, the others stand, and nothing sank or flew off.
      if (b.id.endsWith('-1')) expect(p[0]).toBeGreaterThan(5);
      else expect(p[0]).toBeLessThan(3.5);
      expect(p[1]).toBeGreaterThan(0.2);
      expect(p[1]).toBeLessThan(1.3);
    }
    await run.h.dispose();
  });

  it('gets up under a light one it crept under, and stays down under a heavy one', async () => {
    const heights: number[] = [];
    for (const mass of [20, 600]) {
      // A plate on two posts, low enough to crouch under.
      const plate = { id: 'plate', components: { transform: T([2, 1.55, 0]), collider: { shape: { type: 'box', hx: 0.6, hy: 0.05, hz: 1 } }, physicsBody: { mass } } };
      const posts = [-0.9, 0.9].map((z, i) => block(`post-${i}`, [2, 0.75, z], [0.6, 0.75, 0.05]));
      const r = await play('single', [plate, ...posts], 700, {
        start: [0, STAND_Y, 0],
        controller: { crouch: true },
        replay: holdMove(900, 0, 0, (i) => ({ moveX: i < 240 ? 1 : 0, ...(i < 420 ? { actions: { crouch: { v: 1, p: i === 0 ? 'pressed' : 'held' } } } : {}) })),
      });
      expect(r.errors).toEqual([]);
      expect(r.at(400)).toMatchObject({ stance: 'crouch', height: 1.2 });
      expect(r.at(400).x).toBeCloseTo(2, 0);
      heights.push(r.at(690).height);
      await r.h.dispose();
    }
    expect(heights[0]).toBeCloseTo(1.8, 2);
    expect(heights[1]).toBeCloseTo(1.2, 2);
  });
});

describe('a loose object in the scene', () => {
  it('has the colliders of its children: a table stands on its legs, and tips over when two are switched off', async () => {
    const table: Any[] = [
      { id: 'table', components: { transform: T([0, 1, 0]), collider: { shape: { type: 'box', hx: 0.8, hy: 0.05, hz: 0.5 } }, physicsBody: {} } },
      ...[[-0.7, -0.4], [-0.7, 0.4], [0.7, -0.4], [0.7, 0.4]].map(([x, z], i) => ({ id: `leg-${i}`, parentId: 'table', components: { transform: T([x!, -0.5, z!]), collider: { shape: { type: 'box', hx: 0.05, hy: 0.45, hz: 0.05 } } } })),
    ];
    const r = await play('single', table, 480, {
      script: onStep(`
        if (s === 200) note('stands', at('table'));
        // The legs of one side go.
        if (s === 210) for (const id of ['leg-0', 'leg-1']) ctx.entity(id).set('object', { active: false });
      `),
    });
    expect(r.errors).toEqual([]);
    // Its top is where its legs hold it: 0.95 m from their feet to its middle.
    expect(r.notes.stands.position[1]).toBeCloseTo(0.95, 1);
    expect(lean(r.notes.stands.rotation)).toBeLessThan(1);
    expect(lean(transformOf(r, 'table').rotation)).toBeGreaterThan(30);
    await r.h.dispose();
  });

  it('keeps its place in the world under a turned, scaled parent that moves', async () => {
    const holder = { id: 'holder', components: { transform: T([4, 0, -3], tiltZ(90), [2, 2, 2]) } };
    // By the holder's turn and scale it stands on the floor, 4 m to the holder's side.
    const r = await play('single', [holder, crate('crate', [0.25, 2, 0], 0.25, {}, { parentId: 'holder' })], 300, {
      on: ['holder'],
      owns: true,
      script: `
        export default {
          step(_state, ctx) {
            const s = ctx.stepIndex;
            if (ctx.phase === 'intent' && (s === 100 || s === 290)) ctx.save.set('at' + s, ctx.world.transform('crate', { space: 'world' }));
            // The holder flies off while the crate lies still.
            if (ctx.phase === 'transform' && s > 100) ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: 4 + (s - 100) * 0.05, y: 3 } });
          },
        };`,
    });
    expect(r.errors).toEqual([]);
    const [a, b] = [r.notes.at100, r.notes.at290];
    expect(a.position[0]).toBeCloseTo(0, 1);
    expect(a.position[1]).toBeCloseTo(0.5, 1);
    for (let k = 0; k < 3; k += 1) expect(b.position[k]).toBeCloseTo(a.position[k], 6);
    for (let k = 0; k < 4; k += 1) expect(b.rotation[k]).toBeCloseTo(a.rotation[k], 6);
    expect(transformOf(r, 'holder').position[0]).toBeGreaterThan(10);
    await r.h.dispose();
  });

  it('keeps to the plane it is given, and leaves it once it is freed', async () => {
    const r = await play('single', [crate('ball', [0, 0.5, 0], 0.25, { mass: 5, friction: 0 })], 240, {
      script: onStep(`
        if (s === 10) note('locked', ctx.physics.setPlane('ball', { axis: 'z', origin: 2 }));
        if (s === 60) ctx.body.setVelocity('ball', [2, 0, 3]);
        if (s === 120) { note('on', at('ball').position); note('freed', ctx.physics.setPlane('ball', null)); }
        if (s === 125) ctx.body.setVelocity('ball', [0, 0, 3]);
      `),
    });
    expect(r.errors).toEqual([]);
    expect([r.notes.locked, r.notes.freed]).toEqual([true, true]);
    expect(r.notes.on[2]).toBe(2);
    expect(r.notes.on[0]).toBeGreaterThan(0.8);
    expect(transformOf(r, 'ball').position[2]).toBeGreaterThan(4);
    await r.h.dispose();
  });

  it('is moved by the script that owns it, not by physics, and still pushes the loose ones', async () => {
    const r = await play('single', [crate('ram', [0, 1, 0], 0.25), crate('crate', [1.5, 0.25, 0], 0.25)], 360, {
      on: ['ram'],
      owns: true,
      script: `
        export default {
          step(_state, ctx) {
            if (ctx.phase === 'intent' && ctx.stepIndex === 60) ctx.save.set('ram', { at: ctx.world.transform('ram').position, body: ctx.body.get('ram'), pushed: ctx.body.push('ram', [100, 0, 0]) });
            if (ctx.phase === 'transform' && ctx.stepIndex > 60) ctx.emit({ kind: 'transform', entityId: ctx.entityId, position: { x: Math.min(3, (ctx.stepIndex - 60) / 60), y: 0.3 } });
          },
        };`,
    });
    // Left where the script has it (it did not fall), and not a body scripts can push.
    expect(r.notes.ram).toEqual({ at: [0, 1, 0], body: null, pushed: false });
    expect(transformOf(r, 'ram').position[0]).toBeCloseTo(3, 6);
    expect(transformOf(r, 'crate').position[0]).toBeGreaterThan(3.45);
    // Said once, with the way to have both.
    expect(r.errors.map((e) => e.message)).toEqual([expect.stringMatching(/"ram".*ctx\.body/s)]);
    await r.h.dispose();
  });
});

describe('scripts and loose objects', () => {
  it('push, throw, turn and place one, and read how it moves', async () => {
    const r = await play('single', [crate('a', [0, 0.25, 0], 0.25, { mass: 10, friction: 0 }), crate('b', [0, 0.25, 5], 0.25, { mass: 10 }), crate('c', [0, 0.25, 10], 0.25)], 360, {
      script: onStep(`
        const { body } = ctx;
        if (s === 119) note('rest', body.get('a'));
        if (s === 120) {
          // 20 N·s on 10 kg: 2 m/s.
          note('pushed', [body.push('a', [20, 0, 0]), body.push('floor-0001', [1, 0, 0]), body.push('nobody', [1, 0, 0]), body.push('a', [NaN, 0, 0])]);
          body.setVelocity('b', [0, 6, 0], [0, 3, 0]);
          note('placed', body.place('c', [0, 4, 10], [0, 0, 0, 2]));
          note('there', at('c').position);
        }
        if (s === 122) { note('a', body.get('a')); note('b', body.get('b')); }
      `),
    });
    expect(r.errors).toEqual([]);
    expect(r.notes.rest).toEqual({ velocity: [0, 0, 0], spin: [0, 0, 0], weight: 10, asleep: true });
    expect(r.notes.pushed).toEqual([true, false, false, false]);
    expect(r.notes.a.velocity[0]).toBeCloseTo(2, 1);
    expect(r.notes.a.asleep).toBe(false);
    expect(r.notes.b.velocity[1]).toBeGreaterThan(5.4);
    expect(r.notes.b.spin[1]).toBeCloseTo(3, 0);
    expect(r.notes.placed).toBe(true);
    // Its object is there at once.
    expect(r.notes.there).toEqual([0, 4, 10]);
    expect(transformOf(r, 'c').position[1]).toBeCloseTo(0.25, 1);
    await r.h.dispose();
  });

  it('blow a pile and a player away: the near and the light ones go farther, what is out of reach stays', async () => {
    const things = [crate('near', [1, 0.25, 0], 0.25, { mass: 20 }), crate('far', [-3, 0.25, 0], 0.25, { mass: 20 }), crate('heavy', [0, 0.4, 1], 0.4, { mass: 400 }), crate('away', [0, 0.25, -9], 0.25, { mass: 20 })];
    const r = await play('single', things, 360, {
      start: [1.2, STAND_Y, 1.2],
      script: onStep(`if (s === 60) note('hit', ctx.body.blast([0, 0.2, 0], 5, 8));`),
    });
    expect(r.errors).toEqual([]);
    expect(r.notes.hit).toEqual(['far', 'heavy', 'near', 'player-0001']);
    const went = (id: string): number => Math.hypot(...things.find((t) => t.id === id)!.components.transform.position.map((x: number, k: number) => transformOf(r, id).position[k]! - x));
    expect(went('near')).toBeGreaterThan(2);
    expect(went('far')).toBeGreaterThan(0.3);
    expect(went('near')).toBeGreaterThan(went('far'));
    expect(went('near')).toBeGreaterThan(went('heavy'));
    expect(went('away')).toBeLessThan(0.01);
    // The player is thrown out of the way, up and off, and lands on its feet.
    expect(Math.max(...r.path.map((p) => p[1]!))).toBeGreaterThan(STAND_Y + 0.2);
    expect(Math.hypot(r.player.position[0]!, r.player.position[2]!)).toBeGreaterThan(Math.hypot(1.2, 1.2) + 0.2);
    expect(r.player.position[1]).toBeCloseTo(STAND_Y, 2);
    await r.h.dispose();
  });

  it('hear what hit what, on both sides, with the sound the object makes', async () => {
    const r = await play('single', [crate('crate', [0, 3, 0], 0.25, { impactSound: 'thud', impactVolume: 0.8, impactFullSpeed: 14 }), block('shelf', [0, 0.5, 0], [1, 0.1, 1])], 240, {
      on: ['crate', 'shelf'],
      script: `
        export default {
          onImpact(_state, e, ctx) {
            const heard = ctx.save.get(ctx.entityId) ?? [];
            ctx.save.set(ctx.entityId, [...heard, e]);
          },
        };`,
    });
    expect(r.errors).toEqual([]);
    // One landing: 2.15 m down is 9.2 m/s.
    const [own, others] = [r.notes.crate[0], r.notes.shelf[0]];
    expect(own).toMatchObject({ type: 'impact', entity: 'crate', other: 'shelf' });
    expect(others).toMatchObject({ type: 'impact', entity: 'shelf', other: 'crate', speed: own.speed, point: own.point });
    expect(own.speed).toBeGreaterThan(8.5);
    expect(own.speed).toBeLessThan(10.5);
    expect(own.point[1]).toBeCloseTo(0.6, 1);
    // From the other side toward the one that is told.
    expect(own.normal[1]).toBeCloseTo(1, 2);
    expect(others.normal[1]).toBeCloseTo(-1, 2);
    const thud = r.h.audioCommands.filter((c) => c.op === 'play');
    expect(thud[0]).toMatchObject({ assetId: 'thud' });
    expect(thud).toHaveLength(r.notes.crate.length);
    await r.h.dispose();
  });
});

describe('loose objects and the run', () => {
  /** A runner through a wall, a tower blown up, a crate on a seesaw. */
  const LEVEL = (): Any[] => [
    ...wall(4, 4, 3),
    ...[0, 1, 2, 3].map((i) => crate(`tower-${i}`, [-5, 0.3 + i * 0.6, 3], 0.3)),
    block('fulcrum', [-6, 0.15, -4], [0.1, 0.15, 0.5]),
    { id: 'plank', components: { transform: T([-6, 0.36, -4]), collider: { shape: { type: 'box', hx: 1.5, hy: 0.05, hz: 0.4 } }, physicsBody: { mass: 15 } } },
    crate('load', [-7.2, 3, -4], 0.25, { mass: 30 }),
  ];
  const MOVING = LEVEL().map((e) => e.id).filter((id) => id !== 'fulcrum');

  it('come out the same in the page and in the worker, and again when the run starts over', async () => {
    // The first run ends in the middle of the mess; the two after it are the same one. (It also holds the player for a moment, which the later ones do not.)
    const script = onStep(`
      const run = ctx.save.get('runs') ?? 0;
      state.n += 1;
      if (state.n === 60) ctx.body.blast([-5.3, 0.4, 3], 4, 9);
      if (state.n === 90 || state.n === 260) note('run' + run + 'at' + state.n, ${JSON.stringify(MOVING)}.map((id) => at(id)));
      if (state.n === (run === 0 ? 100 : 280) && run < 2) { note('runs', run + 1); ctx.lifecycle.restart(); }
    `);
    const steps = 660;
    const go = (mode: Mode): Promise<Run & { notes: Any }> => play(mode, LEVEL(), steps, { script, start: [0, STAND_Y, 0], replay: holdMove(900, 1, 0) });
    const page = await go('single');
    expect(page.errors).toEqual([]);
    expect(page.notes.run2at90).toEqual(page.notes.run1at90);
    expect(page.notes.run2at260).toEqual(page.notes.run1at260);
    // Things happen in it.
    const moved = MOVING.filter((_, i) => page.notes.run2at260[i].position.some((x: number, k: number) => Math.abs(x - page.notes.run2at90[i].position[k]) > 0.1));
    expect(moved).toEqual(expect.arrayContaining(['brick-0-1', 'tower-3']));
    const worker = await go('worker');
    expect(worker.notes).toEqual(page.notes);
    expect(worker.digests.slice(0, steps)).toEqual(page.digests.slice(0, steps));
    await page.h.dispose();
    await worker.h.dispose();
  });

  it('are where they were when the game was saved, moving as they did, and nothing else is moved', async () => {
    const r = await play('single', [crate('pushed', [0, 0.25, 0], 0.25), crate('flying', [3, 0.25, 0], 0.25, { drag: 0 }), crate('untouched', [6, 0.25, 0], 0.25), crate('later', [9, 0.25, 0], 0.25)], 420, {
      saves: true,
      script: onStep(`
        if (s === 40) ctx.body.setVelocity('pushed', [0, 0, 3]);
        if (s === 160) ctx.body.setVelocity('flying', [0, 9, 1], [2, 0, 0]);
        if (s === 180) { note('saved', { pushed: at('pushed'), flying: at('flying'), motion: ctx.body.get('flying') }); ctx.saves.save(1); }
        if (s === 220) ctx.body.blast([4, 0, 0.5], 8, 12);
        if (s === 300) note('blown', ['pushed', 'later'].map(at));
        if (s === 320) ctx.saves.load(1);
        for (const r of ctx.saves.results()) if (r.op === 'load') { note('loaded', { ok: r.ok, pushed: at('pushed'), flying: at('flying'), untouched: at('untouched'), later: at('later'), motion: ctx.body.get('flying') }); }
      `),
    });
    expect(r.errors).toEqual([]);
    const { saved, loaded } = r.notes;
    expect(loaded.ok).toBe(true);
    expect(saved.pushed.position[2]).toBeGreaterThan(0.3);
    expect(saved.flying.position[1]).toBeGreaterThan(1);
    // (Read in the step after the load, or in the one of the save: a step apart at the most.)
    const near = (a: number[], b: number[], by: number): void => a.forEach((x, k) => expect(Math.abs(x - b[k]!)).toBeLessThan(by));
    near(loaded.pushed.position, saved.pushed.position, 1e-3);
    near(loaded.pushed.rotation, saved.pushed.rotation, 1e-3);
    near(loaded.flying.position, saved.flying.position, 0.2);
    near(loaded.motion.velocity, saved.motion.velocity, 0.4);
    near(loaded.motion.spin, saved.motion.spin, 0.1);
    near(loaded.untouched.position, [6, 0.25, 0], 1e-3);
    near(loaded.later.position, [9, 0.25, 0], 1e-3);
    await r.h.dispose();
  });
});
