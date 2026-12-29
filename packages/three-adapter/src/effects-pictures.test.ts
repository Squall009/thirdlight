/**
 * One frame's effects drawn in several pictures (a split screen): what is done once for all of them, what each has of
 * its own, and that a picture gets no draw of what it does not see.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';

import { camera, fx, play, stubRenderer } from './effects-fixture';
import { GpuEffectBatch, GpuEffectBatches } from './effects-gpu-batch';
import { createEffectsPlayer, type EffectDefLike, type EffectsPlayer } from './effects-player';
import { seesAsView } from './view-hidden';

const RATE = [{ type: 'spawn.rate', data: { rate: 600 } }];
const STREWN = [{ type: 'init.position.box', data: { size: [8, 8, 8] } }, { type: 'init.lifetime', data: { min: 9, max: 9 } }];
const small = (def: EffectDefLike): EffectDefLike => ({ ...def, bounds: { center: [0, 0, 0], size: [8, 8, 8] } });
const SMOKE = small(fx('smoke', { spawn: RATE, initialize: STREWN, output: [{ type: 'output.billboard', data: { blend: 'alpha' } }] }, { loop: true, maxParticles: 48 }));
const SPARKS = small(fx('sparks', { spawn: RATE, initialize: STREWN, output: [{ type: 'output.billboard', data: { blend: 'additive' } }] }, { loop: true, maxParticles: 48 }));
const TRAIL = small(fx('trail', { spawn: RATE, initialize: STREWN, output: [{ type: 'output.ribbon', data: { mode: 'ribbon', width: 2 } }] }, { loop: true, maxParticles: 16 }));

/** Picture number `n`, seen from `z` (m) toward the origin. */
function pictureFrom(n: number, z: number): THREE.PerspectiveCamera {
  const c = camera();
  c.position.set(0, 0, z);
  c.lookAt(0, 0, 0);
  seesAsView(c, n);
  return c;
}

/** `defs`, each playing at the origin on `api`, stepped once for these pictures. */
function playing(defs: readonly EffectDefLike[], api: 'webgpu' | 'webgl2', cameras: readonly THREE.Camera[]) {
  const scene = new THREE.Scene();
  const { r, computes } = stubRenderer();
  const player: EffectsPlayer = createEffectsPlayer({ scene, defs, loadTexture: async () => null });
  player.setRenderer(r, api);
  defs.forEach((d, i) => player.request(play(d.effectId, i + 1), () => undefined));
  const frame = (cams = cameras): number[] => {
    computes.length = 0;
    player.update(1 / 30, cams);
    return passes();
  };
  /** The passes of each compute call since the frame began. */
  const passes = (): number[] => computes.map((c) => (Array.isArray(c.node) ? c.node.length : 1));
  do frame();
  while (player.diagnostics().waiting > 0);
  /** A play's first drawn mesh. */
  const meshOf = (id: string): THREE.Mesh => {
    let found: THREE.Mesh | undefined;
    scene.getObjectByName(`effect ${id}`)!.traverse((o) => void (found ??= (o as THREE.Mesh).isMesh ? (o as THREE.Mesh) : undefined));
    return found!;
  };
  return { player, frame, passes, meshOf };
}

/** The eyes the particles were sorted for, in turn. */
function sortedFor(): number[] {
  const eyes: number[] = [];
  const real = GpuEffectBatches.prototype.flushDraw;
  vi.spyOn(GpuEffectBatches.prototype, 'flushDraw').mockImplementation(function (this: GpuEffectBatches, renderer, eye) {
    real.call(this, renderer, eye);
    if (sorts > 0) eyes.push((this.eye.value as THREE.BufferAttribute).getZ(0));
    sorts = 0;
  });
  let sorts = 0;
  const passes = GpuEffectBatch.prototype.sortPasses;
  vi.spyOn(GpuEffectBatch.prototype, 'sortPasses').mockImplementation(function (this: GpuEffectBatch) {
    sorts += 1;
    return passes.call(this);
  });
  return eyes;
}

afterEach(() => vi.restoreAllMocks());

describe('effects in several pictures of one frame', () => {
  it('are drawn once in each, both sides together', () => {
    const p = playing([SMOKE, SPARKS, TRAIL], 'webgl2', [pictureFrom(0, 20)]);
    for (const id of ['smoke', 'sparks', 'trail']) {
      const { transparent, side, forceSinglePass } = p.meshOf(id).material as THREE.Material;
      // (three draws what is seen through and two-sided twice, unless it is held to one pass.)
      expect({ transparent, side, forceSinglePass }).toEqual({ transparent: true, side: THREE.DoubleSide, forceSinglePass: true });
    }
  });

  it('move once; those that blend are sorted for each picture just before it is drawn, the others as they lie', () => {
    const [first, second] = [pictureFrom(0, 20), pictureFrom(1, -20)];
    const p = playing([SMOKE, SPARKS], 'webgpu', [first, second]);
    const eyes = sortedFor();
    // The step of both effects in one call, in two passes they share (one moves, one gives birth).
    expect(p.frame()).toEqual([2]);
    expect(eyes).toEqual([]);
    p.player.enter(second);
    p.player.enter(first);
    expect(eyes).toEqual([-20, 20]);
    // The sort is one pass.
    expect(p.passes()).toEqual([2, 1, 1]);
    p.player.dispose();
  });

  it('of one picture are sorted with the frame', () => {
    const first = pictureFrom(0, 20);
    const p = playing([SMOKE, SPARKS], 'webgpu', [first]);
    const eyes = sortedFor();
    expect(p.frame()).toEqual([2, 1]);
    p.player.enter(first);
    expect(p.passes()).toEqual([2, 1]);
    expect(eyes).toEqual([20]);
    // The second picture goes: the first is told as one that is alone again.
    p.frame([first, pictureFrom(1, -20)]);
    expect(p.frame([first])).toEqual([2, 1]);
    p.player.dispose();
  });

  it('are left out of the pictures that do not see them, and neither sorted nor filled in for those', () => {
    const [first, away] = [pictureFrom(0, 20), pictureFrom(1, -20)];
    away.lookAt(0, 0, -900);
    for (const api of ['webgpu', 'webgl2'] as const) {
      const p = playing([SMOKE], api, [first, away]);
      const mesh = p.meshOf('smoke');
      const shownIn = (c: THREE.Camera): boolean => mesh.visible && c.layers.test(mesh.layers);
      expect([shownIn(first), shownIn(away)]).toEqual([true, false]);
      p.frame();
      // (On the graphics card there is nothing to fill in.)
      const version = (): number | undefined => (mesh.geometry.getAttribute('fxPosAge') as THREE.BufferAttribute | undefined)?.version;
      const filled = version();
      expect(filled === undefined).toBe(api === 'webgpu');
      const before = p.passes().length;
      p.player.enter(away);
      expect(p.passes()).toHaveLength(before);
      expect(version()).toBe(filled);
      // It turns round: both see it. Then nobody does.
      away.lookAt(0, 0, 0);
      p.frame();
      expect([shownIn(first), shownIn(away)]).toEqual([true, true]);
      away.lookAt(0, 0, -900);
      p.frame([away]);
      expect(mesh.visible).toBe(false);
      p.player.dispose();
    }
  });

  it('simulated on the page: the blending ones are filled in farthest first for each picture, the others once', () => {
    const [first, second] = [pictureFrom(0, 20), pictureFrom(1, -20)];
    const p = playing([SMOKE, SPARKS], 'webgl2', [first, second]);
    p.frame();
    const at = (id: string): THREE.BufferAttribute => p.meshOf(id).geometry.getAttribute('fxPosAge') as THREE.BufferAttribute;
    const sparks = at('sparks').version;
    const orders = [second, first].map((c) => {
      p.player.enter(c);
      const a = at('smoke');
      const n = (p.meshOf('smoke').geometry as THREE.InstancedBufferGeometry).instanceCount;
      expect(n).toBeGreaterThan(20);
      const far = Array.from({ length: n }, (_, i) => Math.hypot(a.getX(i) - c.position.x, a.getY(i) - c.position.y, a.getZ(i) - c.position.z));
      for (let i = 1; i < n; i += 1) expect(far[i]!).toBeLessThanOrEqual(far[i - 1]! + 1e-4);
      return Array.from({ length: n }, (_, i) => a.getZ(i));
    });
    expect(orders[0]).not.toEqual(orders[1]);
    expect(at('sparks').version).toBe(sparks);
    p.player.dispose();
  });

  it('a strip is laid once for all: its line, which way it goes and how wide it is, whoever looks', () => {
    const [first, second] = [pictureFrom(0, 20), pictureFrom(1, -20)];
    const p = playing([TRAIL], 'webgpu', [first, second]);
    for (let i = 0; i < 3; i += 1) p.frame();
    const { geometry } = p.meshOf('trail');
    const [line, side] = [geometry.getAttribute('position') as THREE.BufferAttribute, geometry.getAttribute('stripSide') as THREE.BufferAttribute];
    const points = geometry.drawRange.count / 6 + 1;
    expect(points).toBeGreaterThan(8);
    const at = (a: THREE.BufferAttribute, v: number): THREE.Vector3 => new THREE.Vector3(a.getX(v), a.getY(v), a.getZ(v));
    for (let k = 0; k < points; k += 1) {
      // Two vertices a point of the line, one to each side of it (half of the particle's size of 1 m, twice as wide).
      expect(at(line, 2 * k)).toEqual(at(line, 2 * k + 1));
      expect([side.getW(2 * k), side.getW(2 * k + 1)]).toEqual([side.getW(0), -side.getW(0)]);
      const along = at(line, 2 * Math.min(k + 1, points - 1)).sub(at(line, 2 * Math.max(k - 1, 0)));
      expect(at(side, 2 * k).distanceTo(along)).toBeLessThan(1e-4);
    }
    expect(side.getW(0)).toBeGreaterThan(0);
    const { version } = line;
    p.player.enter(second);
    p.player.enter(first);
    expect(line.version).toBe(version);
    p.player.dispose();
  });
});
