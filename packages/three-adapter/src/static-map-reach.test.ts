/**
 * When the key light's cached static map is drawn again for a change reported where it happened, and for the camera
 * walking: the real cached shadow node (`cached-shadow.ts`) on a renderer that builds and dispatches nothing, its
 * changes through the real revision (`shadow-casters.ts`), in the adapter's frame order (the changes looked at, the
 * maps placed, the shadow drawn). Counts of drawings by cause, never time.
 */
import * as THREE from 'three';
import { RenderTarget, WebGPUCoordinateSystem } from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { CachedShadowNode, staticShadowSize, type StaticReachMode } from './cached-shadow';
import { snapToLightGrid, StaticMapSchedule } from './cached-shadow-schedule';
import { StaticShadowRevision } from './shadow-casters';
import { wgslRenderer } from './test-wgsl';
import { shadowInside } from './shadow-renderer-fixture';

const SUN = new THREE.Vector3(0.4, -1, -0.3).normalize();
/** The low tier's key light on a voxel world: a 1024² map over a 52 m square (its static map steps 13 m). */
const PARAMS = { mapSize: 1024, halfExtent: 26, near: 0.5, far: 100, distance: 20, bias: 0, normalBias: 0, turnDegrees: 0.25 };

/** The light frame's axes: across the map (`x`, `y`) and along the light (`z`), as the maps' cameras have them. */
function lightAxes(): { x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3 } {
  const m = new THREE.Matrix4().lookAt(SUN.clone().negate(), new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const x = new THREE.Vector3();
  const y = new THREE.Vector3();
  const z = new THREE.Vector3();
  m.extractBasis(x, y, z);
  return { x, y, z };
}

function stage(reach: StaticReachMode) {
  const renderer = wgslRenderer();
  const r = renderer as unknown as { shadowMap: { enabled: boolean }; render: () => void };
  r.shadowMap.enabled = true;
  r.render = () => undefined;
  const scene = new THREE.Scene();
  const revision = new StaticShadowRevision();
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS, { reach });
  const builder = { renderer, camera: { coordinateSystem: WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new RenderTarget(w, h) };
  node.setup(builder);
  shadowInside<{ dynamicNode: { ensureTarget(b: unknown): void } }>(node).dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera();
  const texel = (2 * PARAMS.halfExtent) / PARAMS.mapSize;
  const centre = new THREE.Vector3();
  let frameId = 0;
  return {
    revision,
    /** One frame with the followed point at `point`; the static map's drawings so far. */
    frame(point: THREE.Vector3) {
      node.roll();
      node.follow(point, snapToLightGrid(point, SUN, texel, centre), SUN);
      node.updateBefore({ renderer, scene, camera, frameId: (frameId += 1) });
      return node.diagnostics();
    },
  };
}

/** A 1 m box (and its sphere) at `at`, reported as a voxel node's change. */
function report(revision: StaticShadowRevision, at: THREE.Vector3): void {
  const box = new THREE.Box3().setFromCenterAndSize(at, new THREE.Vector3(1, 1, 1));
  revision.changedWithin(at.x, at.y, at.z, Math.sqrt(3) / 2, 'voxel node', box);
}

describe('the static shadow map drawn again for a change where it happened', () => {
  it('a change under the static map\'s rim, outside the dynamic square, waits until the square comes over it; then the map is drawn once', () => {
    const { x } = lightAxes();
    const half = staticShadowSize(PARAMS).halfExtent;
    // The static map reaches 32.7 m across from its centre (on the point here), the dynamic square 26 m.
    expect(half).toBeGreaterThan(31);
    const origin = new THREE.Vector3();
    const at = x.clone().multiplyScalar(30);
    const counts: Record<StaticReachMode, number[]> = { square: [], box: [], sphere: [] };
    for (const mode of ['square', 'box', 'sphere'] as const) {
      const s = stage(mode);
      s.frame(origin);
      const settled = s.frame(origin).staticTotal;
      report(s.revision, at);
      let d = s.frame(origin);
      for (let k = 0; k < 5; k += 1) d = s.frame(origin);
      counts[mode].push(d.staticTotal - settled);
      // The point walks 4 m toward it (no step: 13 m): the square's edge passes over the change.
      d = s.frame(x.clone().multiplyScalar(4));
      for (let k = 0; k < 5; k += 1) d = s.frame(x.clone().multiplyScalar(4));
      counts[mode].push(d.staticTotal - settled, d.staticBy.within, d.staticBy.withinBy['voxel node'] ?? 0, d.staticBy.step);
    }
    // Waiting: nothing drawn under the rim; drawn once (within, the voxel node's) when the square reaches it.
    expect(counts.square).toEqual([0, 1, 1, 1, 0]);
    // Drawn at once without the square's wait, once in all.
    expect(counts.box).toEqual([1, 1, 1, 1, 0]);
    expect(counts.sphere).toEqual([1, 1, 1, 1, 0]);
  });

  it('a waiting change is taken by the next drawing (a step): it draws nothing more, and a change past the reach never waits', () => {
    const { x } = lightAxes();
    const s = stage('square');
    const origin = new THREE.Vector3();
    s.frame(origin);
    const settled = s.frame(origin);
    report(s.revision, x.clone().multiplyScalar(30));
    // 60 m off: past the static map's reach, forgotten.
    report(s.revision, x.clone().multiplyScalar(-60));
    s.frame(origin);
    // The point walks 7 m away from it: past half the 13 m step, the map steps and is drawn.
    const away = x.clone().multiplyScalar(-7);
    let d = s.frame(away);
    for (let k = 0; k < 5; k += 1) d = s.frame(away);
    expect([d.staticTotal - settled.staticTotal, d.staticBy.step - settled.staticBy.step, d.staticBy.within - settled.staticBy.within]).toEqual([1, 1, 0]);
    // Back over the change: it was in that drawing, nothing waits.
    const back = x.clone().multiplyScalar(4);
    for (let k = 0; k < 5; k += 1) d = s.frame(back);
    expect([d.staticTotal - settled.staticTotal, d.staticBy.step - settled.staticBy.step, d.staticBy.within - settled.staticBy.within]).toEqual([2, 2, 0]);
  });
});

describe('the static shadow map\'s place along the light', () => {
  it('moves only when the point leaves its depth window (half a step), and is the point\'s own then; on the step\'s grid it moves at every grid line', () => {
    const { x, y, z } = lightAxes();
    const step = 13;
    const drawn = (alongGrid: boolean): { draws: number; along: number; worst: number } => {
      const sc = new StaticMapSchedule(PARAMS.turnDegrees);
      let draws = 0;
      let worst = 0;
      // A walk along the light (up a slope toward the sun), its height wobbling ±0.6 m round 6.5 m (the grid's half-step line).
      for (let k = 0; k < 40; k += 1) {
        const w = k === 0 ? 0 : 6.5 + (k % 2 === 0 ? 0.6 : -0.6);
        const p = z.clone().multiplyScalar(w).addScaledVector(x, 2).addScaledVector(y, 1);
        sc.follow(p, SUN, step, alongGrid);
        // Across the light the centre stays on the step's grid (whole texels); along it, within the window's pad.
        expect(Math.abs(sc.centre.dot(x) / step - Math.round(sc.centre.dot(x) / step))).toBeLessThan(1e-9);
        worst = Math.max(worst, Math.abs(p.dot(z) - sc.centre.dot(z)));
        if (sc.pending) {
          draws += 1;
          sc.drawn();
        }
      }
      return { draws, along: sc.drawsBy().stepAlong, worst };
    };
    const kept = drawn(false);
    const grid = drawn(true);
    // The first placing, then one step along the light; on the grid, every wobble across 6.5 m draws it.
    expect([kept.draws, kept.along]).toEqual([2, 1]);
    expect([grid.draws, grid.along]).toEqual([39, 38]);
    for (const r of [kept, grid]) expect(r.worst).toBeLessThanOrEqual(step / 2 + 1e-9);
  });
});
