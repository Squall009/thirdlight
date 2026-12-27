/**
 * Static shadow map shifts across the light: pure strip geometry, a CPU orthographic
 * rasterizer proving shifted overlap + strips equals a whole drawing texel for texel,
 * and real `CachedShadowNode` frame-order tests for clears, scissors, ping-pong targets,
 * kept records, waiting changes, and page flags.
 */
import * as THREE from 'three';
import { RenderTarget, WebGPUCoordinateSystem } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { frameArbiter, SHELL_PAGE_FLAGS, shellPageFlag } from '@thirdlight/shared';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';
import { chunkGrid, FloatingOrigin } from '@thirdlight/voxel';

import {
  CachedShadowNode,
  SHADOW_SHIFT_TOLERANCE_M,
  staticShadowSize,
  type StaticShiftMode,
} from './cached-shadow';
import { snapToLightGrid, StaticMapSchedule } from './cached-shadow-schedule';
import {
  captureStaticPlacement,
  createStaticPlacementSnapshot,
  diffShadowDepths,
  planStaticShift,
  planWholeSlices,
  staticShiftFromUrl,
  unpadShadowFloatRows,
  worldBoxOf,
  type StaticShiftPlan,
  type TexelRect,
} from './cached-shadow-shift';
import { buildGpuCopySet } from './copies-gpu';
import { ModelShares } from './copy-share';
import { applyObjectLightLayers } from './light-layers';
import type { ModelInstance } from './visual';
import { casterMeetsRegion, setCasterBoundsTest, STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { wgslRenderer } from './test-wgsl';
import { VoxelPieceBatches } from './voxel-piece-batches';
import { shadowInside } from './shadow-renderer-fixture';

const SUN = new THREE.Vector3(0.4, -1, -0.3).normalize();
const PARAMS = {
  mapSize: 64,
  halfExtent: 16,
  near: 1,
  far: 100,
  distance: 40,
  bias: 0,
  normalBias: 0,
  turnDegrees: 0.25,
};

function makeShadowCam(centre: THREE.Vector3, dir: THREE.Vector3, size: number, halfExtent: number, near: number, far: number, dist: number): { cam: THREE.OrthographicCamera; pos: THREE.Vector3 } {
  const cam = new THREE.OrthographicCamera(-halfExtent, halfExtent, halfExtent, -halfExtent, near, far);
  const pos = centre.clone().addScaledVector(dir, -dist);
  cam.position.copy(pos);
  cam.lookAt(centre);
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  void size;
  return { cam, pos };
}

function lightAxes(dir: THREE.Vector3): { x: THREE.Vector3; y: THREE.Vector3; z: THREE.Vector3 } {
  const m = new THREE.Matrix4().lookAt(dir.clone().negate(), new THREE.Vector3(), new THREE.Vector3(0, 1, 0));
  const x = new THREE.Vector3();
  const y = new THREE.Vector3();
  const z = new THREE.Vector3();
  m.extractBasis(x, y, z);
  return { x, y, z };
}

/** Assert rects partition `[0, size) × [0, size)` with zero overlap and zero gap. */
function assertExactPartition(size: number, rects: readonly TexelRect[]): void {
  const hits = new Uint8Array(size * size);
  for (const r of rects) {
    expect(r.width).toBeGreaterThan(0);
    expect(r.height).toBeGreaterThan(0);
    expect(r.x).toBeGreaterThanOrEqual(0);
    expect(r.y).toBeGreaterThanOrEqual(0);
    expect(r.x + r.width).toBeLessThanOrEqual(size);
    expect(r.y + r.height).toBeLessThanOrEqual(size);
    for (let y = r.y; y < r.y + r.height; y += 1) {
      for (let x = r.x; x < r.x + r.width; x += 1) {
        hits[y * size + x]! += 1;
      }
    }
  }
  let wrong = 0;
  for (let i = 0; i < hits.length; i += 1) {
    if (hits[i] !== 1) wrong += 1;
  }
  expect(wrong).toBe(0);
}

/**
 * Simple CPU orthographic depth rasterizer for world-space AABBs into a top-left-origin
 * normalized forward depth buffer (`1` = clear far, `0` = near).
 */
function rasterizeBoxes(
  boxes: readonly THREE.Box3[],
  cam: THREE.OrthographicCamera,
  size: number,
  clip: TexelRect = { x: 0, y: 0, width: size, height: size },
  target: Float32Array = new Float32Array(size * size).fill(1),
): Float32Array {
  const half = cam.right;
  const texel = (2 * half) / size;
  const inv = cam.matrixWorldInverse;
  const span = cam.far - cam.near;
  const corner = new THREE.Vector3();

  for (const box of boxes) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    for (const bx of [box.min.x, box.max.x]) {
      for (const by of [box.min.y, box.max.y]) {
        for (const bz of [box.min.z, box.max.z]) {
          corner.set(bx, by, bz).applyMatrix4(inv);
          if (corner.x < minX) minX = corner.x;
          if (corner.x > maxX) maxX = corner.x;
          if (corner.y < minY) minY = corner.y;
          if (corner.y > maxY) maxY = corner.y;
          if (corner.z < minZ) minZ = corner.z;
        }
      }
    }
    const maxD = Math.min(cam.far, -minZ);
    const minD = Math.max(cam.near, -minZ - 0); // front face depth for axis-aligned ray test below
    void maxD;
    void minD;

    const tx0 = Math.max(clip.x, Math.floor((minX + half) / texel));
    const tx1 = Math.min(clip.x + clip.width - 1, Math.floor((maxX + half) / texel));
    const ty0 = Math.max(clip.y, Math.floor((half - maxY) / texel));
    const ty1 = Math.min(clip.y + clip.height - 1, Math.floor((half - minY) / texel));
    if (tx1 < tx0 || ty1 < ty0) continue;

    const ray = new THREE.Ray();
    const hit = new THREE.Vector3();
    cam.getWorldDirection(ray.direction);
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);

    for (let y = ty0; y <= ty1; y += 1) {
      const ly = half - (y + 0.5) * texel;
      for (let x = tx0; x <= tx1; x += 1) {
        const lx = -half + (x + 0.5) * texel;
        ray.origin.copy(cam.position).addScaledVector(right, lx).addScaledVector(up, ly);
        if (!ray.intersectBox(box, hit)) continue;
        const d = hit.distanceTo(ray.origin);
        if (d < cam.near || d >= cam.far) continue;
        const norm = (d - cam.near) / span;
        const idx = y * size + x;
        if (norm < target[idx]!) target[idx] = norm;
      }
    }
  }
  return target;
}

/** CPU version of `ShadowUnderlay` shifting `prevDepth` into a cleared destination map. */
function shiftOverlayCpu(prevDepth: Float32Array, plan: StaticShiftPlan): Float32Array {
  const size = plan.size;
  const out = new Float32Array(size * size).fill(1);
  for (let y = plan.overlap.dst.y; y < plan.overlap.dst.y + plan.overlap.dst.height; y += 1) {
    for (let x = plan.overlap.dst.x; x < plan.overlap.dst.x + plan.overlap.dst.width; x += 1) {
      const sx = x + plan.dx;
      const sy = y + plan.dy;
      if (sx < 0 || sy < 0 || sx >= size || sy >= size) continue;
      const forward = prevDepth[sy * size + sx]!;
      if (forward >= 1) continue;
      const moved = forward * plan.depthScale + plan.depthShift;
      if (moved >= 0 && moved < 1) out[y * size + x] = moved;
    }
  }
  return out;
}

describe('cached static shadow shift planner (CPU reference)', () => {
  it('one-axis and two-axis steps partition the map exactly with zero overlap and zero gap', () => {
    const { x, y } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size;
    const prevCentre = new THREE.Vector3(0, 0, 0);
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, 1, 100, 40);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);

    const cases: Array<[number, number, number]> = [
      [10, 0, 1],
      [-12, 0, 1],
      [0, 9, 1],
      [0, -15, 1],
      [10, 8, 2],
      [-10, 8, 2],
      [10, -8, 2],
      [-11, -13, 2],
    ];

    for (const [dx, dy, expectedStrips] of cases) {
      const nextCentre = prevCentre.clone().addScaledVector(x, dx * texel).addScaledVector(y, -dy * texel);
      const nextSetup = makeShadowCam(nextCentre, SUN, size, half, 1, 100, 40);
      const res = planStaticShift({
        size,
        halfExtent: half,
        near: 1,
        far: 100,
        depthPad: 8,
        prev,
        nextCentre,
        nextPosition: nextSetup.pos,
        nextViewMatrixInverse: nextSetup.cam.matrixWorldInverse,
      });
      expect(res.eligible).toBe(true);
      if (!res.eligible) continue;
      expect(res.plan.dx).toBe(dx);
      expect(res.plan.dy).toBe(dy);
      expect(res.plan.strips.length).toBe(expectedStrips);
      assertExactPartition(size, [res.plan.overlap.dst, ...res.plan.strips]);
    }
  });

  it('shifted overlap + strips equals a whole drawing texel for texel, including seam straddlers and depth moves within the pad', () => {
    const { x, y, z } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size;
    const depthPad = 6;
    const prevCentre = new THREE.Vector3(0, 0, 0);
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, 1, 120, 50);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);

    const boxes = [
      // Fully inside overlap.
      new THREE.Box3().setFromCenterAndSize(x.clone().multiplyScalar(-3).addScaledVector(y, 2), new THREE.Vector3(2, 4, 2)),
      // Straddling the X seam between overlap and right strip.
      new THREE.Box3().setFromCenterAndSize(x.clone().multiplyScalar(half - 10 * texel), new THREE.Vector3(3, 5, 3)),
      // Straddling the Y seam between overlap and bottom strip.
      new THREE.Box3().setFromCenterAndSize(y.clone().multiplyScalar(-half + 8 * texel), new THREE.Vector3(3, 3, 4)),
      // Fully inside newly uncovered corner.
      new THREE.Box3().setFromCenterAndSize(x.clone().multiplyScalar(half - 4 * texel).addScaledVector(y, -half + 4 * texel), new THREE.Vector3(2, 2, 2)),
    ];

    const prevDepth = rasterizeBoxes(boxes, prevSetup.cam, size);

    // Two-axis step + depth move of +3.25 m along the light (within 6 m pad).
    const stepCases: Array<[number, number, number]> = [
      [10, 0, 2.5],
      [10, 8, -3.25],
      [-7, -9, 4.0],
    ];
    for (const [dx, dy, dz] of stepCases) {
      const nextCentre = prevCentre
        .clone()
        .addScaledVector(x, dx * texel)
        .addScaledVector(y, -dy * texel)
        .addScaledVector(z, dz);
      const nextSetup = makeShadowCam(nextCentre, SUN, size, half, 1, 120, 50);
      const res = planStaticShift({
        size,
        halfExtent: half,
        near: 1,
        far: 120,
        depthPad,
        prev,
        nextCentre,
        nextPosition: nextSetup.pos,
        nextViewMatrixInverse: nextSetup.cam.matrixWorldInverse,
      });
      expect(res.eligible).toBe(true);
      if (!res.eligible) continue;

      const shifted = shiftOverlayCpu(prevDepth, res.plan);
      for (let i = 0; i < res.plan.strips.length; i += 1) {
        const inStrip = boxes.filter((b) => res.plan.boxMeetsStrip(b, i));
        rasterizeBoxes(inStrip, nextSetup.cam, size, res.plan.strips[i]!, shifted);
      }
      const whole = rasterizeBoxes(boxes, nextSetup.cam, size);
      const diff = diffShadowDepths(shifted, whole, size, 120 - 1, SHADOW_SHIFT_TOLERANCE_M);
      expect(diff).toEqual({ texelsOff: 0, runOff: 0 });
    }
  });

  it('hands each strip exactly the casters meeting its box grown by one texel', () => {
    const { x, y } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size; // 0.5 m
    const prevCentre = new THREE.Vector3();
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, 1, 100, 40);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);

    // Step right by 10 texels: strip covers x in [half - 10*texel, half], grown by 1 texel on left to [half - 11*texel, half + texel].
    const nextCentre = prevCentre.clone().addScaledVector(x, 10 * texel);
    const nextSetup = makeShadowCam(nextCentre, SUN, size, half, 1, 100, 40);
    const res = planStaticShift({
      size,
      halfExtent: half,
      near: 1,
      far: 100,
      depthPad: 8,
      prev,
      nextCentre,
      nextPosition: nextSetup.pos,
      nextViewMatrixInverse: nextSetup.cam.matrixWorldInverse,
    });
    expect(res.eligible).toBe(true);
    if (!res.eligible) return;

    const seamX = nextCentre.clone().addScaledVector(x, half - 10 * texel);
    const insideStrip = new THREE.Box3().setFromCenterAndSize(seamX.clone().addScaledVector(x, 3 * texel), new THREE.Vector3(0.5, 0.5, 0.5));
    const withinPad = new THREE.Box3().setFromCenterAndSize(seamX.clone().addScaledVector(x, -0.75 * texel), new THREE.Vector3(0.2, 0.2, 0.2));
    const outsidePad = new THREE.Box3().setFromCenterAndSize(seamX.clone().addScaledVector(x, -4 * texel), new THREE.Vector3(0.2, 0.2, 0.2));
    // Also test caster above/below the map in Y.
    const aboveMap = new THREE.Box3().setFromCenterAndSize(seamX.clone().addScaledVector(x, 3 * texel).addScaledVector(y, half + 5 * texel), new THREE.Vector3(0.5, 0.5, 0.5));

    expect(res.plan.boxMeetsStrip(insideStrip, 0)).toBe(true);
    expect(res.plan.boxMeetsStrip(withinPad, 0)).toBe(true);
    expect(res.plan.boxMeetsStrip(outsidePad, 0)).toBe(false);
    expect(res.plan.boxMeetsStrip(aboveMap, 0)).toBe(false);

    // Wholly inside strips excludes the caster touching the 1-texel overlap border.
    expect(res.plan.changeWhollyInStrips(new THREE.Sphere(), insideStrip)).toBe(true);
    expect(res.plan.changeWhollyInStrips(new THREE.Sphere(), withinPad)).toBe(false);
    expect(res.plan.changeWhollyInStrips(new THREE.Sphere(), outsidePad)).toBe(false);
  });

  it('rejects zero steps, oversize steps, and depth moves past the pad', () => {
    const { x, z } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size;
    const prevCentre = new THREE.Vector3();
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, 1, 100, 40);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);

    const check = (nextCentre: THREE.Vector3, depthPad = 4) => {
      const nextSetup = makeShadowCam(nextCentre, SUN, size, half, 1, 100, 40);
      return planStaticShift({
        size,
        halfExtent: half,
        near: 1,
        far: 100,
        depthPad,
        prev,
        nextCentre,
        nextPosition: nextSetup.pos,
        nextViewMatrixInverse: nextSetup.cam.matrixWorldInverse,
      });
    };

    expect(check(prevCentre.clone())).toEqual({ eligible: false, reason: 'zero' });
    expect(check(prevCentre.clone().addScaledVector(z, 2))).toEqual({ eligible: false, reason: 'zero' });
    expect(check(prevCentre.clone().addScaledVector(x, size * texel))).toEqual({ eligible: false, reason: 'oversize' });
    expect(check(prevCentre.clone().addScaledVector(x, (size + 5) * texel))).toEqual({ eligible: false, reason: 'oversize' });
    expect(check(prevCentre.clone().addScaledVector(x, 8 * texel).addScaledVector(z, 4.5), 4)).toEqual({ eligible: false, reason: 'depth' });
  });

  it('diffShadowDepths measures texels > 1 cm and longest row/column run, and unpads rows cleanly', () => {
    const size = 8;
    const span = 100;
    const a = new Float32Array(size * size).fill(0.5);
    const b = new Float32Array(size * size).fill(0.5);
    // Sub-tolerance noise (0.005 m <= 0.01 m).
    b[0] = 0.5 + 0.005 / span;
    // Horizontal run of 4.
    for (let x = 1; x <= 4; x += 1) b[2 * size + x] = 0.5 + 0.05 / span;
    // Vertical run of 5.
    for (let y = 1; y <= 5; y += 1) b[y * size + 6] = 0.5 + 0.05 / span;
    expect(diffShadowDepths(a, b, size, span, SHADOW_SHIFT_TOLERANCE_M)).toEqual({ texelsOff: 9, runOff: 5 });

    // Simulate WebGPU 256-byte padded RGBA float rows (size=4 → 4*4=16 floats/row, padded to 64 floats/row).
    const padded = new Float32Array(3 * 64 + 16);
    for (let y = 0; y < 4; y += 1) {
      for (let x = 0; x < 4; x += 1) {
        padded[y * 64 + x * 4] = y * 4 + x + 0.25;
      }
    }
    const unpacked = unpadShadowFloatRows(padded, 4, 4);
    expect(unpacked.length).toBe(16);
    expect(unpacked[0]).toBeCloseTo(0.25);
    expect(unpacked[15]).toBeCloseTo(15.25);
  });
});

interface RenderRecord {
  scene: THREE.Scene;
  autoClear: boolean;
  scissor: THREE.Vector4;
  scissorTest: boolean;
  target: THREE.RenderTarget | null;
}

function stageNode(opts: { shift?: StaticShiftMode; withCasters?: THREE.Mesh[]; readback?: (t: THREE.RenderTarget) => Float32Array } = {}) {
  const renderer = wgslRenderer();
  const renders: RenderRecord[] = [];
  let activeTarget: THREE.RenderTarget | null = null;
  const r = renderer as unknown as {
    shadowMap: { enabled: boolean; type: THREE.ShadowMapType };
    autoClear: boolean;
    getRenderTarget: () => THREE.RenderTarget | null;
    setRenderTarget: (t: THREE.RenderTarget | null) => void;
    getRenderObjectFunction: () => ((...a: unknown[]) => void) | null;
    setRenderObjectFunction: (fn: ((...a: unknown[]) => void) | null) => void;
    renderObject: (...a: unknown[]) => void;
    render: (s: THREE.Scene, c: THREE.Camera) => void;
    readRenderTargetPixelsAsync?: (t: THREE.RenderTarget, x: number, y: number, w: number, h: number) => Promise<Float32Array>;
  };
  let roFn: ((...a: unknown[]) => void) | null = null;
  r.shadowMap.enabled = true;
  r.shadowMap.type = THREE.PCFShadowMap;
  r.autoClear = true;
  r.getRenderTarget = () => activeTarget;
  r.setRenderTarget = (t) => {
    activeTarget = t;
  };
  r.getRenderObjectFunction = () => roFn;
  r.setRenderObjectFunction = (fn) => {
    roFn = fn;
  };
  r.renderObject = () => undefined;
  r.render = (s, c) => {
    renders.push({
      scene: s,
      autoClear: r.autoClear,
      scissor: activeTarget !== null ? activeTarget.scissor.clone() : new THREE.Vector4(),
      scissorTest: activeTarget !== null ? activeTarget.scissorTest : false,
      target: activeTarget,
    });
    if (roFn !== null) {
      s.traverseVisible((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh !== true || !m.castShadow) return;
        roFn!(m, s, c, m.geometry, m.material, null, null, null, null);
      });
    }
  };
  if (opts.readback !== undefined) {
    r.readRenderTargetPixelsAsync = async (t) => opts.readback!(t);
  }

  const scene = new THREE.Scene();
  for (const m of opts.withCasters ?? []) scene.add(m);
  const revision = new StaticShadowRevision();
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS, { shift: opts.shift ?? 'on' });
  const builder = { renderer, camera: { coordinateSystem: WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new RenderTarget(w, h) };
  node.setup(builder);
  shadowInside<{ dynamicNode: { ensureTarget(b: unknown): void } }>(node).dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera();
  const texel = (2 * PARAMS.halfExtent) / PARAMS.mapSize;
  const centre = new THREE.Vector3();
  let frameId = 0;

  return {
    node,
    scene,
    renderer,
    viewCamera: camera,
    revision,
    renders,
    frame(point: THREE.Vector3, dir: THREE.Vector3 = SUN) {
      renders.length = 0;
      node.roll();
      node.follow(point, snapToLightGrid(point, dir, texel, centre), dir);
      node.updateBefore({ renderer, scene, camera, frameId: (frameId += 1) });
      return node.diagnostics();
    },
    dispose() {
      node.dispose();
    },
  };
}

function staticBox(at: THREE.Vector3): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
  m.userData[STATIC_CASTER_KEY] = true;
  m.castShadow = true;
  m.position.copy(at);
  m.updateMatrixWorld(true);
  return m;
}

describe('CachedShadowNode shift behaviour in adapter frame order', () => {
  it('clears once per shift, swaps ping-pong targets into the underlay, doubles bytes lazily, and restores renderer/target state', () => {
    const { x, y } = lightAxes(SUN);
    const caster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [caster] });
    const size = staticShadowSize(PARAMS).mapSize;
    // Depth alone, two bytes a texel.
    const oneTargetBytes = size * size * 2;

    // First draw: whole map, single target allocated.
    const d0 = s.frame(new THREE.Vector3(0, 0, 0));
    expect(d0.staticBy.shift).toBe(0);
    expect(d0.bytes).toBe(oneTargetBytes);

    const priv = shadowInside<{
      staticNode: { shadowMap: RenderTarget; getSpareTarget(): RenderTarget | null; drawn: number };
      dynamicNode: { underlay: THREE.Mesh | null };
      underlay: { source: { value: THREE.DepthTexture } };
      shiftUnderlay: { source: { value: THREE.DepthTexture } } | null;
    }>(s.node);
    const targetA = priv.staticNode.shadowMap;
    expect(priv.underlay.source.value).toBe(targetA.depthTexture);
    expect(priv.staticNode.getSpareTarget()).toBeNull();

    // Two-axis step across the light: 1 overlap render (autoClear=true) + 2 strip renders (autoClear=false).
    const step = x.clone().multiplyScalar(5).addScaledVector(y, 5);
    const d1 = s.frame(step);
    expect(d1.staticBy.shift).toBe(1);
    expect(d1.shiftStrips).toBe(2);
    expect(d1.bytes).toBe(oneTargetBytes * 2);

    const targetB = priv.staticNode.shadowMap;
    expect(targetB).not.toBe(targetA);
    expect(priv.underlay.source.value).toBe(targetB.depthTexture);
    expect(priv.shiftUnderlay?.source.value).toBe(targetA.depthTexture);
    expect(targetB.scissorTest).toBe(false);

    // Inspect the static shift renders (the last render is the dynamic map).
    const staticShiftRenders = s.renders.filter((rec) => rec.target === targetB);
    expect(staticShiftRenders.length).toBe(3);
    expect(staticShiftRenders[0]!.autoClear).toBe(true);
    expect(staticShiftRenders[1]!.autoClear).toBe(false);
    expect(staticShiftRenders[2]!.autoClear).toBe(false);
    expect(staticShiftRenders[1]!.scissorTest).toBe(true);
    expect(staticShiftRenders[2]!.scissorTest).toBe(true);

    // Empty strips leave the underlay ON (`drawn > 0`).
    expect(priv.staticNode.drawn).toBeGreaterThan(0);
    expect(priv.dynamicNode.underlay).not.toBeNull();

    // Next shift ping-pongs back to targetA, swapping underlay `.value` with no new material.
    const underlayMat = priv.shiftUnderlay!.source;
    const d2 = s.frame(new THREE.Vector3(0, 0, 0));
    expect(d2.staticBy.shift).toBe(2);
    expect(priv.staticNode.shadowMap).toBe(targetA);
    expect(priv.underlay.source.value).toBe(targetA.depthTexture);
    expect(priv.shiftUnderlay?.source).toBe(underlayMat);
    expect(priv.shiftUnderlay?.source.value).toBe(targetB.depthTexture);

    // A caster drawn before the shift and modified after it triggers a whole redraw of the map.
    (caster.material as THREE.Material).needsUpdate = true;
    const d3 = s.frame(new THREE.Vector3(0, 0, 0));
    expect(d3.staticBy.look).toBe(1);
    expect(d3.staticTotal).toBe(d2.staticTotal + 1);
    s.dispose();
  });

  it('keeps a change under the rim in the overlap across a shift, and consumes a change wholly inside a strip', () => {
    const { x, y } = lightAxes(SUN);
    const s = stageNode();
    s.frame(new THREE.Vector3(0, 0, 0));
    const settled = s.frame(new THREE.Vector3(0, 0, 0));

    // With halfExtent=16, static halfExtent=22 (88 texels × 0.5 m, step=8 m).
    // Report a change at (+19, 0): inside the +X rim, outside the dynamic square [-16, +16].
    const rimPos = x.clone().multiplyScalar(19);
    const rimBox = new THREE.Box3().setFromCenterAndSize(rimPos, new THREE.Vector3(1, 1, 1));
    s.revision.changedWithin(rimPos.x, rimPos.y, rimPos.z, 1, 'voxel node', rimBox);
    s.frame(new THREE.Vector3(0, 0, 0));

    // Shift along +Y by +5 m (centre moves to (0, +8)): rimPos stays in the overlap and outside the dynamic square.
    const dShift = s.frame(y.clone().multiplyScalar(5));
    expect(dShift.staticBy.shift).toBe(1);
    expect(dShift.staticBy.within).toBe(0);
    // Walk +3 m along +X (no step): the dynamic square moves over (+19, 0) and takes the still-kept change.
    const dAfter = s.frame(x.clone().multiplyScalar(3).addScaledVector(y, 5));
    expect(dAfter.staticBy.within).toBe(1);
    expect(dAfter.staticTotal - settled.staticTotal).toBe(2);

    // Report a change at (0, -18) and shift back along -Y from (0, +8) to (0, 0):
    // the new strip covers y in [-22, -14], so (0, -18) is wholly inside the strip.
    const stripPos = y.clone().multiplyScalar(-18);
    const stripBox = new THREE.Box3().setFromCenterAndSize(stripPos, new THREE.Vector3(1, 1, 1));
    s.revision.changedWithin(stripPos.x, stripPos.y, stripPos.z, 1, 'voxel node', stripBox);
    const dStrip = s.frame(new THREE.Vector3(0, 0, 0));
    expect(dStrip.staticBy.shift).toBe(2);
    expect(dStrip.staticBy.within).toBe(1);
    // Walking over (0, -18) afterwards draws nothing more: the shift already consumed it.
    const dLater = s.frame(y.clone().multiplyScalar(-3));
    expect(dLater.staticBy.within).toBe(1);
    s.dispose();
  });

  it('draws whole maps on a light turn past turnDegrees, on staticShift=off, and keeps staticShift=check off SHELL_PAGE_FLAGS', () => {
    const { x } = lightAxes(SUN);
    // Light turn past turnDegrees forces whole draw.
    const sTurn = stageNode();
    sTurn.frame(new THREE.Vector3(0, 0, 0), SUN);
    const turned = SUN.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(1)).normalize();
    const dTurn = sTurn.frame(x.clone().multiplyScalar(5), turned);
    expect(dTurn.staticBy.turn).toBeGreaterThan(1);
    expect(dTurn.staticBy.shift).toBe(0);
    sTurn.dispose();

    // staticShift=off always draws whole maps.
    const sOff = stageNode({ shift: 'off' });
    sOff.frame(new THREE.Vector3(0, 0, 0));
    const dOff = sOff.frame(x.clone().multiplyScalar(5));
    expect(dOff.staticBy.step).toBe(1);
    expect(dOff.staticBy.shift).toBe(0);
    sOff.dispose();

    // Page flag parsing and shell allowlist check.
    expect(staticShiftFromUrl('')).toBe('on');
    expect(staticShiftFromUrl('?staticShift=off')).toBe('off');
    expect(staticShiftFromUrl('?staticShift=check')).toBe('check');
    expect(staticShiftFromUrl('?staticShift=other')).toBe('on');
    expect(SHELL_PAGE_FLAGS['staticShift']).toEqual(['off']);
    expect(shellPageFlag('staticShift=off').ok).toBe(true);
    expect(shellPageFlag('staticShift=check').ok).toBe(false);
  });

  it('runs check mode safely without crashing and records shiftTexelsOff and shiftRunOff', async () => {
    const { x } = lightAxes(SUN);
    const size = staticShadowSize(PARAMS).mapSize;
    let call = 0;
    const s = stageNode({
      shift: 'check',
      readback: () => {
        call += 1;
        const buf = new Float32Array(size * size * 4);
        for (let i = 0; i < size * size; i += 1) buf[i * 4] = 0.5;
        // Inject a 3-texel contiguous run > 1 cm in the second (whole) readback.
        if (call === 2) {
          for (let col = 2; col < 5; col += 1) buf[(3 * size + col) * 4] = 0.5 + 0.05 / 99;
        }
        return buf;
      },
    });
    s.frame(new THREE.Vector3(0, 0, 0));
    s.frame(x.clone().multiplyScalar(5));
    // Flush the microtask promise chain from readback comparison.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const d = s.node.diagnostics();
    expect(d.staticBy.shift).toBe(1);
    expect(d.shiftTexelsOff).toBe(3);
    expect(d.shiftRunOff).toBe(3);
    s.dispose();
  });

  it('returns null from worldBoxOf for unculled and InstancedBufferGeometry meshes', () => {
    const out = new THREE.Box3();
    const plain = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    plain.updateMatrixWorld();
    expect(worldBoxOf(plain, out)).not.toBeNull();

    const unculled = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    unculled.frustumCulled = false;
    unculled.updateMatrixWorld();
    expect(worldBoxOf(unculled, out)).toBeNull();

    const instGeo = new THREE.InstancedBufferGeometry();
    instGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), 3));
    const instMesh = new THREE.Mesh(instGeo);
    instMesh.updateMatrixWorld();
    expect(worldBoxOf(instMesh, out)).toBeNull();

    plain.geometry.dispose();
    unculled.geometry.dispose();
    instGeo.dispose();
  });

  it('restores frame.scene and frame.camera when check mode renders QuadMesh', () => {
    const { x } = lightAxes(SUN);
    const size = staticShadowSize(PARAMS).mapSize;
    const s = stageNode({
      shift: 'check',
      readback: () => new Float32Array(size * size * 4).fill(0.5),
    });
    const fakeFrame: { renderer: unknown; scene: THREE.Scene; camera: THREE.Camera; frameId: number } = {
      renderer: s.renderer,
      scene: s.scene,
      camera: s.viewCamera,
      frameId: 1,
    };
    s.node.follow(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), SUN);
    s.node.updateBefore(fakeFrame);
    expect(fakeFrame.scene).toBe(s.scene);
    expect(fakeFrame.camera).toBe(s.viewCamera);

    // Simulate QuadMesh.render clobbering frame.scene/frame.camera on the shared NodeFrame.
    const origRender = (s.renderer as unknown as { render: (sc: THREE.Scene, c: THREE.Camera) => void }).render;
    (s.renderer as unknown as { render: (sc: THREE.Scene, c: THREE.Camera) => void }).render = (sc, c) => {
      if (sc !== s.scene) {
        fakeFrame.scene = sc;
        fakeFrame.camera = c;
      }
      origRender(sc, c);
    };
    fakeFrame.frameId = 2;
    const p = x.clone().multiplyScalar(5);
    s.node.follow(p, p, SUN);
    s.node.updateBefore(fakeFrame);
    expect(fakeFrame.scene).toBe(s.scene);
    expect(fakeFrame.camera).toBe(s.viewCamera);
    s.dispose();
  });

  it('keeps the depth window across steps within the pad, draws whole past it, and re-centres along the light on whole draws', () => {
    const { x, z } = lightAxes(SUN);
    const step = 8;
    const sc = new StaticMapSchedule(PARAMS.turnDegrees);
    sc.follow(new THREE.Vector3(0, 0, 0), SUN, step);
    const initialAlong = sc.centre.dot(z);
    sc.drawn(false);

    // Step across the light while moving +2.5 m along z (within ±step/2 = 4 m): z stays frozen so shifts stay bijective.
    sc.follow(x.clone().multiplyScalar(step).addScaledVector(z, 2.5), SUN, step);
    expect(sc.centre.dot(z)).toBeCloseTo(initialAlong, 6);
    sc.drawn(true);

    // Re-centring on a whole draw moves z to the latest followed point without moving x/y.
    const xBefore = sc.centre.dot(x);
    expect(sc.recenterAlong()).toBe(true);
    expect(sc.centre.dot(z)).toBeCloseTo(2.5, 6);
    expect(sc.centre.dot(x)).toBeCloseTo(xBefore, 6);
    expect(sc.recenterAlong()).toBe(false);

    // Real CachedShadowNode: moving +2.5 m shifts with depthDeltaM = 0; moving +5 m (> step/2) draws whole.
    const s = stageNode();
    const d0 = s.frame(new THREE.Vector3(0, 0, 0));
    const d1 = s.frame(x.clone().multiplyScalar(step).addScaledVector(z, 2.5));
    expect(d1.staticBy.shift).toBe(d0.staticBy.shift + 1);
    const d2 = s.frame(x.clone().multiplyScalar(step * 2).addScaledVector(z, 5.0));
    expect(d2.staticBy.shift).toBe(d1.staticBy.shift);
    expect(d2.staticTotal).toBe(d1.staticTotal + 1);
    s.dispose();
  });

  it('moving near plane forward during a shift opens discarded holes, whereas keeping depthDeltaM = 0 matches whole exactly', () => {
    const { x, z } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size;
    const near = 0.5;
    const far = 61;
    const dist = 20;
    const prevCentre = new THREE.Vector3(0, 0, 0);
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, near, far, dist);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);

    // Front surface just inside prev's near plane (dist - near - 0.5 = 19.0 m ahead of prevCentre), rear surface behind it.
    const front = new THREE.Box3().setFromCenterAndSize(z.clone().multiplyScalar(dist - near - 0.8), new THREE.Vector3(6, 6, 0.5));
    const rear = new THREE.Box3().setFromCenterAndSize(z.clone().multiplyScalar(dist - near - 8.0), new THREE.Vector3(6, 6, 0.5));
    const boxes = [front, rear];
    const prevDepth = rasterizeBoxes(boxes, prevSetup.cam, size);

    // Moving 4 m along the light clips `front` in next while `ShadowUnderlay` discards it to 1.0, exposing `rear` behind it.
    const movedCentre = prevCentre.clone().addScaledVector(x, 8 * texel).addScaledVector(z, -4);
    const movedSetup = makeShadowCam(movedCentre, SUN, size, half, near, far, dist);
    const badRes = planStaticShift({ size, halfExtent: half, near, far, depthPad: 6, prev, nextCentre: movedCentre, nextPosition: movedSetup.pos, nextViewMatrixInverse: movedSetup.cam.matrixWorldInverse });
    expect(badRes.eligible).toBe(true);
    if (badRes.eligible) {
      const shiftedBad = shiftOverlayCpu(prevDepth, badRes.plan);
      for (let i = 0; i < badRes.plan.strips.length; i += 1) {
        rasterizeBoxes(boxes.filter((b) => badRes.plan.boxMeetsStrip(b, i)), movedSetup.cam, size, badRes.plan.strips[i]!, shiftedBad);
      }
      const wholeBad = rasterizeBoxes(boxes, movedSetup.cam, size);
      expect(diffShadowDepths(shiftedBad, wholeBad, size, far - near, SHADOW_SHIFT_TOLERANCE_M).texelsOff).toBeGreaterThan(0);
    }

    // With depthDeltaM = 0 (fixed depth window), shift matches whole texel for texel and rejects the 4 m depth move under 1 mm pad.
    expect(planStaticShift({ size, halfExtent: half, near, far, depthPad: 1e-3, prev, nextCentre: movedCentre, nextPosition: movedSetup.pos, nextViewMatrixInverse: movedSetup.cam.matrixWorldInverse })).toEqual({ eligible: false, reason: 'depth' });
    const sameZCentre = prevCentre.clone().addScaledVector(x, 8 * texel);
    const sameZSetup = makeShadowCam(sameZCentre, SUN, size, half, near, far, dist);
    const goodRes = planStaticShift({ size, halfExtent: half, near, far, depthPad: 1e-3, prev, nextCentre: sameZCentre, nextPosition: sameZSetup.pos, nextViewMatrixInverse: sameZSetup.cam.matrixWorldInverse });
    expect(goodRes.eligible).toBe(true);
    if (goodRes.eligible) {
      const shiftedGood = shiftOverlayCpu(prevDepth, goodRes.plan);
      for (let i = 0; i < goodRes.plan.strips.length; i += 1) {
        rasterizeBoxes(boxes.filter((b) => goodRes.plan.boxMeetsStrip(b, i)), sameZSetup.cam, size, goodRes.plan.strips[i]!, shiftedGood);
      }
      const wholeGood = rasterizeBoxes(boxes, sameZSetup.cam, size);
      expect(diffShadowDepths(shiftedGood, wholeGood, size, far - near, SHADOW_SHIFT_TOLERANCE_M)).toEqual({ texelsOff: 0, runOff: 0 });
    }
  });

  it('culls shared copy sets per block and static kit-piece batches per chunk during shift strips, clearing hooks on dispose', () => {
    const { x } = lightAxes(SUN);
    const size = 64;
    const half = 16;
    const texel = (2 * half) / size;
    const prevCentre = new THREE.Vector3();
    const prevSetup = makeShadowCam(prevCentre, SUN, size, half, 1, 100, 40);
    const prev = createStaticPlacementSnapshot();
    captureStaticPlacement(prev, prevCentre, prevSetup.pos, SUN, size, prevSetup.cam);
    const nextCentre = prevCentre.clone().addScaledVector(x, 10 * texel);
    const nextSetup = makeShadowCam(nextCentre, SUN, size, half, 1, 100, 40);
    const res = planStaticShift({ size, halfExtent: half, near: 1, far: 100, depthPad: 1e-3, prev, nextCentre, nextPosition: nextSetup.pos, nextViewMatrixInverse: nextSetup.cam.matrixWorldInverse });
    expect(res.eligible).toBe(true);
    if (!res.eligible) return;
    const plan = res.plan;
    const scratch = new THREE.Sphere();
    const testStrip = (sp: THREE.Sphere): boolean => plan.sphereMeetsStrip(sp, 0);

    // ModelShare with copies on opposite sides of the strip (+40 m and -40 m along x): union sphere spans the strip, blocks do not.
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    mesh.castShadow = true;
    const root = new THREE.Group();
    root.add(mesh);
    const template = { glbRoot: root } as unknown as ModelInstance;
    const revision = new StaticShadowRevision();
    const shares = new ModelShares({ place: () => undefined, tuningRevision: () => 0, staticShadows: revision });
    const floatsOutside = new Float32Array(2 * INSTANCE_FLOATS);
    const pLeft = x.clone().multiplyScalar(-40);
    const pRight = x.clone().multiplyScalar(40);
    floatsOutside.set([pLeft.x, pLeft.y, pLeft.z, 0, 0, 0, 1, 1, 1, 1], 0);
    floatsOutside.set([pRight.x, pRight.y, pRight.z, 0, 0, 0, 1, 1, 1, 1], INSTANCE_FLOATS);
    const setOutside = buildGpuCopySet(template, floatsOutside, 2, 'outside', { chunkSize: 16, staticShadows: revision });
    setOutside.group.updateMatrixWorld(true);
    const share = shares.join('test-share', setOutside.member);
    const shareMesh = share.meshes[0]!;
    expect(plan.sphereMeetsStrip(shareMesh.geometry.boundingSphere!, 0)).toBe(true);
    expect(casterMeetsRegion(shareMesh, testStrip, scratch)).toBe(false);

    // Adding a copy inside the strip makes the share pass.
    const floatsInside = new Float32Array(INSTANCE_FLOATS);
    const pIn = nextCentre.clone().addScaledVector(x, half - 3 * texel);
    floatsInside.set([pIn.x, pIn.y, pIn.z, 0, 0, 0, 1, 1, 1, 1], 0);
    const setInside = buildGpuCopySet(template, floatsInside, 1, 'inside', { chunkSize: 16, staticShadows: revision });
    setInside.group.updateMatrixWorld(true);
    shares.join('test-share', setInside.member);
    expect(casterMeetsRegion(shareMesh, testStrip, scratch)).toBe(true);

    // Direct unshared set check and cleanup.
    expect(casterMeetsRegion(setOutside.drawMeshes[0]!, testStrip, scratch)).toBe(false);
    expect(casterMeetsRegion(setInside.drawMeshes[0]!, testStrip, scratch)).toBe(true);
    setOutside.dispose();
    setInside.dispose();
    shares.dispose();
    expect(casterMeetsRegion(shareMesh, testStrip, scratch)).toBeNull();

    // VoxelPieceBatches static draw: chunk outside strip is culled; chunk inside passes; dispose clears hook.
    const batches = new VoxelPieceBatches({ origin: new FloatingOrigin({ grid: chunkGrid(32), rebaseDistanceM: 1e9 }), shadows: true, staticCasters: true });
    const kind = { key: 'k', geometry: new THREE.BoxGeometry(0.5, 0.5, 0.5), material: new THREE.MeshStandardMaterial() };
    const idOut = {};
    const farCell = x.clone().multiplyScalar(-120);
    batches.set(idOut, [Math.round(farCell.x * 2), Math.round(farCell.y * 2), Math.round(farCell.z * 2)], 4, [{ kind, n: 1, matrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), data: new Float32Array(4) }]);
    batches.flush();
    const pieceMesh = batches.root.children[0] as THREE.Mesh;
    expect(casterMeetsRegion(pieceMesh, testStrip, scratch)).toBe(false);
    const idIn = {};
    batches.set(idIn, [Math.round(pIn.x * 2), Math.round(pIn.y * 2), Math.round(pIn.z * 2)], 4, [{ kind, n: 1, matrices: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), data: new Float32Array(4) }]);
    batches.flush();
    expect(casterMeetsRegion(pieceMesh, testStrip, scratch)).toBe(true);
    batches.dispose();
    expect(casterMeetsRegion(pieceMesh, testStrip, scratch)).toBeNull();
    kind.geometry.dispose();
    kind.material.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it('hides static leaf casters in drawnWith and staticOutside during steady dynamic passes, preserves underlay and non-leaf/dynamic casters, and clears staticOutside on revision changes', () => {
    const drawnLeaf = staticBox(new THREE.Vector3(0, 0, 0));
    const outsideLeaf = staticBox(new THREE.Vector3(500, 0, 0));
    const dynamicLeaf = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    dynamicLeaf.castShadow = true;
    dynamicLeaf.position.set(1, 0, 0);
    dynamicLeaf.updateMatrixWorld(true);
    const parentStatic = staticBox(new THREE.Vector3(2, 0, 0));
    const dynamicChild = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial());
    dynamicChild.castShadow = true;
    dynamicChild.position.set(0, 1, 0);
    parentStatic.add(dynamicChild);
    parentStatic.updateMatrixWorld(true);

    let regionCalls = 0;
    let outsideInReach = false;
    setCasterBoundsTest(outsideLeaf, (meets, scratch) => {
      regionCalls += 1;
      if (outsideInReach) return true;
      scratch.set(outsideLeaf.position, 1);
      return meets(scratch);
    });

    const submitted: THREE.Object3D[] = [];
    const s = stageNode({ withCasters: [drawnLeaf, outsideLeaf, dynamicLeaf, parentStatic] });
    const origRender = (s.renderer as unknown as { render: (sc: THREE.Scene, c: THREE.Camera) => void }).render;
    (s.renderer as unknown as { render: (sc: THREE.Scene, c: THREE.Camera) => void }).render = (sc, c) => {
      sc.traverseVisible((o) => {
        if ((o as THREE.Mesh).isMesh && (o as THREE.Mesh).castShadow) submitted.push(o);
      });
      origRender(sc, c);
    };

    try {
      // Frame 1: static map draws `drawnLeaf` and `parentStatic`; dynamic pass tests `outsideLeaf` (records it in staticOutside).
      s.frame(new THREE.Vector3(0, 0, 0));
      expect(drawnLeaf.visible).toBe(true);
      expect(outsideLeaf.visible).toBe(true);
      expect(submitted).toContain(dynamicLeaf);
      expect(submitted).toContain(dynamicChild);
      expect(submitted).toContain(parentStatic);
      expect(regionCalls).toBeGreaterThan(0);

      // Frame 2: steady dynamic frame hides `drawnLeaf` and `outsideLeaf` (0 casterMeetsRegion calls), leaves `parentStatic` and dynamic casters visible, restores visible=true.
      regionCalls = 0;
      submitted.length = 0;
      s.frame(new THREE.Vector3(0, 0, 0));
      expect(regionCalls).toBe(0);
      expect(submitted).not.toContain(drawnLeaf);
      expect(submitted).not.toContain(outsideLeaf);
      expect(submitted).toContain(dynamicLeaf);
      expect(submitted).toContain(parentStatic);
      expect(submitted).toContain(dynamicChild);
      expect(drawnLeaf.visible).toBe(true);
      expect(outsideLeaf.visible).toBe(true);

      // Each revision mutation clears staticOutside so `outsideLeaf` (now reporting in-reach) is re-tested and sets waiting/missed.
      outsideInReach = true;
      const mutations: Array<{ name: string; expectsWaiting: boolean; run: () => void }> = [
        { name: 'arrived', expectsWaiting: true, run: () => s.revision.arrived(500, 0, 0, 1) },
        { name: 'changedWithin', expectsWaiting: true, run: () => s.revision.changedWithin(500, 0, 0, 1, 'other') },
        { name: 'touched', expectsWaiting: true, run: () => s.revision.touched(outsideLeaf, 'mesh') },
        { name: 'bump', expectsWaiting: false, run: () => s.revision.bump() },
      ];
      for (const m of mutations) {
        const beforeCount = s.revision.changeCount;
        outsideInReach = false;
        // Ensure `outsideLeaf` is placed back in `staticOutside` after the previous mutation.
        s.frame(new THREE.Vector3(0, 0, 0));
        regionCalls = 0;
        s.frame(new THREE.Vector3(0, 0, 0));
        expect(regionCalls, `${m.name} setup steady frame`).toBe(0);

        outsideInReach = true;
        m.run();
        expect(s.revision.changeCount, `${m.name} increments changeCount`).toBeGreaterThan(beforeCount);
        regionCalls = 0;
        const prevStaticTotal = s.node.diagnostics().staticTotal;
        const diag = s.frame(new THREE.Vector3(0, 0, 0));
        expect(regionCalls, `${m.name} clears staticOutside`).toBeGreaterThan(0);
        if (m.expectsWaiting) expect(diag.waiting, `${m.name} marks waiting`).toBeGreaterThan(0);
        else expect(diag.staticTotal, `${m.name} redraws static map`).toBe(prevStaticTotal + 1);
        expect(outsideLeaf.visible).toBe(true);
      }
    } finally {
      setCasterBoundsTest(outsideLeaf, null);
      s.dispose();
    }

    // Pure-static scene (0 dynamic casters): underlay fallback still renders the underlay mesh into the dynamic map.
    const onlyStatic = staticBox(new THREE.Vector3(0, 0, 0));
    const sPure = stageNode({ withCasters: [onlyStatic] });
    const purePriv = shadowInside<{ dynamicNode: { underlay: THREE.Mesh | null; shadowMap: RenderTarget } }>(sPure.node);
    const pureR = sPure.renderer as unknown as { render: (sc: THREE.Scene, c: THREE.Camera) => void; getRenderTarget: () => THREE.RenderTarget | null };
    const origPureRender = pureR.render;
    let underlayRendered = false;
    try {
      sPure.frame(new THREE.Vector3(0, 0, 0));
      const underlayMesh = purePriv.dynamicNode.underlay;
      expect(underlayMesh).not.toBeNull();
      pureR.render = (sc, c) => {
        if (pureR.getRenderTarget() === purePriv.dynamicNode.shadowMap && sc.children.includes(underlayMesh!)) underlayRendered = true;
        origPureRender(sc, c);
      };
      sPure.frame(new THREE.Vector3(0, 0, 0));
      expect(onlyStatic.visible).toBe(true);
      expect(underlayRendered).toBe(true);
    } finally {
      sPure.dispose();
    }
  });
});

describe('CachedShadowNode budgeted deferral and multi-frame slicing', () => {
  it('partitions whole redraws into exact bands matching a full CPU rasterization texel for texel', () => {
    const size = 64;
    const half = 16;
    const setup = makeShadowCam(new THREE.Vector3(), SUN, size, half, 1, 100, 40);
    const plan = planWholeSlices(size, half, 1, 100, setup.cam.matrixWorldInverse, 4);
    assertExactPartition(size, plan.slices);
    const boxes = [
      new THREE.Box3(new THREE.Vector3(-6, -2, -5), new THREE.Vector3(-1, 3, 2)),
      new THREE.Box3(new THREE.Vector3(2, -1, -7), new THREE.Vector3(8, 4, 4)),
    ];
    const sliced = new Float32Array(size * size).fill(1);
    for (let i = 0; i < plan.slices.length; i += 1) {
      rasterizeBoxes(boxes.filter((b) => plan.boxMeetsSlice(b, i)), setup.cam, size, plan.slices[i]!, sliced);
    }
    const whole = rasterizeBoxes(boxes, setup.cam, size);
    expect(diffShadowDepths(sliced, whole, size, 99, SHADOW_SHIFT_TOLERANCE_M)).toEqual({ texelsOff: 0, runOff: 0 });
  });

  it('defers change-only static redraws when headroom is tight and forces execution after the cap', () => {
    const caster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [caster] });
    try {
      frameArbiter.setInterval(1000 / 60);
      const d0 = s.frame(new THREE.Vector3(0, 0, 0));
      const base = d0.staticTotal;

      // Mark caster material dirty (change-only) and simulate almost no frame headroom left.
      (caster.material as THREE.Material).needsUpdate = true;
      for (let i = 0; i < 4; i += 1) {
        frameArbiter.beginFrame(performance.now() - 15, 1000 / 60);
        const d = s.frame(new THREE.Vector3(0, 0, 0));
        expect(d.staticTotal).toBe(base);
      }
      // Fifth frame exceeds MAX_STATIC_DEFER_FRAMES (4) and proceeds even with zero headroom.
      frameArbiter.beginFrame(performance.now() - 15, 1000 / 60);
      const dForced = s.frame(new THREE.Vector3(0, 0, 0));
      expect(dForced.staticTotal).toBeGreaterThanOrEqual(base);
      // Since 60 Hz whole redraw slices across 4 frames, finish the remaining 3 slices cleanly.
      for (let i = 0; i < 3; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        s.frame(new THREE.Vector3(0, 0, 0));
      }
      expect(s.node.diagnostics().staticTotal).toBe(base + 1);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });

  it('slices whole redraws over 4 frames at 60 Hz, keeps live target aligned, swaps atomically, and aborts cleanly on resize', () => {
    const caster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [caster] });
    const priv = shadowInside<{
      staticNode: { shadowMap: RenderTarget; drawnWith: { has(o: THREE.Object3D): boolean } };
      underlay: { offset: { value: THREE.Vector2 }; source: { value: THREE.DepthTexture } };
    }>(s.node);
    try {
      frameArbiter.setInterval(1000 / 60);
      // First draw is immediate (no lastPlacement yet).
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d0 = s.frame(new THREE.Vector3(0, 0, 0));
      const liveA = priv.staticNode.shadowMap;
      const offsetBefore = priv.underlay.offset.value.clone();

      // Trigger a whole redraw (light turn past turnDegrees).
      const turned = SUN.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(1)).normalize();
      for (let i = 0; i < 3; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        const d = s.frame(new THREE.Vector3(0, 0, 0), turned);
        expect(d.staticTotal).toBe(d0.staticTotal);
        expect(priv.staticNode.shadowMap).toBe(liveA);
        expect(priv.underlay.source.value).toBe(liveA.depthTexture);
        expect(priv.underlay.offset.value.equals(offsetBefore)).toBe(true);
      }
      // Fourth frame commits atomically into the spare target.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const dDone = s.frame(new THREE.Vector3(0, 0, 0), turned);
      expect(dDone.staticTotal).toBe(d0.staticTotal + 1);
      expect(priv.staticNode.shadowMap).not.toBe(liveA);
      expect(priv.underlay.source.value).toBe(priv.staticNode.shadowMap.depthTexture);

      // Next frame stays idle even if a caster was seen as missed while the previous map was still live.
      const dynPriv = shadowInside<{ dynamicNode: { underlay: THREE.Mesh | null }; staticNode: { drawn: number } }>(s.node);
      const missed = (): void => void ((s.node as unknown as { first: { missed: boolean } }).first.missed = true);
      missed();
      const turnedMid = turned.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(1)).normalize();
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      s.frame(new THREE.Vector3(0, 0, 0), turnedMid);
      expect(dynPriv.staticNode.drawn).toBeGreaterThan(0);
      expect(dynPriv.dynamicNode.underlay).not.toBeNull();
      missed();
      for (let i = 0; i < 3; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        s.frame(new THREE.Vector3(0, 0, 0), turnedMid);
        expect(dynPriv.dynamicNode.underlay).not.toBeNull();
      }
      const afterMid = s.node.diagnostics();
      expect(afterMid.staticTotal).toBe(dDone.staticTotal + 1);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      expect(s.frame(new THREE.Vector3(0, 0, 0), turnedMid).staticTotal).toBe(afterMid.staticTotal);

      // Start another sliced whole redraw, then another size that is not waited for in the middle of it.
      const liveB = priv.staticNode.shadowMap;
      const turned2 = turned.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(1)).normalize();
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      s.frame(new THREE.Vector3(0, 0, 0), turned2);
      expect(priv.staticNode.shadowMap).toBe(liveB);
      expect(s.node.takes({ ...PARAMS, mapSize: 128 }, turned2, true, true), 'another size, not waited for').toBe(true);
      // Neither map is as it was: the next frame draws both whole.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const dResized = s.frame(new THREE.Vector3(0, 0, 0), turned2);
      expect(dResized.staticTotal).toBe(afterMid.staticTotal + 1);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });

  it('splits 2-strip diagonal shifts across 2 frames at 60 Hz before swapping targets', () => {
    const { x, y } = lightAxes(SUN);
    const caster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [caster] });
    const priv = shadowInside<{
      staticNode: { shadowMap: RenderTarget };
      underlay: { source: { value: THREE.DepthTexture } };
    }>(s.node);
    try {
      frameArbiter.setInterval(1000 / 60);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d0 = s.frame(new THREE.Vector3(0, 0, 0));
      const targetA = priv.staticNode.shadowMap;

      const step = x.clone().multiplyScalar(5).addScaledVector(y, 5);
      // Frame 1: overlap + strip 0 into spareTarget; live targetA stays active.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d1 = s.frame(step);
      expect(d1.staticBy.shift).toBe(0);
      expect(priv.staticNode.shadowMap).toBe(targetA);
      expect(priv.underlay.source.value).toBe(targetA.depthTexture);

      // Frame 2: strip 1 + atomic swap into targetB.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d2 = s.frame(step);
      expect(d2.staticBy.shift).toBe(d0.staticBy.shift + 1);
      expect(d2.shiftStrips).toBe(2);
      expect(priv.staticNode.shadowMap).not.toBe(targetA);
      expect(priv.underlay.source.value).toBe(priv.staticNode.shadowMap.depthTexture);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });

  it('keeps mid-slice edits when a 2-strip sliced shift finishes instead of dropping them via mapShifted', () => {
    const { x, y } = lightAxes(SUN);
    const keepCaster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [keepCaster] });
    const priv = shadowInside<{
      pendingSlice: { shiftPlan: StaticShiftPlan } | null;
      staticLight: { target: THREE.Object3D; shadow: { camera: THREE.OrthographicCamera } };
      staticNode: { drawnWith: { has(o: THREE.Object3D): boolean } };
    }>(s.node);
    try {
      frameArbiter.setInterval(1000 / 60);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d0 = s.frame(new THREE.Vector3(0, 0, 0));
      const step = x.clone().multiplyScalar(5).addScaledVector(y, 5);

      const stripX = staticBox(new THREE.Vector3(0, 0, 0));
      s.scene.add(stripX);
      s.revision.touched(stripX);
      s.revision.mapDrawn();

      // Frame 1: start 2-strip shift and render strip 0.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d1 = s.frame(step);
      expect(d1.staticBy.shift).toBe(0);
      expect(priv.pendingSlice).not.toBeNull();
      const plan = priv.pendingSlice!.shiftPlan;
      // Place stripX squarely inside strip 0 using the actual static shadow camera projection.
      const s0 = plan.strips[0]!;
      const sz = plan.size;
      const sc = priv.staticLight.shadow.camera;
      const ndcX = ((s0.x + s0.width / 2) / sz) * 2 - 1;
      const ndcY = 1 - ((s0.y + s0.height / 2) / sz) * 2;
      stripX.position.set(ndcX, ndcY, 0).unproject(sc);
      stripX.updateMatrixWorld(true);
      const sp = new THREE.Sphere(stripX.position.clone(), 0.5);
      const bx = new THREE.Box3().setFromObject(stripX);
      expect(plan.changeWhollyInStrips(sp, bx)).toBe(true);

      // Mid-slice removal of stripX between strip 0 and strip 1 (reported via revision.touched).
      s.scene.remove(stripX);
      s.revision.touched(stripX);

      // Frame 2: roll() preserves the mid-slice edit while pendingSlice finishes strip 1 and commits.
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d2 = s.frame(step);
      expect(d2.staticBy.shift).toBe(d0.staticBy.shift + 1);
      expect(priv.pendingSlice).toBeNull();

      // The mid-slice removal was NOT dropped by mapShifted: walking the view over stripX triggers a whole redraw.
      let redrawn = false;
      for (let i = 0; i < 8; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        const dNext = s.frame(stripX.position);
        if (dNext.staticTotal > d2.staticTotal && dNext.staticBy.within > d2.staticBy.within) {
          redrawn = true;
          break;
        }
      }
      expect(redrawn).toBe(true);
      expect(priv.staticNode.drawnWith.has(stripX)).toBe(false);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });

  it('does not schedule an extra redraw after a clean 2-strip sliced shift with no mid-slice edits', () => {
    const { x, y } = lightAxes(SUN);
    const caster = staticBox(new THREE.Vector3(0, 0, 0));
    const s = stageNode({ withCasters: [caster] });
    try {
      frameArbiter.setInterval(1000 / 60);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      s.frame(new THREE.Vector3(0, 0, 0));
      const step = x.clone().multiplyScalar(5).addScaledVector(y, 5);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      s.frame(step);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d2 = s.frame(step);
      expect(d2.staticBy.shift).toBe(1);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d3 = s.frame(step);
      expect(d3.staticTotal).toBe(d2.staticTotal);
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });

  it('does not loop missed static redraws for a mesh whose boundingSphere reaches the frustum while its boundingBox stays outside', () => {
    const { x } = lightAxes(SUN);
    const inView = staticBox(new THREE.Vector3(0, 0, 0));
    const edge = staticBox(x.clone().multiplyScalar(28));
    edge.geometry.computeBoundingBox();
    edge.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 10);
    const s = stageNode({ withCasters: [inView, edge] });
    try {
      frameArbiter.setInterval(1000 / 60);
      frameArbiter.beginFrame(performance.now(), 1000 / 60);
      const d0 = s.frame(new THREE.Vector3(0, 0, 0));
      const turned = SUN.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(1)).normalize();
      for (let i = 0; i < 4; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        s.frame(new THREE.Vector3(0, 0, 0), turned);
      }
      const afterSlice = s.node.diagnostics();
      expect(afterSlice.staticTotal).toBe(d0.staticTotal + 1);
      for (let i = 0; i < 10; i += 1) {
        frameArbiter.beginFrame(performance.now(), 1000 / 60);
        const d = s.frame(new THREE.Vector3(0, 0, 0), turned);
        expect(d.staticBy.missed).toBe(0);
        expect(d.staticTotal).toBe(afterSlice.staticTotal);
      }
    } finally {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    }
  });
});

/** A stage at 60 Hz whose map is drawn once: each `next` is a frame, answering how many of the four slices it drew and how many maps are done since. */
function sliced(casters: THREE.Mesh[] = [staticBox(new THREE.Vector3(0, 0, 0))]) {
  const s = stageNode({ withCasters: casters });
  const priv = shadowInside<{ lastPlacement: { direction: THREE.Vector3 }; staticNode: { shadowMap: RenderTarget; spareTarget: RenderTarget | null; drawnWith: { has(o: THREE.Object3D): boolean } }; underlay: { source: { value: THREE.DepthTexture } } }>(s.node);
  frameArbiter.setInterval(1000 / 60);
  const run = (point: THREE.Vector3, dir: THREE.Vector3): number => {
    frameArbiter.beginFrame(performance.now(), 1000 / 60);
    const own = new Set<unknown>([priv.staticNode.shadowMap, priv.staticNode.spareTarget]);
    s.frame(point, dir);
    own.add(priv.staticNode.spareTarget);
    return s.renders.filter((r) => own.has(r.target)).length;
  };
  run(new THREE.Vector3(), SUN);
  const first = s.node.diagnostics();
  return {
    node: s.node,
    next: (point: THREE.Vector3, dir: THREE.Vector3) => ({ slices: run(point, dir), done: s.node.diagnostics().staticTotal - first.staticTotal }),
    by: () => s.node.diagnostics().staticBy,
    dynamic: () => s.node.diagnostics().dynamicTotal - first.dynamicTotal,
    drawnAlong: () => priv.lastPlacement.direction,
    /** The static map receivers' own is drawn over, and whether it holds `o`. */
    map: () => priv.staticNode.shadowMap,
    read: () => priv.underlay.source.value,
    holds: (o: THREE.Object3D) => priv.staticNode.drawnWith.has(o),
    end(): void {
      frameArbiter.endFrame();
      frameArbiter.setInterval(null);
      s.dispose();
    },
  };
}
const HERE = new THREE.Vector3();
const sunAt = (degrees: number): THREE.Vector3 => SUN.clone().applyAxisAngle(new THREE.Vector3(0, 0, 1), THREE.MathUtils.degToRad(degrees)).normalize();

describe('a static map drawn in slices is finished where it was begun', () => {
  it('under a sun that steps every frame: a map every four frames, never more than two redraws behind it', () => {
    const s = sliced();
    try {
      const perFrame = 0.3;
      let done = 0;
      let behind = 0;
      for (let i = 1; i <= 48; i += 1) {
        const dir = sunAt(i * perFrame);
        const f = s.next(HERE, dir);
        expect(f.slices).toBe(1);
        done = f.done;
        if (done > 0) behind = Math.max(behind, THREE.MathUtils.radToDeg(s.drawnAlong().angleTo(dir)));
      }
      expect(done).toBe(12);
      expect(behind).toBeLessThan(8 * perFrame);
    } finally {
      s.end();
    }
  });

  it('a step of the view while the slices are drawn waits for them, and is drawn next as a shift', () => {
    const s = sliced();
    try {
      const turned = sunAt(1);
      const { x } = lightAxes(turned);
      const stepped = x.clone().multiplyScalar(5);
      expect(s.next(HERE, turned)).toEqual({ slices: 1, done: 0 });
      expect(s.next(stepped, turned)).toEqual({ slices: 1, done: 0 });
      expect(s.next(stepped, turned)).toEqual({ slices: 1, done: 0 });
      expect(s.next(stepped, turned)).toEqual({ slices: 1, done: 1 });
      expect(s.next(stepped, turned).done).toBe(2);
      expect(s.by().shift).toBe(1);
      expect(s.next(stepped, turned)).toEqual({ slices: 0, done: 2 });
    } finally {
      s.end();
    }
  });

  it('a jump that leaves the map behind begins it again at once, at the new place', () => {
    const s = sliced();
    try {
      const turned = sunAt(1);
      const there = new THREE.Vector3(200, 0, -120);
      s.next(HERE, turned);
      s.next(HERE, turned);
      for (let i = 0; i < 3; i += 1) expect(s.next(there, turned)).toEqual({ slices: 1, done: 0 });
      expect(s.next(there, turned)).toEqual({ slices: 1, done: 1 });
      expect(s.next(there, turned)).toEqual({ slices: 0, done: 1 });
    } finally {
      s.end();
    }
  });

  it('settings changed while the slices are drawn begin it again: the ones before hold other casters', () => {
    const s = sliced();
    try {
      const turned = sunAt(1);
      s.next(HERE, turned);
      s.next(HERE, turned);
      s.node.invalidate();
      for (let i = 0; i < 3; i += 1) expect(s.next(HERE, turned)).toEqual({ slices: 1, done: 0 });
      expect(s.next(HERE, turned)).toEqual({ slices: 1, done: 1 });
      expect(s.next(HERE, turned)).toEqual({ slices: 0, done: 1 });
    } finally {
      s.end();
    }
  });
});

describe('the light becomes another', () => {
  const other = sunAt(70);

  it('one that jumped has its static map drawn beside the shown one, a slice a frame, and both maps change in one frame', () => {
    const s = sliced();
    try {
      const was = s.map();
      for (let i = 1; i <= 4; i += 1) {
        expect(s.node.takes(PARAMS, other, true, false), 'not there yet').toBe(false);
        expect(s.node.changing).toBe(true);
        // The light goes on shining as it did, and what moves in its shadows is drawn.
        expect(s.next(HERE, SUN)).toEqual({ slices: 1, done: 0 });
        expect(s.dynamic()).toBe(i);
        expect(s.map()).toBe(was);
        expect(s.read()).toBe(was.depthTexture);
        expect(s.drawnAlong().angleTo(SUN)).toBeLessThan(1e-6);
      }
      expect(s.node.takes(PARAMS, other, true, false)).toBe(true);
      expect(s.node.changing).toBe(false);
      expect(s.map()).not.toBe(was);
      expect(s.drawnAlong().angleTo(other)).toBeLessThan(1e-6);
      // Drawn already: the frame that shows it draws the moving casters alone, and so does the next.
      expect(s.next(HERE, other)).toEqual({ slices: 0, done: 1 });
      expect(s.read()).toBe(s.map().depthTexture);
      expect(s.node.takes(PARAMS, other, true, false)).toBe(true);
      expect(s.next(HERE, other)).toEqual({ slices: 0, done: 1 });
    } finally {
      s.end();
    }
  });

  it('one that moves with the time of day is taken every frame', () => {
    const s = sliced();
    try {
      for (let i = 1; i <= 12; i += 1) {
        expect(s.node.takes(PARAMS, sunAt(i * 0.6), true, false)).toBe(true);
        expect(s.next(HERE, sunAt(i * 0.6)).slices).toBe(1);
      }
    } finally {
      s.end();
    }
  });

  it('one that jumps on every frame steps with its shadows: each map is finished as it was begun', () => {
    const s = sliced();
    const dir = new THREE.Vector3();
    try {
      let shown = SUN;
      const steps: number[] = [];
      for (let i = 1; i <= 20; i += 1) {
        if (s.node.takes(PARAMS, dir.copy(sunAt(-10 * i)), true, false)) {
          shown = dir.clone();
          steps.push(Math.round(THREE.MathUtils.radToDeg(SUN.angleTo(shown))));
          expect(s.drawnAlong().angleTo(shown)).toBeLessThan(1e-6);
        }
        expect(s.next(HERE, shown).slices).toBeLessThanOrEqual(1);
      }
      expect(s.next(HERE, shown).done).toBe(steps.length);
      // A map is asked for in one frame and shown in the fifth after it; the next one is begun in the frame after that.
      expect(steps).toHaveLength(4);
      expect(steps[1]! - steps[0]!).toBeGreaterThan(20);
    } finally {
      s.end();
    }
  });

  it('maps of another size wait the same way', () => {
    const s = sliced();
    const big = { ...PARAMS, mapSize: 128 };
    try {
      const side = s.map().width;
      for (let i = 0; i < 4; i += 1) {
        expect(s.node.takes(big, SUN, true, false)).toBe(false);
        expect(s.next(HERE, SUN)).toEqual({ slices: 1, done: 0 });
        expect([s.map().width, s.node.mapSize]).toEqual([side, 64]);
      }
      expect(s.node.takes(big, SUN, true, false)).toBe(true);
      expect(s.next(HERE, SUN)).toEqual({ slices: 0, done: 1 });
      expect([s.map().width, s.node.mapSize]).toEqual([staticShadowSize(big).mapSize, 128]);
    } finally {
      s.end();
    }
  });

  it('one that goes back before the other map is there keeps the map it has', () => {
    const s = sliced();
    try {
      const was = s.map();
      for (let i = 0; i < 2; i += 1) {
        s.node.takes(PARAMS, other, true, false);
        s.next(HERE, SUN);
      }
      expect(s.node.takes(PARAMS, SUN, true, false)).toBe(true);
      expect(s.node.changing).toBe(false);
      expect(s.map()).toBe(was);
      expect(s.drawnAlong().angleTo(SUN)).toBeLessThan(1e-6);
    } finally {
      s.end();
    }
  });

  it('one whose shadows other layers cast has those casters in its map, and the shown one keeps its own', () => {
    const everywhere = staticBox(new THREE.Vector3(0, 0, 0));
    const first = staticBox(new THREE.Vector3(2, 0, 0));
    applyObjectLightLayers(first, 1);
    const s = sliced([everywhere, first]);
    const second = { ...PARAMS, casters: 2 };
    try {
      expect([s.holds(everywhere), s.holds(first)]).toEqual([true, true]);
      for (let i = 0; i < 4; i += 1) {
        expect(s.node.takes(second, SUN, true, false)).toBe(false);
        s.next(HERE, SUN);
        expect(s.holds(first)).toBe(true);
      }
      expect(s.node.takes(second, SUN, true, false)).toBe(true);
      expect([s.holds(everywhere), s.holds(first)]).toEqual([true, false]);
    } finally {
      s.end();
    }
  });

  it('one that gives no light draws no map; when it gives some again its map is drawn first, in slices', () => {
    const s = sliced();
    try {
      s.node.rest();
      for (let i = 0; i < 3; i += 1) expect(s.next(HERE, SUN)).toEqual({ slices: 0, done: 0 });
      expect(s.dynamic()).toBe(0);
      for (let i = 0; i < 4; i += 1) {
        expect(s.node.takes(PARAMS, SUN, false, false), 'dark until its map is there').toBe(false);
        expect(s.next(HERE, SUN)).toEqual({ slices: 1, done: 0 });
        expect(s.dynamic(), 'nothing in the picture is shaded by it').toBe(0);
      }
      expect(s.node.takes(PARAMS, SUN, false, false)).toBe(true);
      expect(s.next(HERE, SUN)).toEqual({ slices: 0, done: 1 });
      expect(s.dynamic()).toBe(1);
    } finally {
      s.end();
    }
  });

  it('where nothing waits for it (`atOnce`), the next frame draws both maps whole', () => {
    const s = sliced();
    try {
      s.node.rest();
      s.next(HERE, SUN);
      expect(s.node.takes(PARAMS, other, false, true)).toBe(true);
      expect(s.next(HERE, other)).toEqual({ slices: 1, done: 1 });
      expect(s.dynamic()).toBe(1);
      expect(s.drawnAlong().angleTo(other)).toBeLessThan(1e-6);
    } finally {
      s.end();
    }
  });
});
