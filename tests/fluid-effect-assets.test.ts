/**
 * The fluids' engine effects as assets: project-model's definitions
 * (`FLUID_EFFECTS`, the ids the runtime plays) are valid effects, compile
 * with no diagnostic and make particles on the CPU reference evaluator as
 * each is meant to (the splash's droplets fall back and die at the surface,
 * the wake's flecks stay on it, the mist loops), and the Basic Kit's
 * `pack.json` ships exactly them (its content check; adding them to a
 * project over HTTP: packages/backend/src/packs.test.ts), with the soft
 * round sprite every particle draws: a KTX2 whose transcoded alpha (as a
 * page reads it) is a round dot, opaque in the middle and clear past its
 * rim, never a square.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createHash } from 'node:crypto';

import { EffectInstance } from '@thirdlight/effects';
import { FLUID_EFFECT_IDS, FLUID_EFFECT_SPRITE, FLUID_EFFECTS, validateEffect, type EffectDef, type ModelErrorV2 } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';
import { transcodeKtx2Levels } from '../tools/voxel-bench/three-basis';

const KIT = join(__dirname, '..', 'packs', 'basic-kit');
const PACK = JSON.parse(readFileSync(join(KIT, 'pack.json'), 'utf8')) as { assets: { assetId: string; kind: string; file: string; sha256: string; bytes: number }[]; commands: { op: string; args: Record<string, unknown> }[] };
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
      // Every billboard draws the kit's soft round sprite (a texture-less billboard draws a square); no model is named.
      const outputs = e.systems.flatMap((s) => s.graph.nodes.filter((n) => n.type.startsWith('output.')));
      expect(outputs.map((n) => [n.type, (n as { data?: Record<string, unknown> }).data?.['texture']]), e.effectId).toEqual(outputs.map(() => ['output.billboard', FLUID_EFFECT_SPRITE]));
      expect(JSON.stringify(e)).not.toMatch(/"model":"[^"]/);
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

  it("draw the kit's sprite: a small KTX2 whose alpha is a soft round dot", async () => {
    const a = PACK.assets.find((x) => x.assetId === FLUID_EFFECT_SPRITE)!;
    expect(a).toMatchObject({ kind: 'texture', file: 'textures/basic-soft-dot.ktx2' });
    const bytes = new Uint8Array(readFileSync(join(KIT, 'assets', a.file)));
    expect(bytes.byteLength).toBe(a.bytes);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(a.sha256);
    expect(bytes.byteLength).toBeLessThan(4096);
    const { levels, width, height } = await transcodeKtx2Levels(bytes);
    expect([width, height]).toEqual([64, 64]);
    expect(levels.length).toBe(7);
    const top = levels[0]!;
    const alpha = (x: number, y: number): number => top.data[(y * top.width + x) * 4 + 3]!;
    const rgb = (x: number, y: number): number[] => [0, 1, 2].map((k) => top.data[(y * top.width + x) * 4 + k]!);
    // Opaque white in the middle; clear in the corners and just past the rim on every side (a square would be opaque there).
    expect(alpha(32, 32)).toBeGreaterThan(230);
    expect(rgb(32, 32).every((c) => c > 240)).toBe(true);
    for (const [x, y] of [[0, 0], [63, 0], [0, 63], [63, 63], [6, 6], [57, 57]]) expect(alpha(x!, y!), `corner ${x},${y}`).toBeLessThan(12);
    for (const [x, y] of [[32, 0], [0, 32], [63, 32], [32, 63]]) expect(alpha(x!, y!), `rim ${x},${y}`).toBeLessThan(12);
    // Round: as opaque at a radius along the diagonal as along the axes, and falling from the middle out.
    const r = 16;
    const d = Math.round(r / Math.SQRT2);
    expect(Math.abs(alpha(32 + r, 32) - alpha(32 + d, 32 + d))).toBeLessThan(40);
    expect(alpha(32 + 8, 32)).toBeGreaterThan(alpha(32 + 16, 32));
    expect(alpha(32 + 16, 32)).toBeGreaterThan(alpha(32 + 26, 32));
  });
});
