/**
 * The list of GPU programs an export ships (`shaders.bin`): the project's recorded one, else an empty one. One that was
 * recorded with another engine build is shipped with a warning: most programs are the same from one build to the next,
 * the others cost the player one compile that nothing uses, and what it lacks each machine adds for itself.
 */
import type { ExportContext } from './export-types';

/** The list's largest size unpacked (bytes): far over what a large game records. */
const UNPACKED_MAX = 256 * 1024 * 1024;

export const SHADER_LIST_STALE = 'export_shader_list_stale';

export function shippedShaderList(ctx: Pick<ExportContext, 'gzip' | 'shaderList'>, engine: string): { file: Uint8Array | null; warnings: { code: string; message: string }[] } {
  if (ctx.gzip === undefined) return { file: null, warnings: [] };
  const empty = ctx.gzip.gzip(new TextEncoder().encode(JSON.stringify({ v: 1, engine, texts: {}, layouts: {}, programs: [] })));
  const recorded = ctx.shaderList?.() ?? null;
  if (recorded === null) return { file: empty, warnings: [] };
  let of: unknown;
  try {
    of = (JSON.parse(new TextDecoder().decode(ctx.gzip.gunzip(recorded, UNPACKED_MAX))) as { engine?: unknown }).engine;
  } catch {
    of = undefined;
  }
  if (of === engine) return { file: recorded, warnings: [] };
  const old = typeof of === 'string';
  return {
    file: old ? recorded : empty,
    warnings: [{ code: SHADER_LIST_STALE, message: `the project's list of shaders ${old ? 'was recorded with another engine build and may lack some' : 'cannot be read and is left out'}: record it again (tools/shader-list.mjs)` }],
  };
}

/** The levels of the game's textures an export ships (`textures.json`): the project's recorded ones, else none. */
export function shippedTextureLevels(ctx: Pick<ExportContext, 'textureLevels'>): Uint8Array {
  const recorded = ctx.textureLevels?.() ?? null;
  try {
    const { v, levels } = JSON.parse(new TextDecoder().decode(recorded ?? new Uint8Array())) as { v?: unknown; levels?: unknown };
    if (recorded !== null && v === 1 && typeof levels === 'object' && levels !== null) return recorded;
  } catch {
    // None was recorded, or it cannot be read: each machine finds out for itself.
  }
  return new TextEncoder().encode('{"v":1,"levels":{}}');
}
