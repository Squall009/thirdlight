/**
 * The world map as the Scene view drives it, with a real three.js camera and the view's worlds stood in by what the
 * map calls of them: opening raises the camera to the map's pose and tells the worker the camera as the far eye;
 * a pan past the extent is kept over it; a click on a marker selects its object; a click on the ground jumps to
 * where the far nodes put it (a working view there, the map closed, the eye cleared); closing without a jump puts
 * the view back; no world drawn refuses to open.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ProjectedEntity } from '../session/projection';
import type { SceneVoxels } from './scene-voxels';
import { WorldMap } from './world-map';
import { MAP_JUMP_DISTANCE_M, mapPose, type MapExtent } from './world-map-pose';

const EXTENT: MapExtent = { min: [-4096, -256, -4096], max: [4096, 256, 4096] };
const W = 1600;
const H = 900;

function setup(extent: MapExtent | null = EXTENT) {
  const camera = new THREE.PerspectiveCamera(50, W / H, 0.1, 1000);
  camera.position.set(6, 5, 6);
  const orbit = { target: new THREE.Vector3(0, 0.5, 0), enableRotate: true, screenSpacePanning: true, zoomToCursor: false, minDistance: 0, maxDistance: Infinity, mouseButtons: { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN }, update: () => camera.lookAt(orbit.target) };
  const attrs = new Map<string, string>();
  const canvas = { clientWidth: W, clientHeight: H, width: W, height: H, getBoundingClientRect: () => ({ left: 0, top: 0, width: W, height: H }), setAttribute: (k: string, v: string) => void attrs.set(k, v) };
  const eyes: Array<readonly number[] | null> = [];
  const picks: Array<{ origin: number[]; dir: number[]; far: boolean }> = [];
  // The far nodes put the ground 12 m up everywhere.
  const GROUND = 12;
  const missing = { on: false };
  const voxels = {
    mapInput: () => ({ extent, structures: [], plantTiles: [] }),
    mapEye: (e: readonly number[] | null) => void eyes.push(e === null ? null : [...e]),
    pickHit: (o: THREE.Vector3, d: THREE.Vector3, _within: number, _props: boolean, far: boolean) => {
      picks.push({ origin: o.toArray(), dir: d.toArray(), far });
      if (missing.on) return Promise.resolve(null);
      return Promise.resolve({ world: 'town', grid: 0, t: (GROUND - o.y) / d.y, cell: [0, 0, 0], normal: [0, 1, 0], record: null });
    },
  } as unknown as SceneVoxels;
  const lake = { id: 'lake', name: 'Lake', parentId: null, kind: 'entity', components: { waterBody: { world: 'town', level: 4, material: 30, reach: 64 } } } as unknown as ProjectedEntity;
  const selected: string[] = [];
  const map = new WorldMap({
    camera: () => camera,
    orbit: () => orbit as unknown as OrbitControls,
    canvas: () => canvas as unknown as HTMLCanvasElement,
    overlay: new THREE.Group(),
    voxels: () => voxels,
    projected: () => [lake],
    positionOf: (id) => (id === 'lake' ? [1000, 2, -1500] : null),
    staticOf: () => false,
    select: (id) => void selected.push(id),
    requestRender: () => undefined,
  });
  const press = (x: number, y: number): void => {
    const e = { clientX: x, clientY: y, button: 0 } as PointerEvent;
    map.tool.pointerDown(e);
    map.tool.pointerUp(e);
  };
  const screenOf = (p: readonly number[]): [number, number] => {
    camera.updateMatrixWorld();
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(camera);
    return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H];
  };
  return { map, camera, orbit, eyes, picks, selected, attrs, press, screenOf, GROUND, missing };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('the world map in the Scene view', () => {
  it('opens to the map pose with the camera as the far eye, keeps a pan over the extent, and closes back to the view as it was', () => {
    const s = setup();
    expect(s.map.set(true)).toBe(true);
    const pose = mapPose(EXTENT, 50, W / H);
    expect(s.camera.position.toArray()).toEqual([...pose.position]);
    expect(s.orbit.target.toArray()).toEqual([...pose.target]);
    expect([s.camera.near, s.camera.far]).toEqual([pose.near, pose.far]);
    expect(s.eyes).toEqual([[...pose.position]]);
    expect(s.orbit.enableRotate).toBe(false);
    expect(s.orbit.mouseButtons.LEFT).toBe(THREE.MOUSE.PAN);
    expect(s.map.state().counts.water).toBe(1);
    expect(JSON.parse(s.attrs.get('data-world-map')!)).toMatchObject({ open: true, counts: { water: 1 } });
    // A pan past the world's edge: target and camera kept over it, the same view from there.
    s.orbit.target.x += 9000;
    s.camera.position.x += 9000;
    s.map.frame();
    expect(s.orbit.target.x).toBe(EXTENT.max[0]);
    expect(s.camera.position.x).toBe(EXTENT.max[0]);
    // The camera moved its share: the worker is told the new eye.
    expect(s.eyes.at(-1)).toEqual(s.camera.position.toArray());
    // Closed (M again, Esc): the view as it was, the eye cleared, the orbit's own controls back.
    expect(s.map.tool.cancel()).toBe(true);
    expect(s.camera.position.toArray()).toEqual([6, 5, 6]);
    expect(s.orbit.target.toArray()).toEqual([0, 0.5, 0]);
    expect([s.camera.near, s.camera.far]).toEqual([0.1, 1000]);
    expect(s.eyes.at(-1)).toBeNull();
    expect(s.orbit.enableRotate).toBe(true);
    expect(s.map.isOpen).toBe(false);
  });

  it('selects a marker\'s object on a click on it, and jumps to the ground the far nodes give on a click elsewhere', async () => {
    const s = setup();
    s.map.set(true);
    const [lx, ly] = s.screenOf([1000, 2, -1500]);
    s.press(lx + 2, ly - 1);
    expect(s.selected).toEqual(['lake']);
    expect(s.map.isOpen).toBe(true);
    // A click on the far side of the town: the walk asked with the far nodes, from where the pointer's ray enters
    // the world's box (the camera stands above any cell a world holds).
    s.press(W / 2, H * 0.2);
    expect(s.picks.at(-1)!.far).toBe(true);
    expect(s.picks.at(-1)!.origin[1]).toBeCloseTo(EXTENT.max[1], 3);
    await settle();
    expect(s.map.isOpen).toBe(false);
    const t = s.orbit.target;
    expect(t.y).toBeCloseTo(s.GROUND, 6);
    expect(t.z).toBeLessThan(0);
    expect(s.camera.position.distanceTo(t)).toBeCloseTo(MAP_JUMP_DISTANCE_M, 6);
    // The view's own planes back; the worlds stream round the new target (the eye cleared).
    expect([s.camera.near, s.camera.far]).toEqual([0.1, 1000]);
    expect(s.eyes.at(-1)).toBeNull();
    expect(JSON.parse(s.attrs.get('data-world-map')!)).toMatchObject({ open: false, landed: { target: t.toArray() } });
    // A drag (pan) is no click: nothing jumps or is selected.
    s.map.set(true);
    s.map.tool.pointerDown({ clientX: 100, clientY: 100, button: 0 } as PointerEvent);
    expect(s.map.tool.pointerUp({ clientX: 160, clientY: 120, button: 0 } as PointerEvent)).toBeNull();
    expect(s.map.isOpen).toBe(true);
  });

  it('stays open where no far node is met (past the world\'s edge), saying so', async () => {
    const s = setup();
    s.map.set(true);
    const said: Array<string | null> = [];
    s.map.listen((st) => void said.push(st.refused));
    s.missing.on = true;
    s.press(W / 2, H * 0.2);
    await settle();
    expect(s.map.isOpen).toBe(true);
    expect(said.some((r) => r !== null && /no ground/.test(r))).toBe(true);
    expect(s.map.state().refused).toBeNull();
  });

  it('jumps to a typed place on the ground there, and does not open over no world', async () => {
    const s = setup();
    s.map.set(true);
    s.map.goTo(2500, 3100);
    expect(s.picks.at(-1)).toEqual({ origin: [2500, EXTENT.max[1] + 1, 3100], dir: [0, -1, 0], far: true });
    await settle();
    expect(s.orbit.target.toArray()).toEqual([2500, s.GROUND, 3100]);
    const none = setup(null);
    expect(none.map.set(true)).toBe(false);
    expect(none.map.state().refused).toMatch(/no voxel world/);
    expect(none.eyes).toEqual([]);
  });
});
