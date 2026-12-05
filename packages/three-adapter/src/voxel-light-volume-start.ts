/**
 * How the light volume shows a start (voxel-light-volume.ts): a brick that starts again (a look switched, an edit, a
 * lamp's change) or a brick new to the window (streamed in, never lit) is updated nearest the eye first, a few dozen a
 * frame, so whatever it shows until its updates come is on screen for seconds.
 *
 * - **A start blends.** A brick's first update after a start blends its estimate in by {@link VOLUME_START_BLEND} over
 *   what it starts from, never replaces it: a restarted brick's own light from before, a new brick's coarser levels'
 *   light at the cell ({@link volumeStartSeedCell}; with none held there, the estimate replaces as before). The old
 *   light counts as one estimate: under 1 % of it is left by the settle count (8 updates), and a lone first estimate's
 *   noise no longer shows as a step.
 * - **A jump of the sun or the sky scales what the bricks hold at once** ({@link volumeJumpScale}): every kept brick's
 *   light times the ratio of the light the terms known now give to what they gave (the sky's mean and the sun's bounce
 *   off the ground, colour by colour), in one pass over the pool ({@link volumeScaleWgsl}), so a switch from noon to
 *   night darkens the whole picture with the direct light instead of a front of change crossing it from the eye out.
 *   Only darker: a brightening jump keeps the old light (a lamp's bounce scaled up by a day's ratio would flash), and
 *   the start's blend brings it up as each brick is rewritten. A look's sky can arrive as steps the volume follows (its
 *   probe projects a blend in a second or two in versions), and a followed light lags by a few refreshes: what the
 *   steps darkened since the last scale is scaled in once it reaches {@link VOLUME_STEP_SCALE} (a sunset's slow fall
 *   a pass now and then, a look's night at once).
 */
import { SH_Y0, BOUNCE_ALBEDO } from './surface-probes';
import { VOLUME_LEVELS, VOLUME_POOL_WIDTH, volumeBlendWeight, volumeCellM, volumeDecode, volumeEncode, volumeWordsWgsl } from './voxel-light-volume-layout';

/** The weight a brick's first update after a start blends its estimate in by (the old light counts as one estimate). */
export const VOLUME_START_BLEND = volumeBlendWeight(1);

/** A listed brick's level word carries this bit when its first update starts from its coarser levels (a new brick). */
export const VOLUME_LIST_SEEDED = 256;

/**
 * The cell of coarser level `l` whose face `face` a new brick's cell `c` of `level` starts from: the one holding the
 * point half a cell of level `l` off the cell's centre toward the face's side (as the read takes a level's cells half
 * a cell off a surface), so a cell beside a wall reads the open side's coarse cell, not one the wall makes solid.
 */
export function volumeStartSeedCell(level: number, c: readonly number[], face: number, l: number): [number, number, number] {
  const m = volumeCellM(l);
  const out: [number, number, number] = [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    const n = a === face >> 1 ? ((face & 1) === 1 ? -1 : 1) : 0;
    out[a] = Math.floor(((c[a]! + 0.5) * volumeCellM(level) + n * 0.5 * m) / m);
  }
  return out;
}

/**
 * What a new brick's cell `c` of `level` starts from at face `face` (the CPU twin of the update's `volume_start_seed`):
 * the first coarser level holding light at its {@link volumeStartSeedCell} (`word(l, cell, face)`: 0 where none is held),
 * null where none does (the estimate replaces).
 */
export function volumeStartSeed(level: number, c: readonly number[], face: number, word: (l: number, cell: readonly number[], face: number) => number): [number, number, number] | null {
  for (let l = level + 1; l < VOLUME_LEVELS; l++) {
    const w = word(l, volumeStartSeedCell(level, c, face, l), face);
    if (w !== 0) return volumeDecode(w);
  }
  return null;
}

/** The update's start (WGSL, after the filter's helpers: `volume_level_word`): {@link volumeStartSeed}. */
export const VOLUME_START_WGSL = /* wgsl */ `
/** What a new brick's cell c of \`level\` starts from at face f: its coarser levels' light (w 1), or none (w 0). */
fn volume_start_seed(level: u32, c: vec3<i32>, f: u32) -> vec4<f32> {
  var n = vec3<f32>(0.0);
  n[f >> 1u] = select(1.0, -1.0, (f & 1u) == 1u);
  let p = (vec3<f32>(c) + 0.5) * (CELL_M * f32(1u << level));
  for (var l = level + 1u; l < ${VOLUME_LEVELS}u; l++) {
    let m = CELL_M * f32(1u << l);
    let w = volume_level_word(l, vec3<i32>(floor((p + n * (0.5 * m)) / m)), f);
    if (w != 0u) { return vec4<f32>(volume_decode(w), 1.0); }
  }
  return vec4<f32>(0.0);
}
`;

/** The sun and the sky as the update lights by them: the sky's radiance SH (band 0's RGB first) and the sun's words (toward it xyz, on, colour × intensity). */
export interface VolumeLightTerms {
  readonly sky: ArrayLike<number>;
  readonly sun: ArrayLike<number>;
}

/** The light the known terms give a face, colour by colour: the open sky's irradiance and the sun's bounce off level ground. */
function termsLight(t: VolumeLightTerms): [number, number, number] {
  const up = t.sun[3]! > 0 ? Math.max(0, t.sun[1]!) : 0;
  return [0, 1, 2].map((c) => Math.PI * SH_Y0 * Math.max(0, t.sky[c]!) + BOUNCE_ALBEDO * up * Math.max(0, t.sun[4 + c]!)) as [number, number, number];
}

/**
 * The scale a jump of the sun or the sky puts on every kept brick's light, colour by colour: what the terms known now
 * give over what they gave, never above 1 (a brightening jump keeps the old light: the module comment), 1 where the old
 * terms gave nothing (the first sky the volume sees).
 */
export function volumeJumpScale(was: VolumeLightTerms, now: VolumeLightTerms): [number, number, number] {
  const a = termsLight(was);
  const b = termsLight(now);
  return [0, 1, 2].map((c) => (a[c]! > 1e-6 ? Math.min(1, b[c]! / a[c]!) : 1)) as [number, number, number];
}

/** A followed light's darkening since the last scale is scaled in once some colour's scale falls under this. */
export const VOLUME_STEP_SCALE = 0.9;

/** A pool word scaled colour by colour (the CPU twin of the scale pass; 0, no light held, stays 0). */
export function volumeScaleWord(w: number, scale: readonly number[]): number {
  if (w === 0) return 0;
  const v = volumeDecode(w);
  return volumeEncode(v[0] * scale[0]!, v[1] * scale[1]!, v[2] * scale[2]!);
}

/** Threads a workgroup of the scale pass (along a pool row). */
export const VOLUME_SCALE_WORKGROUP = 64;

/**
 * The scale pass (one thread a pool texel of the rows the kept bricks' slots reach: the scale's RGB, the rows in
 * `rows.x`): {@link volumeScaleWord}. A word written by the encoder is never 0, so a scaled cell keeps holding light.
 */
export function volumeScaleWgsl(): string {
  return /* wgsl */ `
struct ScaleParams {
  scale: vec4<f32>,
  rows: vec4<u32>,
}
@group(0) @binding(0) var<uniform> sp: ScaleParams;
@group(0) @binding(1) var pool: texture_storage_2d<r32uint, read_write>;
${volumeWordsWgsl()}
@compute @workgroup_size(${VOLUME_SCALE_WORKGROUP})
fn main(@builtin(global_invocation_id) g: vec3<u32>) {
  if (g.x >= ${VOLUME_POOL_WIDTH}u || g.y >= sp.rows.x) { return; }
  let at = vec2<i32>(i32(g.x), i32(g.y));
  let w = textureLoad(pool, at).x;
  if (w == 0u) { return; }
  textureStore(pool, at, vec4<u32>(volume_encode(volume_decode(w) * sp.scale.xyz), 0u, 0u, 0u));
}
`;
}
