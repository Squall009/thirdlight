/**
 * A column stroke (`editLayer`) applied to a 2D layer's samples: which
 * columns its dabs cover and by how much, and what each op does to a
 * covered column's sample. Pure: the same dabs give the same bytes on any
 * thread, in any tile order.
 *
 * Coverage of a column (cells x, z; its centre at x + ½, z + ½) is the most
 * any dab gives it: whole within `radius − rim` of a centre, falling
 * linearly to none at `radius`.
 *
 * What an op does at a column covered by c (s its strength, a share):
 * - `raise` / `lower`: delta ± round(strength · c) height steps;
 * - `flatten`: `flattenSample` toward its target at s · c;
 * - `smooth`: delta + round((m − h) · s · c), h the column's height at the
 *   layer when the stroke is made and m the mean of the heights round it
 *   ({@link EDIT_LAYER_SMOOTH_COLUMNS} each way): it goes stale when the
 *   ground under it changes later;
 * - `paint`: a weight w = round(255 · s · c) of its material; where the
 *   column holds that material already its weight becomes the larger of the
 *   two, where it holds another one the new material takes the column only
 *   if w is at least the old weight (a soft rim never wipes a stronger
 *   paint);
 * - `erase`: the weight times (1 − s · c); none left, no material;
 * - `maskPaint` / `maskErase`: the mask's weight moved toward whole (none)
 *   by s · c.
 * - `biome`: a biome grid's sample (1 m, four columns) takes the stroke's
 *   biome where its columns' mean coverage is at least half: a sample is
 *   one biome or another, never a share.
 */
import { channelIndex, columnData, columnTileSamples, type ColumnData, type ColumnTile } from './column-grid';
import { flattenSample, raiseSample } from './height-dabs';
import type { EditLayerCommand } from './edit-layer';
import { BIOME_GRID, HEIGHT_GRID, MASK_GRID, PAINT_GRID, type ColumnGridForm } from './layer-format';

/** Columns a smooth reads round a column it smooths, each way (a 5 × 5 square, 2.5 m). */
export const EDIT_LAYER_SMOOTH_COLUMNS = 2;

/** A stroke's coverage of one chunk column's tile: per column (x fastest, `edge` a side), 0 … 1. */
export interface TileCoverage {
  readonly cx: number;
  readonly cz: number;
  readonly cover: Float32Array;
}

/** The columns a stroke's dabs cover, by chunk column (`cx,cz`), each tile's coverage. Columns it misses are 0. */
export function dabCoverage(cmd: Pick<EditLayerCommand, 'dabs' | 'radius' | 'rim'>, edge: number): Map<string, TileCoverage> {
  const out = new Map<string, TileCoverage>();
  const { radius, rim } = cmd;
  const inner = radius - rim;
  for (let k = 0; k < cmd.dabs.length; k += 2) {
    const dx = cmd.dabs[k]!;
    const dz = cmd.dabs[k + 1]!;
    for (let x = Math.floor(dx - radius); x <= Math.ceil(dx + radius); x++) {
      for (let z = Math.floor(dz - radius); z <= Math.ceil(dz + radius); z++) {
        const d = Math.hypot(x + 0.5 - dx, z + 0.5 - dz);
        if (d >= radius) continue;
        const c = d <= inner ? 1 : (radius - d) / rim;
        if (!(c > 0)) continue;
        const cx = Math.floor(x / edge);
        const cz = Math.floor(z / edge);
        const key = `${cx},${cz}`;
        let t = out.get(key);
        if (t === undefined) out.set(key, (t = { cx, cz, cover: new Float32Array(edge * edge) }));
        const i = (z - cz * edge) * edge + (x - cx * edge);
        if (c > t.cover[i]!) t.cover[i] = c;
      }
    }
  }
  return out;
}

/** The form of the grid an op writes: the layer's channels by its kind, or its mask. */
export function editLayerForm(kind: 'height' | 'paint', mask: boolean): ColumnGridForm {
  return mask ? MASK_GRID : kind === 'height' ? HEIGHT_GRID : PAINT_GRID;
}

/** What an op reads beside its command: for `smooth`, the height (steps) and the mean round it at a world column (null: no top there). */
export interface ColumnOpReads {
  smooth?(x: number, z: number): { readonly h: number; readonly mean: number } | null;
}

const clampU8 = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));
const clampI16 = (v: number): number => Math.min(0x7fff, Math.max(-0x8000, Math.round(v)));

/**
 * One tile of a layer's grid (`form`: its channels or its mask; null: absent)
 * after an op over the covered columns of chunk column (cx, cz). Returns the
 * new tile (not yet canonical) and how many samples changed.
 */
export function applyColumnOp(form: ColumnGridForm, edge: number, tile: ColumnTile | null, cov: TileCoverage, cmd: EditLayerCommand, reads: ColumnOpReads = {}): { tile: ColumnTile; changed: number } {
  if (form === BIOME_GRID) return biomeOp(edge, tile, cov, cmd);
  if (form.sampleCells !== 1) throw new RangeError('a column stroke writes grids of one cell a sample');
  const ch: ColumnData[] = columnTileSamples(form, edge, tile).map((d, c) => {
    const copy = columnData(form.channels[c]!.type, d.length);
    copy.set(d as never);
    return copy;
  });
  const s = cmd.strength ?? 1;
  let changed = 0;
  const put = (c: number, i: number, v: number): void => {
    if (ch[c]![i] !== v) {
      ch[c]![i] = v;
      changed++;
    }
  };
  const mask = form === MASK_GRID;
  for (let i = 0; i < edge * edge; i++) {
    const c = cov.cover[i]!;
    if (c <= 0) continue;
    const x = cov.cx * edge + (i % edge);
    const z = cov.cz * edge + Math.floor(i / edge);
    if (mask) {
      const w = ch[0]![i]!;
      if (cmd.op === 'maskPaint') put(0, i, clampU8(w + (255 - w) * s * c));
      else if (cmd.op === 'maskErase') put(0, i, clampU8(w * (1 - s * c)));
      else throw new RangeError(`${cmd.op} does not write a mask`);
      continue;
    }
    if (form === HEIGHT_GRID) {
      const [di, ti, wi] = [channelIndex(form, 'delta'), channelIndex(form, 'target'), channelIndex(form, 'weight')];
      const at = { delta: ch[di]![i]!, target: ch[ti]![i]!, weight: ch[wi]![i]! };
      let next = at;
      if (cmd.op === 'raise' || cmd.op === 'lower') next = raiseSample(at, (cmd.op === 'raise' ? 1 : -1) * Math.round(cmd.strength! * c));
      else if (cmd.op === 'flatten') next = flattenSample(at, cmd.target!, s * c);
      else if (cmd.op === 'smooth') {
        const r = reads.smooth?.(x, z) ?? null;
        if (r === null) continue;
        next = { ...at, delta: clampI16(at.delta + (r.mean - r.h) * s * c) };
      } else throw new RangeError(`${cmd.op} does not write a height layer`);
      put(di, i, next.delta);
      put(ti, i, next.target);
      put(wi, i, next.weight);
      continue;
    }
    const [mi, wi] = [channelIndex(form, 'material'), channelIndex(form, 'weight')];
    const m = ch[mi]![i]!;
    const w = ch[wi]![i]!;
    if (cmd.op === 'paint') {
      const nw = clampU8(255 * s * c);
      if (nw === 0) continue;
      if (m === cmd.material) put(wi, i, Math.max(w, nw));
      else if (nw >= w) {
        put(mi, i, cmd.material!);
        put(wi, i, nw);
      }
    } else if (cmd.op === 'erase') {
      const nw = clampU8(w * (1 - s * c));
      put(wi, i, nw);
      if (nw === 0) put(mi, i, 0);
    } else throw new RangeError(`${cmd.op} does not write a paint layer`);
  }
  return { tile: { kind: 'samples', channels: ch }, changed };
}

/** The share of a biome sample's columns a stroke must cover (their mean coverage) for the sample to take its biome. */
export const BIOME_PAINT_COVER = 0.5;

/** A biome stroke over one tile of a biome grid (its samples `sampleCells` columns a side). */
function biomeOp(edge: number, tile: ColumnTile | null, cov: TileCoverage, cmd: EditLayerCommand): { tile: ColumnTile; changed: number } {
  if (cmd.op !== 'biome') throw new RangeError(`${cmd.op} does not write a biome grid`);
  const S = BIOME_GRID.sampleCells;
  const side = edge / S;
  const ids = columnData('u16', side * side);
  ids.set(columnTileSamples(BIOME_GRID, side, tile)[0]! as Uint16Array);
  let changed = 0;
  for (let sz = 0; sz < side; sz++) {
    for (let sx = 0; sx < side; sx++) {
      let sum = 0;
      for (let dz = 0; dz < S; dz++) for (let dx = 0; dx < S; dx++) sum += cov.cover[(sz * S + dz) * edge + sx * S + dx]!;
      const i = sz * side + sx;
      if (sum / (S * S) < BIOME_PAINT_COVER || ids[i] === cmd.biome) continue;
      ids[i] = cmd.biome!;
      changed++;
    }
  }
  return { tile: { kind: 'samples', channels: [ids] }, changed };
}
