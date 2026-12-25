/**
 * Sprites are simulation state: what each shows is worked out in the fixed
 * steps, by its component and by scripts (`ctx.sprite`,
 * `ctx.entity(id).set('sprite', …)`).
 *
 * A crowd of 60 figures walking in circles, each started at its own picture,
 * and a hero a director script plays. Through the production game host, in the
 * page and in the simulation worker:
 * - two page runs and a worker run give identical digests every step, and the
 *   page of a worker run has every sprite's picture and look;
 * - a script hears a sprite's events, also in the object's own hook;
 * - a save made in the middle of an animation brings the sprite back to that
 *   picture, and it goes on from there; a restart starts every sprite again;
 * - an animator plays a sprite by its states, a timeline plays another by its
 *   keys, and a save brings the animator back into the state it was in, at
 *   the picture it showed;
 * - the editor's Scene view shows at a timeline's playhead what a game shows
 *   when the timeline is there.
 */
import { describe, expect, it } from 'vitest';

import { SceneSprites } from '../../../packages/editor/src/viewport/scene-sprites';
import { FakeNode, behaviorModule, startHarness, type Harness, type Mode } from '../m22-worker/harness';

type Any = any;
const DT = 1 / 120;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const CROWD = 60;
const crowdId = (i: number): string => `npc-${String(i).padStart(4, '0')}`;

const SPRITES = [
  {
    sheetId: 'sheet-hero',
    animations: [
      { name: 'attack', steps: [[50], [50, 'strike'], [100]] },
      { name: 'idle', loop: true, steps: [[250], [250]] },
      { name: 'walk', loop: true, steps: [[100, 'left'], [100], [100, 'right'], [100]] },
    ],
  },
  { sheetId: 'sheet-cape', animations: [{ name: 'idle', loop: true, steps: [[70], [70], [70]] }] },
];

/** Walks its object round a circle, a script-owned transform. */
const WALKER = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const t = ctx.stepIndex / 120;
    const at = Number(ctx.entityId.slice(4));
    ctx.entity(ctx.entityId).set('transform', { position: [Math.cos(t + at), 0, Math.sin(t + at)] });
  },
};
`;

const DIRECTOR = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const hero = ctx.sprite('hero-0001');
    const mark = (name, ok) => { if (ok) ctx.game.add(name, 1); };
    for (const e of ctx.events) if (e.entityId === 'hero-0001') mark('heard_' + e.name, true);
    if (s === 2) {
      mark('none', ctx.sprite('director-0001') === null && ctx.sprite('nobody') === null);
      mark('authored', hero.animation() === 'idle' && hero.sheet() === 'sheet-hero' && hero.speed() === 1 && hero.playing());
      mark('refused', !hero.play('dance') && !hero.setSheet('sheet-none') && !hero.setDirection('up'));
    }
    if (s === 40) mark('attack', hero.play('attack') && hero.queue('walk') && hero.setDirection('left'));
    if (s === 41) mark('look', ctx.entity('hero-0001').set('sprite', { tint: '#ff8080', flash: '#ffffff', flashAmount: 0.75 }).ok);
    if (s === 42) mark('look_read', ctx.entity('hero-0001').get('sprite').flashAmount === 0.75);
    if (s === 90) mark('walks', hero.animation() === 'walk');
    if (s === 120) mark('cape', hero.setSheet('sheet-cape') && hero.play('idle') && hero.setSpeed(0.5));
    if (s === 200) ctx.lifecycle.restart();
  },
};
`;

const SAVER = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const hero = ctx.sprite('hero-0001');
    if (s === 20) { hero.play('walk'); hero.face(1, 0); }
    // In the middle of the third picture.
    if (s === 50) { ctx.save.set('at', hero.time()); ctx.saves.save(1, { title: 'mid-step' }); }
    if (s === 70) { hero.setSheet('sheet-cape'); hero.play('idle'); hero.setDirection('back'); }
    if (s === 90) ctx.saves.load(1);
    if (s > 70 && s <= 90 && hero.sheet() !== 'sheet-cape') throw new Error('the change at step 70 did not hold');
    if (s > 90 && hero.sheet() === 'sheet-hero') {
      // Steps between the time noted before the save and the first step after the load.
      if (ctx.game.counter('loaded') === 0) ctx.game.add('went_on', Math.round((hero.time() - ctx.save.get('at')) * 120));
      ctx.game.add('loaded', 1);
    }
  },
};
`;

const EAR = `
export default {
  step() {},
  onAnimatorEvent(state, e, ctx) { ctx.game.add('own_' + e.name, 1); },
};
`;

const plays = (id: string, animation: string, more: Any = {}) => ({ id, name: id, motion: { kind: 'sprite', animation }, speed: 1, loop: true, ...more });
const MOVES = {
  controllerId: 'moves',
  name: 'Moves',
  parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'hit', type: 'trigger' }],
  states: [plays('idle', 'idle'), plays('walk', 'walk', { speedParameter: 'speed' }), plays('attack', 'attack', { loop: false })],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.1 }], duration: 0 },
    { from: '*', to: 'attack', conditions: [{ parameter: 'hit', op: 'trigger' }], duration: 0 },
    { from: 'attack', to: 'idle', conditions: [], duration: 0, exitTime: 1 },
  ],
  entry: 'idle',
  events: [],
};
const BOW = {
  timelineId: 'bow',
  name: 'Bow',
  duration: 1,
  slots: [{ name: 'actor', entity: 'actor-0001' }],
  tracks: [{ trackId: 'figure', type: 'sprite', target: 'actor', keys: [{ time: 0, animation: 'attack', direction: 'right' }, { time: 0.5, frame: 'hero-bow' }, { time: 0.8, animation: 'walk', speed: 2, direction: 'left' }] }],
};

/** The hero is played by an animator, the actor by a timeline. */
const animated = (): Any => ({
  ...snapshot([
    { id: 'hero-0001', components: { transform: T([-2, 0, 0]), sprite: { sheet: 'sheet-hero' }, animator: { controller: 'moves' } } },
    { id: 'actor-0001', components: { transform: T([2, 0, 0]), sprite: { sheet: 'sheet-hero', animation: 'idle' } } },
    { id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } },
  ]),
  animators: [MOVES],
  timelines: [BOW],
});

const STAGE = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const mark = (name, ok) => { if (ok) ctx.game.add(name, 1); };
    const hero = ctx.animator('hero-0001');
    for (const e of ctx.events) mark(e.entityId.slice(0, 4) + '_' + e.name, true);
    // What the animator plays is not a script's to change; where the figure faces is.
    if (s === 2) mark('owned', !ctx.sprite('hero-0001').play('walk') && !ctx.sprite('hero-0001').stop() && ctx.sprite('hero-0001').setDirection('front'));
    if (s === 30) hero.set('speed', 1);
    if (s === 32) mark('walks', hero.state() === 'walk' && ctx.sprite('hero-0001').animation() === 'walk');
    if (s === 40) ctx.timeline.play('bow');
    if (s === 80) hero.trigger('hit');
    if (s === 82) mark('attacks', hero.state() === 'attack');
    // The attack's second picture came a step ago.
    if (s === 88) ctx.saves.save(1, { title: 'mid-attack' });
    if (s === 120) { hero.set('speed', 0); hero.play('idle'); }
    if (s === 170) ctx.saves.load(1);
    if (s > 120 && s <= 170 && hero.state() !== 'idle') throw new Error('the state set at step 120 did not hold');
    if (s > 170) mark('goes_on', hero.state() === 'attack');
  },
};
`;

/** Somebody comes in along a bend and stops, while the hero is told what to do and the actor bows. */
const OPENING = {
  ...BOW,
  timelineId: 'opening',
  slots: [...BOW.slots, { name: 'hero', entity: 'hero-0001' }, { name: 'guest', entity: 'guest-0001' }],
  tracks: [
    ...BOW.tracks,
    { trackId: 'orders', type: 'animator', target: 'hero', keys: [{ time: 0.1, kind: 'set', name: 'speed', value: 0.7 }, { time: 0.6, kind: 'trigger', name: 'hit' }] },
    { trackId: 'steps', type: 'sprite', target: 'guest', keys: [{ time: 0, animation: 'walk' }] },
    { trackId: 'way', type: 'transform', target: 'guest', keys: [{ time: 0, position: [-3, 0, 1] }, { time: 0.3, position: [-2, 0, 1], easing: 'linear' }, { time: 0.7, position: [-1.4, 0, 0.2], easing: 'easeInOut' }] },
  ],
};
const opened = (): Any => ({
  ...snapshot([
    { id: 'hero-0001', components: { transform: T([-2, 0, 0]), sprite: { sheet: 'sheet-hero' }, animator: { controller: 'moves' } } },
    { id: 'actor-0001', components: { transform: T([2, 0, 0]), sprite: { sheet: 'sheet-hero', animation: 'idle' } } },
    { id: 'guest-0001', components: { transform: T([5, 0, 5]), sprite: { sheet: 'sheet-hero', animation: 'idle', direction: 'movement' } } },
    { id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } },
  ]),
  animators: [MOVES],
  timelines: [OPENING],
});

function snapshot(figures?: Any[]): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 3, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    ...(figures ?? [
      { id: 'hero-0001', components: { transform: T([-2, 0, 0]), sprite: { sheet: 'sheet-hero', animation: 'idle' }, behavior: { behaviorId: 'ear', values: {} } } },
      { id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } },
    ]),
  ];
  for (let i = 0; i < (figures === undefined ? CROWD : 0); i += 1) {
    entities.push({ id: crowdId(i), components: { transform: T([Math.cos(i), 0, Math.sin(i)]), sprite: { sheet: 'sheet-hero', animation: 'walk', direction: 'movement', randomStart: true }, behavior: { behaviorId: 'walker', values: {} } } });
  }
  return {
    snapshotId: 'sprites@r1',
    projectId: 'sprites',
    revision: 1,
    scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
    scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }],
    sprites: SPRITES,
    saveSchema: { version: 1, slots: 2, sections: ['components', 'storage'] },
  };
}

const PATTERN = [1, 2, 1, 0, 3, 1, 1, 2, 0, 1];

interface Run {
  h: Harness;
  digests: string[];
  counters: Record<string, number>;
  /** What the page's runtime surface hands the renderer, by step. */
  pictures: Map<number, Map<string, Any>>;
  looks: Map<number, Any>;
}

async function run(mode: Mode, script: string, steps: number, stopAt = Infinity, scene: Any = snapshot()): Promise<Run> {
  const h = await startHarness(mode, {
    snapshot: scene,
    settings: { gravity_y: -20, run_speed: 5, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
    physics: null,
    behaviors: [behaviorModule('director', script), behaviorModule('walker', WALKER), behaviorModule('ear', EAR)],
    replay: Array.from({ length: steps + 40 }, (_, s) => ({ stepIndex: s, moveX: 0, jump: 'none' })),
    digestSteps: true,
    storage: true,
    host: { buildId: 'b', container: new FakeNode() },
  });
  let now = 10;
  await h.tick(now);
  const out: Run = { h, digests: [], counters: {}, pictures: new Map(), looks: new Map() };
  let i = 0;
  while (h.digests.length < steps) {
    now += PATTERN[i++ % PATTERN.length]! * DT;
    await h.tick(now);
    const o = h.host.observe();
    if (!o.ok) continue;
    const step = o.observation.stepIndex;
    if (step < stopAt) out.counters = { ...(o.observation.counters ?? {}) };
    const written = h.rt.writtenVisuals!()!;
    out.pictures.set(step, new Map(written.pictures as Map<string, Any>));
    out.looks.set(step, { ...(written.sprites as Map<string, Any>).get('hero-0001') });
  }
  out.digests = [...h.digests];
  return out;
}

const firstDiff = (a: readonly string[], b: readonly string[]): number => a.slice(0, Math.min(a.length, b.length)).findIndex((d, k) => d !== b[k]);
const show = (r: Run, step: number): string => JSON.stringify([...r.pictures.get(step)!].sort(([a], [b]) => (a < b ? -1 : 1)));

describe('sprites are simulation state (page and worker)', () => {
  it('play alike in the page and in the worker, tell scripts their events, and a restart starts them again', async () => {
    const STEPS = 260;
    const [a, b, w] = [await run('single', DIRECTOR, STEPS, 200), await run('single', DIRECTOR, STEPS, 200), await run('worker', DIRECTOR, STEPS, 200)];
    try {
      expect(firstDiff(a.digests, b.digests), 'first differing step (two page runs)').toBe(-1);
      expect(firstDiff(a.digests, w.digests), 'first differing step (page vs worker)').toBe(-1);
      for (const { counters: c } of [a, w]) {
        for (const m of ['none', 'authored', 'refused', 'attack', 'look', 'look_read', 'walks', 'cape', 'heard_strike', 'own_strike']) expect(c[m], m).toBe(1);
        // The walk behind the attack: step 41 + 24 steps of attack, then a step of the walk's four pictures every 12.
        expect(c['heard_left']).toBeGreaterThan(0);
        expect(c['heard_left']).toBe(c['own_left']);
      }
      const both = [...a.pictures.keys()].filter((s) => w.pictures.has(s));
      expect(both.length).toBeGreaterThan(100);
      for (const s of both) {
        expect(show(w, s), `pictures at step ${s}`).toBe(show(a, s));
        expect(w.looks.get(s), `look at step ${s}`).toEqual(a.looks.get(s));
      }
      expect(both.some((s) => a.looks.get(s).flashAmount === 0.75)).toBe(true);
      // The crowd: every figure turned the way it walks, and not all at the same picture.
      const crowd = [...a.pictures.get(both.find((s) => s > 100)!)!].filter(([id]) => id.startsWith('npc-')).map(([, p]) => p);
      expect(crowd).toHaveLength(CROWD);
      expect(crowd.every((p) => typeof p.direction === 'number')).toBe(true);
      expect(new Set(crowd.map((p) => p.step)).size).toBe(4);
      expect(new Set(crowd.map((p) => p.direction)).size).toBeGreaterThan(20);
      // After the restart at step 200 the hero is as authored, and what the script wrote on it is gone.
      const last = Math.max(...both);
      expect(last).toBeGreaterThan(205);
      expect(a.pictures.get(last)!.get('hero-0001')).toMatchObject({ sheet: 'sheet-hero', animation: 'idle', direction: 'object' });
      expect(a.looks.get(last)).toEqual({});
      const log = (a.h.rt.getDiagnostics() as Any).diagnostics.errors.map((e: Any) => e.message as string);
      expect(log.some((m: string) => m.includes('no animation "dance"'))).toBe(true);
      expect(log.some((m: string) => m.includes('"sheet-none" is not in the game'))).toBe(true);
    } finally {
      for (const r of [a, b, w]) await r.h.dispose();
    }
  }, 120_000);

  it('come back from a save in the middle of an animation, to the picture they were saved in', async () => {
    for (const mode of ['single', 'worker'] as const) {
      const r = await run(mode, SAVER, 150);
      try {
        expect(r.counters['loaded'] ?? 0, mode).toBeGreaterThan(10);
        const at = (s: number): Any => r.pictures.get(s)?.get('hero-0001');
        const steps = [...r.pictures.keys()];
        const before = steps.filter((s) => s > 72 && s < 89);
        expect(before.length).toBeGreaterThan(0);
        for (const s of before) expect(at(s), `step ${s}`).toMatchObject({ sheet: 'sheet-cape', animation: 'idle', direction: 'back' });
        // The first step after the load is the one after the save's, and the third picture ends when it would have.
        expect(r.counters['went_on'], mode).toBe(1);
        const after = steps.filter((s) => s > 90 && at(s).sheet === 'sheet-hero');
        expect(at(after[0]!)).toMatchObject({ animation: 'walk', step: 2, direction: Math.PI / 2 });
        expect(at(after.find((s) => s > after[0]! + 6)!)).toMatchObject({ step: 3 });
      } finally {
        await r.h.dispose();
      }
    }
  }, 120_000);

  it('are played by an animator and by a timeline, alike in the page and in the worker, and a save keeps the state and its picture', async () => {
    const STEPS = 240;
    const [a, w] = [await run('single', STAGE, STEPS, Infinity, animated()), await run('worker', STAGE, STEPS, Infinity, animated())];
    try {
      // Up to the save: it holds the time of day.
      expect(firstDiff(a.digests.slice(0, 50), w.digests), 'first differing step (page vs worker)').toBe(-1);
      for (const [mode, r] of [['page', a], ['worker', w]] as const) {
        for (const m of ['owned', 'walks', 'attacks']) expect(r.counters[m], `${mode}: ${m}`).toBe(1);
        const hero = (s: number): Any => r.pictures.get(s)?.get('hero-0001');
        const actor = (s: number): Any => r.pictures.get(s)?.get('actor-0001');
        const steps = [...r.pictures.keys()];
        const between = (from: number, to: number): number[] => {
          const some = steps.filter((s) => s >= from && s <= to);
          expect(some.length, `${mode}: a step between ${from} and ${to}`).toBeGreaterThan(0);
          return some;
        };
        for (const s of between(14, 28)) expect(hero(s), `step ${s}`).toMatchObject({ animation: 'idle', direction: 'front' });
        for (const s of between(34, 78)) expect(hero(s).animation, `step ${s}`).toBe('walk');
        // The attack: 24 steps from step 81, then its exit; the actor's sheet names its own events.
        for (const s of between(83, 102)) expect(hero(s).animation, `step ${s}`).toBe('attack');
        for (const s of between(106, 118)) expect(hero(s).animation, `step ${s}`).not.toBe('attack');
        expect(r.counters['acto_strike'], mode).toBe(1);
        for (const s of between(43, 60)) expect(actor(s), `step ${s}`).toMatchObject({ animation: 'attack', direction: 'right' });
        for (const s of between(104, 132)) expect(actor(s), `step ${s}`).toMatchObject({ frame: 'hero-bow', direction: 'right' });
        for (const s of between(140, 168)) expect(actor(s), `step ${s}`).toMatchObject({ animation: 'walk', direction: 'left' });
        // Loaded at step 170, saved at 88: the attack goes on in its second picture, for the 16 steps it had left.
        const again = steps.filter((s) => s > 170 && hero(s).animation === 'attack').map((s) => hero(s).step as number);
        expect(again[0], mode).toBe(1);
        expect(new Set(again), mode).toEqual(new Set([1, 2]));
        expect(r.counters['goes_on'], mode).toBe(16);
        expect(r.counters['hero_strike'], mode).toBe(1);
      }
      // Up to the load, which each finishes in a step of its own (the slots are read outside the steps).
      for (const s of [...a.pictures.keys()].filter((x) => x <= 170 && w.pictures.has(x))) expect(show(w, s), `pictures at step ${s}`).toBe(show(a, s));
    } finally {
      for (const r of [a, w]) await r.h.dispose();
    }
  }, 120_000);

  it('are at the playhead of a timeline in the Scene view what they are in the game when it is there', async () => {
    const r = await run('single', `export default { step(state, ctx) { if (ctx.phase === 'intent' && ctx.stepIndex === 2) ctx.timeline.play('opening'); } };`, 140, Infinity, opened());
    await r.h.dispose();
    const objects = new Map<string, Any>(opened().scene.entities.map((e: Any) => [e.id, e]));
    // What a sheet is played by; its pictures are never looked at here.
    const sheets = SPRITES.map((x) => ({ ...x, pages: [], frames: [] }));
    const sprites = new SceneSprites({ sheet: (id) => sheets.find((x) => x.sheetId === id) as Any, hidden: () => new Set(), object: (id) => objects.get(id), worldMatrix: () => false });
    for (const o of objects.values()) sprites.put(o);
    sprites.set(false, [MOVES as Any]);
    // Its first step is the one after the script asked for it.
    const steps = [...r.pictures.keys()].filter((s) => s >= 3 && s <= 3 + 120);
    expect(steps.length).toBeGreaterThan(50);
    const heroSince = 3 + 12;
    for (const s of [...steps, ...steps.reverse()]) {
      sprites.look(OPENING as Any, (s - 3) / 120);
      const [game, view] = [r.pictures.get(s)!, sprites.pictures()];
      // The hero had stood for a while before the timeline began: its first key brings it in step.
      for (const id of ['actor-0001', 'guest-0001', ...(s > heroSince ? ['hero-0001'] : [])]) expect(view.get(id), `${id} at step ${s - 3} of the timeline`).toEqual(game.get(id));
    }
    // The guest went to the right and then up the stage.
    const ways = new Set(steps.map((s) => r.pictures.get(s)!.get('guest-0001').direction));
    expect([ways.has(Math.PI / 2), ways.size]).toEqual([true, 2]);
  }, 120_000);
});
