/**
 * A draw into a target of its own puts the renderer's target and outputs aside and back: made while a scene pass's
 * outputs are still set on the renderer (a precompile holds them between frames), it must draw with the outputs of
 * its own target, else three builds its program with an empty output struct and the render context is dropped. The
 * renderer here records what is set when each draw is made, as three's renderer would read it.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { ExposureMeter } from './exposure-meter';
import { drawIntoOwnTarget, putBackOnThrow } from './own-target-draw';
import { FarBrickPalette } from './voxel-far-palette';
import type { VoxelSurface } from './voxel-surface';

interface Drawn {
  readonly target: THREE.RenderTarget | null;
  readonly face: number;
  readonly level: number;
  readonly mrt: unknown;
}

/** A renderer that keeps a target, face, level and outputs as three's does, records them at each draw, and reads back zeros. */
function recordingRenderer(target: THREE.RenderTarget | null, mrt: unknown) {
  const state = { target, face: 0, level: 0, mrt };
  const drawn: Drawn[] = [];
  const renderer = {
    getRenderTarget: () => state.target,
    getActiveCubeFace: () => state.face,
    getActiveMipmapLevel: () => state.level,
    setRenderTarget(t: THREE.RenderTarget | null, face = 0, level = 0): void {
      state.target = t;
      state.face = face;
      state.level = level;
    },
    getMRT: () => state.mrt,
    setMRT(m: unknown): void {
      state.mrt = m;
    },
    render(): void {
      drawn.push({ target: state.target, face: state.face, level: state.level, mrt: state.mrt });
    },
    readRenderTargetPixelsAsync: async (t: THREE.RenderTarget, _x: number, _y: number, w: number, h: number): Promise<ArrayBufferView> => (t.texture.type === THREE.FloatType ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4)),
  };
  return { renderer, state, drawn };
}

/** The scene pass as a precompile holds it: a target with the scene's two outputs, and those outputs set. */
function scenePass(): { target: THREE.RenderTarget; mrt: unknown } {
  const target = new THREE.RenderTarget(64, 32, { count: 2 });
  target.textures[0]!.name = 'output';
  target.textures[1]!.name = 'velocity';
  const mrt = TSL.mrt({ output: TSL.vec4(1), velocity: TSL.vec4(0) });
  return { target, mrt };
}

describe('a draw into a target of its own', () => {
  it('draws the far palette with no outputs into its own target while the scene pass holds its two, and leaves them as found', async () => {
    const scene = scenePass();
    const { renderer, state, drawn } = recordingRenderer(scene.target, scene.mrt);
    const surface = { tableUploads: 0, farColour: () => TSL.vec3(0.5) } as unknown as VoxelSurface;
    const palette = new FarBrickPalette(surface);
    await palette.update(renderer);
    // The words once (where each lands) and the colours.
    expect(drawn.length).toBe(2);
    for (const d of drawn) {
      expect(d.target).not.toBe(scene.target);
      expect(d.target?.textures.length).toBe(1);
      expect(d.mrt).toBeNull();
    }
    expect(state.target).toBe(scene.target);
    expect(state.mrt).toBe(scene.mrt);
    palette.dispose();
  });

  it('meters the exposure into its two grids with no outputs, the scene pass held as it was', () => {
    const scene = scenePass();
    const { renderer, state, drawn } = recordingRenderer(scene.target, scene.mrt);
    const meter = new ExposureMeter();
    meter.measure(renderer, { scene: new THREE.Texture(), background: null });
    expect(drawn.length).toBe(2);
    expect(drawn[0]!.target).not.toBe(drawn[1]!.target);
    expect(drawn.every((d) => d.mrt === null && d.target !== scene.target)).toBe(true);
    expect(state.target).toBe(scene.target);
    expect(state.mrt).toBe(scene.mrt);
    meter.dispose();
  });

  it('reuses a single WebGPU readback buffer across paced exposure readings', async () => {
    const scene = scenePass();
    const { renderer } = recordingRenderer(scene.target, scene.mrt);
    let created = 0;
    let destroyed = 0;
    const raw = new Float32Array(2048 / 4);
    const gpuTex = {};
    const gpu = Object.assign(renderer, {
      backend: {
        isWebGPUBackend: true,
        get: () => ({ texture: gpuTex }),
        device: {
          createBuffer: () => {
            created += 1;
            return {
              mapAsync: () => Promise.resolve(),
              getMappedRange: () => raw.buffer,
              unmap: () => undefined,
              destroy: () => {
                destroyed += 1;
              },
            };
          },
          createCommandEncoder: () => ({
            copyTextureToBuffer: () => undefined,
            finish: () => ({}),
          }),
          queue: { submit: () => undefined },
        },
      },
    });
    const meter = new ExposureMeter();
    meter.measure(gpu, { scene: new THREE.Texture(), background: null });
    await Promise.resolve();
    await Promise.resolve();
    expect(created).toBe(1);
    expect(destroyed).toBe(0);
    expect(meter.readings).toBe(1);
    // Immediate call within 50 ms is skipped.
    meter.measure(gpu, { scene: new THREE.Texture(), background: null });
    expect(created).toBe(1);
    expect(meter.readings).toBe(1);
    meter.dispose();
    expect(destroyed).toBe(1);
  });

  it('gives a draw its own outputs, layer and level, and puts back the target, face, level and outputs found, also when the draw throws', () => {
    const before = new THREE.RenderTarget(8, 8);
    const { renderer, state, drawn } = recordingRenderer(before, 'scene outputs');
    renderer.setRenderTarget(before, 3, 1);
    const own = new THREE.RenderTarget(4, 4, { depth: 6 });
    const got = drawIntoOwnTarget(renderer, own, () => (renderer.render(), 7), { face: 5, level: 2, mrt: 'own outputs' });
    expect(got).toBe(7);
    expect(drawn).toEqual([{ target: own, face: 5, level: 2, mrt: 'own outputs' }]);
    expect(state).toEqual({ target: before, face: 3, level: 1, mrt: 'scene outputs' });
    expect(() =>
      drawIntoOwnTarget(renderer, own, () => {
        renderer.render();
        throw new Error('lost device');
      }),
    ).toThrow('lost device');
    expect(drawn[1]).toEqual({ target: own, face: 0, level: 0, mrt: null });
    expect(state).toEqual({ target: before, face: 3, level: 1, mrt: 'scene outputs' });
  });

  it('puts the renderer back when a frame throws inside its scene pass, and leaves a frame that ends alone', () => {
    const scene = scenePass();
    const drawn = new THREE.Scene();
    const { renderer, state } = recordingRenderer(null, null);
    const three = Object.assign(renderer, { toneMapping: THREE.ACESFilmicToneMapping as THREE.ToneMapping, outputColorSpace: THREE.SRGBColorSpace as string, contextNode: null as unknown });
    const pass = (): void => {
      three.toneMapping = THREE.NoToneMapping;
      three.outputColorSpace = THREE.LinearSRGBColorSpace;
      three.contextNode = 'the pass';
      three.setRenderTarget(scene.target);
      three.setMRT(scene.mrt);
    };
    expect(() =>
      putBackOnThrow(three, drawn, () => {
        pass();
        throw new Error('a draw failed');
      }),
    ).toThrow('a draw failed');
    expect(state).toEqual({ target: null, face: 0, level: 0, mrt: null });
    expect([three.toneMapping, three.outputColorSpace, three.contextNode]).toEqual([THREE.ACESFilmicToneMapping, THREE.SRGBColorSpace, null]);
    putBackOnThrow(three, drawn, pass);
    expect(state.target).toBe(scene.target);
  });

  it('puts the scene and the way it is drawn back when a frame throws inside a shadow pass, which draws everything black', () => {
    const { renderer } = recordingRenderer(null, null);
    const clear = { color: new THREE.Color('#204060'), alpha: 1 };
    let way: unknown = null;
    const three = Object.assign(renderer, {
      getRenderObjectFunction: () => way,
      setRenderObjectFunction: (fn: unknown) => void (way = fn),
      getClearColor: (into: THREE.Color) => into.copy(clear.color),
      getClearAlpha: () => clear.alpha,
      setClearColor: (color: THREE.Color, alpha: number) => void ((clear.color = color.clone()), (clear.alpha = alpha)),
    });
    const drawn = new THREE.Scene();
    drawn.name = 'the level';
    const sky = (drawn.background = new THREE.Color('#88aaff'));
    expect(() =>
      putBackOnThrow(three, drawn, () => {
        three.setRenderObjectFunction('as shadows');
        three.setClearColor(new THREE.Color(0), 0);
        drawn.name = 'Shadow Map';
        drawn.background = null;
        drawn.overrideMaterial = new THREE.MeshBasicMaterial();
        throw new Error('a caster failed');
      }),
    ).toThrow('a caster failed');
    expect([drawn.name, drawn.background, drawn.overrideMaterial, way]).toEqual(['the level', sky, null, null]);
    expect([clear.color.getHexString(), clear.alpha]).toEqual(['204060', 1]);
  });
});
