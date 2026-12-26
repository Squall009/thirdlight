/**
 * Copies the depth pyramid admits after the first pass: drawn by the next frame's first pass (the default), so the
 * second render hands three only what draws after the pyramid; `lateCopies=same` keeps them in the frame's second
 * pass. A real two-pass frame over the culled-instance table's copy-set rows (three's walk stood in for: every visible
 * mesh through the render-object function the pass set), and the table's compute passes as WGSL.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { StorageBufferAttribute } from 'three/webgpu';

import { InstanceOcclusion } from './occlusion-instances';
import { computeWgsl, wgslRenderer } from './test-wgsl';
import { kernelsOf, threeStandIn, twoPassScene } from './two-pass-fixture';

describe('late copies', () => {
  it('by default the second render is handed only what draws after the pyramid: the rows are lifted, shown again before its first draw, and its nested shadow map sees every caster', () => {
    const { renderer, occ, frame, s, camera, rows, glass, cutout } = twoPassScene('next');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    // The first pass: the 50 rows (the transparent draw and the cut-out are walked, not drawn).
    expect(t.handed[1]).toBe(52);
    expect(t.drawn[1]).toHaveLength(50);
    // The second: the render-object function called for the two view draws only.
    expect(t.handed[2]).toBe(2);
    expect(new Set(t.drawn[2])).toEqual(new Set([glass, cutout]));
    // The second render's shadow map (a nested render at its first draw) saw all 52 casters: the rows were shown again.
    expect(t.casters).toEqual([52, 52]);
    // And after the frame every row is shown.
    expect(rows.every((m) => m.visible)).toBe(true);
    for (const m of rows) expect(occ.bothPasses(m)).toBe(false);
    frame.dispose();
    occ.dispose();
  });

  it('with lateCopies=same the rows are handed to the second render too (drawn in both passes, as today)', () => {
    const { renderer, occ, frame, s, camera, rows } = twoPassScene('same');
    occ.update([], camera, undefined, null);
    const t = threeStandIn(renderer, frame);
    frame.draw(t.render, s, camera, { depthTexture: null } as unknown as THREE.RenderTarget);
    expect(t.drawn[1]).toHaveLength(50);
    expect(t.handed[2]).toBe(52);
    expect(t.drawn[2]).toHaveLength(52);
    for (const m of rows) expect(t.drawn[2]).toContain(m);
    expect(t.casters).toEqual([52, 52]);
    frame.dispose();
    occ.dispose();
  });

  it('builds its tests on the kept stamp: the first list leaves out only the stamp it is told, the late test keeps this frame\'s stamp and grows each sphere by the travel', () => {
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    const kernel = kernelsOf(occ);
    const pyramid = { storage: () => new StorageBufferAttribute(new Float32Array(16), 1), generation: 0 };
    const early = computeWgsl(kernel('early', null, false, false, true).node);
    const late = computeWgsl(kernel('late', pyramid, false, false, true, false, false).node);
    // Both lists ask the same of a kept answer: non-zero and equal to the stamp the pass hides, or any under `same`.
    const hides = /!= 0u \) && \( \( \w+ == object\.(\w+) \) \|\| \( object\.\1 == 4294967295u \)/;
    expect(early).toMatch(hides);
    expect(late).toMatch(hides);
    // The late test keeps 0 (visible, or off the screen) or this frame's stamp (a uniform), no longer 1 or 0.
    expect(late).toMatch(/if \( \( \w+ \|\| \w+ \) \) \{\s*(\w+) = 0u;\s*\}\s*else\s*\{\s*\1 = object\.\w+;\s*\}\s*\w+\.value\[[^\]]+\] = \1;/);
    // The sphere's radius grows by the travel (a uniform) before its corners are taken.
    expect(late).toMatch(/\]\.w \+ object\.\w+ \)/);
    occ.dispose();
  });
});
