/**
 * What the surface cache does on a page nothing reads it on (the low tier
 * with no saved light): the page's light object over a real host.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { AdapterSurfaceLight } from './adapter-surface-light';
import { SurfaceCacheHost } from './surface-cache-host';

const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 1, 5, 1];

/** A page with one static model, on a renderer with no device; `frame` runs a frame's surface light, listing each time. */
function page(): { host: SurfaceCacheHost; light: AdapterSurfaceLight; alive: Set<string>; reads: () => number; frame: () => void } {
  let reads = 0;
  const alive = new Set(['crate']);
  const host = new SurfaceCacheHost(
    {
      models: () => [{ id: 'crate', assetId: 'crate', version: 1, piece: null, world }],
      bricks: () => {
        reads += 1;
        return new Promise<Uint8Array>(() => undefined);
      },
      modelAlive: (id) => alive.has(id),
    },
    1024 * 1024,
  );
  const light = new AdapterSurfaceLight(host, new THREE.Scene(), new Map(), { worldMatrixOf: () => false } as never);
  const frame = (): void => {
    host.touch();
    light.beforeFrame({} as never, { forEachLight: () => undefined } as never, [0, 0, 0]);
  };
  return { host, light, alive, reads: () => reads, frame };
}

describe('the surface cache on a page', () => {
  it('reads no model while nothing reads it, and its objects\' slots still go as they leave', () => {
    const p = page();
    const slot = p.host.modelSlots.slotOf('gone', '');
    p.frame();
    expect(p.reads()).toBe(0);
    expect(p.host.probes.count).toBe(0);
    expect(p.host.modelSlots.slotOf('next', '')).toBe(slot);
    p.light.dispose();
  });

  it('lists the scene once the live light has a budget, the scene has saved light, or a view is asked for', () => {
    const live = page();
    live.host.setRelightBudget(1.5);
    live.frame();
    expect(live.reads()).toBe(1);

    const saved = page();
    saved.light.setBakes({ town: { surface: { files: ['a'], createdAt: 'now' } } });
    saved.light.followScenes(['elsewhere']);
    saved.frame();
    expect(saved.reads()).toBe(0);
    saved.light.followScenes(['town']);
    saved.frame();
    expect(saved.reads()).toBe(1);

    const viewed = page();
    viewed.light.setLightingView({ cache: false, probes: true, rooms: false, stale: false });
    viewed.frame();
    expect(viewed.reads()).toBe(1);
    for (const p of [live, saved, viewed]) p.light.dispose();
  });
});
