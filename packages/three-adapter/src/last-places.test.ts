/**
 * The list of where a batch's moving copies were drawn last: what the vertex stage finds under a copy's number, over
 * the list's growing, over a frame that was prepared and not drawn, and in which builds it is read at all.
 */
import * as THREE from 'three/webgpu';
import { mrt, output } from 'three/tsl';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh, type AttributeInstancingOptions } from './attribute-instancing';
import { LastPlaces } from './last-places';
import { motionVectorOutput } from './motion-vectors';
import type { CpuRenderer } from './region-renderer-fixture';
import { rowsRenderer } from './sprite-rows-fixture';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';

/** A matrix's sixteen floats, no two copies' alike. */
const place = (copy: number): number[] => Array.from({ length: 16 }, (_, k) => copy * 100 + k);

/** What the GPU holds under `number`: 256 rows a line, a row four texels. */
function sentUnder(p: LastPlaces, r: CpuRenderer, number: number): number[] {
  const f = new Float32Array(r.texels(p.texture).slice().buffer);
  const row = number - 1;
  const at = (Math.floor(row / 256) * 1024 + (row % 256) * 4) * 4;
  return [...f.slice(at, at + 16)];
}

describe('the last places of the copies that move', () => {
  it('stand under the numbers given for them, also once they outgrow their texture', () => {
    const r = rowsRenderer(false);
    const p = new LastPlaces();
    const first = p.texture;
    // Read out of a batch's own columns, where they stand anywhere.
    const columns = Float32Array.from([...place(7), ...place(1)]);
    expect(p.add(columns, 16)).toBe(1);
    expect(p.add(place(2), 0)).toBe(2);
    p.upload(r);
    expect([1, 2].map((n) => sentUnder(p, r, n))).toEqual([place(1), place(2)]);
    for (let i = 3; i <= 1100; i += 1) expect(p.add(place(i), 0)).toBe(i);
    p.upload(r);
    expect(p.texture).not.toBe(first);
    for (const n of [1, 2, 3, 256, 257, 1024, 1025, 1100]) expect(sentUnder(p, r, n), `under ${n}`).toEqual(place(n));
  });

  it('are sent once each: what was listed since the last sending, and nothing when nothing was', () => {
    const r = rowsRenderer(false);
    const p = new LastPlaces();
    expect(p.upload(r)).toBe(0);
    for (let i = 1; i <= 3; i += 1) p.add(place(i), 0);
    expect(p.upload(r)).toBe(3 * 64);
    expect(p.upload(r)).toBe(0);
    // A list begun anew is sent from its start again.
    p.drawn();
    p.next();
    p.add(place(9), 0);
    expect(p.upload(r)).toBe(64);
    expect(sentUnder(p, r, 1)).toEqual(place(9));
  });

  it('are kept over a frame that was not drawn, and begun anew after one that was', () => {
    const p = new LastPlaces();
    p.add(place(1), 0);
    expect(p.next()).toBe(false);
    expect([p.add(place(2), 0), p.size]).toEqual([2, 2]);
    p.drawn();
    expect(p.next()).toBe(true);
    expect(p.size).toBe(0);
    expect(p.next()).toBe(false);
  });

  it('are read by the draws whose copies may move, where motion is drawn, and only for a copy that has one', () => {
    const scene = litScene();
    const material = new THREE.MeshStandardNodeMaterial();
    const program = (options: AttributeInstancingOptions, motion: boolean): string => {
      const renderer = wgslRenderer();
      if (motion) {
        const target = new THREE.RenderTarget(1, 1, { count: 2 });
        ['output', 'velocity'].forEach((name, i) => void (target.textures[i]!.name = name));
        renderer.setRenderTarget(target);
        renderer.setMRT(mrt({ output, velocity: motionVectorOutput() } as never));
      }
      const wgsl = wgslOf(renderer, scene, createAttributeInstancedMesh(new THREE.BoxGeometry(), material, 4, options).mesh);
      return wgsl.slice(0, wgsl.indexOf('@fragment'));
    };
    const reads = (wgsl: string): number => (wgsl.match(/textureLoad\(/g) ?? []).length;
    const moving = program({ lastPlaces: true }, true);
    // Its row's four columns, all of them behind the question whether the copy has one.
    expect(reads(moving)).toBe(4);
    expect(reads(/if \( \( \( \w+ > 0i? \)[^\n]*\{([^}]*)\}/.exec(moving)?.[1] ?? '')).toBe(4);
    expect(reads(program({}, true))).toBe(0);
    // Drawn without motion it is the program of any other batch of its look.
    expect(program({ lastPlaces: true }, false)).toBe(program({}, false));
  });
});
