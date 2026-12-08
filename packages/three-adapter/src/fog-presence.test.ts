/**
 * Fog's presence field on the GPU side (its step against the CPU reference:
 * tests/fog-presence.test.ts): when it is made and when its pass runs (never
 * without an interactive gas in the drawn window and a press, never at a
 * tier that runs no interactive fog, never on WebGL 2), what it holds, its
 * one compute program, and the march's key that builds the march reading it
 * only once it is made. The programs' texture counts are
 * voxel-texture-units.test.ts's.
 */
import { FOG_PRESENCE_BYTES, LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';
import { residentBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';

import type { N } from './effects-tsl';
import { fogInteractiveFromUrl } from './fog-presence';
import { countingRenderer, gasSource, marchWith, walkThrough } from './fog-march-fixture';
import type { FogSlotLook } from './fog-march';
import { gpuPassHides } from './gpu-pass-hides';
import { STAMP_FLOATS, type InteractionStamps } from './interaction-field';
import { computeWgsl } from './test-wgsl';

const MIST = 4010;
const PLAIN: FogSlotLook = { colour: [0.8, 0.85, 0.9], perMetre: 0.5, lit: 1, glow: 0, noiseMetres: 0, regrowSeconds: 0 };
const INTERACTIVE: FogSlotLook = { ...PLAIN, regrowSeconds: 3 };
const NONE: InteractionStamps = { packed: new Float32Array(STAMP_FLOATS), count: 0, longestRecovery: 0 };
const MEDIUM = LIGHTING_TIER_SETTINGS.medium.fog;
const KEY = `${MEDIUM.marchSteps}/${MEDIUM.marchScale}/${MEDIUM.sunSamples}/${MEDIUM.lampStride}`;

describe("fog's presence field", () => {
  it('is made and run only once a drawn window holds an interactive gas and something presses; then a pass a frame until the regrow is over', () => {
    // A gas that is not interactive, a walker through it: nothing made, nothing run, the march reads no field.
    const plain = marchWith(MEDIUM, gasSource(new Map([[MIST, PLAIN]])));
    const r = countingRenderer();
    walkThrough(plain.march, plain.interaction, r, 10);
    expect([plain.march.presence!.made, plain.march.presence!.passes, plain.march.presence!.bytes()]).toEqual([false, 0, 0]);
    expect(plain.march.stage().key).toBe(KEY);
    plain.march.dispose();

    // An interactive gas, nothing pressing: nothing.
    const still = marchWith(MEDIUM, gasSource(new Map([[MIST, INTERACTIVE]])));
    for (let k = 1; k <= 10; k++) still.march.presenceFrame(r as never, [0, 1.7, 0], k / 30, [0, 0]);
    expect([still.march.presence!.made, still.march.presence!.passes]).toEqual([false, 0]);
    expect(still.march.stage().key).toBe(KEY);
    still.march.dispose();

    // A tier that runs no interactive fog: nothing, however interactive the gas.
    const off = marchWith({ ...MEDIUM, interactive: false }, gasSource(new Map([[MIST, INTERACTIVE]])));
    walkThrough(off.march, off.interaction, r, 10);
    expect([off.march.presence!.made, off.march.presence!.passes]).toEqual([false, 0]);
    off.march.dispose();

    // Both: made at the first press, a pass a frame, 1 MiB held (its budget entry) and counted, the march's key reads it.
    const { march, interaction } = marchWith(MEDIUM, gasSource(new Map([[MIST, PLAIN], [MIST + 1, INTERACTIVE]])));
    const p = march.presence!;
    let t = walkThrough(march, interaction, r, 10);
    expect([p.made, p.passes, p.isLive()]).toEqual([true, 10, true]);
    expect(p.bytes()).toBe(FOG_PRESENCE_BYTES);
    expect(residentBytes.read().fogPresence).toBeGreaterThanOrEqual(FOG_PRESENCE_BYTES);
    expect(march.stage().key).toBe(`${KEY}/presence`);
    expect(march.longestRegrow()).toBe(3);
    // The walker gone: it runs on through the longest regrow (3 s) and a margin, then rests.
    t += 1;
    interaction.update(r as never, NONE, [0, 1.7, 0], t, 1 / 30);
    march.presenceFrame(r as never, [0, 1.7, 0], t, [0, 0]);
    expect(p.isLive()).toBe(true);
    t += 3.5;
    interaction.update(r as never, NONE, [0, 1.7, 0], t, 1 / 30);
    march.presenceFrame(r as never, [0, 1.7, 0], t, [0, 0]);
    expect(p.isLive()).toBe(false);
    const passes = p.passes;
    march.presenceFrame(r as never, [0, 1.7, 0], t + 1 / 30, [0, 0]);
    expect(p.passes).toBe(passes);
    march.dispose();

    // WebGL 2 runs nothing.
    const gl = marchWith(MEDIUM, gasSource(new Map([[MIST, INTERACTIVE]])));
    const glr = { ...countingRenderer(), backend: { isWebGLBackend: true } };
    walkThrough(gl.march, gl.interaction, glr, 10);
    expect([gl.march.presence!.made, gl.march.presence!.passes]).toEqual([false, 0]);
    gl.march.dispose();
  });

  it('is in the GPU measurement\'s fog category: hidden, its pass does not run and what it holds stays', () => {
    const { march, interaction } = marchWith(MEDIUM, gasSource(new Map([[MIST, INTERACTIVE]])));
    const r = countingRenderer();
    walkThrough(march, interaction, r, 3);
    expect(gpuPassHides.present().fog).toContain('fog presence field');
    gpuPassHides.set(['fog']);
    const passes = march.presence!.passes;
    walkThrough(march, interaction, r, 3, 1);
    expect(march.presence!.passes).toBe(passes);
    expect(march.presence!.isLive()).toBe(true);
    gpuPassHides.showAll();
    walkThrough(march, interaction, r, 1, 2);
    expect(march.presence!.passes).toBe(passes + 1);
    // Disposed, its hide goes (the page's registry is shared: another file's march may still hold one of its own).
    const held = (): number => (gpuPassHides.present().fog ?? []).filter((n) => n === 'fog presence field').length;
    const before = held();
    march.dispose();
    expect(held()).toBe(before - 1);
  });

  it('steps in one compute program: the state read upstream, the interaction field\'s two states, the window\'s gas up the band', () => {
    const { march, interaction } = marchWith(MEDIUM, gasSource(new Map([[MIST, INTERACTIVE]])));
    walkThrough(march, interaction, countingRenderer(), 2);
    const wgsl = computeWgsl((march.presence as unknown as { pass: N }).pass);
    expect((wgsl.match(/textureStore/g) ?? []).length).toBe(1);
    // The press's velocity and amount, its top.
    expect((wgsl.match(/textureSampleLevel/g) ?? []).length).toBe(2);
    // Upstream (one texel, by whole cells: never filtered) and the gas's slot at three heights up the band.
    expect((wgsl.match(/textureLoad/g) ?? []).length).toBe(4);
    expect(wgsl).toMatch(/rgba16float/);
    march.dispose();
  });

  it("takes the page's flag: on or off at any tier, else the tier's row", () => {
    expect([fogInteractiveFromUrl('?fogInteractive=on'), fogInteractiveFromUrl('?a=1&fogInteractive=off'), fogInteractiveFromUrl(''), fogInteractiveFromUrl('?fogInteractive=yes')]).toEqual([true, false, null, null]);
  });
});
