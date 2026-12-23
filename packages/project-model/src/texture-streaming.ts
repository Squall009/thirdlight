/**
 * Texture mip streaming: which textures stream, and the page's texture
 * budget (Unity's mipmap streaming budget, Unreal's streaming pool, Godot
 * 4.8's streamed textures).
 *
 * A texture streams when it has a mip chain to stream: a KTX2 (a KTX2 file,
 * or a PNG/JPEG with a KTX2 encode, which makes the chain) with levels
 * larger than the mip tail; a texture array streams a level of every layer at
 * a time. The import setting `streaming` on the asset's record turns it on or
 * off; absent, it is on for textures over {@link TEXTURE_STREAMING_DEFAULT_ABOVE_PX}
 * on their longer edge, and for arrays whose layers together hold more texels
 * than a square of that edge. A PNG, JPEG or WebP without a KTX2 encode never streams: it has no
 * stored mip chain to read level by level (the GPU makes its mips after
 * the whole image is uploaded).
 */

import type { ModelErrorV2 } from './errors';
import { fieldType, isPlainObject, unexpectedField } from './validate';

/**
 * Streaming is on by default above this longer edge: a 1024² texture's whole
 * chain is 1.3 MiB as BC7 (0.7 as BC1), too little to be worth the requests.
 */
export const TEXTURE_STREAMING_DEFAULT_ABOVE_PX = 1024;

/**
 * The levels at most this many texels on their longer edge are the mip
 * tail: read in one request with the file's metadata when the texture first
 * loads, and always resident while it is (21 KiB as BC7). A far object
 * rarely needs more than 128 texels across.
 */
export const TEXTURE_STREAM_TAIL_PX = 128;

/**
 * The streamed textures' floor (MiB): every page's budget where its machine reports nothing, scaled up from here by
 * the machine's memory (quality-levels.ts `memoryScale`); a project's `texture_budget_mb` only bounds it.
 * Unity's default streaming budget is 512 MB; a mid-range laptop (an
 * integrated GPU sharing 8–16 GiB with the system, as the Iris Xe this
 * engine is measured on) holds that beside the browser, the page and the
 * game's geometry with room to spare.
 */
export const TEXTURE_BUDGET_DEFAULT_MB = 512;
/** The smallest budget a project may set (a test of the budget, a tiny page); the tails always stay. */
export const TEXTURE_BUDGET_MIN_MB = 1;
/** The largest: more than any browser GPU process holds. */
export const TEXTURE_BUDGET_MAX_MB = 65_536;

/** Whether a texture version's facts allow streaming (a KTX2, plain or an array, with a chain past the tail). */
export function textureHasStreamableChain(metrics: unknown): boolean {
  if (!isPlainObject(metrics) || metrics['format'] !== 'ktx2') return false;
  const w = metrics['width'];
  const h = metrics['height'];
  const levels = metrics['levels'];
  if (typeof w !== 'number' || typeof h !== 'number' || typeof levels !== 'number' || levels < 2) return false;
  return Math.max(w, h) > TEXTURE_STREAM_TAIL_PX;
}

/** A texture record's streaming as the game uses it: its own setting, else on above the default size (an array: all its layers' texels). */
export function textureStreamingOf(record: { kind?: unknown; currentVersion?: unknown; versions?: readonly unknown[]; streaming?: unknown }): boolean {
  if (record.kind !== 'texture') return false;
  const versions = Array.isArray(record.versions) ? record.versions : [];
  const current = versions.find((v) => isPlainObject(v) && v['version'] === record.currentVersion) ?? versions[versions.length - 1];
  const metrics = isPlainObject(current) ? current['metrics'] : undefined;
  if (!textureHasStreamableChain(metrics)) return false;
  if (typeof record.streaming === 'boolean') return record.streaming;
  const m = metrics as Record<string, number>;
  if (Math.max(m['width']!, m['height']!) > TEXTURE_STREAMING_DEFAULT_ABOVE_PX) return true;
  // An array is as heavy as its layers together, however small one of them is.
  return m['layers'] !== undefined && m['width']! * m['height']! * m['layers'] > TEXTURE_STREAMING_DEFAULT_ABOVE_PX ** 2;
}

/** The record-level `streaming` setting: a boolean, textures only (absent: by size). */
export function validateTextureStreamingField(a: Record<string, unknown>, path: string, errors: ModelErrorV2[], isTexture: boolean): void {
  const v = a['streaming'];
  if (v === undefined) return;
  if (!isTexture) errors.push(unexpectedField(`${path}/streaming`, 'streaming', 'only a texture asset streams its mips'));
  else if (typeof v !== 'boolean') errors.push(fieldType(`${path}/streaming`, v, 'boolean'));
}

/** The project's upper bound on the streamed textures' budget (`texture_budget_mb` as bytes, clamped; null: not set). */
export function textureBudgetBoundOf(settings: Readonly<Record<string, unknown>> | undefined): number | null {
  const v = settings?.['texture_budget_mb'];
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(Math.min(TEXTURE_BUDGET_MAX_MB, Math.max(TEXTURE_BUDGET_MIN_MB, v)) * 1024 * 1024) : null;
}

/**
 * The streamed textures' budget (bytes): the machine's (`memoryBudgetBytes(level, 'textures', machine)`; absent: the
 * floor, {@link TEXTURE_BUDGET_DEFAULT_MB}) under the project's `texture_budget_mb` where it sets one: an upper bound,
 * never a raise past the machine's.
 */
export function textureBudgetBytesOf(settings: Readonly<Record<string, unknown>> | undefined, machineBytes: number = TEXTURE_BUDGET_DEFAULT_MB * 1024 * 1024): number {
  return Math.min(machineBytes, textureBudgetBoundOf(settings) ?? Infinity);
}
