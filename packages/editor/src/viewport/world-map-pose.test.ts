/**
 * The world map's poses and markers, pure: the pose that shows an 8 km world whole (every corner inside the view,
 * looking down off vertical, planes round what can be drawn), the bounds of a pan and a zoom, the jump's working
 * view, a typed place, and the markers made from a projection, structure draws and plant tiles, their lines on
 * screen and the one under the pointer.
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { ProjectedEntity } from '../session/projection';
import { ALL_MAP_MARKERS, MAP_DOT_PX, mapMarkerLines, mapMarkers, markerCounts, pickMapMarker } from './world-map-markers';
import { clampToExtent, MAP_JUMP_DISTANCE_M, MAP_MIN_DISTANCE_M, MAP_PITCH_DEG, mapJumpPose, mapPlanes, mapPose, mapZoomRange, parseMapPlace, type MapExtent } from './world-map-pose';
import { WORK_VIEW_SKY } from './view-framing';

/** The town's extent as its listed regions give it: 8 km a side, two region rows high (256 m each). */
const TOWN: MapExtent = { min: [-4096, -256, -4096], max: [4096, 256, 4096] };

function cameraAt(pose: { position: readonly number[]; target: readonly number[]; near: number; far: number }, fov: number, aspect: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(fov, aspect, pose.near, pose.far);
  c.position.set(pose.position[0]!, pose.position[1]!, pose.position[2]!);
  c.lookAt(pose.target[0]!, pose.target[1]!, pose.target[2]!);
  c.updateMatrixWorld();
  c.updateProjectionMatrix();
  return c;
}

describe('the world map pose', () => {
  it('shows a whole 8 km extent from above, every corner in the view, looking down off vertical', () => {
    for (const aspect of [16 / 9, 1, 0.6]) {
      const p = mapPose(TOWN, 50, aspect);
      const cam = cameraAt(p, 50, aspect);
      // Every corner of the box inside the view and between the planes.
      for (const x of [TOWN.min[0], TOWN.max[0]]) for (const y of [TOWN.min[1], TOWN.max[1]]) for (const z of [TOWN.min[2], TOWN.max[2]]) {
        const ndc = new THREE.Vector3(x, y, z).project(cam);
        expect(Math.abs(ndc.x), `corner ${x},${y},${z} at ${aspect}`).toBeLessThanOrEqual(1);
        expect(Math.abs(ndc.y)).toBeLessThanOrEqual(1);
        expect(ndc.z).toBeGreaterThan(-1);
        expect(ndc.z).toBeLessThan(1);
      }
      // A corner fits closely on one side (not shown from twice as far as needed).
      let widest = 0;
      for (const x of [TOWN.min[0], TOWN.max[0]]) for (const y of [TOWN.min[1], TOWN.max[1]]) for (const z of [TOWN.min[2], TOWN.max[2]]) {
        const ndc = new THREE.Vector3(x, y, z).project(cam);
        widest = Math.max(widest, Math.abs(ndc.x), Math.abs(ndc.y));
      }
      expect(widest).toBeGreaterThan(0.85);
      // Off vertical: the map's pitch from level, the camera south of its target.
      const dx = p.position[0] - p.target[0];
      const dz = p.position[2] - p.target[2];
      const pitch = (Math.atan2(p.position[1] - p.target[1], Math.hypot(dx, dz)) * 180) / Math.PI;
      expect(pitch).toBeCloseTo(MAP_PITCH_DEG, 6);
      expect(pitch).toBeLessThan(90);
      expect(dz).toBeGreaterThan(0);
      // The planes: nothing of the world nearer than the near plane, nothing past the far one.
      expect(p.near).toBeGreaterThan(1000);
      expect(p.near).toBeLessThan(p.position[1] - TOWN.max[1]);
      expect(p.far / p.near).toBeLessThan(20);
    }
    // Recorded for the plan: the pose for a 16:9 view.
    const p = mapPose(TOWN, 50, 16 / 9);
    console.log(`map pose for the 8 km town at 16:9: height ${p.position[1].toFixed(0)} m, distance ${p.distance.toFixed(0)} m, near ${p.near.toFixed(0)} m, far ${p.far.toFixed(0)} m`);
  });

  it('keeps the planes round the world as the camera pans and zooms, and the pan and zoom to their bounds', () => {
    const fit = mapPose(TOWN, 50, 16 / 9);
    // Zoomed in to the nearest over the town's corner: the near plane shrinks with the height over the world's top.
    const low: [number, number, number] = [4000, TOWN.max[1] + 300, 4000];
    const planes = mapPlanes(low, TOWN);
    expect(planes.near).toBeCloseTo(150, 6);
    expect(planes.far).toBeGreaterThan(Math.hypot(8096, 556, 8096));
    // Below the extent's top the near plane is its floor.
    expect(mapPlanes([0, 0, 0], TOWN).near).toBe(0.5);
    expect(clampToExtent([9000, 12, -9000], TOWN)).toEqual([4096, 12, -4096]);
    expect(clampToExtent([10, 12, -20], TOWN)).toEqual([10, 12, -20]);
    const z = mapZoomRange(fit.distance);
    expect(z.min).toBe(MAP_MIN_DISTANCE_M);
    expect(z.max).toBeGreaterThan(fit.distance);
    // A small world: the whole of it may be nearer than the least zoom; the zoom never shuts it out.
    const small = mapPose({ min: [0, 0, 0], max: [64, 8, 64] }, 50, 16 / 9);
    expect(small.distance).toBe(MAP_MIN_DISTANCE_M);
    expect(mapZoomRange(small.distance).max).toBeGreaterThanOrEqual(small.distance);
  });

  it('jumps to a working view of the point picked, on the map\'s heading, with the view\'s own planes', () => {
    const j = mapJumpPose([3000, 14, -2500], 50, { near: 0.1, far: 1000 });
    expect(j.target).toEqual([3000, 14, -2500]);
    expect(Math.hypot(j.position[0] - 3000, j.position[1] - 14, j.position[2] + 2500)).toBeCloseTo(MAP_JUMP_DISTANCE_M, 6);
    // Looking down as a working view does: the horizon WORK_VIEW_SKY of the view below its top.
    const cam = cameraAt(j, 50, 16 / 9);
    const far = new THREE.Vector3(3000, 14 + 1e-3, -2500 - 1e7).project(cam);
    expect((1 - far.y) / 2).toBeCloseTo(WORK_VIEW_SKY, 3);
    expect(j.position[2]).toBeGreaterThan(-2500);
    expect([j.near, j.far]).toEqual([0.1, 1000]);
  });

  it('reads a typed place as x, z in metres', () => {
    expect(parseMapPlace('1200, -340')).toEqual([1200, -340]);
    expect(parseMapPlace(' 12.5   7 ')).toEqual([12.5, 7]);
    expect(parseMapPlace('1200')).toBeNull();
    expect(parseMapPlace('a, 3')).toBeNull();
    expect(parseMapPlace('1, 2, 3')).toBeNull();
  });
});

const entity = (id: string, name: string, components: Record<string, unknown>, extra: Partial<ProjectedEntity> = {}): ProjectedEntity => ({ id, name, parentId: null, kind: 'entity', active: true, visible: true, locked: false, static: false, keepLoaded: false, tags: 0, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components, ...extra }) as ProjectedEntity;

describe('the world map markers', () => {
  const positions: Record<string, [number, number, number]> = { lake: [100, 2, 50], mist: [-40, 6, 10], rock: [300, 9, -200], lamp: [5, 1, 5], house: [0, 0, 0] };
  const entities = [
    entity('lake', 'Lake', { waterBody: { world: 'w', level: 4, material: 30, reach: 64 } }),
    // A fog body's outline is the cells it writes, from its own transform (the backend's rule).
    entity('mist', 'Mist', { fogBody: { world: 'w', size: [20, 4, 10], material: 31, density: 8, fade: 1 } }, { position: [-40, 6, 10] }),
    entity('rock', 'Rock', { model: { asset: { assetId: 'a-rock' } } }, { kind: 'model' }),
    // Not static: drawn, never stamped, so no prop marker.
    entity('lamp', 'Lamp', { model: { asset: { assetId: 'a-lamp' } } }, { kind: 'model' }),
    entity('house', 'House', { voxelStructure: { world: 'w' } }),
  ];
  const input = {
    entities,
    positionOf: (id: string) => positions[id] ?? null,
    staticOf: (id: string) => id === 'rock',
    // The house's grid: cells 0…19 × 0…9 × 0…15, placed at (200, 3, 400) turned a quarter.
    structures: [{ id: 'house', box: { min: [0, 0, 0], max: [19, 9, 15] }, place: { gridId: 5, position: [200, 3, 400] as [number, number, number], yawRad: Math.PI / 2 } }],
    plantTiles: [
      { world: 'w', tile: [0, 0] as const, count: 400, y: 12 },
      { world: 'w', tile: [1, 0] as const, count: 100, y: 10 },
      { world: 'w', tile: [2, 0] as const, count: 0, y: 0 },
    ],
  };

  it('makes one marker a thing the view holds, by kind, with its place, outline and object', () => {
    const m = mapMarkers(input);
    expect(markerCounts(m)).toEqual({ structure: 1, water: 1, fog: 1, prop: 1, plants: 2 });
    const house = m.find((x) => x.kind === 'structure')!;
    expect(house.entity).toBe('house');
    expect(house.name).toBe('House');
    // 10 m by 8 m of cells turned a quarter about the vertical at (200, 3, 400): x runs along −z, z along +x.
    const xs = house.outline!.map((p) => p[0]);
    const zs = house.outline!.map((p) => p[2]);
    expect(Math.min(...xs)).toBeCloseTo(200, 6);
    expect(Math.max(...xs)).toBeCloseTo(208, 6);
    expect(Math.min(...zs)).toBeCloseTo(390, 6);
    expect(Math.max(...zs)).toBeCloseTo(400, 6);
    for (const p of house.outline!) expect(p[1]).toBeCloseTo(3, 6);
    const lake = m.find((x) => x.kind === 'water')!;
    expect(lake).toMatchObject({ at: [100, 2, 50], level: 4, entity: 'lake', name: 'Lake' });
    const mist = m.find((x) => x.kind === 'fog')!;
    expect(mist.outline).toEqual([[-50, 6, 5], [-30, 6, 5], [-30, 6, 15], [-50, 6, 15]]);
    expect(mist.height).toBe(4);
    expect(m.find((x) => x.kind === 'prop')).toMatchObject({ key: 'rock', at: [300, 9, -200], entity: 'rock' });
    const tiles = m.filter((x) => x.kind === 'plants');
    expect(tiles.map((t) => [t.at, t.count, t.entity])).toEqual([[[128, 12, 128], 400, null], [[384, 10, 128], 100, null]]);
  });

  it('draws dots a few pixels across at any height, plant squares by their count, and only the kinds switched on', () => {
    const m = mapMarkers(input);
    const span = (list: number[]): number => {
      const xs = list.filter((_, i) => i % 3 === 0);
      return Math.max(...xs) - Math.min(...xs);
    };
    for (const mpp of [0.5, 20]) {
      const lines = mapMarkerLines(m, mpp);
      expect(span(lines.prop)).toBeCloseTo(MAP_DOT_PX * mpp, 6);
      // Each kind's lines are pairs of points.
      for (const k of Object.keys(lines) as Array<keyof typeof lines>) expect(lines[k].length % 6).toBe(0);
    }
    const lines = mapMarkerLines(m, 1);
    // The densest tile's square 0.9 of a tile across, one with a quarter of its plants half that.
    const sides = [0, 1].map((i) => {
      const xs = lines.plants.slice(i * 30, i * 30 + 30).filter((_, j) => j % 3 === 0);
      return Math.max(...xs) - Math.min(...xs);
    });
    expect(sides[0]).toBeCloseTo(256 * 0.9, 6);
    expect(sides[1]).toBeCloseTo(256 * 0.9 * 0.5, 6);
    // A fog box 20 m across seen from 10 km (20 m a pixel) keeps a dot at its point: lines spanning more than its box.
    const fogAt20 = mapMarkerLines(m, 20).fog.filter((_, i) => i % 3 === 0);
    expect(Math.max(...fogAt20) - Math.min(...fogAt20)).toBeGreaterThan(20);
    const off = mapMarkerLines(m, 1, { ...ALL_MAP_MARKERS, prop: false, plants: false });
    expect(off.prop).toEqual([]);
    expect(off.plants).toEqual([]);
    expect(off.structure.length).toBeGreaterThan(0);
  });

  it('finds the marker under the pointer by its point, else inside its outline, only of the kinds shown', () => {
    const m = mapMarkers(input);
    // Seen straight from above, 1 px a metre, x to the right and z down the screen.
    const project = (p: readonly number[]): [number, number] => [p[0]! + 1000, p[2]! + 1000];
    expect(pickMapMarker(m, ALL_MAP_MARKERS, project, 1300 + 4, 800 - 3)?.key).toBe('rock');
    // Inside the fog box's outline, away from its point.
    expect(pickMapMarker(m, ALL_MAP_MARKERS, project, 1000 - 48, 1000 + 6)?.key).toBe('mist');
    // Inside the house's outline, away from its point.
    expect(pickMapMarker(m, ALL_MAP_MARKERS, project, 1000 + 204, 1000 + 395)?.key).toBe('house');
    // Off: the rock's kind switched off, nothing there.
    expect(pickMapMarker(m, { ...ALL_MAP_MARKERS, prop: false }, project, 1300 + 4, 800 - 3)).toBeNull();
    expect(pickMapMarker(m, ALL_MAP_MARKERS, project, 0, 0)).toBeNull();
  });
});
