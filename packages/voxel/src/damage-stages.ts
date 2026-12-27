/**
 * Damage stages: how a construction cell's integrity (its shape: 15 intact,
 * lower damaged, air broken) is shown. The engine has no damage value of its
 * own and decides nothing about when a cell is hit; it only maps the
 * integrity a game wrote to one of three stages, per kit:
 *
 * - **stage 1, cracks** (default 11–14): the block is drawn as intact, with
 *   its edge pieces, and its faces carry the crack overlay (the surface
 *   shader; one engine crack texture, replaceable per kit), stronger the
 *   lower the integrity within the stage;
 * - **stage 2** (default 6–10): the block is not drawn. The hole is not open
 *   air, so no edge piece goes round it; each intact neighbour's face
 *   toward it is drawn and carries many damage pieces from the neighbour's
 *   own kit (its `damage-stage-2` slot, scattered over the face);
 * - **stage 3** (default 1–5): the same hole, with fewer pieces (the
 *   `damage-stage-3` slot).
 *
 * A kit may move the ranges, change the piece counts or leave a stage out
 * (an integrity in no stage of its kit draws as intact). A material without
 * a kit takes the defaults: its holes and cracks show, with no pieces.
 *
 * **Damaged looks.** A material may name other voxel materials its cells are
 * drawn in as they break (broken concrete with its rebar bare, then worse):
 * its cells crack, then wear each of those looks in turn, and are still
 * drawn whole until they are air (or a hole, from the integrity it says).
 * The voxel keeps its own material: only the near shader data names the
 * other one (derived-shader.ts), so a broken cell blends into its
 * neighbours by weight and height as any two materials do, costs no draw
 * and no geometry, and mends by raising its integrity. Such a material's
 * ranges are its own ({@link resolveDamageLooks}); its holes keep its kit's
 * pieces. A cell wearing a look has lost its edge pieces: nothing trims a
 * broken edge.
 *
 * Whatever the stage, the cell stays whole for collision and navigation
 * until it is air; only its light coverage follows the integrity
 * (derived-data.ts). Damage shows at level 0 only: a coarser node's cell of
 * construction is intact (voxel-mips.ts).
 */
import { SHAPE_FULL } from './record';

/** The stages, by number (0: shown intact). */
export const DAMAGE_STAGE = Object.freeze({ none: 0, crack: 1, many: 2, few: 3 });

/** The slot (case id) a hole's neighbour faces draw their damage pieces from, by stage (2 and 3). */
export const DAMAGE_PIECE_SLOTS = Object.freeze({ 2: 'damage-stage-2', 3: 'damage-stage-3' } as const);

/** The most damage pieces one face carries (the scatter index's bits in an instance's dressing word). */
export const DAMAGE_PIECES_MAX = 16;

/** The most looks a material steps through as it breaks: integrity has fourteen damaged values, and a step needs a few of them to be seen. */
export const DAMAGE_LOOKS_MAX = 4;

/** The highest integrity that shows cracks where a material with damaged looks says nothing: every damaged one above its first look. */
export const DAMAGE_CRACKS_DEFAULT = SHAPE_FULL - 1;

/** One stage's integrity range (both ends included, 1 … 14) and, for stages 2 and 3, the pieces each neighbour face carries. */
export interface DamageStageSpan {
  readonly min: number;
  readonly max: number;
  /** Stages 2 and 3: damage pieces a face toward the hole (1 … {@link DAMAGE_PIECES_MAX}; absent: the default). */
  readonly pieces?: number;
}

/** A kit's stages (absent: the default stage; null: the kit leaves that stage out). */
export interface DamageStagesSource {
  readonly stage1?: DamageStageSpan | null;
  readonly stage2?: DamageStageSpan | null;
  readonly stage3?: DamageStageSpan | null;
}

/** One of a material's damaged looks: the voxel material its cells are drawn in from integrity `from` down (to the next look, the hole or air). */
export interface DamageLook {
  readonly material: number;
  readonly from: number;
}

/** A material's damaged looks as the piece table reads them (project-model resolves a material record to it). */
export interface DamageLooksSource {
  /** The voxel material whose damaged cells these are. */
  readonly material: number;
  /** Its looks in the order it breaks: each from a lower integrity than the one before. */
  readonly looks: readonly DamageLook[];
  /** The highest integrity that shows cracks, above the first look's (absent: {@link DAMAGE_CRACKS_DEFAULT}; 0: no cracks). */
  readonly cracks?: number;
  /** The highest integrity drawn as a hole, below the last look's (absent or 0: never a hole, the last look stays until the cell is air). */
  readonly hole?: number;
}

/** The engine's split (owner): cracks 11–14, a hole with many pieces 6–10, a hole with fewer 1–5. */
export const DAMAGE_STAGES_DEFAULT: Readonly<Required<{ [K in keyof DamageStagesSource]: DamageStageSpan }>> = Object.freeze({
  stage1: Object.freeze({ min: 11, max: 14 }),
  stage2: Object.freeze({ min: 6, max: 10, pieces: 6 }),
  stage3: Object.freeze({ min: 1, max: 5, pieces: 3 }),
});

/** A kit's stages resolved for lookups: per integrity (0 … 15) its stage and crack strength, per stage its pieces. */
export interface DamageStages {
  /** Per integrity: its {@link DAMAGE_STAGE}. */
  readonly stage: Uint8Array;
  /** Per integrity: the crack overlay's strength (1 … 255) in stage 1, else 0. */
  readonly crack: Uint8Array;
  /** Per stage (0 … 3): the pieces a neighbour face carries (stages 2 and 3). */
  readonly pieces: Uint8Array;
  /** Per integrity: the voxel material the cell is drawn in ({@link DamageLook}); 0: its own. */
  readonly look: Uint16Array;
  /** The resolved spans, as written to a piece table (stage 1, 2, 3; null: left out). */
  readonly spans: readonly (DamageStageSpan | null)[];
}

const STAGE_KEYS = ['stage1', 'stage2', 'stage3'] as const;

/** Whether a span is well formed: whole ends 1 … 14, min ≤ max, and pieces (stages 2, 3) 1 … {@link DAMAGE_PIECES_MAX}. */
function spanProblem(s: DamageStageSpan, stage: number): string | null {
  const whole = (v: unknown, lo: number, hi: number): boolean => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
  if (!whole(s.min, 1, SHAPE_FULL - 1) || !whole(s.max, 1, SHAPE_FULL - 1) || s.min > s.max) return `stage ${stage} is an integrity range min ≤ max within 1-${SHAPE_FULL - 1}`;
  if (s.pieces !== undefined && (stage === 1 || !whole(s.pieces, 1, DAMAGE_PIECES_MAX))) return stage === 1 ? 'stage 1 (cracks) has no pieces' : `stage ${stage} pieces is 1-${DAMAGE_PIECES_MAX}`;
  return null;
}

/**
 * A kit's stages resolved from what it sets (absent stages take the default
 * span, null ones are left out). Problems (a malformed span, two stages
 * overlapping) are returned, and the default stages drawn instead, never
 * thrown: the kit check reports them.
 */
export function resolveDamageStages(src: DamageStagesSource | undefined): { stages: DamageStages; problems: string[] } {
  const problems: string[] = [];
  const spans: (DamageStageSpan | null)[] = STAGE_KEYS.map((k, i) => {
    const s = src?.[k];
    if (s === null) return null;
    if (s === undefined) return DAMAGE_STAGES_DEFAULT[k];
    const p = spanProblem(s, i + 1);
    if (p !== null) problems.push(p);
    return p === null ? s : DAMAGE_STAGES_DEFAULT[k];
  });
  const stage = new Uint8Array(SHAPE_FULL + 1);
  let overlap = false;
  spans.forEach((s, k) => {
    if (s === null) return;
    for (let v = s.min; v <= s.max; v++) {
      if (stage[v] !== 0) overlap = true;
      stage[v] = k + 1;
    }
  });
  if (overlap) {
    problems.push('two damage stages share an integrity');
    return { stages: DAMAGE_STAGES, problems };
  }
  return { stages: stagesOf(spans, stage), problems };
}

function stagesOf(spans: readonly (DamageStageSpan | null)[], stage: Uint8Array): DamageStages {
  const crack = new Uint8Array(SHAPE_FULL + 1);
  const s1 = spans[0];
  // Stronger the lower the integrity within the stage: its highest integrity a quarter … its lowest full, for the default four.
  if (s1 !== null && s1 !== undefined) for (let v = s1.min; v <= s1.max; v++) crack[v] = Math.round((255 * (s1.max - v + 1)) / (s1.max - s1.min + 1));
  const pieces = new Uint8Array(4);
  for (const k of [2, 3] as const) {
    const s = spans[k - 1];
    if (s !== null && s !== undefined) pieces[k] = s.pieces ?? DAMAGE_STAGES_DEFAULT[STAGE_KEYS[k - 1]!].pieces!;
  }
  return Object.freeze({ stage, crack, pieces, look: new Uint16Array(SHAPE_FULL + 1), spans: Object.freeze([...spans]) });
}

/** The default stages, resolved once (a material without a kit, a derive without a table). */
export const DAMAGE_STAGES: DamageStages = (() => {
  const spans = STAGE_KEYS.map((k) => DAMAGE_STAGES_DEFAULT[k]);
  const stage = new Uint8Array(SHAPE_FULL + 1);
  spans.forEach((s, k) => {
    for (let v = s.min; v <= s.max; v++) stage[v] = k + 1;
  });
  return stagesOf(spans, stage);
})();

/** What is wrong with a material's damaged looks (empty: nothing), each a line an author can act on. */
export function damageLooksProblems(src: Pick<DamageLooksSource, 'looks' | 'cracks' | 'hole'>): string[] {
  const whole = (v: number, lo: number, hi: number): boolean => Number.isInteger(v) && v >= lo && v <= hi;
  const top = SHAPE_FULL - 1;
  const { looks } = src;
  if (looks.length < 1 || looks.length > DAMAGE_LOOKS_MAX) return [`a material breaks through 1-${DAMAGE_LOOKS_MAX} looks`];
  const problems: string[] = [];
  looks.forEach((l, k) => {
    if (!whole(l.from, 1, top)) problems.push(`look ${k + 1} is drawn from an integrity of 1-${top} down`);
    else if (k > 0 && l.from >= looks[k - 1]!.from) problems.push(`look ${k + 1} is drawn from a lower integrity than look ${k}`);
  });
  if (src.cracks !== undefined && src.cracks !== 0 && !(whole(src.cracks, 1, top) && src.cracks > looks[0]!.from)) problems.push(`cracks show from an integrity above the first look's (${looks[0]!.from}) and at most ${top}, or not at all (0)`);
  if (src.hole !== undefined && !(whole(src.hole, 0, top) && src.hole < looks[looks.length - 1]!.from)) problems.push(`a hole shows from an integrity below the last look's (${looks[looks.length - 1]!.from}), or never (0)`);
  return problems;
}

/**
 * The stages of a material with damaged looks over its kit's `kit`: cracks,
 * then its looks, then (where it says so) the kit's hole. A cell wearing a
 * look keeps the whole crack pattern: the pattern runs on over the seam
 * between a cracked cell and a broken one instead of ending at the cell's
 * border. Problems are returned with the kit's own stages, never thrown (the
 * project rules refuse them first).
 */
export function resolveDamageLooks(src: DamageLooksSource, kit: DamageStages = DAMAGE_STAGES): { stages: DamageStages; problems: string[] } {
  const problems = damageLooksProblems(src);
  if (problems.length > 0) return { stages: kit, problems };
  const { looks } = src;
  const hole = src.hole ?? 0;
  const cracks = src.cracks ?? DAMAGE_CRACKS_DEFAULT;
  const stage = new Uint8Array(SHAPE_FULL + 1);
  const crack = new Uint8Array(SHAPE_FULL + 1);
  const look = new Uint16Array(SHAPE_FULL + 1);
  // A hole shows as its kit's hole of that integrity does; where the kit shows none there, with the fewer pieces.
  for (let v = 1; v <= hole; v++) stage[v] = kit.stage[v]! >= DAMAGE_STAGE.many ? kit.stage[v]! : DAMAGE_STAGE.few;
  looks.forEach((l, k) => {
    for (let v = (looks[k + 1]?.from ?? hole) + 1; v <= l.from; v++) {
      look[v] = l.material;
      if (cracks > 0) crack[v] = 255;
    }
  });
  const low = looks[0]!.from + 1;
  for (let v = low; v <= cracks; v++) {
    stage[v] = DAMAGE_STAGE.crack;
    crack[v] = Math.round((255 * (cracks - v + 1)) / (cracks - low + 1));
  }
  return { stages: Object.freeze({ stage, crack, pieces: kit.pieces, look, spans: kit.spans }), problems };
}

/**
 * Light coverage (0 … 255) of a damaged construction cell: its integrity's
 * share of intact, so a damaged block lets light through by how broken it
 * is (as a prop's coverage fraction does); 255 for an intact one.
 */
export function integrityCoverage(integrity: number): number {
  return Math.round((255 * integrity) / SHAPE_FULL);
}
