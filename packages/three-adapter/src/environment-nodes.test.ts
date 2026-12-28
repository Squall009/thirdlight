/**
 * The environment renderer on WebGPURenderer (no GPU: the node
 * construction and the decisions — which sky, which post plan, when the
 * pipeline is rebuilt). The pixels are judged from the phase's pictures, not
 * here. three's node PMREM
 * generator and the pipeline itself need a live renderer, so they are
 * replaced by recorders here.
 */
import { DEFAULT_QUALITY_LEVELS, drawnQualityLevel, qualityLevelOf } from '@thirdlight/project-model';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { WebGPURenderer } from 'three/webgpu';

import type { EnvironmentLike } from './environment';
import type { FogVolumeBox, PostNumbers, PostPlan } from './environment-nodes';
import { VoxelIndoorLight } from './voxel-indoor-light';

/** Each use of three's PMREM generator for a sky: a map handed out (none of its draws made), or a light made into one. */
const pmremBakes: ('map' | 'light')[] = [];
const built: { plan: PostPlan; updates: FogVolumeBox[][]; renders: number; plainRenders: number; meterAsks: number; disposed: boolean; luts: (THREE.Texture | null)[]; params: PostNumbers[]; scales: number[]; most: (number | undefined)[]; holds: boolean[] }[] = [];
const pipelineEvents: string[] = [];

vi.mock('three/webgpu', async (importOriginal) => {
  const real = await importOriginal<typeof import('three/webgpu')>();
  class PMREMGenerator {
    fromScene(_s: unknown, _sigma?: number, _near?: number, _far?: number, options?: { renderTarget?: { texture: THREE.Texture; dispose(): void } }): { texture: THREE.Texture; dispose(): void } {
      pmremBakes.push(options?.renderTarget !== undefined ? 'light' : 'map');
      return options?.renderTarget ?? { texture: new THREE.Texture(), dispose: () => undefined };
    }
    fromEquirectangular(): { texture: THREE.Texture; dispose(): void } {
      return { texture: new THREE.Texture(), dispose: () => undefined };
    }
    fromCubemap(): { texture: THREE.Texture; dispose(): void } {
      return { texture: new THREE.Texture(), dispose: () => undefined };
    }
    dispose(): void {}
  }
  return { ...real, PMREMGenerator };
});
vi.mock('./environment-nodes', async (importOriginal) => {
  const real = await importOriginal<typeof import('./environment-nodes')>();
  return {
    ...real,
    buildPostPipeline: (_renderer: unknown, _scene: unknown, _camera: unknown, plan: PostPlan) => {
      const idx = built.length;
      pipelineEvents.push(`build:${idx}`);
      const rec = { plan, updates: [] as FogVolumeBox[][], renders: 0, plainRenders: 0, meterAsks: 0, disposed: false, luts: [] as (THREE.Texture | null)[], params: [] as PostNumbers[], scales: [] as number[], most: [] as (number | undefined)[], holds: [] as boolean[] };
      built.push(rec);
      const passes = ['render', ...(plan.ao ? [plan.ao.kind] : []), ...(plan.fogMarch ? ['fogMarch'] : []), ...(plan.fogVolumes ? ['fogVolumes'] : []), ...(plan.dof ? ['dof'] : []), ...(plan.bloom ? ['bloom'] : []), 'output', ...(plan.grading ? ['grading'] : []), ...(plan.aa !== 'none' ? [plan.aa] : []), ...(plan.upscale ? [plan.upscale.filter] : [])];
      return {
        passes,
        update: (_c: unknown, v: FogVolumeBox[]) => rec.updates.push(v),
        setLut: (t: THREE.Texture | null) => rec.luts.push(t),
        setSize: () => undefined,
        setScale: (s: number, most?: number) => {
          rec.scales.push(s);
          rec.most.push(most);
        },
        internalSize: () => null,
        temporalHolding: () => (plan.aa === 'taau' ? false : null),
        setTemporalHold: (allowed: boolean) => rec.holds.push(allowed),
        meterSource: () => (rec.meterAsks += 1, null),
        setParams: (p: PostNumbers) => rec.params.push(p),
        render: () => {
          rec.renders += 1;
          pipelineEvents.push(`draw:${idx}`);
        },
        renderPlain: () => (rec.plainRenders += 1),
        dispose: () => {
          rec.disposed = true;
          pipelineEvents.push(`dispose:${idx}`);
        },
      };
    },
  };
});

const { createEnvironmentRenderer } = await import('./environment');
const { skyInputsDiffer, SKY_REBAKE_THRESHOLD } = await import('./sky-numbers');

function nodeRenderer(): WebGPURenderer & { render: ReturnType<typeof vi.fn> } {
  return { isWebGPURenderer: true, toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, samples: 4, getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget: () => undefined, render: vi.fn() } as unknown as WebGPURenderer & { render: ReturnType<typeof vi.fn> };
}

afterEach(() => {
  built.length = 0;
  pipelineEvents.length = 0;
  vi.restoreAllMocks();
});

describe('environment renderer on WebGPURenderer', () => {
  it('draws the physical and gradient skies as node materials with image-based lighting', () => {
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(nodeRenderer(), scene, { loadTexture: async () => null });
    env.setKeyLightDirection([0, -1, -1]);
    env.set({ sky: { mode: 'procedural', turbidity: 4 } });
    const sky = scene.children.find((o) => (o as { isSkyMesh?: boolean }).isSkyMesh === true) as unknown as { turbidity: { value: number }; cloudCoverage: { value: number }; cloudDensity: { value: number }; cloudDrift: { value: THREE.Vector2 }; sunPosition: { value: THREE.Vector3 } };
    expect(sky).toBeDefined();
    expect(sky.turbidity.value).toBe(4);
    // Absent cloud fields: three's sky as projects have always drawn it, and still air leaves the clouds at their start.
    expect([sky.cloudCoverage.value, sky.cloudDensity.value]).toEqual([0.4, 0.4]);
    env.driftClouds(3, { dirX: 1, dirZ: 0, speed: 0 });
    expect(sky.cloudDrift.value.toArray()).toEqual([0, 0]);
    expect(sky.sunPosition.value.toArray().map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([0, 0.707, 0.707]);
    // Its light is made with the next frame.
    env.render(new THREE.PerspectiveCamera());
    expect([scene.environment !== null, scene.environmentIntensity]).toEqual([true, 1]);
    // The clouds' own fields, and the drift along the global wind from the sky's start (a new sky starts its clock afresh).
    const cloudScene = new THREE.Scene();
    const fresh = createEnvironmentRenderer(nodeRenderer(), cloudScene, { loadTexture: async () => null });
    fresh.set({ sky: { mode: 'procedural', cloudCoverage: 0.8, cloudDensity: 0.1, cloudTime: 10 } });
    const cloudy = cloudScene.children.find((o) => (o as { isSkyMesh?: boolean }).isSkyMesh === true) as unknown as typeof sky;
    expect([cloudy.cloudCoverage.value, cloudy.cloudDensity.value]).toEqual([0.8, 0.1]);
    const north = { dirX: 0, dirZ: 1, speed: 2 };
    fresh.driftClouds(0, north);
    expect(cloudy.cloudDrift.value.toArray()).toEqual([0, 20]);
    fresh.driftClouds(5, north);
    expect(cloudy.cloudDrift.value.toArray()).toEqual([0, 30]);
    fresh.dispose();

    env.set({ sky: { mode: 'gradient', topColor: '#0000ff' } });
    expect(scene.children.some((o) => (o as { isSkyMesh?: boolean }).isSkyMesh === true)).toBe(false);
    const dome = scene.children.find((o) => (o as THREE.Mesh).isMesh === true) as THREE.Mesh;
    const m = dome.material as THREE.Material & { isNodeMaterial?: boolean; fog: boolean; vertexNode: unknown; colorNode: unknown };
    expect(m.isNodeMaterial).toBe(true);
    expect(m.side).toBe(THREE.BackSide);
    expect(m.fog).toBe(false);
    expect(m.vertexNode).not.toBeNull(); // on the far plane
    expect(m.colorNode).not.toBeNull();
    env.render(new THREE.PerspectiveCamera());
    expect([scene.environment !== null, scene.environmentIntensity]).toEqual([true, 1]);
    env.dispose();
    expect(scene.children).toHaveLength(0);
    expect(scene.environment).toBeNull();
  });

  it('plans the post stack per quality level and rebuilds only on a change', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({
      quality: 'high',
      post: { toneMapping: 'aces', bloom: { enabled: true, strength: 1.5 }, ssao: { enabled: true, radius: 0.3 }, dof: { enabled: true, focus: 4 }, grading: { lift: 0.2 }, vignette: { enabled: true, darkness: 0.7 }, antialias: 'smaa' },
    });
    for (let i = 0; i < 5; i++) env.render(camera);
    expect(built).toHaveLength(1);
    const plan = built[0]!.plan;
    expect(plan.bloom).toEqual({ strength: 1.5, radius: 0.4, threshold: 0.85 });
    // The project sets no AO kind: GTAO, as before the setting existed.
    expect(plan.ao).toEqual({ kind: 'gtao', radius: 0.3, intensity: 1 });
    expect(plan.upscale).toBeNull();
    expect(plan.dof).toEqual({ focus: 4, aperture: 0.002, maxBlur: 0.01 });
    expect(plan.grading).toMatchObject({ lift: 0.2, gamma: 1, gain: 1, vignette: 0.7 });
    expect(plan.aa).toBe('smaa');
    expect(plan.samples).toBe(0); // like the archived EffectComposer: no MSAA in the post stack
    expect(plan.displayBackground).toBeNull();
    expect(built[0]!.renders).toBe(5);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(env.diagnostics()).toMatchObject({ post: true, passes: ['render', 'gtao', 'dof', 'bloom', 'output', 'grading', 'smaa'], fallback: null });
    expect(renderer.toneMapping).toBe(THREE.ACESFilmicToneMapping);

    // Low quality: bloom, AO and depth of field drop out; grading and the anti-aliasing stay (SMAA where no
    // temporal upscale draws, as in this view drawn on demand).
    env.setQuality(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'low'));
    env.render(camera);
    expect(built).toHaveLength(2);
    expect(built[0]!.disposed).toBe(true);
    expect(built[1]!.plan).toMatchObject({ bloom: null, ao: null, dof: null, aa: 'smaa' });
    expect(env.diagnostics().passes).toEqual(['render', 'output', 'grading', 'smaa']);
    env.dispose();
  });

  it("the anti-aliasing a player names is drawn over a look that has none, and brings no effect with it", () => {
    const env = createEnvironmentRenderer(nodeRenderer(), new THREE.Scene(), { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ post: {} });
    env.setQuality(drawnQualityLevel(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'high'), { antialias: 'fxaa' }));
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'fxaa', contactShadows: false, reflections: null, samples: 0 });
    // Off is off: not even the canvas's own samples; the level's temporal kind stays the look's to allow.
    env.setQuality(drawnQualityLevel(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'high'), { antialias: 'none' }));
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'none', samples: 0 });
    env.dispose();
  });

  it('temporal upscaling: the engine levels\' kind where the look anti-aliases or the level upscales, on WebGPU in a view drawn frame after frame; SMAA or the spatial upscale elsewhere', () => {
    const webgpu = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true } });
    const env = createEnvironmentRenderer(webgpu, new THREE.Scene(), { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ quality: 'medium', post: { antialias: 'smaa' } });
    env.setRender({ temporal: true, scale: 0.6 });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'taau', samples: 0, upscale: { filter: 'fsr1', scale: 0.6 } });
    expect(env.diagnostics()).toMatchObject({ passes: ['render', 'output', 'taau', 'fsr1'], render: { upscale: 'taau', taauHolding: false } });
    // The editor's Scene view (drawn on demand): SMAA in its place.
    env.setRender({ temporal: false });
    env.render(camera);
    expect(built.at(-1)!.plan.aa).toBe('smaa');
    // A look without anti-aliasing: an upscaled level that names TAAU upscales by it (low as medium), with no
    // MSAA under it and no contact shadows or reflections the look does not draw; at the full resolution none.
    env.setRender({ temporal: true });
    env.set({ quality: 'medium', post: {} });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'taau', samples: 0, contactShadows: false, reflections: null, upscale: { scale: 0.6 } });
    env.set({ quality: 'low', post: {} });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'taau', samples: 0 });
    expect(env.diagnostics().render).toMatchObject({ upscale: 'taau' });
    env.set({ quality: 'low', post: { antialias: 'smaa' } });
    env.render(camera);
    expect(built.at(-1)!.plan.aa).toBe('taau');
    env.setRender({ scale: 1, dynamic: false });
    env.set({ quality: 'medium', post: {} });
    env.render(camera);
    expect(env.diagnostics().passes).not.toContain('taau');
    env.dispose();
    // WebGL 2 keeps SMAA, and an upscaled look without anti-aliasing keeps the spatial upscale (no SMAA added).
    const webgl2 = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: false } });
    const env2 = createEnvironmentRenderer(webgl2, new THREE.Scene(), { loadTexture: async () => null });
    env2.set({ quality: 'high', post: { antialias: 'smaa' } });
    env2.setRender({ temporal: true });
    env2.render(camera);
    expect(built.at(-1)!.plan.aa).toBe('smaa');
    env2.set({ quality: 'low', post: {} });
    env2.setRender({ temporal: true, scale: 0.6 });
    env2.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'none', upscale: { filter: 'fsr1', scale: 0.6 } });
    env2.dispose();
  });

  it.each(['low', 'medium', 'high'])('sharp pixels at %s: nothing smoothed over time, the edges multisampled while the frame keeps its samples and by SMAA once an effect takes them', (quality) => {
    const webgpu = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true } });
    const env = createEnvironmentRenderer(webgpu, new THREE.Scene(), { loadTexture: async () => null, pictures: true });
    const camera = new THREE.PerspectiveCamera();
    env.setRender({ temporal: true, scale: 1, sharp: true });
    const passes = (look: EnvironmentLike['post']): readonly string[] => {
      env.set({ quality, post: look });
      env.render(camera);
      return env.diagnostics().passes;
    };
    // No effect: straight to the canvas, with its samples.
    expect(passes({})).toEqual([]);
    expect(webgpu.render).toHaveBeenCalledTimes(1);
    for (const effect of [{ grading: { contrast: 0.05 } }, { antialias: 'taau', grading: { contrast: 0.05 } }, { antialias: 'fxaa', vignette: { enabled: true } }] as const) {
      expect(passes(effect)).toEqual(['render', 'output', 'grading', 'smaa']);
      expect(built.at(-1)!.plan).toMatchObject({ aa: 'smaa', sharp: true, pictures: true, samples: 0, upscale: null });
    }
    // Turned off and on again in front of the same look, whose own SMAA is over the sprites too.
    const own = { antialias: 'smaa', grading: { contrast: 0.05 } } as const;
    env.setRender({ temporal: false, sharp: false });
    expect(passes(own)).toEqual(['render', 'output', 'grading', 'smaa']);
    expect(built.at(-1)!.plan.sharp).toBe(false);
    env.setRender({ sharp: true });
    passes(own);
    expect(built.at(-1)!.plan.sharp).toBe(true);
    // Depth of field and bloom where the level draws them.
    const blurred = passes({ dof: { enabled: true, focus: 4 } });
    expect(blurred).toEqual(quality === 'high' ? ['render', 'dof', 'output', 'smaa'] : []);
    env.dispose();
  });

  it('sharp pixels take from a look with anti-aliasing alone no more than that: what a level draws beside it stays', () => {
    const webgpu = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true } });
    const env = createEnvironmentRenderer(webgpu, new THREE.Scene(), { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    const drawn = (quality: string, sharp: boolean): PostPlan | null => {
      env.setRender({ temporal: true, sharp });
      env.set({ quality, post: { toneMapping: 'aces', antialias: 'smaa' }, sky: { mode: 'color', color: '#336699' } });
      const before = built.length;
      env.render(camera);
      return built.length > before ? built.at(-1)!.plan : null;
    };
    const plain = drawn('high', false)!;
    expect(plain.aa).toBe('taau');
    // High's contact shadows and reflections come with the look, and read a depth without samples.
    expect(drawn('high', true)).toMatchObject({ aa: 'smaa', contactShadows: plain.contactShadows, reflections: plain.reflections, samples: 0, displayBackground: null });
    expect([plain.contactShadows, plain.reflections !== null]).toEqual([true, true]);
    // Low has neither: straight to the canvas, the sky under the tone curve as the look had it.
    expect(drawn('low', true)).toBeNull();
    expect(env.diagnostics().post).toBe(false);
    // A level without MSAA smooths the edges of a look that asks for it, and leaves one that does not.
    env.set({ quality: 'bare', qualityLevels: [{ id: 'bare', msaa: 0 }], post: { antialias: 'fxaa' } });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'smaa', samples: 0 });
    env.set({ quality: 'bare', qualityLevels: [{ id: 'bare', msaa: 0 }], post: {} });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ aa: 'none', samples: 0 });
    env.dispose();
  });

  it('render settings: the AO kind and a render scale rebuild the stack; under dynamic resolution a scale change only moves it', () => {
    const renderer = nodeRenderer();
    const sceneOf = new THREE.Scene();
    const occlusionLights = (): number => sceneOf.children.filter((c) => (c as { isScreenSpaceOcclusion?: boolean }).isScreenSpaceOcclusion === true).length;
    const env = createEnvironmentRenderer(renderer, sceneOf, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ quality: 'high', post: { ssao: { enabled: true } } });
    env.render(camera);
    expect(built.at(-1)!.plan.ao).toMatchObject({ kind: 'gtao' });
    // SSAO: a new stack; off: no AO (and here no stack: nothing else is on).
    env.setRender({ ao: 'ssao' });
    env.render(camera);
    expect(built.at(-1)!.plan.ao).toMatchObject({ kind: 'ssao' });
    expect(occlusionLights()).toBe(1);
    const n = built.length;
    env.setRender({ ao: 'off' });
    env.render(camera);
    expect(built).toHaveLength(n);
    expect(env.diagnostics().passes).toEqual([]);
    // Off: the occlusion light left the scene (lit programs no longer sample its history); on again: back.
    expect(occlusionLights()).toBe(0);
    env.setRender({ ao: 'gtao' });
    env.render(camera);
    expect(occlusionLights()).toBe(1);
    env.setRender({ ao: 'off' });
    env.render(camera);
    expect(occlusionLights()).toBe(0);
    // A render scale below 1 draws through a stack that upscales (no effects: not counted as post).
    env.setRender({ scale: 0.75 });
    env.render(camera);
    expect(built.at(-1)!.plan.upscale).toEqual({ filter: 'fsr1', scale: 0.75, most: 0.75 });
    expect(env.diagnostics()).toMatchObject({ post: false, render: { scale: 0.75, upscale: 'fsr1' } });
    // Another scale below 1 without dynamic resolution moves the built stack too (the key holds only "below 1").
    const built1 = built.length;
    env.setRender({ scale: 0.5 });
    env.render(camera);
    expect(built).toHaveLength(built1);
    expect(built.at(-1)!.scales).toEqual([0.5]);
    // Dynamic resolution keeps the upscale stage at scale 1 too: its changes rebuild nothing.
    env.setRender({ scale: 1, dynamic: true });
    env.setRender({ scale: 0.6 });
    env.setRender({ scale: 0.9 });
    env.render(camera);
    expect(built).toHaveLength(built1);
    expect(built.at(-1)!.scales).toEqual([0.5, 1, 0.6, 0.9]);
    // The largest scale it may step to goes with it: the stack's textures are made for that one.
    env.setRender({ scale: 0.6, most: 0.9 });
    env.setRender({ scale: 0.7 });
    expect(built.at(-1)!.scales).toEqual([0.5, 1, 0.6, 0.9, 0.6, 0.7]);
    expect(built.at(-1)!.most).toEqual([0.5, 1, 0.6, 0.9, 0.9, 0.9]);
    // Dynamic resolution off at scale 1: the stack goes (nothing else needs it).
    env.setRender({ scale: 1, dynamic: false });
    env.render(camera);
    expect(built.at(-1)!.disposed).toBe(true);
    expect(env.needsPipeline()).toBe(false);
    env.setRender({ dynamic: true });
    env.render(camera);
    expect(built.at(-1)!.plan.upscale).toEqual({ filter: 'fsr1', scale: 1, most: 1 });
    expect(env.needsPipeline()).toBe(true);
    env.dispose();
    expect(built[1]!.disposed).toBe(true);
  });

  it('a blend changes sky, fog, exposure and grading in place; different skies cross-fade as layers', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    const base = { sky: { mode: 'gradient' as const, topColor: '#4080ff' }, fog: { mode: 'linear' as const, color: '#ffffff', near: 10, far: 80 }, post: { grading: { contrast: 0.1 } } };
    env.set(base);
    env.render(camera);
    const dome = scene.children.find((o) => (o as THREE.Mesh).isMesh === true) as THREE.Mesh;
    const fog = scene.fog as THREE.Fog;
    expect(built).toHaveLength(1);
    // Mid-blend: the same dome and fog object, new numbers; the same post stack with new uniforms.
    env.setBlend({ sky: { mode: 'gradient', topColor: '#102040' }, fog: { mode: 'linear', color: '#808080', near: 5, far: 40 }, post: { exposure: 0.5, grading: { contrast: 0.3 } } });
    env.render(camera);
    expect(scene.children.filter((o) => (o as THREE.Mesh).isMesh === true)).toEqual([dome]);
    const u = ((dome.material as THREE.Material).userData as { skyUniforms: { top: { value: THREE.Color } } }).skyUniforms;
    expect(u.top.value.getHexString()).toBe('102040');
    expect(scene.fog).toBe(fog);
    expect([fog.color.getHexString(), fog.near, fog.far]).toEqual(['808080', 5, 40]);
    expect(renderer.toneMappingExposure).toBe(0.5);
    expect(built).toHaveLength(1);
    expect(built[0]!.params.at(-1)!.grading).toMatchObject({ contrast: 0.3 });
    // Two different skies: the one there stays below, the other over it, its opacity its share.
    env.setBlend({ skyLayers: [{ sky: { mode: 'gradient', topColor: '#102040' }, weight: 0.75 }, { sky: { mode: 'color', color: '#ff0000' }, weight: 0.25 }] });
    const layers = scene.children.filter((o) => (o as THREE.Mesh).isMesh === true) as THREE.Mesh[];
    expect(layers).toHaveLength(2);
    expect(layers.map((l) => (l.material as THREE.Material).opacity)).toEqual([1, 0.25]);
    expect(layers.map((l) => (l.material as THREE.Material).transparent)).toEqual([false, true]);
    expect(layers[0]).toBe(dome);
    // Back to the environment: one dome with the base colours, the base fog and exposure.
    env.setBlend(null);
    const back = scene.children.filter((o) => (o as THREE.Mesh).isMesh === true) as THREE.Mesh[];
    expect(back).toHaveLength(1);
    expect(((back[0]!.material as THREE.Material).userData as { skyUniforms: { top: { value: THREE.Color } } }).skyUniforms.top.value.getHexString()).toBe('4080ff');
    expect((scene.fog as THREE.Fog).far).toBe(80);
    expect(renderer.toneMappingExposure).toBe(1);
    env.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('lets a still view hold its picture but in the frames in which the look, the sun or something in view changes', () => {
    // A sky's light takes as many frames as its drawing takes time: none here, however busy the machine.
    vi.spyOn(performance, 'now').mockReturnValue(1000);
    let onScreen = false;
    const turns = { stamp: 0, over: (n: number) => n !== Number.POSITIVE_INFINITY || !onScreen, retire: (dispose: () => void) => dispose() };
    const env = createEnvironmentRenderer(Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true }, copyTextureToTexture: () => undefined }), new THREE.Scene(), { loadTexture: async () => null, ahead: { turns, toCome: () => [] } });
    const camera = new THREE.PerspectiveCamera();
    const base = { sky: { mode: 'gradient' as const, topColor: '#4080ff' }, post: { grading: { contrast: 0.1 } } };
    /** What the stack is told in this frame and in the two after it. */
    const holds = (): boolean[] => {
      const { holds: told } = built.at(-1) ?? { holds: [] };
      told.length = 0;
      for (let i = 0; i < 3; i += 1) env.render(camera);
      onScreen = true;
      return built.at(-1)!.holds.slice(-3);
    };
    env.set(base);
    expect(holds()).toEqual([false, true, true]);
    expect(holds()).toEqual([true, true, true]);
    env.setBlend({ ...base, fog: { mode: 'exp2', color: '#808080', density: 0.01 } });
    expect(holds()).toEqual([false, true, true]);
    // The project's own look changes below a blend: nothing of it is seen.
    env.set({ ...base, post: { exposure: 2, grading: { contrast: 0.1 } } });
    expect(holds()).toEqual([true, true, true]);
    env.setBlend(null);
    expect(holds()).toEqual([false, true, true]);
    env.setBlend(null);
    expect(holds()).toEqual([true, true, true]);
    env.setKeyLightDirection([0, -1, -1]);
    expect(holds()).toEqual([false, true, true]);
    env.setKeyLightDirection([0, -1, -1]);
    expect(holds()).toEqual([true, true, true]);
    env.setAnimating(true);
    expect(holds()).toEqual([false, false, false]);
    env.setAnimating(false);
    expect(holds()).toEqual([true, true, true]);
    // A sky's light is made again some frames after its last: until it is there the picture is not the last one.
    const lit = (topColor: string): boolean[] => {
      env.setBlend({ ...base, sky: { mode: 'gradient', topColor } });
      return holds();
    };
    expect(lit('#ff8040')).toEqual([false, true, true]);
    expect(lit('#80ff40')).toEqual([false, false, false]);
    env.dispose();
  });

  it('a blended sky has its light made again into the same map, only past the threshold, at most every 30th frame', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    const frames = (n: number): void => {
      for (let i = 0; i < n; i += 1) env.render(camera);
    };
    pmremBakes.length = 0;
    env.set({ sky: { mode: 'procedural', turbidity: 6, sunFromLight: false, sunElevation: 30 } });
    expect(pmremBakes).toEqual([]);
    frames(1);
    expect(pmremBakes).toEqual(['map', 'light']);
    const texture = scene.environment;
    frames(40);
    // Under the threshold (turbidity 0.5 %, the sun 0.3°): not made again, however many frames pass.
    env.setBlend({ sky: { mode: 'procedural', turbidity: 6.03, sunFromLight: false, sunElevation: 30.3 } });
    frames(60);
    expect(pmremBakes).toHaveLength(2);
    expect(env.diagnostics().iblRebakes).toBe(0);
    // Past it: once, after at most 30 frames, into the same map (the scene keeps the same texture).
    env.setBlend({ sky: { mode: 'procedural', turbidity: 7, sunFromLight: false, sunElevation: 30.3 } });
    frames(30);
    expect(pmremBakes).toEqual(['map', 'light', 'light']);
    expect(scene.environment).toBe(texture);
    expect(env.diagnostics().iblRebakes).toBe(1);
    // A new t every frame, each change small but adding up: against the numbers it was last made with, not the last frame's.
    for (let i = 1; i <= 90; i += 1) {
      env.setBlend({ sky: { mode: 'procedural', turbidity: 7 + i * 0.01, sunFromLight: false, sunElevation: 30.3 } });
      frames(1);
    }
    frames(30); // the ramp's last one lands
    const again = env.diagnostics().iblRebakes - 1;
    expect(again).toBeGreaterThanOrEqual(2);
    expect(again).toBeLessThanOrEqual(4);
    expect(pmremBakes.filter((b) => b === 'map')).toHaveLength(1);
    // Only fog and exposure change: nothing to make again.
    const before = pmremBakes.length;
    for (let i = 0; i < 60; i += 1) {
      env.setBlend({ sky: { mode: 'procedural', turbidity: 7.9, sunFromLight: false, sunElevation: 30.3 }, fog: { mode: 'exp2', color: '#808080', density: 0.01 + i * 0.001 }, post: { exposure: 1 - i * 0.01 } });
      frames(1);
    }
    expect(pmremBakes.length).toBe(before);
    // A gradient sky: the colours count in sRGB channels.
    env.setBlend(null);
    env.set({ sky: { mode: 'gradient', topColor: '#4080ff' } });
    frames(1);
    pmremBakes.length = 0;
    env.setBlend({ sky: { mode: 'gradient', topColor: '#4081ff' } });
    frames(40);
    expect(pmremBakes).toEqual([]);
    env.setBlend({ sky: { mode: 'gradient', topColor: '#4090ff' } });
    frames(30);
    expect(pmremBakes).toEqual(['light']);
    expect(scene.environment).toBe(texture);
    env.dispose();
  });

  it('sky input differences against the threshold', () => {
    const grey = [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    expect(skyInputsDiffer('gradient', grey, grey.map((v) => v + SKY_REBAKE_THRESHOLD.color * 0.9))).toBe(false);
    expect(skyInputsDiffer('gradient', grey, grey.map((v, i) => (i === 8 ? v + SKY_REBAKE_THRESHOLD.color * 1.1 : v)))).toBe(true);
    const sun = (deg: number): number[] => [Math.cos(THREE.MathUtils.degToRad(deg)), Math.sin(THREE.MathUtils.degToRad(deg)), 0];
    const proc = (t: number, deg: number): number[] => [t, 1.5, 0.005, 0.8, ...sun(deg)];
    expect(skyInputsDiffer('procedural', proc(6, 10), proc(6, 10.4))).toBe(false);
    expect(skyInputsDiffer('procedural', proc(6, 10), proc(6, 10.6))).toBe(true);
    expect(skyInputsDiffer('procedural', proc(6, 10), proc(6.05, 10))).toBe(false);
    expect(skyInputsDiffer('procedural', proc(6, 10), proc(6.1, 10))).toBe(true);
    // The clouds' coverage and density (after the sun) re-bake past a colour channel's step.
    expect(skyInputsDiffer('procedural', [...proc(6, 10), 0.4, 0.4], [...proc(6, 10), 0.405, 0.4])).toBe(false);
    expect(skyInputsDiffer('procedural', [...proc(6, 10), 0.4, 0.4], [...proc(6, 10), 0.4, 0.42])).toBe(true);
    // Nothing baked yet (no inputs): always a difference.
    expect(skyInputsDiffer('procedural', proc(6, 10), [])).toBe(true);
  });

  it('the stages built at low for a look without gas and with it', async () => {
    const { gpuPassHides } = await import('./gpu-pass-hides');
    const webgpu = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true } });
    let gas: { key: string } | null = null;
    const env = createEnvironmentRenderer(webgpu, new THREE.Scene(), { loadTexture: async () => null, fogMarch: () => gas as never });
    const camera = new THREE.PerspectiveCamera();
    env.set({ quality: 'low', post: {} });
    env.setRender({ temporal: true, scale: 0.667, dynamic: true });
    env.render(camera);
    // Without gas: the temporal upscale (its resolve and the scene pass's motion target), nothing over the picture.
    expect(Object.keys(gpuPassHides.presentStages())).toEqual(['antialias', 'motionTarget']);
    expect(built).toHaveLength(1);
    // Gas in the window and a fog box: the march and the volumes join; the rest is as without.
    gas = { key: 'low' };
    env.setFogVolumes([{ center: [0, 0, 0], size: [2, 2, 2], density: 0.5, color: '#ffffff' }]);
    env.render(camera);
    expect(Object.keys(gpuPassHides.presentStages())).toEqual(['fogMarch', 'fogVolumes', 'antialias', 'motionTarget']);
    expect(built).toHaveLength(2);
    expect(built[1]!.plan).toMatchObject({ aa: 'taau', ao: null, contactShadows: false, reflections: null, bloom: null, dof: null, underwater: null });
    env.dispose();
    expect(gpuPassHides.presentStages()).toEqual({});
  });

  it('a march at rest builds no stack again for what lights the scene, and one drawing fog does', () => {
    const webgpu = Object.assign(nodeRenderer(), { backend: { isWebGPUBackend: true } });
    const lights: THREE.Object3D[] = [];
    Object.assign(webgpu, { lighting: { getNode: () => ({ getLights: () => lights }) } });
    let near = false;
    const env = createEnvironmentRenderer(webgpu, new THREE.Scene(), { loadTexture: async () => null, fogMarch: (expected) => (near || expected === true ? ({ key: 'low' } as never) : null) });
    const camera = new THREE.PerspectiveCamera();
    env.set({ quality: 'low', post: {} });
    env.setRender({ temporal: true, scale: 0.667, dynamic: true });
    env.render(camera);
    expect(built).toHaveLength(1);
    for (let i = 0; i < 3; i += 1) {
      if (lights.length > 0) lights.pop();
      else lights.push(new VoxelIndoorLight());
      env.render(camera);
    }
    expect(built).toHaveLength(1);
    // The fog it draws now is lit by what lights the scene.
    near = true;
    env.render(camera);
    expect(built).toHaveLength(2);
    env.dispose();
  });

  it('fog volumes go to the pipeline as world boxes every frame (height falloff included)', () => {
    const env = createEnvironmentRenderer(nodeRenderer(), new THREE.Scene(), { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ sky: { mode: 'color', color: '#808080' }, post: { toneMapping: 'none' } });
    env.setFogVolumes([{ center: [1, 2, 3], size: [2, 4, 6], density: 0.5, color: '#ffffff', heightFalloff: 0.8 }]);
    env.render(camera);
    expect(built).toHaveLength(1);
    expect(built[0]!.plan.fogVolumes).toBe(true);
    expect(built[0]!.updates[0]).toEqual([{ min: [0, 0, 0], max: [2, 4, 6], color: '#ffffff', density: 0.5, falloff: 0.5, heightFalloff: 0.8 }]);
    env.dispose();
  });

  it('the fog volumes\' stack is built again when the first lamps come, and not for what they do nor when they go', async () => {
    const { ClusteredLights } = await import('./cluster-lights');
    const { ClusterGpu } = await import('./cluster-gpu');
    const { ClusterTextures } = await import('./cluster-pack');
    const clustered = new ClusteredLights(new ClusterGpu(new ClusterTextures()));
    const lights: THREE.Object3D[] = [new THREE.AmbientLight()];
    // The scene's lights as its last render left them (environment-nodes.ts postSceneLights).
    const renderer = Object.assign(nodeRenderer(), { lighting: { getNode: () => ({ getLights: () => lights }) } });
    const env = createEnvironmentRenderer(renderer, new THREE.Scene(), { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ sky: { mode: 'color', color: '#808080' }, post: { toneMapping: 'none' } });
    env.setFogVolumes([{ center: [1, 2, 3], size: [2, 4, 6], density: 0.5, color: '#ffffff' }]);
    const frames = (n: number): void => {
      for (let i = 0; i < n; i++) env.render(camera);
    };
    frames(5);
    expect(built).toHaveLength(1);
    lights.push(clustered);
    frames(5);
    expect(built).toHaveLength(2);
    // Its programs read all that lamps may be; once they are gone their lists are empty.
    clustered.layered = clustered.cookies = clustered.uncached = clustered.shadows = clustered.areas = true;
    frames(3);
    lights.pop();
    frames(3);
    lights.push(clustered);
    frames(3);
    expect(built).toHaveLength(2);
    expect(built.map((b) => b.disposed)).toEqual([true, false]);
    env.dispose();
    clustered.gpu.dispose();
  });

  it('without post, a colour or image sky is laid under the tone-mapped picture as it is (not post-processing)', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ sky: { mode: 'color', color: '#7ec8ff' } }); // AgX by default
    env.render(camera);
    expect(built).toHaveLength(1);
    expect(built[0]!.plan).toMatchObject({ displayBackground: 'color', samples: 4, bloom: null, grading: null, aa: 'none', fogVolumes: false });
    expect(env.diagnostics()).toMatchObject({ post: false, passes: [] });
    // No tone mapping: the renderer draws the frame itself.
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { toneMapping: 'none' } });
    env.render(camera);
    expect(built[0]!.disposed).toBe(true);
    expect(built).toHaveLength(1);
    expect(renderer.render).toHaveBeenCalledWith(scene, camera);
    // A level without MSAA: a plain scene pass without it.
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { toneMapping: 'none' } });
    env.setQuality({ id: 'lean', msaa: 0 });
    env.render(camera);
    expect(built).toHaveLength(2);
    expect(built[1]!.plan).toMatchObject({ samples: 0, displayBackground: null });
    // Under a render scale or dynamic resolution (even at scale 1) a colour sky stays a display colour, as the
    // Scene view (always at full resolution) shows it.
    env.setQuality(null);
    env.set({ sky: { mode: 'color', color: '#7ec8ff' } });
    env.setRender({ scale: 1, dynamic: true });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ displayBackground: 'color', upscale: { scale: 1 } });
    env.setRender({ scale: 0.5, dynamic: false });
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ displayBackground: 'color' });
    env.dispose();
  });

  it('a loaded auto-exposure camera keeps the scene in the stack (its colour sky laid under it as without, MSAA kept); none: as before, at the look\'s exposure', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { exposure: 0.7 } });
    env.setExposure(null, false);
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ displayBackground: 'color' });
    expect(renderer.toneMappingExposure).toBe(0.7);
    expect(env.diagnostics().exposure).toMatchObject({ value: 0.7, target: null, metering: false, readings: 0 });
    // Loaded but not on screen: the stack is built for the meter (the sky drawn as without it), nothing metered, exposure fixed.
    env.setExposure(null, true);
    env.render(camera);
    expect(built.at(-1)!.plan).toMatchObject({ displayBackground: 'color', samples: 4 });
    expect(env.diagnostics()).toMatchObject({ post: false, exposure: { metering: true } });
    expect(renderer.toneMappingExposure).toBe(0.7);
    const count = built.length;
    // Switching to the camera that adapts builds nothing; the range starts at the fixed exposure.
    env.setExposure({ auto: 1, min: 0.125, max: 2, brighten: 1, darken: 3, center: 1, compensation: 0 }, true);
    env.render(camera);
    expect(built).toHaveLength(count);
    expect(renderer.toneMappingExposure).toBe(0.7);
    env.dispose();
  });

  it('a measurement\'s frame without the stack draws the stack\'s plain frame instead, and reads no exposure meter', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    // No stack: the scene drawn straight, the same either way.
    expect(env.drawsStack()).toBe(false);
    env.render(camera, true);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(built).toHaveLength(0);
    // A stack with an adapting camera: the meter is asked each frame the stack draws, never in a hidden frame.
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { exposure: 0.7 } });
    env.setExposure({ auto: 1, min: 0.125, max: 2, brighten: 1, darken: 3, center: 1, compensation: 0 }, true);
    env.render(camera);
    expect(env.drawsStack()).toBe(true);
    const rec = built.at(-1)!;
    expect([rec.renders, rec.plainRenders, rec.meterAsks]).toEqual([1, 0, 1]);
    env.render(camera, true);
    env.render(camera, true);
    expect([rec.renders, rec.plainRenders, rec.meterAsks]).toEqual([1, 2, 1]);
    // Shown again: the stack, and nothing rebuilt.
    env.render(camera);
    expect([rec.renders, rec.plainRenders, rec.meterAsks]).toEqual([2, 2, 2]);
    expect(built.at(-1)).toBe(rec);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    env.dispose();
    expect(env.drawsStack()).toBe(false);
  });

  it('a stack goes once the one in its place has drawn (they share programs), and at once when none takes it', () => {
    const renderer = nodeRenderer();
    const scene = new THREE.Scene();
    const env = createEnvironmentRenderer(renderer, scene, { loadTexture: async () => null });
    const camera = new THREE.PerspectiveCamera();
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { exposure: 1, bloom: { enabled: true, strength: 0.4, radius: 0.5, threshold: 0.8 } } });
    env.render(camera);
    expect(pipelineEvents).toEqual(['build:0', 'draw:0']);
    // The exposure meter reads the stack there is.
    env.setExposure({ auto: 1, min: 0.125, max: 2, brighten: 1, darken: 3, center: 1, compensation: 0 }, true);
    env.render(camera);
    expect(pipelineEvents).toEqual(['build:0', 'draw:0', 'draw:0']);
    pipelineEvents.length = 0;
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { exposure: 1, antialias: 'fxaa', bloom: { enabled: true, strength: 0.4, radius: 0.5, threshold: 0.8 } } });
    env.render(camera);
    expect(pipelineEvents).toEqual(['build:1', 'draw:1', 'dispose:0']);
    expect(built[0]!.disposed).toBe(true);
    expect(built[1]!.disposed).toBe(false);
    // Turning off bloom, tone mapping, and metering switches to no pipeline and disposes the previous one.
    env.setExposure(null, false);
    env.set({ sky: { mode: 'color', color: '#7ec8ff' }, post: { exposure: 1, toneMapping: 'none' } });
    env.render(camera);
    expect(env.drawsStack()).toBe(false);
    expect(pipelineEvents).toEqual(['build:1', 'draw:1', 'dispose:0', 'dispose:1']);
    env.dispose();
  });

  describe('a look that switches its effects while frames are drawn', () => {
    const bloom = { enabled: true, strength: 0.4, radius: 0.4, threshold: 0.9 };
    const dof = { enabled: true, focus: 12, aperture: 0.002, maxBlur: 0.01 };
    /** A renderer of the environment past its first picture, with `toCome` the looks the game may go to. */
    const playing = (toCome: { post?: object }[] = [], textures: Record<string, THREE.Texture | null> = {}) => {
      let onScreen = false;
      const ahead = { turns: { stamp: 0, over: (n: number) => n !== Number.POSITIVE_INFINITY || !onScreen, retire: (dispose: () => void) => dispose() }, toCome: () => toCome as never[] };
      const env = createEnvironmentRenderer(nodeRenderer(), new THREE.Scene(), { loadTexture: async (id) => textures[id] ?? null, ahead });
      const camera = new THREE.PerspectiveCamera();
      const draw = (post?: object): void => {
        if (post !== undefined) env.set({ quality: 'high', post });
        env.render(camera);
        onScreen = true;
      };
      return { env, camera, draw, leave: () => void (onScreen = false) };
    };

    it('is drawn by the stack there is once that had them; with nothing on the screen a stack holds what is drawn', () => {
      const { env, draw, leave } = playing();
      draw({ antialias: 'fxaa' });
      expect(built[0]!.plan).toMatchObject({ bloom: null, dof: null, grading: null });
      draw({ antialias: 'fxaa', bloom, grading: { contrast: 0.1 } });
      expect(built).toHaveLength(2);
      draw({ antialias: 'fxaa' });
      expect(built[1]!.params.at(-1)).toMatchObject({ bloom: null, dof: null, grading: null });
      draw({ antialias: 'fxaa', bloom: { ...bloom, strength: 0.9 } });
      expect(built[1]!.params.at(-1)).toMatchObject({ bloom: { strength: 0.9 }, grading: null });
      // One more than it had: another stack, with all of them.
      draw({ antialias: 'fxaa', dof });
      expect(built).toHaveLength(3);
      expect(built[2]!.plan).toMatchObject({ bloom: { radius: 0.4 }, dof: { focus: 12 }, grading: { contrast: 0 } });
      expect(built[2]!.params.at(-1)).toMatchObject({ bloom: null, dof: { focus: 12 }, grading: null });
      leave();
      draw({ antialias: 'fxaa', bloom });
      expect(built).toHaveLength(4);
      expect(built[3]!.plan).toMatchObject({ bloom: { strength: 0.4 }, dof: null, grading: null });
      env.dispose();
    });

    it('is drawn by the stack there is from the first time where the game may go to it as it stands', () => {
      const { env, draw } = playing([{ post: { bloom } }, {}, { post: { dof, vignette: { enabled: true } } }]);
      draw({ antialias: 'fxaa' });
      expect(built[0]!.params.at(-1)).toMatchObject({ bloom: null, dof: null, grading: null });
      draw({ antialias: 'fxaa', bloom });
      draw({ antialias: 'fxaa', dof, vignette: { enabled: true, darkness: 0.3 } });
      expect(built).toHaveLength(1);
      expect(built[0]!.params.at(-1)).toMatchObject({ bloom: null, dof: { focus: 12 }, grading: { vignette: 0.3 } });
      env.dispose();
    });

    it('has the occlusion of a look to come at rest, but where the settings or the quality level leave it out of every look', () => {
      const occluded = { antialias: 'fxaa', ssao: { enabled: true, radius: 0.3, intensity: 0.8 } };
      const { env, draw } = playing([{ post: occluded }]);
      const last = (): (typeof built)[number] => built.at(-1)!;
      draw({ antialias: 'fxaa' });
      expect([last().plan.ao?.kind, last().params.at(-1)!.ao]).toEqual(['gtao', null]);
      draw(occluded);
      expect(last().params.at(-1)!.ao).toEqual({ radius: 0.3, intensity: 0.8 });
      draw({ antialias: 'fxaa' });
      expect([built.length, last().params.at(-1)!.ao]).toEqual([1, null]);
      env.setRender({ ao: 'off' });
      draw();
      expect([built.length, last().plan.ao]).toEqual([2, null]);
      env.setRender({ ao: 'ssao' });
      draw();
      expect([built.length, last().plan.ao?.kind]).toEqual([3, 'ssao']);
      env.setQuality(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'medium'));
      draw();
      expect([built.length, last().plan.ao]).toEqual([4, null]);
      env.dispose();
    });

    it('puts its numbers and its colour table into the stack there is; the table there stays until the next is read', async () => {
      const [a, b] = [new THREE.Texture(), new THREE.Texture()];
      const { env, draw } = playing([], { a, b });
      const settle = (): Promise<void> => new Promise((r) => setTimeout(r));
      const look = (lut: string | undefined, radius: number, focus: number): object => ({ grading: { contrast: 0.1, ...(lut !== undefined ? { lut } : {}) }, ssao: { enabled: true, radius }, dof: { ...dof, focus } });
      draw(look('a', 0.5, 12));
      expect(built[0]!.luts).toEqual([]);
      await settle();
      expect(built[0]!.luts.map((t) => t?.source)).toEqual([a.source]);
      draw(look('b', 0.9, 30));
      expect(built[0]!.luts).toHaveLength(1);
      expect(built[0]!.params.at(-1)).toMatchObject({ ao: { radius: 0.9 }, dof: { focus: 30 } });
      await settle();
      expect(built[0]!.luts.map((t) => t?.source)).toEqual([a.source, b.source]);
      // None, and one that cannot be read: no table.
      draw(look(undefined, 0.9, 30));
      draw(look('gone', 0.9, 30));
      await settle();
      expect(built[0]!.luts.slice(2)).toEqual([null, null]);
      expect(built).toHaveLength(1);
      env.dispose();
    });

    it('is focused where the view has its target, as far as it has one, by a number a frame', () => {
      const { env, camera, draw } = playing();
      const focused = (): number | undefined => built[0]!.params.at(-1)?.dof?.focus;
      draw({ antialias: 'fxaa', dof: { ...dof, followTarget: true } });
      // Nothing is followed yet: the look's own distance.
      expect(built[0]!.plan.dof).toMatchObject({ focus: 12 });
      env.setFocus({ distance: 6, share: 1 }, camera);
      draw();
      expect(focused()).toBe(6);
      // Halfway through a blend to a camera that follows nothing.
      env.setFocus({ distance: 6, share: 0.5 }, camera);
      draw();
      expect(focused()).toBe(9);
      env.setFocus(null, camera);
      draw();
      expect(focused()).toBe(12);
      // A look that does not ask for it keeps its own distance.
      env.setFocus({ distance: 6, share: 1 }, camera);
      draw({ antialias: 'fxaa', dof });
      expect(focused()).toBe(12);
      expect(built).toHaveLength(1);
      env.dispose();
    });

    it('fog volumes that leave with their scene and come with another are drawn by the stack there is', () => {
      const { env, draw } = playing();
      const mist = [{ center: [0, 0, 0] as const, size: [2, 2, 2] as const, density: 0.5, color: '#ffffff' }];
      draw({ antialias: 'fxaa', bloom });
      env.setFogVolumes(mist);
      draw();
      expect(built).toHaveLength(2);
      env.setFogVolumes([]);
      draw();
      expect(built[1]!.updates.at(-1)).toEqual([]);
      env.setFogVolumes(mist);
      draw();
      expect(built).toHaveLength(2);
      env.dispose();
    });
  });
});
