/**
 * The climb marks (an object's, a placed ledge's, a voxel material's) and the
 * controller's ledge, wall and obstacle fields in the model: what is taken,
 * what is refused and where, what an absent field means, and that a document
 * without them keeps its bytes.
 */
import { describe, expect, it } from 'vitest';

import { CLIMB_MARK_DEFAULTS, climbMarkOf } from './climb-marks';
import { canonicalController, validateControllerComponent } from './components';
import { controllerParkourOf, DEFAULT_CONTROLLER_PARKOUR } from './controller-parkour';
import type { ModelErrorV2 } from './errors';
import type { MaterialDef } from './materials';
import { validateSceneV4 } from './scene-v3';
import { canonicalMaterialVoxel, mergeMaterialVoxel, validateVoxelMaterialRules, voxelMaterialInfos } from './voxel-materials';

const T = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };
const load = (components: Record<string, unknown>) =>
  validateSceneV4({ schemaVersion: 4, sceneId: 'main', revision: 1, entities: [{ id: 'spawn-0001', components: { transform: T, playerSpawn: {} } }, { id: 'thing-0001', components: { transform: T, ...components } }] });
const codes = (components: Record<string, unknown>): string[] => {
  const r = load(components);
  return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`);
};
const stored = (components: Record<string, unknown>): Record<string, unknown> => {
  const r = load(components);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.normalized.entities.find((e) => e.id === 'thing-0001')!.components as unknown as Record<string, unknown>;
};

describe('climb marks on objects', () => {
  it('a mark with nothing said offers its edges and is jumped over, its sides are not climbed; what is said is kept as it is', () => {
    expect(climbMarkOf({})).toEqual({ ledges: true, walls: false, vault: true });
    expect(climbMarkOf({ ledges: false, walls: true })).toEqual({ ledges: false, walls: true, vault: true });
    expect(CLIMB_MARK_DEFAULTS).toEqual(climbMarkOf({}));
    expect(stored({ climbable: {} })['climbable']).toEqual({});
    expect(JSON.stringify(stored({ climbable: { vault: false, ledges: true } })['climbable'])).toBe('{"ledges":true,"vault":false}');
  });

  it('refuses what is not a mark, where it is wrong', () => {
    expect(codes({ climbable: { walls: 'yes' } })).toEqual([expect.stringMatching(/^field_type .*\/climbable\/walls$/)]);
    expect(codes({ climbable: { edges: true } })).toEqual([expect.stringMatching(/^field_unexpected .*\/climbable\/edges$/)]);
    expect(codes({ climbable: true })).toEqual([expect.stringMatching(/^field_type .*\/climbable$/)]);
    expect(codes({ ledge: {} })).toEqual([expect.stringMatching(/^field_missing .*\/ledge\/length$/)]);
    expect(codes({ ledge: { length: 0 } })).toEqual([expect.stringMatching(/^field_value .*\/ledge\/length$/)]);
    expect(codes({ ledge: { length: 3 }, climbable: {} })).toEqual([]);
  });

  it('the character itself is neither', () => {
    expect(codes({ controller: {}, climbable: {} }).some((c) => c.includes('conflict'))).toBe(true);
    expect(codes({ controller: {}, ledge: { length: 1 } }).some((c) => c.includes('conflict'))).toBe(true);
  });

  it('marks come last, so an object that had components before keeps its order', () => {
    expect(Object.keys(stored({ ledge: { length: 1 }, climbable: {}, gravity: {}, health: { max: 1 } }))).toEqual(['transform', 'health', 'gravity', 'climbable', 'ledge']);
  });
});

describe('climb marks on voxel materials', () => {
  const rules = (voxel: MaterialDef['voxel']): string[] => {
    const errors: ModelErrorV2[] = [];
    validateVoxelMaterialRules([{ materialId: 'm', voxel: voxel! }], () => 0, new Set(), new Set(), errors);
    return errors.map((e) => `${e.code} ${e.path}`);
  };

  it('is kept, an empty one too; never on a liquid or a gas', () => {
    expect(canonicalMaterialVoxel({ id: 3, use: 'terrain', climb: {} })).toEqual({ id: 3, use: 'terrain', climb: {} });
    expect(canonicalMaterialVoxel({ climb: { vault: false, walls: true }, id: 3, use: 'terrain' })).toEqual({ id: 3, use: 'terrain', climb: { walls: true, vault: false } });
    expect(rules({ id: 3, use: 'construction', climb: {} })).toEqual([]);
    expect(rules({ id: 3, use: 'liquid', climb: {} })).toEqual(['field_value /materials/0/voxel/climb']);
    expect(rules({ id: 3, use: 'gas', climb: { walls: true } })).toEqual(['field_value /materials/0/voxel/climb']);
  });

  it("a variant takes its parent's mark and changes what it says itself; the game reads it filled in, or none", () => {
    const merged = mergeMaterialVoxel([{ id: 3, use: 'terrain', climb: { walls: true } }, { id: 9, climb: { ledges: false } }]);
    expect(merged?.climb).toEqual({ walls: true, ledges: false });
    const material = (materialId: string, voxel: MaterialDef['voxel']) => ({ materialId, name: materialId, shader: 'standard', voxel: voxel! });
    const infos = voxelMaterialInfos([material('rock', merged!), material('soil', { id: 2, use: 'terrain' })]);
    expect(infos.get(9)!.climb).toEqual({ ledges: false, walls: true, vault: true });
    expect(infos.get(2)!.climb).toBeNull();
  });
});

describe("the controller's ledge, wall and obstacle fields", () => {
  it('takes what is marked unless told otherwise, with every number at its default', () => {
    expect(controllerParkourOf({})).toEqual({ ...DEFAULT_CONTROLLER_PARKOUR, letGoAction: null });
    expect(controllerParkourOf({ ledgeGrab: 'any', vault: 'off', ledgeReach: 0.4, letGoAction: 'crouch' })).toMatchObject({ ledgeGrab: 'any', wallClimb: 'marked', vault: 'off', ledgeReach: 0.4, letGoAction: 'crouch' });
  });

  it('are validated, and leave a controller without them as it was', () => {
    const errors: ModelErrorV2[] = [];
    validateControllerComponent({ ledgeGrab: 'yes', wallClimb: true, ledgeReach: 9, ledgeSpeed: 0, climbUpTime: 0, vaultHeight: '1', letGoAction: '1x' }, '/c', errors, 4);
    expect(errors.map((e) => e.path).sort()).toEqual(['/c/climbUpTime', '/c/ledgeGrab', '/c/ledgeReach', '/c/ledgeSpeed', '/c/letGoAction', '/c/vaultHeight', '/c/wallClimb']);
    const ok: ModelErrorV2[] = [];
    validateControllerComponent({ ledgeGrab: 'any', wallClimb: 'off', vault: 'marked', ledgeReach: -0.2, ledgeJump: 0, ledgeLeap: 0, vaultDepth: 0, letGoAction: 'crouch' }, '/c', ok, 4);
    expect(ok).toEqual([]);
    expect(Object.keys(canonicalController({ vaultDepth: 1, ledgeGrab: 'any', swimSpeed: 2, plane: null, letGoAction: 'crouch' }))).toEqual(['swimSpeed', 'ledgeGrab', 'vaultDepth', 'letGoAction', 'plane']);
    expect(JSON.stringify(canonicalController({ climbSpeed: 3 }))).toBe('{"climbSpeed":3}');
  });
});
