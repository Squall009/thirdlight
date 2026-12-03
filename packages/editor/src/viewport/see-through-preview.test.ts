/**
 * The See-through preview's subject: the selection when a camera would
 * follow it, else the camera's target, else none; and what it hands the
 * adapter's real see-through view (the subject, and the project's setting
 * arming the view ahead).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SEE_THROUGH_DEFAULTS } from '@thirdlight/runtime';
import { SeeThroughView, type SceneAdapter, type SeeThroughRooms } from '@thirdlight/three-adapter';
import type { SeeThroughFocus } from '@thirdlight/voxel';

import type { ProjectedEntity } from '../session/projection';
import { PREVIEW_PIN_SUBJECT, previewSubject, previewSubjectOf, SeeThroughPreview } from './see-through-preview';

function entity(id: string, extra: Partial<ProjectedEntity> = {}): ProjectedEntity {
  return { id, name: id, parentId: null, active: true, locked: false, static: false, tags: 0, kind: 'box', position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components: {}, ...extra } as ProjectedEntity;
}

describe('see-through preview subject', () => {
  const hero = entity('hero', { kind: 'entity', controller: true });
  const crate = entity('crate');
  const root = entity('root', { kind: 'entity' });
  const part = entity('part', { kind: 'model', parentId: 'root' });
  const lamp = entity('lamp', { kind: 'light' });
  const floor = entity('floor', { kind: 'entity', components: { blockLayer: {} } });
  const low = entity('cam-low', { kind: 'entity', components: { virtualCamera: { rig: 'follow', priority: 1, target: 'crate' } } });
  const high = entity('cam-high', { kind: 'entity', components: { virtualCamera: { rig: 'follow', priority: 5, target: 'hero' } } });
  const off = entity('cam-off', { kind: 'entity', components: { virtualCamera: { rig: 'follow', priority: 9, enabled: false, target: 'crate' } } });
  const all = [part, root, hero, crate, lamp, floor, low, high, off];

  it('a box, a model, a character or a prefab root selected: itself', () => {
    expect(previewSubject('crate', all)).toBe('crate');
    expect(previewSubject('hero', all)).toBe('hero');
    expect(previewSubject('root', all)).toBe('root');
  });

  it('nothing suitable selected: the live camera’s target (enabled, highest priority)', () => {
    for (const sel of [null, 'lamp', 'floor', 'cam-low', 'gone']) expect(previewSubject(sel, all)).toBe('hero');
  });

  it('no camera with a target in the scene: none', () => {
    expect(previewSubject(null, [crate, lamp, entity('cam', { kind: 'entity', components: { virtualCamera: { rig: 'follow', target: 'missing' } } })])).toBeNull();
  });

  it('hands the view its subject; with the project\'s setting on the view is on from load round no one (armed: the switch then builds nothing), off it arms at the first switch-on', () => {
    const camera = new THREE.PerspectiveCamera();
    for (const projectOn of [true, false]) {
      const view = new SeeThroughView({ matrix: () => false, drawn: () => [], components: () => ({}), cameraTarget: () => 'hero' });
      const adapter = { seeThrough: () => view } as unknown as SceneAdapter;
      const r = { contextNode: { value: {}, needsUpdate: false } };
      const preview = new SeeThroughPreview();
      const settings = { ...SEE_THROUGH_DEFAULTS, enabled: projectOn };
      preview.set(false, settings);
      preview.apply(adapter, null, all, true);
      view.update(r, camera, 0);
      expect(view.diagnostics(), `project ${projectOn ? 'on' : 'off'}`).toMatchObject({ enabled: projectOn, armed: projectOn });
      // Round no one: not the camera's target.
      if (projectOn) expect(view.subjects()).toEqual([]);
      // A prefab root selected: it is the subject.
      preview.set(true, settings);
      expect(preview.apply(adapter, 'root', all)).toBe(true);
      view.update(r, camera, 16);
      expect(view.subjects()).toEqual(['root']);
      expect(view.diagnostics()).toMatchObject({ enabled: true, armed: true });
      // Off again: it stays armed (building the shaders back would hold the view again).
      preview.set(false, settings);
      preview.apply(adapter, 'root', all);
      view.update(r, camera, 32);
      expect(view.diagnostics()).toMatchObject({ enabled: projectOn, armed: true });
    }
  });
});

describe('the Cut-away preview and the pin', () => {
  // A room round the subject (open cells 4 × 2.5 × 4 m), as a voxel world's batches answer it; its world answers cut
  // columns (the room's, over the head) for a focus that asks for the cut, as see-through-cells.ts does.
  const ROOM = { key: 'w:7:1', boxes: [new THREE.Box3(new THREE.Vector3(-2, 0, -2), new THREE.Vector3(2, 2.5, 2))], cell: 0.5 };
  const CUT = { origin: [-24, -12, -24] as const, see: new Uint32Array(), cut: { x: -4, z: -4, width: 8, depth: 8, head: 4, columns: new Uint8Array(64).fill(1), count: 64 } };
  /** What each view last asked its world for slot 0. */
  const askedBy = new WeakMap<SeeThroughView, () => SeeThroughFocus | null>();
  const roomsOf = (): { rooms: SeeThroughRooms; last: () => SeeThroughFocus | null } => {
    let asked: SeeThroughFocus | null = null;
    return { rooms: { focus: (f) => void (asked = f[0] ?? null), room: (k: number) => (k === 0 ? ROOM : null), cells: (k: number) => (k === 0 && asked?.cut === true ? CUT : null) }, last: () => asked };
  };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 10, 4);
  camera.lookAt(0, 1, 0);
  camera.updateMatrixWorld(true);
  const frame = { contextNode: { value: {}, needsUpdate: false } };
  /** A character standing at `feet` (the default capsule: its middle half its height over the feet). */
  const standing = (feet: readonly number[]): THREE.Object3D => {
    const o = new THREE.Object3D();
    o.position.set(feet[0]!, feet[1]! + 0.9, feet[2]!);
    o.updateMatrixWorld(true);
    return o;
  };
  /** A view as the adapter makes it over one entity `hero` (null: none), with Play's switches. */
  const viewOf = (hero: THREE.Object3D | null, play: { pinnedCut?: boolean; camera?: string } = {}): SeeThroughView => {
    const world = roomsOf();
    const view = new SeeThroughView({
      matrix: (id, out) => (id === 'hero' && hero !== null ? (out.copy(hero.matrixWorld), true) : false),
      drawn: () => [],
      components: (id) => (id === 'hero' ? { controller: {} } : undefined),
      // Play's subject: the camera's target.
      cameraTarget: () => (play.camera !== undefined || play.pinnedCut !== undefined ? 'hero' : null),
      ...(play.camera !== undefined ? { cameraOcclusion: () => play.camera! } : {}),
      ...(play.pinnedCut !== undefined ? { pinnedCut: play.pinnedCut } : {}),
      rooms: () => world.rooms,
    }, play.camera !== undefined || play.pinnedCut !== undefined ? { ...SEE_THROUGH_DEFAULTS, enabled: true, fadeTime: 0 } : { ...SEE_THROUGH_DEFAULTS, fadeTime: 0 });
    askedBy.set(view, world.last);
    return view;
  };
  /** What the view asks the world for its subject (where it stands, its size, the cut) and its cut fades, after two frames. */
  const cutsAfter = (view: SeeThroughView): { focus: unknown; cutFades: readonly number[] } => {
    view.update(frame, camera, 0);
    view.update(frame, camera, 16);
    const f = askedBy.get(view)!();
    return { focus: f === null ? null : { centre: f.centre, feet: f.feet, height: f.height, radius: f.radius, cut: f.cut }, cutFades: view.packedCells().cutFades };
  };
  const heroEntity = entity('hero', { kind: 'entity', controller: true });

  it('the subject: the selection, or with the pin the pinned point (whatever is selected)', () => {
    expect(previewSubjectOf(null, 'hero', [heroEntity])).toBe('hero');
    expect(previewSubjectOf([1, 2, 3], 'hero', [heroEntity])).toBe(PREVIEW_PIN_SUBJECT);
    expect(previewSubjectOf([1, 2, 3], null, [])).toBe(PREVIEW_PIN_SUBJECT);
    // The pin is handed over as a point subject; unpinned, the selection again.
    const view = viewOf(standing([0, 0, 0]));
    const preview = new SeeThroughPreview();
    preview.set(true, { ...SEE_THROUGH_DEFAULTS });
    preview.pin([0.5, 0, 0.5]);
    preview.apply({ seeThrough: () => view } as unknown as SceneAdapter, 'hero', [heroEntity]);
    view.update(frame, camera, 0);
    expect(view.subjects()).toEqual([PREVIEW_PIN_SUBJECT]);
    expect(view.diagnostics().subjects.map((s) => s.id)).toEqual([PREVIEW_PIN_SUBJECT]);
    preview.pin(null);
    preview.apply({ seeThrough: () => view } as unknown as SceneAdapter, 'hero', [heroEntity]);
    view.update(frame, camera, 16);
    expect(view.subjects()).toEqual(['hero']);
  });

  it('the cut-away for the selection asks the world as Play does for the same subject (a camera\'s cutAway, the page\'s pinned cut); off, the preview cuts nothing', () => {
    const hero = standing([0, 0, 0]);
    const preview = new SeeThroughPreview();
    const view = viewOf(hero);
    preview.set(false, { ...SEE_THROUGH_DEFAULTS, fadeTime: 0 });
    preview.setCut(true);
    preview.apply({ seeThrough: () => view } as unknown as SceneAdapter, 'hero', [heroEntity]);
    const mine = cutsAfter(view);
    expect(mine.cutFades[0]).toBeGreaterThan(0);
    // The subject from its feet (0) to its head (1.8 m), with the cut: Play's own question.
    expect(mine.focus).toMatchObject({ feet: 0, height: 1.8, cut: true });
    expect(mine).toEqual(cutsAfter(viewOf(hero, { camera: 'cutAway' })));
    expect(mine).toEqual(cutsAfter(viewOf(hero, { pinnedCut: true })));
    // The See-through preview alone: no cut (the camera chose none).
    preview.setCut(false);
    preview.set(true, { ...SEE_THROUGH_DEFAULTS, fadeTime: 0 });
    preview.apply({ seeThrough: () => view } as unknown as SceneAdapter, 'hero', [heroEntity]);
    const off = cutsAfter(view);
    expect(off.cutFades.every((m) => m === 0)).toBe(true);
    expect(off.focus).toMatchObject({ cut: false });
  });

  it('pinned at a point: the cut-away Play asks for a character standing there', () => {
    const feet = [0.75, 0, -0.25] as const;
    const preview = new SeeThroughPreview();
    const view = viewOf(null);
    preview.set(false, { ...SEE_THROUGH_DEFAULTS, fadeTime: 0 });
    preview.setCut(true);
    preview.pin(feet);
    preview.apply({ seeThrough: () => view } as unknown as SceneAdapter, null, []);
    const pinned = cutsAfter(view);
    expect(pinned.cutFades[0]).toBeGreaterThan(0);
    expect(pinned).toEqual(cutsAfter(viewOf(standing(feet), { camera: 'cutAway' })));
  });
});
