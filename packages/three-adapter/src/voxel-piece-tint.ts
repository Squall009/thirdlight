/**
 * Kit pieces tinted by their cell's voxel material, as the faces beside them are: a piece's colour times its cell
 * material's colour as the voxel surface's table holds it (block 0, linear), read by the copy's cell material id (its
 * rider, voxel-trim-u.ts). A material instance of another colour (a burnt one) then darkens its edge pieces with its
 * faces; a kit whose material's colour is white looks as before.
 *
 * The table is a world's surface's and the piece materials are the page's kit meshes' (shared by every world), so a
 * surface keeps one tinted copy of each piece material it was asked for: the copy reads its own table, no texture
 * unit (the table is a storage buffer), and its colour is the original's colour node times the tint.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { pieceMaterialOf } from './voxel-trim-u';

const TSL: N = TSLTyped;
const { int, materialColor, select, vec3 } = TSL;

/** A surface's tinted copies of piece materials. */
export class VoxelPieceTint {
  private readonly made = new Map<THREE.Material, THREE.Material>();

  /** `colour`: material `m`'s (an int node) linear colour in the surface's table. */
  constructor(private readonly colour: (m: N) => N) {}

  /** The copy of piece material `m` tinted by its copies' cell materials (made once; a material that is not a node material as it is). */
  of(m: THREE.Material): THREE.Material {
    let t = this.made.get(m);
    if (t === undefined) {
      t = tinted(m, this.colour);
      this.made.set(m, t);
    }
    return t;
  }

  /** Copies made (diagnostics, tests). */
  get count(): number {
    return this.made.size;
  }

  dispose(): void {
    for (const [m, t] of this.made) if (t !== m) t.dispose();
    this.made.clear();
  }
}

function tinted(m: THREE.Material, colour: (m: N) => N): THREE.Material {
  const own = m as THREE.NodeMaterial;
  if (own.isNodeMaterial !== true) return m;
  const t = own.clone();
  const id = pieceMaterialOf();
  // Material 0 (no cell material: a geometry drawn without copies) keeps the piece's own colour.
  const tint = select(id.greaterThan(0.5), colour(int(id)), vec3(1));
  t.colorNode = ((own.colorNode as N | null) ?? materialColor).mul(tint);
  t.name = `${own.name === '' ? 'kit piece' : own.name} (cell tint)`;
  return t;
}
