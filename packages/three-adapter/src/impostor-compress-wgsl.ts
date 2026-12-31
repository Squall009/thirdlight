/**
 * An impostor's drawn atlas (impostor.ts: colour with coverage, and normals, RGBA8 each) in blocks of 4 × 4 texels, in
 * a compute pass (impostor-compress.ts runs it, a dispatch a mip level): 16 bytes a block for the colour (BC7) and 16
 * for the normals (BC5), a quarter of what was drawn.
 *
 * What was drawn is summed over nothing (zero); here the colour and the normal are divided by the coverage first, and a
 * texel that shows nothing asks for nothing: what stands there is what suits its block, so a block at a leaf's edge
 * spends its bits on the leaf. The quad weighs each read by its coverage.
 *
 * - **Colour**, the better of two for each block (summed square error, the colour's times the coverage). BC7 mode 6:
 *   one line through colour and coverage together, sixteen steps; for blocks inside a crown and small levels. Mode 5: a
 *   line of four steps through the colour and another through the coverage, so an edge between leaf and nothing stays
 *   as sharp as drawn. A line runs along the texels' main axis (their covariance's, by powers), its ends fitted twice
 *   to the steps the texels took (least squares).
 * - **Normals**: a direction on the octahedron laid flat (y up in its middle), each of its two numbers a line of eight
 *   steps of its own. Neighbouring leaves face anywhere, which no one line through space follows.
 */

/** Blocks a side a workgroup compresses. */
export const COMPRESS_GROUP = 8;

export const IMPOSTOR_COMPRESS_WGSL = /* wgsl */ `
struct Level { blocks: vec2u, rowBlocks: u32, most: u32 }
@group(0) @binding(0) var drawnColour: texture_2d<f32>;
@group(0) @binding(1) var drawnNormal: texture_2d<f32>;
@group(0) @binding(2) var<storage, read_write> colours: array<vec4u>;
@group(0) @binding(3) var<storage, read_write> normals: array<vec4u>;
@group(0) @binding(4) var<uniform> level: Level;

const FINE = array<f32, 16>(0, 4, 9, 13, 17, 21, 26, 30, 34, 38, 43, 47, 51, 55, 60, 64);
const COARSE = array<f32, 16>(0, 21, 43, 64, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0);

struct End { bits: vec4u, low: u32, value: vec4f }
struct Line { a: End, b: End, steps: array<u32, 16>, error: f32 }

// Colour (0 to 255) and coverage (0 to 255), and how much each texel's colour counts.
var<private> texels: array<vec4f, 16>;
var<private> counts: array<f32, 16>;

fn stepOf(i: u32, fine: bool) -> f32 { return select(COARSE[i], FINE[i], fine); }

// An end of the line as it can be stored: 7 bits a channel and, for the fine line, a lowest bit all four share.
fn stored(v: vec4f, fine: bool) -> End {
  if (!fine) {
    let bits = vec4u(clamp(round(v * (127.0 / 255.0)), vec4f(0), vec4f(127)));
    return End(bits, 0u, vec4f((bits << vec4u(1u)) | (bits >> vec4u(6u))));
  }
  var best: End;
  var least = 1e30;
  for (var low = 0u; low < 2u; low++) {
    let bits = clamp(round((v - f32(low)) * 0.5), vec4f(0), vec4f(127));
    let value = bits * 2 + f32(low);
    let d = value - v;
    let error = dot(d, d);
    if (error < least) { least = error; best = End(vec4u(bits), low, value); }
  }
  return best;
}

// The coarse line is the colour's alone.
fn weighed(d: vec4f, i: u32, fine: bool) -> f32 { return dot(d.rgb, d.rgb) * counts[i] + select(0.0, d.a * d.a, fine); }

fn tried(from_: vec4f, to: vec4f, fine: bool) -> Line {
  var t: Line;
  t.a = stored(from_, fine);
  t.b = stored(to, fine);
  let last = select(3, 15, fine);
  let line = (t.b.value - t.a.value) * vec4f(1, 1, 1, select(0.0, 1.0, fine));
  let long = max(dot(line, line), 1e-6);
  for (var i = 0u; i < 16u; i++) {
    let near = i32(round(clamp(dot(texels[i] - t.a.value, line) / long, 0, 1) * f32(last)));
    var least = 1e30;
    // (The steps are not quite even: the ones beside the nearest are looked at too.)
    for (var s = max(near - 1, 0); s <= min(near + 1, last); s++) {
      let w = stepOf(u32(s), fine);
      let error = weighed(floor(((64 - w) * t.a.value + w * t.b.value + 32) / 64) - texels[i], i, fine);
      if (error < least) { least = error; t.steps[i] = u32(s); }
    }
    t.error += least;
  }
  return t;
}

// The ends that fit the texels best at the steps they took.
fn fitted(t: Line, fine: bool) -> Line {
  var aa = 0.0; var ab = 0.0; var bb = 0.0;
  var ta = vec4f(0); var tb = vec4f(0);
  for (var i = 0u; i < 16u; i++) {
    let b = stepOf(t.steps[i], fine) / 64;
    let a = 1 - b;
    let n = select(counts[i], 1.0, fine);
    aa += n * a * a; ab += n * a * b; bb += n * b * b;
    ta += n * a * texels[i]; tb += n * b * texels[i];
  }
  let det = aa * bb - ab * ab;
  if (abs(det) < 1e-4) { return t; }
  let next = tried(clamp((ta * bb - tb * ab) / det, vec4f(0), vec4f(255)), clamp((tb * aa - ta * ab) / det, vec4f(0), vec4f(255)), fine);
  if (next.error < t.error) { return next; }
  return t;
}

fn along(fine: bool) -> Line {
  let used = vec4f(1, 1, 1, select(0.0, 1.0, fine));
  var mean = vec4f(0);
  var all = 0.0;
  for (var i = 0u; i < 16u; i++) { let n = select(counts[i], 1.0, fine); mean += texels[i] * n; all += n; }
  mean /= max(all, 1e-6);
  var spread = mat4x4f();
  for (var i = 0u; i < 16u; i++) {
    let d = (texels[i] - mean) * used;
    spread += mat4x4f(d * d.x, d * d.y, d * d.z, d * d.w) * select(counts[i], 1.0, fine);
  }
  // From the channel that spreads most, so the start is never square to the axis.
  let own = vec4f(spread[0][0], spread[1][1], spread[2][2], spread[3][3]);
  let most = max(max(own.x, own.y), max(own.z, own.w));
  var axis = select(select(select(spread[3], spread[2], own.z == most), spread[1], own.y == most), spread[0], own.x == most);
  for (var k = 0; k < 6; k++) {
    let long = length(axis);
    if (long < 1e-6) { break; }
    axis = spread * (axis / long);
  }
  let long = length(axis);
  axis = select(vec4f(0), axis / max(long, 1e-6), long > 1e-6);
  var least = 0.0; var greatest = 0.0;
  for (var i = 0u; i < 16u; i++) {
    if (!fine && counts[i] <= 0) { continue; }
    let at = dot(texels[i] - mean, axis);
    least = min(least, at); greatest = max(greatest, at);
  }
  return fitted(fitted(tried(clamp(mean + axis * least, vec4f(0), vec4f(255)), clamp(mean + axis * greatest, vec4f(0), vec4f(255)), fine), fine), fine);
}

// Mode 6. (The first texel's step is stored without its highest bit: a line is turned where that is set.)
fn joined(t: Line) -> vec4u {
  var a = t.a; var b = t.b;
  var flip = 0u;
  if (t.steps[0] > 7u) { a = t.b; b = t.a; flip = 15u; }
  var w: vec4u;
  w.x = 0x40u | (a.bits.r << 7u) | (b.bits.r << 14u) | (a.bits.g << 21u) | (b.bits.g << 28u);
  w.y = (b.bits.g >> 4u) | (a.bits.b << 3u) | (b.bits.b << 10u) | (a.bits.a << 17u) | (b.bits.a << 24u) | (a.low << 31u);
  w.z = b.low | ((t.steps[0] ^ flip) << 1u);
  for (var i = 1u; i < 8u; i++) { w.z |= (t.steps[i] ^ flip) << (i * 4u); }
  for (var i = 8u; i < 16u; i++) { w.w |= (t.steps[i] ^ flip) << ((i - 8u) * 4u); }
  return w;
}

struct Coverage { a: u32, b: u32, steps: array<u32, 16>, error: f32 }

fn coverage() -> Coverage {
  var c: Coverage;
  var least = 255.0; var greatest = 0.0;
  for (var i = 0u; i < 16u; i++) { least = min(least, texels[i].a); greatest = max(greatest, texels[i].a); }
  c.a = u32(least); c.b = u32(greatest);
  for (var i = 0u; i < 16u; i++) {
    var best = 1e30;
    for (var s = 0u; s < 4u; s++) {
      let d = floor(((64 - COARSE[s]) * least + COARSE[s] * greatest + 32) / 64) - texels[i].a;
      if (d * d < best) { best = d * d; c.steps[i] = s; }
    }
    c.error += best;
  }
  return c;
}

// Mode 5.
fn apart(t: Line, c: Coverage) -> vec4u {
  var a = t.a; var b = t.b;
  var flip = 0u;
  if (t.steps[0] > 1u) { a = t.b; b = t.a; flip = 3u; }
  var ca = c.a; var cb = c.b;
  var turn = 0u;
  if (c.steps[0] > 1u) { ca = c.b; cb = c.a; turn = 3u; }
  var w: vec4u;
  w.x = 0x20u | (a.bits.r << 8u) | (b.bits.r << 15u) | (a.bits.g << 22u) | (b.bits.g << 29u);
  w.y = (b.bits.g >> 3u) | (a.bits.b << 4u) | (b.bits.b << 11u) | (ca << 18u) | (cb << 26u);
  w.z = (cb >> 6u) | ((t.steps[0] ^ flip) << 2u);
  w.w = (c.steps[0] ^ turn) << 1u;
  for (var i = 1u; i < 16u; i++) {
    let s = t.steps[i] ^ flip;
    w.z |= s << (2u * i + 1u);
    w.w |= (c.steps[i] ^ turn) << (2u * i);
    if (i == 15u) { w.w |= s >> 1u; }
  }
  return w;
}

// One number of the normals (0 to 255), where a texel shows something.
fn number(v: array<f32, 16>) -> vec2u {
  var least = 255.0; var greatest = 0.0;
  for (var i = 0u; i < 16u; i++) { if (counts[i] > 0) { least = min(least, v[i]); greatest = max(greatest, v[i]); } }
  let a = round(greatest); let b = round(least);
  if (a <= b) { return vec2u(u32(clamp(b, 0, 255)) * 257u, 0u); }
  var w = vec2u(u32(a) | (u32(b) << 8u), 0u);
  for (var i = 0u; i < 16u; i++) {
    let down = u32(round(clamp((a - v[i]) / (a - b), 0, 1) * 7));
    // (Of the eight steps the ends are the first two.)
    let s = select(select(down + 1u, 1u, down == 7u), 0u, down == 0u);
    let at = 16u + 3u * i;
    if (at < 32u) { w.x |= s << at; }
    if (at >= 32u) { w.y |= s << (at - 32u); } else if (at > 29u) { w.y |= s >> (32u - at); }
  }
  return w;
}

fn flat_(n: vec3f) -> vec2f {
  let p = n / max(abs(n.x) + abs(n.y) + abs(n.z), 1e-6);
  let turned = (1 - abs(p.zx)) * select(vec2f(-1), vec2f(1), p.xz >= vec2f(0));
  return select(turned, p.xz, p.y >= 0) * 127.5 + 127.5;
}

@compute @workgroup_size(${COMPRESS_GROUP}, ${COMPRESS_GROUP})
fn main(@builtin(global_invocation_id) id: vec3u) {
  if (any(id.xy >= level.blocks)) { return; }
  var mean = vec3f(0);
  var all = 0.0;
  var facing: array<vec2f, 16>;
  for (var i = 0u; i < 16u; i++) {
    // (A level smaller than a block repeats its last texel.)
    let at = min(id.xy * 4u + vec2u(i % 4u, i / 4u), vec2u(level.most));
    let c = textureLoad(drawnColour, at, 0);
    counts[i] = c.a;
    let shown = 1 / max(c.a, 1e-3);
    texels[i] = vec4f(min(c.rgb * shown, vec3f(1)) * 255, round(c.a * 255));
    facing[i] = flat_(textureLoad(drawnNormal, at, 0).rgb * shown * 2 - 1);
    mean += texels[i].rgb * c.a;
    all += c.a;
  }
  let place = id.y * level.rowBlocks + id.x;
  if (all <= 0) {
    colours[place] = vec4u(0x40u, 0, 0, 0);
    normals[place] = vec4u(0x8080u, 0, 0x8080u, 0);
    return;
  }
  for (var i = 0u; i < 16u; i++) { if (counts[i] <= 0) { texels[i] = vec4f(mean / all, 0); } }
  let one = along(true);
  let two = along(false);
  let c = coverage();
  if (one.error <= two.error + c.error) { colours[place] = joined(one); } else { colours[place] = apart(two, c); }
  var u: array<f32, 16>; var v: array<f32, 16>;
  for (var i = 0u; i < 16u; i++) { u[i] = facing[i].x; v[i] = facing[i].y; }
  normals[place] = vec4u(number(u), number(v));
}
`;
