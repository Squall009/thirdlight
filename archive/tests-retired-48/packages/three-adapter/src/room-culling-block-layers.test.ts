/**
 * Archived in 48.2 (block layers removed): cases moved out of room-culling.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { architectureStylesOf, expandArchitecture, type ArchitectureComponent, type ArchitectureOutline } from '@thirdlight/project-model';
import { batchKey, batchKeyParts, BATCH_KEY } from './batching';
import { LayeredPointLight, lightsObject, ROOM_ATTRIBUTE, ROOM_KEY, ROOM_VERTEX_KEYS } from './light-layers';
import { pageFlagOn } from '@thirdlight/shared';
import { PORTALS_URL_PARAM, RoomCulling, ROOM_TAG_KEY, ROOMS_SWITCH_KEY, type RoomsSwitch } from './room-culling';
import { OFF_VIEW_LAYER } from './view-hidden';

describe('room-culling.test.ts: block layers (retired)', () => {
  it('a cut-away hiding the roofs opens the rooms under them to a camera above; shut again when it is drawn', () => {
    const cuts = new CutawayDrawing();
    // A plane at row 6 of the layer (3 m, the rooms' tops): everything above it is hidden while the subject is below.
    cuts.setLayer('floor', { cellSize: [1, 0.5, 1], bounds: { min: [0, 0, 0], max: [12, 12, 4] }, cutaway: { planes: [6], fade: 0 } } as never, new Map(), [0, 0, 0]);
    const { rooms, scene } = setup(true, cuts);
    placeRooms(rooms);
    const [a, b, c] = [prop(scene, rooms, 2, 2), prop(scene, rooms, 6, 2), prop(scene, rooms, 10, 2)];
    // An isometric look from outside, above the row: the rooms have no outer openings, their roofs drawn hide them.
    const above = camera([6, 14, -10], [6, 0, 2]);
    cuts.update(0, null);
    rooms.update(above);
    expect([a, b, c].map(inView)).toEqual([false, false, false]);
    // The subject (the camera's target) in b: the roofs go, every room under them is open to the sky.
    cuts.update(0, new THREE.Vector3(6, 1, 2));
    rooms.update(above);
    expect([a, b, c].map(inView)).toEqual([true, true, true]);
    expect(rooms.diagnostics()).toMatchObject({ seen: 3, outside: true });
    // The subject out from under the plane: the roofs drawn again, the rooms hidden.
    cuts.update(0, new THREE.Vector3(6, 20, 2));
    rooms.update(above);
    expect([a, b, c].map(inView)).toEqual([false, false, false]);
  });
});
