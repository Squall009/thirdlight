/**
 * The lamps' shadow atlas drawn over frames, by the real plan, cameras and records through a renderer that records its
 * renders: a view is handed only the casters near its lamp and draws what three's own walk would, a mover has the views
 * it is in or left drawn again and no others, a lamp that waits for its turn is sampled from where its tiles were
 * drawn, and a flame that flickers draws nothing.
 */
import * as THREE from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { createAutoBatcher, markBatchable } from './batching';
import { ClusterLights } from './cluster-build';
import { LOD_OWNER_KEY } from './lod-switch';
import { passCastersOf } from './pass-casters';
import { SceneMovers, type FrameMovers } from './scene-movers';
import { ShadowAtlasPlan } from './shadow-atlas';
import { AdapterShadowAtlas, viewsHolding, type AtlasLight } from './shadow-atlas-draw';
import { CUBE_DIRECTIONS, CUBE_FACES, placeCubeFace } from './shadow-cube';
import { MOVING_CASTER_KEY, STATIC_CASTER_KEY } from './shadow-casters';
import { recordingRenderer, type RecordedRender } from './shadow-renderer-fixture';

const SIDE = 2048;
const FACES = [0, 1, 2, 3, 4, 5];
const NO_ONE = { changed: [], changedBy: [], shown: [], moved: [], movedBy: [], still: [], relevelled: [] };
/** What the test says moves ({@link FrameMovers}). */
type Moves = { [K in keyof FrameMovers]: number[] };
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

/** The atlas over `scene`, seen from (0, 2, 20), a frame at a time; `heard`: what moves in it (else what the test says does). */
function lamps(scene: THREE.Scene, heard: SceneMovers | null = null) {
  const { renderer, renders } = recordingRenderer();
  const changes = { movers: NO_ONE as Moves, revision: 0, statics: [] as number[], boxes: undefined as number[] | undefined, levels: [] as number[] };
  const statics = () => ({ spheres: changes.statics, levels: changes.levels, all: false, ...(changes.boxes !== undefined ? { boxes: changes.boxes } : {}) });
  const atlas = new AdapterShadowAtlas(
    { movers: (near) => heard?.movers(near) ?? changes.movers, staticRevision: () => changes.revision, staticChanges: statics, ...(heard !== null ? { standsSince: (o: THREE.Object3D) => heard.standsSince(o) } : {}) },
    SIDE,
  );
  const input = new ClusterLights();
  const camera = new THREE.PerspectiveCamera(70, 1, 0.1, 200);
  camera.position.set(0, 2, 20);
  camera.updateMatrixWorld(true);
  const lights: Lamp[] = [];
  const cameras = [camera];
  return {
    atlas,
    renderer,
    changes,
    cameras,
    /** Every render of the last frame: those of the scene, and of a tile's quad alone. */
    renders,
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

/** A spot over a street of boxes that never move, and a walker under it: what each render of a frame draws, and into which texture. */
function walked() {
  const scene = street();
  // As the frames' scene: its matrices are brought up to date once a frame, not by three.
  scene.matrixWorldAutoUpdate = false;
  scene.traverse((o) => void ((o as THREE.Mesh).isMesh === true && (o.userData[STATIC_CASTER_KEY] = true)));
  const walker = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.8, 0.5), new THREE.MeshStandardNodeMaterial());
  walker.name = 'walker';
  walker.castShadow = true;
  scene.add(walker);
  const s = lamps(scene);
  const lamp = s.point(3, 3, 6);
  const at = (x: number, z: number): void => {
    walker.position.set(x, 0.9, z);
    walker.updateMatrixWorld(true);
    s.changes.movers = { ...NO_ONE, moved: [x, 0.9, z, 1] };
  };
  at(3, 3);
  let atlas: THREE.RenderTarget | null = null;
  /** A frame's renders: whether into the atlas, and how many boxes, walkers and quads each drew. */
  const frame = () =>
    s.frame().map((r) => {
      atlas ??= r.target;
      const names = r.drawn.map((o) => o.name);
      return { atlas: r.target === atlas, tile: r.tile.join(), boxes: names.filter((n) => n.startsWith('box')).length, walker: names.includes('walker'), quads: names.filter((n) => n.startsWith('shadow atlas')) };
    });
  return { s, scene, lamp, walker, at, frame };
}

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
      for (let f = 0; f < 14; f += 1) {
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
        expect(late[f], `step ${steps}: frames face ${f} has shown the walker where it no longer is`).toBeLessThanOrEqual(3);
      }
    }
    // About two faces a frame, not six.
    expect(drawn / steps).toBeLessThan(2.5);
    // It stops, then goes: the lamp shows what is there and draws nothing more.
    const at = walkerAt(1, 1);
    const now = viewsHolding(lamp, FACES, at);
    frame(now, now);
    const drawnWhile = (moving: number): number[] => Array.from({ length: 12 }, () => frame(0, moving));
    drawnWhile(now);
    expect(drawnWhile(now)).toEqual(Array(12).fill(0));
    const gone = drawnWhile(0);
    // Each view it was in once, in the first frames.
    expect(gone.reduce((n, v) => n + v, 0)).toBe(now);
    expect(gone.slice(6)).toEqual(Array(6).fill(0));
  });

  it('samples a lamp that moved from where its tiles were drawn, until they are drawn from where it is', () => {
    const s = lamps(street());
    // A light nearer the eye, with somebody by it every frame, goes first; the other is carried past.
    s.point(0, 12);
    const carried = s.point(4, -6);
    s.settle();
    s.changes.movers = { ...NO_ONE, moved: [0, 0.5, 12, 0.3] };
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
    // A frame draws two views: six are due every third one.
    expect([turns, waits]).toEqual([13, 27]);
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

  describe('with somebody walking by a lamp', () => {
    it('draws the boxes round it apart once, and from then on the walker alone over a copy of them', () => {
      const { s, at, frame } = walked();
      // All its views at first, then those the walker is in, whole once more, then apart.
      const seen = [];
      for (let f = 0; f < 12; f += 1) seen.push(...frame());
      const apart = seen.filter((r) => !r.atlas);
      expect(apart.length).toBeGreaterThan(0);
      expect(apart.every((r) => r.boxes > 0 && !r.walker && r.quads.join() === 'shadow atlas wipe')).toBe(true);
      // A view's boxes are drawn apart at the place they have in the atlas, once.
      expect(new Set(apart.map((r) => r.tile)).size).toBe(apart.length);
      expect(seen.filter((r) => r.atlas).map((r) => r.tile)).toEqual(expect.arrayContaining(apart.map((r) => r.tile)));
      for (let f = 0; f < 10; f += 1) {
        at(3 + f * 0.01, 3);
        const views = frame();
        expect(views.length).toBeGreaterThan(0);
        for (const v of views) expect(v).toMatchObject({ atlas: true, boxes: 0, quads: ['shadow atlas standing'] });
        expect(views.some((v) => v.walker)).toBe(true);
      }
      expect(s.atlas.diagnostics()).toMatchObject({ mib: 16, layersDrawn: 0 });
    });

    it('draws them apart again when one is reported changed or is another, in a while when one is only drawn otherwise, and all at once while the lamp moves', () => {
      const { s, scene, lamp, frame } = walked();
      // (Longer than the changes after one are gathered for.)
      const settle = (): void => {
        for (let f = 0; f < 70; f += 1) frame();
        expect(frame().every((v) => v.atlas && v.boxes === 0)).toBe(true);
      };
      const box = scene.getObjectByName('box 0 6') as THREE.Mesh;
      const again = (what: string, waits = false): void => {
        const boxes = (frames: number): number => Array.from({ length: frames }, frame).flat().reduce((n, v) => n + v.boxes, 0);
        if (waits) expect(boxes(8), what).toBe(0);
        expect(boxes(waits ? 8 : 3), what).toBeGreaterThan(0);
        s.changes.statics = [];
        settle();
      };
      settle();
      s.changes.statics = [0, 1, 6, 1];
      again('reported where it stands');
      s.changes.revision += 1;
      again('changed anywhere');
      s.changes.movers = { ...s.changes.movers, shown: [0, 1, 6, 1] };
      frame();
      s.changes.movers = { ...s.changes.movers, shown: [] };
      again('shown after it was kept from the frames');
      (box.material as THREE.Material).needsUpdate = true;
      again('its material changed in place', true);
      box.userData[MOVING_CASTER_KEY] = true;
      box.name = 'cart';
      again('it moves from now on, and nobody told', true);
      // Drawn in another level of detail, or together with others: another draw stands where it stood.
      const other = scene.getObjectByName('box 0 0') as THREE.Mesh;
      const same = new THREE.Mesh(other.geometry, other.material);
      same.name = other.name;
      same.castShadow = true;
      same.matrixWorld.copy(other.matrixWorld);
      same.userData[STATIC_CASTER_KEY] = true;
      other.removeFromParent();
      scene.add(same);
      again('drawn otherwise', true);
      // What is merged is one draw at every level of what it holds.
      s.changes.levels = [0, 1, 6, 1];
      frame();
      s.changes.levels = [];
      again('told to be drawn in another level of detail', true);
      expect([frame(), frame()].flat().length).toBeGreaterThan(0);
      // Far from the lamp: none of its business; nor is a wide change whose box lies beside what the lamp reaches.
      s.changes.statics = [200, 1, 0, 1];
      expect(frame().every((v) => v.atlas && v.boxes === 0)).toBe(true);
      s.changes.statics = [20, 1, 3, 14];
      s.changes.boxes = [12, -7, -5, 28, 9, 11];
      expect(frame().every((v) => v.atlas && v.boxes === 0)).toBe(true);
      s.changes.boxes = [Number.NaN, 0, 0, 0, 0, 0];
      again('wide, and no box of it is known');
      s.changes.boxes = undefined;
      for (let f = 0; f < 6; f += 1) {
        lamp.position.x += 0.05;
        const views = frame();
        expect(views.length).toBeGreaterThanOrEqual(6);
        expect(views.every((v) => v.atlas && !v.quads.includes('shadow atlas standing'))).toBe(true);
      }
      settle();
    });
  });

  it('shows the first change of a wall that is built anew every frame at once, and those that follow gathered', () => {
    const { s, frame } = walked();
    for (let f = 0; f < 80; f += 1) frame();
    const boxes = (): number => frame().reduce((n, v) => n + v.boxes, 0);
    expect(boxes()).toBe(0);
    s.changes.statics = [0, 1, 6, 1];
    const drawn = Array.from({ length: 180 }, boxes);
    // The views it is in, one a frame, within the first frames; then again a second later, not every frame.
    const again = drawn.flatMap((n, f) => (n > 0 ? [f] : []));
    expect(again[0]!).toBeLessThan(3);
    expect(again.filter((f) => f >= 10 && f < 58)).toEqual([]);
    expect(again.some((f) => f >= 58 && f < 70)).toBe(true);
    expect(again.length).toBeLessThanOrEqual(9);
    // The last change is shown too, though nothing changes any more, and a host drawing on demand is asked for the frames until then.
    s.changes.statics = [];
    while (boxes() > 0);
    s.changes.statics = [0, 1, 6, 1];
    boxes();
    s.changes.statics = [];
    s.changes.movers = NO_ONE;
    let late = 0;
    let frames = 0;
    for (; s.atlas.moving() && frames < 100; frames += 1) late += boxes();
    expect(frames).toBeLessThan(80);
    expect(late).toBeGreaterThan(0);
    expect(boxes()).toBe(0);
  });

  it('draws the part of a view a static change lies in alone, whether something moves in the view or not', () => {
    for (const walks of [true, false]) {
      const { s, frame } = walked();
      if (!walks) s.changes.movers = NO_ONE;
      let size = 0;
      const wide = (v: { tile: string }): number => Number(v.tile.split(',')[2]);
      for (let f = 0; f < 80; f += 1) for (const v of frame()) if (wide(v) < SIDE) size = Math.max(size, wide(v));
      s.changes.statics = [0, 1, 6, 1];
      s.changes.boxes = [-0.5, 0, 5.5, 0.5, 2, 6.5];
      const all = frame();
      s.changes.statics = [];
      for (let f = 0; f < 4; f += 1) all.push(...frame());
      const drawn = all.filter((v) => v.boxes > 0);
      // The box itself in each view it is in, and what stands behind it or beside it; under the lamp and round it stand a dozen.
      expect(drawn.length).toBeGreaterThan(0);
      for (const v of drawn) expect(v.boxes).toBeLessThanOrEqual(3);
      expect(drawn.some((v) => wide(v) < size / 2)).toBe(true);
    }
  });

  it('shows every static change in the end, however changes, a walker and other levels of detail come together', () => {
    let s0 = 11;
    const next = (): number => ((s0 = (Math.imul(s0, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
    const { s, scene, walker, at } = walked();
    const near = scene.children.filter((o) => o.name.startsWith('box') && Math.hypot(o.position.x - 3, o.position.z - 3) < 9);
    const version = new Map<string, number>([...near.map((o) => [o.name, 0] as const), ['walker', 0]]);
    const changed = (name: string): void => void version.set(name, version.get(name)! + 1);
    /** By texture, its tiles, and which boxes each shows as they were changed how often. */
    const shown = new Map<unknown, Map<string, Map<string, number>>>();
    let layers: Map<string, Map<string, number>> | null = null;
    const expectHeld = (of: Map<string, number> | undefined): Map<string, number> => (expect(of).toBeDefined(), of!);
    let patched = 0;
    const frame = (): void => {
      for (const r of s.frame()) {
        const names = r.drawn.map((o) => o.name);
        // (The whole texture wiped once, and the one texel the copying quad's pipeline is made with.)
        if (r.tile[2] === SIDE || r.tile[2] === 1) continue;
        let tiles = shown.get(r.target);
        if (tiles === undefined) shown.set(r.target, (tiles = new Map()));
        const [x, y, w, h] = r.tile as [number, number, number, number];
        const around = [...tiles.keys()].find((k) => {
          const [tx, ty, size] = k.split(',').map(Number) as [number, number, number];
          return (w < size || h < size) && x >= tx && y >= ty && x + w <= tx + size && y + h <= ty + size;
        });
        const copied = names.includes('shadow atlas standing');
        let holds: Map<string, number>;
        if (around !== undefined) {
          patched += 1;
          holds = tiles.get(around)!;
        } else tiles.set(r.tile.join(), (holds = new Map(copied ? expectHeld(layers?.get(r.tile.join())) : [])));
if (r.target !== [...shown.keys()][0]) layers = tiles;
        for (const n of names) if (version.has(n)) holds.set(n, version.get(n)!);
      }
    };
    for (let f = 0; f < 600; f += 1) {
      s.changes.statics = [];
      s.changes.levels = [];
      for (const o of near) {
        if (next() < 0.01) {
          changed(o.name);
          s.changes.statics.push(o.position.x, 1, o.position.z, 1.3);
        }
      }
      if (next() < 0.02) {
        changed(near[0]!.name);
        s.changes.levels.push(near[0]!.position.x, 1, near[0]!.position.z, 1.3);
      }
      if (f % 100 < 60 && next() < 0.5) {
        changed('walker');
        at(1 + 4 * next(), 1 + 4 * next());
      } else s.changes.movers = { ...NO_ONE, still: [walker.position.x, 0.9, walker.position.z, 1] };
      frame();
    }
    s.changes.statics = [];
    s.changes.levels = [];
    // (Other levels are only taken in as something else has the view drawn: the walker goes round the lamp, in all its views.)
    for (let f = 0; f < 800; f += 1) {
      changed('walker');
      at(3 + 3 * Math.cos(f / 40), 3 + 3 * Math.sin(f / 40));
      frame();
    }
    s.changes.movers = { ...NO_ONE, still: [walker.position.x, 0.9, walker.position.z, 1] };
    for (let f = 0; f < 200; f += 1) frame();
    expect(patched).toBeGreaterThan(20);
    const [atlas] = shown.values();
    expect(atlas!.size).toBeGreaterThanOrEqual(6);
    let held = 0;
    for (const [tile, boxes] of atlas!) for (const [name, v] of boxes) {
      held += 1;
      expect(v, `${name} in ${tile}`).toBe(version.get(name));
    }
    expect(held).toBeGreaterThan(6);
  });

  describe('with placed models nobody marked static', () => {
    /** Six crates of one look and a barrel under a lamp, placed as the render graph places them, and a walker: what a frame's renders draw, by name. */
    function placed() {
      const scene = new THREE.Scene();
      scene.matrixWorldAutoUpdate = false;
      const movers = new SceneMovers();
      const batcher = createAutoBatcher(scene, { merging: 'off' });
      const put = (o: THREE.Object3D, x: number, z: number): void => void o.matrixWorld.makeTranslation(x, 1, z);
      const show = (m: THREE.Mesh): void => {
        scene.add(m);
        batcher.listed(m);
        movers.listed(m);
      };
      const hide = (m: THREE.Mesh): void => {
        scene.remove(m);
        batcher.unlisted(m);
        movers.unlisted(m);
      };
      const made = (name: string, geometry: THREE.BufferGeometry, material: THREE.Material, x: number, z: number): THREE.Mesh => {
        const m = new THREE.Mesh(geometry, material);
        m.name = name;
        m.castShadow = true;
        m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
        put(m, x, z);
        markBatchable(m);
        return m;
      };
      const model = (...of: Parameters<typeof made>): THREE.Mesh => {
        const m = made(...of);
        show(m);
        return m;
      };
      const wood = new THREE.MeshStandardNodeMaterial();
      const one = new THREE.BoxGeometry(1, 1, 1);
      const crates = Array.from({ length: 6 }, (_, i) => model(`crate ${i}`, one, wood, 1 + i, 2 + (i % 2) * 2));
      model('barrel', new THREE.CylinderGeometry(0.5, 0.5, 1), new THREE.MeshStandardNodeMaterial(), 5, 5);
      const s = lamps(scene, movers);
      s.point(3, 3, 6);
      const walker = model('walker', new THREE.BoxGeometry(0.5, 1.8, 0.5), new THREE.MeshStandardNodeMaterial(), 3, 3);
      const move = (o: THREE.Object3D, x: number, z: number): void => {
        put(o, x, z);
        batcher.moved(o);
        movers.moved(o);
      };
      // The crates a render draws of their batch, by where its copies stand.
      const copies = new Map<THREE.Object3D, string[][]>();
      const { renderObject } = s.renderer;
      s.renderer.renderObject = (o) => {
        const g = (o as THREE.Mesh).geometry as THREE.InstancedBufferGeometry;
        if (g.isInstancedBufferGeometry === true) {
          const at = (g.getAttribute('tlInstanceMatrix3') ?? g.getAttribute('tlInstanceMatrix')) as THREE.InterleavedBufferAttribute;
          const { array } = at.data;
          const names = Array.from({ length: g.instanceCount }, (_, i) => crates.find((c) => c.matrixWorld.elements[12] === array[i * 16 + 12] && c.matrixWorld.elements[14] === array[i * 16 + 14])?.name ?? 'nobody');
          copies.set(o, [...(copies.get(o) ?? []), names]);
        }
        renderObject(o);
      };
      let atlas: THREE.RenderTarget | null = null;
      /** The renders of the last frame, and the names of what each drew. */
      const last: { of: RecordedRender; names: string[] }[] = [];
      /** What a frame draws apart, and over the copy or at once: names, each once. */
      const frame = (): { apart: string[]; atlas: string[]; views: number } => {
        copies.clear();
        batcher.update(s.cameras[0]!);
        movers.update();
        const renders = s.frame();
        const out = { apart: new Set<string>(), atlas: new Set<string>() };
        last.length = 0;
        for (const of of s.renders) {
          const names = of.drawn.flatMap((o) => (copies.get(o) === undefined ? [o.name] : copies.get(o)!.shift()!));
          last.push({ of, names });
          if (of.scene !== scene) continue;
          atlas ??= of.target;
          for (const n of names) (of.target === atlas ? out.atlas : out.apart).add(n);
        }
        return { apart: [...out.apart].filter((n) => !n.startsWith('shadow')).sort(), atlas: [...out.atlas].filter((n) => !n.startsWith('shadow')).sort(), views: renders.length };
      };
      let step = 0;
      const walk = (): ReturnType<typeof frame> => {
        step += 1;
        move(walker, 3 + (step % 7) * 0.2, 3);
        return frame();
      };
      return { scene, crates, walk, move, walker, frame, last, made, show, hide };
    }
    const CRATES = Array.from({ length: 6 }, (_, i) => `crate ${i}`);

    it('keeps those that have not moved for a while with the static ones, a batch copy by copy, until they move', () => {
      const { scene, crates, walk, move } = placed();
      // At first nobody knows that they stand: they are drawn with the walker.
      const first = Array.from({ length: 10 }, () => walk());
      expect(new Set(first.flatMap((f) => f.atlas))).toEqual(new Set([...CRATES, 'barrel', 'walker']));
      const later = Array.from({ length: 40 }, () => walk());
      expect(new Set(later.flatMap((f) => f.apart))).toEqual(new Set([...CRATES, 'barrel']));
      expect(scene.children.some((o) => passCastersOf(o) !== null)).toBe(true);
      for (let f = 0; f < 5; f += 1) {
        const now = walk();
        expect(now).toMatchObject({ apart: [], atlas: ['walker'] });
        expect(now.views).toBeGreaterThan(0);
      }
      // One is pushed: it is drawn over the copy, which is made again without it, once.
      move(crates[2]!, 3.5, 2.25);
      const pushed = walk();
      expect(pushed.atlas).toEqual(['crate 2', 'walker']);
      expect(pushed.apart).not.toContain('crate 2');
      expect(pushed.apart).toEqual(expect.arrayContaining(['crate 0', 'crate 4']));
      // The views it was in and is in; then only the walker's, until it stands again.
      walk();
      expect(walk()).toMatchObject({ apart: [], atlas: ['crate 2', 'walker'] });
      // (Longer than at first: it only paused before.)
      const pause = Array.from({ length: 30 }, () => walk());
      expect(pause.flatMap((f) => f.apart)).toEqual([]);
      const rest = Array.from({ length: 70 }, () => walk());
      // Then it alone is drawn, over those that are there.
      expect(new Set(rest.flatMap((f) => f.apart))).toEqual(new Set(['crate 2']));
      expect(walk()).toMatchObject({ apart: [], atlas: ['walker'] });
    });

    it('draws those marked static with what stands, also where the others of their batch are far from the lamp', () => {
      const { crates, walk, move, show, hide } = placed();
      const near = crates.slice(0, 3);
      for (const c of near) {
        hide(c);
        c.userData[STATIC_CASTER_KEY] = true;
        show(c);
      }
      crates.slice(3).forEach((c, i) => move(c, 60 + 2 * i, 60));
      const first = Array.from({ length: 60 }, () => walk());
      expect(new Set(first.flatMap((f) => f.apart))).toEqual(new Set([...near.map((c) => c.name), 'barrel']));
      // From then on the walker alone is drawn over them.
      for (let f = 0; f < 5; f += 1) expect(walk()).toMatchObject({ apart: [], atlas: ['walker'] });
    });

    it.each([0, 2])('shows each where it is and nowhere else in the end, however they are pushed, come to rest, go and come back (%i of a batch marked static)', (still) => {
      const { scene, crates, walk, walker, move, frame, last, show, hide } = placed();
      crates.slice(0, still).forEach((c, i) => {
        hide(c);
        c.userData[STATIC_CASTER_KEY] = true;
        c.matrixWorld.makeTranslation(0.5 + 3.5 * i, 1, 2);
        show(c);
      });
      let s0 = 5;
      const next = (): number => ((s0 = (Math.imul(s0, 1664525) + 1013904223) | 0) >>> 0) / 2 ** 32;
      // (Eighths of a metre: a batch holds them exactly, so its copies are told apart by where they stand.)
      const somewhere = (): number => 3 + Math.round((next() - 0.5) * 64) / 8;
      const things = [...crates.slice(still), scene.getObjectByName('barrel') as THREE.Mesh];
      const cast = [...things, ...crates.slice(0, still), walker];
      const away = new Set<THREE.Mesh>();
      const placeOf = (o: THREE.Object3D): string => `${o.name} at ${o.matrixWorld.elements[12]!.toFixed(3)} ${o.matrixWorld.elements[14]!.toFixed(3)}`;
      /** What a texture shows where: the middle of what, and the texel it is on. */
      interface Mark {
        readonly what: string;
        readonly u: number;
        readonly v: number;
      }
      /** The middle of `o` as `of` draws it (null: beside its tile). */
      const markOf = (of: RecordedRender, o: THREE.Object3D): Mark | null => {
        const at = new THREE.Vector4(o.matrixWorld.elements[12], o.matrixWorld.elements[13], o.matrixWorld.elements[14], 1).applyMatrix4(of.projects);
        const [x, y, w, h] = of.tile as [number, number, number, number];
        const [ax, ay] = [at.x / at.w, at.y / at.w];
        return at.w > 0 && Math.abs(ax) < 1 && Math.abs(ay) < 1 ? { what: placeOf(o), u: x + ((ax + 1) / 2) * w, v: y + ((1 - ay) / 2) * h } : null;
      };
      const within = (of: RecordedRender) => ({ u, v }: Mark): boolean => u >= of.tile[0]! && u < of.tile[0]! + of.tile[2]! && v >= of.tile[1]! && v < of.tile[1]! + of.tile[3]!;
      const shown = new Map<THREE.RenderTarget | null, Mark[]>();
      /** The views as they were last drawn whole into the atlas, by tile. */
      const views = new Map<string, RecordedRender>();
      let atlas: THREE.RenderTarget | null = null;
      let [patches, over] = [0, 0];
      const note = (): void => {
        for (const { of, names } of last) {
          if (of.tile[2] === 1) continue;
          atlas ??= of.target;
          const quad = names.find((n) => n.startsWith('shadow atlas'));
          let marks = shown.get(of.target) ?? [];
          if (quad === undefined) over += 1;
          else marks = marks.filter((m) => !within(of)(m));
          if (quad === 'shadow atlas standing') marks.push(...[...shown].filter(([t]) => t !== atlas).flatMap(([, held]) => held.filter(within(of))));
          if (of.tile[2] !== of.tile[3]) patches += 1;
          else if (of.target === atlas && quad !== undefined && of.tile[2] !== SIDE) views.set(of.tile.join(), of);
          for (const n of names) {
            const o = cast.find((t) => t.name === n);
            const mark = o === undefined ? null : markOf(of, o);
            if (mark !== null) marks.push(mark);
          }
          shown.set(of.target, marks);
        }
      };
      for (let f = 0; f < 6000; f += 1) {
        const o = things[Math.floor(next() * things.length)]!;
        if (next() < 0.01) {
          if (away.delete(o)) show(o);
          else if (next() < 0.3) {
            away.add(o);
            hide(o);
          } else move(o, somewhere(), somewhere());
        }
        walk();
        note();
      }
      for (const o of away) show(o);
      // The walker goes on round the lamp until all of them stand again, so that every view is drawn once more.
      for (let f = 0; f < 2400; f += 1) {
        move(walker, 3 + 3 * Math.cos(f / 40), 3 + 3 * Math.sin(f / 40));
        frame();
        note();
      }
      expect(patches).toBeGreaterThan(10);
      expect(over).toBeGreaterThan(10);
      expect(views.size).toBe(6);
      const list = (marks: readonly Mark[]): string[] => [...new Set(marks.map((m) => `${m.what}: ${m.u.toFixed(1)} ${m.v.toFixed(1)}`))].sort();
      let seen = 0;
      for (const of of views.values()) {
        const there = cast.flatMap((o) => markOf(of, o) ?? []);
        seen += there.length;
        expect(list(shown.get(atlas)!.filter(within(of)))).toEqual(list(there));
      }
      expect(seen).toBe(cast.length);
    });

    /** A lantern of two levels of detail under the lamp, and how to have it drawn in the other. */
    function lantern({ made, show, hide }: ReturnType<typeof placed>) {
      const lod = new THREE.LOD();
      lod.matrixWorld.makeTranslation(4, 1, 1);
      const levels = ['near', 'far'].map((name) => {
        const m = made(name, new THREE.CylinderGeometry(0.2, 0.2, 1), new THREE.MeshStandardNodeMaterial(), 4, 1);
        m.userData[LOD_OWNER_KEY] = lod;
        return m;
      });
      let level = 0;
      show(levels[0]!);
      return (): void => {
        hide(levels[level]!);
        level = 1 - level;
        show(levels[level]!);
      };
    }

    it('keeps them while one is only drawn in another level of detail, and draws them at the levels they are in once those stay', () => {
      const p = placed();
      const relevel = lantern(p);
      for (let f = 0; f < 60; f += 1) p.walk();
      const same = { apart: [], atlas: ['walker'] };
      expect(p.walk()).toMatchObject(same);
      for (let f = 0; f < 30; f += 1) {
        if (f % 2 === 0) relevel();
        expect(p.walk()).toMatchObject(same);
      }
      // The view that shows it, or two where it stands between them: one a frame, each once.
      const rest = Array.from({ length: 60 }, () => p.walk());
      const again = rest.filter((f) => f.apart.length > 0);
      expect(again.length).toBeGreaterThan(0);
      expect(again.length).toBeLessThanOrEqual(6);
      expect(again.flatMap((f) => f.apart)).toContain('far');
      expect(rest.flatMap((f) => [...f.apart, ...f.atlas])).not.toContain('near');
      expect(p.walk()).toMatchObject(same);
    });

    it('draws a view nothing moves in once more, when the levels in it have stayed for a while', () => {
      const p = placed();
      const relevel = lantern(p);
      p.hide(p.walker);
      for (let f = 0; f < 60; f += 1) p.frame();
      const none = { apart: [], atlas: [], views: 0 };
      expect(p.frame()).toEqual(none);
      relevel();
      const after = Array.from({ length: 80 }, () => p.frame());
      expect(after.slice(0, 20)).toEqual(Array.from({ length: 20 }, () => none));
      const drawn = after.filter((f) => f.views > 0);
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.every((f) => f.views === 1)).toBe(true);
      expect(drawn.flatMap((f) => f.atlas)).toContain('far');
      expect(p.frame()).toEqual(none);
    });
  });
});
