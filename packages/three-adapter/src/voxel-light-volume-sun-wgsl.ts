/**
 * The update's WGSL for the sun's first bounce aimed at its source (voxel-light-volume-sun.ts is its CPU twin and says
 * what it does): the records' words read and written, a candidate weighed, a hit tested against the picks, and the
 * aimed ray. The update's entry point (voxel-light-volume-wgsl.ts) builds the records and the picks in its workgroup
 * from these.
 */
import { VOLUME_BRICK_M } from './voxel-light-volume-layout';
import { VOLUME_SUN_CANDIDATES, VOLUME_SUN_FACE_POINTS, VOLUME_SUN_PACK_BITS, VOLUME_SUN_PICKS, VOLUME_SUN_REACH_BRICKS, VOLUME_SUN_RECORDS, VOLUME_SUN_SIDE } from './voxel-light-volume-sun';

/**
 * The helpers (after the update's `volume_slot`, `volume_pass` and `glow_form_factor`; the picks live in the entry
 * point's workgroup memory: `sun_pick_brick` (brick, axis), `sun_pick_rec` (the record's words), `sun_pick_count`).
 */
export const VOLUME_SUN_WGSL = /* wgsl */ `
const SUN_RECORDS: u32 = ${VOLUME_SUN_RECORDS}u;
const SUN_PICKS: u32 = ${VOLUME_SUN_PICKS}u;
const SUN_CANDIDATES: u32 = ${VOLUME_SUN_CANDIDATES}u;
const SUN_SIDE: i32 = ${VOLUME_SUN_SIDE};
const SUN_REACH: i32 = ${VOLUME_SUN_REACH_BRICKS};
const SUN_PACK_MASK: u32 = ${(1 << VOLUME_SUN_PACK_BITS) - 1}u;
const SUN_FACE_POINTS: u32 = ${VOLUME_SUN_FACE_POINTS}u;

struct SunRect {
  c: vec3<f32>,
  u: vec3<f32>,
  v: vec3<f32>,
  area: f32,
}

/** A record's faces' bounding rectangle in its plane (the twin is volumeSunRect). */
fn sun_rect(b: vec3<i32>, axis: u32, word: u32) -> SunRect {
  let mask = word & 0xffffu;
  let plane = (word >> 16u) & 3u;
  let negative = ((word >> 18u) & 1u) == 1u;
  let t1 = (axis + 1u) % 3u;
  let t2 = (axis + 2u) % 3u;
  // The columns along the first tangent and the rows along the second that hold a face.
  let cols = (mask | (mask >> 4u) | (mask >> 8u) | (mask >> 12u)) & 15u;
  var rows = 0u;
  for (var r = 0u; r < 4u; r++) { if (((mask >> (4u * r)) & 15u) != 0u) { rows = rows | (1u << r); } }
  let lo = vec2<f32>(f32(firstTrailingBit(cols)), f32(firstTrailingBit(rows)));
  let hi = vec2<f32>(f32(firstLeadingBit(cols)), f32(firstLeadingBit(rows)));
  var s: SunRect;
  s.c[axis] = (f32(b[axis] * 4 + i32(plane)) + select(0.0, 1.0, negative)) * 0.5;
  s.c[t1] = (f32(b[t1] * 8) + lo.x + hi.x + 1.0) * 0.25;
  s.c[t2] = (f32(b[t2] * 8) + lo.y + hi.y + 1.0) * 0.25;
  let hu = (hi.x - lo.x + 1.0) * 0.25;
  let hv = (hi.y - lo.y + 1.0) * 0.25;
  s.u = vec3<f32>(0.0);
  s.v = vec3<f32>(0.0);
  s.u[t1] = hu;
  s.v[t2] = select(hv, -hv, negative);
  s.area = 4.0 * hu * hv;
  return s;
}

fn sun_grey(c: vec3<f32>) -> f32 {
  return (c.x + c.y + c.z) / 3.0;
}

/** Candidate i's brick offset (z fastest) and axis (the twin is volumeSunCandidate). */
fn sun_candidate(i: u32) -> vec4<i32> {
  let k = i32(i / 3u);
  return vec4<i32>(k / (SUN_SIDE * SUN_SIDE) - SUN_REACH, (k / SUN_SIDE) % SUN_SIDE - SUN_REACH, k % SUN_SIDE - SUN_REACH, i32(i % 3u));
}

/** A record's weight for face f of brick b (0: not a candidate; the twin is volumeSunWeight). */
fn sun_weight(rec: vec4<u32>, rb: vec3<i32>, axis: u32, b: vec3<i32>, f: u32) -> f32 {
  let g = axis * 2u + ((rec.x >> 18u) & 1u);
  let lum = sun_grey(bitcast<vec3<f32>>(rec.yzw));
  if (g == f || !(lum > 0.0) || (rec.x & 0xffffu) == 0u) { return 0.0; }
  let half = ${(VOLUME_BRICK_M / 2).toFixed(1)};
  let d = sun_rect(rb, axis, rec.x).c - (vec3<f32>(b) * ${VOLUME_BRICK_M.toFixed(1)} + vec3<f32>(half));
  if (d[f >> 1u] * select(1.0, -1.0, (f & 1u) == 1u) < -half) { return 0.0; }
  if (-d[axis] * select(1.0, -1.0, (g & 1u) == 1u) < -half) { return 0.0; }
  return lum / (dot(d, d) + 1.0);
}

/** A weight packed with its candidate's number in its low bits (0: none; the twin is volumeSunPack). */
fn sun_pack(w: f32, i: u32) -> u32 {
  let top = bitcast<u32>(w) & ~SUN_PACK_MASK;
  return select(top | i, 0u, top == 0u);
}

/** Whether a hit at the face of open cell air facing face is one a pick counts (the twin is volumeSunPicked). */
fn sun_picked(air: vec3<i32>, face: u32) -> bool {
  let axis = face >> 1u;
  let bit = 1u << (u32(air[(axis + 1u) % 3u] & 3) + 4u * u32(air[(axis + 2u) % 3u] & 3));
  for (var k = 0u; k < sun_pick_count; k++) {
    let pb = sun_pick_brick[k];
    let w = sun_pick_rec[k].x;
    if (u32(pb.w) != axis || ((w >> 18u) & 1u) != (face & 1u) || ((w >> 16u) & 3u) != u32(air[axis] & 3) || (w & bit) == 0u) { continue; }
    if (all(pb.xyz == (air >> vec3<u32>(2u)))) { return true; }
  }
  return false;
}

/**
 * The aimed ray of a cell's face at p facing n, at the picks: xyz its light, w 1; w 0 where no pick lights the face
 * (the ray is then cast as any). The twin is volumeSunAimed.
 */
fn sun_aimed(p: vec3<f32>, n: vec3<f32>, pick: f32, xi: vec2<f32>) -> vec4<f32> {
  let count = sun_pick_count;
  var lights: array<vec3<f32>, ${VOLUME_SUN_PICKS}>;
  var total = 0.0;
  for (var k = 0u; k < count; k++) {
    let pb = sun_pick_brick[k];
    let rec = sun_pick_rec[k];
    let r = sun_rect(pb.xyz, u32(pb.w), rec.x);
    let f = glow_form_factor(p, n, r.c, r.u, r.v) / max(r.area, 1e-8);
    lights[k] = select(vec3<f32>(0.0), bitcast<vec3<f32>>(rec.yzw) * (PI * f), f > 0.0);
    total = total + sun_grey(lights[k]);
  }
  if (!(total > 0.0)) { return vec4<f32>(0.0); }
  var at = pick * total;
  var i = 0u;
  for (; i + 1u < count; i++) {
    let g = sun_grey(lights[i]);
    if (at < g) { break; }
    at = at - g;
  }
  while (i > 0u && !(sun_grey(lights[i]) > 0.0)) { i = i - 1u; }
  let e = lights[i];
  let share = sun_grey(e) / total;
  let pb = sun_pick_brick[i];
  let rec = sun_pick_rec[i];
  let r = sun_rect(pb.xyz, u32(pb.w), rec.x);
  var lift = vec3<f32>(0.0);
  lift[u32(pb.w)] = select(0.01, -0.01, ((rec.x >> 18u) & 1u) == 1u);
  let s = r.c + r.u * (2.0 * xi.x - 1.0) + r.v * (2.0 * xi.y - 1.0) + lift - p;
  let ds = length(s);
  var tr = 1.0;
  if (ds > 1e-3) { tr = volume_pass(p, s / ds, ds); }
  return vec4<f32>(e * (tr / share), 1.0);
}

/** Whether open cell c of \`level\` lies under cover: a walk straight up from its centre stops within the rays' reach (the twin is volumeSunCovered). */
fn sun_covered(level: u32, c: vec3<i32>) -> bool {
  return !(volume_pass((vec3<f32>(c) + 0.5) * (CELL_M * f32(1 << level)), vec3<f32>(0.0, 1.0, 0.0), params.misc.x) > 0.0);
}

/**
 * Open cell c's face against facing g (toward the sun) as part of its brick's record: xyz its light given off × its
 * area, w its plane (the cell's place along the axis in its brick); w -1 where it is open to the sky, no solid lies
 * behind it or no point of it is lit.
 */
fn sun_face(c: vec3<i32>, g: u32, covered: bool) -> vec4<f32> {
  let axis = g >> 1u;
  let sgn = select(1.0, -1.0, (g & 1u) == 1u);
  let ns = params.sun_dir[axis] * sgn;
  var back = c;
  back[axis] = back[axis] - i32(sgn);
  if (!covered || params.sun_dir.w <= 0.5 || !(ns > 0.0) || !volume_solid(back)) { return vec4<f32>(0.0, 0.0, 0.0, -1.0); }
  let t1 = (axis + 1u) % 3u;
  let t2 = (axis + 2u) % 3u;
  var tr = 0.0;
  for (var k = 0u; k < SUN_FACE_POINTS; k++) {
    var q = (vec3<f32>(c) + 0.5) * CELL_M;
    q[axis] = q[axis] - sgn * 0.25 + sgn * 0.01;
    q[t1] = q[t1] + select(-0.125, 0.125, (k & 1u) == 1u);
    q[t2] = q[t2] + select(-0.125, 0.125, (k & 2u) == 2u);
    tr = tr + volume_pass(q, params.sun_dir.xyz, params.sun_rgb.w);
  }
  if (!(tr > 0.0)) { return vec4<f32>(0.0, 0.0, 0.0, -1.0); }
  let lit = ns * tr * ${(0.25 / (VOLUME_SUN_FACE_POINTS * Math.PI)).toPrecision(9)};
  return vec4<f32>(volume_albedo(c) * params.sun_rgb.xyz * lit, f32(c[axis] & 3));
}
`;
