/** `transformFreedom` says exactly which turns and scales a project's validation takes, kind by kind. */
import { describe, expect, it } from 'vitest';
import { BUILDING_GENERATOR_VERSION } from '@thirdlight/voxel';

import { validateProjectV4 } from './project-v4';
import { transformFreedom, type TransformFreedom } from './transform-freedom';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const quarter = Math.SQRT1_2;

const MANIFEST = { schemaVersion: 8, engineVersion: '0.1.0', id: 'p', name: 'P', createdAt: '2026-09-23T00:00:00Z' };
const CONTENT = { assets: [], prefabs: [], behaviors: [], settings: {}, behaviorTrust: { entries: [] }, scenes: [{ sceneId: 'scene-main', name: 'Main' }], startScenes: ['scene-main'] };

/** Whether a project takes an object with these components, turned and scaled. */
function taken(components: Record<string, unknown>, transform: Partial<typeof T>): boolean {
  const entities = [
    { id: 'cam-main', components: { transform: T, virtualCamera: { rig: 'fixed' } } },
    { id: 'world-000001', components: { transform: T, voxelWorld: { world: 'town' } } },
    { id: 'thing-0001', components: { ...components, transform: { ...T, ...transform } } },
  ];
  return validateProjectV4(MANIFEST, CONTENT, [{ schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities }]).ok;
}

function freedomTaken(components: Record<string, unknown>): TransformFreedom {
  const upright = taken(components, { rotation: [0, quarter, 0, quarter] });
  const tilted = taken(components, { rotation: [quarter, 0, 0, quarter] });
  const even = taken(components, { scale: [2, 2, 2] });
  const stretched = taken(components, { scale: [2, 1, 1] });
  return { turn: tilted ? 'free' : upright ? 'upright' : 'none', scale: stretched ? 'free' : even ? 'uniform' : 'none' };
}

const collider = (shape: Record<string, unknown>): Record<string, unknown> => ({ collider: { shape } });
const HOUSE = {
  world: 'town',
  grid: 7,
  footprint: [{ id: 'main', points: [[0, 0], [16, 0], [16, 12], [0, 12]] }],
  storeys: 1,
  storeyHeight: 6,
  foundationDepth: 2,
  roof: { shape: 'hip', overhang: 1, axis: 'z' },
  materials: { wall: 3, floor: 4, roof: 5, foundation: 6, stair: 7 },
  openings: [],
  stairs: [],
  generator: BUILDING_GENERATOR_VERSION,
};

describe('what an object lets its transform do', () => {
  it.each<[string, Record<string, unknown>, TransformFreedom]>([
    ['an object with no body', {}, { turn: 'free', scale: 'free' }],
    ['a box collider', collider({ type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 }), { turn: 'free', scale: 'free' }],
    ['a sphere collider', collider({ type: 'sphere', radius: 0.5 }), { turn: 'free', scale: 'uniform' }],
    ['a compound with a sphere in it', collider({ type: 'compound', shapes: [{ type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 }, { type: 'sphere', radius: 0.5 }] }), { turn: 'free', scale: 'uniform' }],
    ['the player', { controller: {} }, { turn: 'none', scale: 'none' }],
    ['a spawn', { playerSpawn: {} }, { turn: 'none', scale: 'none' }],
    ['a building', { voxelStructure: HOUSE }, { turn: 'upright', scale: 'none' }],
  ])('%s', (_what, components, freedom) => {
    expect(taken(components, {})).toBe(true);
    expect(freedomTaken(components)).toEqual(freedom);
    expect(transformFreedom(components)).toEqual(freedom);
  });
});
