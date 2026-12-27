/**
 * The lamps' shadow atlas drawn over frames, by the real plan, cameras and records through a renderer that records its
 * renders: a view is handed only the casters near its lamp and draws what three's own walk would, a mover has the views
 * it is in or left drawn again and no others, a lamp that waits for its turn is sampled from where its tiles were
 * drawn, and a flame that flickers draws nothing.
 */
import * as THREE from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { ClusterLights } from './cluster-build';
import { ATLAS_REDRAW_WAIT_FRAMES, ShadowAtlasPlan } from './shadow-atlas';
import { AdapterShadowAtlas, viewsHolding, type AtlasLight } from './shadow-atlas-draw';
import { CUBE_DIRECTIONS, CUBE_FACES, placeCubeFace } from './shadow-cube';
import { recordingRenderer } from './shadow-renderer-fixture';

const SIDE = 2048;
const FACES = [0, 1, 2, 3, 4, 5];
const NO_ONE = { changed: [], moved: [], still: [] };
const count = (bits: number): number => FACES.filter((f) => (bits & (1 << f)) !== 0).length;

/** What a point light at `at` sees through its six faces, as far as `far`. */
function pointViews(at: THREE.Vector3, far: number): { frusta: THREE.Frustum[]; reach: THREE.Sphere } {
  const frusta = Array.from({ length: CUBE_FACES }, (_, f) => {
    const c = new THREE.PerspectiveCamera(90, 1, 0.5, far);
    c.updateProjectionMatrix();
    placeCubeFace(c, f, at, null);
    return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
  });
  return { frusta, reach: new THREE.Sphere(at, far) };
}

type Lamp = { -readonly [K in keyof AtlasLight]: AtlasLight[K] };

/** Boxes every 6 m over a street of 600 m by 120 m. */
function street(): THREE.Scene {
  const scene = new THREE.Scene();
  const geometry = new THREE.BoxGeometry(1, 2, 1);
  const material = new THREE.MeshStandardNodeMaterial();
  for (let x = -300; x <= 300; x += 6) {
    for (let z = -60; z <= 60; z += 6) {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(x, 1, z);
      m.castShadow = true;
      m.name = `box ${x} ${z}`;
      scene.add(m);
    }
  }
  scene.updateMatrixWorld(true);
  return scene;
}

/** The atlas over `scene`, seen from (0, 2, 20), a frame at a time. */
function lamps(scene: THREE.Scene) {
  const { renderer, renders } = recordingRenderer();
  const changes = { movers: NO_ONE as { changed: number[]; moved: number[]; still: number[] } };
  const atlas = new AdapterShadowAtlas({ movers: () => changes.movers, staticRevision: () => 0 }, SIDE);
  const input = new ClusterLights();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
  camera.position.set(0, 2, 20);
  camera.updateMatrixWorld(true);
  const lights: Lamp[] = [];
  const cameras = [camera];
  return {
    atlas,
    changes,
    cameras,
    /** How large a lamp's tiles are (a share of the atlas). */
    sizeOf: (lamp: Lamp): number => atlas.shadows.data[input.shadow[lamp.slot]! * 4 + 19]!,
    point(x: number, z: number, reach = 10, range = reach): Lamp {
      const position = new THREE.Vector3(x, 3, z);
      const slot = input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach });
      const lamp: Lamp = { slot, key: { x, z }, kind: 'point', spot: null, position, turn: null, reach, range, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false };
      lights.push(lamp);
      return lamp;
    },
    /** One frame: its renders of the scene, a view of a lamp each. */
    frame() {
      renders.length = 0;
      atlas.prepare(renderer as never, { setAtlas: () => undefined } as never, cameras, lights, input);
      atlas.draw(renderer as never, scene, cameras[0]!);
      return renders.filter((r) => r.scene === scene);
    },
    /** A lamp's shadow record as the light loop reads it: where its tiles were drawn from. */
    drawnFrom(lamp: Lamp): number[] {
      const texel = input.shadow[lamp.slot]!;
      return [...atlas.shadows.data.subarray(texel * 4, texel * 4 + 12)];
    },
    settle(frames = 80): void {
      for (let f = 0; f < frames; f += 1) this.frame();
    },
  };
}

beforeEach(() => {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000 / 60));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the shadow atlas drawn over frames', () => {
  it('hands three the casters near a lamp, and draws in each view what three finds in the whole scene of what the lamp reaches', () => {
    /** Whether a box reaches within the 10 m a lamp at `eye` lights: one that does not shadows nothing. */
    const lit = (o: THREE.Object3D, eye: THREE.Vector3): boolean => (o as THREE.Mesh).geometry.boundingSphere!.clone().translate(o.position).intersectsSphere(new THREE.Sphere(eye, 10));
    const drawnBy = (listed: boolean): { tiles: Map<string, string[]>; met: number[]; meshes: number } => {
      const scene = street();
      // Three brings a scene up to date itself when it is told to: then it walks all of it.
      scene.matrixWorldAutoUpdate = !listed;
      const { children } = scene;
      const s = lamps(scene);
      s.point(0, 0);
      s.point(12, -14);
      const tiles = new Map<string, string[]>();
      const met: number[] = [];
      for (let f = 0; f < 8; f += 1) {
        for (const r of s.frame()) {
          const boxes = r.drawn.filter((o) => o.name.startsWith('box'));
          tiles.set(r.tile.join(), (listed ? boxes : boxes.filter((o) => lit(o, r.eye))).map((o) => o.name).sort());
          met.push(r.met);
        }
      }
      expect(scene.children).toBe(children);
      return { tiles, met, meshes: children.length };
    };
    const whole = drawnBy(false);
    const near = drawnBy(true);
    expect(near.tiles.size).toBe(12);
    expect(near.tiles).toEqual(whole.tiles);
    expect(Math.min(...whole.met)).toBeGreaterThan(whole.meshes);
    // The scene and the boxes that reach within 10 m of the lamp, not the street's 2,121.
    expect(near.meshes).toBeGreaterThan(2000);
    expect(Math.max(...near.met)).toBeLessThan(20);
  });

  it('draws the views a walker is in or was last drawn in, so none keeps its old depth, and only those', () => {
    const lamp = pointViews(new THREE.Vector3(0, 2.5, 0), 8);
    const faceAlong = (x: number, y: number, z: number): number => CUBE_DIRECTIONS.findIndex((d) => d[0] === x && d[1] === y && d[2] === z);
    const walkerAt = (x: number, z: number): number[] => [x, 0.9, z, 0.5];
    // Under the lamp: the face looking down only; far off along +x at its height: the face looking along +x; out of its reach: none.
    expect(viewsHolding(lamp, FACES, walkerAt(0, 0))).toBe(1 << faceAlong(0, -1, 0));
    expect(viewsHolding(lamp, FACES, [6, 2.5, 0, 0.3])).toBe(1 << faceAlong(1, 0, 0));
    expect(viewsHolding(lamp, FACES, [20, 2.5, 0, 0.3])).toBe(0);
    // An area light's views are told in the order of its tiles, not of the faces.
    expect(viewsHolding(lamp, [2, 3, faceAlong(1, 0, 0)], [6, 2.5, 0, 0.3])).toBe(0b100);

    // A walker crosses under the lamp, beside a light larger on screen that is drawn every frame.
    const plan = new ShadowAtlasPlan(SIDE);
    const [best, key] = [{}, {}];
    const frame = (dirty: number, moving: number): number => {
      const g = plan.update([{ key: best, rank: 1, fade: 1, dirty: 1, moving: 1 }, { key, rank: 0.4, fade: 1, faces: 6, dirty, moving }], 1 / 60).get(key)!;
      return g.draw === null ? 0 : g.views;
    };
    for (let f = 0; f < 60; f += 1) frame(0, 0);
    const shows: (number[] | null)[] = FACES.map(() => null);
    let drawn = 0;
    let steps = 0;
    const late = FACES.map(() => 0);
    for (; steps <= 280; steps += 1) {
      const at = walkerAt(-7 + steps * 0.05, 1);
      const now = viewsHolding(lamp, FACES, at);
      const views = frame(now, now);
      drawn += count(views);
      for (const f of FACES) {
        const is = (now & (1 << f)) !== 0 ? at : null;
        if ((views & (1 << f)) !== 0) shows[f] = is;
        late[f] = JSON.stringify(shows[f]) === JSON.stringify(is) ? 0 : late[f]! + 1;
        expect(late[f], `step ${steps}: frames face ${f} has shown the walker where it no longer is`).toBeLessThanOrEqual(ATLAS_REDRAW_WAIT_FRAMES);
      }
    }
    // About two faces a frame, not six.
    expect(drawn / steps).toBeLessThan(2.5);
    // It stops, then goes: the lamp shows what is there and draws nothing more.
    const at = walkerAt(1, 1);
    const now = viewsHolding(lamp, FACES, at);
    let views = frame(now, now);
    while (views !== 0) views = frame(0, now);
    expect([frame(0, now), frame(0, 0), frame(0, 0)]).toEqual([0, now, 0]);
  });

  it('samples a lamp that moved from where its tiles were drawn, until they are drawn from where it is', () => {
    const s = lamps(street());
    // A light nearer the eye, with somebody by it every frame, goes first; the other is carried past.
    s.point(0, 12);
    const carried = s.point(4, -6);
    s.settle();
    s.changes.movers = { changed: [], moved: [0, 0.5, 12, 0.3], still: [] };
    let drawnAt = s.drawnFrom(carried);
    let turns = 0;
    let waits = 0;
    for (let f = 0; f < 40; f += 1) {
      carried.position.x += 0.1;
      const views = s.frame();
      const from = s.drawnFrom(carried);
      // World to the lamp: the translation is where it was drawn from.
      const x = -from[3]!;
      if (Math.abs(x - carried.position.x) < 1e-4) {
        turns += 1;
        expect(views.length, 'its six views were drawn from there, this frame').toBeGreaterThanOrEqual(6);
      } else {
        waits += 1;
        expect(from, `frame ${f}: its record keeps the place its tiles show`).toEqual(drawnAt);
      }
      drawnAt = from;
    }
    // Three views are left beside the other light's: six are due every second frame.
    expect([turns, waits]).toEqual([20, 20]);
  });

  it('gives a lamp the tiles that the nearest of several players needs, and none where nobody sees it', () => {
    const scene = street();
    const l = lamps(scene);
    // Behind the first player, 30 m away.
    const lamp = l.point(0, 50, 6);
    l.settle();
    expect(l.frame().length + l.atlas.diagnostics()!.tiled).toBe(0);
    const near = new THREE.PerspectiveCamera(70, 0.5, 0.1, 200);
    near.position.set(0, 2, 58);
    near.updateMatrixWorld(true);
    l.cameras.push(near);
    l.settle();
    expect(l.atlas.diagnostics()!.tiled).toBe(1);
    // As large as the lamp has them for that player alone.
    const size = l.sizeOf(lamp);
    l.cameras.shift();
    l.settle();
    expect(size).toBeGreaterThan(0);
    expect(l.sizeOf(lamp)).toBe(size);
  });

  it('draws nothing for a flame that flickers, and draws it again when it burns twice as bright', () => {
    const s = lamps(street());
    // No range: its reach follows its brightness, frame by frame.
    const flame = s.point(0, 0, 8, 0);
    s.settle();
    for (let f = 0; f < 60; f += 1) {
      flame.reach = 8 * (1 + 0.15 * Math.sin(f));
      expect(s.frame()).toEqual([]);
    }
    flame.reach = 16;
    let views = 0;
    for (let f = 0; f < 4; f += 1) views += s.frame().length;
    expect(views).toBe(6);
  });
});
