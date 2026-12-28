import { describe, expect, it } from 'vitest';

import type { ExposureLook } from '@thirdlight/runtime';
import * as THREE from 'three';

import { EnvironmentExposure } from './environment-exposure';
import type { MeterSource } from './exposure-meter';
import { inRehearsal } from './stack-rehearsal';

/** A camera that adapts, with nothing metered yet: it keeps the exposure it goes on from. */
const LOOK: ExposureLook = { auto: 1, center: 0, compensation: 0, min: 0.01, max: 100, brighten: 1, darken: 1 };

describe('the exposure of a picture on its way to being one with another', () => {
  const drawn = (e: EnvironmentExposure): number => {
    const renderer = { toneMappingExposure: 1 };
    e.apply(renderer, 1, 0);
    return renderer.toneMappingExposure;
  };

  it('is drawn as near to the other\'s as they are to being one, in stops, and keeps its own', () => {
    const e = new EnvironmentExposure();
    e.set(LOOK, true);
    e.near(4, 1);
    e.near(null, 0);
    expect(drawn(e)).toBeCloseTo(4, 9);
    e.near(1, 0.5);
    expect(drawn(e)).toBeCloseTo(2, 9);
    expect(e.adapted).toBeCloseTo(4, 9);
    e.near(1, 0);
    expect(drawn(e)).toBeCloseTo(4, 9);
  });

  it('goes on from the other\'s where they part again: they were one picture', () => {
    const e = new EnvironmentExposure();
    e.set(LOOK, true);
    e.near(4, 1);
    e.near(1, 1);
    expect(drawn(e)).toBeCloseTo(1, 9);
    e.near(3, 0);
    expect([drawn(e), e.adapted]).toEqual([1, 1]);
  });

  it('is its own where the other has none, and the look\'s where nothing adapts', () => {
    const e = new EnvironmentExposure();
    e.set(LOOK, true);
    e.near(4, 1);
    e.near(null, 1);
    expect(drawn(e)).toBeCloseTo(4, 9);
    e.near(8, 1);
    e.set(null, false);
    expect(drawn(e)).toBe(1);
  });
});

describe('what the exposure is metered with', () => {
  it('is made once before there is a picture to meter, with nothing read back; not where nothing adapts', () => {
    const passes: boolean[] = [];
    let reads = 0;
    const renderer = {
      getRenderTarget: () => null,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      setRenderTarget: () => undefined,
      getMRT: () => null,
      setMRT: () => undefined,
      render: () => void passes.push(inRehearsal()),
      renderObject: () => undefined,
      backend: {},
      readRenderTargetPixelsAsync: () => ((reads += 1), new Promise(() => undefined)),
    };
    const source = (): MeterSource => ({ scene: new THREE.Texture(), background: null });
    const e = new EnvironmentExposure();
    void e.makeOwn(renderer, source);
    expect(passes).toEqual([]);
    e.set(LOOK, true);
    void e.makeOwn(renderer, source);
    void e.makeOwn(renderer, source);
    expect([passes, reads]).toEqual([[true, true], 0]);
    e.afterFrame(renderer, source);
    expect([passes, reads]).toEqual([[true, true, false, false], 1]);
    e.dispose();
  });
});
