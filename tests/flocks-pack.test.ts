/**
 * The Flocks pack (`packs/flocks`): its effects are valid, compile with no
 * diagnostic, draw models the pack carries and hold as many as the system
 * has room for; flown on the CPU reference each stays a flock for half a
 * minute (all of them still there, inside the effect's culling box, off the
 * ground where they are birds, at the speeds asked for, going the way their
 * neighbours go). Its models face +Z, are one metre across the wings or
 * along the fish (a particle's size is that length) and carry a colour a
 * vertex. Adding it to a project over HTTP: packages/backend/src/packs.test.ts.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { EffectInstance } from '@thirdlight/effects';
import { canonicalEffect, effectAssetRefs, validateEffect, type EffectDef, type ModelErrorV2 } from '@thirdlight/project-model';
import { readGlb } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

const DIR = join(__dirname, '..', 'packs', 'flocks');
const PACK = JSON.parse(readFileSync(join(DIR, 'pack.json'), 'utf8')) as {
  assets: { assetId: string; kind: string; file: string; sha256: string; bytes: number }[];
  commands: { op: string; args: Record<string, unknown> }[];
};
const EFFECTS = PACK.commands.filter((c) => c.op === 'setEffect').map((c) => c.args['effect'] as EffectDef);
const DT = 1 / 60;
const block = (e: EffectDef, type: string): Record<string, unknown> => ({ ...(e.systems[0]!.graph.nodes.find((n) => n.type === type) as { data?: Record<string, unknown> }).data });

describe("the Flocks pack's effects", () => {
  it('are valid, in their stored form, compile with no diagnostic and draw the pack\'s models', () => {
    expect(EFFECTS.map((e) => e.effectId)).toEqual(['flocks-birds', 'flocks-starlings', 'flocks-gulls', 'flocks-school']);
    for (const e of EFFECTS) {
      const errors: ModelErrorV2[] = [];
      validateEffect(structuredClone(e), e.effectId, errors);
      expect(errors, e.effectId).toEqual([]);
      expect(JSON.parse(JSON.stringify(canonicalEffect(e))), e.effectId).toEqual(e);
      expect(new EffectInstance(e).diagnostics, e.effectId).toEqual([]);
      const models = effectAssetRefs(e);
      expect(models.length, e.effectId).toBe(1);
      expect(PACK.assets.find((a) => a.assetId === models[0]!.id)?.kind, e.effectId).toBe(models[0]!.asset);
      // A looping burst adds more each cycle unless those held already fill the system.
      expect([block(e, 'spawn.burst')['count'], block(e, 'init.lifetime')['hold']], e.effectId).toEqual([e.systems[0]!.maxParticles, true]);
    }
  });

  // Thousands are slow on the reference: a flock of 160 of the starlings obeys the same rules.
  it.each(EFFECTS.map((e) => [e.name, e] as const))('%s: stays a flock for half a minute', (_name, full) => {
    const e = structuredClone(full);
    const count = Math.min(160, e.systems[0]!.maxParticles);
    e.systems[0]!.maxParticles = count;
    const inst = new EffectInstance(e);
    const s = inst.systems[0]!;
    const p = (i: number): number[] => [0, 1, 2].map((k) => s.position[i * 3 + k]!);
    const v = (i: number): number[] => [0, 1, 2].map((k) => s.velocity[i * 3 + k]!);
    const birds = e.effectId !== 'flocks-school';
    for (let second = 1; second <= 30; second++) {
      for (let k = 0; k < 1 / DT; k++) inst.step(DT, {});
      expect(s.count, `${second} s`).toBe(count);
      for (let i = 0; i < count; i++) {
        p(i).forEach((x, k) => expect(Math.abs(x - e.bounds.center[k]!), `${second} s, ${i}, axis ${k}`).toBeLessThan(e.bounds.size[k]! / 2));
        if (birds) expect(p(i)[1], `${second} s, ${i}`).toBeGreaterThan(2);
      }
    }
    const { speedMin, speedMax } = { speedMin: 8, speedMax: 13, ...block(e, 'update.cruise') } as { speedMin: number; speedMax: number };
    // The other forces push most of a dense flock a little past its fastest.
    const speeds = Array.from({ length: count }, (_, i) => Math.hypot(...v(i))).sort((a, b) => a - b);
    expect(speeds[count >> 1]).toBeGreaterThan(speedMin);
    expect(speeds[count >> 1]).toBeLessThan(speedMax * 1.25);
    // How much each goes the way of the three nearest it.
    let together = 0;
    for (let i = 0; i < count; i++) {
      const away = (j: number): number => Math.hypot(...p(j).map((x, k) => x - p(i)[k]!));
      const near = Array.from({ length: count }, (_, j) => j).filter((j) => j !== i).sort((a, b) => away(a) - away(b)).slice(0, 3);
      for (const j of near) together += v(i).reduce((n, x, k) => n + x * v(j)[k]!, 0) / (Math.hypot(...v(i)) * Math.hypot(...v(j))) / (3 * count);
    }
    // Gulls keep apart and mostly go their own way; the others fly as one.
    expect(together).toBeGreaterThan(e.effectId === 'flocks-gulls' ? 0.3 : 0.85);
  });
});

describe("the Flocks pack's models", () => {
  it('face +Z, one metre across the wings or along the fish, in the colour of their vertices', () => {
    for (const a of PACK.assets) {
      const bytes = new Uint8Array(readFileSync(join(DIR, 'assets', a.file)));
      expect([bytes.byteLength, createHash('sha256').update(bytes).digest('hex')], a.assetId).toEqual([a.bytes, a.sha256]);
      const glb = readGlb(bytes);
      if (typeof glb === 'string') throw new Error(glb);
      const json = glb.json as { accessors: { count: number; min?: number[]; max?: number[] }[]; bufferViews: { byteOffset: number }[]; meshes: { primitives: { attributes: Record<string, number>; indices: number }[] }[]; images?: unknown };
      const { attributes, indices } = json.meshes[0]!.primitives[0]!;
      const box = json.accessors[attributes['POSITION']!]!;
      const size = [0, 1, 2].map((k) => box.max![k]! - box.min![k]!);
      const along = a.assetId === 'flocks-fish' ? 2 : 0;
      expect(size[along], a.assetId).toBeCloseTo(1, 5);
      expect(Math.max(...size), a.assetId).toBeCloseTo(1, 5);
      // The nose (a fish's, a beak) is the point furthest along +Z, on the middle line; what trails behind it is wide or tall (a tail).
      const floats = (accessor: number): Float32Array => new Float32Array(glb.bin!.slice(json.bufferViews[accessor]!.byteOffset).buffer, 0, json.accessors[accessor]!.count * 3);
      const position = floats(attributes['POSITION']!);
      const at = (i: number): number[] => [...position.subarray(i * 3, i * 3 + 3)];
      const byZ = Array.from({ length: box.count }, (_, i) => i).sort((i, j) => at(j)[2]! - at(i)[2]!);
      expect(Math.hypot(at(byZ[0]!)[0]!, at(byZ[0]!)[1]!), a.assetId).toBeLessThan(0.01);
      expect(Math.hypot(at(byZ.at(-1)!)[0]!, at(byZ.at(-1)!)[1]!), a.assetId).toBeGreaterThan(0.04);
      const normal = floats(attributes['NORMAL']!);
      for (let i = 0; i < box.count; i++) expect(Math.hypot(...normal.subarray(i * 3, i * 3 + 3)), `${a.assetId} normal ${i}`).toBeCloseTo(1, 4);
      const colours = floats(attributes['COLOR_0']!);
      expect(colours.every((c) => c >= 0 && c <= 1), a.assetId).toBe(true);
      expect(json.images, a.assetId).toBeUndefined();
      expect(json.accessors[indices]!.count / 3, a.assetId).toBeLessThan(200);
      // Painted by its vertices, not the one white the file's material says.
      expect(PACK.commands, a.assetId).toContainEqual({ op: 'setAssetOptions', args: { assetId: a.assetId, vertexColors: 'tint' } });
    }
  });
});
