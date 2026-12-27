import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { ENTRY_LEVEL_DEG, FRAME_PITCH_MAX_DEG, FRAME_PITCH_MIN_DEG, framePose, insideBox, levelBox, unionBoxes, viewShowsBox, type FrameBox, type FrameInsets } from './frame-view';
import { ViewFraming } from './view-framing';

type V3 = [number, number, number];
const pitchOf = (position: readonly number[], target: readonly number[]): number => (Math.atan2(position[1]! - target[1]!, Math.hypot(position[0]! - target[0]!, position[2]! - target[2]!)) * 180) / Math.PI;
const headingOf = (position: readonly number[], target: readonly number[]): number => Math.atan2(position[0]! - target[0]!, position[2]! - target[2]!);
/** Every corner of the box in front of the camera and inside the view's angles (a pinhole camera looking at the target). */
function seesWhole(box: { min: V3; max: V3 }, position: readonly number[], target: readonly number[], fovY: number, aspect: number, insets: FrameInsets = { left: 0, right: 0, top: 0, bottom: 0 }): boolean {
  const f = [0, 1, 2].map((i) => target[i]! - position[i]!);
  const fl = Math.hypot(...f);
  const fw = f.map((v) => v / fl);
  const r0 = [-fw[2]!, 0, fw[0]!];
  const rl = Math.hypot(...r0);
  const right = r0.map((v) => v / rl);
  const up = [right[1]! * fw[2]! - right[2]! * fw[1]!, right[2]! * fw[0]! - right[0]! * fw[2]!, right[0]! * fw[1]! - right[1]! * fw[0]!];
  const ty = Math.tan((fovY * Math.PI) / 360);
  for (let k = 0; k < 8; k++) {
    const c = [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]];
    const d = c.map((v, i) => v - position[i]!);
    const z = d[0]! * fw[0]! + d[1]! * fw[1]! + d[2]! * fw[2]!;
    const x = d[0]! * right[0]! + d[1]! * right[1]! + d[2]! * right[2]!;
    const y = d[0]! * up[0]! + d[1]! * up[1]! + d[2]! * up[2]!;
    // On screen (-1…1, y up), inside the part the panels leave free.
    const sx = x / z / (ty * aspect);
    const sy = y / z / ty;
    if (z <= 0 || sx < -1 + 2 * insets.left - 1e-4 || sx > 1 - 2 * insets.right + 1e-4 || sy < -1 + 2 * insets.bottom - 1e-4 || sy > 1 - 2 * insets.top + 1e-4) return false;
  }
  return true;
}

describe('framing a box', () => {
  // A two-storey building, 12 × 12 m, 6 m of walls and a 1.5 m roof.
  const building = { min: [218, 0, -45] as V3, max: [230, 7.5, -33] as V3 };

  it('puts the camera outside the box, looking at its centre and seeing all of it, from a view inside its walls', () => {
    // The view as F left it: inside the building, level, a few metres from the middle.
    const pose = framePose(building, [224, 1.6, -38], [224, 1.6, -40], 50, 16 / 9);
    expect(pose.target).toEqual([224, 3.75, -39]);
    expect(insideBox(pose.position, building)).toBe(false);
    expect(seesWhole(building, pose.position, pose.target, 50, 16 / 9)).toBe(true);
    // A level view is lifted to look down; the heading (from +z here) is kept.
    expect(pitchOf(pose.position, pose.target)).toBeCloseTo(FRAME_PITCH_MIN_DEG, 6);
    expect(headingOf(pose.position, pose.target)).toBeCloseTo(0, 6);
  });

  it('keeps a view that already looks down at a sensible slope, and eases off one straight down', () => {
    const eye: V3 = [230, 12, -30];
    const target: V3 = [224, 0, -39];
    const kept = framePose(building, eye, target, 50, 16 / 9);
    expect(pitchOf(kept.position, kept.target)).toBeCloseTo(pitchOf(eye, target), 6);
    expect(headingOf(kept.position, kept.target)).toBeCloseTo(headingOf(eye, target), 6);
    const down = framePose(building, [224, 40, -39], [224, 0, -39], 50, 16 / 9);
    expect(pitchOf(down.position, down.target)).toBeCloseTo(FRAME_PITCH_MAX_DEG, 6);
    expect(insideBox(down.position, building)).toBe(false);
  });

  it('fits the narrower angle: a tall, thin view backs off further and still sees the whole box', () => {
    const wide = framePose(building, [240, 10, -20], [224, 0, -39], 50, 16 / 9);
    const tall = framePose(building, [240, 10, -20], [224, 0, -39], 50, 0.5);
    expect(tall.distance).toBeGreaterThan(wide.distance);
    expect(seesWhole(building, tall.position, tall.target, 50, 0.5)).toBe(true);
  });

  it('a decal (thin) and a point are framed at least the smallest radius away', () => {
    const decal = { min: [0, 0, -0.25] as V3, max: [1, 1, 0.25] as V3 };
    const pose = framePose(decal, [5, 3, 5], [0, 0, 0], 50, 16 / 9);
    expect(pose.distance).toBeGreaterThanOrEqual(2 / Math.sin((25 * Math.PI) / 180) - 1e-9);
    expect(seesWhole(decal, pose.position, pose.target, 50, 16 / 9)).toBe(true);
  });
});

describe('framing beside docked panels', () => {
  const building = { min: [218, 0, -45] as V3, max: [230, 7.5, -33] as V3 };
  /** Where the box's centre shows on screen (-1…1, y up). */
  const onScreen = (p: V3, position: readonly number[], target: readonly number[], fovY: number, aspect: number): [number, number] => {
    const f = [0, 1, 2].map((i) => target[i]! - position[i]!);
    const fl = Math.hypot(...f);
    const fw = f.map((v) => v / fl);
    const right = [-fw[2]!, 0, fw[0]!].map((v, _, a) => v / Math.hypot(a[0]!, a[2]!));
    const up = [right[1]! * fw[2]! - right[2]! * fw[1]!, right[2]! * fw[0]! - right[0]! * fw[2]!, right[0]! * fw[1]! - right[1]! * fw[0]!];
    const d = p.map((v, i) => v - position[i]!);
    const dot = (a: number[]): number => a[0]! * d[0]! + a[1]! * d[1]! + a[2]! * d[2]!;
    const ty = Math.tan((fovY * Math.PI) / 360);
    return [dot(right) / dot(fw) / (ty * aspect), dot(up) / dot(fw) / ty];
  };

  it('a right panel column: the building fits the part left of it and centres there', () => {
    const insets = { left: 0, right: 0.22, top: 0, bottom: 0 };
    const eye: V3 = [240, 10, -20];
    const target: V3 = [224, 0, -39];
    const pose = framePose(building, eye, target, 50, 16 / 9, insets);
    expect(seesWhole(building, pose.position, pose.target, 50, 16 / 9, insets)).toBe(true);
    const [x, y] = onScreen([224, 3.75, -39], pose.position, pose.target, 50, 16 / 9);
    expect(x).toBeCloseTo(-0.22, 6);
    expect(y).toBeCloseTo(0, 6);
    // The same heading and pitch; a little further back than with the whole view free.
    expect(pitchOf(pose.position, pose.target)).toBeCloseTo(pitchOf(eye, target), 6);
    expect(headingOf(pose.position, pose.target)).toBeCloseTo(headingOf(eye, target), 6);
    expect(pose.distance).toBeGreaterThan(framePose(building, eye, target, 50, 16 / 9).distance);
  });

  it('panels on every side, a tall view, a thin decal: whole in the free part, from outside', () => {
    const insets = { left: 0.18, right: 0.2, top: 0.1, bottom: 0.3 };
    for (const [box, aspect] of [
      [building, 16 / 9],
      [building, 0.6],
      [{ min: [0, 0, -0.25] as V3, max: [1, 1, 0.25] as V3 }, 16 / 9],
    ] as const) {
      const pose = framePose(box, [box.max[0] + 9, 6, box.max[2] + 14], [box.min[0], 0, box.min[2]], 50, aspect, insets);
      expect(seesWhole(box, pose.position, pose.target, 50, aspect, insets)).toBe(true);
      expect(insideBox(pose.position, box)).toBe(false);
    }
  });

  it('panels over nearly all the view still leave a quarter of it to frame in', () => {
    const insets = { left: 0.6, right: 0.6, top: 0, bottom: 0 };
    const pose = framePose(building, [240, 10, -20], [224, 0, -39], 50, 16 / 9, insets);
    expect(Number.isFinite(pose.distance)).toBe(true);
    expect(seesWhole(building, pose.position, pose.target, 50, 16 / 9, { left: 0.375, right: 0.375, top: 0, bottom: 0 })).toBe(true);
  });
});

describe('the view an editor opens with', () => {
  // A 24 × 6 × 24 block layer one cell under the ground (the 3D starter's).
  const layer = { min: [-12, -1, -12] as V3, max: [12, 5, 12] as V3 };

  it('is framed from inside the object, from below it, or nearly level with the ground', () => {
    // The starter's first view: a few metres up, inside the layer's box.
    expect(viewShowsBox(layer, [2.96, 3.13, 2.96], [0, 0.5, 0], 50, 16 / 9)).toBe(false);
    expect(viewShowsBox(layer, [0, -5, 30], [0, 0, 0], 50, 16 / 9)).toBe(false);
    // Outside the box but looking along the ground.
    const level: V3 = [0, 6, 40];
    expect(viewShowsBox(layer, level, [0, 6 - Math.tan(((ENTRY_LEVEL_DEG - 2) * Math.PI) / 180) * 40, 0], 50, 16 / 9)).toBe(false);
  });

  it('is kept when it already looks down at the object from outside, and framed when it looks away', () => {
    expect(viewShowsBox(layer, [25, 21, 25], [0, 2, 0], 50, 16 / 9)).toBe(true);
    // Aimed beside it, the centre still in view.
    expect(viewShowsBox(layer, [40, 30, 40], [16, 0, 16], 50, 16 / 9)).toBe(true);
    // Looking away from it.
    expect(viewShowsBox(layer, [40, 30, 40], [80, 0, 80], 50, 16 / 9)).toBe(false);
  });
});

describe('the view a scene opens with', () => {
  const places: Record<string, V3> = { tree: [-12, 0, -9], walker: [0, 0, 0], post: [4, 1, -3], sun: [0, 90, 0], start: [0, 0, 400], sea: [0, -9, 0], isle: [0, -1, -6] };
  const blocks: Record<string, [V3, V3]> = { sea: [[-200, -9.5, -200], [200, -8.5, 200]], isle: [[-15, -2, -16], [15, 0, 4]] };
  /** A view before its scene opened, moving as the orbit controls do: every move is reported. `kept`: where it last stood. */
  function closed(kept: { position: V3; target: V3 } | null = null) {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, 1000);
    camera.position.set(6, 5, 8);
    const orbit = { target: new THREE.Vector3(), update: () => framing.moved() };
    const queries = {
      worldOf: (id: string) => new THREE.Matrix4().setPosition(...places[id]!),
      boundsOf: ([id]: string[]) => (blocks[id!] === undefined ? new THREE.Box3() : new THREE.Box3(new THREE.Vector3(...blocks[id!]![0]), new THREE.Vector3(...blocks[id!]![1]))),
    };
    const memory = { view: () => kept, moved: (pose: { position: V3; target: V3 }) => void (kept = pose) };
    const framing = new ViewFraming({ adapter: () => ({}), camera, orbit, queries, memory, requestRender: () => undefined } as never);
    return { framing, far: () => camera.far, now: () => ({ position: camera.position.toArray(), target: orbit.target.toArray() }), kept: () => kept };
  }
  /** The view after the scene's objects were framed. */
  function opened(objects: readonly { id: string; kind: string; components?: Record<string, unknown> }[]): { position: number[]; target: number[] } {
    const view = closed();
    view.framing.openLevel(objects.map((o) => ({ components: {}, ...o })) as never);
    return view.now();
  }

  it('sees the sprites whole beside the models; lights and empty objects are no content', () => {
    const sprite = { sheet: 'figures' };
    const { position, target } = opened([
      { id: 'tree', kind: 'entity', components: { sprite } },
      { id: 'walker', kind: 'entity', components: { sprite } },
      { id: 'post', kind: 'model' },
      { id: 'sun', kind: 'light' },
      { id: 'start', kind: 'entity' },
    ]);
    expect(target).toEqual([-4, 0.5, -4.5]);
    expect(seesWhole({ min: [-12, 0, -9], max: [4, 1, 0] }, position, target, 50, 16 / 9)).toBe(true);
  });

  it('shows the isle with what stands on it, not all of the sea round it', () => {
    const { position, target } = opened([
      { id: 'sea', kind: 'box' },
      { id: 'isle', kind: 'box' },
      { id: 'tree', kind: 'model' },
    ]);
    expect(target).toEqual([0, -1, -6]);
    expect(seesWhole({ min: blocks['isle']![0], max: blocks['isle']![1] }, position, target, 50, 16 / 9)).toBe(true);
    expect(Math.hypot(...position.map((v, i) => v - target[i]!))).toBeLessThan(60);
  });

  it('is left as it is where there is nothing to see', () => {
    expect(opened([{ id: 'sun', kind: 'light' }, { id: 'start', kind: 'entity' }])).toEqual({ position: [6, 5, 8], target: [0, 0, 0] });
  });

  it('is the one the project was left with, seeing as far as the whole level needs', () => {
    const left = { position: [300, 2, 40] as V3, target: [300, 1, 35] as V3 };
    const view = closed(left);
    // The level is 600 m across: framed whole it would be seen from about as far.
    places['far'] = [600, 0, 0];
    view.framing.openLevel([{ id: 'walker', kind: 'model', components: {} }, { id: 'far', kind: 'model', components: {} }] as never);
    expect(view.now()).toEqual(left);
    expect(view.far()).toBeGreaterThan(5000);
  });

  it("is not remembered before the level is open, nor on an edit mode's own stage, and is there again after it", () => {
    const view = closed();
    view.framing.setPose({ position: [1, 1, 1], target: [0, 0, 0] });
    expect(view.kept()).toBeNull();
    view.framing.openLevel([]);
    const here = { position: [9, 9, 9] as V3, target: [8, 8, 8] as V3 };
    view.framing.setPose(here);
    expect(view.kept()).toEqual(here);
    const back = view.framing.leaveScene();
    view.framing.setPose({ position: [0, 1, 2], target: [0, 0, 0] });
    expect(view.kept()).toEqual(here);
    back();
    expect(view.now()).toEqual(here);
    view.framing.setPose({ position: [3, 3, 3], target: [0, 0, 0] });
    expect(view.kept()).toEqual({ position: [3, 3, 3], target: [0, 0, 0] });
  });
});

describe('going to the chosen objects (F) and to the whole level (Home)', () => {
  /** What each object draws, and where it is; `pad` stands on structure cells, `ground` names the voxel worlds. */
  const drawn: Record<string, [V3, V3]> = { pebble: [[10, 1, -20], [10.2, 1.2, -19.8]], hall: [[-40, 0, -40], [0, 12, 0]] };
  const places: Record<string, V3> = { pebble: [10.1, 1.1, -19.9], hall: [-20, 0, -20], lamp: [5, 3, 5], pad: [80, 0, 0], ground: [0, 0, 0] };
  const box = (b: [V3, V3]): THREE.Box3 => new THREE.Box3(new THREE.Vector3(...b[0]), new THREE.Vector3(...b[1]));

  /** The view after F on `ids` (or after Home, in a level of `ids`), from 40 m off looking level along -X and a little down. */
  function gone(ids: string[], far = 1000, home = false) {
    const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.1, far);
    camera.position.set(40, 10, 0);
    const orbit = { target: new THREE.Vector3(0, 6, 0), update: () => undefined };
    const queries = {
      subtreesOf: (roots: string[]) => roots.map((id) => [id]),
      worldOf: (id: string) => (places[id] === undefined ? null : new THREE.Matrix4().setPosition(...places[id])),
      boxesOf: (all: Iterable<string>) => new Map([...all].filter((id) => drawn[id] !== undefined).map((id) => [id, box(drawn[id]!)])),
    };
    const framing = new ViewFraming({
      adapter: () => ({}),
      camera,
      orbit,
      queries,
      cellsOf: (id: string) => (id === 'pad' ? box([[78, 0, -2], [82, 1, 2]]) : null),
      landOf: (world: string) => (world === 'land' ? box([[-2000, -50, -2000], [2000, 200, 2000]]) : null),
      synced: new Map(ids.map((id) => [id, { id, components: id === 'ground' ? { voxelWorld: { world: 'land' } } : {} }])),
      requestRender: () => undefined,
    } as never);
    const went = home ? framing.goToLevel() : framing.goTo(ids);
    return { went, position: camera.position.toArray() as V3, target: orbit.target.toArray() as V3, distance: camera.position.distanceTo(orbit.target), far: camera.far };
  }

  it('comes near a small object, looking the way it looked', () => {
    const v = gone(['pebble']);
    expect(v.target.map((x) => Math.round(x * 100) / 100)).toEqual([10.1, 1.1, -19.9]);
    expect(v.distance).toBeLessThan(1);
    expect(seesWhole({ min: drawn['pebble']![0], max: drawn['pebble']![1] }, v.position, v.target, 50, 16 / 9)).toBe(true);
    // 4 m down over 40 m: not lifted to the slope an editor's own frames keep.
    expect(pitchOf(v.position, v.target)).toBeCloseTo((Math.atan2(4, 40) * 180) / Math.PI, 6);
    expect(headingOf(v.position, v.target)).toBeCloseTo(Math.PI / 2, 6);
  });

  it('sees all of the chosen ones, and gives what draws nothing some room', () => {
    const both = gone(['pebble', 'hall']);
    expect(seesWhole({ min: [-40, 0, -40], max: [10.2, 12, 0] }, both.position, both.target, 50, 16 / 9)).toBe(true);
    const lamp = gone(['lamp']);
    expect(lamp.target).toEqual([5, 3, 5]);
    expect(lamp.distance).toBeGreaterThan(4);
    expect(lamp.distance).toBeLessThan(6);
  });

  it("goes by a structure's cells and by a voxel world's land, which their objects do not draw", () => {
    expect(gone(['pad']).target).toEqual([80, 0.5, 0]);
    const land = gone(['ground']);
    expect(land.target).toEqual([0, 75, 0]);
    expect(land.far).toBeGreaterThan(land.distance * 9);
  });

  it('shows the whole level from above, whatever way the view was turned; its lights only when there is nothing else', () => {
    const level = gone(['pebble', 'hall', 'lamp', 'pad'], 1000, true);
    expect(seesWhole({ min: [-40, 0, -40], max: [82, 12, 2] }, level.position, level.target, 50, 16 / 9)).toBe(true);
    expect(level.target).toEqual([21, 6, -19]);
    expect(pitchOf(level.position, level.target)).toBeCloseTo(FRAME_PITCH_MIN_DEG, 6);
    expect(gone(['pebble', 'ground'], 1000, true).target).toEqual([0, 75, 0]);
    expect(gone(['lamp'], 1000, true).target).toEqual([5, 3, 5]);
  });

  it('keeps the horizon it had, and stays where it is when nothing chosen is there', () => {
    expect(gone(['pebble'], 40_000).far).toBe(40_000);
    expect(gone(['gone'])).toMatchObject({ went: false, position: [40, 10, 0], target: [0, 6, 0] });
  });
});

describe('a side view', () => {
  it('is slid by as much as the point it orbits moves under the pointer, until it is turned', () => {
    const camera = new THREE.PerspectiveCamera(90, 2, 0.1, 100);
    camera.position.set(3, 8, 6);
    const orbit = { target: new THREE.Vector3(1, 2, 3), update: () => undefined, domElement: { clientHeight: 500 } };
    const framing = new ViewFraming({ camera, orbit, requestRender: () => undefined } as never);
    expect(framing.sideStep()).toBeNull();
    for (const plane of [{ axis: 'z', origin: 0 }, { axis: 'x', origin: 4 }] as const) {
      framing.sideView(plane);
      // 90 degrees high: the view is twice as high there as it is far.
      expect(framing.sideStep()).toBeCloseTo((2 * camera.position.distanceTo(orbit.target)) / 500, 9);
    }
    const { position, target } = framing.pose();
    framing.setPose({ position, target: [target[0], target[1] + 0.05, target[2]] });
    expect(framing.sideStep()).toBeNull();
  });
});

describe('what a level is first seen by', () => {
  const flat = (x: number, z: number, half: number): FrameBox => ({ min: [x - half, 0, z - half], max: [x + half, 1, z + half] });

  it('is all of it without a ground far wider than everything on it, one round the other', () => {
    const houses = [flat(-8, 0, 2), flat(8, 5, 2)];
    expect(levelBox([flat(0, 0, 40), ...houses])).toEqual(unionBoxes(houses));
    expect(levelBox([...houses, flat(0, 0, 40), flat(20, 0, 500)])).toEqual(unionBoxes(houses));
  });

  it('is the ground too where it is not that wide, beside the rest, or nearly all there is', () => {
    const houses = [flat(-8, 0, 2), flat(8, 5, 2)];
    for (const parts of [
      [flat(0, 0, 25), ...houses],
      [flat(100, 0, 40), ...houses],
      [flat(0, 0, 40), flat(1, 1, 0)],
      // Pieces of a road that goes on: the largest is not as wide as all of them.
      [flat(0, 0, 40), flat(80, 0, 40), flat(160, 0, 40), ...houses],
    ]) {
      expect(levelBox(parts)).toEqual(unionBoxes(parts));
    }
    expect(levelBox([])).toBeNull();
  });
});

describe('what Home frames', () => {

  it('several selections: the box around them all', () => {
    expect(unionBoxes([null, { min: [0, 0, 0], max: [1, 1, 1] }, { min: [-2, 0, 3], max: [0, 4, 5] }])).toEqual({ min: [-2, 0, 0], max: [1, 4, 5] });
    expect(unionBoxes([null])).toBeNull();
  });
});
