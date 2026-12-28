/**
 * A look with other picture effects comes in beside the frames: its stack is built and its passes gone through while
 * the one there is goes on being drawn, everything in view is made for it where the scene's programs are others, and
 * then it takes over. three's pipeline needs a live renderer, so a recorder stands for it; which stack draws each
 * frame, when, and with which of the screen's lights is this engine's own.
 */
import { DEFAULT_QUALITY_LEVELS, qualityLevelOf } from '@thirdlight/project-model';
import type { ExposureLook } from '@thirdlight/runtime';
import * as THREE from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { settled } from './compute-device-fixture';
import type { PictureBeside, PostLike } from './environment';
import type { PostPlan, Precompile } from './environment-nodes';

/** What happened, in order. */
const events: string[] = [];
interface Stack {
  readonly plan: PostPlan;
  /** Rehearsals until its passes have all their programs. */
  left: number;
  readonly tones: THREE.ToneMapping[];
  readonly exposures: number[];
  /** What the driver has yet to make for its own passes. */
  readonly driver: Promise<void>[];
}
const stacks: Stack[] = [];
/** Rehearsals the next stacks take. */
let rehearsals = 2;
/** The scene's lights, once a compile or a frame looked through its draws, and those that are read now (three's lights node). */
const lit: { scene: THREE.Object3D[]; read: THREE.Object3D[] } = { scene: [], read: [] };

vi.mock('./environment-nodes', async (importOriginal) => {
  const real = await importOriginal<typeof import('./environment-nodes')>();
  return {
    ...real,
    buildPostPipeline: (renderer: { toneMapping: THREE.ToneMapping; toneMappingExposure: number }, scene: THREE.Scene, _camera: unknown, plan: PostPlan) => {
      const n = stacks.length;
      const s: Stack = { plan, left: rehearsals, tones: [], exposures: [], driver: [] };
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
        makeOwn: () => {
          events.push(`own ${n} by ${lit.read.length} lights`);
          s.tones.push(renderer.toneMapping);
          return s.driver;
        },
        compileAsync: (_camera: unknown, objects: readonly THREE.Object3D[] = scene.children.filter((o) => (o as THREE.Mesh).isMesh)): Precompile => {
          lit.read = lit.scene;
          events.push(`compile ${n}: ${objects.map((o) => o.name).join(' ')} under ${lightsOf(scene)}`);
          return real.SETTLED_PRECOMPILE;
        },
        render: () => {
          lit.read = lit.scene;
          s.tones.push(renderer.toneMapping);
          s.exposures.push(renderer.toneMappingExposure);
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

/** A game past its first picture; `toCome`: the looks it may go to as it stands. */
function playing(toCome: { post?: PostLike }[] = []) {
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
  const ahead = { next, turns: { stamp: 0, over: (n: number) => n !== Number.POSITIVE_INFINITY || !onScreen, retire: (dispose: () => void) => dispose() }, toCome: () => toCome };
  const renderer = { isWebGPURenderer: true, backend: { isWebGPUBackend: true }, lighting: { getNode: () => ({ getLights: () => lit.read }) }, toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, samples: 4, getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget: () => undefined, render: () => void events.push(`draw canvas under ${lightsOf(scene)}`) };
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
  return { env, scene, camera, frame, compile, waiting, next, asked: () => asked, shown: () => void (onScreen = true) };
}

const SMAA: PostLike = { antialias: 'smaa' };
const BLOOM: PostLike = { antialias: 'smaa', bloom: { enabled: true } };
const OCCLUDED: PostLike = { antialias: 'smaa', ssao: { enabled: true } };
/** No effects: nothing feeds the screen's lights. */
const PLAIN: PostLike = {};

afterEach(() => {
  events.length = 0;
  stacks.length = 0;
  rehearsals = 2;
  lit.scene = lit.read = [];
});

describe('a stack nothing is drawn beside', () => {
  const START = 'ReflectionsLight+ContactShadowsLight';

  it("has its own passes' programs made with the scene's, once its lights are known; the frame waits for the driver with both", async () => {
    const p = playing();
    p.env.set({ quality: 'high', post: { ...SMAA, toneMapping: 'aces' } });
    lit.scene = [new THREE.DirectionalLight()];
    let there!: () => void;
    p.env.compileAsync(p.camera, undefined, true);
    stacks[0]!.driver.push(new Promise((done) => void (there = done)));
    expect(events).toEqual(['build 0', `compile 0: a b under ${START}`, 'own 0 by 1 lights']);
    expect(stacks[0]!.tones, 'in the tone they are drawn in').toEqual([THREE.ACESFilmicToneMapping]);
    let through = false;
    void p.env.compileAsync(p.camera, undefined, true).pipelines!.then(() => void (through = true));
    await settled();
    expect(through).toBe(false);
    there();
    await settled();
    expect(through).toBe(true);
    p.env.dispose();
  });

  it('is left to go through its own beside the frames where they go on', () => {
    const p = playing();
    p.frame(SMAA);
    events.length = 0;
    expect(p.env.compileAsync(p.camera, [p.scene.children[0]!]).pipelines).toBeUndefined();
    expect(events).toEqual([`compile 0: a under ${START}`]);
    p.env.dispose();
  });

  it('reads the fog by the lights its programs are built for, not by those there were when it was begun', () => {
    const p = playing();
    p.env.setFogVolumes([{ center: [0, 0, 0], size: [1, 1, 1], density: 1, color: '#ffffff' }]);
    p.env.set({ quality: 'high', post: SMAA });
    // Its lamps are found while the scene's draws are looked through.
    lit.scene = [Object.assign(new THREE.Object3D(), { isClusteredLights: true })];
    p.env.compileAsync(p.camera, undefined, true);
    expect(p.frame()).toEqual([`draw 0 under ${START}`]);
    expect(p.frame()).toEqual([`draw 0 under ${START}`]);
    expect(stacks).toHaveLength(1);
    p.env.dispose();
  });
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

  it('has the occlusion it may come with in the lights from the first frame on: the programs of a menu are those of its level', () => {
    const p = playing([{}, { post: OCCLUDED }]);
    const lights = 'ReflectionsLight+ScreenSpaceOcclusion+ContactShadowsLight';
    expect(p.frame(SMAA)).toEqual(['build 0', `draw 0 under ${lights}`]);
    for (const look of [OCCLUDED, SMAA, OCCLUDED]) expect(p.frame(look)).toEqual([`draw 0 under ${lights}`]);
    p.env.dispose();
  });

  it('that goes before it came leaves the stack there is, and one after it is begun afresh', () => {
    const p = playing();
    p.frame(SMAA);
    p.frame(PLAIN);
    p.frame();
    expect(p.waiting).toHaveLength(1);
    expect(p.frame(SMAA)).toEqual(['give up', 'dispose 1', 'draw 0 under ReflectionsLight+ContactShadowsLight']);
    expect(p.compile(), 'what was asked for is not made any more').toEqual([]);
    expect(p.scene.children.filter((o) => (o as THREE.Light).isLight === true)).toHaveLength(2);
    // Another one in its place while it is on its way.
    expect(p.frame(PLAIN)[0]).toBe('build 2');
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
    p.env.setQuality(qualityLevelOf(DEFAULT_QUALITY_LEVELS, 'medium'));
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

  describe('with several pictures of the scene', () => {
    const LIGHTS = 'ReflectionsLight+ContactShadowsLight';
    /** A game with further pictures beside the first; `with(…)`: those there are from the next frame on. */
    const beside = () => {
      const p = playing();
      const further = [0, 1].map((i) => ({ name: `picture ${i + 1}`, camera: new THREE.PerspectiveCamera(), shown: true }));
      let list: PictureBeside[] = [];
      const join = (...which: number[]): void => {
        list = which.map((i) => {
          const q = further[i]!;
          return { camera: q.camera, get shown() { return q.shown; }, draw: (draw: () => void) => (events.push(q.name), draw()) };
        });
      };
      const frame = (post?: PostLike): string[] => {
        if (post !== undefined) p.env.set({ quality: 'high', post });
        events.length = 0;
        p.env.render(p.camera, false, list);
        p.shown();
        return [...events];
      };
      return { ...p, frame, join, further };
    };

    it('draws each through a stack of its own, with one set of lights for all: the first picture last', () => {
      const p = beside();
      p.join(0, 1);
      expect(p.frame(SMAA)).toEqual(['build 0', 'build 1', 'build 2', 'picture 1', `draw 1 under ${LIGHTS}`, 'picture 2', `draw 2 under ${LIGHTS}`, `draw 0 under ${LIGHTS}`]);
      expect(p.frame()).toEqual(['picture 1', `draw 1 under ${LIGHTS}`, 'picture 2', `draw 2 under ${LIGHTS}`, `draw 0 under ${LIGHTS}`]);
      // One nobody sees rests, with its stack.
      p.further[0]!.shown = false;
      expect(p.frame()).toEqual(['picture 2', `draw 2 under ${LIGHTS}`, `draw 0 under ${LIGHTS}`]);
      p.further[0]!.shown = true;
      expect(p.frame()[0]).toBe('picture 1');
      expect(stacks).toHaveLength(3);
      p.env.dispose();
      expect(p.scene.children.filter((o) => (o as THREE.Light).isLight)).toEqual([]);
    });

    it('draws one that joins once its stack has what it draws with; one that left takes its own along', () => {
      const p = beside();
      p.frame(SMAA);
      p.join(0);
      expect(p.frame()).toEqual(['build 1', 'rehearse 1', `draw 0 under ${LIGHTS}`]);
      expect(p.frame()).toEqual(['rehearse 1', 'picture 1', `draw 1 under ${LIGHTS}`, `draw 0 under ${LIGHTS}`]);
      p.join();
      expect(p.frame()).toEqual([`draw 0 under ${LIGHTS}`, 'dispose 1']);
      p.env.dispose();
    });

    it('goes over to another look in all of them with one frame', () => {
      const p = beside();
      p.join(0);
      p.frame(SMAA);
      const drawn = (e: string[]): string[] => e.filter((x) => x.startsWith('draw'));
      const seen: string[][] = [drawn(p.frame(BLOOM))];
      for (let i = 0; i < 4; i++) seen.push(drawn(p.frame()));
      const before = [`draw 1 under ${LIGHTS}`, `draw 0 under ${LIGHTS}`];
      const after = [`draw 3 under ${LIGHTS}`, `draw 2 under ${LIGHTS}`];
      expect(seen).toEqual([before, before, after, after, after]);
      p.env.dispose();
    });

    it('goes over with the light it is drawn in: compiled once for all, and no picture before the others', () => {
      const p = beside();
      p.join(0);
      p.frame(SMAA);
      p.frame(OCCLUDED);
      while (p.waiting.length === 0) p.frame();
      const compiled = p.compile().filter((e) => e.startsWith('compile'));
      const lights = 'ReflectionsLight+ScreenSpaceOcclusion+ContactShadowsLight';
      expect(compiled).toEqual([`compile 2: a b under ${lights}`]);
      expect(p.frame().filter((e) => e.startsWith('draw'))).toEqual([`draw 3 under ${lights}`, `draw 2 under ${lights}`]);
      p.env.dispose();
    });

    it('is as bright in each as what that one shows asks for', () => {
      const p = beside();
      const { camera } = p.further[0]!;
      const look: ExposureLook = { auto: 1, min: 0.125, max: 8, compensation: 0, brighten: 1, darken: 1, center: 0 };
      p.join(0);
      for (const of of [undefined, camera]) p.env.setExposure(look, true, of);
      p.env.exposeNear(2, 1, camera);
      p.env.exposeNear(null, 0, camera);
      p.frame(SMAA);
      expect([stacks[0]!.exposures, stacks[1]!.exposures]).toEqual([[1], [2]]);
      expect([p.env.adaptedExposure(), p.env.adaptedExposure(camera)]).toEqual([1, 2]);
      // On its way to one picture with the other, and back.
      p.env.exposeNear(8, 0.5, camera);
      p.frame();
      expect(stacks[0]!.exposures[1]).toBe(1);
      expect(stacks[1]!.exposures[1]).toBeCloseTo(4);
      p.env.exposeNear(null, 0, camera);
      // One whose view asks for none is as bright as the look.
      p.env.setExposure(null, true);
      p.frame();
      expect([stacks[0]!.exposures[2], stacks[1]!.exposures[2]]).toEqual([1, 2]);
      expect([p.env.adaptedExposure(), p.env.adaptedExposure(camera)]).toEqual([null, 2]);
      p.env.dispose();
    });
  });
});
