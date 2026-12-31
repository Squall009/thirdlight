/**
 * A voxel surface material's texture set as the surface shader reads it
 * (`voxel-surface.ts`): the layer for the face, each map read on the
 * material's projection, the normal map turned into the surface by that
 * projection's frame. Kept apart from the shader's blend so each stays a
 * readable unit.
 */
import * as TSLTyped from 'three/tsl';

import { VOXEL_MATERIAL_LIMITS, VOXEL_ORM_ABSENT, type VoxelTextureMap } from '@thirdlight/project-model';

import { pageFlagOn } from '@thirdlight/shared';
import type { N } from './effects-tsl';
import { pageSearch } from './renderer-factory';
import { VOXEL_QUARTER_LEVELS } from './voxel-material-levels';
import { footprintSquare, gridFrame, gridStep, tileUv, widening, type ProjectionOps } from './voxel-surface-projection';

const TSL: N = TSLTyped;
const { If, abs, exp2, float, floor, int, max, mix, mod, select, sqrt, step, texture, vec2, vec3, vec4 } = TSL;

/** A material pool array the surface binds: a map's full slots, or `quarter`, the albedo's quarter-edge slots. */
export type VoxelArrayId = VoxelTextureMap | 'quarter';

/** Every array the surface binds: the three maps' full slots, then the quarter albedo. */
export const VOXEL_ARRAY_IDS: readonly VoxelArrayId[] = Object.freeze(['albedo', 'normal', 'orm', 'quarter']);

/** The smallest tile a material record may name (metres): the table's tiles are read no smaller. */
const MIN_TILE_METRES = VOXEL_MATERIAL_LIMITS.tileMetresMin;

/** Above this upward share of its normal a construction face draws its floor set (below its negative, the ceiling set). */
const LEVEL_FACE_NORMAL_Y = 0.95;

/**
 * The neutral texels of the maps (RGBA bytes) a program samples before its arrays arrive, and a layerless material
 * reads: white albedo at height 1 (the surface: no relief, no crevice), a flat normal, the voxel ORM's absent value
 * (AO 1, roughness 0.8, no metal, the glow mask 1: glows whole).
 */
export const NEUTRAL_TEXELS = { albedo: [255, 255, 255, 255], normal: [128, 128, 255, 255], orm: VOXEL_ORM_ABSENT.map((v) => Math.round(v * 255)) as [number, number, number, number] } as const;

/** The projection's scalar operations on shader nodes. */
export const NODE_OPS: ProjectionOps<N, N> = {
  num: (v) => float(v),
  add: (a, b) => a.add(b),
  sub: (a, b) => a.sub(b),
  mul: (a, b) => a.mul(b),
  div: (a, b) => a.div(b),
  abs: (a) => abs(a),
  max: (a, b) => max(a, b),
  sqrt: (a) => sqrt(a),
  less: (a, b) => a.lessThan(b),
  pick: (c, a, b) => select(c, a, b),
  hold: (a) => a.toVar(),
};

/** What the read needs of the surface: the four arrays' nodes, its table read and the material id's bits. */
export interface TextureSetSource {
  readonly maps: Readonly<Record<VoxelArrayId, N>>;
  /**
   * The table texel of a material id in a block (0 look, 1 tiles, 3 albedo layers, {@link NORMAL_LAYER_BLOCK} and
   * {@link ORM_LAYER_BLOCK} the other maps' layers, {@link MEAN_BLOCK} on the albedos' means by side). An id past the
   * block's rows reads the next block's same entry (a side's mean: id + side · the table's rows).
   */
  look(id: N, block: number): N;
  /** Texels along a slot's side at level 0 (the arrays' edge): a read's level is measured in them. */
  readonly edge?: N;
  readonly matMask: number;
  /** The band test texture (on: construction draws its flat colour under the bands, as in the pattern program). */
  readonly bands?: N | null;
}

/** Where the pixel is: its unit normal, the direction a built material is laid by there (`gridNormal`), world metres from the phase, the grid's (U, V) in metres, the triplanar weights. */
export interface TextureSetPoint {
  readonly n: N;
  readonly gn: N;
  readonly p: N;
  /** How far `p` moves to the next pixel across and to the next one up: the fragment's (a read without it says its mip level). */
  readonly dp?: readonly [N, N];
  readonly gu: N;
  readonly gv: N;
  readonly bn: N;
  /**
   * How far past the near distance the point lies: 0 within it, 1 at its end (the hysteresis times it, voxel-material-levels.ts)
   * and beyond, where the full class is read no more (absent: 0).
   */
  readonly fade?: N;
}

/** Where a material's set is read at a point: its layer for the face, the projection's UVs and weights. */
interface SetProjection {
  readonly l: N;
  /** Its table texels of tiles and layers (their a: the r and b of its glow). */
  readonly tiles: N;
  readonly ls: N;
  readonly built: N;
  readonly onBuilt: N;
  /** By array, the slot it reads (the full albedo's `has`: whether the set holds the full class). */
  readonly has: N;
  readonly slots: { readonly albedo: SlotRead; readonly normal: SlotRead; readonly orm: SlotRead; readonly quarter: SlotRead };
  /** The side's albedo mean (linear rgb; white: none known), and its ORM mean (the absent ORM: none known). */
  readonly mean: N;
  readonly ormMean: N;
  readonly gt: N;
  /** The directions U and V run in on the build grid's projection (`gridFrame`). */
  readonly frame: { readonly u: readonly [N, N, N]; readonly v: readonly [N, N, N] };
  /**
   * Reads an array on the projection's three UVs from its slot (`level`: an explicit mip level of the full class's
   * slots; absent: the implicit one), never finer than the slot holds; `shift`: levels the array's slots sit below the
   * full class's (the quarter albedo's); `unread`: what stands for a read that weighs nothing and is not made.
   */
  read(map: N, slot: SlotRead, level?: N, shift?: number, unread?: N): [N, N, N];
  /** The three reads weighted by the projection (construction: the first alone; terrain: triplanar). */
  weighted(r: [N, N, N]): N;
  /** One read a map (`axis`): the largest axis as a one-hot vector (its triplanar weights); null: triplanar. */
  readonly axis: N | null;
}

/**
 * How many projections a material's set is read on: `blend`, a construction material on the grid and a terrain one
 * triplanar (three reads a map, weighted); `axis`, one read a map: the grid on construction (the same pixels as
 * `blend`), and on terrain only the projection of the normal's largest axis (no triplanar blend at the axes' seams).
 * Chosen per draw (`VoxelSurface.materialFor`), never per pixel.
 */
export type SetProjectionMode = 'blend' | 'axis';

/**
 * What a material's texture layer adds in the table when its albedo holds no height (a KTX2 with no alpha): a
 * quarter, which the layer's rounding drops, so the read layer is the same and the shader reads mid height for it.
 */
export const VOXEL_LAYER_NO_HEIGHT = 0.25;
/** The height an albedo with none reads (the middle of its height depth). */
export const VOXEL_MID_HEIGHT = 0.5;

/**
 * A layer value of the table: a slot of the map's pool array plus this times the slot's detail limit (the finest mip
 * level it holds: a read is never finer), an albedo's plus {@link VOXEL_LAYER_NO_HEIGHT}; below zero: no slot (an
 * albedo then draws its colour times its mean, a normal map flat, an ORM neutral). Above any device's array layers.
 */
export const VOXEL_SLOT_STRIDE = 1024;
/**
 * The table's blocks of the normal and ORM maps' layer values (wall, floor, ceiling in r, g, b), after the gas block;
 * the normal's a holds the voxel id its broken faces show (0: its own).
 */
export const NORMAL_LAYER_BLOCK = 5;
export const ORM_LAYER_BLOCK = 6;
/** The first of the table's three blocks of the albedos' mean colours (linear rgb; the wall's, then the floor's, the ceiling's). */
export const MEAN_BLOCK = 7;
/** The table's block of each material's ground cover tint (its cover's mean colour in rgb; its share and reach in a: `voxel-cover-tint.ts`). */
export const COVER_TINT_BLOCK = MEAN_BLOCK + 3;

/** The table's block of each material's quarter albedo layer values (wall, floor, ceiling in r, g, b; −1 none), after the cover tints. */
export const QUARTER_LAYER_BLOCK = COVER_TINT_BLOCK + 1;
/** The first of the table's three blocks of the ORM means by side (AO, roughness, metalness, glow mask; the absent ORM where none). */
export const ORM_MEAN_BLOCK = QUARTER_LAYER_BLOCK + 1;
/** Blocks the table holds. */
export const TABLE_BLOCKS = ORM_MEAN_BLOCK + 3;

/** A layer value read apart: whether it names a slot, the slot, its detail limit, and (an albedo's) whether it holds no height. */
interface SlotRead {
  readonly has: N;
  readonly layer: N;
  readonly limit: N;
  readonly noHeight: N;
}

function slotRead(v: N): SlotRead {
  const r = floor(max(v, 0).add(0.5)).toVar();
  return { has: v.greaterThan(-0.5), layer: int(mod(r, VOXEL_SLOT_STRIDE)), limit: floor(r.div(VOXEL_SLOT_STRIDE)), noHeight: max(v, 0).sub(r).greaterThan(VOXEL_LAYER_NO_HEIGHT / 2) };
}

/**
 * A read's mip level from the material's tile (metres; the construction or the terrain one, as its projection): the
 * vertex stage and the far shade have no screen derivatives and say the level themselves. A level is allowed in a
 * branch that varies per pixel (no derivatives are taken).
 */
export type TileLevel = (tileMetres: N) => N;

/** Entries of one block of the table (material ids 0 … 4,095): a side's mean is `side` blocks' entries on. */
export const TABLE_BLOCK_ENTRIES = 4096;

/** Anisotropic filtering of the pool arrays (floors and walls are seen at grazing angles); the slot reads bound it. */
export const TEXTURE_ANISOTROPY = 4;

/** How far a read's UV moves to the next pixel across and to the next one up, and the share of a texture's side a sampler takes a pixel to cover there: what its level goes by. */
interface Footprint {
  readonly across: N;
  readonly above: N;
  readonly covers: N;
}

function footprint(across: N, above: N): Footprint {
  const square = footprintSquare(NODE_OPS, [across.x, across.y], [above.x, above.y], TEXTURE_ANISOTROPY);
  return { across, above, covers: sqrt(max(square, 1e-24)).toVar() };
}

/**
 * A read by its screen derivatives, never finer than `limit`: where the sampler would pick a finer level than the slot
 * holds, both derivatives are widened alike (their ratio, so the anisotropy, kept) until it picks that level. Any other
 * read, which is nearly every one (a slot is filled as far as its nearest surface is seen: voxel-material-sight.ts), goes
 * by its own derivatives and is a read of its own: ones that passed through the widening (even times one) once drew
 * specks of other colours at face edges and seams, white and blue on the town's roofs, black when the factor was picked
 * rather than the read (D1052; the steps were taken of the UV then, which jumps there: see `stepsOf`).
 */
function limitedGrad(t: N, by: Footprint, limit: N, edge: N | undefined): N {
  const own = t.grad(by.across, by.above);
  if (edge === undefined) return own;
  const wider = widening(NODE_OPS, by.covers.mul(edge), exp2(limit)).toVar();
  return select(wider.greaterThan(1), t.grad(by.across.mul(wider), by.above.mul(wider)), own);
}

/** The page flag of the surface program's short ways, for a comparison: `off` reads and blends everything in every pixel. */
export const SHORT_SURFACE_URL_PARAM = 'shortSurface';
let short: boolean | undefined;
/** Whether the surface program leaves out what weighs nothing in a pixel. */
export const shortSurface = (): boolean => (short ??= pageFlagOn(pageSearch(), SHORT_SURFACE_URL_PARAM));

/** The least weight of a projection's axis that is read (of 1 for all three): under it nothing of the read shows. */
const AXIS_WEIGHT_MIN = 1 / 1024;

/** `inBranch`: the reads sit in a branch of a function (a flow is there to put branches of their own into), and an axis that weighs nothing is not read. */
function setProjection(src: TextureSetSource, m: N, at: TextureSetPoint, mode: SetProjectionMode = 'blend', lod?: TileLevel, inBranch = false): SetProjection {
  const { look, matMask } = src;
  const { n, gn, p, dp, gu, gv, bn } = at;
  const id = mod(m, matMask);
  const l = look(id, 0).toVar();
  const tiles = look(id, 1).toVar();
  const ls = look(id, 3).toVar();
  const built = m.greaterThanEqual(matMask);
  // The projection picked by arithmetic, not a branch: three builds a node first met inside a branch into that branch
  // alone, and the uv and frame are read again outside it (the band, the weights).
  const onBuilt = step(float(matMask), m).toVar();
  // The side: 1 the floor (a construction face looking up), 2 the ceiling (looking down), 0 the wall.
  const side = select(built.and(gn.y.greaterThan(LEVEL_FACE_NORMAL_Y)), float(1), select(built.and(gn.y.lessThan(-LEVEL_FACE_NORMAL_Y)), float(2), float(0))).toVar();
  const pick = (v: N): N => select(side.greaterThan(1.5), v.z, select(side.greaterThan(0.5), v.y, v.x));
  // The other arrays' layers and the side's means are read only where a program reads them (made on first use).
  const lazy = <T>(make: () => T): (() => T) => {
    let v: T | undefined;
    return () => (v ??= make());
  };
  const normalSlot = lazy(() => slotRead(pick(look(id, NORMAL_LAYER_BLOCK).toVar()).toVar()));
  const ormSlot = lazy(() => slotRead(pick(look(id, ORM_LAYER_BLOCK).toVar()).toVar()));
  const quarterSlot = lazy(() => slotRead(pick(look(id, QUARTER_LAYER_BLOCK).toVar()).toVar()));
  const meanOf = lazy(() => look(id.add(side.mul(TABLE_BLOCK_ENTRIES)), MEAN_BLOCK).rgb.toVar());
  const ormMeanOf = lazy(() => look(id.add(side.mul(TABLE_BLOCK_ENTRIES)), ORM_MEAN_BLOCK).toVar());
  const albedoSlot = slotRead(pick(ls).toVar());
  const slots = {
    albedo: albedoSlot,
    get normal() {
      return normalSlot();
    },
    get orm() {
      return ormSlot();
    },
    get quarter() {
      return quarterSlot();
    },
  };
  const has = albedoSlot.has;
  const groundTile = max(tiles.y, MIN_TILE_METRES);
  const gridTile = max(tiles.x, MIN_TILE_METRES);
  const pt = p.div(groundTile);
  const gt = vec2(...tileUv(NODE_OPS, [gu, gv], gridTile));
  const fixed = lod === undefined ? undefined : lod(max(select(built, tiles.x, tiles.y), MIN_TILE_METRES)).toVar();
  // An explicit level of the full class's slots, as an array `shift` levels below them reads it.
  const levelIn = (level: N, shift: number): N => (shift === 0 ? level : max(level.sub(shift), 0));
  // Texels along a slot's side at level 0 of an array `shift` levels below the full class's.
  const edgeIn = (shift: number): N | undefined => (src.edge === undefined || shift === 0 ? src.edge : src.edge.div(2 ** shift));
  // An image's first row is its top (KTX2, no flip on upload): V up reads it bottom to top, so a texture stands
  // upright on a wall and its bottom edge lies on the grid's 0 m line.
  const up = (uv: N): N => vec2(uv.x, uv.y.negate());
  // How far each projection's UV moves for a step of the point: what a read's screen derivatives are made of. Taken of
  // the UV itself they would jump where a quad's pixels draw materials of other tiles or projections (a border), by as
  // many tiles as lie between them and the phase, and the read would take the last mip: a speck.
  const frame = gridFrame(NODE_OPS, [gn.x, gn.y, gn.z]);
  /** The steps of the UVs `pick` makes of the X, Y, Z and grid projections', across and up each: variables of the function's own flow, for the reads sit in a branch (every map's of a projection go by the same). */
  const stepsOf = (pick: (x: N, y: N, z: N, g: N) => readonly N[]): readonly Footprint[] | undefined => {
    const [across, above] = (dp ?? []).map((d) =>
      pick(up(d.zy).div(groundTile), up(d.xz).div(groundTile), up(d.xy).div(groundTile), up(vec2(...gridStep(NODE_OPS, [d.x, d.y, d.z], frame))).div(gridTile)).map((v) => v.toVar()));
    return across?.map((v, i) => footprint(v, above![i]!));
  };
  const byStep = (t: N, by: Footprint | undefined, slot: SlotRead, shift: number): N => {
    if (by === undefined) throw new Error('voxel surface: a read without a mip level needs how far its point moves to the next pixel');
    return limitedGrad(t, by, slot.limit, edgeIn(shift));
  };
  const common = {
    l,
    tiles,
    ls,
    built,
    onBuilt,
    has,
    slots,
    get mean() {
      return meanOf();
    },
    get ormMean() {
      return ormMeanOf();
    },
    gt,
    frame,
  };
  if (mode === 'axis') {
    // One read: the grid's UV on construction, else the largest axis's, and that projection's steps with it.
    const ax = abs(n);
    const isX = ax.x.greaterThanEqual(ax.y).and(ax.x.greaterThanEqual(ax.z)).toVar();
    const isY = isX.not().and(ax.y.greaterThanEqual(ax.z)).toVar();
    const pick = (x: N, y: N, z: N, g: N): N => select(onBuilt.greaterThan(0.5), g, select(isX, x, select(isY, y, z)));
    const ux = up(pt.zy).toVar();
    const uy = up(pt.xz).toVar();
    const uz = up(pt.xy).toVar();
    const ug = up(gt).toVar();
    const uv = pick(ux, uy, uz, ug).toVar();
    // Picked by arithmetic: `select` builds a branch, and what the steps are made of is read again outside it.
    const wx = step(ax.y, ax.x).mul(step(ax.z, ax.x)).toVar();
    const wy = wx.oneMinus().mul(step(ax.z, ax.y)).toVar();
    const wz = wx.oneMinus().mul(wy.oneMinus()).toVar();
    const steps = stepsOf((x, y, z, g) => [mix(x.mul(wx).add(y.mul(wy)).add(z.mul(wz)), g, onBuilt)]);
    const one = vec3(select(isX, float(1), float(0)), select(isY, float(1), float(0)), select(isX.or(isY), float(0), float(1)));
    return {
      ...common,
      axis: one,
      read: (map, slot, level, shift = 0) => {
        const t = texture(map, uv).depth(slot.layer);
        const at = level ?? fixed;
        const r = (at === undefined ? byStep(t, steps?.[0], slot, shift) : t.level(max(levelIn(at, shift), slot.limit))).toVar();
        return [r, r, r];
      },
      weighted: (r) => r[0],
    };
  }
  const uvs = [mix(up(pt.zy), up(gt), onBuilt).toVar(), up(pt.xz).toVar(), up(pt.xy).toVar()];
  const weights = [mix(bn.x, float(1), onBuilt), bn.y.mul(onBuilt.oneMinus()), bn.z.mul(onBuilt.oneMinus())].map((w) => (inBranch ? w.toVar() : w)) as [N, N, N];
  const steps = stepsOf((x, y, z, g) => [mix(x, g, onBuilt), y, z]);
  return {
    ...common,
    axis: null,
    read: (map, slot, level, shift = 0, unread) => uvs.map((uv, i) => {
      const t = texture(map, uv).depth(slot.layer);
      const at = level ?? fixed;
      const make = (): N => (at === undefined ? byStep(t, steps?.[i], slot, shift) : t.level(max(levelIn(at, shift), slot.limit)));
      if (!inBranch) return make().toVar();
      // Construction shows its one projection and level ground one axis: the others' reads are of no weight.
      const r = (unread ?? vec4(0)).toVar();
      If(weights[i]!.greaterThan(AXIS_WEIGHT_MIN), () => {
        r.assign(make());
      });
      return r;
    }) as [N, N, N],
    weighted: (r) => r[0].mul(weights[0]).add(r[1].mul(weights[1])).add(r[2].mul(weights[2])),
  };
}

/**
 * Which slots a read takes: `full`, the near surface's (a set holding the full class within the fade reads the
 * albedo, normal and ORM from their full slots, any other its quarter albedo alone, its normal flat and its ORM its
 * side's mean), or `albedo`, the far shade's (the quarter albedo alone, every set).
 */
export type SetMaps = 'full' | 'albedo';

/**
 * A material's texture set at the pixel (`m`: the key material + construction · 2^materialBits): its layer for the
 * face (floor looking up, ceiling looking down, wall otherwise on construction; the wall's on terrain), each map read
 * on the material's projection, the normal map turned into the surface by that projection's frame, and the height
 * (0–1, 1 the surface) from the albedo's A, where the engine's texture sets keep it. Without a slot the albedo is the
 * material's colour times its side's mean, the height 1.
 *
 * The near surface (`maps` `full`) reads in one branch: a set holding the full class (its full albedo whole) within
 * the fade reads its three full slots, any other one quarter albedo read a projection: a pixel never takes both, so
 * it samples no more than with one class. Every read inside it is by explicit gradients, made before the branch of how
 * far the point moves (`at.dp`), or by level. Past the near distance the normal fades to flat and the ORM to its side's
 * mean (`at.fade`) whichever class the set holds: a class move changes only how sharp the albedo is.
 * `lod`: the reads' mip level from the tile (absent: by `at.dp`). `shows` (near only; absent: everywhere): whether the
 * pixel shows any of the set; where it does not no map is read, and what is answered must weigh nothing.
 */
export function textureSetAt(src: TextureSetSource, m: N, at: TextureSetPoint, mode: SetProjectionMode = 'blend', lod?: TileLevel, maps: SetMaps = 'full', shows?: N): { albedo: N; normal: N; orm: N; height: N; glowRB: N; glowMask: N } {
  const { n } = at;
  const P = setProjection(src, m, at, mode, lod, maps === 'full' && shortSurface());
  const { l, tiles, ls, built, onBuilt, slots, gt, frame, read, weighted, axis } = P;
  // The glow's r and b ride the a of the tiles and layers texels read here (its g the relief texel's: the caller's).
  const glowRB = vec2(tiles.w, ls.w);
  const ormMean = P.ormMean;
  const quarter = slots.quarter;
  const surfaced = (has: N, a: N, noHeight: N): { albedo: N; height: N } => ({
    // Without a slot (no set, or one past the pool) the albedo is the material's colour times its texture's mean (white: none known).
    albedo: select(has, a.rgb.mul(l.rgb), l.rgb.mul(P.mean)),
    height: select(has, select(noHeight, float(VOXEL_MID_HEIGHT), a.a), float(1)),
  });
  if (maps === 'albedo') {
    const s = surfaced(quarter.has, weighted(read(src.maps.quarter, quarter, undefined, VOXEL_QUARTER_LEVELS)), quarter.noHeight);
    return { albedo: s.albedo, normal: n, orm: ormMean.xyz, height: s.height, glowRB, glowMask: ormMean.w };
  }
  const fade = at.fade ?? float(0);
  const near = slots.albedo.has.and(fade.lessThan(1));
  const full = (shows === undefined ? near : near.and(shows)).toVar();
  const a = vec4(0).toVar();
  // The set's normal and ORM before the fade (its geometry normal and side's mean where it reads no slot).
  const sn = vec3(n).toVar();
  const so = vec4(ormMean).toVar();
  const whole = If(full, () => {
    a.assign(weighted(read(src.maps.albedo, slots.albedo)));
    // On one axis the read is turned by that axis's frame alone (its weight 1).
    const bn = axis ?? at.bn;
    const t = read(src.maps.normal, slots.normal, undefined, 0, vec4(0.5, 0.5, 1, 1)).map((x) => x.xyz.mul(2).sub(1)) as [N, N, N];
    const o = weighted(read(src.maps.orm, slots.orm)).toVar();
    // The grid projection: tangent U, bitangent V (voxel-surface-projection.ts), the face normal.
    const onGrid = vec3(...frame.u).mul(t[0].x).add(vec3(...frame.v).mul(t[0].y)).add(n.mul(t[0].z));
    // Three axes: X reads (z, y), Y (x, z), Z (x, y); each map's normal turned by its axis's frame, then weighted.
    const sideOf = (c: N): N => select(c.lessThan(0), float(-1), float(1));
    const onAxes = vec3(t[0].z.mul(sideOf(n.x)), t[0].y, t[0].x).mul(bn.x).add(vec3(t[1].x, t[1].z.mul(sideOf(n.y)), t[1].y).mul(bn.y)).add(vec3(t[2].x, t[2].y, t[2].z.mul(sideOf(n.z))).mul(bn.z));
    sn.assign(select(slots.normal.has, mix(onAxes, onGrid, onBuilt).normalize(), n));
    so.assign(select(slots.orm.has, o, ormMean));
  });
  const small = (): void => {
    a.assign(weighted(read(src.maps.quarter, quarter, undefined, VOXEL_QUARTER_LEVELS)));
  };
  if (shows === undefined) whole.Else(small);
  else whole.ElseIf(shows, small);
  const s = surfaced(full.or(quarter.has), a, select(full, slots.albedo.noHeight, quarter.noHeight));
  // Into a variable first: the pick below is a branch, and a sample inside it would vary per pixel.
  const band = src.bands == null ? null : texture(src.bands, gt).toVar();
  const orm = mix(so, ormMean, fade).toVar();
  return {
    albedo: band === null ? s.albedo : select(built, mix(l.rgb, band.rgb, band.a), s.albedo),
    normal: mix(sn, n, fade).normalize(),
    orm: orm.xyz,
    height: s.height,
    glowRB,
    // The ORM's A is the glow mask (1 the material's full glow); its mean where no ORM slot is read.
    glowMask: orm.w,
  };
}

/** A surface point's triplanar weights by its unit normal (terrain's projection): sharpened, summing to 1. */
export function triplanarWeights(n: N): N {
  const bw = abs(n).pow(vec3(4));
  return bw.div(bw.x.add(bw.y).add(bw.z));
}

/** The two heaviest materials of a weighted set as shader variables (`m1` the heaviest; −1: none yet). */
export interface HeaviestTwo {
  readonly m1: N;
  readonly v1: N;
  readonly m2: N;
  readonly v2: N;
}

/** An empty {@link HeaviestTwo}, to {@link addHeaviest} into. */
export function heaviestTwo(): HeaviestTwo {
  return { m1: float(-1).toVar(), v1: float(0).toVar(), m2: float(-1).toVar(), v2: float(0).toVar() };
}

/** Weight `w` of material `mat` into the two heaviest: a newcomer heavier than the second takes its place; the first stays the heaviest. */
export function addHeaviest(h: HeaviestTwo, mat: N, w: N): void {
  const { m1, v1, m2, v2 } = h;
  const same1 = mat.equal(m1);
  const same2 = mat.equal(m2);
  const takes = same1.or(same2).not().and(w.greaterThan(v2));
  v1.assign(select(same1, v1.add(w), v1));
  const nv2 = select(same2, v2.add(w), select(takes, w, v2)).toVar();
  const nm2 = select(takes, mat, m2).toVar();
  const swap = nv2.greaterThan(v1);
  const am = select(swap, nm2, m1).toVar();
  const av = select(swap, nv2, v1).toVar();
  const bm = select(swap, m1, nm2).toVar();
  const bv = select(swap, v1, nv2).toVar();
  m1.assign(am);
  v1.assign(av);
  m2.assign(bm);
  v2.assign(bv);
}

/**
 * A material's height alone (0–1, the albedo's A) at an explicit mip level: what a carved face's points move by (the
 * vertex stage has no screen derivatives), read on the same layer and projection as the pixel's. A set that does not
 * hold its full class here, or whose albedo has no height, lies at its surface: 1.
 */
export function textureHeightAt(src: TextureSetSource, m: N, at: TextureSetPoint, level: N, mode: SetProjectionMode = 'blend'): N {
  const { slots, read, weighted } = setProjection(src, m, at, mode, () => level);
  return select(slotHasHeight(slots.albedo), weighted(read(src.maps.albedo, slots.albedo)).a, float(1));
}

const slotHasHeight = (slot: SlotRead): N => slot.has.and(slot.noHeight.not());

/** Whether a full albedo's layer value of the table ({@link VOXEL_SLOT_STRIDE}) names a slot that holds heights. */
export const layerHasHeight = (layer: N): N => slotHasHeight(slotRead(layer));
