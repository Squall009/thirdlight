/**
 * Which chunks a cover rule drawn from rows (the scene's culled-instance table) asks for, and how often it goes through
 * them: every chunk in reach has been asked for in every frame, however the eye goes, and nothing is gone through again
 * while nothing changed. Counted by the look-ups in the source's chunks.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { COVER_POINT_FLOATS, type CoverPointSet, type ScatterRule } from '@thirdlight/project-model';

import { INSTANCE_CULLER_KEY } from './attribute-instancing';
import { CoverGpu } from './cover-gpu';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';

const SIDE = 8;
const REACH = 20;
const GRASS = { id: 'grass', asset: { assetId: 'tuft' }, density: 1, cover: true, coverDistance: REACH } as unknown as ScatterRule;

class CountedSet extends Set<string> {
  looks = 0;
  override has(key: string): boolean {
    this.looks += 1;
    return super.has(key);
  }
}

/** A strip of chunks along x (`from` to `to`), four deep, covered with grass. */
function strip(from: number, to: number): CountedSet {
  const out = new CountedSet();
  for (let cx = from; cx < to; cx += 1) for (let cz = -2; cz < 2; cz += 1) out.add(`${cx},${cz}`);
  return out;
}

function stage(chunks: CountedSet) {
  const scene = new THREE.Scene();
  scene.userData[INSTANCE_CULLER_KEY] = { adoptCopies: () => true, forgetCopies: () => undefined, copySets: { rowOf: () => ({}) }, copyBuffers: () => ({}), drawCopies: () => undefined };
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.ConeGeometry(0.2, 0.5), new MeshStandardNodeMaterial()));
  const asked: string[] = [];
  const gpu = new CoverGpu({
    template: () => ({ glbRoot: root }) as unknown as ModelInstance,
    place: () => undefined,
    scene: () => scene,
    points: (_id, _rule, cx, cz, reply) => {
      asked.push(`${cx},${cz}`);
      reply({ x0: cx * SIDE, z0: cz * SIDE, w: SIDE, d: SIDE, low: 0, high: 0, count: 1, data: new Float32Array(COVER_POINT_FLOATS) } satisfies CoverPointSet);
    },
  });
  const lay = (on: CountedSet): void => gpu.setPoints('lawn', [GRASS], [0, 0, 0], [SIDE, SIDE], on);
  lay(chunks);
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  const view = new CullView();
  const frame = (x: number): void => {
    camera.position.set(x, 2, 0);
    camera.updateMatrixWorld();
    view.set(camera);
    gpu.update(view);
  };
  return { gpu, asked, lay, frame };
}

/** The chunks of `chunks` nearer than the rule's reach to an eye at (x, 0). */
function inReach(chunks: Set<string>, x: number): string[] {
  return [...chunks].filter((key) => {
    const [cx, cz] = key.split(',').map(Number) as [number, number];
    return Math.hypot(Math.max(cx * SIDE - x, 0, x - (cx + 1) * SIDE), Math.max(cz * SIDE, 0, -(cz + 1) * SIDE)) < REACH;
  });
}

describe('the chunks a cover rule asks for', () => {
  it('are gone through once while the eye stands, and kept however long it does', () => {
    const chunks = strip(-20, 20);
    const s = stage(chunks);
    s.frame(0);
    expect(inReach(chunks, 0).every((c) => s.asked.includes(c))).toBe(true);
    const asked = s.asked.length;
    chunks.looks = 0;
    for (let i = 0; i < 20; i += 1) s.frame(0);
    expect(chunks.looks).toBe(0);
    for (let i = 0; i < 1000; i += 1) s.frame(0);
    expect([s.asked.length, s.gpu.diagnostics().pointSets]).toEqual([asked, asked]);
  });

  it('are asked for before the eye that goes there reaches them, once about a metre', () => {
    const chunks = strip(-20, 20);
    const s = stage(chunks);
    s.frame(0);
    chunks.looks = 0;
    s.frame(0.1);
    const none = chunks.looks;
    let rounds = 0;
    const step = 0.1;
    for (let x = step; x < 60; x += step) {
      const was = chunks.looks;
      s.frame(x);
      if (chunks.looks > was) rounds += 1;
      const missing = inReach(chunks, x).filter((c) => !s.asked.includes(c));
      expect(missing, `from x = ${x.toFixed(1)}`).toEqual([]);
    }
    expect(none).toBe(0);
    expect(rounds).toBeGreaterThan(50);
    expect(rounds).toBeLessThan(70);
  });

  it('are asked for in the next frame when they came, or when their ground changed', () => {
    const s = stage(strip(-2, 1));
    s.frame(0);
    expect(s.asked).not.toContain('1,0');
    s.lay(strip(-2, 2));
    s.frame(0);
    expect(s.asked).toContain('1,0');
    const before = s.asked.length;
    s.gpu.invalidatePoints('lawn', [1, 1, 2, 2]);
    s.frame(0);
    expect(s.asked.slice(before)).toEqual(['0,0']);
    s.gpu.dropPoints('lawn', 0, 0);
    s.frame(0);
    expect(s.asked.slice(before)).toEqual(['0,0', '0,0']);
  });
});
