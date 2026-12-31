/**
 * Stored copies as rows of the culled-instance table, without a GPU: the
 * rules the copies' selection pass runs in compute (`copy-rows-select.ts`)
 * and the CPU reference its tests hold it to.
 *
 * A set of copies keeps its copies once in the table's pools; each frame one
 * compute pass looks at every copy and picks, for the view:
 *
 * - its level of detail, by the shared screen-size rule with the project's
 *   hysteresis (`@thirdlight/shared` `lodLevelStep`), remembered per copy;
 * - whether it is thinned out by distance (its rank against the falloff's
 *   share, `copyDensitySteps`), dithered away before it is (`copyThinGoneSteps`);
 * - whether its sphere is in the frustum;
 *
 * and appends it to the list of each draw that draws it: its level's (in
 * view: from the front; out of view: from the back, for the shadow cameras),
 * the meshes outside every level's (unless past the cull size), and the
 * near-shadow list (within the rule's shadow distance). A copy that changed
 * level is also listed, for the view, in the level it left, until its
 * cross-fade is done: the two draws keep complementary pixels of one dither
 * (`dither-fade.ts`), so the switch shows no pop.
 *
 * A copy can also be on its way in or out as a whole (its presence word, set
 * where the copies are made: a plant whose cells took over, or gave way, at a
 * ring's node edge fades over the same time) and can end by distance (a
 * set's end by its model's size, dithered out over the last share of it):
 * the pass keeps how much of it is gone, and the draw thins it by the same
 * dither. Past its end, or once it has faded out, it is listed nowhere.
 *
 * Per copy the pass keeps one u32 of state: the level drawn, the level left,
 * the share gone and the fade's progress.
 */
import { COPY_LEVEL_FADE_S } from '@thirdlight/project-model';
import { CPU_SCALAR_OPS, endBandGone, lodLevelOf, type ScalarOps } from '@thirdlight/shared';

import { copyDensityAt } from './copies-prepare';
import { coverShare, type CoverThinning } from './cover-placement';

// The fade time is one of a voxel world's draw distances (project-model voxel-draw.ts), read here and by the rows.
export { COPY_LEVEL_FADE_S };

/** The fade's remaining share is kept in 16 bits: a switch starts it here, 0 is a finished fade. */
export const COPY_FADE_FULL = 65535;

/** Floats a copy takes in the pools (as `COPY_FLOATS`): place and rank, turn, scale and paint slot, largest scale, block, presence word. */
export const COPY_ROW_FLOATS = 16;

/** The share of a copy gone is kept in 6 bits: 0 drawn whole … {@link COPY_GONE_FULL} gone (listed nowhere). */
export const COPY_GONE_FULL = 63;

/** Levels a group may have (the level drawn and the level left are kept in 5 bits each, + 1). */
export const COPY_STATE_LEVELS = 30;

/** The Problems code of a copy set whose level chain is longer than {@link COPY_STATE_LEVELS} (its first ones drawn). */
export const COPY_LEVELS_LIMIT_PROBLEM = 'copy_levels_limit';

/**
 * One copy's state packed in a u32, all zero when fresh (a place newly given to a set is zeroed): the level drawn
 * + 1 (bits 0–4; 0: none picked yet), the level left + 1 (5–9; 0: none), the share gone (10–15, of
 * {@link COPY_GONE_FULL}) and the fade's remaining share (16–31).
 */
export function packCopyState(level: number, left: number, remaining: number, gone = 0): number {
  return (((level + 1) & 0x1f) | (((left + 1) & 0x1f) << 5) | ((gone & 0x3f) << 10) | ((Math.round(remaining) & 0xffff) << 16)) >>> 0;
}

/** A state's level drawn and level left (-1: none), its share gone and its fade's remaining share. */
export function unpackCopyState(s: number): { level: number; left: number; remaining: number; gone: number } {
  return { level: (s & 0x1f) - 1, left: ((s >>> 5) & 0x1f) - 1, remaining: s >>> 16, gone: (s >>> 10) & 0x3f };
}

/**
 * A copy's presence word (its pools' float 14): 0 for a copy simply there; a copy that came in at `sinceS` (seconds
 * of the page's clock) `sinceS + 1`, one on its way out since then its negative. The + 1 keeps a fade begun at 0 apart
 * from none.
 */
export function copyPresenceWord(sinceS: number, coming: boolean): number {
  const w = Math.max(0, sinceS) + 1;
  return coming ? w : -w;
}

/**
 * How a fade begun by presence word `word` ({@link copyPresenceWord}; 0: none, simply there) stands at `now` (seconds of
 * the same clock): 0 … 1 present, and whether it is done. Read on the CPU where a flip is decided (the plants, the
 * stamped models), so a new flip starts from where the last had come.
 */
export function copyPresenceAt(word: number, now: number, fadeS = COPY_LEVEL_FADE_S): { present: number; done: boolean } {
  if (word === 0) return { present: 1, done: true };
  const since = Math.abs(word) - 1;
  const run = Math.min(1, Math.max(0, (now - since) / Math.max(fadeS, 1e-6)));
  return { present: word > 0 ? run : 1 - run, done: run >= 1 };
}

/**
 * A set's band: its end by its model's size (metres a copy of scale 1 ends at, 0: no end), clamped to [min, max],
 * dithered over the last `share`, and the seconds its copies' presence words fade over (its world's draw block's).
 */
export interface CopyDrawEnd {
  readonly perScale: number;
  readonly min: number;
  readonly max: number;
  readonly share: number;
  readonly fadeS: number;
}

/**
 * How much of a copy is gone (0 whole … 1 gone) over scalar ops, as the selection pass and its CPU reference run it:
 * its presence word at `now` (seconds; a fade of `fadeS`) and its end (`perScale` metres a unit of scale, 0 or less
 * none, within `min`…`max`, the last `share` of it a dither) at `across` metres from the eye across the ground.
 */
export function copyGoneSteps<F, B>(o: ScalarOps<F, B>, word: F, now: F, fadeS: F, across: F, scale: F, perScale: F, min: F, max: F, share: F): F {
  const zero = o.n(0);
  const one = o.n(1);
  const clamp01 = (v: F): F => o.min(one, o.max(zero, v));
  const leaving = o.lt(word, zero);
  const since = o.sub(o.select(leaving, o.sub(zero, word), word), one);
  const run = clamp01(o.div(o.sub(now, since), o.max(fadeS, o.n(1e-6))));
  const present = o.select(o.lt(zero, word), run, o.select(leaving, o.sub(one, run), one));
  const end = o.min(max, o.max(min, o.mul(perScale, scale)));
  const byEnd = o.select(o.lt(zero, perScale), endBandGone(o, across, end, share), zero);
  return o.max(o.sub(one, present), byEnd);
}

/**
 * How wide the band of ranks is that thinning by distance fades (a share of all copies): that part of a set stands
 * partly dithered while its share kept falls. Narrower next to both ends of the falloff, so a set thins from whole and
 * nothing of what is kept at its far end stays half there.
 */
export const COPY_THIN_FADE_BAND = 0.15;

/**
 * How much of a copy of `rank` is gone (0 whole … 1 gone) where `share` of its set's copies are kept (`min` at the
 * least), over scalar ops: a copy fades before the share comes down to its rank, instead of leaving between two frames.
 * `band`: {@link COPY_THIN_FADE_BAND} (0: none fades). Never all of it: which copies are kept is the share's to say.
 */
export function copyThinGoneSteps<F, B>(o: ScalarOps<F, B>, rank: F, share: F, min: F, band: F): F {
  const zero = o.n(0);
  const one = o.n(1);
  const width = o.min(band, o.min(o.sub(one, share), o.sub(share, min)));
  const gone = o.sub(one, o.div(o.sub(share, rank), o.max(width, o.n(1e-6))));
  return o.select(o.lt(zero, width), o.min(o.n((COPY_GONE_FULL - 1) / COPY_GONE_FULL), o.max(zero, gone)), zero);
}

/** A share gone in the state's steps. */
const goneStep = (g: number): number => Math.min(COPY_GONE_FULL, Math.max(0, Math.ceil(g * COPY_GONE_FULL - 1e-6)));

/** {@link copyGoneSteps} on numbers (`end` null: none), in the state's steps ({@link COPY_GONE_FULL} gone). */
export function copyGoneAt(word: number, nowS: number, across: number, scale: number, end: CopyDrawEnd | null, fadeS = end?.fadeS ?? COPY_LEVEL_FADE_S): number {
  const g = copyGoneSteps(CPU_SCALAR_OPS, word, nowS, fadeS, across, scale, end?.perScale ?? 0, end?.min ?? 0, end?.max ?? 0, end?.share ?? 0);
  return goneStep(g);
}

/** The share of {@link COPY_FADE_FULL} a fade runs down by in `dt` seconds. */
export function copyFadeStep(dt: number): number {
  return Math.round((Math.max(0, dt) / COPY_LEVEL_FADE_S) * COPY_FADE_FULL);
}

/**
 * The state after a pick of level `target`: a first pick takes it at once; a new level starts a fade from the
 * one drawn; the same level runs the fade down by `step` (the level left is forgotten once it is done).
 */
export function nextCopyState(state: number, target: number, step: number, gone = 0): number {
  const was = unpackCopyState(state);
  let left = was.left;
  let remaining = was.remaining;
  if (was.level < 0) {
    left = -1;
    remaining = 0;
  } else if (target !== was.level) {
    left = was.level;
    remaining = COPY_FADE_FULL;
  } else remaining = Math.max(0, remaining - step);
  if (remaining === 0) left = -1;
  return packCopyState(target, left, remaining, gone);
}

type Vec3Like = { readonly x: number; readonly y: number; readonly z: number };

/**
 * The sphere a model's copies are tested with (model space, scale 1): around its box's centre, radius half the
 * box's diagonal. Not around the model's origin: most models stand on theirs (trees, rocks, markers), and a
 * sphere there reaches the model's full height down into the ground and out to the sides, so a wall that hides
 * the whole model hides that sphere only from far away.
 */
export function modelSphereOf(box: { readonly min: Vec3Like; readonly max: Vec3Like }): { readonly centre: readonly [number, number, number]; readonly radius: number } {
  if (!(box.max.x >= box.min.x && box.max.y >= box.min.y && box.max.z >= box.min.z)) return { centre: [0, 0, 0], radius: 0 };
  const centre = [(box.min.x + box.max.x) / 2, (box.min.y + box.max.y) / 2, (box.min.z + box.max.z) / 2] as const;
  return { centre, radius: Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) / 2 };
}

/**
 * Where a copy's sphere centre is in its set's frame: the model's centre scaled by the copy's scale, turned by its
 * unit quaternion and moved to its place (as the draw places its vertices). The selection pass runs the same
 * steps on shader nodes.
 */
export function copySphereCentre<F, B>(o: ScalarOps<F, B>, place: readonly [F, F, F], turn: readonly [F, F, F, F], scale: readonly [F, F, F], centre: readonly [F, F, F]): [F, F, F] {
  const v = [o.mul(centre[0], scale[0]), o.mul(centre[1], scale[1]), o.mul(centre[2], scale[2])] as const;
  const [qx, qy, qz, qw] = turn;
  const cross = (ax: F, ay: F, az: F, bx: F, by: F, bz: F): [F, F, F] => [o.sub(o.mul(ay, bz), o.mul(az, by)), o.sub(o.mul(az, bx), o.mul(ax, bz)), o.sub(o.mul(ax, by), o.mul(ay, bx))];
  const two = o.n(2);
  const c = cross(qx, qy, qz, v[0], v[1], v[2]);
  const t = [o.mul(c[0], two), o.mul(c[1], two), o.mul(c[2], two)] as const;
  const u = cross(qx, qy, qz, t[0], t[1], t[2]);
  return [0, 1, 2].map((i) => o.add(place[i]!, o.add(o.add(v[i]!, o.mul(t[i]!, qw)), u[i]!))) as [F, F, F];
}

/** What a selection knows of its set and group for a frame (the CPU reference's input; the pass reads the same from its buffers). */
export interface CopySelection {
  /** Switch distances of the group's levels (level 0's first, at 0), in level units at scale 1. */
  readonly switches: readonly number[];
  /** The last level is the cull size (past it nothing is drawn). */
  readonly culls: boolean;
  /** Metres → level units (over the view's zoom and the LOD bias) and the project's hysteresis share. */
  readonly toDistance: number;
  readonly hysteresis: number;
  /** The set's largest world scale. */
  readonly worldScale: number;
  /** Thinning by distance: share 1 to `from`, down to `min` at `to` (level units at scale 1); null: none. */
  readonly density: { readonly from: number; readonly to: number; readonly min: number } | null;
  /** Ground cover's thinning by metres across the ground (`coverShare`; absent or null: none). */
  readonly cover?: CoverThinning | null;
  /** The band of ranks its thinning fades (absent: {@link COPY_THIN_FADE_BAND}). */
  readonly thinBand?: number;
  /** The near-shadow list's reach (metres; null: none). */
  readonly nearReach: number | null;
  /** The meshes outside every level are drawn by this selection (its first group's). */
  readonly ungrouped: boolean;
  /** Each level has draws of its own (false for a group none of whose meshes draws at a level). */
  readonly levels: readonly boolean[];
  /** The set's end by its model's size (absent or null: none). */
  readonly end?: CopyDrawEnd | null;
}

/** Where a copy is listed this frame: the levels' lists (front: the view sees it), the ungrouped list, the near list. */
export interface CopyListing {
  readonly state: number;
  /** [level, front] pairs: the level it draws now and, while it fades, the one it left (front only). */
  readonly levels: readonly (readonly [number, boolean])[];
  /** Listed in the ungrouped meshes' list (front: the view sees it); null: not listed. */
  readonly ungrouped: boolean | null;
  readonly near: boolean;
  /** Its level's fade for the view (0 … 1: how far it has come in; 1 done). */
  readonly fade: number;
  /** How much of it is gone, in steps of {@link COPY_GONE_FULL} (its presence and its end; the draw thins it so). */
  readonly gone: number;
}

/**
 * The CPU reference of one copy's pick: `metres` from the eye, its largest scale `scale` (before the world's),
 * thinning `rank`, whether the frustum holds its sphere, its state as kept, the seconds since the last pick, its
 * metres from the eye across the ground (ground cover thins by them and a set ends by them; absent: `metres`), and
 * its presence word with the page's clock (seconds) it is read at.
 */
export function selectCopy(sel: CopySelection, metres: number, scale: number, rank: number, inView: boolean, state: number, dt: number, across = metres, presence = 0, nowS = 0): CopyListing {
  const s = scale * sel.worldScale;
  const d = metres * sel.toDistance;
  const target = lodLevelOf(sel.switches, d, s, unpackCopyState(state).level, sel.hysteresis);
  const cover = sel.cover ?? null;
  const share = cover !== null ? coverShare(cover, across) : sel.density !== null ? copyDensityAt(d, sel.density.from * s, sel.density.to * s, sel.density.min) : 1;
  const thinGone = copyThinGoneSteps(CPU_SCALAR_OPS, rank, share, cover?.min ?? sel.density?.min ?? 1, sel.thinBand ?? COPY_THIN_FADE_BAND);
  const gone = Math.max(copyGoneAt(presence, nowS, across, s, sel.end ?? null), goneStep(thinGone));
  const next = nextCopyState(state, target, copyFadeStep(dt), gone);
  const { level, left, remaining } = unpackCopyState(next);
  const kept = s > 0 && gone < COPY_GONE_FULL && (cover === null && sel.density === null ? true : rank < share);
  const last = sel.switches.length - 1;
  const culled = sel.culls && level === last;
  const levels: [number, boolean][] = [];
  if (kept && !culled && sel.levels[level] === true) levels.push([level, inView]);
  if (kept && inView && left >= 0 && left !== level && !(sel.culls && left === last) && sel.levels[left] === true) levels.push([left, true]);
  const ungrouped = sel.ungrouped && kept && !culled ? inView : null;
  const near = sel.nearReach !== null && kept && !culled && metres <= sel.nearReach;
  return { state: next, levels, ungrouped, near, fade: 1 - remaining / COPY_FADE_FULL, gone };
}
