/**
 * The effect player's plumbing (no GPU: the CPU executor draws
 * into node materials; the WebGPU executor's passes are recorded by a stub
 * renderer) — executor choice per backend and per effect, caps, pooling,
 * requests (plays, stops, component signals), diagnostics. Neutral fixtures.
 */
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three/webgpu';

import { compileEffect, EffectInstance } from '@thirdlight/effects';

import { buildPacerOf } from './build-pacer';
import { EffectLights } from './effect-lights';
import { createEffectsPlayer, EFFECT_CAPS, type EffectDefLike } from './effects-player';
import { EFFECT_PLAY_BUILDS_PER_FRAME } from './effects-start-budget';
import { cpuSystemReason, cpuSystemReasons, cpuSystemsOf, gpuUnsupportedReason } from './effects-gpu';
import { batchOptionsKey, GPU_BATCH_PARTICLES, GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';

type Block = { type: string; data?: Record<string, unknown> };
function graph(chains: Partial<Record<'spawn' | 'initialize' | 'update' | 'output', Block[]>>): EffectDefLike['systems'][number]['graph'] {
  const nodes: { id: string; type: string; position: [number, number]; data?: Record<string, unknown> }[] = ['spawn', 'initialize', 'update', 'output'].map((c) => ({ id: c, type: c, position: [0, 0] }));
  const edges: { id: string; from: { node: string; port: string }; to: { node: string; port: string } }[] = [];
  let n = 0;
  for (const [ctx, blocks] of Object.entries(chains)) {
    let prev = ctx;
    for (const b of blocks ?? []) {
      const id = `b${n++}`;
      nodes.push({ id, type: b.type, position: [0, 0], ...(b.data !== undefined ? { data: b.data } : {}) });
      edges.push({ id: `e${edges.length}`, from: { node: prev, port: 'then' }, to: { node: id, port: 'in' } });
      prev = id;
    }
  }
  return { nodes, edges } as never;
}
const fx = (effectId: string, chains: Parameters<typeof graph>[0], o: { loop?: boolean; maxParticles?: number } = {}): EffectDefLike => ({
  effectId,
  name: effectId,
  duration: 1,
  loop: o.loop ?? false,
  seed: 1,
  bounds: { center: [0, 0, 0], size: [100, 100, 100] },
  systems: [{ systemId: 's', name: 'S', maxParticles: o.maxParticles ?? 100, space: 'world', graph: graph(chains) }],
});
const BURST = fx('burst', { spawn: [{ type: 'spawn.burst', data: { count: 50 } }], initialize: [{ type: 'init.lifetime', data: { min: 0.2, max: 0.2 } }], output: [{ type: 'output.billboard' }] });
const FOUNTAIN = fx('fountain', { spawn: [{ type: 'spawn.rate', data: { rate: 60 } }], output: [{ type: 'output.billboard', data: { blend: 'additive' } }] }, { loop: true });
const BIG = fx('big', { spawn: [{ type: 'spawn.rate', data: { rate: 1 } }], output: [{ type: 'output.billboard' }] }, { loop: true, maxParticles: 100_000 });
/** Flames on the GPU and a light system beside them (two systems). */
const FIRE: EffectDefLike = {
  ...fx('fire', {}, { loop: true }),
  systems: [
    { systemId: 'flames', name: 'Flames', maxParticles: 1000, space: 'world', graph: graph({ spawn: [{ type: 'spawn.rate', data: { rate: 30 } }], output: [{ type: 'output.billboard', data: { blend: 'additive' } }] }) },
    { systemId: 'light', name: 'Light', maxParticles: 8_000, space: 'world', graph: graph({ spawn: [{ type: 'spawn.rate', data: { rate: 10 } }], initialize: [{ type: 'init.lifetime', data: { min: 2, max: 2 } }, { type: 'init.velocity', data: { min: [-1, 0, -1], max: [1, 2, 1] } }], output: [{ type: 'output.light', data: { maxLights: 2 } }] }) },
  ],
};
const LIGHT_ONLY: EffectDefLike = { ...FIRE, effectId: 'light-only', systems: [FIRE.systems[1]!] };
const TRAIL = fx('trail', { spawn: [{ type: 'spawn.rate', data: { rate: 10 } }], output: [{ type: 'output.ribbon' }] }, { loop: true });

/** A stub renderer: WebGL coordinates; records compute passes (the WebGPU executor's). */
function stubRenderer(): { r: THREE.WebGPURenderer; computes: { node: unknown; count: number | null }[] } {
  const computes: { node: unknown; count: number | null }[] = [];
  const r = {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    compute: (node: unknown, count: number | null = null) => void computes.push({ node, count }),
    getArrayBufferAsync: async () => new Int32Array([0]).buffer,
  } as unknown as THREE.WebGPURenderer;
  return { r, computes };
}
const camera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  c.position.set(0, 0, 20);
  c.lookAt(0, 0, 0);
  return c;
};
const play = (effectId: string, handle: number, position: [number, number, number] = [0, 0, 0]) => ({ op: 'play' as const, effectId, handle, entityId: null, position, params: null, source: 'script' });

describe('effect player (CPU executor on WebGL 2)', () => {
  it('adds the light pool as one object before the first frame; lights rise past sixteen with no three.js light added', () => {
    const GLOW = fx('glow', { spawn: [{ type: 'spawn.rate', data: { rate: 30 } }], initialize: [{ type: 'init.lifetime', data: { min: 5, max: 5 } }], output: [{ type: 'output.light', data: { maxLights: 1 } }] }, { loop: true });
    const lightsOf = (scene: THREE.Scene): THREE.Light[] => scene.children.filter((o): o is THREE.Light => (o as THREE.Light).isLight === true);
    const poolOf = (scene: THREE.Scene): EffectLights | undefined => scene.children.find((o): o is EffectLights => o instanceof EffectLights);
    // A game without light-emitting effects carries no pool.
    const plain = new THREE.Scene();
    createEffectsPlayer({ scene: plain, defs: [FOUNTAIN], loadTexture: async () => null });
    expect(lightsOf(plain)).toHaveLength(0);
    expect(poolOf(plain)).toBeUndefined();
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [FOUNTAIN, GLOW], loadTexture: async () => null });
    const reserved = poolOf(scene);
    expect(reserved).toBeDefined();
    expect(poolOf(scene)?.count).toBe(0);
    const { r } = stubRenderer();
    p.setRenderer(r, 'webgl2');
    const cam = camera();
    // Past the sixteen slots the pool once had: no count caps the effects' lights (the light clusters' budget is memory).
    const plays = 24;
    for (let k = 1; k <= plays; k++) {
      p.request(play('glow', k, [k - 9, 0, 0]), () => undefined);
      for (let f = 0; f < 3; f++) p.update(1 / 30, cam);
      expect(lightsOf(scene)).toHaveLength(0);
      expect(scene.children.filter((o) => o instanceof EffectLights)).toEqual([reserved]);
      expect(p.diagnostics().lights).toBe(k);
      // Only the slots in use are listed.
      expect(poolOf(scene)?.count).toBe(k);
    }
    expect(p.diagnostics().lightPool).toBe(plays);
    expect(poolOf(scene)!.slots.filter((l) => l.intensity > 0)).toHaveLength(plays);
    // An effect that gains a light output in an edit reserves the pool then, once.
    const later = new THREE.Scene();
    const q = createEffectsPlayer({ scene: later, defs: [FOUNTAIN], loadTexture: async () => null });
    q.setDefs([FOUNTAIN, GLOW]);
    q.setDefs([GLOW]);
    expect(later.children.filter((o) => o instanceof EffectLights)).toHaveLength(1);
    p.dispose();
    expect(poolOf(scene)).toBeUndefined();
  });

  it('plays requests on the CPU executor, reports caps and unknown effects, stops by handle', () => {
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [BURST, FOUNTAIN], loadTexture: async () => null });
    const { r } = stubRenderer();
    p.setRenderer(r, 'webgl2');
    p.request(play('fountain', 1), () => undefined);
    p.request(play('nope', 2), () => undefined);
    const cam = camera();
    for (let k = 0; k < 30; k++) p.update(1 / 30, cam);
    let d = p.diagnostics();
    expect(d.executor).toBe('cpu');
    expect(d.caps).toEqual({ ...EFFECT_CAPS.cpu, sortLimit: null });
    expect(d.playing).toBe(1);
    expect(d.particles).toBe(60);
    expect(d.unknownEffects).toEqual(['nope']);
    expect(d.instances).toEqual([{ effectId: 'fountain', executor: 'cpu', particles: 60, systems: [{ systemId: 's', executor: 'cpu' }] }]);
    // Drawn: one billboard mesh, 60 instances.
    const mesh = scene.getObjectByName('effect fountain')!.children[0] as THREE.Mesh;
    expect((mesh.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(60);
    // Stop: spawning ends, the particles finish (1 s lifetime), the play ends.
    p.request({ op: 'stop', effectId: '', handle: 1, entityId: null, position: [0, 0, 0], params: null, source: 'script' }, () => undefined);
    for (let k = 0; k < 45; k++) p.update(1 / 30, cam);
    d = p.diagnostics();
    expect(d.playing).toBe(0);
    p.dispose();
  });

  it('a run restart stops every script play and forgets its handle: the new run\'s handle 1 is its own', () => {
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [FOUNTAIN], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgl2');
    const cam = camera();
    p.request(play('fountain', 1), () => undefined);
    for (let k = 0; k < 10; k++) p.update(1 / 30, cam);
    // The restart's stop: no handle, no entity.
    p.request({ op: 'stop', effectId: '', handle: 0, entityId: null, position: [0, 0, 0], params: null, source: 'script' }, () => undefined);
    for (let k = 0; k < 45; k++) p.update(1 / 30, cam);
    expect(p.diagnostics().playing).toBe(0);
    // The new run's handle 1 is a play of its own: stopping it ends it.
    p.request(play('fountain', 1), () => undefined);
    p.update(1 / 30, cam);
    expect(p.diagnostics().playing).toBe(1);
    p.request({ op: 'stop', effectId: '', handle: 1, entityId: null, position: [0, 0, 0], params: null, source: 'script' }, () => undefined);
    for (let k = 0; k < 45; k++) p.update(1 / 30, cam);
    expect(p.diagnostics().playing).toBe(0);
    p.dispose();
  });

  it('tells which of the scripts\' plays go on until they are stopped, as the requests that start them again where they are now', () => {
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [BURST, FOUNTAIN], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgl2');
    const cam = camera();
    const lamp = new THREE.Object3D();
    const inEffect = { ...play('fountain', 2), entityId: 'lamp', position: [0, 1, 0] as [number, number, number], params: { count: 3 } };
    p.request({ ...play('fountain', 1), position: [4, 0, 2] }, () => undefined);
    p.request(inEffect, () => lamp);
    p.request(play('burst', 3), () => undefined);
    p.request(play('fountain', 4), () => undefined);
    p.update(1 / 30, cam);
    p.request({ op: 'stop', effectId: '', handle: 4, entityId: null, position: [0, 0, 0], params: null, source: 'script' }, () => undefined);
    // The one-shot plays to its end by itself, the stopped one runs out.
    expect(p.asked()).toEqual([{ ...play('fountain', 1), position: [4, 0, 2] }, inEffect]);
    p.request({ op: 'set', effectId: 'fountain', handle: 1, entityId: null, position: [0, 0, 0], params: { count: 9 }, source: 'script' }, () => undefined);
    expect(p.asked()![0]!.params).toEqual({ count: 9 });
    // Objects' own effects: only what a signal changed is told (one hidden for now goes on).
    const other = createEffectsPlayer({ scene: new THREE.Scene(), defs: [BURST, FOUNTAIN], loadTexture: async () => null });
    other.setRenderer(stubRenderer().r, 'webgl2');
    const signal = (op: 'play' | 'stop', entityId: string) => ({ op, effectId: op === 'play' ? 'fountain' : '', handle: 0, entityId, position: [0, 0, 0], params: null, source: 'component' });
    for (const q of [p, other]) {
      q.attach('burns', new THREE.Object3D(), { effectId: 'fountain' }, true);
      q.attach('put-out', new THREE.Object3D(), { effectId: 'fountain' }, true);
      q.attach('away', new THREE.Object3D(), { effectId: 'fountain' }, true);
      q.attach('lit', new THREE.Object3D(), { effectId: 'fountain', playOnStart: false }, false);
      q.attach('dark', new THREE.Object3D(), { effectId: 'fountain', playOnStart: false }, false);
      q.update(1 / 30, cam);
    }
    p.request(signal('stop', 'put-out'), () => undefined);
    p.request(signal('play', 'lit'), () => undefined);
    p.setAttachedActive('away', false);
    p.update(1 / 30, cam);
    const asked = p.asked()!;
    expect(asked.slice(2).map((r) => [r.op, r.entityId, r.source]).sort()).toEqual([['play', 'lit', 'component'], ['stop', 'put-out', 'component']]);
    // Another picture's player that begins with them shows the same.
    for (const req of asked) other.request(req, () => lamp);
    other.update(1 / 30, cam);
    expect(other.asked()!.map((r) => JSON.stringify(r)).sort()).toEqual(asked.map((r) => JSON.stringify(r)).sort());
    p.dispose();
    other.dispose();
  });

  it('pools a finished one-shot and reuses it for the next play of that effect', () => {
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [BURST], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgl2');
    const cam = camera();
    p.request(play('burst', 1), () => undefined);
    p.update(1 / 30, cam);
    const first = scene.getObjectByName('effect burst');
    expect(p.diagnostics().particles).toBe(50);
    // The one-shot ends after its 1 s cycle (its particles died at 0.2 s).
    for (let k = 0; k < 35; k++) p.update(1 / 30, cam);
    expect(p.diagnostics().playing).toBe(0);
    expect(scene.getObjectByName('effect burst')).toBeUndefined();
    p.request(play('burst', 2), () => undefined);
    p.update(1 / 30, cam);
    expect(scene.getObjectByName('effect burst')).toBe(first);
    expect(p.diagnostics().particles).toBe(50);
    p.dispose();
  });

  it('a script\'s set changes its own running play\'s parameters (the next loop reads them), not another play of the effect', () => {
    // A looping burst whose count is the public parameter "count".
    const g = graph({ spawn: [{ type: 'spawn.burst', data: { count: 1 } }], initialize: [{ type: 'init.lifetime', data: { min: 0.2, max: 0.2 } }], output: [{ type: 'output.billboard' }] }) as unknown as { nodes: { id: string; type: string; position: [number, number]; data?: Record<string, unknown> }[]; edges: { id: string; from: { node: string; port: string }; to: { node: string; port: string } }[] };
    g.nodes.push({ id: 'n', type: 'value.parameter', position: [0, 0], data: { key: 'count' } });
    g.edges.push({ id: 'pw', from: { node: 'n', port: 'value' }, to: { node: 'b0', port: 'count' } });
    const PULSE: EffectDefLike = { ...fx('pulse', {}, { loop: true }), parameters: [{ key: 'count', type: 'float', default: 5 }], systems: [{ systemId: 's', name: 'S', maxParticles: 100, space: 'world', graph: g as never }] } as EffectDefLike;
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [PULSE], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgl2');
    const cam = camera();
    p.request(play('pulse', 1), () => undefined);
    p.request(play('pulse', 2, [5, 0, 0]), () => undefined);
    p.update(1 / 30, cam);
    expect(p.diagnostics().particles).toBe(10);
    p.request({ op: 'set', effectId: 'pulse', handle: 1, entityId: null, position: [0, 0, 0], params: { count: 20 }, source: 'script' }, () => undefined);
    // The next cycle (1 s): play 1 bursts 20, play 2 still 5.
    for (let k = 0; k < 30; k++) p.update(1 / 30, cam);
    const d = p.diagnostics();
    expect(d.playing).toBe(2);
    expect(d.particles).toBe(25);
    p.dispose();
  });

  it('a GPU play\'s set rewrites its slot\'s parameter row (what the passes read at the next dispatch)', () => {
    const PARAM: EffectDefLike = { ...FOUNTAIN, effectId: 'param', parameters: [{ key: 'size', type: 'float', default: 1 }, { key: 'tint', type: 'color', default: '#000000' }] } as EffectDefLike;
    const gpu = new GpuEffectExecutor(PARAM as never, { capacityLimit: 1000, sortedSystems: new Set() });
    const t = (gpu as unknown as { batch: { table: { floats: Float32Array; layout: { rows: number; params: Map<string, { row: number }> } } }; slot: number });
    const at = (key: string): number => (t.slot * t.batch.table.layout.rows + t.batch.table.layout.params.get(key)!.row) * 4;
    expect(t.batch.table.floats[at('size')]).toBe(1);
    expect(gpu.setParameters({ size: 3 })).toBe(1);
    expect(t.batch.table.floats[at('size')]).toBe(3);
    expect(gpu.planner.parameter('size')).toEqual([3]);
    expect(t.batch.table.floats[at('tint')]).toBe(0);
    gpu.dispose();
  });

  it('particles that flee keep away from what moves about the scene; it is asked for only when some do', () => {
    const still = { spawn: [{ type: 'spawn.burst', data: { count: 1 } }], initialize: [{ type: 'init.lifetime', data: { hold: true } }], output: [{ type: 'output.billboard' }] };
    const SHY = fx('shy', { ...still, update: [{ type: 'update.flee', data: { radius: 5, strength: 30 } }] }, { loop: true, maxParticles: 1 });
    const CALM = fx('calm', still, { loop: true, maxParticles: 1 });
    for (const api of ['webgl2', 'webgpu'] as const) {
      const scene = new THREE.Scene();
      const p = createEffectsPlayer({ scene, defs: [SHY, CALM], loadTexture: async () => null });
      p.setRenderer(stubRenderer().r, api);
      const cam = camera();
      let asked = 0;
      const movers = (): { position: [number, number, number]; radius: number }[] => {
        asked += 1;
        return [{ position: [2, 0, 0], radius: 1 }];
      };
      p.request(play('calm', 1), () => undefined);
      for (let k = 0; k < 3; k++) p.update(1 / 30, cam, 0, movers);
      expect(asked).toBe(0);
      p.request(play('shy', 2), () => undefined);
      for (let k = 0; k < 15; k++) p.update(1 / 30, cam, 0, movers);
      expect(asked).toBeGreaterThan(0);
      if (api === 'webgl2') {
        // Drawn where it fled to: away from the one on its right.
        const mesh = scene.getObjectByName('effect shy')!.children[0] as THREE.Mesh;
        expect(mesh.geometry.getAttribute('fxPosAge').getX(0)).toBeLessThan(-0.5);
      }
      p.dispose();
    }
  });

  it('refuses plays past the total particle cap (capacities are capped per system first)', () => {
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [BIG], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgl2');
    const per = EFFECT_CAPS.cpu.particlesPerSystem;
    const fit = Math.floor(EFFECT_CAPS.cpu.particlesTotal / per);
    for (let k = 0; k <= fit; k++) p.request(play('big', k + 1), () => undefined);
    // Started over a few frames (the build budget).
    for (let f = 0; f <= fit; f++) p.update(1 / 30, camera());
    const d = p.diagnostics();
    expect(d.playing).toBe(fit);
    expect(d.refused).toBe(1);
    p.dispose();
  });

  it('an attached component plays from its object, restarts on its signal and ends with its entity', () => {
    const scene = new THREE.Scene();
    const p = createEffectsPlayer({ scene, defs: [BURST], loadTexture: async () => null });
    const holder = new THREE.Group();
    holder.position.set(5, 0, 0);
    scene.add(holder);
    p.attach('lamp-0001', holder, { effectId: 'burst' }, true);
    expect(p.diagnostics().playing).toBe(0); // no renderer yet
    p.setRenderer(stubRenderer().r, 'webgl2');
    const cam = camera();
    p.update(1 / 30, cam);
    expect(p.diagnostics().particles).toBe(50);
    for (let k = 0; k < 15; k++) p.update(1 / 30, cam);
    // A finished component play stays attached (nothing left) until its signal restarts it.
    expect(p.diagnostics().playing).toBe(1);
    expect(p.diagnostics().particles).toBe(0);
    p.request({ op: 'play', effectId: 'burst', handle: 3, entityId: 'lamp-0001', position: [0, 0, 0], params: null, source: 'component' }, () => holder);
    p.update(1 / 30, cam);
    expect(p.diagnostics().particles).toBe(50);
    p.detach('lamp-0001');
    expect(p.diagnostics().playing).toBe(0);
    p.dispose();
  });
});

describe('effect light pool: layers', () => {
  const glow = (id: string, data: Record<string, unknown>): EffectDefLike =>
    fx(id, { spawn: [{ type: 'spawn.burst', data: { count: 1 } }], initialize: [{ type: 'init.lifetime', data: { min: 5, max: 5 } }], output: [{ type: 'output.light', data: { maxLights: 1, ...data } }] });
  const poolOf = (scene: THREE.Scene): EffectLights => scene.children.find((o): o is EffectLights => o instanceof EffectLights)!;

  it('keeps the pool\'s abilities off for default lights, so their programs carry no layer test', () => {
    const scene = new THREE.Scene();
    createEffectsPlayer({ scene, defs: [glow('a', {})], loadTexture: async () => null });
    expect(poolOf(scene).abilities).toEqual({ layered: false });
  });

  it('fills slots in play order with each light\'s mask; a light in no layer takes no slot', () => {
    const scene = new THREE.Scene();
    const defs = [glow('v', { lightMask: 2 }), glow('a', {}), glow('p', {}), glow('none', { lightMask: 0 }), glow('a2', { lightMask: 5 })];
    const p = createEffectsPlayer({ scene, defs, loadTexture: async () => null });
    const pool = poolOf(scene);
    expect(pool.abilities).toEqual({ layered: true });
    p.setRenderer(stubRenderer().r, 'webgl2');
    for (const [k, d] of defs.entries()) p.request(play(d.effectId, k + 1), () => undefined);
    // The fifth starts a frame later (the build budget).
    p.update(1 / 30, camera());
    p.update(1 / 30, camera());
    expect(pool.count).toBe(4);
    expect(pool.slots.slice(0, 4).map((s) => s.mask)).toEqual([2, 255, 255, 5]);
    expect(p.diagnostics().lights).toBe(4);
    p.dispose();
  });
});

describe('WebGPU executor plumbing', () => {
  it('runs on WebGPU unless systems share events; systems used on the CPU run there beside the GPU ones (reasons reported)', () => {
    expect(gpuUnsupportedReason(compileEffect(FOUNTAIN))).toBeNull();
    const events = fx('events', { spawn: [{ type: 'spawn.event', data: { system: 's' } }], output: [{ type: 'output.billboard' }] });
    expect(gpuUnsupportedReason(compileEffect(events))).toMatch(/events/);
    // Lights, ribbons and mesh-surface shapes no longer move the effect: only their system goes to the CPU.
    expect(gpuUnsupportedReason(compileEffect(TRAIL))).toBeNull();
    expect(gpuUnsupportedReason(compileEffect(FIRE))).toBeNull();
    const reasons = (d: EffectDefLike): (string | null)[] => compileEffect(d).systems.map((s) => cpuSystemReason(s));
    expect(reasons(TRAIL)[0]).toMatch(/ribbons/);
    expect(reasons(FIRE)).toEqual([null, expect.stringMatching(/lights/)]);
    const mesh = fx('mesh', { spawn: [{ type: 'spawn.rate' }], initialize: [{ type: 'init.position.mesh', data: { model: 'm' } }], output: [{ type: 'output.billboard' }] });
    expect(reasons(mesh)[0]).toMatch(/mesh surface/);
    expect(cpuSystemsOf(compileEffect(FIRE))).toEqual([1]);
    // A small system beside a CPU one stays on the GPU too (plays share their passes: it costs no dispatch of its own).
    const smallFire: EffectDefLike = { ...FIRE, effectId: 'small-fire', systems: [{ ...FIRE.systems[0]!, maxParticles: 48 }, FIRE.systems[1]!] };
    expect(cpuSystemReasons(compileEffect(smallFire))).toEqual([null, expect.stringMatching(/lights/)]);
    expect(cpuSystemReasons(compileEffect(FOUNTAIN))).toEqual([null]);

    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [TRAIL, FIRE], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgpu');
    p.request(play('trail', 1), () => undefined);
    p.request(play('fire', 2), () => undefined);
    const d = p.diagnostics();
    expect(d.executor).toBe('webgpu');
    expect(d.caps.particlesPerSystem).toBe(EFFECT_CAPS.webgpu.particlesPerSystem);
    // An effect with nothing for the GPU plays on the CPU executor alone.
    expect(d.instances[0]).toMatchObject({ effectId: 'trail', executor: 'cpu', systems: [{ systemId: 's', executor: 'cpu' }] });
    expect(d.instances[0]!.reason).toMatch(/ribbons/);
    expect(d.instances[1]).toMatchObject({ effectId: 'fire', executor: 'webgpu', systems: [{ systemId: 'flames', executor: 'webgpu' }, { systemId: 'light', executor: 'cpu' }] });
    expect(d.instances[1]!.reason).toBeUndefined();
    p.dispose();
    const small = createEffectsPlayer({ scene: new THREE.Scene(), defs: [smallFire, LIGHT_ONLY], loadTexture: async () => null });
    small.setRenderer(stubRenderer().r, 'webgpu');
    small.request(play('small-fire', 1), () => undefined);
    small.request(play('light-only', 2), () => undefined);
    expect(small.diagnostics().instances[0]).toMatchObject({ executor: 'webgpu', systems: [{ executor: 'webgpu' }, { executor: 'cpu' }] });
    // Every system needing the CPU: the CPU executor alone, with the reason that forced it.
    expect(small.diagnostics().instances[1]).toMatchObject({ executor: 'cpu', reason: expect.stringMatching(/lights/) });
    small.dispose();
    // On WebGL 2 every system runs on the CPU executor (no compute).
    const gl = createEffectsPlayer({ scene: new THREE.Scene(), defs: [FIRE], loadTexture: async () => null });
    gl.setRenderer(stubRenderer().r, 'webgl2');
    gl.request(play('fire', 1), () => undefined);
    expect(gl.diagnostics().instances[0]).toMatchObject({ executor: 'cpu', systems: [{ executor: 'cpu' }, { executor: 'cpu' }] });
    gl.dispose();
  });

  it('a light system beside GPU systems moves exactly as on the CPU executor; only the GPU systems compute', () => {
    const { r, computes } = stubRenderer();
    const gpu = new GpuEffectExecutor(FIRE, { capacityLimit: 100_000, cpuCapacityLimit: EFFECT_CAPS.cpu.particlesPerSystem, sortedSystems: new Set() });
    expect(gpu.systems.map((s) => s.program.systemId)).toEqual(['flames']);
    expect([...gpu.cpuSystems]).toEqual([1]);
    const ref = new EffectInstance(FIRE, { capacityLimit: EFFECT_CAPS.cpu.particlesPerSystem });
    const origin = { position: [1, 2, 3] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number], scale: [1, 1, 1] as [number, number, number] };
    for (let k = 0; k < 30; k++) {
      gpu.step(r, 1 / 60, { origin });
      ref.step(1 / 60, { origin });
    }
    const a = gpu.planner.systems[1]!;
    const b = ref.systems[1]!;
    expect(a.count).toBeGreaterThan(0);
    expect(a.count).toBe(b.count);
    expect([...a.position.subarray(0, a.count * 3)]).toEqual([...b.position.subarray(0, b.count * 3)]);
    expect([...a.color.subarray(0, a.count * 4)]).toEqual([...b.color.subarray(0, b.count * 4)]);
    // The flames are planned for the GPU (the planner holds none of their particles); one update + one spawn pass a step.
    expect(gpu.planner.systems[0]!.count).toBe(0);
    expect(gpu.planner.plans()[0]!.count).toBeGreaterThan(0);
    expect(gpu.planner.plans()[1]!.count).toBe(0);
    expect(computes.length).toBeLessThanOrEqual(60);
    // The CPU-simulated system keeps the CPU executor's cap.
    expect(a.capacity).toBe(Math.min(FIRE.systems[1]!.maxParticles, EFFECT_CAPS.cpu.particlesPerSystem));
    gpu.dispose();
  });

  it('a play in a slot an earlier play left mid-life clears it before its first gather, on a paused frame too', () => {
    const { r, computes } = stubRenderer();
    const batches = new GpuEffectBatches();
    const eye = new THREE.Vector3();
    const first = new GpuEffectExecutor(FOUNTAIN, { capacityLimit: 1000, sortedSystems: new Set(), batches });
    // Another play keeps the batch alive, so the next play takes the first one's slot.
    const keep = new GpuEffectExecutor(FOUNTAIN, { capacityLimit: 1000, sortedSystems: new Set(), batches });
    for (let k = 0; k < 6; k++) {
      first.step(r, 1 / 60, {});
      batches.flushStep(r);
    }
    first.dispose(r);
    expect(batches.batchCount).toBe(1);
    const next = new GpuEffectExecutor(FOUNTAIN, { capacityLimit: 1000, sortedSystems: new Set(), batches });
    computes.length = 0;
    // A paused frame (no step): the reset is dispatched, then the gathers.
    next.sort(r, eye);
    batches.flushDraw(r, eye);
    expect(computes).toHaveLength(2);
    expect(Array.isArray(computes[0]!.node) && (computes[0]!.node as unknown[]).length).toBe(2);
    // Once cleared, a paused frame only gathers.
    computes.length = 0;
    next.sort(r, eye);
    batches.flushDraw(r, eye);
    expect(computes).toHaveLength(1);
    next.dispose(r);
    keep.dispose(r);
  });

  it('steps and sorts the slots its plays are in, not every slot the batch has room for', () => {
    const { r, computes } = stubRenderer();
    const batches = new GpuEffectBatches();
    const eye = new THREE.Vector3();
    const options = { capacityLimit: 1000, sortedSystems: new Set([FOUNTAIN.systems[0]!.systemId]), batches };
    const plays = [1, 2, 3].map(() => new GpuEffectExecutor(FOUNTAIN, options));
    const C = plays[0]!.systems[0]!.capacity;
    const sorted = 2 ** Math.ceil(Math.log2(C));
    /** How many threads each pass of a frame runs: the step's, then the sort's and the gathers. */
    const frame = (playing: readonly GpuEffectExecutor[]): number[][] => {
      computes.length = 0;
      for (const p of playing) p.step(r, 1 / 60, {});
      batches.flushStep(r);
      for (const p of playing) p.sort(r, eye);
      batches.flushDraw(r, eye);
      return computes.map((c) => [...new Set((c.node as { count: number }[]).map((pass) => pass.count))]);
    };
    expect(frame(plays)).toEqual([[3 * C], [3 * sorted, C]]);
    // The one in the middle left: the last one still stands in the third slot.
    plays[1]!.dispose(r);
    expect(frame([plays[0]!, plays[2]!])).toEqual([[3 * C], [3 * sorted, C]]);
    plays[2]!.dispose(r);
    expect(frame([plays[0]!])).toEqual([[C], [sorted, C]]);
    plays[0]!.dispose(r);
  });

  it('plays of one effect share a batch only when its buffers fit them: other capacities, sorting or depth get their own', () => {
    const batches = new GpuEffectBatches();
    const base = { capacityLimit: 1000, sortedSystems: new Set<string>(), batches };
    const a = new GpuEffectExecutor(FOUNTAIN, base);
    const b = new GpuEffectExecutor(FOUNTAIN, { ...base, params: { x: 1 } });
    expect(batches.batchCount).toBe(1);
    const c = new GpuEffectExecutor(FOUNTAIN, { ...base, capacityLimit: 10 });
    const d = new GpuEffectExecutor(FOUNTAIN, { ...base, sortedSystems: new Set([FOUNTAIN.systems[0]!.systemId]) });
    expect(batches.batchCount).toBe(3);
    expect(c.systems[0]!.capacity).toBe(10);
    expect(a.systems[0]!.capacity).toBeGreaterThan(10);
    const t1 = new THREE.Texture();
    const t2 = new THREE.Texture();
    expect(batchOptionsKey({ ...base, depthTexture: t1 })).toBe(batchOptionsKey({ ...base, depthTexture: t1 }));
    expect(batchOptionsKey({ ...base, depthTexture: t1 })).not.toBe(batchOptionsKey({ ...base, depthTexture: t2 }));
    expect(batchOptionsKey({ ...base, depthTexture: null })).toBe(batchOptionsKey(base));
    for (const x of [a, b, c, d]) x.dispose();
    expect(batches.batchCount).toBe(0);
  });

  it('each step is one compute call: the update pass, then the spawn pass for exactly the planned births', () => {
    const { r, computes } = stubRenderer();
    const gpu = new GpuEffectExecutor(FOUNTAIN, { capacityLimit: 1000, sortedSystems: new Set() });
    for (let k = 0; k < 6; k++) gpu.step(r, 1 / 60, {});
    // 60/s at 1/60 s: one birth per step (read from the slot table); update + spawn in one call per step.
    expect(computes).toHaveLength(6);
    expect(computes.every((c) => Array.isArray(c.node) && c.node.length === 2 && c.count === null)).toBe(true);
    const plans = gpu.planner.plans();
    expect(plans[0]).toEqual({ serialBase: 5, count: 1, runs: [{ count: 1, distance: false }] });
    // A burst is planned once, with its serial numbers.
    const b = new GpuEffectExecutor(BURST, { capacityLimit: 1000, sortedSystems: new Set() });
    b.step(r, 1 / 60, {});
    expect(b.planner.plans()[0]).toEqual({ serialBase: 0, count: 50, runs: [{ count: 50, distance: false }] });
    b.step(r, 1 / 60, {});
    expect(b.planner.plans()[0]!.count).toBe(0);
    gpu.dispose();
    b.dispose();
  });

  it('plays of one GPU effect share their passes: a frame\'s compute calls do not grow with the plays', () => {
    const SMOKE = fx('smoke', { spawn: [{ type: 'spawn.rate', data: { rate: 30 } }], output: [{ type: 'output.billboard', data: { blend: 'alpha' } }] }, { loop: true, maxParticles: 48 });
    const callsFor = (plays: number): { calls: number; passes: number } => {
      const { r, computes } = stubRenderer();
      const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [SMOKE], loadTexture: async () => null });
      p.setRenderer(r, 'webgpu');
      for (let k = 1; k <= plays; k++) p.request(play('smoke', k), () => undefined);
      // Every play started (the build budget spreads them over frames).
      while (p.diagnostics().waiting > 0) p.update(1 / 60, camera());
      p.update(1 / 60, camera());
      computes.length = 0;
      p.update(1 / 60, camera());
      const passes = computes.reduce((n, c) => n + (Array.isArray(c.node) ? c.node.length : 1), 0);
      p.dispose();
      return { calls: computes.length, passes };
    };
    const one = callsFor(1);
    const many = callsFor(16);
    // One call for the step (update + spawn over every slot), one for the sort and every play's gather.
    expect(one.calls).toBe(2);
    expect(many.calls).toBe(2);
    // The sort's passes are the batch's (64 slots of 48: a 64-slot segment each): 1 fill + 21 steps; one gather per play.
    expect(one.passes).toBe(2 + 1 + 21 + 1);
    expect(many.passes).toBe(2 + 1 + 21 + 16);
  });
});

describe('new plays built within a budget a frame', () => {
  /** A burning village's cue: 15 fires with a flickering light, embers, and 3 small fires, started in one step. */
  const EMBERS = fx('embers', { spawn: [{ type: 'spawn.rate', data: { rate: 60 } }], output: [{ type: 'output.billboard', data: { blend: 'additive' } }] }, { loop: true, maxParticles: 360 });
  const GROUND = fx('ground-fire', { spawn: [{ type: 'spawn.rate', data: { rate: 30 } }], output: [{ type: 'output.billboard' }] }, { loop: true, maxParticles: 2000 });
  const cue = (): ReturnType<typeof play>[] => [...Array.from({ length: 15 }, (_, i) => play('fire', i + 1, [i * 4, 0, 0])), play('embers', 16), ...[17, 18, 19].map((h) => play('ground-fire', h, [h, 0, 4]))];

  it('19 starts in one step build at most the budget a frame (plays and GPU batches), in the order asked, until every one plays', () => {
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [FIRE, EMBERS, GROUND], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgpu');
    for (const r of cue()) p.request(r, () => undefined);
    const cam = camera();
    const steps: { playing: number; batches: number }[] = [{ playing: p.diagnostics().playing, batches: p.diagnostics().batches }];
    for (let frame = 0; frame < 10 && p.diagnostics().waiting > 0; frame += 1) {
      p.update(1 / 30, cam);
      steps.push({ playing: p.diagnostics().playing, batches: p.diagnostics().batches });
    }
    expect(steps[0]!.playing).toBe(EFFECT_PLAY_BUILDS_PER_FRAME);
    for (let k = 1; k < steps.length; k += 1) {
      expect(steps[k]!.playing - steps[k - 1]!.playing).toBeLessThanOrEqual(EFFECT_PLAY_BUILDS_PER_FRAME);
      expect(steps[k]!.batches - steps[k - 1]!.batches).toBeLessThanOrEqual(EFFECT_PLAY_BUILDS_PER_FRAME);
    }
    const d = p.diagnostics();
    expect(d.waiting).toBe(0);
    expect(d.playing).toBe(19);
    expect(d.refused).toBe(0);
    // The requests' own frame builds the first; its update finds the budget spent.
    expect(steps.length - 1).toBe(Math.ceil(19 / EFFECT_PLAY_BUILDS_PER_FRAME));
    // In the order asked: the fires first, the ground fires last.
    expect(d.instances.slice(0, 15).every((i) => i.effectId === 'fire')).toBe(true);
    p.dispose();
  });

  it('a waiting start stopped by its handle (or by its entity going) never plays; finished plays in the pool start at once', () => {
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [FIRE, EMBERS, GROUND], loadTexture: async () => null });
    p.setRenderer(stubRenderer().r, 'webgpu');
    for (const r of cue()) p.request(r, () => undefined);
    expect(p.diagnostics().waiting).toBe(19 - EFFECT_PLAY_BUILDS_PER_FRAME);
    p.request({ ...play('fire', 9), op: 'stop' }, () => undefined);
    p.request({ ...play('ground-fire', 19), op: 'stop' }, () => undefined);
    expect(p.diagnostics().waiting).toBe(19 - EFFECT_PLAY_BUILDS_PER_FRAME - 2);
    const cam = camera();
    for (let frame = 0; frame < 10; frame += 1) p.update(1 / 30, cam);
    expect(p.diagnostics()).toMatchObject({ waiting: 0, playing: 17 });
    p.dispose();
    // The pool: a one-shot burst's finished plays start again with no build, past a spent budget.
    const q = createEffectsPlayer({ scene: new THREE.Scene(), defs: [BURST], loadTexture: async () => null });
    q.setRenderer(stubRenderer().r, 'webgl2');
    for (let h = 1; h <= EFFECT_PLAY_BUILDS_PER_FRAME; h += 1) q.request(play('burst', h), () => undefined);
    for (let frame = 0; frame < 90; frame += 1) q.update(1 / 30, cam);
    expect(q.diagnostics().playing).toBe(0);
    for (let h = 1; h <= EFFECT_PLAY_BUILDS_PER_FRAME + 2; h += 1) q.request(play('burst', 100 + h), () => undefined);
    // The pool's four restart with no build, so the two new ones fit this frame's budget.
    expect(q.diagnostics()).toMatchObject({ playing: EFFECT_PLAY_BUILDS_PER_FRAME + 2, waiting: 0 });
    q.dispose();
  });

  it('makes every effect of the project ahead, one a call, so a play a script starts builds nothing', async () => {
    const { r, computes } = stubRenderer();
    const built: unknown[] = [];
    (r as unknown as { compileComputeAsync(n: unknown): Promise<void> }).compileComputeAsync = async (n) => void built.push(n);
    const warmed: string[][] = [];
    const scene = new THREE.Scene();
    const huge = fx('huge', { spawn: [{ type: 'spawn.rate', data: { rate: 1 } }], output: [{ type: 'output.billboard' }] }, { loop: true, maxParticles: GPU_BATCH_PARTICLES + 1 });
    const p = createEffectsPlayer({ scene, defs: [BURST, huge, TRAIL, FOUNTAIN], loadTexture: async () => null, warmDraws: (d) => void warmed.push(d.map((m) => m.name)) });
    expect(p.prepareNext(), 'no renderer yet').toBe(false);
    p.setRenderer(r, 'webgpu');
    expect(p.prepared()).toEqual({ done: 0, total: 4 });
    expect(p.prepareNext()).toBe(true);
    expect(p.prepared().done).toBe(1);
    await vi.waitFor(() => expect(built.length).toBeGreaterThan(3));
    expect(computes.length, 'none is made at once by being run').toBe(0);
    // One that would fill a batch by itself is passed over; one simulated on the CPU has its draws built.
    expect(p.prepareNext()).toBe(true);
    expect(p.prepareNext()).toBe(true);
    expect(p.prepareNext()).toBe(false);
    expect(p.prepared()).toEqual({ done: 4, total: 4 });
    expect(warmed.map((names) => names.length > 0)).toEqual([true, true, true]);
    expect(warmed[1]![0]).toContain('ribbon');
    expect(p.diagnostics().playing, 'none of them plays').toBe(0);
    expect(scene.children.some((o) => o.visible && (o as THREE.Group).isGroup === true)).toBe(false);
    // More starts in a frame than its build budget: every prepared one is taken from the pool.
    p.request(play('burst', 1), () => undefined);
    expect(p.diagnostics().playing).toBe(1);
    // A changed effect is made again; a new renderer has all of them made again.
    p.setDefs([{ ...BURST }, huge, TRAIL, FOUNTAIN]);
    expect(p.prepared()).toEqual({ done: 3, total: 4 });
    p.setRenderer(stubRenderer().r, 'webgpu');
    expect(p.prepared().done).toBe(0);
    p.dispose();
  });

  it('has a prepared play\'s passes built one a turn while frames are drawn, and no more of them once it is gone', async () => {
    const { r, computes } = stubRenderer();
    const built: unknown[] = [];
    (r as unknown as { compileComputeAsync(n: unknown): Promise<void> }).compileComputeAsync = async (n) => void built.push(n);
    const pacer = buildPacerOf(r);
    const turns: (() => void)[] = [];
    pacer.turn = () => new Promise((go) => void turns.push(go));
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [BURST, FOUNTAIN], loadTexture: async () => null, warmDraws: () => undefined });
    p.setRenderer(r, 'webgpu');
    pacer.frameDrawn(performance.now(), 1000);
    const turn = async (): Promise<void> => {
      turns.shift()?.();
      await new Promise((go) => setTimeout(go, 0));
    };
    expect(p.prepareNext()).toBe(true);
    expect(computes.length, 'nothing runs in the frame that prepares it').toBe(0);
    for (let n = 1; n <= 3; n += 1) {
      await turn();
      expect(built.length).toBe(n);
    }
    while (turns.length > 0) await turn();
    // A step's two passes, the sort's, and the gather, each once.
    expect(built.length).toBeGreaterThan(3);
    expect(new Set(built).size).toBe(built.length);
    const before = built.length;
    pacer.frameDrawn(performance.now(), 1000);
    expect(p.prepareNext()).toBe(true);
    await turn();
    expect(built.length).toBe(before + 1);
    p.setDefs([BURST]);
    while (turns.length > 0) await turn();
    expect(built.length).toBe(before + 1);
    p.dispose();
  });

  it('a play whose passes have no programs starts once they are built, and runs none in a frame before that', async () => {
    const { r, computes } = stubRenderer();
    let built = 0;
    (r as unknown as { compileComputeAsync(): Promise<void> }).compileComputeAsync = async () => void (built += 1);
    const pacer = buildPacerOf(r);
    const turns: (() => void)[] = [];
    pacer.turn = () => new Promise((go) => void turns.push(go));
    const p = createEffectsPlayer({ scene: new THREE.Scene(), defs: [BURST], loadTexture: async () => null });
    p.setRenderer(r, 'webgpu');
    const frame = (): void => {
      pacer.frameDrawn(performance.now(), 1000);
      p.update(1 / 60, camera());
    };
    frame();
    p.request(play('burst', 1), () => undefined);
    frame();
    expect(p.diagnostics().playing).toBe(1);
    while (turns.length > 0) {
      expect(computes.length).toBe(0);
      turns.shift()!();
      await new Promise((go) => setTimeout(go, 0));
      if (turns.length > 0) frame();
    }
    expect(built).toBeGreaterThan(2);
    frame();
    expect(computes.length).toBeGreaterThan(0);
    // The next one shares the batch: only its own gather is left to build.
    const first = built;
    p.request(play('burst', 2), () => undefined);
    while (turns.length > 0) {
      turns.shift()!();
      await new Promise((go) => setTimeout(go, 0));
    }
    expect(built).toBe(first + 1);
    p.dispose();
  });
});
