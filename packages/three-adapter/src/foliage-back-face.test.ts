/**
 * A two-sided plant seen from behind is shaded as from its front: the program three builds for a foliage material
 * (WGSL, no GPU) shades both faces with the model's normal, with or without a normal map, where a plain two-sided
 * material turns it round on a back face. Read from the program's own lines: which of them change sign with the
 * face drawn (`front_facing`).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { fragmentWgslOf, litScene, wgslRenderer } from './test-wgsl';

/** A WGSL name (or a member chain), not a call or a type. */
const NAME = /[A-Za-z_][A-Za-z0-9_]*/g;
/** three's face direction written inline: 1 on a front face, -1 on a back face. */
const FACE = /\(\s*\(\s*f32\(\s*isFront\s*\)\s*\*\s*2\.0\s*\)\s*-\s*1\.0\s*\)/g;

/**
 * Whether each value the fragment stage assigns turns round with the face (-1) or not (1), for the products the
 * normal is made of: a value's sign is the product of the signs of the values it reads and of the face direction
 * each time it is read; a matrix's is its columns' (which must agree). Names never assigned (uniforms, built-ins,
 * the geometry's interpolated normal) do not turn.
 */
function faceSigns(wgsl: string): Map<string, number> {
  const signs = new Map<string, number>();
  for (const line of wgsl.split('\n')) {
    const m = /^\s*(?:let\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*);\s*$/.exec(line);
    if (m === null) continue;
    const expr = m[2]!;
    const matrix = /^mat3x3<f32>\(\s*([^,]+),\s*([^,]+),\s*([^)]+)\)$/.exec(expr);
    const of = (e: string): number => {
      let s = (e.match(FACE) ?? []).length % 2 === 0 ? 1 : -1;
      for (const n of e.replace(FACE, '').match(NAME) ?? []) s *= signs.get(n) ?? 1;
      return s;
    };
    if (matrix !== null) {
      const cols = [matrix[1]!, matrix[2]!, matrix[3]!].map(of);
      expect(new Set(cols).size, `${m[1]}'s columns turn alike`).toBe(1);
      signs.set(m[1]!, cols[0]!);
    } else signs.set(m[1]!, of(expr));
  }
  return signs;
}

/** The shaded normal's sign with the face, for a plane drawn with project material `def` (the file's normal map with `mapped`). */
function shadedNormalSign(def: MaterialDefLike, mapped: boolean): number {
  const lib = createMaterialLibrary({ loadTexture: async () => null });
  lib.setMaterials([def]);
  const file = new THREE.MeshStandardMaterial();
  if (mapped) file.normalMap = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.8), file);
  lib.apply(mesh, { '*': def.materialId });
  expect((mesh.material as THREE.Material).side).toBe(THREE.DoubleSide);
  expect((mesh.material as THREE.MeshStandardMaterial).normalMap !== null).toBe(mapped);
  const scene = litScene();
  scene.add(mesh);
  const wgsl = fragmentWgslOf(wgslRenderer(), scene, mesh);
  lib.dispose();
  // The program does read the face it draws.
  expect(wgsl).toMatch(/front_facing/);
  const sign = faceSigns(wgsl).get('normalView');
  expect(sign, 'the program shades with normalView').toBeDefined();
  return sign!;
}

const FOLIAGE: MaterialDefLike = { materialId: 'grass', name: 'grass', shader: 'foliage', params: {}, textures: {} } as unknown as MaterialDefLike;
const PLAIN: MaterialDefLike = { materialId: 'card', name: 'card', shader: 'kit', params: { doubleSided: true }, textures: {} } as unknown as MaterialDefLike;

describe('a plant\'s back face', () => {
  it('is shaded with the model\'s normal, as its front is (foliage, with and without a normal map)', () => {
    expect(shadedNormalSign(FOLIAGE, false)).toBe(1);
    expect(shadedNormalSign(FOLIAGE, true)).toBe(1);
  });

  it('where another two-sided material turns its normal round (three\'s own rule, which the foliage undoes)', () => {
    expect(shadedNormalSign(PLAIN, false)).toBe(-1);
  });
});
