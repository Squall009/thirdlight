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
 *   picture, and it goes on from there; a restart starts every sprite again.
 */
import { describe, expect, it } from 'vitest';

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

function snapshot(): Any {
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 3, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    { id: 'hero-0001', components: { transform: T([-2, 0, 0]), sprite: { sheet: 'sheet-hero', animation: 'idle' }, behavior: { behaviorId: 'ear', values: {} } } },
    { id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } },
  ];
  for (let i = 0; i < CROWD; i += 1) {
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

async function run(mode: Mode, script: string, steps: number, stopAt = Infinity): Promise<Run> {
  const h = await startHarness(mode, {
    snapshot: snapshot(),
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
});
