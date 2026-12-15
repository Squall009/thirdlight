/**
 * The pyramid path is taken while a draw (the far field's march) asks for it, and given back a while after its last
 * ask. Frames not drawn (a present held while programs build, one long frame) must not give it back: the path's
 * change rebuilds the post stack, and with its new scene pass every program of the scene, once off and once on again.
 */
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PYRAMID_WANTED_DRAWS, pyramidPathWanted, twoPassFrameDrawn, wantPyramidPath } from './occlusion-passes';

afterEach(() => vi.restoreAllMocks());

describe('the pyramid path ask', () => {
  it('holds through seconds without a drawn frame, and ends after enough two-pass frames drawn without it', () => {
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const scene = new THREE.Scene();
    expect(pyramidPathWanted(scene), 'never asked').toBe(false);
    twoPassFrameDrawn(scene);
    wantPyramidPath(scene);
    // A present held for five seconds: nothing drawn, nothing asked.
    now += 5000;
    expect(pyramidPathWanted(scene), 'no frame drawn since the ask').toBe(true);
    // Frames drawn again without the far field: the ask holds for PYRAMID_WANTED_DRAWS of them.
    for (let i = 1; i < PYRAMID_WANTED_DRAWS; i++) {
      now += 16;
      twoPassFrameDrawn(scene);
    }
    expect(pyramidPathWanted(scene)).toBe(true);
    now += 16;
    twoPassFrameDrawn(scene);
    expect(pyramidPathWanted(scene), 'the far field hidden: the path is given back').toBe(false);
    // Asked again: taken at once; and fast frames still hold it for the ask's time.
    wantPyramidPath(scene);
    for (let i = 0; i < 2 * PYRAMID_WANTED_DRAWS; i++) {
      now += 1;
      twoPassFrameDrawn(scene);
    }
    expect(pyramidPathWanted(scene), 'within the ask time').toBe(true);
  });
});
