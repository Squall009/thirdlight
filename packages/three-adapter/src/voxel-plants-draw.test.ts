/**
 * A voxel world's large plants drawn: each species a stored copies set of
 * the stored scatter's path (rows of the culled-instance table on WebGPU),
 * made from the plant lists, never from scene objects; a copy at each
 * plant's foot with its own turn and size; a tile's rows replaced when its
 * list changes and no other set touched; only the plants within the world's
 * detail reach drawn, cut there by the stamped objects' own rule.
 */
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DressingSpecies, ShippedPlant, VoxelCoverTable, VoxelWorldComponent } from '@thirdlight/project-model';

import { GPU_COPIES_KEY, type GpuCopySet } from './copies-gpu';
import { StampedDrawCut, stampedDrawReach } from './stamped-draw-cut';
import { StoredScatter } from './stored-scatter';
import { plantTileCopies, VoxelPlants, plantSpeciesRules } from './voxel-plants-draw';
import type { ModelInstance } from './visual';

// A clock that stands still lets every update make all it can (the page's time per frame is a budget).
beforeEach(() => void vi.spyOn(performance, 'now').mockReturnValue(0));
afterEach(() => void vi.restoreAllMocks());

/** A tree 2 m along x, 4 m high, 1 m along z: its box tells its turn and its size. */
function template(): ModelInstance {
  const root = new THREE.Group();
  const g = new THREE.BoxGeometry(2, 4, 1);
  g.translate(0, 2, 0);
  root.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial()));
  return { glbRoot: root } as unknown as ModelInstance;
}

const TREE: DressingSpecies = { model: 'tree', class: 'large', density: 0.02, spacing: 6, scale: [0.5, 2] };
const GRASS: DressingSpecies = { model: 'grass', class: 'cover', density: 4 };
const TABLE: VoxelCoverTable = { dressings: [{ dressingId: 'woods', species: [GRASS, TREE] }], materials: [[3, 0]] };
const plant = (x: number, z: number, yaw = 0, scale = 1, species = 1): ShippedPlant => ({ dressing: 'woods', species, at: [x, 2, z], yaw, scale });

function host() {
  const listed = new Set<THREE.Object3D>();
  const t = template();
  const stored = new StoredScatter({ template: () => t, read: null, place: (root, shown) => void (shown ? listed.add(root) : listed.delete(root)), shapeChanged: () => undefined });
  const plants = new VoxelPlants(stored);
  plants.setTable(TABLE);
  return { stored, plants, listed };
}

/** The copies sets drawn, by the draw group's root they are under (its name ends in the group's key). */
function setsByGroup(stored: StoredScatter): Map<string, GpuCopySet> {
  const out = new Map<string, GpuCopySet>();
  for (const m of stored.meshes()) {
    let o: THREE.Object3D = m;
    while (o.parent !== null) o = o.parent;
    out.set(o.name, (m.userData[GPU_COPIES_KEY] as { set: GpuCopySet }).set);
  }
  return out;
}

/** Each drawn copy's world box. */
function boxes(stored: StoredScatter): THREE.Box3[] {
  const out: THREE.Box3[] = [];
  for (const set of new Set(setsByGroup(stored).values())) for (let i = 0; i < set.count; i++) out.push(set.copyBox(i)!);
  return out;
}

describe('the large plants drawn as stored copies', () => {
  it("makes a tile's rows from its list: one copy a plant of a large species, at its foot, turned and sized as it is", () => {
    const { stored, plants } = host();
    const list = [plant(10, 10, 0, 1), plant(30, 12, 90, 0.5), plant(50, 14, 45, 1.5), plant(70, 16, 30, 2), plant(90, 18, 0, 1, 0), { ...plant(110, 20), dressing: 'gone' }];
    plants.setWorld('w', list);
    plants.update(50, 15, () => 1000);
    stored.update();
    // The cover species and the plant of a dressing the table lacks draw nothing: four rows, one set.
    expect(stored.diagnostics()).toMatchObject({ sources: 1, sets: 1, copies: 4 });
    expect(plants.stats()).toMatchObject({ worlds: 1, plants: 6, drawn: 6, tilesSent: 1 });
    const drawn = boxes(stored);
    expect(drawn.length).toBe(4);
    for (const p of list.slice(0, 4)) {
      const b = drawn.find((x) => Math.abs((x.min.x + x.max.x) / 2 - p.at[0]) < 1e-4 && Math.abs((x.min.z + x.max.z) / 2 - p.at[2]) < 1e-4)!;
      expect(b, `plant at ${p.at.join(',')}`).toBeDefined();
      const s = p.scale;
      const r = (p.yaw * Math.PI) / 180;
      // Its foot on its surface, 4 m tall at its size; its footprint the 2 × 1 m turned by its yaw, at its size.
      expect(b.min.y).toBeCloseTo(p.at[1], 4);
      expect(b.max.y - b.min.y).toBeCloseTo(4 * s, 4);
      expect(b.max.x - b.min.x).toBeCloseTo(s * (2 * Math.abs(Math.cos(r)) + Math.abs(Math.sin(r))), 4);
      expect(b.max.z - b.min.z).toBeCloseTo(s * (2 * Math.abs(Math.sin(r)) + Math.abs(Math.cos(r))), 4);
    }
    // The rows themselves: ten floats a copy, place, a turn about up, the size on every axis; its address its place in the list.
    const cell = plantTileCopies(list, null, plantSpeciesRules(TABLE));
    const rows = cell.get('woods~1')!;
    expect(rows.copies.length).toBe(40);
    expect(Array.from(rows.cells.filter((_, i) => i % 2 === 0))).toEqual([0, 1, 2, 3]);
    expect(Array.from(rows.copies.subarray(10, 20)).map((v) => Math.round(v * 1e4) / 1e4)).toEqual([30, 2, 12, 0, Math.round(Math.SQRT1_2 * 1e4) / 1e4, 0, Math.round(Math.SQRT1_2 * 1e4) / 1e4, 0.5, 0.5, 0.5]);
  });

  it("replaces a tile's rows when its list changes, and touches no other tile's set", () => {
    const { stored, plants } = host();
    // Two tiles in two draw groups (2048 m wide: tile 0 and tile 8 along x).
    plants.setWorld('w', [plant(10, 10), plant(20, 10), plant(2058, 10), plant(2070, 12)]);
    const all = (): number => 1e5;
    plants.update(1000, 10, all);
    stored.update();
    const before = setsByGroup(stored);
    expect([...before.values()].map((s) => s.count).sort()).toEqual([2, 2]);
    const sent = plants.stats().tilesSent;
    // The same list again: nothing handed over, nothing made.
    plants.setTiles('w', [{ tile: [0, 0], plants: [plant(10, 10), plant(20, 10)] }]);
    plants.update(1000, 10, all);
    expect(stored.update()).toBe(false);
    expect(plants.stats().tilesSent).toBe(sent);
    // Tile (0, 0)'s list changed (a plant moved, one added): its set is made again, tile (8, 0)'s is the same set.
    plants.setTiles('w', [{ tile: [0, 0], plants: [plant(12, 10), plant(20, 10), plant(40, 30)] }]);
    plants.update(1000, 10, all);
    stored.update();
    const after = setsByGroup(stored);
    expect(plants.stats().tilesSent).toBe(sent + 1);
    const [g0, g8] = [...before.keys()].sort();
    expect(after.get(g8!)).toBe(before.get(g8!));
    expect(after.get(g0!)).not.toBe(before.get(g0!));
    expect(after.get(g0!)!.count).toBe(3);
    expect(boxes(stored).some((b) => Math.abs((b.min.x + b.max.x) / 2 - 12) < 1e-4)).toBe(true);
    // A tile emptied: its set goes, the other stays.
    plants.setTiles('w', [{ tile: [0, 0], plants: [] }]);
    plants.update(1000, 10, all);
    stored.update();
    expect([...setsByGroup(stored).values()]).toEqual([before.get(g8!)]);
  });

  it('draws only the plants within the world\'s detail reach, by the stamped objects\' reach and cut, counted against distance', () => {
    const { stored, plants } = host();
    // The reach as the stamped objects' draw cut gives it for the world's object in a scene.
    const cut = new StampedDrawCut();
    const world: VoxelWorldComponent = { world: 'w' } as VoxelWorldComponent;
    cut.realized({ id: 'world', components: { voxelWorld: world } }, 'scene');
    const reach = cut.reachOf('w', null)!;
    expect(reach).toBe(stampedDrawReach(world, null));
    expect(reach).toBeGreaterThan(10);
    // Forty plants along x, 5 m apart, across two tiles.
    const line = Array.from({ length: 40 }, (_, i) => plant(200 + 5 * i, 100, i * 9, 1));
    plants.setWorld('w', line);
    for (const camX of [150, 200, 260, 320, 600]) {
      plants.update(camX, 100, (w) => cut.reachOf(w, null));
      stored.update();
      const want = line.filter((p) => Math.abs(p.at[0] - camX) <= reach).length;
      expect(plants.stats(), `camera at ${camX}`).toMatchObject({ drawn: want, cut: 40 - want });
      expect(stored.diagnostics().copies, `camera at ${camX}`).toBe(want);
      for (const b of boxes(stored)) expect(Math.abs((b.min.x + b.max.x) / 2 - camX)).toBeLessThanOrEqual(reach);
    }
    // No scene draws the world: none drawn.
    cut.released('world');
    plants.update(260, 100, (w) => cut.reachOf(w, null));
    stored.update();
    expect(plants.stats()).toMatchObject({ drawn: 0, cut: 40 });
    expect(stored.diagnostics().copies).toBe(0);
  });
});
