/**
 * The voxel light volume's update in WGSL (voxel-light-volume.ts runs it):
 * a workgroup a face of each brick listed, a face's rays dealt round the
 * lanes of each cell and summed in the workgroup (voxel-light-volume-lanes.ts:
 * the layout and its CPU twin). A cell that does not
 * hold light (solid, or open with nothing solid across a face or an edge) writes 0. One
 * that does casts `rays` rays over the face's hemisphere (cosine-weighted,
 * each update a new set) by the occupancy walk (`voxel_walk`, stop `light`):
 *
 * - a ray that meets nothing within the reach sees the sky (the radiance the
 *   live probes see: the scene's environment and the ambient and hemisphere
 *   lights the volume holds, as first-order SH);
 * - a ray that meets a surface sees what it gives off and its bounce: the
 *   glow of the open cell in front of it (`glow`, the mean of the glows of
 *   the materials it borders; read only while some cell glows) plus the
 *   colour of the cells there (`albedo`, the materials' colours a brick's
 *   cells border) times the light on it: the sun if a walk toward the sun from there meets
 *   nothing within its reach, each lamp in range on the list of the brick
 *   holding the open cell in front of the face whose walk to it meets
 *   nothing, and the volume's own light in that cell (so bounces build over
 *   updates). Past the level-0 window (or where its brick has no slot yet)
 *   the finest coarse brick holding that cell with a slot lists the lamps;
 *   a hit no kept brick of any level holds loops over the whole table.
 *   A lamp lights the hit as the clustered per-pixel light does
 *   (voxel-light-volume-terms.ts): a point or spot light by three's falloff,
 *   a spot within its cone only (its cookie is not read); an area light
 *   (rect or line) by its diffuse form factor, on its facing side unless
 *   two-sided, its walk toward a point on it that the ray's own sequence
 *   picks, so its shadow softens over a face's updates.
 *
 * Glowing faces are also emitters in the lamp table (voxel-light-volume-
 * emitters.ts; in the pipeline with the area lights' code): a cell adds
 * each one its brick lists (π L × the form factor to its face, behind a walk
 * to a point of it), and its rays leave out the glow of an open cell whose
 * brick is so listed, so each glow is counted once; a hit is not lit by them.
 *
 * The sun's first bounce is aimed at too (voxel-light-volume-sun.ts, its
 * WGSL in voxel-light-volume-sun-wgsl.ts): a level-0 brick's face toward the
 * sun writes the brick's sun record of that axis (its sun-lit faces under
 * cover, of one plane), each brick's face picks the strongest of the records
 * round it, and a holding cell under cover casts one ray more, aimed at the
 * picks; its rays take no sun at a face a pick counts.
 *
 * The estimate (π × the rays' mean radiance) is blended into the face's old
 * light with the brick's weight (`volumeBlendWeight`: about the mean of the
 * last quarter of its updates), so a brick settles over its first few
 * updates and keeps converging as it is refined while nothing changes; a
 * brick's first update after a start blends into its own light from before,
 * or a new brick's coarser levels' light (voxel-light-volume-start.ts). The
 * value written is then filtered with the same face of the four cells beside
 * it along the surface that hold light, a solid behind their face where this
 * one has one and on its side of the cover (voxel-light-volume-filter.ts: one
 * flat surface, never a room's light against the street's), by a share that
 * falls with the noise of the rays its brick's faces hold, each neighbour
 * taken against the face's own light as held, so a field the same everywhere
 * stays as it is (a brick's first update after a start takes no neighbours: they
 * may still hold a light that went). A face's rays over its updates are consecutive points of one
 * low-discrepancy sequence (the brick's own count of rays cast), so its first
 * settle's rays cover the hemisphere evenly.
 *
 * A brick of a coarse level (1, 2 or 4 m cells) is updated the same way
 * from its cells' centres; such a cell holds light wherever it is open
 * (no level-0 cell in it stops light), its rays' bounces read the
 * level-0 cells at their hits, and its write is filtered by its own level's
 * neighbours as level 0's is.
 */
import { WALK_GPU_MAX_STEPS, voxelWalkWgsl } from './voxel-walk-wgsl';
import { VOLUME_ALBEDO_WIDTH, VOLUME_BRICK_M, VOLUME_GLOW_EMITTER, VOLUME_BRICK_TEXELS, VOLUME_BRICK_VOLUME, VOLUME_FACES, VOLUME_HOLD_STEPS, VOLUME_INDEX_ROW_BASE, VOLUME_INDEX_WIDTH, VOLUME_LAMP_LIST_ENTRIES, VOLUME_LAMP_NEGLIGIBLE, VOLUME_LEVEL_WINDOWS, VOLUME_LEVELS, VOLUME_LAMP_VEC4S, VOLUME_POOL_WIDTH, volumeWordsWgsl } from './voxel-light-volume-layout';
import { SH_Y0, SH_Y1 } from './surface-probes';
import { CLUSTER_POINT, CLUSTER_RECT, CLUSTER_SPOT, CLUSTER_TWO_SIDED } from './cluster-build';
import { volumeLampTermsWgsl, volumeSpotConeWgsl } from './voxel-light-volume-terms';
import { VOLUME_GLOW_FORM_FACTOR_WGSL } from './voxel-light-volume-emitters';
import { VOLUME_RAY_LANES, VOLUME_RAY_STEP, VOLUME_WORKGROUP } from './voxel-light-volume-lanes';
import { VOLUME_SUN_WGSL } from './voxel-light-volume-sun-wgsl';
import { VOLUME_SUN_AIM_HASH, VOLUME_SUN_PICKS } from './voxel-light-volume-sun';
import { VOLUME_FILTER_RING, VOLUME_FILTER_TILE, VOLUME_FILTER_WGSL } from './voxel-light-volume-filter';
import { VOLUME_LIST_SEEDED, VOLUME_START_WGSL } from './voxel-light-volume-start';
/** u32 words a listed brick takes (its brick and slot; its blend weight, rays' place, level and filter share). */
export const VOLUME_LIST_WORDS = 8;
/** f32 words of the pass's parameters. */
export const VOLUME_PARAM_FLOATS = 52;
/** Where in them the coarse levels' window corners start (a vec4 of i32 each, levels 1 … 3). */
export const VOLUME_PARAM_COARSE = 40;

/**
 * The glowing faces' emitters (in the pipeline with the area lights' code): whether the list at \`own\` holds an
 * emitter of the brick holding open cell c (its glow is then the emitter's to count, not a ray's), and the light a
 * cell's face at p facing n takes from the emitters on that list, each behind a walk to a point of it xi picks.
 */
const GLOW_EMITTERS_WGSL = /* wgsl */ `
fn glow_key(c: vec3<i32>) -> f32 {
  let b = vec3<u32>(bitcast<vec3<u32>>(c >> vec3<u32>(2u)) & vec3<u32>(255u));
  return f32(b.x | (b.y << 8u) | (b.z << 16u));
}

fn glow_listed(own: u32, c: vec3<i32>) -> bool {
  let key = glow_key(c);
  let n = lamp_lists[own];
  for (var k = 0u; k < n; k++) {
    let li = lamp_lists[own + 2u + k];
    if ((u32(lamps[${VOLUME_LAMP_VEC4S}u * li + 2u].w) & ${VOLUME_GLOW_EMITTER}u) != 0u && lamps[${VOLUME_LAMP_VEC4S}u * li + 3u].w == key) { return true; }
  }
  return false;
}

fn glow_direct(p: vec3<f32>, n: vec3<f32>, own: u32, xi: vec2<f32>) -> vec3<f32> {
  var e = vec3<f32>(0.0);
  let count = lamp_lists[own];
  for (var k = 0u; k < count; k++) {
    let li = lamp_lists[own + 2u + k];
    let c = lamps[${VOLUME_LAMP_VEC4S}u * li + 2u];
    if ((u32(c.w) & ${VOLUME_GLOW_EMITTER}u) == 0u) { continue; }
    let a = lamps[${VOLUME_LAMP_VEC4S}u * li];
    let su = lamps[${VOLUME_LAMP_VEC4S}u * li + 3u].xyz;
    let sv = lamps[${VOLUME_LAMP_VEC4S}u * li + 4u].xyz;
    let f = glow_form_factor(p, n, a.xyz, su, sv) / max(4.0 * length(su) * length(sv), 1e-8);
    if (f <= 0.0) { continue; }
    let s = a.xyz + su * (2.0 * xi.x - 1.0) + sv * (2.0 * xi.y - 1.0) - p;
    let ds = length(s);
    var tr = 1.0;
    if (ds > 1e-3) { tr = volume_pass(p, s / ds, max(ds - 0.3, 0.0)); }
    if (tr <= 0.0) { continue; }
    e = e + lamps[${VOLUME_LAMP_VEC4S}u * li + 1u].xyz * (PI * f * tr);
  }
  return e;
}
`;

/**
 * An area light at a hit in `direct_light`'s loop (its lamp's words a, b, c and field read): its diffuse light, and the
 * walk's way and length toward one point of it (the loop's one walk takes them).
 */
const AREA_LIGHT_WGSL = /* wgsl */ `
    if ((field & 3u) >= ${CLUSTER_RECT}u) {
      let su = lamps[${VOLUME_LAMP_VEC4S}u * li + 3u].xyz;
      let sv = lamps[${VOLUME_LAMP_VEC4S}u * li + 4u].xyz;
      let f = volume_area_light(p, n, a.xyz, su, sv, select(0.0, 1.0, (field & ${CLUSTER_TWO_SIDED}u) != 0u), a.w);
      if (f <= 0.0) { continue; }
      let s = a.xyz + su * (2.0 * xi.x - 1.0) + sv * (2.0 * xi.y - 1.0) - q;
      let ds = length(s);
      way = s / max(ds, 1e-3);
      len = select(0.0, max(ds - 0.3, 0.0), ds > 1e-3);
      lit = b.xyz * (PI * f);
    } else {`;

/**
 * The update's WGSL. `areas`: with the area lights' code (the form factor and its walk); without it a pass whose table
 * holds none runs no bigger a loop than before (the code costs every invocation registers and size, as the clustered
 * loop's area kinds do every lit pixel: built only while one is there).
 */
export function volumeUpdateWgsl(areas: boolean, glow = false, listEntries = VOLUME_LAMP_LIST_ENTRIES): string {
  const listWords = listEntries + 2;
  return /* wgsl */ `
struct Params {
  origin: vec4<i32>,
  dims: vec4<i32>,
  sun_dir: vec4<f32>,
  sun_rgb: vec4<f32>,
  sky: array<vec4<f32>, 4>,
  misc: vec4<f32>,
  levels: vec4<u32>,
  coarse: array<vec4<i32>, ${VOLUME_LEVELS - 1}>,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> bricks: array<vec4<i32>>;
@group(0) @binding(2) var<storage, read> lamps: array<vec4<f32>>;
@group(0) @binding(5) var pool: texture_storage_2d<r32uint, read_write>;
@group(0) @binding(6) var index_tex: texture_2d<u32>;
@group(0) @binding(7) var albedo_tex: texture_2d<u32>;
@group(0) @binding(8) var<storage, read> lamp_lists: array<u32>;
@group(0) @binding(9) var<storage, read> lamp_slots: array<u32>;
@group(0) @binding(10) var glow_tex: texture_2d<u32>;
@group(0) @binding(11) var<storage, read_write> sun_records: array<vec4<u32>>;
${voxelWalkWgsl({ group: 0, table: 3, pages: 4 })}
${volumeWordsWgsl()}
${areas ? volumeLampTermsWgsl() : volumeSpotConeWgsl()}

const PI: f32 = 3.14159265;
const CELL_M: f32 = 0.5;

/** The walk's light stop at a level-0 cell: false where no block is known (open air, as the walk passes it). */
fn volume_solid(c: vec3<i32>) -> bool {
  let v = walk_value(0u, c >> vec3<u32>(5u));
  if (v == WALK_NONE) { return false; }
  let flag = (v >> 2u) & 3u;
  if (flag == 1u) { return true; }
  if (flag != 2u) { return false; }
  let l = c - (c >> vec3<u32>(5u)) * 32;
  let page = (v >> 4u) * WALK_PAGE_WORDS;
  return walk_bit(page + 2u * WALK_BRICK_WORDS + WALK_CELL_WORDS, u32((l.x * 32 + l.z) * 32 + l.y));
}

fn volume_holds(c: vec3<i32>) -> bool {
  if (volume_solid(c)) { return false; }
  return ${VOLUME_HOLD_STEPS.map(([x, y, z]) => `volume_solid(c + vec3<i32>(${x}, ${y}, ${z}))`).join(' || ')};
}

/** Whether cell cc of a coarse level stops light: some level-0 cell inside it does (the CPU twin is volumeCoarseSolid). */
fn volume_coarse_solid(level: u32, cc: vec3<i32>) -> bool {
  let n = 1 << level;
  let f = cc * n;
  let v = walk_value(0u, f >> vec3<u32>(5u));
  if (v == WALK_NONE) { return false; }
  let flag = (v >> 2u) & 3u;
  if (flag == 1u) { return true; }
  if (flag != 2u) { return false; }
  let l = f - (f >> vec3<u32>(5u)) * 32;
  let page = (v >> 4u) * WALK_PAGE_WORDS;
  if (n >= 4) {
    let m = n / 4;
    let b = l / 4;
    for (var i = 0; i < m; i++) { for (var k = 0; k < m; k++) { for (var j = 0; j < m; j++) {
      if (walk_bit(page + WALK_BRICK_WORDS, u32(((b.x + i) * 8 + b.z + k) * 8 + b.y + j))) { return true; }
    } } }
    return false;
  }
  for (var i = 0; i < n; i++) { for (var k = 0; k < n; k++) { for (var j = 0; j < n; j++) {
    if (walk_bit(page + 2u * WALK_BRICK_WORDS + WALK_CELL_WORDS, u32(((l.x + i) * 32 + l.z + k) * 32 + l.y + j))) { return true; }
  } } }
  return false;
}

/** The slot + 1 of the brick holding cell c (0: none resident there). */
fn volume_slot(c: vec3<i32>) -> u32 {
  let b = c >> vec3<u32>(2u);
  let o = params.origin.xyz;
  let d = params.dims.xyz;
  if (any(b < o) || any(b >= o + d)) { return 0u; }
  let s = ((b % d) + d) % d;
  return textureLoad(index_tex, vec2<i32>(s.x + d.x * s.z, s.y), 0).x;
}

fn volume_local(c: vec3<i32>) -> u32 {
  let l = c - (c >> vec3<u32>(2u)) * 4;
  return u32(l.x + 4 * (l.y + 4 * l.z));
}

fn pool_at(slot: u32, cell: u32, face: u32) -> vec2<i32> {
  let i = slot * ${VOLUME_BRICK_TEXELS}u + cell * ${VOLUME_FACES}u + face;
  return vec2<i32>(i32(i % ${VOLUME_POOL_WIDTH}u), i32(i / ${VOLUME_POOL_WIDTH}u));
}

/** The word the volume holds at face f of open cell c (0: none held, or its brick not in the index). */
fn volume_word(c: vec3<i32>, f: u32) -> u32 {
  let s = volume_slot(c);
  if (s == 0u) { return 0u; }
  return textureLoad(pool, pool_at(s - 1u, volume_local(c), f)).x;
}

/** The light the volume holds at face f of open cell c (0 where none is held). */
fn volume_light(c: vec3<i32>, f: u32) -> vec3<f32> {
  return volume_decode(volume_word(c, f));
}

/** The colour of the solid cells open cell c borders (the default grey where no brick holds it). */
fn volume_albedo(c: vec3<i32>) -> vec3<f32> {
  let s = volume_slot(c);
  if (s == 0u) { return vec3<f32>(params.misc.z); }
  let i = (s - 1u) * ${VOLUME_BRICK_VOLUME}u + volume_local(c);
  let w = textureLoad(albedo_tex, vec2<i32>(i32(i % ${VOLUME_ALBEDO_WIDTH}u), i32(i / ${VOLUME_ALBEDO_WIDTH}u)), 0).x;
  if (w == 0u) { return vec3<f32>(params.misc.z); }
  return unpack4x8unorm(w).rgb;
}

/** The radiance the solid cells open cell c borders give off (0 where none glows, or no brick holds it). */
fn volume_glow(c: vec3<i32>) -> vec3<f32> {
  let s = volume_slot(c);
  if (s == 0u) { return vec3<f32>(0.0); }
  let i = (s - 1u) * ${VOLUME_BRICK_VOLUME}u + volume_local(c);
  return volume_decode(textureLoad(glow_tex, vec2<i32>(i32(i % ${VOLUME_ALBEDO_WIDTH}u), i32(i / ${VOLUME_ALBEDO_WIDTH}u)), 0).x);
}

fn sky_radiance(d: vec3<f32>) -> vec3<f32> {
  let s = params.sky;
  return max(s[0].xyz * ${SH_Y0} + (s[1].xyz * d.y + s[2].xyz * d.z + s[3].xyz * d.x) * ${SH_Y1}, vec3<f32>(0.0));
}

/** What of the light along a walk from p along d reaches p from max_t metres: 0 where something stops it, else what the partly covered cells on the way let on. */
fn volume_pass(p: vec3<f32>, d: vec3<f32>, max_t: f32) -> f32 {
  var cell: vec3<i32>;
  var frac: vec3<f32>;
  var inv: vec3<f32>;
  voxel_walk_ray(p, d, &cell, &frac, &inv);
  let h = voxel_walk(cell, frac, inv, max_t, 1u, params.levels.x);
  return select(h.trans, 0.0, h.end == 1u);
}

/** The slot + 1 of the brick of \`level\` holding level-0 cell c in the lists' window index (0: none there). */
fn lamp_slot_of(c: vec3<i32>, level: u32, o: vec3<i32>, d: vec3<i32>, row: u32) -> u32 {
  let b = c >> vec3<u32>(2u + level);
  if (any(b < o) || any(b >= o + d)) { return 0u; }
  let s = ((b % d) + d) % d;
  return lamp_slots[(row + u32(s.y)) * ${VOLUME_INDEX_WIDTH}u + u32(s.x + d.x * s.z)];
}

/**
 * Where the lamp list lighting a hit whose open cell is c starts (its slot's words), or -1: the list of the level-0
 * brick holding c when that brick is in its window with a slot, else the finest coarse level's brick holding c that
 * has one (the CPU reference is volumeLampListBrick). The lists' own window index, written as a brick takes and gives
 * up a slot (the pool's index is written only after its first update).
 */
fn lamp_list_at(c: vec3<i32>) -> i32 {
  var v = lamp_slot_of(c, 0u, params.origin.xyz, params.dims.xyz, 0u);
${Array.from({ length: VOLUME_LEVELS - 1 }, (_, k) => k + 1).map((l) => `  if (v == 0u) { v = lamp_slot_of(c, ${l}u, params.coarse[${l - 1}].xyz, vec3<i32>(${VOLUME_LEVEL_WINDOWS[l]!.join(', ')}), ${VOLUME_INDEX_ROW_BASE[l]}u); }`).join('\n')}
  if (v == 0u) { return -1; }
  return i32((v - 1u) * ${listWords}u);
}

/**
 * The light on a surface at p facing n (unit, a face's) from the sun and the lamps, each behind its walk: the lamps
 * listed for the brick holding open cell air (the cell in front of the face), every lamp of the table where no kept
 * brick holds it (\`params.misc.y\` lamps). xi (in [0, 1)²) picks the point of an area light its walk goes to;
 * with_sun false leaves the sun out (a face whose sun an aimed ray counts).
 */
fn direct_light(p: vec3<f32>, n: vec3<f32>, air: vec3<i32>, xi: vec2<f32>, with_sun: bool) -> vec3<f32> {
  var e = vec3<f32>(0.0);
  let q = p + n * 0.01;
  let ns = dot(n, params.sun_dir.xyz);
  if (with_sun && params.sun_dir.w > 0.5 && ns > 0.0) {
    e = e + params.sun_rgb.xyz * (ns * volume_pass(q, params.sun_dir.xyz, params.sun_rgb.w));
  }
  // A hit no kept brick of any level holds (past the windows, a brick not kept or waiting for a slot): the whole table.
  let at = lamp_list_at(air);
  let whole = at < 0;
  let base = select(u32(at), 0u, whole);
  let count = select(lamp_lists[base], u32(params.misc.y), whole);
  for (var k = 0u; k < count; k++) {
    let li = select(lamp_lists[base + 2u + k], k, whole);
    let a = lamps[${VOLUME_LAMP_VEC4S}u * li];
    let b = lamps[${VOLUME_LAMP_VEC4S}u * li + 1u];
    let c = lamps[${VOLUME_LAMP_VEC4S}u * li + 2u];
    let to = a.xyz - p;
    let d = length(to);
    if (d >= a.w) { continue; }
    let field = u32(c.w);
${glow ? `    // A glow's emitter lights cells, not hits (a hit takes a glow's light from the volume's own in its cell).
    if ((field & ${VOLUME_GLOW_EMITTER}u) != 0u) { continue; }` : ''}
    // Each kind gives the light at the hit and the walk toward it; one walk for every kind (a second call site of the
    // walk in the loop is a second copy of its code: registers and size the whole pass pays).
    var way: vec3<f32>;
    var len: f32;
    var lit: vec3<f32>;
${areas ? AREA_LIGHT_WGSL : '    {'}
      if (d < 1e-3) { continue; }
      let l = to / d;
      let nl = dot(n, l);
      if (nl <= 0.0) { continue; }
      // three's punctual falloff: 1 / d^decay, smoothed to 0 at the range.
      let r = d / a.w;
      let w = clamp(1.0 - r * r * r * r, 0.0, 1.0);
      var fall = w * w / max(pow(d, b.w), 0.01);
      if ((field & 3u) == ${CLUSTER_SPOT}u) {
        // Its cone, as the per-pixel light's (axis in c, cos outer and inner in the last words of the next two).
        fall = fall * volume_spot_cone(dot(l, -c.xyz), lamps[${VOLUME_LAMP_VEC4S}u * li + 3u].w, lamps[${VOLUME_LAMP_VEC4S}u * li + 4u].w);
        if (fall <= 0.0) { continue; }
      }
      way = l;
      len = max(d - 0.3, 0.0);
      lit = b.xyz * (fall * nl);
    }
    let tr = volume_pass(q, way, len);
    if (tr <= 0.0) { continue; }
    e = e + lit * tr;
  }
  return e;
}

${VOLUME_GLOW_FORM_FACTOR_WGSL}
${glow ? GLOW_EMITTERS_WGSL : ''}
${VOLUME_SUN_WGSL}
${VOLUME_FILTER_WGSL}
${VOLUME_START_WGSL}
/**
 * The radiance arriving at q along d from beyond it, as the coarse levels hold it: the light a surface at q facing back
 * along −d would take (its cell's ambient cube with normal d) over π, from the finest level whose window holds q's cell
 * with light; w < 0 where none does.
 */
fn coarse_radiance(q: vec3<f32>, d: vec3<f32>) -> vec4<f32> {
${Array.from({ length: VOLUME_LEVELS - 1 }, (_, k) => k + 1).map((l) => `  {
    let cc = vec3<i32>(floor(q / (CELL_M * ${1 << l}.0)));
    let b = cc >> vec3<u32>(2u);
    let o = params.coarse[${l - 1}].xyz;
    let dims = vec3<i32>(${VOLUME_LEVEL_WINDOWS[l]!.join(', ')});
    if (all(b >= o) && all(b < o + dims)) {
      let s = ((b % dims) + dims) % dims;
      let v = textureLoad(index_tex, vec2<i32>(s.x + dims.x * s.z, ${VOLUME_INDEX_ROW_BASE[l]} + s.y), 0).x;
      if (v != 0u) {
        let lc = volume_local(cc);
        let fx = volume_decode(textureLoad(pool, pool_at(v - 1u, lc, select(0u, 1u, d.x < 0.0))).x);
        let fy = volume_decode(textureLoad(pool, pool_at(v - 1u, lc, select(2u, 3u, d.y < 0.0))).x);
        let fz = volume_decode(textureLoad(pool, pool_at(v - 1u, lc, select(4u, 5u, d.z < 0.0))).x);
        let e = fx * d.x * d.x + fy * d.y * d.y + fz * d.z * d.z;
        if (any(e > vec3<f32>(0.0))) { return vec4<f32>(e / PI, 1.0); }
      }
    }
  }`).join('\n')}
  return vec4<f32>(0.0, 0.0, 0.0, -1.0);
}

/**
 * The radiance a ray from p along d sees: past the reach the coarse levels' light there (the light beyond, where they
 * hold it and \`params.coarse[0].w\` says so) or the sky, else what the surface it meets gives off and its bounce (xi:
 * direct_light's; own: the updated cell's list, whose emitters' glow it leaves out; aims: the updated cell aims at its
 * brick's picked sun records, whose faces it takes no sun on).
 */
fn ray_radiance(p: vec3<f32>, d: vec3<f32>, xi: vec2<f32>, own: u32, aims: bool) -> vec3<f32> {
  var cell: vec3<i32>;
  var frac: vec3<f32>;
  var inv: vec3<f32>;
  voxel_walk_ray(p, d, &cell, &frac, &inv);
  let h = voxel_walk(cell, frac, inv, params.misc.x, 1u, params.levels.x);
  // What the partly covered cells on the way let on of whatever the ray sees.
  if (h.end == 0u && params.coarse[0].w != 0) {
    let far = coarse_radiance(p + d * params.misc.x, d);
    if (far.w >= 0.0) { return far.xyz * h.trans; }
  }
  if (h.end == 0u || h.end == 2u) { return sky_radiance(d) * h.trans; }
  if (h.end != 1u || h.axis < 0 || h.trans <= 0.0) { return vec3<f32>(0.0); }
  let a = u32(h.axis);
  var n = vec3<f32>(0.0);
  n[a] = select(1.0, -1.0, d[a] > 0.0);
  var toward = vec3<i32>(0);
  toward[a] = select(1, -1, d[a] > 0.0);
  let air = h.cell + toward;
  let hp = p + d * h.t;
  let face = a * 2u + select(0u, 1u, n[a] < 0.0);
  let e = direct_light(hp, n, air, xi, !(aims && sun_picked(air, face))) + volume_light(air, face);
  var glow = vec3<f32>(0.0);
  if (params.levels.y != 0u) {
    glow = volume_glow(air);
${glow ? '    if (any(glow > vec3<f32>(0.0)) && glow_listed(own, air)) { glow = vec3<f32>(0.0); }' : ''}
  }
  return (glow + volume_albedo(air) * e / PI) * h.trans;
}

fn hash3(c: vec3<i32>, f: u32) -> u32 {
  var h = (bitcast<u32>(c.x) * 0x9e3779b1u) ^ (bitcast<u32>(c.y) * 0x85ebca77u) ^ (bitcast<u32>(c.z) * 0xc2b2ae3du) ^ (f * 0x27d4eb2fu);
  h = h ^ (h >> 15u);
  h = h * 0x2c1b3c6du;
  return h ^ (h >> 12u);
}

${volumeUpdateMainWgsl(listWords, glow)}`;
}

/**
 * The update's entry point (one workgroup a brick's face listed): the brick's cells holding light listed (with their
 * cover, and on the face toward the sun its sun record built), the sun records it aims at picked, the holding cells'
 * rays dealt round the lanes and cast (under cover one more, aimed at the picks), summed in the workgroup, and each
 * holding cell's face written by its own thread.
 */
function volumeUpdateMainWgsl(listWords: number, glow: boolean): string {
  return /* wgsl */ `
/** Each thread's sum of its rays (a holding cell's lanes side by side; the cell's own thread adds them after the barrier). */
var<workgroup> lane_sums: array<vec3<f32>, ${VOLUME_WORKGROUP}>;
/** Whether each cell of the brick holds light, then its place among those that do. */
var<workgroup> cell_holds: array<u32, ${VOLUME_BRICK_VOLUME}>;
var<workgroup> cell_rank: array<u32, ${VOLUME_BRICK_VOLUME}>;
/** The cells holding light in cell order, and how many. */
var<workgroup> held_cells: array<u32, ${VOLUME_BRICK_VOLUME}>;
var<workgroup> held_count: u32;
/** Each cell's cover for the sun's aimed ray: 1 under cover (it aims), 0 open to the sky, 2 none aimed (a coarse brick, no sun). */
var<workgroup> cell_cover: array<u32, ${VOLUME_BRICK_VOLUME}>;
/** Each cell's face as part of its brick's sun record (light × area; its plane, -1 none), on the face toward the sun. */
var<workgroup> sun_faces: array<vec4<f32>, ${VOLUME_BRICK_VOLUME}>;
/** The picks' packed maxima (one a round), then the picks: brick and axis, the record's words, how many. */
var<workgroup> sun_best: array<atomic<u32>, ${VOLUME_SUN_PICKS}>;
var<workgroup> sun_pick_brick: array<vec4<i32>, ${VOLUME_SUN_PICKS}>;
var<workgroup> sun_pick_rec: array<vec4<u32>, ${VOLUME_SUN_PICKS}>;
var<workgroup> sun_pick_count: u32;
/** Each holding cell's aimed ray: its light, w 1 where it was aimed. */
var<workgroup> aimed: array<vec4<f32>, ${VOLUME_BRICK_VOLUME}>;
/** The filter's tile: the brick's cells and the ring round it across the face's axis, each its entry (\`filter_entry\`). */
var<workgroup> filter_tile: array<u32, ${VOLUME_FILTER_TILE}>;

/** Level-0 or coarse cell \`cell\` (0 … 63) of the brick at \`b\`. */
fn brick_cell(b: vec3<i32>, cell: u32) -> vec3<i32> {
  return b * 4 + vec3<i32>(i32(cell & 3u), i32((cell >> 2u) & 3u), i32(cell >> 4u));
}

@compute @workgroup_size(${VOLUME_WORKGROUP})
fn main(@builtin(workgroup_id) wid: vec3<u32>, @builtin(local_invocation_index) lid: u32) {
  // The same for the whole workgroup: the barriers below stay in uniform control.
  if (i32(wid.x) >= params.origin.w) { return; }
  let b = bricks[2u * wid.x];
  let info = bricks[2u * wid.x + 1u];
  let face = wid.y;
  let level = u32(info.z) & ${VOLUME_LIST_SEEDED - 1}u;
  let axis = face >> 1u;
  // A level-0 brick under the sun aims at the sun records round it (unless the page's comparison flag says not); its
  // face toward the sun (along its axis; the first where the sun lies in the axis's plane) writes that axis's record.
  let aim = level == 0u && params.sun_dir.w > 0.5 && params.levels.z != 0u;
  let writes = level == 0u && (face & 1u) == select(0u, 1u, params.sun_dir[axis] < 0.0);
  if (lid < SUN_PICKS) { atomicStore(&sun_best[lid], 0u); }
  // The filter's share (none at a brick's first update), and the cell behind a face: where a surface reading it lies.
  let filtering = bitcast<f32>(info.w) > 0.0;
  // The stops (off only for the page's comparison flag: every neighbour holding light counts, no cover walked).
  let stops = params.levels.w != 0u;
  var back = vec3<i32>(0);
  back[axis] = select(-1, 1, (face & 1u) == 1u);
  // Which cells hold light (one thread a cell), their cover, their entry in the filter's tile and their faces' part of
  // the sun records; the ring round the brick across the face's axis (the next 64 threads) its tile entries; then the
  // holding ones listed in cell order, so the threads that cast rays are side by side and those past them have
  // nothing to do (a cell that holds none takes no thread's rays).
  if (lid < ${VOLUME_BRICK_VOLUME}u) {
    let c = brick_cell(b.xyz, lid);
    var holds = false;
    if (level == 0u) { holds = volume_holds(c); } else { holds = !volume_coarse_solid(level, c); }
    cell_holds[lid] = select(0u, 1u, holds);
    var cover = 2u;
    if (holds && (aim || (filtering && stops))) { cover = select(0u, 1u, sun_covered(level, c)); }
    cell_cover[lid] = cover;
    var entry = 0u;
    if (holds && filtering) { entry = select(1u, filter_entry(volume_level_solid(level, c + back), cover == 1u), stops); }
    filter_tile[filter_tile_index(c - b.xyz * 4, axis)] = entry;
    var part = vec4<f32>(0.0, 0.0, 0.0, -1.0);
    if (writes && holds) { part = sun_face(c, face, cover == 1u); }
    sun_faces[lid] = part;
  } else if (lid < ${VOLUME_BRICK_VOLUME + VOLUME_FILTER_RING}u) {
    let l = filter_ring_cell(lid - ${VOLUME_BRICK_VOLUME}u, axis);
    let c = b.xyz * 4 + l;
    var entry = 0u;
    if (filtering && volume_level_word(level, c, face) != 0u) {
      entry = 1u;
      if (stops) { entry = filter_entry(volume_level_solid(level, c + back), sun_covered(level, c)); }
    }
    filter_tile[filter_tile_index(l, axis)] = entry;
  }
  workgroupBarrier();
  if (lid < ${VOLUME_BRICK_VOLUME}u) {
    var rank = 0u;
    for (var k = 0u; k < lid; k++) { rank = rank + cell_holds[k]; }
    cell_rank[lid] = rank;
    if (cell_holds[lid] != 0u) { held_cells[rank] = lid; }
    if (lid == ${VOLUME_BRICK_VOLUME - 1}u) { held_count = rank + cell_holds[lid]; }
  }
  let t1 = (axis + 1u) % 3u;
  let t2 = (axis + 2u) % 3u;
  // The brick's sun record on this axis: the plane whose faces under cover give most, its faces' mask and power.
  if (writes && lid == 0u) {
    var power: array<vec3<f32>, 4>;
    var mask: array<u32, 4>;
    for (var k = 0u; k < ${VOLUME_BRICK_VOLUME}u; k++) {
      let part = sun_faces[k];
      if (part.w < 0.0) { continue; }
      let pl = u32(part.w);
      let cc = brick_cell(b.xyz, k);
      power[pl] = power[pl] + part.xyz;
      mask[pl] = mask[pl] | (1u << (u32(cc[t1] & 3) + 4u * u32(cc[t2] & 3)));
    }
    var best = 4u;
    for (var pl = 0u; pl < 4u; pl++) {
      let e = sun_grey(power[pl]);
      if (e > 0.0 && (best == 4u || e > sun_grey(power[best]))) { best = pl; }
    }
    var rec = vec4<u32>(0u);
    if (best < 4u) { rec = vec4<u32>(mask[best] | (best << 16u) | ((face & 1u) << 18u), bitcast<vec3<u32>>(power[best])); }
    sun_records[u32(b.w) * SUN_RECORDS + axis] = rec;
  }
  // This thread's candidates (two of the box's records), weighed for this face, packed with their numbers.
  var mine = array<u32, 2>(0u, 0u);
  var mine_rec: array<vec4<u32>, 2>;
  var mine_at: array<vec4<i32>, 2>;
  if (aim) {
    for (var j = 0u; j < 2u; j++) {
      let i = lid + j * ${VOLUME_WORKGROUP}u;
      if (i >= SUN_CANDIDATES) { continue; }
      let o = sun_candidate(i);
      let nb = b.xyz + o.xyz;
      let s = volume_slot(nb * 4);
      if (s == 0u) { continue; }
      let rec = sun_records[(s - 1u) * SUN_RECORDS + u32(o.w)];
      mine_at[j] = vec4<i32>(nb, o.w);
      mine_rec[j] = rec;
      mine[j] = sun_pack(sun_weight(rec, nb, u32(o.w), b.xyz, face), i);
    }
  }
  workgroupBarrier();
  // The picks: the highest packed weight taken a round at a time; the thread holding it writes the pick.
  for (var k = 0u; k < SUN_PICKS; k++) {
    let top = max(mine[0], mine[1]);
    if (top != 0u) { atomicMax(&sun_best[k], top); }
    workgroupBarrier();
    let won = atomicLoad(&sun_best[k]);
    for (var j = 0u; j < 2u; j++) {
      if (won == 0u || mine[j] != won) { continue; }
      mine[j] = 0u;
      sun_pick_brick[k] = mine_at[j];
      sun_pick_rec[k] = mine_rec[j];
    }
  }
  if (lid == 0u) {
    var n = 0u;
    for (var k = 0u; k < SUN_PICKS; k++) { if (atomicLoad(&sun_best[k]) != 0u) { n = k + 1u; } }
    sun_pick_count = n;
  }
  workgroupBarrier();
  let sgn = select(1.0, -1.0, (face & 1u) == 1u);
  let rays = u32(params.dims.w);
  // This brick's own lamp list (its slot's).
  let own = u32(b.w) * ${listWords}u;
  // This thread's holding cell and lane: ray r of a face goes to lane r mod the lanes, its number in the brick's
  // sequence unchanged (the CPU twin is volumeWorkgroupSums).
  let slot = lid / ${VOLUME_RAY_LANES}u;
  let lane = lid % ${VOLUME_RAY_LANES}u;
  var part = vec3<f32>(0.0);
  if (slot < held_count) {
    let c = brick_cell(b.xyz, held_cells[slot]);
    let origin = (vec3<f32>(c) + 0.5) * (CELL_M * f32(1 << level));
    let h = hash3(c, face + 8u * level);
    let j = vec2<f32>(f32(h & 0xffffu), f32(h >> 16u)) / 65536.0;
    // A cell under cover casts one ray more, aimed at the picks, and its rays leave the picks' faces' sun to it.
    let aims = cell_cover[held_cells[slot]] == 1u && sun_pick_count > 0u;
    for (var r = lane; r < rays; r += ${VOLUME_RAY_LANES}u) {
      let k = f32(u32(info.y) * rays + r);
      let u = fract(j + k * vec2<f32>(${VOLUME_RAY_STEP[0]}, ${VOLUME_RAY_STEP[1]}));
      // The ray's area-light point: the same sequence turned and offset, so it covers a light over a face's updates.
      let xi = fract(u.yx + vec2<f32>(0.3819660113, 0.6180339887));
      let rr = sqrt(u.x);
      let th = 2.0 * PI * u.y;
      var d = vec3<f32>(0.0);
      d[axis] = sgn * sqrt(max(1.0 - u.x, 0.0));
      d[t1] = rr * cos(th);
      d[t2] = rr * sin(th);
      part = part + ray_radiance(origin, normalize(d), xi, own, aims);
    }
    // The aimed ray on the lane the face's next ray would take (the twin is volumeWorkgroupEstimates): its own
    // sequence, one point an update, the pick from its first number.
    if (lane == rays % ${VOLUME_RAY_LANES}u) {
      var shot = vec4<f32>(0.0);
      if (aims) {
        let ha = hash3(c, face + ${VOLUME_SUN_AIM_HASH}u);
        let ja = vec2<f32>(f32(ha & 0xffffu), f32(ha >> 16u)) / 65536.0;
        let ua = fract(ja + f32(u32(info.y)) * vec2<f32>(${VOLUME_RAY_STEP[0]}, ${VOLUME_RAY_STEP[1]}));
        var face_n = vec3<f32>(0.0);
        face_n[axis] = sgn;
        shot = sun_aimed(origin, face_n, ua.x, fract(ua.yx + vec2<f32>(0.3819660113, 0.6180339887)));
      }
      aimed[slot] = shot;
    }
  }
  lane_sums[lid] = part;
  workgroupBarrier();
  // Each cell's own thread writes it: 0 where it holds no light, else its lanes' sums in lane order over the rays cast
  // as any, its aimed ray's light, blended, filtered.
  if (lid >= ${VOLUME_BRICK_VOLUME}u) { return; }
  let cell = lid;
  let c = brick_cell(b.xyz, cell);
  let at = pool_at(u32(b.w), cell, face);
  if (cell_holds[cell] == 0u) {
    textureStore(pool, at, vec4<u32>(0u));
    return;
  }
  let first = cell_rank[cell] * ${VOLUME_RAY_LANES}u;
  var sum = lane_sums[first];
  for (var k = 1u; k < ${VOLUME_RAY_LANES}u; k++) { sum = sum + lane_sums[first + k]; }
  let origin = (vec3<f32>(c) + 0.5) * (CELL_M * f32(1 << level));
  let h = hash3(c, face + 8u * level);
  let j = vec2<f32>(f32(h & 0xffffu), f32(h >> 16u)) / 65536.0;
  var est = sum * (PI / f32(max(rays, 1u))) + aimed[cell_rank[cell]].xyz;
${glow ? `  if (params.levels.y != 0u) {
    var face_n = vec3<f32>(0.0);
    face_n[axis] = sgn;
    // One point of each emitter an update, the face's own sequence moving it over the emitter's rectangle.
    est = est + glow_direct(origin, face_n, own, fract(j.yx + f32(u32(info.y)) * vec2<f32>(${VOLUME_RAY_STEP[0]}, ${VOLUME_RAY_STEP[1]})));
  }` : ''}
  let old = textureLoad(pool, at).x;
  let blend = bitcast<f32>(info.x);
  // What the estimate is blended into: the face's light as held, and at a brick's first update after a start what it
  // starts from (voxel-light-volume-start.ts): its own light from before a restart, or, a new brick (its slot holding
  // another's light), its coarser levels' light at the cell; with neither (a cell newly open), the estimate replaces.
  var was = est;
  if ((u32(info.z) & ${VOLUME_LIST_SEEDED}u) != 0u) {
    let seed = volume_start_seed(level, c, face);
    if (seed.w > 0.0) { was = seed.xyz; }
  } else if (old != 0u && blend < 1.0) { was = volume_decode(old); }
  var v = mix(was, est, blend);
  // The filter (every level, from a brick's second update; voxel-light-volume-filter.ts): the same face of the four
  // cells beside it along the surface that hold light with a solid behind their face where this one has one and on
  // its side of the cover (the tile), each against this face's own light as held (the same age), with the share the
  // rays its brick's faces hold leave it. Their words are this dispatch's or the last one's, whichever the GPU reads
  // first; a brick in its first update is not in the index yet.
  let share = bitcast<f32>(info.w);
  if (share > 0.0) {
    let l = c - b.xyz * 4;
    let mine = filter_tile[filter_tile_index(l, axis)];
    var nsum = vec3<f32>(0.0);
    var nn = 0.0;
    for (var k = 0u; k < 4u; k++) {
      var d = vec3<i32>(0);
      d[select(t1, t2, k >= 2u)] = select(1, -1, (k & 1u) == 1u);
      if (filter_tile[filter_tile_index(l + d, axis)] != mine) { continue; }
      let w = volume_level_word(level, c + d, face);
      if (w != 0u) {
        nsum = nsum + volume_decode(w);
        nn = nn + 1.0;
      }
    }
    v = max(v + share * (nsum - nn * was) / (1.0 + share * nn), vec3<f32>(0.0));
  }
  textureStore(pool, at, vec4<u32>(volume_encode(v), 0u, 0u, 0u));
}
`;
}

/** Threads a workgroup of the lamp lists' build and count. */
export const VOLUME_LAMP_LIST_WORKGROUP = 64;
/** u32 words of the lists' build parameters (jobs, lamps, slots, pad). */
export const VOLUME_LAMP_LIST_PARAM_WORDS = 4;
/** u32 words of the lists' counts: bricks listing a lamp, lamps listed, the most lamps reaching one brick, bricks over, lamps dropped. */
export const VOLUME_LAMP_LIST_STAT_WORDS = 8;

/**
 * The lamp lists' build (entry point `build`), for lists of `entries` lamps: one invocation a job, a job a brick and its
 * slot (x, y, z, and the slot with the brick's level over its low 24 bits), or a slot to clear (w = −1 − slot). It tests
 * every lamp of the table against the brick's box (its reach sphere meets the box, and a spot's cone or a one-sided area
 * light's front meets it: `lamp_faces_brick`), keeps the `entries` that are strongest while more reach it (the weakest
 * goes, the latest of equals), then lets the weakest kept go while what is left out stays under
 * `VOLUME_LAMP_NEGLIGIBLE` of the brick's lamp light, and writes them by index with the count listed and the count
 * reaching it. The CPU reference is `volumeBrickLamps`. The count (entry point `count`): every slot's list summed into
 * the counts the volume's diagnostics show (bricks over: a full list that left lamps out; lamps dropped from them;
 * lamps left out as negligible), one invocation a slot.
 */
export function volumeLampListWgsl(entries: number): string {
  return /* wgsl */ `
struct ListParams {
  jobs: u32,
  lamps: u32,
  slots: u32,
  pad: u32,
}
@group(0) @binding(0) var<uniform> lp: ListParams;
@group(0) @binding(1) var<storage, read> jobs: array<vec4<i32>>;
@group(0) @binding(2) var<storage, read> lamps: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read_write> lists: array<u32>;
@group(0) @binding(4) var<storage, read_write> counts: array<atomic<u32>>;

const ENTRIES: u32 = ${entries}u;
const WORDS: u32 = ${entries + 2}u;
const BRICK_M: f32 = ${VOLUME_BRICK_M.toFixed(1)};
const NEGLIGIBLE: f32 = ${VOLUME_LAMP_NEGLIGIBLE};

/** The CPU twin is volumeLampStrength. */
fn lamp_strength(a: vec4<f32>, b: vec4<f32>, d: f32) -> f32 {
  let t = d / a.w;
  let w = clamp(1.0 - t * t * t * t, 0.0, 1.0);
  return max(b.x, max(b.y, b.z)) * w * w / max(pow(max(d, 0.1), b.w), 0.01);
}

/** Whether lamp i can light the box lo … lo + size past its reach's test (a spot's cone, a one-sided area light's front). The CPU twin is volumeLampFacesBrick. */
fn lamp_faces_brick(i: u32, lo: vec3<f32>, size: f32) -> bool {
  let a = lamps[${VOLUME_LAMP_VEC4S}u * i];
  let c = lamps[${VOLUME_LAMP_VEC4S}u * i + 2u];
  let field = u32(c.w);
  let kind = field & 3u;
  if (kind == ${CLUSTER_POINT}u || (kind >= ${CLUSTER_RECT}u && (field & ${CLUSTER_TWO_SIDED}u) != 0u)) { return true; }
  let h = size * 0.5;
  let v = lo + vec3<f32>(h) - a.xyz;
  let along = dot(v, c.xyz);
  if (kind >= ${CLUSTER_RECT}u) { return along + h * (abs(c.x) + abs(c.y) + abs(c.z)) > 0.0; }
  let d = length(v);
  let rb = h * 1.7320508;
  if (d <= rb) { return true; }
  let theta = acos(clamp(along / d, -1.0, 1.0));
  return theta - asin(rb / d) < acos(clamp(lamps[${VOLUME_LAMP_VEC4S}u * i + 3u].w, -1.0, 1.0));
}

@compute @workgroup_size(${VOLUME_LAMP_LIST_WORKGROUP})
fn build(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= lp.jobs) { return; }
  let job = jobs[gid.x];
  if (job.w < 0) {
    let base = u32(-job.w - 1) * WORDS;
    lists[base] = 0u;
    lists[base + 1u] = 0u;
    return;
  }
  let base = (u32(job.w) & 0xffffffu) * WORDS;
  let size = BRICK_M * f32(1u << (u32(job.w) >> 24u));
  let lo = vec3<f32>(job.xyz) * size;
  let hi = lo + vec3<f32>(size);
  var ids: array<u32, ${entries}>;
  var sc: array<f32, ${entries}>;
  var n = 0u;
  var total = 0u;
  var sum = 0.0;
  // What the lamps not kept give (those past the list's size).
  var rest = 0.0;
  for (var i = 0u; i < lp.lamps; i++) {
    let a = lamps[${VOLUME_LAMP_VEC4S}u * i];
    let g = max(max(lo - a.xyz, a.xyz - hi), vec3<f32>(0.0));
    let d2 = dot(g, g);
    if (!(d2 < a.w * a.w) || !lamp_faces_brick(i, lo, size)) { continue; }
    total = total + 1u;
    let s = lamp_strength(a, lamps[${VOLUME_LAMP_VEC4S}u * i + 1u], sqrt(d2));
    sum = sum + s;
    if (n < ENTRIES) {
      ids[n] = i;
      sc[n] = s;
      n = n + 1u;
      continue;
    }
    var w = 0u;
    for (var k = 1u; k < ENTRIES; k++) {
      if (sc[k] < sc[w] || (sc[k] == sc[w] && ids[k] > ids[w])) { w = k; }
    }
    if (s > sc[w]) {
      rest = rest + sc[w];
      ids[w] = i;
      sc[w] = s;
    } else {
      rest = rest + s;
    }
  }
  // Strongest first (equal strengths: the lower index), then the weakest go while what is left out stays negligible.
  for (var k = 1u; k < n; k++) {
    let v = ids[k];
    let vs = sc[k];
    var j = k;
    while (j > 0u && (sc[j - 1u] < vs || (sc[j - 1u] == vs && ids[j - 1u] > v))) {
      ids[j] = ids[j - 1u];
      sc[j] = sc[j - 1u];
      j = j - 1u;
    }
    ids[j] = v;
    sc[j] = vs;
  }
  while (n > 0u && rest + sc[n - 1u] <= NEGLIGIBLE * sum) {
    n = n - 1u;
    rest = rest + sc[n];
  }
  // By index, as the CPU's rule lists them.
  for (var k = 1u; k < n; k++) {
    let v = ids[k];
    var j = k;
    while (j > 0u && ids[j - 1u] > v) {
      ids[j] = ids[j - 1u];
      j = j - 1u;
    }
    ids[j] = v;
  }
  lists[base] = n;
  lists[base + 1u] = total;
  for (var k = 0u; k < n; k++) { lists[base + 2u + k] = ids[k]; }
}

@compute @workgroup_size(${VOLUME_LAMP_LIST_WORKGROUP})
fn count(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= lp.slots) { return; }
  let base = gid.x * WORDS;
  let n = lists[base];
  let total = lists[base + 1u];
  if (total == 0u) { return; }
  atomicAdd(&counts[0], 1u);
  atomicAdd(&counts[1], n);
  atomicMax(&counts[2], total);
  if (total > n && n == ENTRIES) {
    atomicAdd(&counts[3], 1u);
    atomicAdd(&counts[4], total - n);
  } else if (total > n) {
    atomicAdd(&counts[5], total - n);
  }
}
`;
}

/** Steps a walk of the update may take at most (the walk's own). */
export const VOLUME_WALK_STEPS = WALK_GPU_MAX_STEPS;
