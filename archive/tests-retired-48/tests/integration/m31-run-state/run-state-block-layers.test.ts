/**
 * Archived in 48.2 (block layers removed): cases moved out of run-state.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import { describe, expect, it } from 'vitest';
import { BlockGrid, applyBlockEdits, dialogueForRuntime, type DialogueDocument } from '@thirdlight/project-model';
import { physics3DConfigOf } from '@thirdlight/runtime';
import { FakeNode, behaviorModule, startHarness, type Mode } from '../m22-worker/harness';
import { MODULES_3D } from '../3d/character-kit';

describe('run-state.test.ts: block layers (retired)', () => {
describe('a streamed world restarts with the rings of its start', () => {
  it('a run that ended far away restarts with the collision ring round the start, and repeats the first run; page and worker', async () => {
    for (const mode of ['single', 'worker'] as const) {
      const { logs, resident, startColliders, errors } = await streamedRuns(mode);
      expect(errors).toEqual([]);
      expect(logs[0]!.length).toBe(41);
      // The player walked along the floor into the next chunks (out of the start's ring) and stayed on it.
      const end = logs[0]!.at(-1)!;
      expect(end[1]).toBeGreaterThan(12);
      expect(end[2]).toBeGreaterThan(0.85);
      expect(logs[1], `${mode} run 2`).toEqual(logs[0]);
      expect(logs[2], `${mode} run 3`).toEqual(logs[0]);
      if (mode === 'single') {
        // The ring at the start of every run is the first run's, step by step (the first frame ran the first run's
        // first steps at once: compared from the first one sampled).
        const from = resident[0]!.findIndex((n) => n !== undefined);
        expect(from).toBeGreaterThan(0);
        expect(from).toBeLessThan(20);
        expect(resident[1]!.slice(from)).toEqual(resident[0]!.slice(from));
        expect(resident[2]!.slice(from)).toEqual(resident[0]!.slice(from));
        // Each run starts on a world holding what the first run's held (the capsule: the floor's chunks come with
        // the ring after the first step), not the last run's ring round where it ended.
        expect(startColliders).toEqual([1, 1, 1]);
      }
    }
  }, 180_000);
});
});

/** A streamed block floor 160 m long (one-metre cells, 16 m chunks) whose collision ring reaches 4 m round the player. */
function streamedFloor(): { entity: Any; data: Any; types: Any[] } {
  const layer = { cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [160, 2, 16] }, streaming: { render: 4, collision: 4, hysteresis: 2 } };
  const types = [{ blockId: 'stone', name: 'Stone', variants: [{ color: '#888888' }], shape: 'full' }];
  const g = new BlockGrid(layer as Any);
  applyBlockEdits(g, [{ kind: 'fill', box: [0, 0, 0, 160, 2, 16], cell: { block: 'stone' } }], { types: new Map(types.map((t) => [t.blockId, t as Any])), stamps: new Map() });
  return { entity: { id: 'floor-0001', components: { transform: T([-1, -1, -8]), blockLayer: layer } }, data: g.toData('floor-0001', null, g.takeDirty().chunks)!, types };
}

async function streamedRuns(mode: Mode): Promise<{ logs: Any[][]; resident: number[][]; startColliders: number[]; errors: Any[] }> {
  const floor = streamedFloor();
  const startColliders: number[] = [];
  const settings = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
  const entities: Any[] = [
    { id: 'player-0001', components: { transform: T([1, 0.91, 0]), controller: {} } },
    floor.entity,
    { id: 'walker-0001', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'walker', values: {} } } },
  ];
  const h = await startHarness(mode, {
    snapshot: { snapshotId: 'stream-runs@r1', projectId: 'stream-runs', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities, blocks: [floor.data] }, scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }], blockTypes: floor.types },
    storage: true,
    settings,
    physics: physics3DConfigOf(entities, settings),
    modules: MODULES_3D,
    behaviors: [behaviorModule('walker', WALKER)],
    // The colliders the world holds right after each run's rebuild (the world the run starts on).
    wrapPhysics: (port: Any) =>
      new Proxy(port, {
        get: (target, key) =>
          key === 'restartWorld'
            ? (...args: Any[]) => {
                target.restartWorld(...args);
                startColliders.push(target.diagnostics().worldColliderCount);
              }
            : typeof target[key] === 'function' ? target[key].bind(target) : target[key],
      }),
  });
  const rt = h.rt as Any;
  const resident: number[][] = [[], [], []];
  try {
    let now = 10;
    // The first frame anchors the clock: from then on each frame is one step.
    await h.tick(now);
    for (let r = 0; r < 3; r += 1) {
      for (let i = 0; i < 820; i += 1) {
        now += DT;
        await h.tick(now);
        // The collision ring's chunks after each of a run's first steps (the main thread's runtime reports them).
        const d = rt.getDiagnostics();
        if (mode !== 'single' || !d.ok) continue;
        const start = rt.runStart();
        const runStep = d.diagnostics.stepIndex - start.step;
        if (runStep < 30) resident[start.run]![runStep] = d.diagnostics.worldStream?.collision.resident ?? -1;
      }
      if (r < 2) expect(h.host.control('replay').ok).toBe(true);
    }
    const d = rt.getDiagnostics();
    const values = await h.storage();
    return { logs: [0, 1, 2].map((r) => (values[`walk${r}`] ?? []) as Any[]), resident, startColliders, errors: d.ok ? d.diagnostics.errors.filter((e: Any) => e.code !== 'behavior_log') : [d] };
  } finally {
    await h.dispose();
  }
}

/** Walks the player right for 6 s, then stands; logs its exact position every 10 of its steps (one key per run). */
const WALKER = `
export default {
  instantiate() { return { n: 0, run: -1 }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (s.n === 0) { s.run = ctx.save.get('runs') ?? 0; ctx.save.set('runs', s.run + 1); }
    const n = s.n++;
    if (n >= 10 && n < 730) ctx.emit({ kind: 'control_move', value: 1 });
    if (n % 20 !== 0 || n > 800) return;
    const key = 'walk' + s.run;
    const log = ctx.save.get(key) ?? [];
    const t = ctx.world.transform('player-0001');
    log.push([n, ...t.position]);
    ctx.save.set(key, log);
  },
};
`;


