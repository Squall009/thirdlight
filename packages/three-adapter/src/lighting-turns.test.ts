/**
 * The scene's lights change while frames are drawn: what is on the screen goes on being drawn with the programs it
 * has, and turns to the new ones a few draws a frame once they are built. three's own renderer, node builder and
 * lights nodes, with only the GPU device absent.
 */
import * as THREE from 'three';
import { WebGPURenderer } from 'three/webgpu';
import { frameArbiter } from '@thirdlight/shared';
import { beforeEach, describe, expect, it } from 'vitest';

import { attachFirstDraws, FIRST_DRAW_WAIT_MS, FirstDraws, mayBeLeftOut, registerFirstDraws } from './first-draws';
import { LightingTurns, TURN_FREED_A_FRAME, TURN_LEFT_MS } from './lighting-turns';
import { noteLeftOut } from './left-out-draws';
import { createSceneLights } from './lights-shadows';
import { collectingDraws, drawWithAsyncPipelines, installProgramKeys, type KeptLights } from './node-builds';
import { markProbeHeld, registerProbeLighting } from './probe-lighting';
import { VoxelIndoorLight } from './voxel-indoor-light';

interface Inner {
  _objects: { get(...a: unknown[]): object; _renderObjects: Set<{ readonly lightsNode: unknown }> };
  _nodes: { getForRender(ro: object): object; _createNodeBuilder(...a: unknown[]): object };
  _renderContexts: { get(t: null): object };
  _currentRenderContext: object | null;
  _handleObjectFunction: (...a: never[]) => void;
  info: { calls: number };
  lighting: { getNode(s: THREE.Scene): { setLights(l: THREE.Light[]): void } };
  renderObject(...a: unknown[]): void;
}

/** What a pass drew: each object with the lights it was drawn under, and the programs it built. */
interface Drawn {
  readonly under: Map<THREE.Object3D, THREE.Light[]>;
  readonly builds: number;
}

async function stage(withTurns = true) {
  (globalThis as { ImageBitmap?: unknown }).ImageBitmap ??= class {};
  const canvas = { width: 1, height: 1, style: {}, getContext: () => null, addEventListener() {}, removeEventListener() {} };
  const r = new WebGPURenderer({ canvas: canvas as unknown as HTMLCanvasElement });
  Object.assign(r.backend, { init: async () => undefined, renderer: r, hasFeature: () => false, hasCompatibility: () => true, device: { limits: { maxUniformBufferBindingSize: 65536 } } });
  await r.init();
  registerProbeLighting(r as never);
  registerFirstDraws(r as never);
  installProgramKeys(r);
  const inner = r as unknown as Inner;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  inner._currentRenderContext = Object.assign(inner._renderContexts.get(null), { width: 1, height: 1, camera });
  let under = new Map<THREE.Object3D, THREE.Light[]>();
  let builds = 0;
  const createNodeBuilder = inner._nodes._createNodeBuilder.bind(inner._nodes);
  inner._nodes._createNodeBuilder = (...a) => ((builds += 1), createNodeBuilder(...a));
  /** The lights the device still makes the pipelines for: three leaves out what is drawn under them, and says so. */
  let making: readonly THREE.Light[] | null = null;
  inner._handleObjectFunction = ((object: THREE.Object3D, material: THREE.Material, s: THREE.Scene, c: THREE.Camera, l: { getLights(): THREE.Light[] }, _g: unknown, clip: unknown, pass: unknown) => {
    inner._nodes.getForRender(inner._objects.get(object, material, s, c, l, inner._currentRenderContext, clip, pass));
    if (making?.every((x) => l.getLights().includes(x)) === true) return noteLeftOut(r, {});
    under.set(object, [...l.getLights()]);
  }) as never;

  const clock = { ms: 1000, tick: 0 };
  const now = (): number => (clock.ms += clock.tick);
  const asked: (() => void)[] = [];
  const told = { lost: 0, again: 0 };
  const seen = { now: true };
  const turns = new LightingTurns({ build: (built) => void asked.push(built), lost: () => void (told.lost += 1), drawAgain: () => void (told.again += 1), now, unseen: () => !seen.now });
  const alone: THREE.Object3D[] = [];
  const first = new FirstDraws((o) => void alone.push(o), now, withTurns ? turns : null);
  attachFirstDraws(scene, first);

  const meshes: THREE.Mesh[] = [];
  const pass = (): Drawn => {
    under = new Map();
    builds = 0;
    inner.info.calls += 1;
    // As three's render list does: the lights it found, in the order it found them.
    const lights: THREE.Light[] = [];
    scene.traverseVisible((o) => void ((o as THREE.Light).isLight === true && lights.push(o as THREE.Light)));
    const own = inner.lighting.getNode(scene);
    own.setLights(lights);
    for (const m of meshes) if (m.visible) inner.renderObject(m, scene, camera, m.geometry, m.material, null, own);
    return { under, builds };
  };
  const frame = (): Drawn => {
    const out = drawWithAsyncPipelines(r, scene, camera, [], pass);
    turns.frameDrawn();
    return out;
  };
  /** A precompile of the whole scene: every program the next frames draw with is there after it. */
  const compile = (): Drawn => collectingDraws(r, pass);
  /** A mesh whose material has a program of its own. */
  const add = (material: THREE.Material = new THREE.MeshStandardMaterial()): THREE.Mesh => {
    const kind = `kind ${meshes.length}`;
    material.customProgramCacheKey = () => kind;
    const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    meshes.push(m);
    scene.add(m);
    return m;
  };
  const makes = (lights: readonly THREE.Light[] | null): void => void (making = lights);
  return { r, inner, scene, turns, first, asked, alone, told, seen, clock, meshes, frame, compile, pass, add, makes };
}

const sun = (): THREE.DirectionalLight => Object.assign(new THREE.DirectionalLight(), { castShadow: false });

describe('the scene\'s lights change while frames are drawn', () => {
  let s: Awaited<ReturnType<typeof stage>>;
  let day: THREE.DirectionalLight;
  beforeEach(async () => {
    frameArbiter.setInterval(1000 / 60);
    s = await stage();
    day = sun();
    s.scene.add(day);
    for (let i = 0; i < 40; i += 1) s.add();
    s.compile();
    s.turns.cut();
    expect(s.frame().builds).toBe(0);
  });

  it('builds every program in the next frame without a turn, and none with one', async () => {
    const plain = await stage(false);
    plain.scene.add(sun());
    for (let i = 0; i < 40; i += 1) plain.add();
    plain.compile();
    expect(plain.frame().builds).toBe(0);
    plain.scene.add(new THREE.AmbientLight());
    expect(plain.frame().builds).toBe(40);

    s.scene.add(new THREE.AmbientLight());
    for (let i = 0; i < 5; i += 1) expect(s.frame().builds).toBe(0);
  });

  it('goes on drawing everything under the lights it has, asks for the programs once, then turns a few draws a frame', () => {
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    for (let i = 0; i < 5; i += 1) {
      const { under } = s.frame();
      expect(under.size).toBe(40);
      for (const lights of under.values()) expect(lights).toEqual([day]);
    }
    expect(s.asked).toHaveLength(1);
    s.compile();
    // Built is not enough: turned to once all of them are there.
    for (const lights of s.frame().under.values()) expect(lights).toEqual([day]);
    s.asked[0]!();
    s.clock.tick = 0.1;
    const turnedIn: number[] = [];
    let turned = 0;
    for (let i = 0; i < 60 && turned < 40; i += 1) {
      const { under, builds } = s.frame();
      expect(builds).toBe(0);
      expect(under.size).toBe(40);
      const now = [...under.values()].filter((l) => l.includes(lamp)).length;
      turnedIn.push(now - turned);
      turned = now;
    }
    expect(turned).toBe(40);
    // 8 % of a 60 Hz frame, at three ticks of the clock a draw.
    expect(Math.max(...turnedIn)).toBeLessThanOrEqual(8);
    expect(Math.min(...turnedIn)).toBeGreaterThan(0);
    // Nothing was asked for draw by draw: the scene's programs were all there.
    expect(s.alone).toEqual([]);
  });

  it('is over once a frame draws nothing under the lights gone, and lets their draws go a few a frame', () => {
    const stamp = s.turns.stamp;
    expect(s.turns.over(stamp)).toBe(false);
    s.scene.add(new THREE.AmbientLight());
    expect(s.turns.underway).toBe(false);
    s.frame();
    expect([s.turns.over(stamp), s.turns.underway]).toEqual([false, true]);
    s.compile();
    s.asked[0]!();
    const made = (): number => s.inner._objects._renderObjects.size;
    const both = made();
    let frames = 0;
    while (!s.turns.over(stamp) && frames < 100) {
      s.frame();
      frames += 1;
    }
    expect([s.turns.over(stamp), s.turns.underway]).toEqual([true, false]);
    expect(s.turns.counts.turned).toBe(40);
    // What the frame that ended the turn freed is gone, the rest in the frames after it.
    expect(made()).toBeGreaterThanOrEqual(both - TURN_FREED_A_FRAME);
    for (let i = 0; i < 10; i += 1) s.frame();
    expect(made()).toBeLessThanOrEqual(both - 40);
  });

  it('goes on under the lights it has while the device still makes the pipelines for the new ones', () => {
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    s.frame();
    s.compile();
    s.asked[0]!();
    s.makes([lamp]);
    for (let i = 0; i < 5; i += 1) {
      const { under } = s.frame();
      expect(under.size).toBe(40);
      for (const lights of under.values()) expect(lights).toEqual([day]);
    }
    expect([s.turns.underway, s.turns.counts.turned]).toEqual([true, 0]);
    s.makes(null);
    for (let i = 0; i < 100 && s.turns.underway; i += 1) expect(s.frame().under.size).toBe(40);
    expect([s.turns.underway, s.turns.counts.turned]).toEqual([false, 40]);
  });

  it('is no turn when only values change, or the order the lights are found in', () => {
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    s.compile();
    s.turns.cut();
    s.frame();
    const turns = s.turns.counts.turns;
    day.intensity = 3;
    day.removeFromParent();
    s.scene.add(day);
    const { under, builds } = s.frame();
    expect(builds).toBe(0);
    expect(s.turns.counts.turns).toBe(turns);
    expect(under.get(s.meshes[0]!)).toEqual([lamp, day]);
  });

  it('takes what is held out of the programs\' key where nothing holds it, and into it where something does', () => {
    const own = s.inner.lighting.getNode(s.scene) as unknown as { setLights(l: THREE.Light[]): void; customCacheKey(): number };
    const ambient = new THREE.AmbientLight();
    const key = (held: boolean, ...lights: THREE.Light[]): number => {
      markProbeHeld(ambient, held);
      own.setLights([day, ambient, ...lights]);
      return own.customCacheKey();
    };
    expect(key(true)).toBe(key(false));
    const indoors = new VoxelIndoorLight();
    expect(key(true, indoors)).not.toBe(key(false, indoors));
  });

  it('is no turn at a border between two scenes: another sun, ambient and sky light are other numbers in the same programs', async () => {
    const p = await stage();
    let border = false;
    const lights = createSceneLights({
      scene: p.scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, tagBits: new Map(),
      turns: p.turns, staticShadows: null, shadingChanged: () => expect(border).toBe(false),
    });
    const light = (id: string, l: Record<string, unknown>): void => void lights.realize({ id, components: { light: l } });
    light('town sun', { type: 'directional', color: '#ffffff', intensity: 3, direction: [0.2, -1, 0.1], castShadow: true });
    light('town ambient', { type: 'ambient', color: '#8090a8', intensity: 0.6 });
    light('town sky', { type: 'hemisphere', color: '#ffffff', groundColor: '#202020', intensity: 1 });
    light('wood sun', { type: 'directional', color: '#ff8040', intensity: 1, direction: [1, -0.2, 0], castShadow: false });
    light('wood ambient', { type: 'ambient', color: '#304030', intensity: 0.2 });
    const camera = new THREE.PerspectiveCamera();
    const enter = (scene: string): void => lights.select((id) => (id.startsWith(scene) ? 1 : 0), new Set());
    enter('town');
    lights.followCamera(camera);
    for (let i = 0; i < 40; i += 1) p.add();
    p.compile();
    p.turns.cut();
    lights.followCamera(camera);
    const { under } = p.frame();
    const shown = under.get(p.meshes[0]!) as THREE.DirectionalLight[];
    expect(shown.map((l) => l.intensity)).toEqual([3, 0.6, 1]);
    border = true;
    // The wood has no sky light of its own: the town's, still loaded, stays on.
    for (const [scene, values] of [['wood', [1, 0.2, 1]], ['town', [3, 0.6, 1]]] as const) {
      enter(scene);
      lights.followCamera(camera);
      const next = p.frame();
      expect(next.builds).toBe(0);
      for (const l of next.under.values()) expect(l).toEqual(shown);
      expect(shown.map((l) => l.intensity)).toEqual(values);
    }
    expect([p.turns.counts.turns, p.asked.length]).toEqual([0, 0]);
    lights.dispose();
  });

  it('draws what is new under the new lights alone, once its program is there', () => {
    s.scene.add(new THREE.AmbientLight());
    s.frame();
    const m = s.add(new THREE.MeshNormalMaterial());
    expect(s.frame().under.has(m)).toBe(false);
    expect(s.alone).toEqual([m]);
  });

  it('may leave out what was not drawn while they changed: the lights it was drawn under are gone', () => {
    const away = s.meshes[0]!;
    away.visible = false;
    s.scene.add(new THREE.AmbientLight());
    s.frame();
    expect(mayBeLeftOut(s.scene, away), 'back now, it is drawn as it was').toBe(false);
    s.compile();
    s.asked[0]!();
    for (let i = 0; i < 100 && s.turns.underway; i += 1) s.frame();
    expect(mayBeLeftOut(s.scene, away)).toBe(true);
    away.visible = true;
    expect(s.frame().under.has(away)).toBe(false);
    s.compile();
    s.clock.ms += FIRST_DRAW_WAIT_MS;
    expect(s.frame().under.has(away)).toBe(true);
    expect(mayBeLeftOut(s.scene, away)).toBe(false);
  });

  it('goes back to the lights before without building anything, and turns nothing', () => {
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    s.frame();
    lamp.removeFromParent();
    for (let i = 0; i < 3; i += 1) {
      const { under, builds } = s.frame();
      expect(builds).toBe(0);
      for (const lights of under.values()) expect(lights).toEqual([day]);
    }
    s.asked.at(-1)!();
    s.frame();
    expect(s.turns.counts.turned).toBe(0);
    expect(s.turns.over(s.turns.stamp - 1)).toBe(true);
  });

  it('has nothing more built for lights gone, unless they come back', () => {
    const now = (): KeptLights => s.turns.takes(s.r, s.inner.lighting.getNode(s.scene)) as KeptLights;
    const before = now();
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    s.frame();
    expect([before.past, now().past]).toEqual([true, undefined]);
    lamp.removeFromParent();
    s.frame();
    expect(now()).toBe(before);
    expect(before.past).toBe(false);
  });

  it('shows a capture what the screen shows, and builds nothing for it', () => {
    s.scene.add(new THREE.AmbientLight());
    s.frame();
    const { under, builds } = s.pass();
    expect(builds).toBe(0);
    for (const lights of under.values()) expect(lights).toEqual([day]);
  });

  it('takes a pass that draws the scene without its fog as that pass is, and turns nothing for it', () => {
    s.scene.fog = null;
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    const { under, builds } = s.pass();
    expect(builds).toBe(40);
    expect(under.get(s.meshes[0]!)).toEqual([day, lamp]);
    expect(s.turns.counts.turns).toBe(0);
  });

  it('keeps what the programs on the screen read until none of them is drawn', () => {
    day.castShadow = true;
    s.compile();
    s.turns.cut();
    s.frame();
    let gone = 0;
    day.removeFromParent();
    s.turns.retire(() => {
      gone += 1;
      day.dispose();
    });
    for (let i = 0; i < 4; i += 1) {
      for (const lights of s.frame().under.values()) expect(lights).toEqual([day]);
      expect(gone).toBe(0);
    }
    s.compile();
    s.asked.at(-1)!();
    for (let i = 0; i < 100 && gone === 0; i += 1) s.frame();
    expect(gone).toBe(1);
    expect(s.told.lost).toBe(0);
    for (const lights of s.frame().under.values()) expect(lights).toEqual([]);
  });

  it('lets go at once before anything is shown, and the frame after when the programs stay the same', async () => {
    const fresh = await stage();
    let gone = 0;
    fresh.turns.retire(() => void (gone += 1));
    expect(gone).toBe(1);
    s.turns.retire(() => void (gone += 1));
    expect(gone).toBe(1);
    s.frame();
    expect(gone).toBe(2);
  });

  it('says so when a light with textures of its own goes while programs on the screen read them', () => {
    day.castShadow = true;
    s.compile();
    s.turns.cut();
    s.frame();
    day.removeFromParent();
    day.dispose();
    expect(s.told.lost).toBe(1);
    // A light of numbers alone may go at any time.
    const lamp = new THREE.AmbientLight();
    s.scene.add(lamp);
    s.compile();
    s.turns.cut();
    s.frame();
    lamp.removeFromParent();
    lamp.dispose();
    expect(s.told.lost).toBe(1);
  });

  it('asks alone for a program the scene\'s build did not make, and waits for it with what it has', () => {
    const lamp = new THREE.AmbientLight();
    const odd = s.meshes[7]!;
    s.scene.add(lamp);
    s.frame();
    odd.visible = false;
    s.compile();
    odd.visible = true;
    s.asked[0]!();
    for (let i = 0; i < 5; i += 1) {
      const { under, builds } = s.frame();
      expect(builds).toBe(0);
      expect(under.get(odd)).toEqual([day]);
    }
    expect(s.alone).toEqual([odd]);
    // One that never comes is not waited for for ever.
    s.clock.ms += TURN_LEFT_MS;
    s.frame();
    s.frame();
    expect(s.turns.over(s.turns.stamp - 1)).toBe(true);
  });

  describe('and a picture under other lights is made ahead', () => {
    /** A light of the screen's own that only the other picture has. */
    let own: THREE.DirectionalLight;
    const camera = new THREE.PerspectiveCamera();
    const lit = <T>(take: () => T): T => {
      own.visible = true;
      try {
        return take();
      } finally {
        own.visible = false;
      }
    };
    beforeEach(() => {
      own = Object.assign(sun(), { visible: false });
      s.scene.add(own);
      s.frame();
    });

    it('under its lights, and nothing on the screen turns to them', () => {
      const { under, builds } = lit(() => s.turns.ahead(() => s.compile()));
      expect(builds).toBe(40);
      for (const lights of under.values()) expect(lights).toEqual([day, own]);
      for (let i = 0; i < 5; i += 1) {
        const f = s.frame();
        expect(f.builds).toBe(0);
        for (const lights of f.under.values()) expect(lights).toEqual([day]);
      }
      expect([s.turns.underway, s.asked.length, s.turns.counts.turns]).toEqual([false, 0, 0]);
      expect(lit(() => s.turns.aheadHolds(s.scene, camera))).toBe(true);
      // It takes over: every draw in the next frame, each with the program it was given.
      own.visible = true;
      s.turns.land();
      const f = s.frame();
      expect(f.builds).toBe(0);
      expect(f.under.size).toBe(40);
      for (const lights of f.under.values()) expect(lights).toEqual([day, own]);
      expect([s.turns.underway, s.asked.length, s.alone.length]).toEqual([false, 0, 0]);
      expect(s.turns.over(s.turns.stamp - 1)).toBe(true);
    });

    it('for the lights of that time: it is told when the scene has others since', () => {
      lit(() => s.turns.ahead(() => s.compile()));
      const lamp = new THREE.AmbientLight();
      s.scene.add(lamp);
      expect(lit(() => s.turns.aheadHolds(s.scene, camera))).toBe(false);
      // Made again for them, it is all there.
      expect(lit(() => s.turns.ahead(() => s.compile())).builds).toBe(40);
      expect(lit(() => s.turns.aheadHolds(s.scene, camera))).toBe(true);
      // One in another layer than the camera draws is no light of it.
      const elsewhere = new THREE.HemisphereLight();
      elsewhere.layers.set(5);
      s.scene.add(elsewhere);
      expect(lit(() => s.turns.aheadHolds(s.scene, camera))).toBe(true);
    });

    it('and is not drawn after all: the programs on the screen stay, and it has to be made again', () => {
      lit(() => s.turns.ahead(() => s.compile()));
      s.turns.noneAhead();
      expect(lit(() => s.turns.aheadHolds(s.scene, camera))).toBe(false);
      const f = s.frame();
      expect(f.builds).toBe(0);
      for (const lights of f.under.values()) expect(lights).toEqual([day]);
    });

    it('and takes over: a light only the picture before it had goes without the next one waiting for anything', () => {
      // One with textures of its own, as the screen's lights have.
      const before = Object.assign(sun(), { castShadow: true });
      s.scene.add(before);
      s.compile();
      s.turns.cut();
      s.frame();
      before.visible = false;
      own.visible = true;
      s.turns.ahead(() => s.compile());
      before.visible = true;
      own.visible = false;
      s.frame();
      before.visible = false;
      own.visible = true;
      s.turns.land();
      before.removeFromParent();
      before.dispose();
      expect(s.told.lost).toBe(0);
      const f = s.frame();
      expect(f.builds).toBe(0);
      for (const lights of f.under.values()) expect(lights).toEqual([day, own]);
    });
  });

  it('is no turn where nobody sees the picture: what changed is there at once, and the next picture waits for its programs', () => {
    const meshes = [s.add(), s.add()];
    s.compile();
    s.frame();
    expect(s.turns.over(Infinity)).toBe(false);
    s.seen.now = false;
    // Whatever changes may be shown whole: it is seen with everything else.
    expect(s.turns.over(Infinity)).toBe(true);
    s.scene.add(new THREE.PointLight());
    const without = s.frame();
    // Nothing is kept as it was, nor built in the frame.
    expect([without.under.size, without.builds, s.turns.underway, s.asked.length]).toEqual([0, 0, false, 0]);
    expect(s.told.lost).toBe(1);
    s.compile();
    // Each asked for its program too, in the frame that found the lights changed.
    s.clock.ms += FIRST_DRAW_WAIT_MS;
    const { under } = s.frame();
    expect(meshes.map((m) => under.get(m)?.length)).toEqual([2, 2]);
    expect(s.told.lost).toBe(1);
  });

  it('ends where nobody sees the picture any more', () => {
    s.add();
    s.compile();
    s.frame();
    s.scene.add(new THREE.PointLight());
    s.frame();
    expect([s.turns.underway, s.turns.over(Infinity)]).toEqual([true, false]);
    s.seen.now = false;
    s.frame();
    expect([s.turns.underway, s.turns.over(Infinity)]).toEqual([false, true]);
  });

  it('starts anew with another renderer', async () => {
    const other = await stage();
    s.scene.add(new THREE.AmbientLight());
    s.frame();
    const own = other.inner.lighting.getNode(s.scene);
    own.setLights([]);
    other.inner.info.calls += 1;
    const node = s.turns.nodeFor(other.r, s.scene, own, true);
    expect(s.turns.usable(node)).toBe(true);
    expect(s.turns.mayTurn()).toBe(false);
    expect(s.turns.over(s.turns.stamp)).toBe(true);
  });
});
