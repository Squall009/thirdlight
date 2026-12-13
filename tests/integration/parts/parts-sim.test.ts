/**
 * Parts are simulation state: the slots each character wears are its
 * authored `parts` component, then what scripts wrote over it (`ctx.parts`,
 * `ctx.entity(id).set('parts', …)`), sharing the material swaps' digest,
 * save, reset and road to the renderer.
 *
 * A neutral rig (the socket fixture: a node `hand` an animator moves) worn by
 * a hero with an authored chest and a gem on its hand, and 150 crowd copies of
 * it. A director script swaps the hero's parts, dresses the crowd in one step
 * (150 × 4 = 600 slot writes), and tries every refusal; a second one saves,
 * changes and loads. Through the production game host, in the page and in the
 * simulation worker:
 * - two page runs and a worker run give identical digests every step, and the
 *   worker's frames carry the written slots to the page (the renderer's road);
 * - a run with no part written has the digests of the same scene without its
 *   `parts` components (written fields absent: every other digest unchanged);
 * - the gem on the hand rides exactly as in a run that swaps nothing;
 * - a save holds the slots and a load wears them again; a restart wears the
 *   authored slots.
 */
import { describe, expect, it } from 'vitest';

import { readModelRig } from '@thirdlight/project-model';

import { socketGlb } from '../../support/socket-glb';
import { FakeNode, behaviorModule, startHarness, type Harness, type Mode } from '../m22-worker/harness';

type Any = any;
const DT = 1 / 120;
const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const CROWD = 150;
const crowdId = (i: number): string => `npc-${String(i).padStart(4, '0')}`;
const SLOTS = ['chest', 'boots', 'helm', 'gloves'] as const;
const RIG_ID = 'model-socket';
const PART_RIGS: Record<string, string> = {
  'part-chest-a': RIG_ID,
  'part-chest-b': RIG_ID,
  'part-boots-a': RIG_ID,
  'part-boots-b': RIG_ID,
  'part-helm-a': RIG_ID,
  'part-gloves-a': RIG_ID,
  'part-other': 'model-other',
};

const DRESS = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const P = ctx.parts;
    const mark = (name, ok) => { if (ok) ctx.game.add(name, 1); };
    if (s === 20) {
      mark('authored', P.get('hero-0001', 'chest') === 'part-chest-a' && P.get('hero-0001', 'boots') === null);
      mark('set', P.set('hero-0001', 'chest', 'part-chest-b'));
      mark('read_now', P.get('hero-0001', 'chest') === 'part-chest-b');
      mark('entity_set', ctx.entity('hero-0001').set('parts', { slots: { helm: { asset: 'part-helm-a', castShadow: false } } }).ok);
    }
    if (s === 21) {
      mark('entity_get', ctx.entity('hero-0001').get('parts').slots.helm.asset === 'part-helm-a' && ctx.entity('hero-0001').get('parts').slots.helm.castShadow === false);
      const batch = [];
      for (let i = 0; i < ${CROWD}; i += 1) for (const slot of ${JSON.stringify(SLOTS)}) batch.push({ entityId: 'npc-' + String(i).padStart(4, '0'), slot, assetId: 'part-' + slot + '-a' });
      ctx.game.add('many', P.setMany(batch));
      mark('slots', JSON.stringify(P.slots('npc-0007')) === JSON.stringify({ boots: 'part-boots-a', chest: 'part-chest-a', gloves: 'part-gloves-a', helm: 'part-helm-a' }));
    }
    if (s === 22) {
      mark('r_unknown_obj', !P.set('nobody-0001', 'chest', 'part-chest-a'));
      mark('r_no_rig', !P.set('rider-0001', 'chest', 'part-chest-a'));
      mark('r_slot', !P.set('hero-0001', 'not a slot', 'part-chest-a'));
      mark('r_other_rig', !P.set('hero-0001', 'chest', 'part-other'));
      mark('r_not_part', !P.set('hero-0001', 'chest', 'model-socket'));
      const r = ctx.entity('hero-0001').set('parts', { slots: { chest: { asset: 'part-other' } } });
      mark('r_entity', !r.ok && r.code === 'part_not_for_rig' && r.field === 'parts.slots.chest');
      mark('r_kept', P.get('hero-0001', 'chest') === 'part-chest-b');
    }
    if (s === 30) mark('cleared', P.clear('hero-0001', 'chest') && P.get('hero-0001', 'chest') === null);
    if (s === 31) P.set('hero-0001', 'chest', 'part-chest-b');
    if (s === 200) ctx.lifecycle.restart();
  },
};
`;

const SAVE = `
export default {
  step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const s = ctx.stepIndex;
    const P = ctx.parts;
    if (s === 20) { P.set('hero-0001', 'chest', 'part-chest-b'); P.set('npc-0003', 'boots', 'part-boots-a'); }
    if (s === 40) ctx.saves.save(1, { title: 'dressed' });
    if (s === 60) { P.clear('hero-0001', 'chest'); P.set('npc-0003', 'boots', 'part-boots-b'); P.set('npc-0004', 'helm', 'part-helm-a'); }
    if (s === 80) ctx.saves.load(1);
    if (s > 60 && s < 80 && P.get('npc-0004', 'helm') !== 'part-helm-a') throw new Error('the change at step 60 did not hold');
    if (s > 80 && P.get('hero-0001', 'chest') === 'part-chest-b' && P.get('npc-0003', 'boots') === 'part-boots-a' && P.get('npc-0004', 'helm') === null) ctx.game.add('loaded', 1);
  },
};
`;

const IDLE = `export default { step(state, ctx) {} };`;

const RIG = (() => {
  const r = readModelRig(socketGlb(), RIG_ID);
  if (!r.ok) throw new Error(r.message);
  return r.rig;
})();

const CONTROLLER = {
  controllerId: 'ctl-slide',
  name: 'Slide',
  parameters: [],
  states: [{ id: 'st-slide', name: 'Slide', motion: { kind: 'clip', clip: { assetId: RIG_ID, clip: 'slide', duration: 4 } }, speed: 1, loop: true }],
  transitions: [],
  entry: 'st-slide',
  events: [],
};

function snapshot(withParts = true): Any {
  const parts = (slots: Record<string, Any>) => (withParts ? { parts: { slots } } : {});
  const entities: Any[] = [
    { id: 'cam-main', components: { transform: T([0, 3, 12]), camera: { type: 'perspective', fovY: 50, near: 0.1, far: 200 } } },
    { id: 'hero-0001', components: { transform: T([-2, 0, 0]), model: { asset: { assetId: RIG_ID } }, animator: { controller: 'ctl-slide' }, ...parts({ chest: { asset: 'part-chest-a' }, boots: { asset: null } }) } },
    { id: 'gem-0001', components: { transform: T([5, 5, 5]), box: { size: [0.2, 0.2, 0.2], material: { color: '#3366ff' } }, socketAttach: { target: 'hero-0001', node: 'hand', position: [0, 0.25, 0] } } },
    { id: 'rider-0001', components: { transform: T([-4, 1, 0]), box: { size: [0.3, 0.3, 0.3], material: { color: '#33aa55' } } } },
    { id: 'director-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'director', values: {} } } },
  ];
  for (let i = 0; i < CROWD; i += 1) entities.push({ id: crowdId(i), components: { transform: T([(i % 15) * 2, 0, Math.floor(i / 15) * 2]), model: { asset: { assetId: RIG_ID } } } });
  return {
    snapshotId: 'parts@r1',
    projectId: 'parts',
    revision: 1,
    scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
    scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }],
    animators: [CONTROLLER],
    rigs: { [RIG_ID]: RIG },
    ...(withParts ? { partRigs: PART_RIGS } : {}),
    saveSchema: { version: 1, slots: 2, sections: ['components', 'storage'] },
  };
}

const PATTERN = [1, 2, 1, 0, 3, 1, 1, 2, 0, 1];

interface Run {
  h: Harness;
  digests: string[];
  /** The gem's socket position by step (from the host's observation). */
  gem: Map<number, number[]>;
  counters: Record<string, number>;
  /** The written slots the page's runtime surface hands the renderer at step 100 (the worker's frames in worker mode). */
  written: [string, Any][];
}

async function run(mode: Mode, script: string, steps: number, opts: { withParts?: boolean; stopAt?: number } = {}): Promise<Run> {
  const h = await startHarness(mode, {
    snapshot: snapshot(opts.withParts ?? true),
    settings: { gravity_y: -20, run_speed: 5, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 },
    physics: null,
    behaviors: [behaviorModule('director', script)],
    replay: Array.from({ length: steps + 40 }, (_, s) => ({ stepIndex: s, moveX: 0, jump: 'none' })),
    digestSteps: true,
    storage: true,
    host: { buildId: 'b', container: new FakeNode() },
  });
  let now = 10;
  await h.tick(now);
  const gem = new Map<number, number[]>();
  let counters: Record<string, number> = {};
  let written: [string, Any][] = [];
  let i = 0;
  while (h.digests.length < steps) {
    const n = PATTERN[i++ % PATTERN.length]!;
    now += n * DT;
    await h.tick(now);
    const o = h.host.observe();
    if (!o.ok) continue;
    const step = o.observation.stepIndex;
    const g = (o.observation.sockets ?? []).find((x: Any) => x.entityId === 'gem-0001');
    if (g !== undefined) gem.set(step, [...g.position]);
    if (step < (opts.stopAt ?? Infinity)) counters = { ...(o.observation.counters ?? {}) };
    if (step >= 100 && written.length === 0) written = [...(h.rt.writtenVisuals?.()?.parts?.slots ?? new Map())].map(([id, s]: Any) => [id, { ...s }]);
  }
  return { h, digests: [...h.digests], gem, counters, written };
}

function firstDiff(a: readonly string[], b: readonly string[]): number {
  const n = Math.min(a.length, b.length);
  return a.slice(0, n).findIndex((d, k) => d !== b[k]);
}

describe('parts are simulation state (page and worker)', () => {
  it('slot writes replay alike, dress a crowd in one step, refuse by name, leave sockets and other digests alone, and a restart wears the authored slots', async () => {
    const STEPS = 260;
    const a = await run('single', DRESS, STEPS, { stopAt: 200 });
    const b = await run('single', DRESS, STEPS, { stopAt: 200 });
    const w = await run('worker', DRESS, STEPS, { stopAt: 200 });
    const idle = await run('single', IDLE, STEPS);
    const bare = await run('single', IDLE, STEPS, { withParts: false });
    try {
      expect(firstDiff(a.digests, b.digests), 'first differing step (two page runs)').toBe(-1);
      expect(firstDiff(a.digests, w.digests), 'first differing step (page vs worker)').toBe(-1);
      // Every check of the director held, in the page and in the worker; 600 writes in one step accepted.
      const marks = ['authored', 'set', 'read_now', 'entity_set', 'entity_get', 'slots', 'r_unknown_obj', 'r_no_rig', 'r_slot', 'r_other_rig', 'r_not_part', 'r_entity', 'r_kept', 'cleared'];
      for (const c of [a.counters, w.counters]) {
        for (const m of marks) expect(c[m], m).toBe(1);
        expect(c['many']).toBe(CROWD * SLOTS.length);
      }
      // The refusals are named in the play log.
      const log = (a.h.rt.getDiagnostics() as Any).diagnostics.errors.filter((e: Any) => e.moduleId === 'thirdlight.runtime:parts').map((e: Any) => e.message);
      expect(log.some((m: string) => m.includes('nobody-0001') && m.includes('not loaded'))).toBe(true);
      expect(log.some((m: string) => m.includes('rider-0001') && m.includes('no model'))).toBe(true);
      expect(log.some((m: string) => m.includes('part-other') && m.includes('model-other'))).toBe(true);
      expect(log.some((m: string) => m.includes('model-socket') && m.includes('not a part'))).toBe(true);
      // The page's renderer surface got the written slots (from the worker's frames in worker mode): 151 objects.
      for (const r of [a, w]) {
        const byId = new Map(r.written);
        expect(byId.size).toBe(CROWD + 1);
        expect(byId.get('hero-0001')).toEqual({ chest: { asset: 'part-chest-b' }, helm: { asset: 'part-helm-a', castShadow: false } });
        expect(byId.get(crowdId(149))).toEqual({ chest: { asset: 'part-chest-a' }, boots: { asset: 'part-boots-a' }, helm: { asset: 'part-helm-a' }, gloves: { asset: 'part-gloves-a' } });
      }
      // The restart at step 200 put every object back in its authored slots: nothing written, in the page and the worker.
      for (const r of [a, w]) expect(r.h.rt.writtenVisuals().parts.slots.size).toBe(0);
      expect(a.h.rt.entityFieldsState()).toBeNull();
      // A run that writes no part: its digests equal those of the same scene without parts (and the dressing run's before its first write).
      expect(firstDiff(idle.digests, bare.digests)).toBe(-1);
      expect(idle.h.rt.entityFieldsState()).toBeNull();
      // (The first frame runs several steps: the first digests are of the steps before the first write at step 20.)
      expect(firstDiff(a.digests, idle.digests)).toBeGreaterThan(0);
      // The gem on the hand rides through every swap exactly as when nothing is swapped.
      let compared = 0;
      for (const [step, p] of a.gem) {
        const q = idle.gem.get(step);
        // (Until the restart at step 200, which starts the dressing run's animator over.)
        if (q === undefined || step >= 200) continue;
        expect(p, `gem at step ${step}`).toEqual(q);
        compared += 1;
      }
      expect(compared).toBeGreaterThan(100);
    } finally {
      for (const r of [a, b, w, idle, bare]) await r.h.dispose();
    }
  }, 240_000);

  it('a save holds the slots as it holds material swaps, and a load wears them again', async () => {
    for (const mode of ['single', 'worker'] as const) {
      const r = await run(mode, SAVE, 160);
      try {
        // (The load puts the counters back as saved too: only steps after it count.)
        expect(r.counters['loaded'] ?? 0, mode).toBeGreaterThan(10);
        const byId = new Map((r.h.rt.writtenVisuals().parts.slots as Map<string, Any>));
        expect(byId.get('hero-0001')).toEqual({ chest: { asset: 'part-chest-b' } });
        expect(byId.get('npc-0003')).toEqual({ boots: { asset: 'part-boots-a' } });
        expect(byId.has('npc-0004')).toBe(false);
      } finally {
        await r.h.dispose();
      }
    }
  }, 120_000);
});
