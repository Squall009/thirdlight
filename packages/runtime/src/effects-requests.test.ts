/**
 * Effect requests are presentation events — recorded in step
 * order, deterministic for the same inputs, never read back by the
 * simulation: scripts (`ctx.effects.play/stop`) and effect components'
 * signals. Neutral fixtures.
 */
import { describe, expect, it } from 'vitest';
import type { EntityV3 } from '@thirdlight/project-model';

import { GameplayBlocks, type BlocksEffectRequest, type BlocksHost } from './blocks';
import { makeM2Runtime, probeSpec, v2Snapshot } from './m2-helpers';
import { EFFECT_LIVE_HANDLES } from './presentation-requests';
import type { EffectParamsResult, EffectRequest, StepContext, TransformState } from './types';

const HZ = 120;
const T = (x: number, y: number) => ({ position: [x, y, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
const ent = (id: string, x: number, y: number, components: Record<string, unknown>): EntityV3 => ({ id, components: { transform: T(x, y), ...components } }) as unknown as EntityV3;

function blocksWith(entities: EntityV3[], character: { x: number; y: number }): { blocks: GameplayBlocks; requests: BlocksEffectRequest[]; character: { x: number; y: number } } {
  const curr = new Map<string, TransformState>();
  for (const e of entities) {
    const t = e.components.transform;
    curr.set(e.id, { position: [...t.position] as [number, number, number], rotation: [...t.rotation] as [number, number, number, number], scale: [...t.scale] as [number, number, number] });
  }
  const out = { blocks: undefined as unknown as GameplayBlocks, requests: [] as BlocksEffectRequest[], character };
  const host: BlocksHost = {
    hz: HZ,
    curr,
    characters: [{ id: 'player-0001', capsule: { radius: 0.3, halfHeight: 0.6, offset: { x: 0, y: 0 } }, skin: 0.01, offsetZ: 0 }],
    groundEntityId: () => null,
    effect: (r) => out.requests.push(r),
  };
  curr.set('player-0001', { position: [character.x, character.y, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
  out.blocks = new GameplayBlocks(host, entities);
  return out;
}

describe('effect components', () => {
  it('an effect component restarts on its signal and stops on its stop signal (entity order)', () => {
    const h = blocksWith([ent('fire-0001', 0, 0, { effect: { effectId: 'fx-fire', playOnStart: false, signal: 'light', stopSignal: 'douse' } }), ent('fire-0002', 4, 0, { effect: { effectId: 'fx-fire', signal: 'light' } }), ent('lamp-0001', 8, 0, { effect: { effectId: 'fx-glow' } })], { x: 100, y: 100 });
    h.blocks.emit('light');
    h.blocks.beforeStep(1);
    expect(h.requests).toEqual([
      { op: 'play', effectId: 'fx-fire', entityId: 'fire-0001', position: [0, 0, 0], source: 'component' },
      { op: 'play', effectId: 'fx-fire', entityId: 'fire-0002', position: [0, 0, 0], source: 'component' },
    ]);
    h.blocks.emit('douse');
    h.blocks.beforeStep(2);
    expect(h.requests.slice(2)).toEqual([{ op: 'stop', effectId: '', entityId: 'fire-0001', position: [0, 0, 0], source: 'component' }]);
    // Unloaded entities no longer react.
    h.blocks.remove(new Set(['fire-0001', 'fire-0002']));
    h.blocks.emit('light');
    h.blocks.beforeStep(3);
    expect(h.requests).toHaveLength(3);
  });
});

describe('ctx.effects (scripts)', () => {
  /** A script that plays at step 2 (on itself and at a point), stops the first at step 4, and tries 40 plays at step 6. */
  function run(): { requests: EffectRequest[]; handles: number[] } {
    const handles: number[] = [];
    const h = makeM2Runtime({
      modules: ['thirdlight.test-fx:probe'],
      specs: [
        probeSpec({
          id: 'thirdlight.test-fx:probe',
          phases: ['intent'],
          step: (_phase, ctx: StepContext) => {
            const fx = ctx.effects!;
            if (ctx.stepIndex === 2) {
              handles.push(fx.play('fx-burst', { entityId: 'box-0001', position: [0, 1, 0], params: { tint: '#ff0000', rate: 3, bad: {} as unknown as number } }));
              handles.push(fx.play('fx-burst', { position: [1, 2, 3] }));
              handles.push(fx.play('Not An Id'));
            }
            if (ctx.stepIndex === 4) {
              fx.stop(handles[0]!);
              fx.stop('box-0001');
            }
            if (ctx.stepIndex === 6) for (let i = 0; i < 40; i++) handles.push(fx.play('fx-spam'));
          },
        }),
      ],
    });
    h.boot();
    for (let k = 1; k <= 60; k++) h.tick(k / 60);
    const requests = (h.rt as unknown as { takeEffectRequests(): EffectRequest[] }).takeEffectRequests();
    return { requests, handles };
  }

  it('records plays and stops in step order with handles, refuses bad ids and more than 32 plays a step, and is deterministic', () => {
    const a = run();
    const b = run();
    expect(b).toEqual(a);
    expect(a.handles.slice(0, 3)).toEqual([1, 2, 0]);
    const first = a.requests.slice(0, 4).map((r) => ({ op: r.op, effectId: r.effectId, handle: r.handle, entityId: r.entityId, position: r.position, params: r.params, source: r.source }));
    expect(first).toEqual([
      { op: 'play', effectId: 'fx-burst', handle: 1, entityId: 'box-0001', position: [0, 1, 0], params: { tint: '#ff0000', rate: 3 }, source: 'script' },
      { op: 'play', effectId: 'fx-burst', handle: 2, entityId: null, position: [1, 2, 3], params: null, source: 'script' },
      { op: 'stop', effectId: '', handle: 1, entityId: null, position: [0, 0, 0], params: null, source: 'script' },
      { op: 'stop', effectId: '', handle: 0, entityId: 'box-0001', position: [0, 0, 0], params: null, source: 'script' },
    ]);
    expect(a.requests[0]!.stepIndex).toBeLessThan(a.requests[2]!.stepIndex);
    // Step 6: 32 plays, then refusals (handle 0).
    const spam = a.handles.slice(3);
    expect(spam.filter((x) => x > 0)).toHaveLength(32);
    expect(spam.slice(32).every((x) => x === 0)).toBe(true);
    expect(a.requests.filter((r) => r.effectId === 'fx-spam')).toHaveLength(32);
  });

  it('taking the requests changes nothing the simulation computes', () => {
    const plain = makeM2Runtime({ modules: ['thirdlight.test-fx:probe'], specs: [probeSpec({ id: 'thirdlight.test-fx:probe', phases: ['intent'], step: (_p, ctx) => void ctx.effects?.play('fx-burst', { position: [0, 0, 0] }) })] });
    const taken = makeM2Runtime({ modules: ['thirdlight.test-fx:probe'], specs: [probeSpec({ id: 'thirdlight.test-fx:probe', phases: ['intent'], step: (_p, ctx) => void ctx.effects?.play('fx-burst', { position: [0, 0, 0] }) })] });
    plain.boot();
    taken.boot();
    for (let k = 1; k <= 30; k++) {
      plain.tick(k / 60);
      taken.tick(k / 60);
      (taken.rt as unknown as { takeEffectRequests(): EffectRequest[] }).takeEffectRequests();
    }
    const state = (h: typeof plain): unknown => {
      const s = h.rt.getInterpolatedState();
      return s.ok ? s.state.transforms : null;
    };
    expect(state(taken)).toEqual(state(plain));
    // Without a taker the queue keeps only the newest 256.
    expect((plain.rt as unknown as { takeEffectRequests(): EffectRequest[] }).takeEffectRequests().length).toBeLessThanOrEqual(256);
  });
});

describe('ctx.effects.setParams', () => {
  const TABLE = { rain: [{ key: 'intensity', type: 'float', min: 0, max: 1 }, { key: 'tint', type: 'color' }], spark: [] };
  /** A script: plays rain (1) and a spark (2) at step 2, changes them at step 3, stops rain at step 4 and changes it again. */
  function run(table: unknown): { answers: EffectParamsResult[]; requests: EffectRequest[] } {
    const answers: EffectParamsResult[] = [];
    let rain = 0;
    let spark = 0;
    const h = makeM2Runtime({
      snapshot: { ...(v2Snapshot() as object), ...(table !== undefined ? { effectParameters: table } : {}) },
      modules: ['thirdlight.test-fx:probe'],
      specs: [
        probeSpec({
          id: 'thirdlight.test-fx:probe',
          phases: ['intent'],
          step: (_phase, ctx: StepContext) => {
            const fx = ctx.effects!;
            if (ctx.stepIndex === 2) {
              rain = fx.play('rain', { params: { intensity: 0.2 } });
              spark = fx.play('spark');
            }
            if (ctx.stepIndex === 3) {
              answers.push(fx.setParams(rain, { intensity: 0.8, tint: '#336699' }));
              answers.push(fx.setParams(rain, { wetness: 1 }));
              answers.push(fx.setParams(rain, { intensity: 4 }));
              answers.push(fx.setParams(rain, { intensity: 'lots' as unknown as number }));
              answers.push(fx.setParams(spark, { intensity: 1 }));
              answers.push(fx.setParams(99, { intensity: 1 }));
              answers.push(fx.setParams(rain, {}));
            }
            if (ctx.stepIndex === 4) {
              fx.stop(rain);
              answers.push(fx.setParams(rain, { intensity: 0.5 }));
            }
          },
        }),
      ],
    });
    h.boot();
    for (let k = 1; k <= 10; k++) h.tick(k / 60);
    return { answers, requests: (h.rt as unknown as { takeEffectRequests(): EffectRequest[] }).takeEffectRequests() };
  }

  it('changes a running play by its handle, refusing by name: unknown handle, unknown or private parameter, a bad value', () => {
    const { answers, requests } = run(TABLE);
    expect(answers.map((a) => (a.ok ? `ok ${a.changed}` : a.reason))).toEqual(['ok 2', 'unknown_param', 'invalid', 'invalid', 'unknown_param', 'unknown_handle', 'invalid', 'unknown_handle']);
    expect(answers[1]!.ok === false && answers[1]!.message).toContain('"wetness"');
    // Only the accepted change reaches the renderer, as a set of handle 1 carrying the values.
    const sets = requests.filter((r) => r.op === 'set');
    expect(sets.map((r) => ({ handle: r.handle, effectId: r.effectId, params: r.params }))).toEqual([{ handle: 1, effectId: 'rain', params: { intensity: 0.8, tint: '#336699' } }]);
  });

  it('without the effects\' table (a run not told them) only handles and value shapes are checked', () => {
    const { answers } = run(undefined);
    expect(answers.map((a) => (a.ok ? `ok ${a.changed}` : a.reason))).toEqual(['ok 2', 'ok 1', 'ok 1', 'ok 1', 'ok 1', 'unknown_handle', 'invalid', 'unknown_handle']);
  });

  it('remembers the newest plays only: a handle older than that many plays is refused as unknown', () => {
    let first: EffectParamsResult | null = null;
    let last: EffectParamsResult | null = null;
    const h = makeM2Runtime({
      modules: ['thirdlight.test-fx:probe'],
      specs: [
        probeSpec({
          id: 'thirdlight.test-fx:probe',
          phases: ['intent'],
          step: (_phase, ctx: StepContext) => {
            const fx = ctx.effects!;
            // 32 plays a step (the per-step cap) until past the remembered count.
            if (ctx.stepIndex <= Math.ceil(EFFECT_LIVE_HANDLES / 32) + 1) for (let i = 0; i < 32; i++) fx.play('spark');
            else if (first === null) {
              first = fx.setParams(1, { size: 1 });
              last = fx.setParams(32 * (ctx.stepIndex - 1), { size: 1 });
            }
          },
        }),
      ],
    });
    h.boot();
    for (let k = 1; k <= 60; k++) h.tick(k / 60);
    expect(first).toMatchObject({ ok: false, reason: 'unknown_handle' });
    expect(last).toMatchObject({ ok: true, changed: 1 });
  });

  it('a malformed effects table is a named snapshot error', () => {
    expect(() => makeM2Runtime({ snapshot: { ...(v2Snapshot() as object), effectParameters: { 'Bad Id': [] } }, modules: [], specs: [] })).toThrow(/effectParameters/);
  });
});
