/**
 * The far bricks' atlas as the shaders read it: one set of texture nodes
 * (the distances, the baked samples and the two page stores) that every far
 * program shares, following the atlas when a growth or a trim replaces a
 * texture, and the reads a hit is shaded from: the stored field, its
 * gradient (the surface's normal) and the baked colour and occlusion. The
 * march reads the field; the shade reads the gradient and the colour, once
 * a pixel where the far pass shades from its visibility target
 * (voxel-far-visibility.ts), once a fragment where the march shades itself.
 * A fine brick (levels 0–1, built on the GPU) keeps each sample's look word
 * where a coarse one keeps its baked colour (red the low byte, green the
 * high, alpha the occlusion as for every brick): {@link fineLooks} reads
 * the words round a hit unfiltered. A coarse brick's glow is a third store
 * beside them: each sample's glow over its colour, so a hit's glow is its
 * filtered colour times that filtered ratio (`farBakedGlowAt`).
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { DISTANCE_BRICK_BAND_VOXELS, DISTANCE_BRICK_CELLS, DISTANCE_BRICK_SIDE, FAR_BRICK_AO_FLOOR, FAR_BRICK_AO_OPEN, FAR_BRICK_GRADIENT_MIN, FAR_GLOW_COLOUR_FLOOR, FAR_GLOW_RATIO_MAX, FAR_BRICK_NORMAL_SPAN_CELLS, FAR_BRICK_SKIRT_SLOPE, FAR_BRICK_SOFT_COS_FULL, FAR_BRICK_SOFT_COS_NONE, FAR_BRICK_SOFT_SPAN_CELLS } from '@thirdlight/voxel';

import type { N } from './effects-tsl';
import { texelTexture3D } from './texel-texture-node';
import type { VoxelShaderGrids } from './voxel-grid-store';
import { addHeaviest, heaviestTwo } from './voxel-surface-sets';

const TSL: N = TSLTyped;
const { abs, clamp, dot, float, floor, ivec3, length, max, min, mix, mod, normalize, round, select, sign, smoothstep, texture3D, uniform, vec3, vec4 } = TSL;

/**
 * Where a hit's brick is told to the shade (the visibility texel's first float): its node's page as a number (the
 * pages along x and y of the page store `dims`) times 64, plus the brick's place in the node (x + 4y + 16z). A float
 * holds it exactly below 2^24: a page store of up to 2^18 pages.
 */
export const FAR_PAGE_CELLS = 64;
/** The most pages a page store may hold while its hits are told by {@link FAR_PAGE_CELLS} in a float. */
export const FAR_PAGES_MAX = 2 ** 24 / FAR_PAGE_CELLS;

/** What of the atlas the texture nodes follow (voxel-far-bricks.ts `FarBrickAtlas`). */
export interface FarBrickStores {
  readonly distance: VoxelShaderGrids;
  readonly colours: VoxelShaderGrids;
  readonly glows: VoxelShaderGrids;
  readonly pages: VoxelShaderGrids;
  readonly pageBounds: VoxelShaderGrids;
  readonly lightPages: VoxelShaderGrids;
  readonly lights: VoxelShaderGrids;
}

/** The atlas's texture nodes and the reads of a brick at a point (brick cells, 0–8 an axis inside it). */
export class FarBrickTextures {
  readonly distance: N;
  /** The baked samples: linear colour and occlusion, filtered so one read is the eight samples' blend. */
  readonly colours: N;
  /** The baked samples' glow over their colour, filtered as the colours are. */
  readonly glows: N;
  readonly pages: N;
  readonly pageBounds: N;
  /** The nodes' light pages and the baked light's samples (voxel-far-baked-light.ts), filtered. */
  readonly lightPages: N;
  readonly lights: N;
  private readonly invLightSide = uniform(new THREE.Vector3(1, 1, 1));
  /** The baked samples unfiltered: a fine brick's look words. */
  readonly looks: N;
  private readonly invSide = uniform(new THREE.Vector3(1, 1, 1));
  /** The page store's pages along each axis (a page is a node's brick table, `pageSide` texels a side). */
  readonly pageDims = uniform(new THREE.Vector3(1, 1, 1));
  /** Monotonic counter bumped whenever any atlas texture reference is replaced. */
  version = 0;
  private readonly pageSide: number;

  constructor(stores: FarBrickStores) {
    this.distance = texture3D(stores.distance.texture);
    this.colours = texture3D(stores.colours.texture);
    this.glows = texture3D(stores.glows.texture);
    this.looks = texelTexture3D(stores.colours.texture);
    this.pages = texelTexture3D(stores.pages.texture);
    this.pageBounds = texelTexture3D(stores.pageBounds.texture);
    this.lightPages = texelTexture3D(stores.lightPages.texture);
    this.lights = texture3D(stores.lights.texture);
    this.pageSide = stores.pages.layout.side;
    this.sides(stores.distance.texture);
    this.pageSizes(stores.pages.texture);
    stores.distance.onTexture = (tex) => {
      (this.distance as unknown as { value: THREE.Texture }).value = tex;
      this.sides(tex);
      this.version += 1;
    };
    stores.colours.onTexture = (tex) => {
      (this.colours as unknown as { value: THREE.Texture }).value = tex;
      (this.looks as unknown as { value: THREE.Texture }).value = tex;
      this.version += 1;
    };
    stores.glows.onTexture = (tex) => {
      (this.glows as unknown as { value: THREE.Texture }).value = tex;
      this.version += 1;
    };
    stores.pages.onTexture = (tex) => {
      (this.pages as unknown as { value: THREE.Texture }).value = tex;
      this.pageSizes(tex);
      this.version += 1;
    };
    stores.lightPages.onTexture = (tex) => {
      (this.lightPages as unknown as { value: THREE.Texture }).value = tex;
      this.version += 1;
    };
    stores.lights.onTexture = (tex) => {
      (this.lights as unknown as { value: THREE.Texture }).value = tex;
      (this.invLightSide.value as THREE.Vector3).set(1 / tex.image.width, 1 / tex.image.height, 1 / tex.image.depth);
      this.version += 1;
    };
    stores.pageBounds.onTexture = (tex) => {
      (this.pageBounds as unknown as { value: THREE.Texture }).value = tex;
      this.version += 1;
    };
  }

  private pageSizes(tex: THREE.Data3DTexture): void {
    const s = this.pageSide;
    const d = [tex.image.width / s, tex.image.height / s, tex.image.depth / s];
    if (d[0]! * d[1]! * d[2]! > FAR_PAGES_MAX) throw new Error(`far brick pages: ${d.join(' × ')} pages, more than a hit can name`);
    (this.pageDims.value as THREE.Vector3).set(d[0]!, d[1]!, d[2]!);
  }

  /** A hit's brick as the visibility texel names it ({@link FAR_PAGE_CELLS}): its node's page origin (texels) and its place in the node. */
  hitBrick(page: N, cell: N): N {
    const s = this.pageSide;
    const at = page.div(s);
    return at.x.add(this.pageDims.x.mul(at.y.add(this.pageDims.y.mul(at.z)))).mul(FAR_PAGE_CELLS).add(cell.x.add(cell.y.mul(4)).add(cell.z.mul(16)));
  }

  /** {@link hitBrick} back to its page origin (texels) and its place in the node. */
  hitBrickOf(code: N): { page: N; cell: N } {
    const c = mod(code, FAR_PAGE_CELLS);
    const lin = floor(code.div(FAR_PAGE_CELLS).add(0.5 / FAR_PAGE_CELLS)).toVar();
    const dx = this.pageDims.x;
    const dxy = this.pageDims.x.mul(this.pageDims.y);
    const z = floor(lin.add(0.5).div(dxy)).toVar();
    const rest = lin.sub(z.mul(dxy)).toVar();
    const y = floor(rest.add(0.5).div(dx)).toVar();
    const x = rest.sub(y.mul(dx));
    return { page: vec3(x, y, z).mul(this.pageSide), cell: vec3(mod(c, 4), mod(floor(c.div(4)), 4), floor(c.div(16))) };
  }

  /** The page entry of a node's brick (its region in bricks in rgb, stored when a > ½). */
  pageEntry(page: N, cell: N): N {
    const at = page.add(cell);
    return this.pages.load(ivec3(round(at.x), round(at.y), round(at.z)));
  }

  /**
   * The baked light at a hit (brick cells) of the brick at `cell` of the node whose page is `page`: what surrounds it
   * gives (irradiance as shares of the bake's `max`, in `rgb`) and the share of the sun it sees (`a`); `held` 0 where
   * no light was baked for the brick. As `farLightPlace`: the brick's own light, or its part of a coarser brick's.
   */
  bakedLight(page: N, cell: N, p: N): { light: N; held: N } {
    const at = page.add(cell);
    const e = this.lightPages.load(ivec3(round(at.x), round(at.y), round(at.z))).toVar();
    const code = round(e.a.mul(255)).toVar();
    const s = select(code.lessThan(1.5), float(1), select(code.lessThan(9.5), float(2), float(4))).toVar();
    const c = select(code.lessThan(1.5), float(0), code.sub(select(code.lessThan(9.5), float(2), float(10)))).toVar();
    const corner = vec3(mod(c, s), mod(floor(c.div(s)), s), floor(c.div(s.mul(s))));
    const q = corner.mul(DISTANCE_BRICK_CELLS).add(inBrick(p)).div(s);
    const v = this.lights.sample(round(e.rgb.mul(255)).mul(DISTANCE_BRICK_SIDE).add(q).add(0.5).mul(this.invLightSide)).level(float(0)).toVar();
    const v2 = v.rgb.mul(v.rgb);
    return { light: vec4(v2.mul(v2), v.a), held: select(code.lessThan(0.5), float(0), float(1)) };
  }

  /** A hit's brick (the visibility texel's first float) to its atlas region in bricks, and whether its page holds one. */
  hitRegion(code: N): { region: N; held: N } {
    const { page, cell } = this.hitBrickOf(code);
    const entry = this.pageEntry(page, cell).toVar();
    return { region: round(entry.rgb.mul(255)), held: entry.a.greaterThan(0.5) };
  }

  /** A brick's atlas region (texels) from its page entry. */
  regionOfEntry(entry: N): N {
    return round(entry.rgb.mul(255)).mul(DISTANCE_BRICK_SIDE);
  }

  private sides(tex: THREE.Data3DTexture): void {
    (this.invSide.value as THREE.Vector3).set(1 / tex.image.width, 1 / tex.image.height, 1 / tex.image.depth);
  }

  /** The stored distance (cells) at a point inside a brick at atlas region `region` (texels): one filtered read, the trilinear sample. */
  sampled(region: N, q: N): N {
    return this.distance.sample(region.add(q).add(0.5).mul(this.invSide)).level(float(0)).r.mul(2).sub(1).mul(DISTANCE_BRICK_BAND_VOXELS);
  }

  /** The field at a point of a brick (cells): its sample, and past the box its skirt (as `farBrickField`). */
  field(region: N, p: N): N {
    const q = inBrick(p);
    return this.sampled(region, q).add(length(p.sub(q)).mul(FAR_BRICK_SKIRT_SLOPE));
  }

  /**
   * The surface's normal at a hit (brick cells): the samples' gradient read inside the brick only (a skirt is shaded as
   * the surface it hangs from, as a far mesh's skirt takes its edge's normal), one-sided where the brick's side cuts the
   * step; where there is no gradient (deep under the surface, the samples clamped to the band) the face the ray
   * entered by (`facing`, a unit axis vector).
   */
  normal(region: N, p: N, facing: N): N {
    const axis = (e: N): N => {
      const a = inBrick(p.add(e));
      const b = inBrick(p.sub(e));
      return this.sampled(region, a).sub(this.sampled(region, b)).div(max(length(a.sub(b)), float(1e-3)));
    };
    const h = FAR_BRICK_NORMAL_SPAN_CELLS;
    const g = vec3(axis(vec3(h, 0, 0)), axis(vec3(0, h, 0)), axis(vec3(0, 0, h))).toVar();
    return select(length(g).greaterThan(FAR_BRICK_GRADIENT_MIN), normalize(g), facing);
  }

  /**
   * The shading normal at a hit of the brick at `cell` of the node whose page is `page` (as `farSoftNormal`, voxel
   * far-bricks-soft.ts): the samples' gradient over {@link FAR_BRICK_SOFT_SPAN_CELLS} either side, each tap past the
   * brick's face read from the node's neighbour there when it is stored (else held at the face), where it agrees with
   * the narrow {@link normal} within ground's noise; the narrow one at an edge.
   */
  softNormal(page: N, cell: N, region: N, p: N, facing: N): N {
    const C = DISTANCE_BRICK_CELLS;
    const h = FAR_BRICK_SOFT_SPAN_CELLS;
    const q = inBrick(p).toVar();
    const tap = (e: N, ea: N, d: number): { value: N; at: N } => {
      const t = dot(q, e).add(d);
      const step = select(t.lessThan(0), float(-1), select(t.greaterThan(C), float(1), float(0))).toVar();
      const n = cell.add(e.mul(step));
      const inNode = n.x.greaterThanEqual(0).and(n.y.greaterThanEqual(0)).and(n.z.greaterThanEqual(0)).and(n.x.lessThan(4)).and(n.y.lessThan(4)).and(n.z.lessThan(4));
      const entry = this.pageEntry(page, clamp(n, vec3(0), vec3(3))).toVar();
      const other = step.notEqual(0).and(inNode).and(entry.a.greaterThan(0.5)).toVar();
      const across = q.mul(ea).add(e.mul(t.sub(step.mul(C))));
      const held = q.mul(ea).add(e.mul(clamp(t, 0, C)));
      const value = this.sampled(select(other, this.regionOfEntry(entry), region), select(other, across, held));
      return { value, at: select(other, t, clamp(t, 0, C)) };
    };
    const axis = (e: N, ea: N): N => {
      const hi = tap(e, ea, h);
      const lo = tap(e, ea, -h);
      return hi.value.sub(lo.value).div(max(hi.at.sub(lo.at), float(1e-3)));
    };
    const soft = normalize(vec3(axis(vec3(1, 0, 0), vec3(0, 1, 1)), axis(vec3(0, 1, 0), vec3(1, 0, 1)), axis(vec3(0, 0, 1), vec3(1, 1, 0)))).toVar();
    const narrow = this.normal(region, p, facing).toVar();
    const w = smoothstep(FAR_BRICK_SOFT_COS_NONE, FAR_BRICK_SOFT_COS_FULL, dot(narrow, soft));
    return normalize(mix(narrow, soft, w)).toVar();
  }

  /** One filtered read at a hit: the eight samples' colours and occlusions blended by its weights, the occlusion applied. */
  colour(region: N, p: N): N {
    const c = this.colours.sample(region.add(inBrick(p)).add(0.5).mul(this.invSide)).level(float(0));
    return c.rgb.mul(openOcclusion(c.a));
  }

  /** The occlusion's darkening at a hit (one filtered read of the baked samples' alpha: every brick keeps it there). */
  occlusion(region: N, p: N): N {
    const a = this.colours.sample(region.add(inBrick(p)).add(0.5).mul(this.invSide)).level(float(0)).a;
    return openOcclusion(a);
  }

  /**
   * A fine brick's look round a hit: the two heaviest of its eight samples' words by the hit's trilinear weights (as
   * a filtered read blends them) and the second's share. Loads only (no filtering, no derivative): it may lie in a
   * branch that varies per pixel.
   */
  fineLooks(region: N, p: N): { a: N; b: N; share: N } {
    const q = inBrick(p);
    const i0 = min(floor(q), vec3(DISTANCE_BRICK_CELLS - 1)).toVar();
    const f = q.sub(i0).toVar();
    const top = heaviestTwo();
    for (let k = 0; k < 8; k++) {
      const d = vec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
      const at = region.add(i0).add(d);
      const t = this.looks.load(ivec3(at)).toVar();
      const word = round(t.r.mul(255)).add(round(t.g.mul(255)).mul(256));
      const w = (k & 1 ? f.x : f.x.oneMinus()).mul((k >> 1) & 1 ? f.y : f.y.oneMinus()).mul((k >> 2) & 1 ? f.z : f.z.oneMinus()).add(1e-6);
      addHeaviest(top, word, w);
    }
    return { a: top.m1, b: select(top.m2.lessThan(0), top.m1, top.m2), share: top.v2.div(max(top.v1.add(top.v2), 1e-6)) };
  }

  /** A coarse hit's glow (linear radiance, unlit): its filtered colour (grey added under the bake's floor, `farGlowColour`, so a black glowing surface still glows), unoccluded, times its filtered glow ratio. */
  glow(region: N, p: N, colour?: N): N {
    const at = region.add(inBrick(p)).add(0.5).mul(this.invSide);
    const c = colour ?? this.colours.sample(at).level(float(0)).rgb;
    const g = this.glows.sample(at).level(float(0)).r;
    const lift = max(float(FAR_GLOW_COLOUR_FLOOR).sub(c.r.add(c.g).add(c.b)), float(0)).div(3);
    return c.add(vec3(lift)).mul(g.mul(g).mul(FAR_GLOW_RATIO_MAX));
  }

  /**
   * A hit's normal, colour and glow (and the colour unoccluded, `open`): as {@link softNormal}, {@link colour} and {@link glow}, or, for a ray that started
   * inside the solid and never left it (`inside`), the ground's look seen from above (its baked colour, unoccluded,
   * facing up), so a view from under a coarse stand-in's surface reads as ground rather than as its cells' sides.
   */
  shade(region: N, p: N, facing: N, inside: N, page: N, cell: N): { normal: N; colour: N; glow: N; open: N } {
    // One read for both colours (a node used twice would be read twice).
    const c = this.colours.sample(region.add(inBrick(p)).add(0.5).mul(this.invSide)).level(float(0)).toVar();
    return {
      normal: select(inside, vec3(0, 1, 0), this.softNormal(page, cell, region, p, facing)),
      colour: select(inside, c.rgb, c.rgb.mul(openOcclusion(c.a))),
      glow: this.glow(region, p, c.rgb),
      open: c.rgb,
    };
  }
}

/** A baked occlusion read (0 … 1) as the shade darkens by it: open above `FAR_BRICK_AO_OPEN` (voxel `farOpenOcclusion`), down to the floor. */
function openOcclusion(a: N): N {
  return mix(float(FAR_BRICK_AO_FLOOR), float(1), min(float(1), a.div(FAR_BRICK_AO_OPEN)));
}

/** The face code a hit carries when it is drawn as the ground's look from above ({@link FarBrickTextures.shade}). */
export const INSIDE_FACE_CODE = 7;

/** A point clamped into a brick's samples (cells). */
export function inBrick(p: N): N {
  return clamp(p, vec3(0), vec3(DISTANCE_BRICK_CELLS));
}

/** The face a ray entered a box by (from the per-axis entry distances `near`), as the unit normal facing the ray. */
export function entryFace(near: N, dir: N): N {
  const entryX = near.x.greaterThanEqual(near.y).and(near.x.greaterThanEqual(near.z));
  const entryY = entryX.not().and(near.y.greaterThanEqual(near.z));
  const entryZ = entryX.not().and(entryY.not());
  return vec3(select(entryX, sign(dir.x).negate(), float(0)), select(entryY, sign(dir.y).negate(), float(0)), select(entryZ, sign(dir.z).negate(), float(0)));
}

/** {@link entryFace} as a code 1–6 (axis × 2 + 1, +1 more when the face looks along the axis's positive side). */
export function entryFaceCode(face: N): N {
  const axis = select(abs(face.x).greaterThan(0.5), float(0), select(abs(face.y).greaterThan(0.5), float(1), float(2)));
  const positive = select(face.x.add(face.y).add(face.z).greaterThan(0), float(1), float(0));
  return axis.mul(2).add(1).add(positive);
}

/** A face code ({@link entryFaceCode}) back to its unit normal. */
export function faceOfCode(code: N): N {
  const c = code.sub(1);
  const axis = c.div(2).floor();
  const s = c.sub(axis.mul(2)).mul(2).sub(1);
  return vec3(select(axis.equal(0), s, float(0)), select(axis.equal(1), s, float(0)), select(axis.equal(2), s, float(0)));
}
