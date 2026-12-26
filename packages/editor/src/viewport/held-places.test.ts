/**
 * What is held in a camera's view, in the Scene view: drawn where a session
 * has it on its first step, whatever it hangs under, and moved there by the
 * gizmo, whose drag comes out as the component that puts it so in the game.
 */
import { createSimulationRegistry, instantiateRuntime, VIEW_LENS_DEFAULTS } from '@thirdlight/runtime';
import type { ViewAttachComponent } from '@thirdlight/project-model';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import type { ProjectedEntity } from '../session/projection';
import { cameraLiveAtStart, virtualCameraPreviews } from './camera-previews';
import { HeldPlaces } from './held-places';
import type { GizmoTransform } from './selection-gizmo';

const turn = (x: number, y: number, z: number): [number, number, number, number] => new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray();
const matrixOf = (t: GizmoTransform): THREE.Matrix4 => new THREE.Matrix4().compose(new THREE.Vector3().fromArray(t.position), new THREE.Quaternion().fromArray(t.rotation), new THREE.Vector3().fromArray(t.scale));
const entity = (id: string, components: Record<string, unknown>, at: Partial<GizmoTransform> & { parentId?: string } = {}): ProjectedEntity =>
  ({ id, name: id, parentId: at.parentId ?? null, kind: 'group', position: at.position ?? [0, 0, 0], rotation: at.rotation ?? [0, 0, 0, 1], scale: at.scale ?? [1, 1, 1], components }) as unknown as ProjectedEntity;

const eyes = entity('cam-eyes', { virtualCamera: { rig: 'fixed' } }, { position: [3, 1.7, 1], rotation: turn(-0.3, 1.1, 0) });
const later = entity('cam-later', { virtualCamera: { rig: 'fixed', priority: 5, enabled: false } }, { position: [9, 9, 9] });
/** Turned and three times as large: what hangs under it does too, a held object does not. */
const cart = entity('cart', {}, { position: [-4, 0, 2], rotation: turn(0, 0.7, 0), scale: [3, 3, 3] });
const held = (place: ViewAttachComponent, parentId?: string): ProjectedEntity => entity('tool', { viewAttach: place }, { position: [7, 7, 7], ...(parentId !== undefined ? { parentId } : {}) });
const PLACE: ViewAttachComponent = { camera: 'cam-eyes', position: [0.2, -0.15, 0.5], rotation: turn(0.1, 0.2, 0), scale: [1, 1, 2] };

function sceneView(...objects: ProjectedEntity[]): { places: HeldPlaces; sync(...objects: ProjectedEntity[]): string[]; world(id: string): THREE.Matrix4 } {
  let byId = new Map<string, ProjectedEntity>();
  const places: HeldPlaces = new HeldPlaces({ entity: (id) => byId.get(id), localOf: (id) => places.localOf(id) ?? byId.get(id) ?? null });
  const sync = (...all: ProjectedEntity[]): string[] => {
    byId = new Map(all.map((e) => [e.id, e]));
    return places.sync(all, new Map(virtualCameraPreviews(all, 1, VIEW_LENS_DEFAULTS).map((v) => [v.id, v.pose])), () => cameraLiveAtStart(all));
  };
  const world = (id: string): THREE.Matrix4 => {
    const m = new THREE.Matrix4();
    for (let e = byId.get(id); e !== undefined; e = e.parentId === null ? undefined : byId.get(e.parentId)) m.premultiply(matrixOf(places.localOf(e.id) ?? e));
    return m;
  };
  sync(...objects);
  return { places, sync, world };
}

/** Where a session has an object after its first step. */
function played(id: string, objects: readonly ProjectedEntity[]): { position: number[]; rotation: number[] } {
  const entities = objects.map((e) => ({ id: e.id, ...(e.parentId !== null ? { parentId: e.parentId } : {}), components: { transform: { position: e.position, rotation: e.rotation, scale: e.scale }, ...e.components } }));
  const made = instantiateRuntime({ snapshot: { snapshotId: 'held@r1', projectId: 'held', revision: 1, scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities } }, registry: createSimulationRegistry(), modules: [], driver: { kind: 'manual' }, clock: () => 0, settings: {} } as never);
  if (!made.ok) throw new Error(JSON.stringify(made.error));
  made.runtime.start();
  for (let i = 1; i <= 2; i += 1) {
    const ticked = made.runtime.tick(i / 60);
    if (!ticked.ok) throw new Error(JSON.stringify(ticked.error));
  }
  const [position, rotation] = [[0, 0, 0], [0, 0, 0, 1]];
  expect((made.runtime as unknown as { sim: { worldTransformOf(id: string, p: number[], r: number[]): boolean } }).sim.worldTransformOf(id, position, rotation)).toBe(true);
  return { position, rotation };
}

/** The same turn, either way it is written. */
const apart = (a: readonly number[], b: readonly number[]): number => 1 - Math.abs(a.reduce((sum, v, i) => sum + v * b[i]!, 0));

describe('what is held in a view, in the Scene view', () => {
  it('stands where the game has it, under a parent or not, in the camera it names or the one live when Play starts', () => {
    const { camera: _, ...anyCamera } = PLACE;
    for (const objects of [[eyes, later, held(PLACE)], [eyes, later, cart, held(PLACE, 'cart')], [later, eyes, held(anyCamera)]]) {
      const view = sceneView(...objects);
      const game = played('tool', objects);
      const [at, rotation, scale] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
      view.world('tool').decompose(at, rotation, scale);
      expect(at.distanceTo(new THREE.Vector3().fromArray(game.position)), JSON.stringify([at, game])).toBeLessThan(1e-6);
      expect(apart(rotation.toArray(), game.rotation)).toBeLessThan(1e-9);
      expect(scale.toArray().map((v) => Math.round(v * 1e6) / 1e6)).toEqual([1, 1, 2]);
      expect(view.places.cameraOf('tool')).toBe('cam-eyes');
    }
  });

  it('is moved by the gizmo in the view: the drag is the component\'s place, and what it left alone stays as it was', () => {
    for (const parentId of [undefined, 'cart']) {
      const { places, sync, world } = sceneView(eyes, cart, held(PLACE, parentId));
      const drawn = places.localOf('tool')!;
      expect(places.edit('tool', drawn)).toEqual(PLACE);
      // To where another place puts it, by eye: that place.
      const wanted: ViewAttachComponent = { ...PLACE, position: [0.25, -0.1, 0.62], scale: [1.5, 1, 2] };
      sync(eyes, cart, held(wanted, parentId));
      const target = places.localOf('tool')!;
      const there = world('tool');
      sync(eyes, cart, held(PLACE, parentId));
      expect(places.edit('tool', target)).toEqual(wanted);
      // A turn alone, a quarter about its own up: the place and the size are the authored ones.
      const turned = places.edit('tool', { ...drawn, rotation: new THREE.Quaternion().fromArray(drawn.rotation).multiply(new THREE.Quaternion().fromArray(turn(0, Math.PI / 2, 0))).toArray() })!;
      expect([turned.position, turned.scale]).toEqual([PLACE.position, PLACE.scale]);
      expect(apart(turned.rotation!, new THREE.Quaternion().fromArray(PLACE.rotation!).multiply(new THREE.Quaternion().fromArray(turn(0, Math.PI / 2, 0))).toArray())).toBeLessThan(1e-9);
      expect(Math.hypot(...turned.rotation!)).toBeCloseTo(1, 5);
      expect(there.determinant()).toBeCloseTo(1.5 * 2, 6);
    }
  });

  it('stands by its own transform again once nothing holds it', () => {
    const { places, sync } = sceneView(eyes, held(PLACE));
    expect(sync(eyes, held({ ...PLACE, camera: 'cam-gone' }))).toEqual(['tool']);
    expect([places.has('tool'), places.localOf('tool'), places.edit('tool', matrix)]).toEqual([false, null, null]);
    sync(eyes, held(PLACE));
    expect(sync(eyes, entity('tool', {}))).toEqual(['tool']);
    // No camera is on when Play starts: nothing holds what names none.
    const { camera: _, ...anyCamera } = PLACE;
    expect(sceneView(later, held(anyCamera)).places.ids()).toEqual([]);
  });
});

const matrix: GizmoTransform = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
