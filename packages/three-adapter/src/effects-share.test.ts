/**
 * Effect draws that differ only in their particles, numbers and images draw through one program: three's own node
 * builder writes the shaders and its own frame updates the bindings; only the GPU device is absent.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { compileEffect, EffectInstance, type CompiledNode } from '@thirdlight/effects';

import { CpuParticleSource, createOutputRenderer, GpuParticleSource, LightPool, type DrawContext, type OutputRenderer } from './effects-draw';
import { fx } from './effects-fixture';
import { GpuEffectBatches, GpuEffectExecutor } from './effects-gpu-batch';
import { EffectShapes } from './effects-share';
import { programRenderer } from './test-programs';

const EFFECT = {
  effectId: 'e',
  name: 'e',
  duration: 1,
  loop: true,
  seed: 1,
  bounds: { center: [0, 0, 0], size: [10, 10, 10] },
  systems: [
    {
      systemId: 's',
      name: 'S',
      maxParticles: 8,
      space: 'local',
      graph: {
        nodes: ['spawn', 'initialize', 'update', 'output'].map((c) => ({ id: c, type: `context.${c}`, position: [0, 0] })),
        edges: [],
      },
    },
  ],
} as unknown as ConstructorParameters<typeof EffectInstance>[0];

/** A loaded image, filtered as images are (a data texture's own default is nearest). */
const image = (name: string, filter: THREE.MagnificationTextureFilter = THREE.LinearFilter): THREE.Texture => Object.assign(new THREE.DataTexture(new Uint8Array(4), 1, 1), { name, magFilter: filter, minFilter: filter });

function context(shapes: EffectShapes): DrawContext {
  return { webgpu: true, loadTexture: async (id) => image(id), loadModel: async () => null, projectMaterial: () => null, lights: new LightPool(new THREE.Scene()), shapes };
}

const block = (type: string, fields: Record<string, unknown>): CompiledNode => ({ id: 'o', type, fields, inputs: {} }) as unknown as CompiledNode;

function draw(ctx: DrawContext, fields: Record<string, unknown>, type = 'output.billboard'): OutputRenderer & { object: THREE.Mesh } {
  const sys = new EffectInstance(EFFECT, {}).systems[0]!;
  return createOutputRenderer(block(type, fields), new CpuParticleSource(sys), sys, ctx) as OutputRenderer & { object: THREE.Mesh };
}

const loaded = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
};

describe('effect draws that share a program', () => {
  it('builds one program for plays of one look, each drawn with its own image, before and after it loads', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    const look = { blend: 'additive', orient: 'axis', flipbook: 'overLife', soft: true };
    const a = draw(ctx, { ...look, texture: 'ta', columns: 4, rows: 2 });
    const early = programOf(a.object);
    const b = draw(ctx, { ...look, texture: 'tb', columns: 8, rows: 8 });
    await loaded();
    const [pa, pb] = [programOf(a.object), programOf(b.object)];
    expect(pb.state).toBe(pa.state);
    expect(pa.state).toBe(early.state);
    expect(pa.textures).toContain('ta');
    expect(pb.textures).toContain('tb');
    expect(pb.textures).not.toContain('ta');
    expect(ctx.shapes.size).toBe(1);
  });

  it.each(['output.billboard', 'output.ribbon'])('%s: nothing is seen of a particle until its picture is there; one that has none, or whose picture cannot be had, is white', async (type) => {
    const ctx: DrawContext = { ...context(new EffectShapes()), loadTexture: async (id) => (id === 'gone' ? null : image(id)) };
    const programOf = await programRenderer();
    const [there, gone, plain] = ['t', 'gone', ''].map((texture) => draw(ctx, { texture }, type));
    const read = (): string[][] => [there!, gone!, plain!].map((r) => programOf(r.object).textures);
    const before = read();
    expect(before[0]).toContain('effect unseen');
    expect(before[1]).toContain('effect unseen');
    expect(before[2]).toContain('effect untextured');
    await loaded();
    const after = read();
    expect(after[0]).toContain('t');
    expect(after[1]).toContain('effect untextured');
    expect(after.flat()).not.toContain('effect unseen');
  });

  it.each([
    ['filtered', THREE.LinearFilter],
    ['nearest', THREE.NearestFilter],
  ] as const)('declares what it binds when a play with a %s image is drawn while it is built', async (_name, filter) => {
    let steps = 1;
    // Drawn at each step in turn: what is bound and what the shader declares are written at two of them.
    for (let at = 0; at < steps; at += 1) {
      const ctx = { ...context(new EffectShapes()), loadTexture: async (id: string) => image(id, filter) };
      const programOf = await programRenderer();
      const other = draw(ctx, { texture: 't' });
      await loaded();
      let step = 0;
      const built = (await programOf.ahead(draw(ctx, {}).object, async () => {
        if (step === at) programOf(other.object);
        step += 1;
      })) as { fragmentShader: string; bindings: { bindings: { isSampler?: boolean; isSampledTexture?: boolean }[] }[] };
      steps = step;
      const declared = built.fragmentShader.match(/_sampler : sampler;/g)?.length ?? 0;
      expect(declared, `drawn at step ${at}`).toBe(built.bindings.flatMap((g) => g.bindings).filter((b) => b.isSampler === true && b.isSampledTexture !== true).length);
    }
  });

  it('ends a pixel that shows nothing before it is lit, where the blend leaves what is behind it alone', async () => {
    const programOf = await programRenderer();
    const wgsl = (fields: Record<string, unknown>): string => (programOf(draw(context(new EffectShapes()), { shading: 'lit', ...fields }).object).state as { fragmentShader: string }).fragmentShader;
    for (const blend of ['alpha', 'additive']) {
      const f = wgsl({ blend });
      expect(f, blend).toMatch(/DiffuseColor\.w <= 0\.0[\s\S]*discard/);
      // (Before the first thing its light is worked out from.)
      expect(f.indexOf('discard'), blend).toBeLessThan(f.indexOf('Roughness = '));
    }
    // These add colour whatever their opacity is.
    for (const blend of ['premultiplied', 'multiply']) expect(wgsl({ blend }), blend).not.toMatch(/discard/);
  });

  it('draws any number of particles through it', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    const drawn = [1, 3, 5].map((n) => {
      const sys = new EffectInstance(EFFECT, {}).systems[0]!;
      sys.count = n;
      const src = new CpuParticleSource(sys);
      src.fill(false, new THREE.Vector3(), null);
      const r = createOutputRenderer(block('output.billboard', {}), src, sys, ctx) as OutputRenderer & { object: THREE.Mesh };
      r.update({ originMatrix: new THREE.Matrix4(), visible: true, leftOut: 0, seconds: 0, input: () => [] });
      expect((r.object.geometry as THREE.InstancedBufferGeometry).instanceCount).toBe(n);
      return programOf(r.object).state;
    });
    expect(new Set(drawn).size).toBe(1);
  });

  it('keeps apart what the shader is written from', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    const looks = [{}, { orient: 'velocity' }, { blend: 'multiply' }, { soft: true }, { shading: 'lit' }, { flipbook: 'fps', columns: 2 }].map((f) => programOf(draw(ctx, f).object).state);
    expect(new Set(looks).size).toBe(looks.length);
  });

  it('of plays on the graphics card, of whatever effects, read their particles where its passes left them, each from its own first on', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    const batches = new GpuEffectBatches();
    const [small, large] = [8, 100].map((maxParticles) => fx(`of ${maxParticles}`, {}, { maxParticles }));
    const plays = [small!, large!, small!].map((def) => new GpuEffectExecutor(def, { capacityLimit: 1000, sortedSystems: new Set(['s']), batches }));
    const drawn = plays.map((p) => createOutputRenderer(block('output.billboard', { shading: 'lit', orient: 'velocity' }), new GpuParticleSource(p.systems[0]!), null, ctx) as OutputRenderer & { object: THREE.Mesh });
    const states = drawn.map((d) => programOf(d.object).state as { vertexShader: string; fragmentShader: string });
    expect(new Set(states).size).toBe(1);
    const storage = (wgsl: string): number => (wgsl.match(/var<storage/g) ?? []).length;
    // The particles and their order, read once a corner and never by a pixel.
    expect([storage(states[0]!.vertexShader), storage(states[0]!.fragmentShader)]).toEqual([2, 0]);
    expect(Object.keys(drawn[0]!.object.geometry.attributes).filter((n) => n.startsWith('fx'))).toEqual([]);
    // No two of them have a particle, or a place in the order, in common.
    for (const at of ['state', 'order'] as const) {
      const runs = plays.map((p) => p.systems[0]!).map((s) => [s[at]!.first, s[at]!.first + s.capacity] as const).sort((a, b) => a[0] - b[0]);
      runs.slice(1).forEach((r, i) => expect(r[0]).toBeGreaterThanOrEqual(runs[i]![1]));
    }
    for (const p of plays) p.dispose();
  });

  it('ribbons share theirs too', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    const [a, b] = [draw(ctx, { texture: 'ta' }, 'output.ribbon'), draw(ctx, { texture: 'tb' }, 'output.ribbon')];
    await loaded();
    expect(programOf(a.object).state).toBe(programOf(b.object).state);
  });

  it('an ended draw still has every attribute its program reads, without its particles\' memory', async () => {
    const ctx = context(new EffectShapes());
    const programOf = await programRenderer();
    for (const type of ['output.billboard', 'output.ribbon']) {
      const r = draw(ctx, {}, type);
      const { state } = programOf(r.object);
      const read = (state as { nodeAttributes: { name: string }[] }).nodeAttributes.map((a) => a.name);
      expect(read.length).toBeGreaterThan(2);
      const geometry = r.object.geometry;
      const before = read.map((n) => geometry.getAttribute(n));
      r.dispose();
      const after = read.map((n) => geometry.getAttribute(n));
      expect(after.map((a) => a?.itemSize)).toEqual(before.map((a) => a.itemSize));
      expect(after.map((a) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute)).toEqual(before.map((a) => (a as THREE.InstancedBufferAttribute).isInstancedBufferAttribute));
      for (const [i, n] of read.entries()) if (n.startsWith('fx')) expect(after[i]).not.toBe(before[i]);
    }
  });

  it('keeps one drawn material of a look when its plays end, so the next play finds the program', () => {
    const shapes = new EffectShapes();
    let gone = 0;
    const material = (): THREE.Material => {
      const m = new THREE.MeshBasicNodeMaterial();
      m.addEventListener('dispose', () => (gone += 1));
      return m;
    };
    shapes.retire('x', material(), false);
    expect(gone).toBe(1);
    shapes.retire('x', material(), true);
    expect(gone).toBe(1);
    shapes.retire('x', material(), true);
    expect(gone).toBe(2);
    shapes.retire(null, material(), true);
    expect(gone).toBe(3);
    shapes.dispose();
    expect(gone).toBe(4);
  });
});
