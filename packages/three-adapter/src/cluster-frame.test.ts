/**
 * The lamps of a scene as its programs change under the frames: a lamp of a new kind is listed once every program on
 * the screen can draw it, what was on the screen goes on meanwhile, and what no lamp needs any more is dropped only
 * after a while. The real scene lights, clustered light and shadow atlas; the scene's turns are told by the test.
 */
import * as THREE from 'three/webgpu';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { EntityDoc } from './adapter-entities';
import { ABILITY_KEPT_MS } from './light-abilities';
import { AdapterClusters } from './cluster-frame';
import { decodeClusterLight, decodeClusterList } from './cluster-pack';
import { isClusteredLights, type ClusteredLights } from './cluster-lights';
import { createSceneLights } from './lights-shadows';
import { recordingRenderer } from './shadow-renderer-fixture';

const FRAME_MS = 1000 / 60;
let clock = 0;
beforeEach(() => {
  clock = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
});
afterEach(() => void vi.restoreAllMocks());

/** Lamps in a scene, seen a frame at a time; `turns.over` is the frame a turn is over at (null: none on the way). */
function stage() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200);
  camera.position.set(0, 2, 10);
  camera.updateMatrixWorld(true);
  const lights = createSceneLights({ scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: (_id, l) => void scene.add(l), shadingChanged: () => undefined, tagBits: new Map(), staticShadows: null });
  const docs = new Map<string, EntityDoc>();
  const hidden = new Set<string>();
  const told = { changed: 0, again: 0 };
  /** As `LightingTurns`: `stamp` counts the frames; something is on the screen (`shown`), and a turn is on its way. */
  const turns = { stamp: 0, shown: false, turning: false, overAt: -1, over: (at: number): boolean => turns.overAt > at || (!turns.shown && !turns.turning), retire: (dispose: () => void): void => dispose() };
  const clusters = new AdapterClusters({
    scene, lights, docs, hidden: () => hidden, roomSeen: () => true, bakedLight: () => false, sceneNames: () => ['test'], canvas: null, turns,
    graph: { worldMatrixOf: (_id, out) => (out.makeTranslation(0, 3, 0), true), node: () => undefined },
    shadingChanged: () => {
      told.changed += 1;
      if (turns.shown) turns.turning = true;
    },
    movers: () => ({ changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] }), staticRevision: () => 0, drawAgain: () => void (told.again += 1),
  });
  const { renderer } = recordingRenderer();
  const add = (id: string, light: Record<string, unknown>): void => {
    const e = { id, components: { light: { color: '#ffffff', intensity: 10, range: 12, ...light } } };
    docs.set(id, e as unknown as EntityDoc);
    lights.realize(e);
    lights.select(() => 0, hidden);
    clusters.syncLight();
  };
  const frame = (n = 1): void => {
    for (let i = 0; i < n; i += 1) {
      clock += FRAME_MS;
      scene.updateMatrixWorld(true);
      clusters.frame(renderer as never, [camera]);
      turns.shown = true;
      turns.stamp += 1;
      if (!turns.turning) turns.overAt = turns.stamp;
    }
  };
  /** Every program on the screen is one of the lights as they are now. */
  const turned = (): void => {
    turns.turning = false;
    frame();
    frame();
  };
  const object = (): ClusteredLights | undefined => scene.children.find(isClusteredLights) as ClusteredLights | undefined;
  return { scene, camera, renderer, lights, clusters, docs, hidden, told, turns, add, frame, turned, object, listed: () => clusters.lights };
}

const LAMP = { type: 'point' };
const NARROW = { type: 'point', lightMask: 1 };

describe('a lamp of a new kind while frames are drawn', () => {
  it('is listed with the first picture when nothing is on the screen yet', () => {
    const s = stage();
    s.add('area', { type: 'area', castShadow: false });
    s.add('narrow', NARROW);
    s.frame();
    expect(s.listed().count).toBe(2);
    expect(s.object()).toMatchObject({ areas: true, layered: true, shadows: false });
  });

  it('waits for the clustered light itself, and asks for its programs once', () => {
    const s = stage();
    s.frame();
    s.add('lamp', LAMP);
    s.frame(5);
    expect(s.object()).toBeDefined();
    expect(s.told.changed).toBe(1);
    expect(s.listed().count).toBe(0);
    expect(s.told.again, 'a view drawn on demand draws on until the lamp is there').toBeGreaterThan(0);
    s.turned();
    expect(s.listed().count).toBe(1);
    // More of its kind change no program.
    s.add('second', LAMP);
    s.frame();
    expect(s.told.changed).toBe(1);
    expect(s.listed().count).toBe(2);
  });

  it('waits where its layers cannot be tested yet, or its area drawn; the others go on', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame(2);
    s.add('narrow', NARROW);
    s.add('area', { type: 'area', castShadow: false });
    s.frame(3);
    expect(s.listed().count).toBe(1);
    s.turned();
    expect(s.listed().count).toBe(3);
    expect([...s.listed().mask.slice(0, 2)]).toEqual([LIGHT_LAYERS_ALL, 1]);
  });

  it('goes on lighting everything when it was on the screen before its layers counted', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame(2);
    s.lights.applyOverrides(new Map([['lamp', { lightMask: 1 }]]), false, () => 12);
    s.lights.select(() => 0, s.hidden);
    s.clusters.syncLight();
    s.frame(3);
    expect(s.listed().count).toBe(1);
    expect(s.listed().mask[0]).toBe(LIGHT_LAYERS_ALL);
    s.turned();
    expect(s.listed().mask[0]).toBe(1);
  });

  it('is lit at once and shadowed when every program reads shadows', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame(2);
    s.add('caster', { type: 'point', castShadow: true });
    s.frame(5);
    expect(s.listed().count).toBe(2);
    expect([...s.listed().shadow.slice(0, 2)]).toEqual([-1, -1]);
    s.turned();
    s.frame(30);
    expect(s.listed().shadow[0]).toBe(-1);
    expect(s.listed().shadow[1]).toBeGreaterThanOrEqual(0);
  });

  it('is followed when it comes without a scene being selected (a copy a script spawned)', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame(2);
    s.lights.realize({ id: 'spawned', components: { light: { color: '#ffffff', intensity: 10, range: 12, type: 'point', castShadow: true } } });
    s.frame();
    expect(s.object()?.shadows).toBe(true);
    expect(s.listed().count).toBe(2);
  });
});

describe('the lists of a frame', () => {
  it('are sent in that frame, whether or not anything that is drawn moved', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame();
    // three's record of its buffers: what it was handed, and how new that was.
    const sent: { of: unknown; type: number; version: number }[] = [];
    Object.assign(s.renderer, { _attributes: { has: () => true, update: (a: { version: number }, type: number) => void sent.push({ of: a, type, version: a.version }) } });
    const lists = (s.object()!.gpu.lists as { attribute: THREE.StorageBufferAttribute }).attribute;
    for (let i = 1; i <= 3; i += 1) {
      s.camera.position.x += 1;
      s.camera.updateMatrixWorld(true);
      s.frame();
      expect(sent.length).toBe(i);
      expect(sent.at(-1)).toEqual({ of: lists, type: 3, version: lists.version });
    }
    expect(new Set(sent.map((x) => x.version)).size, 'each frame new ones').toBe(3);
  });
});

describe('the lists of several pictures', () => {
  it('are gathered once, sent together, and read by each picture as its own', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.turned();
    const other = new THREE.PerspectiveCamera(60, 0.5, 0.1, 300);
    other.position.set(3, 1, 14);
    const gather = vi.spyOn(s.clusters as unknown as { gather(): void }, 'gather');
    const cameras = [s.camera, other];
    s.clusters.frame(s.renderer as never, cameras);
    expect(gather).toHaveBeenCalledTimes(1);
    const { gpu } = s.object()!;
    const { version } = gpu.lists.attribute;
    const taken = () => ({ first: gpu.extent.z, cells: gpu.extent.y, view: gpu.view.toArray(), projection: gpu.projection.toArray() });
    const seen = (c: THREE.PerspectiveCamera) => ({ view: c.matrixWorldInverse.toArray(), projection: c.projectionMatrix.toArray() });
    // Between frames it is the first one's.
    const mine = taken();
    expect(mine).toMatchObject(seen(s.camera));
    s.clusters.enter(other);
    const theirs = taken();
    expect(theirs).toMatchObject(seen(other));
    expect(theirs.first).toBeGreaterThan(mine.first + mine.cells);
    s.clusters.enter(s.camera);
    expect(taken()).toEqual(mine);
    expect(gpu.lists.attribute.version, 'a picture entered sends nothing').toBe(version);
    // The lamp in the lists of each stands where its camera has it.
    const words = gpu.lists.attribute.array as Uint32Array;
    for (const [c, at] of [[s.camera, mine], [other, theirs]] as const) {
      const listed = new Set(Array.from({ length: at.cells }, (_, cell) => decodeClusterList(words, at.first, at.cells, cell)).flat());
      expect(listed.size).toBe(1);
      const lamp = new THREE.Vector3().applyMatrix4(c.matrixWorldInverse);
      decodeClusterLight(words, [...listed][0]!).position.forEach((v, i) => expect(v).toBeCloseTo(lamp.getComponent(i), 4));
    }
    // One picture is gone: the lists are packed again for the one that stays, and no lamp is left in them once it goes out.
    s.lights.release('lamp');
    s.lights.select(() => 0, s.hidden);
    s.clusters.frame(s.renderer as never, [s.camera]);
    expect(gpu.lists.attribute.version).toBeGreaterThan(version);
    const { version: last } = gpu.lists.attribute;
    s.clusters.frame(s.renderer as never, [s.camera]);
    expect(gpu.lists.attribute.version, 'none twice: nothing to send').toBe(last);
    s.clusters.frame(s.renderer as never, cameras);
    expect(gpu.lists.attribute.version).toBeGreaterThan(last);
  });
});

describe('what no lamp needs any more', () => {
  const away = (s: ReturnType<typeof stage>, id: string): void => {
    s.docs.delete(id);
    s.lights.release(id);
    s.lights.select(() => 0, s.hidden);
    s.clusters.syncLight();
  };

  it('is kept for a while, then dropped; what comes back is kept twice as long', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.add('narrow', NARROW);
    s.frame();
    const kept: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      s.turned();
      const changed = s.told.changed;
      away(s, 'narrow');
      const t0 = clock;
      while (s.object()!.layered) s.frame();
      kept.push(clock - t0);
      expect(s.told.changed).toBe(changed + 1);
      s.turned();
      s.add('narrow', NARROW);
    }
    expect(kept.map((ms) => Math.round(ms / ABILITY_KEPT_MS))).toEqual([1, 2, 4]);
  });

  it('goes at once when the next picture is held for its programs anyway, and asks for nothing', () => {
    const s = stage();
    s.add('narrow', NARROW);
    s.frame();
    away(s, 'narrow');
    s.frame(3);
    expect(s.object()?.layered).toBe(true);
    const changed = s.told.changed;
    s.turns.shown = s.turns.turning = false;
    s.clusters.syncLight(true);
    expect(s.object()).toBeUndefined();
    expect(s.told.changed).toBe(changed);
  });

  it('is the same light when a lamp comes back: the programs that are kept fit it', () => {
    const s = stage();
    s.add('lamp', LAMP);
    s.frame();
    const before = s.object();
    away(s, 'lamp');
    while (s.object() !== undefined) s.frame();
    s.turned();
    s.add('lamp', LAMP);
    expect(s.object()).toBe(before);
  });

  it('defers shadow atlas draw when frame is called with drawAtlas=false until drawShadows is called', () => {
    const { renderer, renders } = recordingRenderer();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 200);
    camera.position.set(0, 2, 10);
    camera.updateMatrixWorld(true);
    const lights = createSceneLights({ scene, resources: {} as never, loadCookie: null, bakedLight: () => false, place: (_id, l) => void scene.add(l), shadingChanged: () => undefined, tagBits: new Map(), staticShadows: null });
    const docs = new Map<string, EntityDoc>();
    const hidden = new Set<string>();
    const clusters = new AdapterClusters({
      scene, lights, docs, hidden: () => hidden, roomSeen: () => true, bakedLight: () => false, sceneNames: () => ['test'], canvas: null,
      graph: { worldMatrixOf: (_id, out) => (out.makeTranslation(0, 3, 0), true), node: () => undefined },
      shadingChanged: () => undefined,
      movers: () => ({ changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] }), staticRevision: () => 0, drawAgain: () => undefined,
    });
    const e = { id: 'spot1', components: { light: { type: 'spot', color: '#ffffff', intensity: 10, range: 12, castShadow: true } } };
    docs.set('spot1', e as unknown as EntityDoc);
    lights.realize(e);
    lights.select(() => 0, hidden);
    clusters.syncLight();
    scene.updateMatrixWorld(true);
    renders.length = 0;
    clusters.frame(renderer as never, [camera], false);
    expect(renders).toHaveLength(0);
    clusters.drawShadows(renderer as never, camera);
    expect(renders.length).toBeGreaterThan(0);
  });
});
