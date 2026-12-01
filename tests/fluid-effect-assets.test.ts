/**
 * The fluids' engine effects as assets: project-model's definitions
 * (`FLUID_EFFECTS`, the ids the runtime plays) are valid effects, compile
 * with no diagnostic and make particles on the CPU reference evaluator as
 * each is meant to (the splash's droplets fall back and die at the surface,
 * the wake's flecks stay on it, the mist loops), and the Basic Kit's
 * `pack.json` ships exactly them (its content check; adding them to a
 * project over HTTP: packages/backend/src/packs.test.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EffectInstance } from '@thirdlight/effects';
import { FLUID_EFFECT_IDS, FLUID_EFFECTS, validateEffect, type EffectDef, type ModelErrorV2 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

const PACK = JSON.parse(readFileSync(join(__dirname, '..', 'packs', 'basic-kit', 'pack.json'), 'utf8')) as { commands: { op: string; args: Record<string, unknown> }[] };
const byId = (id: string): EffectDef => FLUID_EFFECTS.find((e) => e.effectId === id)!;
const DT = 1 / 60;
const run = (inst: EffectInstance, seconds: number): void => {
  for (let k = 0; k < Math.round(seconds / DT); k++) inst.step(DT, {});
};
const living = (inst: EffectInstance): number => inst.systems.reduce((n, s) => n + s.count, 0);

describe("the fluids' effects", () => {
  it('are valid effects with the ids the engine plays, compiling with no diagnostic', () => {
    expect(FLUID_EFFECTS.map((e) => e.effectId)).toEqual([FLUID_EFFECT_IDS.splash, FLUID_EFFECT_IDS.wake, FLUID_EFFECT_IDS.mist]);
    for (const e of FLUID_EFFECTS) {
      const errors: ModelErrorV2[] = [];
      validateEffect(structuredClone(e), e.effectId, errors);
      expect(errors, e.effectId).toEqual([]);
      expect(new EffectInstance(e).diagnostics, e.effectId).toEqual([]);
      // Drawn with the player's default sprite: no texture or model is named.
      expect(JSON.stringify(e)).not.toMatch(/"(texture|model)":"[^"]/);
    }
  });

  it('the splash throws droplets up that fall back and die at the surface, and is over; the wake stays on the surface; the mist loops', () => {
    const splash = new EffectInstance(byId(FLUID_EFFECT_IDS.splash));
    run(splash, 0.2);
    const spray = splash.systems[0]!;
    expect(spray.count).toBe(40);
    let top = 0;
    for (let i = 0; i < spray.count; i++) top = Math.max(top, spray.position[i * 3 + 1]!);
    expect(top).toBeGreaterThan(0.3);
    run(splash, 1.4);
    expect(living(splash)).toBe(0);
    const wake = new EffectInstance(byId(FLUID_EFFECT_IDS.wake));
    run(wake, 0.5);
    const foam = wake.systems[0]!;
    expect(foam.count).toBe(6);
    for (let i = 0; i < foam.count; i++) expect(Math.abs(foam.position[i * 3 + 1]!)).toBeLessThan(1e-9);
    run(wake, 2);
    expect(living(wake)).toBe(0);
    const mist = new EffectInstance(byId(FLUID_EFFECT_IDS.mist));
    run(mist, 6);
    expect(living(mist)).toBeGreaterThan(30);
  });

  it("are what the Basic Kit's pack.json ships", () => {
    const shipped = PACK.commands.filter((c) => c.op === 'setEffect').map((c) => c.args['effect']);
    expect(shipped).toEqual(JSON.parse(JSON.stringify(FLUID_EFFECTS)));
  });
});
