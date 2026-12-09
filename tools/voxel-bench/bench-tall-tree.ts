/**
 * The bench's tall tree: a conifer about 20 m tall made by code, beside the Basic Kit's small tree (3.7 × 5.1 m), so
 * every far reading of the plant rings is taken on a realistic size too. A tapered trunk open at its foot, and a crown
 * of upright branch cards in tiers round it (cut out by a speckled mask whose opaque share is under half, so the
 * crown stamps as partly covered cells); three levels (`tree_LOD0..2`) and a `tree_COL` trunk under the crown. The
 * bark and the leaves are colours of the file's own; the leaves' mask is one small texture in the file.
 *
 * Engine-owned test data for pictures and measuring (planted by the bench forest), not a product feature and not art.
 */
import { joinMeshes, testModelGlb, type TestMaterial, type TestMesh } from './prop-stamp-models';

/** The tree's sizes (m) and its crown: the height, where the crown starts, its widest radius, the trunk's foot radius. */
export const TALL_TREE = Object.freeze({
  height: 20,
  crownBase: 4,
  crownRadius: 3,
  trunkRadius: 0.32,
  /** The share of the leaf mask's texels that are opaque (under half: the crown stamps as partly covered cells). */
  leafCover: 0.45,
  /**
   * The leaf mask's clear texels' alpha (of 255): under the cutoff (128), so the stamp and the near cards cut them out
   * as before, but enough that the mips' mean alpha (0.45 + 0.55 × 0.27 ≈ 0.6) stays over it: the crown keeps its
   * cards at a distance instead of thinning to bare trunks from about 60 m.
   */
  leafClearAlpha: 70,
  /** Each level: crown tiers, cards a tier, trunk sides and trunk rings. */
  levels: Object.freeze([
    Object.freeze({ tiers: 20, cards: 16, sides: 10, rings: 5 }),
    Object.freeze({ tiers: 8, cards: 8, sides: 6, rings: 2 }),
    Object.freeze({ tiers: 0, cards: 4, sides: 4, rings: 1 }),
  ]),
  /** Where the bench writes the file in a project. */
  folder: 'assets/bench-tall-tree',
  file: 'tall-tree.glb',
});

const BARK: TestMaterial = { name: 'bark', colour: [0.3, 0.2, 0.12] };
const LEAVES: TestMaterial = { name: 'leaves', colour: [0.14, 0.27, 0.12], mask: TALL_TREE.leafCover, pattern: 'speckle', opaque: [255, 255, 255], clear: [36, 70, 30], clearAlpha: TALL_TREE.leafClearAlpha };

/**
 * A trunk tapering from `r0` at the foot to a point at `top`: `sides` round, `rings` bands, no cap (its foot is in the
 * ground, its tip a point), so no face is hidden. Texture coordinates in metres round and up the bark.
 */
export function trunkMesh(r0: number, top: number, sides: number, rings: number): TestMesh {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let k = 0; k < rings; k++) {
    const y = (top * k) / rings;
    const r = r0 * (1 - k / rings);
    // One more column than sides: the seam's two copies carry their own u.
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      pos.push(r * Math.cos(a), y, r * Math.sin(a));
      uv.push((s / sides) * 2 * Math.PI * r0, y);
    }
  }
  const tip = pos.length / 3;
  pos.push(0, top, 0);
  uv.push(Math.PI * r0, top);
  const at = (k: number, s: number): number => k * (sides + 1) + s;
  for (let k = 0; k < rings; k++) for (let s = 0; s < sides; s++) {
    if (k === rings - 1) idx.push(at(k, s), tip, at(k, s + 1));
    else idx.push(at(k, s), at(k + 1, s), at(k + 1, s + 1), at(k, s), at(k + 1, s + 1), at(k, s + 1));
  }
  return { pos, idx, uv };
}

/** The crown's radius (m) at height `y`: widest at its base, to nothing at the top. */
const crownRadiusAt = (y: number): number => TALL_TREE.crownRadius * Math.max(0, 1 - (y - TALL_TREE.crownBase) / (TALL_TREE.height - TALL_TREE.crownBase));

/**
 * The crown as `tiers` tiers of `cards` upright branch cards each, every card a quad in a vertical plane through the
 * trunk, from the trunk out to the crown's radius there, drooping at its end; each tier turned by the golden angle.
 * Texture coordinates in metres along and up the card. No tiers: the farthest level's few crossed cones (`cards`
 * triangles through the axis, the crown's silhouette).
 */
export function crownMesh(tiers: number, cards: number): TestMesh {
  const T = TALL_TREE;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  if (tiers === 0) {
    for (let c = 0; c < cards; c++) {
      const a = (c / cards) * Math.PI;
      const [dx, dz] = [Math.cos(a), Math.sin(a)];
      const b = pos.length / 3;
      pos.push(-dx * T.crownRadius, T.crownBase, -dz * T.crownRadius, dx * T.crownRadius, T.crownBase, dz * T.crownRadius, 0, T.height, 0);
      uv.push(0, T.crownBase, 2 * T.crownRadius, T.crownBase, T.crownRadius, T.height);
      idx.push(b, b + 1, b + 2);
    }
    return { pos, idx, uv };
  }
  const span = (T.height - T.crownBase) / tiers;
  const golden = Math.PI * (3 - Math.sqrt(5));
  for (let t = 0; t < tiers; t++) {
    const y = T.crownBase + (t + 0.5) * span;
    const r = Math.max(0.4, crownRadiusAt(y - span / 2));
    const thick = span * 1.4;
    const droop = 0.25 * r;
    for (let c = 0; c < cards; c++) {
      const a = t * golden + (c / cards) * Math.PI * 2;
      const [dx, dz] = [Math.cos(a), Math.sin(a)];
      // From the bark out: no part of a card inside the trunk.
      const inner = T.trunkRadius * (1 - y / T.height);
      const b = pos.length / 3;
      pos.push(dx * inner, y - thick / 2, dz * inner, dx * inner, y + thick / 2, dz * inner, dx * r, y + thick / 2 - droop, dz * r, dx * r, y - thick / 2 - droop, dz * r);
      uv.push(inner, y - thick / 2, inner, y + thick / 2, r, y + thick / 2 - droop, r, y - thick / 2 - droop);
      idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    }
  }
  return { pos, idx, uv };
}

/** The collision trunk: a box as wide as the trunk's foot from the ground to the crown (the stamp's whole cells). */
function trunkCollider(): TestMesh {
  const r = TALL_TREE.trunkRadius * 0.8;
  const top = TALL_TREE.crownBase;
  const pos: number[] = [];
  for (let k = 0; k < 8; k++) pos.push(k & 1 ? r : -r, k & 2 ? top : 0, k & 4 ? r : -r);
  const quads = [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]];
  const idx: number[] = [];
  for (const [a, b, c, d] of quads) idx.push(a!, b!, c!, a!, c!, d!);
  return { pos, idx };
}

/** The level meshes: the trunk (bark) and the crown (leaves) of each level, level 0 first. */
export function tallTreeLevels(): { readonly trunk: TestMesh; readonly crown: TestMesh }[] {
  const T = TALL_TREE;
  return T.levels.map((l) => ({ trunk: trunkMesh(T.trunkRadius, T.height, l.sides, l.rings), crown: crownMesh(l.tiers, l.cards) }));
}

/** The tall tree's file: `tree_LOD0..2` (bark and leaves each), `tree_COL`. */
export function tallTreeGlb(): Uint8Array {
  const levels = tallTreeLevels();
  return testModelGlb([
    ...levels.map((l, i) => ({ name: `tree_LOD${i}`, mesh: l.trunk, material: 0, more: [{ mesh: l.crown, material: 1 }] })),
    { name: 'tree_COL', mesh: trunkCollider() },
  ], [BARK, LEAVES]);
}

/** Triangles each level draws (trunk and crown), level 0 first. */
export function tallTreeTriangles(): number[] {
  return tallTreeLevels().map((l) => (joinMeshes(l.trunk, l.crown).idx.length / 3));
}
