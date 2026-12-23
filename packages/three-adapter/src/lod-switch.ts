/**
 * Which level of detail a `THREE.LOD` draws, picked outside three.js.
 *
 * three's own LOD keeps every level attached and hides the ones it does not
 * draw, so all of them stay in the graph it walks each frame. The render
 * graph keeps a LOD as data instead (never in the scene) and attaches only
 * the level this picks. The pick is three's `LOD.update` rule — the same
 * switch distances, the same hysteresis, the camera's distance divided by
 * its zoom — with "the level drawn last frame" kept as a number rather than
 * read back from the levels' `visible` flags.
 */
import type * as THREE from 'three';
import { LOD_BIAS_DEFAULT, LOD_HYSTERESIS_DEFAULT, type LodTuningSettings } from '@thirdlight/project-model';
import { CPU_SCALAR_OPS, lodLevelStep, lodSwitchMargin, type LodLevelAcc } from '@thirdlight/shared';

/**
 * `lod.userData[LOD_LEVEL_KEY]`: the level the render graph attached last
 * (diagnostics read it where three's `getCurrentLevel` is never updated).
 */
export const LOD_LEVEL_KEY = '__tlLodLevel';

/**
 * `mesh.userData[LOD_OWNER_KEY]`: the LOD a drawable is a level of (its
 * nearest one), set by the render graph while it holds the LOD — static
 * batching copies every level of it together.
 */
export const LOD_OWNER_KEY = '__tlLodOwner';

/**
 * The level to draw at `distance` (camera to LOD, divided by the camera's
 * zoom). `current`: the level drawn last frame, or -1 before the first pick
 * (three starts with every level visible, so a level's own hysteresis then
 * applies to all). `hysteresis`: the project's margin, a fraction of the
 * switch distance a shown level switches back to the finer one by.
 */
export function pickLodLevel(levels: readonly LodSwitch[], distance: number, current: number, hysteresis = 0): number {
  if (levels.length <= 1) return 0;
  const o = CPU_SCALAR_OPS;
  let acc: LodLevelAcc<number> = { level: 0, open: 1 };
  for (let i = 1; i < levels.length && acc.open > 0; i += 1) {
    const level = levels[i]!;
    // three's own per-level margin (also on the first pick, as three applies it); the project's only once a level
    // is shown: it switches back to the finer one that much closer (the shared rule's margin).
    const own = current < 0 || current === i ? level.hysteresis : 0;
    acc = lodLevelStep(o, acc, distance, level.distance, Math.max(own, lodSwitchMargin(o, current, i, hysteresis)));
  }
  return acc.level;
}

/**
 * How far `distance` lies from the nearest distance at which {@link pickLodLevel} could answer otherwise, whatever
 * level is drawn: each switch, and each switch less a margin it may be taken back by.
 */
export function lodSwitchGap(levels: readonly LodSwitch[], distance: number, hysteresis = 0): number {
  let gap = Number.POSITIVE_INFINITY;
  for (let i = 1; i < levels.length; i += 1) {
    const { distance: at, hysteresis: own } = levels[i]!;
    gap = Math.min(gap, Math.abs(distance - at), Math.abs(distance - at * (1 - own)), Math.abs(distance - at * (1 - hysteresis)));
  }
  // A hair short, so that rounding never puts a switch past it.
  return gap - 1e-6 * distance;
}

/** One level's switch as {@link pickLodLevel} reads it. */
export interface LodSwitch {
  readonly distance: number;
  readonly hysteresis: number;
}

const switchesByDistances = new WeakMap<readonly number[], readonly LodSwitch[]>();

/**
 * An instance set's LOD group's switch distances as levels for
 * {@link pickLodLevel} (made once per list). The group keeps distances only:
 * its levels carry no margin of their own (pieces add them with none), so a
 * chunk or block of copies switches by the project's hysteresis alone.
 */
export function lodSwitchesOf(distances: readonly number[]): readonly LodSwitch[] {
  let s = switchesByDistances.get(distances);
  if (s === undefined) switchesByDistances.set(distances, (s = distances.map((distance) => ({ distance, hysteresis: 0 }))));
  return s;
}

/**
 * `level.object.userData[LOD_CULL_LEVEL_KEY]`: the level is the model's cull
 * size — past it nothing is drawn (an empty level). Block layers, which draw
 * many models as one chunk, stop before it.
 */
export const LOD_CULL_LEVEL_KEY = '__tlLodCull';

/**
 * `lod.userData[LOD_MODEL_SCALE_KEY]`: the scale of the model's own nodes above
 * a LOD made from its `_LOD<n>` nodes (an FBX unit node of 0.01, say). Its
 * switch distances come from a radius measured with those scales already in,
 * so a pick divides the camera distance only by the scale on top of them (the
 * object's, as an instance-set copy does), not by that one again.
 */
export const LOD_MODEL_SCALE_KEY = '__tlLodModelScale';

/** `scene.userData[LOD_TUNING_KEY]`: the adapter's {@link LodTuning} (its frame's switch counts for tools reading the scene). */
export const LOD_TUNING_KEY = 'tlLodTuning';

/**
 * The project's LOD bias and hysteresis as the picks read them (one object
 * per adapter, shared by the render graph's LODs and the instance sets'
 * copies), and the switches the last frame made (diagnostics).
 */
export class LodTuning {
  bias = LOD_BIAS_DEFAULT;
  hysteresis = LOD_HYSTERESIS_DEFAULT;
  /** Changes with the bias or hysteresis: picks made under another revision are made again. */
  revision = 0;
  /** Placed models' LODs that changed level in the frame (since `beginFrame`). */
  switches = 0;
  /** Instance-set copies that changed level in the frame. */
  copySwitches = 0;

  /** Take new settings; true when they changed a pick input. */
  set(t: Partial<LodTuningSettings>): boolean {
    const bias = t.bias !== undefined && Number.isFinite(t.bias) && t.bias > 0 ? t.bias : this.bias;
    const hysteresis = t.hysteresis !== undefined && Number.isFinite(t.hysteresis) && t.hysteresis >= 0 ? t.hysteresis : this.hysteresis;
    if (bias === this.bias && hysteresis === this.hysteresis) return false;
    this.bias = bias;
    this.hysteresis = hysteresis;
    this.revision += 1;
    return true;
  }

  beginFrame(): void {
    this.switches = 0;
    this.copySwitches = 0;
  }
}

/** The level a LOD drew last: the render graph's pick, or three's own where three updates it. */
export function currentLodLevel(lod: THREE.LOD): number {
  const ours = lod.userData[LOD_LEVEL_KEY] as number | undefined;
  return ours !== undefined && ours >= 0 ? ours : lod.getCurrentLevel();
}
