/**
 * The voxel brush tool armed with the plants gesture (the world mode's
 * Plants rail), driven by pointer events and keys as the Scene view hands
 * them on, in Node: a camera, a canvas rectangle, a host whose pick answers
 * flat ground (and says whether it was asked to meet props' cells) and
 * whose plants are a made list. Each gesture is one plant command: a pick
 * sends nothing, a drag one `plantsMove`, Delete one `plantsErase`, Restore
 * one `plantsRestore`, a turn typed one `plantsMove` where the plant stands,
 * an Add click one `plantsAdd`; Esc drops a drag and nothing is sent.
 */
import * as THREE from 'three';
import { VOXEL_SIZE_M } from '@thirdlight/voxel';
import { beforeEach, describe, expect, it } from 'vitest';

import { brushStore, resetBrushStores, type BrushStore } from '../session/brush';
import { VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS } from '../session/voxel-brush';
import { largeSpeciesOptions, WORLD_BRUSH_START, worldBrushArming } from '../session/world-mode';
import type { ScenePickHit } from '../voxel-world/scene-voxels-wire';
import { nearestPlant, type PickedPlant } from './scene-plants';
import { VoxelBrushTool, type VoxelBrushArm } from './voxel-brush-tool';
import type { PlantsArm, PlantsState } from './voxel-plants-gesture';

const RECT = { left: 0, top: 0, width: 800, height: 600, x: 0, y: 0, right: 800, bottom: 600 };

/** The species' model box (model metres): a crown 2 m across, so a plant's own box at its size is 2 m × its size. */
const TREE_BOX = { min: [-1, 0, -1], max: [1, 5, 1] };

/** Two generated plants and one erased, on flat ground whose surface is at 2 m. */
const PLANTS: PickedPlant[] = [
  { world: 'yard', id: 'woods:0:3,4', dressing: 'woods', species: 0, at: [8.25, 2, 8.25], yaw: 30, scale: 1.2, moved: false, erased: false },
  { world: 'yard', id: 'woods:0:7,2', dressing: 'woods', species: 0, at: [20.25, 2, 12.25], yaw: 0, scale: 0.8, moved: false, erased: false },
  { world: 'yard', id: 'woods:0:9,9', dressing: 'woods', species: 0, at: [14.25, 2, 20.25], yaw: 0, scale: 1, moved: false, erased: true },
];

function rig(plants: readonly PickedPlant[] = PLANTS) {
  const attrs = new Map<string, string>();
  const canvas = { getBoundingClientRect: () => RECT, setAttribute: (k: string, v: string) => void attrs.set(k, v), removeAttribute: (k: string) => void attrs.delete(k), getAttribute: (k: string) => attrs.get(k) ?? null, parentElement: null } as unknown as HTMLCanvasElement;
  const camera = new THREE.PerspectiveCamera(50, RECT.width / RECT.height, 0.1, 500);
  camera.position.set(16, 30, 44);
  camera.lookAt(16, 2, 16);
  camera.updateMatrixWorld();
  const sent: Array<[string, Record<string, unknown>]> = [];
  const refused: string[] = [];
  const said: (PlantsState | null)[] = [];
  const picks: boolean[] = [];
  const ground = (sx: number, sy: number): THREE.Vector3 | null => {
    const r = new THREE.Raycaster();
    r.setFromCamera(new THREE.Vector2((sx / RECT.width) * 2 - 1, -(sy / RECT.height) * 2 + 1), camera);
    return r.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -2), new THREE.Vector3());
  };
  const tool = new VoxelBrushTool(
    {
      overlay: new THREE.Group(),
      camera,
      canvas: () => canvas,
      requestRender: () => undefined,
      pick: (x, y, props) => {
        picks.push(props === true);
        const p = ground(x, y);
        const hit: ScenePickHit | null = p === null ? null : { world: 'yard', grid: 0, t: 1, cell: [Math.floor(p.x / VOXEL_SIZE_M), 3, Math.floor(p.z / VOXEL_SIZE_M)], normal: [0, 1, 0], record: null };
        return Promise.resolve(hit);
      },
      place: () => null,
      plantNear: (world, x, z, erased) => nearestPlant(plants.filter((p) => p.world === world), x, z, () => TREE_BOX, erased),
    },
    {
      stroke: async () => undefined,
      refused: (m) => void refused.push(m),
      readout: () => undefined,
      send: async (op, args) => (sent.push([op, args]), { ok: true }),
      plants: (s) => void said.push(s),
    },
  );
  /** A pointer event over ground point (x, z) metres. */
  const over = (x: number, z: number): PointerEvent => {
    const p = new THREE.Vector3(x, 2, z).project(camera);
    return { clientX: ((p.x + 1) / 2) * RECT.width, clientY: ((1 - p.y) / 2) * RECT.height, button: 0, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, pointerId: 1 } as unknown as PointerEvent;
  };
  const state = (): PlantsState | null => said[said.length - 1] ?? null;
  return { tool, sent, refused, said, picks, over, state, canvas };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

let store: BrushStore;
const PICK: PlantsArm = { tool: 'pick', species: null, yaw: 0, scale: 1 };
const arm = (plants: PlantsArm = PICK, o: Partial<VoxelBrushArm> = {}): VoxelBrushArm => ({ kind: 'paint', navigate: false, world: 'yard', grid: 0, entityId: null, store, uses: [], shape: 'sphere', soft: false, voxel: null, plants, ...o });

/** Moves the pointer over (x, z) and lets its pick answer. */
async function moveTo(r: ReturnType<typeof rig>, x: number, z: number): Promise<void> {
  r.tool.pointerMove(r.over(x, z));
  await flush();
}

beforeEach(() => {
  resetBrushStores();
  store = brushStore('world', 'plants', VOXEL_BRUSH, VOXEL_BRUSH_BOUNDS);
});

describe('the Plants rail on the voxel brush tool', () => {
  it('picks the plant standing nearest the point by its cells, sends nothing for a pick, and none where no plant stands', async () => {
    const r = rig();
    r.tool.arm(arm());
    await moveTo(r, 8.3, 8.6);
    // The pick meets props' whole cells while nothing is dragged.
    expect(r.picks.at(-1)).toBe(true);
    expect(r.tool.pointerDown(r.over(8.3, 8.6))).toBe('capture');
    expect(r.tool.pointerUp(r.over(8.3, 8.6))).toBe(true);
    await flush();
    expect(r.state()?.picked?.id).toBe('woods:0:3,4');
    expect(r.sent).toEqual([]);
    // Open ground far from every plant: nothing picked.
    await moveTo(r, 30, 2);
    r.tool.pointerDown(r.over(30, 2));
    r.tool.pointerUp(r.over(30, 2));
    await flush();
    expect(r.state()?.picked).toBeNull();
    expect(r.sent).toEqual([]);
  });

  it('picks a plant by its own box at its size: a tree at scale 3 from 2.9 m off its foot, a sapling at 0.5 not from 1.5 m', async () => {
    const big: PickedPlant = { world: 'yard', id: 'woods:0:1,1', dressing: 'woods', species: 0, at: [10.25, 2, 10.25], yaw: 0, scale: 3, moved: false, erased: false };
    const small: PickedPlant = { world: 'yard', id: 'woods:0:2,2', dressing: 'woods', species: 0, at: [24.25, 2, 10.25], yaw: 0, scale: 0.5, moved: false, erased: false };
    const r = rig([big, small]);
    r.tool.arm(arm());
    const pickAt = async (x: number, z: number): Promise<string | null> => {
      await moveTo(r, x, z);
      r.tool.pointerDown(r.over(x, z));
      r.tool.pointerUp(r.over(x, z));
      await flush();
      return r.state()?.picked?.id ?? null;
    };
    // Its crown reaches 3 m round the foot at scale 3: a point 2.9 m off is under it (a fixed 2.5 m missed it).
    expect(await pickAt(big.at[0] + 2.9, big.at[2])).toBe(big.id);
    // Past its box and the cell round it: nothing.
    expect(await pickAt(big.at[0] + 3.8, big.at[2])).toBeNull();
    // A sapling's crown reaches 0.5 m: 1.5 m off is open ground (a fixed 2.5 m picked it), its trunk is picked.
    expect(await pickAt(small.at[0] + 1.5, small.at[2])).toBeNull();
    expect(await pickAt(small.at[0] + 0.3, small.at[2])).toBe(small.id);
    expect(r.sent).toEqual([]);
  });

  it('moves a plant by a drag of its foot: one plantsMove at the release, the pick meeting the ground under it meanwhile; Esc drops a drag', async () => {
    const r = rig();
    r.tool.arm(arm());
    await moveTo(r, 20.2, 12.2);
    expect(r.tool.pointerDown(r.over(20.2, 12.2))).toBe('capture');
    await moveTo(r, 22, 13);
    expect(r.picks.at(-1)).toBe(false);
    await moveTo(r, 24.1, 14.1);
    expect(r.state()?.dragging).not.toBeNull();
    expect(r.sent).toEqual([]);
    r.tool.pointerUp(r.over(24.1, 14.1));
    await flush();
    expect(r.sent).toHaveLength(1);
    const [op, args] = r.sent[0]!;
    expect(op).toBe('plantsMove');
    expect(args).toMatchObject({ world: 'yard', plant: 'woods:0:7,2', yaw: 0, scale: 0.8 });
    // The foot lands at the column middle of the cell under the pointer, on the ground.
    expect(args['at']).toEqual([24.25, 2, 14.25]);
    expect(r.state()?.picked).toMatchObject({ id: 'woods:0:7,2', moved: true, at: [24.25, 2, 14.25] });
    // A drag dropped with Esc sends nothing.
    await moveTo(r, 8.3, 8.3);
    r.tool.pointerDown(r.over(8.3, 8.3));
    await moveTo(r, 11, 9);
    expect(r.tool.cancel()).toBe(true);
    r.tool.pointerUp(r.over(11, 9));
    await flush();
    expect(r.sent).toHaveLength(1);
  });

  it('deletes the picked plant with the Delete key, restores it from the rail, and turns it where it stands: one command each', async () => {
    const r = rig();
    r.tool.arm(arm());
    await moveTo(r, 8.3, 8.3);
    r.tool.pointerDown(r.over(8.3, 8.3));
    r.tool.pointerUp(r.over(8.3, 8.3));
    await flush();
    expect(r.tool.plantAction({ yaw: 90 })).toBe(true);
    await flush();
    expect(r.sent.at(-1)).toEqual(['plantsMove', { world: 'yard', plant: 'woods:0:3,4', at: [8.25, 2, 8.25], yaw: 90, scale: 1.2 }]);
    expect(r.tool.key({ key: 'Delete' } as KeyboardEvent)).toBe(true);
    await flush();
    expect(r.sent.at(-1)).toEqual(['plantsErase', { world: 'yard', plant: 'woods:0:3,4' }]);
    expect(r.state()?.picked).toMatchObject({ id: 'woods:0:3,4', erased: true });
    // An erased plant cannot be erased again or turned; it can be restored.
    expect(r.tool.key({ key: 'Delete' } as KeyboardEvent)).toBe(false);
    expect(r.tool.plantAction({ scale: 2 })).toBe(false);
    expect(r.tool.plantAction('restore')).toBe(true);
    await flush();
    expect(r.sent.at(-1)).toEqual(['plantsRestore', { world: 'yard', plant: 'woods:0:3,4' }]);
    expect(r.sent).toHaveLength(3);
    expect(r.state()?.picked).toBeNull();
  });

  it('picks an erased plant where it stood, to restore it; a plant as its rules grew it has nothing to restore', async () => {
    const r = rig();
    r.tool.arm(arm());
    await moveTo(r, 14.3, 20.3);
    expect(r.tool.pointerDown(r.over(14.3, 20.3))).toBe('consume');
    await flush();
    expect(r.state()?.picked).toMatchObject({ id: 'woods:0:9,9', erased: true });
    expect(r.tool.plantAction('restore')).toBe(true);
    await flush();
    expect(r.sent).toEqual([['plantsRestore', { world: 'yard', plant: 'woods:0:9,9' }]]);
    await moveTo(r, 20.2, 12.2);
    r.tool.pointerDown(r.over(20.2, 12.2));
    r.tool.pointerUp(r.over(20.2, 12.2));
    await flush();
    expect(r.tool.plantAction('restore')).toBe(false);
    expect(r.sent).toHaveLength(1);
  });

  it('adds one plant of the picked species at the click, at the size and turn set; with no species, says so and sends nothing', async () => {
    const r = rig();
    const dressings = [{ dressingFormat: 1 as const, dressingId: 'woods', name: 'Woods', species: [{ model: 'grass', class: 'cover' as const, density: 2 }, { model: 'oak', class: 'large' as const, density: 0.01 }] }];
    expect(largeSpeciesOptions(dressings).map((o) => o.key)).toEqual(['woods:1']);
    const plants = worldBrushArming('plants', { ...WORLD_BRUSH_START, plants: 'add', plantYaw: 45, plantScale: 1.5 }, { solid: [], paint: [], gas: [], liquid: [] }, null, dressings).plants!;
    expect(plants).toEqual({ tool: 'add', species: { dressing: 'woods', species: 1 }, yaw: 45, scale: 1.5 });
    r.tool.arm(arm(plants));
    await moveTo(r, 30.1, 4.1);
    expect(r.tool.pointerDown(r.over(30.1, 4.1))).toBe('consume');
    await flush();
    expect(r.sent).toEqual([['plantsAdd', { world: 'yard', dressing: 'woods', species: 1, at: [30.25, 2, 4.25], yaw: 45, scale: 1.5 }]]);
    r.tool.arm(arm({ tool: 'add', species: null, yaw: 0, scale: 1 }));
    await moveTo(r, 31, 4);
    r.tool.pointerDown(r.over(31, 4));
    await flush();
    expect(r.sent).toHaveLength(1);
    expect(r.refused.at(-1)).toContain('Add needs a species');
  });

  it('does nothing in Navigate, and lets the pick go when the rail is left', async () => {
    const r = rig();
    r.tool.arm(arm(PICK, { navigate: true }));
    await moveTo(r, 8.3, 8.3);
    expect(r.tool.pointerDown(r.over(8.3, 8.3))).toBeNull();
    r.tool.arm(arm());
    await moveTo(r, 8.3, 8.3);
    r.tool.pointerDown(r.over(8.3, 8.3));
    r.tool.pointerUp(r.over(8.3, 8.3));
    await flush();
    expect(r.state()?.picked?.id).toBe('woods:0:3,4');
    r.tool.arm(arm(undefined, { plants: undefined, probe: true }));
    expect(r.state()).toBeNull();
    expect(r.sent).toEqual([]);
  });
});
