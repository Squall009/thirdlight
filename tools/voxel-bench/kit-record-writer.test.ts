/**
 * The Blender kit template's record writer (`kits/kit_templates.py` `kit_record`, pure Python: no Blender), run by the
 * host's Python: a kit naming a project material is written at kit format 2 with `material`, which the engine's kit
 * validator takes as it is (canonical); a kit without one stays at format 1, as the engine writes it.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalVoxelKit, validateVoxelKit, voxelKitFormatOf, type VoxelKit } from '@thirdlight/project-model';

const KITS = join(import.meta.dirname, 'kits');

/** The writer's record for `kit` and one slot of one mesh (Python, the module imported without Blender). */
function written(kit: Record<string, unknown>): VoxelKit {
  const slots = { 'edge-out-top': { meshes: [{ mesh: { assetId: 'voxel-kit-lamp', digest: 'a'.repeat(64), node: 'edge-out-top' } }] } };
  const script = 'import json, sys; sys.path.insert(0, sys.argv[1]); import kit_templates as k; print(json.dumps(k.kit_record(json.loads(sys.argv[2]), json.loads(sys.argv[3]), 1)))';
  return JSON.parse(execFileSync('python3', ['-I', '-B', '-c', script, KITS, JSON.stringify(kit), JSON.stringify(slots)], { encoding: 'utf8' })) as VoxelKit;
}

const KIT = { voxelKitId: 'lamp', name: 'Lamp trim', version: 1, materialType: 'stone', materials: [12], jitter: 1 };

describe("the kit template's record writer", () => {
  it('writes kit format 2 with the material a kit names, a record the engine takes as it is', () => {
    const r = written({ ...KIT, material: 'lamp-trim' });
    expect([r.kitFormat, r.material]).toEqual([2, 'lamp-trim']);
    expect(voxelKitFormatOf(r)).toBe(2);
    const errors: unknown[] = [];
    validateVoxelKit(r, '/kit', errors as never);
    expect(errors).toEqual([]);
    expect(canonicalVoxelKit(r)).toEqual(r);
  });

  it('writes kit format 1 without one', () => {
    const r = written(KIT);
    expect(r.kitFormat).toBe(1);
    expect('material' in r).toBe(false);
    const errors: unknown[] = [];
    validateVoxelKit(r, '/kit', errors as never);
    expect(errors).toEqual([]);
  });
});
