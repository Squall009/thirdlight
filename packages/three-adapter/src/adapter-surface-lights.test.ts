import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import type { EntityDoc } from './adapter-entities';
import { DOC_LIGHTS_MS, SurfaceLights } from './adapter-surface-cache';
import type { SceneLights } from './lights-shadows';
import type { RenderGraph } from './render-graph';

type Look = Parameters<SceneLights['forEachLight']>[0];

/** Some lights three draws, and the entities they belong to. */
function lit(n: number) {
  const drawn = new Map<string, THREE.PointLight>();
  const docs = new Map<string, EntityDoc>();
  for (let i = 0; i < n; i += 1) {
    const light = new THREE.PointLight('#ffffff', 2, 10);
    light.position.set(i, 2, 0);
    light.updateMatrixWorld();
    drawn.set(`lamp${i}`, light);
    docs.set(`lamp${i}`, { id: `lamp${i}`, components: { light: { type: 'point', intensity: 2, range: 10 } } } as unknown as EntityDoc);
  }
  const graph = {
    worldMatrixOf(id: string, out: THREE.Matrix4) {
      const l = drawn.get(id);
      if (l !== undefined) out.copy(l.matrixWorld);
      return l !== undefined;
    },
  } as unknown as RenderGraph;
  const lights = { forEachLight: (cb: Look) => drawn.forEach((l, id) => cb(id, 'point', l, null)) } as unknown as SceneLights;
  return { drawn, docs, lights, cache: new SurfaceLights(docs, graph) };
}

describe('the lights the surface cache is lit by', () => {
  it('are the very list given before while none of them changes', () => {
    const { cache, lights } = lit(3);
    const first = cache.now(lights, 0);
    expect(first.map((l) => l.id)).toEqual(['lamp0', 'lamp1', 'lamp2']);
    expect(cache.now(lights, 16)).toBe(first);
    expect(cache.now(lights, 32)).toBe(first);
  });

  it('are told anew in the frame in which a drawn one is dimmed, coloured, moved or switched off', () => {
    const { cache, lights, drawn } = lit(2);
    const lamp = drawn.get('lamp1')!;
    const change = (what: () => void) => {
      const was = cache.now(lights, 1);
      what();
      lamp.updateMatrixWorld();
      const now = cache.now(lights, 2);
      expect(now).not.toBe(was);
      // The one beside it is the same as before.
      expect(now[0]).toEqual(was[0]);
      return now[1]!;
    };
    cache.now(lights, 0);
    expect(change(() => (lamp.intensity = 1)).color).toEqual([1, 1, 1]);
    expect(change(() => lamp.color.setRGB(1, 0.5, 0)).color).toEqual([1, 0.5, 0]);
    expect(change(() => (lamp.position.x = 7)).position).toEqual([7, 2, 0]);
    expect(change(() => (lamp.distance = 4)).range).toBe(4);
    expect(change(() => (lamp.visible = false)).on).toBe(false);
  });

  it('gain one that comes and lose one that goes', () => {
    const { cache, lights, drawn, docs } = lit(3);
    cache.now(lights, 0);
    drawn.delete('lamp1');
    docs.delete('lamp1');
    expect(cache.now(lights, DOC_LIGHTS_MS).map((l) => l.id)).toEqual(['lamp0', 'lamp2']);
    const late = new THREE.PointLight('#ffffff', 2, 10);
    late.position.set(9, 2, 0);
    late.updateMatrixWorld();
    drawn.set('late', late);
    // Drawn, but no entity read so far has it.
    expect(cache.now(lights, DOC_LIGHTS_MS + 1).map((l) => l.id)).toEqual(['lamp0', 'lamp2', 'late']);
  });
});
