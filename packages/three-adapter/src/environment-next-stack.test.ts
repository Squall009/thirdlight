/**
 * A look with other picture effects comes in beside the frames: its stack is built and its passes gone through while
 * the one there is goes on being drawn, everything in view is made for it where the scene's programs are others, and
 * then it takes over. three's pipeline needs a live renderer, so a recorder stands for it; which stack draws each
 * frame, when, and with which of the screen's lights is this engine's own.
 */
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PostLike } from './environment';
import type { PostPlan, Precompile } from './environment-nodes';

/** What happened, in order. */
const events: string[] = [];
interface Stack {
  readonly plan: PostPlan;
  /** Rehearsals until its passes have all their programs. */
  left: number;
  readonly tones: THREE.ToneMapping[];
}
const stacks: Stack[] = [];
/** Rehearsals the next stacks take. */
let rehearsals = 2;

vi.mock('./environment-nodes', async (importOriginal) => {
  const real = await importOriginal<typeof import('./environment-nodes')>();
  return {
    ...real,
    buildPostPipeline: (renderer: { toneMapping: THREE.ToneMapping }, scene: THREE.Scene, _camera: unknown, plan: PostPlan) => {
      const n = stacks.length;
      const s: Stack = { plan, left: rehearsals, tones: [] };
      stacks.push(s);
      events.push(`build ${n}`);
      return {
        passes: ['render', ...(plan.ao ? ['ssao'] : []), ...(plan.bloom ? ['bloom'] : []), ...(plan.dof ? ['dof'] : [])],
        update: () => undefined,
        setLut: () => undefined,
        setSize: () => undefined,
        setScale: () => undefined,
        internalSize: () => null,
        temporalHolding: () => null,
        setTemporalHold: () => undefined,
        meterSource: () => null,
        setParams: () => undefined,
        rehearse: () => {
          events.push(`rehearse ${n}`);
          return (s.left -= 1) <= 0;
        },
        compileAsync: (_camera: unknown, objects: readonly THREE.Object3D[]): Precompile => {
          events.push(`compile ${n}: ${objects.map((o) => o.name).join(' ')} under ${lightsOf(scene)}`);
          return real.SETTLED_PRECOMPILE;
        },
        render: () => {
          s.tones.push(renderer.toneMapping);
          events.push(`draw ${n} under ${lightsOf(scene)}`);
        },
        renderPlain: () => undefined,
        dispose: () => void events.push(`dispose ${n}`),
      };
    },
  };
});

const { createEnvironmentRenderer } = await import('./environment');
const { NextPicture } = await import('./next-picture');

/** The screen's own lights that are in the scene and lit: which of its histories a stack feeds. */
const lightsOf = (scene: THREE.Scene): string =>
  scene.children
    .filter((o) => (o as THREE.Light).isLight === true && o.visible)
    .map((o) => o.constructor.name)
    .join('+') || 'none';

function playing() {
  const scene = new THREE.Scene();
  for (const name of ['a', 'b']) scene.add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()), { name }));
  const camera = new THREE.PerspectiveCamera();
  camera.position.z = 5;
  camera.updateMatrixWorld();
  /** Groups asked for and not compiled yet. */
  const waiting: { group: readonly THREE.Object3D[]; done: () => void }[] = [];
  const turns = { underway: false, ahead: <T>(take: () => T): T => take(), aheadHolds: () => true, land: () => void events.push('land'), noneAhead: () => void events.push('give up') };
  let asked = 0;
  const next = new NextPicture({ turns, build: (groups, done) => void waiting.push(...groups.map((group) => ({ group, done }))), besides: () => [], landed: () => undefined, drawAgain: () => (asked += 1) });
  let onScreen = false;
  const ahead = { next, turns: { stamp: 0, over: (n: number) => n !== Number.POSITIVE_INFINITY || !onScreen, retire: (dispose: () => void) => dispose() }, toCome: () => [] };
  const renderer = { isWebGPURenderer: true, backend: { isWebGPUBackend: true }, toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, samples: 4, getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget: () => undefined, render: () => void events.push(`draw canvas under ${lightsOf(scene)}`) };
  const env = createEnvironmentRenderer(renderer as unknown as WebGPURenderer, scene, { loadTexture: async () => null, ahead, onChange: () => (asked += 1) });
  /** A frame with the look `post`, or the one before; what happened in it. */
  const frame = (post?: PostLike): string[] => {
    if (post !== undefined) env.set({ quality: 'high', post });
    events.length = 0;
    env.render(camera);
    onScreen = true;
    return [...events];
  };
  /** The groups asked for are compiled. */
  const compile = (): string[] => {
    events.length = 0;
    for (const w of waiting.splice(0)) {
      next.take(w.group);
      w.done();
    }
    return [...events];
  };
  return { env, scene, camera, frame, compile, waiting, next, asked: () => asked };
}

const SMAA: PostLike = { antialias: 'smaa' };
const BLOOM: PostLike = { antialias: 'smaa', bloom: { enabled: true } };
const OCCLUDED: PostLike = { antialias: 'smaa', ssao: { enabled: true } };

afterEach(() => {
  events.length = 0;
  stacks.length = 0;
  rehearsals = 2;
});

describe('a look with other picture effects', () => {
  it('is drawn once its own passes have their programs, the look before it until then', () => {
    const p = playing();
    expect(p.frame(SMAA)).toEqual(['build 0', 'draw 0 under ReflectionsLight+ContactShadowsLight']);
    expect(p.frame(BLOOM)).toEqual(['build 1', 'rehearse 1', 'draw 0 under ReflectionsLight+ContactShadowsLight']);
    const asked = p.asked();
    // Ready: nothing of the scene is another program for it, so it draws with the lights there are.
    expect(p.frame()).toEqual(['rehearse 1', 'draw 1 under ReflectionsLight+ContactShadowsLight', 'dispose 0']);
    expect(asked, 'a view drawn on demand draws on until then').toBeGreaterThan(0);
    expect(p.waiting).toHaveLength(0);
    expect(p.frame()).toEqual(['draw 1 under ReflectionsLight+ContactShadowsLight']);
    p.env.dispose();
  });

  it("with other lights of the screen has everything in view made for it as well, under its own and not the shown ones'", () => {
    const p = playing();
    p.frame(SMAA);
    const shown = 'ReflectionsLight+ContactShadowsLight';
    const own = 'ReflectionsLight+ScreenSpaceOcclusion+ContactShadowsLight';
    expect(p.frame(OCCLUDED)).toEqual(['build 1', 'rehearse 1', `draw 0 under ${shown}`]);
    expect(p.frame()).toEqual(['rehearse 1', `draw 0 under ${shown}`]);
    expect(p.waiting.flatMap((w) => w.group.map((o) => o.name))).toEqual(['a', 'b']);
    // However long that takes.
    for (let i = 0; i < 3; i += 1) expect(p.frame().at(-1)).toBe(`draw 0 under ${shown}`);
    expect(p.compile()).toEqual([`compile 1: a b under ${own}`]);
    expect(lightsOf(p.scene)).toBe(shown);
    expect(p.frame().slice(-3)).toEqual(['land', `draw 1 under ${own}`, 'dispose 0']);
    expect(p.scene.children.filter((o) => (o as THREE.Light).isLight === true), 'the lights of the one before are gone').toHaveLength(3);
    expect(p.next.counts).toEqual({ landed: 1, dropped: 0 });
    p.env.dispose();
  });

  it('that goes before it came leaves the stack there is, and one after it is begun afresh', () => {
    const p = playing();
    p.frame(SMAA);
    p.frame(OCCLUDED);
    p.frame();
    expect(p.waiting).toHaveLength(1);
    expect(p.frame(SMAA)).toEqual(['give up', 'dispose 1', 'draw 0 under ReflectionsLight+ContactShadowsLight']);
    expect(p.compile(), 'what was asked for is not made any more').toEqual([]);
    expect(p.scene.children.filter((o) => (o as THREE.Light).isLight === true)).toHaveLength(2);
    // Another one in its place while it is on its way.
    expect(p.frame(OCCLUDED)[0]).toBe('build 2');
    expect(p.frame(BLOOM)).toEqual(['give up', 'dispose 2', 'build 3', 'rehearse 3', 'draw 0 under ReflectionsLight+ContactShadowsLight']);
    expect(p.frame().slice(-2)).toEqual(['draw 3 under ReflectionsLight+ContactShadowsLight', 'dispose 0']);
    p.env.dispose();
  });

  it('keeps each stack to the tone curve it was built with', () => {
    const p = playing();
    p.frame({ ...SMAA, toneMapping: 'aces' });
    p.frame({ ...BLOOM, toneMapping: 'agx' });
    p.frame();
    p.frame();
    expect(stacks.map((s) => s.tones)).toEqual([
      [THREE.ACESFilmicToneMapping, THREE.ACESFilmicToneMapping],
      [THREE.AgXToneMapping, THREE.AgXToneMapping],
    ]);
    p.env.dispose();
  });

  it('is there with the next frame where nothing is on the screen, the quality changes, or a frame is asked for whole', () => {
    const p = playing();
    p.frame(SMAA);
    p.env.set({ quality: 'high', post: OCCLUDED });
    p.env.atOnce();
    expect(p.frame()).toEqual(['build 1', 'draw 1 under ReflectionsLight+ScreenSpaceOcclusion+ContactShadowsLight', 'dispose 0']);
    p.env.set({ quality: 'high', post: SMAA });
    p.env.setQuality('medium');
    const changed = p.frame();
    expect([changed[0], changed.at(-1)]).toEqual(['build 2', 'dispose 1']);
    expect(changed.some((e) => e.startsWith('rehearse'))).toBe(false);
    // One that is on its way comes at once as well, the one that was made for it.
    p.env.setQuality(null);
    p.frame();
    const at = stacks.length;
    expect(p.frame(BLOOM).slice(0, 2)).toEqual([`build ${at}`, `rehearse ${at}`]);
    p.env.atOnce();
    expect(p.frame()).toEqual([`draw ${at} under ReflectionsLight+ContactShadowsLight`, `dispose ${at - 1}`]);
    p.env.dispose();
  });

  it('follows another camera: what is drawn at once, what is to come from its start', () => {
    const p = playing();
    const lights = 'ReflectionsLight+ContactShadowsLight';
    p.frame(SMAA);
    p.frame(BLOOM);
    const other = new THREE.PerspectiveCamera();
    events.length = 0;
    p.env.render(other);
    expect(events).toEqual(['build 2', 'dispose 1', 'rehearse 2', 'build 3', `draw 3 under ${lights}`, 'dispose 0']);
    events.length = 0;
    p.env.render(other);
    expect(events).toEqual(['rehearse 2', `draw 2 under ${lights}`, 'dispose 3']);
    p.env.dispose();
  });
});
