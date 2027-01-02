/**
 * Kit pieces tinted by their cell's voxel material, as the faces beside them are: a piece's colour times its cell
 * material's colour as the voxel surface's table holds it (block 0, linear), read by the copy's cell material id (its
 * rider, voxel-trim-u.ts). A material instance of another colour (a burnt one) then darkens its edge pieces with its
 * faces; a kit whose material's colour is white looks as before.
 *
 * The table is a world's surface's and the piece materials are the page's kit meshes' (shared by every world), so a
 * surface keeps one tinted copy of each piece material it was asked for: the copy reads its own table, no texture
 * unit (the table is a storage buffer), and its colour is the original's colour node times the tint.
 *
 * The copies also end the pieces by distance: pieces are drawn only on level-0 chunks, and a chunk leaving level 0
 * would take its pieces in one step, so the copy dithers them out across the ground over the last band of the
 * world's pieces' end and draws none past it ({@link VoxelPieceTint.setEnd}; the shared dither, two uniforms of the
 * surface, no texture). Shadows keep the pieces whole: the static shadow maps are cached for every view, so a
 * camera's distance must not shape them.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { endBandGone } from '@thirdlight/shared';

import { andMask, ditherKeep } from './dither-fade';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { WHOLE_SHADOW } from './shadow-source';
import { markFixedNodes, type FixedNodesTracker } from './static-draws';
import { pieceMaterialOf } from './voxel-trim-u';

const TSL: N = TSLTyped;
const { cameraPosition, int, materialColor, positionWorld, select, uniform, vec3 } = TSL;

/** The pieces' end while no world's is known: far past any ring, so nothing thins. */
export const NO_PIECES_END_M = 1e9;

/** A surface's tinted copies of piece materials. */
export class VoxelPieceTint {
  private readonly made = new Map<THREE.Material, THREE.Material>();
  /** Where the pieces end (metres from the eye across the ground) and the share of it they thin over. */
  private readonly endM: N = uniform(NO_PIECES_END_M);
  private readonly share: N = uniform(0);
  private readonly keep: N = ditherKeep(piecesGone(this.endM, this.share));
  /** Tinted colours by the colour node tinted: materials that share their nodes share their copies' too, and so a program. */
  private readonly colours = new Map<N, N>();
  private version = 0;
  private readonly fixedTracker: FixedNodesTracker;

  /** `colour`: material `m`'s (an int node) linear colour in the surface's table. */
  constructor(
    private readonly colour: (m: N) => N,
    private readonly tableVersion: () => number = () => 0,
    private readonly tableBufferVersion: () => number = tableVersion,
  ) {
    const check = (object: THREE.Object3D, state: unknown[], tableVer: number): boolean => {
      const v0 = this.version;
      const v2 = object.userData[DECAL_LAYERS_KEY];
      if (state.length === 3 && state[0] === v0 && state[1] === tableVer && state[2] === v2) return false;
      state[0] = v0;
      state[1] = tableVer;
      state[2] = v2;
      state.length = 3;
      return true;
    };
    this.fixedTracker = {
      changed: (object, state) => check(object, state, this.tableVersion()),
      keptChanged: (object, state) => check(object, state, this.tableBufferVersion()),
    };
  }

  /** The pieces end at `endM` from the eye, thinning over its last `share` (the world's resolved pieces' end and band). */
  setEnd(endM: number, share: number): void {
    if (this.endM.value === endM && this.share.value === share) return;
    this.endM.value = endM;
    this.share.value = share;
    this.version += 1;
  }

  /** The end and band share as set (diagnostics, tests). */
  get end(): { readonly endM: number; readonly share: number } {
    return { endM: this.endM.value as number, share: this.share.value as number };
  }

  /** The copy of piece material `m` tinted by its copies' cell materials (made once; a material that is not a node material as it is). */
  of(m: THREE.Material): THREE.Material {
    let t = this.made.get(m);
    if (t === undefined) {
      t = this.tinted(m);
      if (t !== m) markFixedNodes(t, this.fixedTracker);
      this.made.set(m, t);
    }
    return t;
  }

  private tinted(m: THREE.Material): THREE.Material {
    const own = m as THREE.NodeMaterial;
    if (own.isNodeMaterial !== true) return m;
    const t = own.clone();
    // A shadow pass draws with its own mask: the material's own (or none), never the eye's distance.
    const shadow = t as { maskNode?: N; maskShadowNode?: N };
    if (shadow.maskShadowNode === null || shadow.maskShadowNode === undefined) shadow.maskShadowNode = shadow.maskNode ?? WHOLE_SHADOW;
    andMask(t, this.keep);
    const base = (own.colorNode as N | null) ?? materialColor;
    let colour = this.colours.get(base);
    if (colour === undefined) {
      const id = pieceMaterialOf();
      // Material 0 (no cell material: a geometry drawn without copies) keeps the piece's own colour.
      colour = base.mul(select(id.greaterThan(0.5), this.colour(int(id)), vec3(1)));
      this.colours.set(base, colour);
    }
    t.colorNode = colour;
    t.name = `${own.name === '' ? 'kit piece' : own.name} (cell tint)`;
    return t;
  }

  /** Copies made (diagnostics, tests). */
  get count(): number {
    return this.made.size;
  }

  dispose(): void {
    for (const [m, t] of this.made) if (t !== m) t.dispose();
    this.made.clear();
    this.colours.clear();
  }
}

/** The share of a piece gone at the pixel: its distance from the eye across the ground against the end's band. */
export function piecesGone(endM: N, share: N): N {
  const across = positionWorld.xz.sub(cameraPosition.xz).length();
  return endBandGone(TSL_SCALAR_OPS, across, endM, share);
}
