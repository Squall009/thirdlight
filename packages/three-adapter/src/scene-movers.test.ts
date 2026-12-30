/**
 * What the lamps are told of movers: a figure that stands and breathes is there but has not moved, one that steps or
 * turns has, a slow move counts once it adds up to something a shadow can show, what the graph moves counts where it
 * was and where it is, and what comes, goes, is shown or casts from now on counts once.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { CharacterSkeleton, PLACE_FLOATS, placeOf } from './character-skeleton';
import { INTERACTION_REACH_M } from './interaction-field';
import { LOD_OWNER_KEY } from './lod-switch';
import type { MoveHearer } from './object-news';
import { SceneMovers } from './scene-movers';
import { HANGING_CASTER_KEY, MOVING_CASTER_KEY, reportsOwnCasts, STATIC_CASTER_KEY } from './shadow-casters';
import type { EyeList } from './view-eyes';
import { WIND_REACH_KEY } from './wind-reach';

/** The lamps asked about: one at the origin reaching 10 m. */
const LAMP = [0, 0, 0, 10];

function box(x: number, casts = true): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  m.castShadow = casts;
  // As the render graph keeps what it places: nothing composes its matrices but the graph.
  m.matrixAutoUpdate = false;
  m.matrixWorldAutoUpdate = false;
  at(m, x);
  return m;
}

function at(o: THREE.Object3D, x: number): void {
  o.matrixWorld.makeTranslation(x, 0, 0);
}

/**
 * A figure 2 m tall with a spine and an arm, modelled in units of `scale` metres, posed by its joints' world matrices;
 * `asked`: its skeleton follows a pose, which has them in its list and leaves the joints' own as they were.
 */
function figure(x: number, scale = 1, asked = false) {
  const skin = new THREE.SkinnedMesh(new THREE.CapsuleGeometry(0.4, 1.2), new THREE.MeshBasicMaterial());
  const bones = [new THREE.Bone(), new THREE.Bone()];
  skin.castShadow = true;
  skin.matrixAutoUpdate = false;
  skin.matrixWorldAutoUpdate = false;
  skin.userData[MOVING_CASTER_KEY] = true;
  // Its bounds as the engine sets them: those of its clips, a sphere of 1 m.
  skin.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1 / scale);
  const e = new THREE.Euler();
  const q = new THREE.Quaternion();
  const places = bones.map(() => new THREE.Matrix4());
  const list = new Float64Array(bones.length * PLACE_FLOATS);
  const pose = (px: number, lift = 0, turn = 0): void => {
    skin.matrixWorld.compose(new THREE.Vector3(px, 0, 0), new THREE.Quaternion(), new THREE.Vector3(scale, scale, scale));
    places[0]!.copy(skin.matrixWorld);
    places[1]!.compose(new THREE.Vector3(px + 0.3, lift, 0), q.setFromEuler(e.set(0, 0, turn)), new THREE.Vector3(scale, scale, scale));
    places.forEach((m, i) => (asked ? placeOf(m.elements, list, i * PLACE_FLOATS) : void bones[i]!.matrixWorld.copy(m)));
  };
  pose(x);
  const skeleton = new CharacterSkeleton(bones, bones.map(() => new THREE.Matrix4()));
  if (asked) skeleton.follow({ places: list, settle: () => undefined }, (bone) => bones.indexOf(bone as THREE.Bone) * PLACE_FLOATS);
  skin.skeleton = skeleton;
  return { skin, pose };
}

const xs = (s: ArrayLike<number>): number[] => Array.from({ length: s.length / 4 }, (_, i) => Math.round(s[i * 4]! * 1000) / 1000);

/** The spheres of what is posed in a frame as [moved, still] (x of each), after the frame's update. */
function frame(m: SceneMovers, lamps: readonly number[] = LAMP): [number[], number[]] {
  m.update();
  const { moved, still } = m.movers(lamps);
  return [xs(moved), xs(still)];
}

/** The spheres of what changed in a frame (x of each), after the frame's update. */
function changes(m: SceneMovers): number[] {
  m.update();
  return xs(m.movers(LAMP).changed);
}

/** How far what changed and what moved in a frame went (mm), after the frame's update. */
function steps(m: SceneMovers): { changed: number[]; moved: number[] } {
  m.update();
  const { changedBy, movedBy } = m.movers(LAMP);
  const mm = (by: ArrayLike<number>): number[] => Array.from(by, (v) => Math.round(v * 1000));
  return { changed: mm(changedBy), moved: mm(movedBy) };
}

describe('what moves near the lamps', () => {
  it('a figure that stands is there and has not moved, though it is posed every frame; one that steps, lifts or turns a joint has', () => {
    for (const [scale, asked] of [[1, false], [0.01, false], [3, false], [1, true]] as const) {
      const m = new SceneMovers();
      const { skin, pose } = figure(2, scale, asked);
      m.listed(skin);
      // It comes into the scene.
      expect(frame(m)[0].length, `scale ${scale}`).toBeGreaterThan(0);
      expect(frame(m)).toEqual([[], [2]]);
      const next = (): [number[], number[]] => {
        // The graph says so each frame it poses it.
        m.moved(skin);
        return frame(m);
      };
      expect(next()).toEqual([[], [2]]);
      pose(2, 0.006);
      expect(next()).toEqual([[2], []]);
      expect(next()).toEqual([[], [2]]);
      // Its arm turns: 5 mm at a quarter of its radius.
      pose(2, 0.006, 0.01);
      expect(next()).toEqual([[], [2]]);
      pose(2, 0.006, 0.03);
      expect(next()).toEqual([[2], []]);
      pose(2.5, 0.006, 0.03);
      expect(next()).toEqual([[2.5], []]);
    }
  });

  it('a slow move counts each time it has added up to 5 mm, not every frame and not never', () => {
    const m = new SceneMovers();
    const { skin, pose } = figure(2);
    m.listed(skin);
    frame(m);
    let counted = 0;
    for (let f = 1; f <= 100; f += 1) {
      pose(2 + f * 0.001);
      counted += frame(m)[0].length;
    }
    expect(counted).toBeGreaterThanOrEqual(15);
    expect(counted).toBeLessThanOrEqual(20);
  });

  it('is told by the joints a figure\'s outline hangs on: a finger goes where its hand does, in whatever order they are listed', () => {
    const { skin } = figure(2);
    const [spine, hand, finger] = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
    spine.add(hand);
    hand.add(finger);
    at(spine, 2);
    at(hand, 2.3);
    at(finger, 2.35);
    skin.skeleton = new CharacterSkeleton([finger, hand, spine], [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()]);
    const m = new SceneMovers();
    m.listed(skin);
    frame(m);
    at(finger, 2.37);
    expect(frame(m)).toEqual([[], [2]]);
    at(hand, 2.32);
    expect(frame(m)).toEqual([[2], []]);
  });

  it('looks only at figures near the lamps, each once a frame, and once for the meshes that share a skeleton', () => {
    const m = new SceneMovers();
    const near = figure(2);
    const far = figure(50);
    const coat = new THREE.SkinnedMesh(near.skin.geometry, near.skin.material);
    coat.castShadow = true;
    coat.boundingSphere = near.skin.boundingSphere;
    coat.matrixAutoUpdate = false;
    coat.matrixWorldAutoUpdate = false;
    coat.matrixWorld = near.skin.matrixWorld;
    coat.skeleton = near.skin.skeleton;
    for (const s of [near.skin, coat, far.skin]) m.listed(s);
    frame(m);
    frame(m);
    near.pose(2.2);
    far.pose(50.2);
    expect(frame(m)).toEqual([[2.2, 2.2], []]);
    // Asked again in the frame, for other lamps too: the ones looked at stand as found, the far one is looked at now.
    const again = m.movers([...LAMP, 50, 0, 0, 10]);
    expect(again.moved.length / 4).toBe(3);
    expect(frame(m)).toEqual([[], [2.2, 2.2]]);
    expect(frame(m, [])).toEqual([[], []]);
  });

  it('a part of an animated hierarchy has moved when it did, however far its hinge is', () => {
    const m = new SceneMovers();
    const door = box(3);
    door.userData[MOVING_CASTER_KEY] = true;
    // Its far edge is 2 m from the hinge it turns on.
    door.geometry.translate(1.5, 0, 0);
    m.listed(door);
    frame(m);
    const next = (): number[] => {
      m.moved(door);
      return frame(m)[0];
    };
    expect(next()).toEqual([]);
    door.matrixWorld.makeRotationY(0.001).setPosition(3, 0, 0);
    expect(next()).toEqual([]);
    door.matrixWorld.makeRotationY(0.004).setPosition(3, 0, 0);
    expect(next().length).toBe(1);
    expect(next()).toEqual([]);
    expect(changes(m)).toEqual([]);
  });

  it('what the graph places has moved when the graph says so, from where it was when that was last told, a step or a leap', () => {
    const m = new SceneMovers();
    const crate = box(-3);
    m.listed(crate);
    expect(changes(m)).toEqual([-3]);
    at(crate, -2.9);
    m.moved(crate);
    expect(changes(m)).toEqual([-2.9, -3]);
    expect(changes(m)).toEqual([]);
    at(crate, 8);
    m.moved(crate);
    expect(changes(m)).toEqual([8, -2.9]);
    // It turns where it stands.
    m.moved(crate);
    expect(changes(m)).toEqual([8]);
    // It is moved and taken out in one frame; when it comes back it is new there.
    at(crate, 40);
    m.unlisted(crate);
    expect(changes(m)).toEqual([40, 8]);
    at(crate, 1);
    m.listed(crate);
    expect(changes(m)).toEqual([1]);
    expect(frame(m)).toEqual([[], []]);
  });

  it('says how far each went: the part of it that went the furthest, by a turn too; what came, left or was written in place, nobody knows', () => {
    const m = new SceneMovers();
    const crate = box(1);
    const { skin, pose } = figure(4);
    m.listed(crate);
    m.listed(skin);
    // Both came (and nobody knew where the figure's joints were before).
    expect(steps(m)).toEqual({ changed: [Infinity, Infinity], moved: [Infinity] });
    at(crate, 1.25);
    m.moved(crate);
    pose(4.2);
    // The crate where it is and where it was.
    expect(steps(m)).toEqual({ changed: [250, 250], moved: [200] });
    // A door's leaf turns about its own middle: its corner goes, by its radius at most twice.
    crate.matrixWorld.makeRotationY(0.1).setPosition(1.25, 0, 0);
    m.moved(crate);
    // The figure's arm turns: a joint carries a quarter of its radius.
    pose(4.2, 0, 0.2);
    const turned = steps(m);
    expect(turned.changed.length).toBe(1);
    expect(turned.changed[0]!).toBeGreaterThan(80);
    expect(turned.changed[0]!).toBeLessThan(180);
    expect(turned.moved.length).toBe(1);
    expect(turned.moved[0]!).toBeGreaterThan(40);
    expect(turned.moved[0]!).toBeLessThan(60);
    // Told to have moved, and it did not.
    m.moved(crate);
    expect(steps(m)).toEqual({ changed: [0], moved: [] });
    m.noteMoved([0, 0, 0, 1, 2, 0, 0, 1]);
    m.unlisted(crate);
    expect(steps(m)).toEqual({ changed: [Infinity, Infinity, Infinity], moved: [] });
  });

  it('what the graph has not moved for a while stands, since the frame it was last moved in; what is posed, or shaped by anything else, does not', () => {
    const m = new SceneMovers();
    const crate = box(1);
    const wall = box(2);
    wall.userData[STATIC_CASTER_KEY] = true;
    const flag = box(3);
    (flag.material as THREE.Material & { positionNode?: unknown }).positionNode = {};
    const { skin } = figure(4);
    for (const o of [crate, wall, flag, skin]) m.listed(o);
    const wait = (frames: number): void => {
      for (let i = 0; i < frames; i += 1) m.update();
    };
    wait(2);
    expect(m.standsSince(crate)).toBe(0);
    wait(30);
    const first = m.standsSince(crate);
    expect(first).toBeGreaterThan(0);
    wait(5);
    expect(m.standsSince(crate)).toBe(first);
    expect([wall, flag, skin, box(9)].map((o) => m.standsSince(o))).toEqual([0, 0, 0, 0]);
    // Moved, though it turned where it stands: it does not, and then it stands since later. It only paused, so it has to stay longer now.
    m.moved(crate);
    expect(m.standsSince(crate)).toBe(0);
    wait(30);
    expect(m.standsSince(crate)).toBe(0);
    wait(60);
    const second = m.standsSince(crate);
    expect(second).toBeGreaterThan(first);
    // Its vertices are written again in place, or it is another shape now: nobody says so, and it is found within four frames.
    const found = (): number => {
      let at = 0;
      for (let n = 1; n <= 8 && at === 0; n += 1) {
        m.update();
        if (m.standsSince(crate) === 0) at = n;
      }
      return at;
    };
    crate.geometry.getAttribute('position').needsUpdate = true;
    const at1 = found();
    expect([at1 > 0, at1 <= 4]).toEqual([true, true]);
    wait(90);
    expect(m.standsSince(crate)).toBe(0);
    wait(300);
    expect(m.standsSince(crate)).toBeGreaterThan(second);
    // One carried about that pauses again and again counts as standing in ever fewer of its pauses.
    const bag = box(5);
    m.listed(bag);
    let stood = 0;
    for (let pause = 0; pause < 12; pause += 1) {
      at(bag, 5 + pause * 0.1);
      m.moved(bag);
      wait(100);
      if (m.standsSince(bag) !== 0) stood += 1;
    }
    expect(stood).toBe(2);
    crate.geometry = new THREE.SphereGeometry();
    const at2 = found();
    expect([at2 > 0, at2 <= 4]).toEqual([true, true]);
    m.unlisted(crate);
    wait(30);
    expect(m.standsSince(crate)).toBe(0);
  });

  it('what moved just now is not looked at for more; what it became meanwhile counts once it has rested', () => {
    const m = new SceneMovers();
    const crate = box(1);
    const { geometry } = crate;
    let looks = 0;
    Object.defineProperty(crate, 'geometry', { get: () => ((looks += 1), geometry) });
    m.listed(crate);
    const asked = (): [number, number] => {
      looks = 0;
      const since = m.standsSince(crate);
      return [since, looks];
    };
    for (let i = 0; i < 10; i += 1) {
      at(crate, i);
      m.moved(crate);
      expect(asked()).toEqual([0, 0]);
      m.update();
    }
    for (let i = 0; i < 100 && asked()[1] === 0; i += 1) m.update();
    // It is looked at every fourth frame from then on, however often it is asked for.
    const seen = Array.from({ length: 12 }, () => {
      m.update();
      const [since, looked] = asked();
      expect([since > 0, asked()[1]]).toEqual([true, 0]);
      return looked;
    });
    expect(seen.reduce((n, x) => n + x, 0)).toBe(3);
    // Moved, and written over while it does: it stood long enough, and has to stand as it is now for as long again.
    m.moved(crate);
    m.update();
    geometry.getAttribute('position').needsUpdate = true;
    let rested = 0;
    let stood = 0;
    for (let n = 1; stood === 0 && n < 1000; n += 1, m.update()) {
      const [answer, seenNow] = asked();
      if (seenNow > 0 && rested === 0) rested = n;
      if (answer !== 0) stood = n;
    }
    expect(rested).toBeGreaterThan(5);
    expect(stood).toBeGreaterThan(2 * rested - 2);
  });

  it('a plant stands while every eye is past its wind\'s reach, and sways from when one comes within it; one the wind reaches everywhere never stands', () => {
    /** A plant's material, its wind ending `reach` metres from the eye (0: nowhere). */
    const plant = (x: number, reach: number): THREE.Mesh => {
      const o = box(x);
      Object.assign(o.material, { positionNode: {} });
      (o.material as THREE.Material).userData[WIND_REACH_KEY] = reach;
      return o;
    };
    const m = new SceneMovers();
    const [tree, everywhere, mixed] = [plant(100, 60), plant(100, 0), plant(100, 60)];
    // Bark that the wind bends, and leaves that something else moves too.
    mixed.material = [mixed.material as THREE.Material, Object.assign(new THREE.MeshBasicMaterial(), { positionNode: {} })];
    for (const o of [tree, everywhere, mixed]) m.listed(o);
    const eyes = (...x: number[]): EyeList => ({ eyes: x.flatMap((v) => [v, 0, 0]), count: x.length });
    /** `frames` drawn frames seen from there, the plants asked about in each as the maps do. */
    const seen = (from: EyeList | null, frames = 30): boolean[] => {
      for (let i = 0; i < frames; i += 1) {
        m.update(from);
        for (const o of [tree, everywhere, mixed]) m.stands(o);
      }
      return [tree, everywhere, mixed].map((o) => m.stands(o));
    };
    expect(seen(eyes(0))).toEqual([true, false, false]);
    // Its nearest branch is 0.9 m from its middle.
    expect(seen(eyes(39), 1)).toEqual([true, false, false]);
    expect(seen(eyes(39.5), 1)).toEqual([false, false, false]);
    // An eye at the edge does not have it come and go.
    expect(seen(eyes(38.5), 200)).toEqual([false, false, false]);
    expect(seen(eyes(30), 1)).toEqual([false, false, false]);
    expect(seen(eyes(30), 100)).toEqual([true, false, false]);
    // The other player stands beside it.
    expect(seen(eyes(30, 95), 1)).toEqual([false, false, false]);
    // Nobody says where it is seen from.
    expect(seen(null, 2000)).toEqual([false, false, false]);
  });

  it('a mesh that draws many tells when they reach further: the wind is asked by where they are now, and no lamp hears of it', () => {
    const m = new SceneMovers();
    const o = box(100);
    Object.assign(o.material, { positionNode: {} });
    (o.material as THREE.Material).userData[WIND_REACH_KEY] = 60;
    m.listed(o);
    const seen = (x: number, frames: number): boolean => {
      for (let i = 0; i < frames; i += 1) {
        m.update({ eyes: [x, 0, 0], count: 1 });
        m.stands(o);
      }
      return m.stands(o);
    };
    expect(seen(0, 100)).toBe(true);
    m.movers(LAMP);
    // One came 50 m nearer to the eye.
    o.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(-25, 0, 0), 26);
    m.rebound(o);
    expect(m.stands(o)).toBe(false);
    expect(changes(m)).toEqual([]);
    // What the scene does not draw is nobody's.
    expect(() => m.rebound(box(3))).not.toThrow();
  });

  it('a plant is left standing no nearer to an eye than something there may press it down', () => {
    const m = new SceneMovers();
    const o = box(100);
    Object.assign(o.material, { positionNode: {} });
    (o.material as THREE.Material).userData[WIND_REACH_KEY] = 5;
    m.listed(o);
    const at_ = (x: number): boolean => {
      for (let i = 0; i < 2000; i += 1) m.update({ eyes: [x, 0, 0], count: 1 });
      return m.stands(o);
    };
    expect([at_(100 - INTERACTION_REACH_M - 4), at_(100 - INTERACTION_REACH_M)]).toEqual([true, false]);
  });

  it('whoever places it in every frame tells what is kept of it; the kept maps hear of it when it sets off, not again while it is under way', () => {
    const strayed: THREE.Object3D[] = [];
    const m = new SceneMovers({ strayed: (o) => void strayed.push(o), relevelled: () => undefined });
    const crate = box(4);
    m.listed(crate);
    const kept: MoveHearer[] = [];
    m.hears(crate, kept);
    m.hears(box(4), kept);
    expect(kept.length, 'nothing is kept of what is not listed').toBe(1);
    /** A frame in which the crate is placed at `x` (null: nothing places it): how often the kept maps hear of it. */
    const heardIn = (x: number | null): number => {
      strayed.length = 0;
      if (x !== null) {
        at(crate, x);
        kept[0]!.moved();
      }
      m.update();
      return strayed.length;
    };
    expect([null, null, 4.1, 4.2, 4.3, null, 4.4, 4.5].map(heardIn)).toEqual([0, 0, 1, 0, 0, 0, 1, 0]);
    // The lamps hear of each step: where it was, and where it is.
    at(crate, 4.6);
    kept[0]!.moved();
    expect(steps(m)).toEqual({ changed: [100, 100], moved: [] });
    expect(m.standsSince(crate)).toBe(0);
  });

  it('what hangs is posed as it swings alone: it stands once it has hung still for a while, and moved by as much as its joints did; played on, it is posed every frame', () => {
    const strayed: THREE.Object3D[] = [];
    const m = new SceneMovers({ strayed: (o) => void strayed.push(o), relevelled: () => undefined });
    const { skin, pose } = figure(4);
    skin.userData[HANGING_CASTER_KEY] = true;
    const wait = (frames: number): void => {
      for (let i = 0; i < frames; i += 1) m.update();
    };
    m.listed(skin);
    expect(changes(m)).toEqual([4]);
    wait(30);
    const since = m.standsSince(skin);
    expect([since > 0, m.stands(skin), frame(m)], 'nobody looks at its joints').toEqual([true, true, [[], []]]);
    // Posed again, and as good as where it hung.
    strayed.length = 0;
    pose(4, 0.002);
    m.moved(skin);
    expect([m.standsSince(skin), strayed, changes(m)]).toEqual([since, [], []]);
    pose(4, 0.02);
    m.moved(skin);
    expect([m.standsSince(skin), strayed]).toEqual([0, [skin]]);
    expect(steps(m)).toEqual({ changed: [20], moved: [] });
    wait(100);
    expect(m.standsSince(skin)).toBeGreaterThan(since);
    // Something plays on it from now on, whether it moves in this frame or not.
    delete skin.userData[HANGING_CASTER_KEY];
    strayed.length = 0;
    m.moved(skin);
    expect([m.standsSince(skin), strayed]).toEqual([0, [skin]]);
    wait(100);
    expect([m.standsSince(skin), frame(m)]).toEqual([0, [[], [4]]]);
  });

  it('another level of detail of what stands is neither new nor gone and stands for as long; with none in its place, or moved, it is', () => {
    const m = new SceneMovers();
    const lod = new THREE.LOD();
    const place = (x: number): void => void lod.matrixWorld.makeTranslation(x, 0, 0);
    place(1);
    // Two meshes to its nearest level, each off its middle by a share of its own.
    const [near, glass, far] = [1, 1.125, 1.25].map((x) => {
      const o = box(x);
      o.userData[LOD_OWNER_KEY] = lod;
      return o;
    }) as [THREE.Mesh, THREE.Mesh, THREE.Mesh];
    const told = (): [number[], number[]] => {
      m.update();
      const { changed, relevelled } = m.movers(LAMP);
      return [xs(changed).sort(), xs(relevelled).sort()];
    };
    const wait = (): void => {
      for (let i = 0; i < 30; i += 1) m.update();
    };
    for (const o of [near, glass]) m.listed(o);
    expect(told()).toEqual([[1, 1.125], []]);
    wait();
    const since = m.standsSince(near);
    expect(since).toBeGreaterThan(0);
    expect([...m.levelsOf(near)]).toEqual([near, glass]);
    // Whichever comes first, the one that goes or the one that takes its place.
    for (const o of [near, glass]) m.unlisted(o);
    m.listed(far);
    expect(told()).toEqual([[], [1, 1.125, 1.25]]);
    expect([...m.levelsOf(far)]).toEqual([far]);
    expect([...m.levelsOf(box(3))]).toEqual([]);
    expect(m.standsSince(far)).toBe(since);
    for (const o of [near, glass]) m.listed(o);
    m.unlisted(far);
    expect(told()).toEqual([[], [1, 1.125, 1.25]]);
    expect([near, glass].map((o) => m.standsSince(o))).toEqual([since, since]);
    // Past the distance it is drawn at, and back.
    for (const o of [near, glass]) m.dropped(o);
    expect(told()).toEqual([[1, 1.125], []]);
    m.listed(far);
    expect(told()).toEqual([[1.25], []]);
    expect(m.standsSince(far)).toBe(0);
    wait();
    // It was moved, and is drawn in another level in the same frame.
    place(5);
    at(far, 5.25);
    m.moved(far);
    m.unlisted(far);
    at(near, 5);
    m.listed(near);
    expect(told()).toEqual([[1.25, 5, 5.25], [5.25]]);
    expect(m.standsSince(near)).toBe(0);
  });

  it('what comes into the scene, leaves it or casts from now on counts once; what casts nothing never, and a static caster is the static shadows\' to tell', () => {
    const m = new SceneMovers();
    const crate = box(1);
    const ghost = box(2, false);
    const wall = box(3);
    wall.userData[STATIC_CASTER_KEY] = true;
    for (const o of [crate, ghost, wall]) m.listed(o);
    expect(changes(m)).toEqual([1]);
    expect(changes(m)).toEqual([]);
    for (const o of [ghost, wall]) m.moved(o);
    expect(changes(m)).toEqual([]);
    // Its model's shadow flags came after its meshes were listed.
    const root = new THREE.Group();
    root.add(ghost, box(9));
    ghost.castShadow = true;
    m.castsNow(root);
    expect(changes(m)).toEqual([2]);
    m.unlisted(crate);
    m.dropped(crate);
    expect(changes(m)).toEqual([1]);
    m.moved(crate);
    // Copies of an instance set written in place are told as they are.
    m.noteMoved([7, 0, 0, 1]);
    expect(changes(m)).toEqual([7]);
    expect(frame(m)).toEqual([[], []]);
  });

  it('what is shown after it was kept from the frames counts once, though nothing of it moved: whatever casts below it, a static caster and a figure that stands too', () => {
    const m = new SceneMovers();
    const { skin } = figure(2);
    const [crate, wall, ghost, unlisted, posts] = [box(1), box(3), box(4, false), box(5), box(500)];
    wall.userData[STATIC_CASTER_KEY] = true;
    for (const o of [skin, crate, wall, ghost]) m.listed(o);
    // Many copies in one draw: it says where they are.
    reportsOwnCasts(posts, (out) => out.set(new THREE.Vector3(6, 0, 0), 2));
    frame(m);
    frame(m);
    const [root, rest] = [new THREE.Group(), new THREE.LOD()];
    root.add(crate, new THREE.Group().add(wall, ghost));
    rest.addLevel(unlisted, 0);
    m.shown([root, skin, rest, posts]);
    const shown = (): number[] => {
      m.update();
      const { shown: s } = m.movers(LAMP);
      return Array.from({ length: s.length / 4 }, (_, i) => s[i * 4]!).sort();
    };
    expect(shown()).toEqual([1, 2, 3, 5, 6]);
    expect(shown()).toEqual([]);
    // One that does not say: it can be anywhere.
    const batch = new THREE.InstancedMesh(crate.geometry, crate.material, 1);
    batch.castShadow = true;
    m.shown([batch]);
    m.update();
    expect(Array.from(m.movers(LAMP).shown)).toEqual([0, 0, 0, Infinity]);
  });
});
