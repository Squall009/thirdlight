/**
 * A material that names a texture no asset of the project holds (a lost
 * sidecar nothing could put back, two ids folded onto one file) does not
 * stop the project from opening: the open reads the material without that
 * texture — the slot left empty, an instance's value back to its default,
 * one layer of a per-layer list left empty — and says which material, where
 * and which id in the Problems log. Only what is read changes: the material's
 * file keeps naming the id until the material is saved again (or the texture
 * comes back), so a texture put back later is found again at the next open.
 *
 * Anything else a load refuses still refuses: these are cleared only when
 * every error of the load is one of them.
 */
import type { LoadDetail } from './errors';

/** One texture reference the open left out. */
export interface ClearedTexture {
  readonly materialId: string;
  /** Where in the material (`textures/<slot>`, `values/<key>[/<layer>]`, `parameters/<n>/default[/<layer>]`). */
  readonly where: string;
  readonly assetId: string;
}

const CLEARABLE = /^\/materials\/(\d+)\/((?:textures|values)\/[^/]+|parameters\/\d+\/default)(?:\/(\d+))?$/;

const unescape = (seg: string): string => seg.replace(/~1/g, '/').replace(/~0/g, '~');

/**
 * The content with every missing texture a load's errors name left out of
 * its material, and what was left out; null when any error is something
 * else (or names something that is there).
 */
export function clearMissingTextures(content: unknown, errors: readonly LoadDetail[], assetIds: ReadonlySet<string>): { content: unknown; cleared: ClearedTexture[] } | null {
  if (errors.length === 0 || content === null || typeof content !== 'object') return null;
  const materials = (content as { materials?: unknown }).materials;
  if (!Array.isArray(materials)) return null;
  const next = [...materials] as Record<string, unknown>[];
  const copied = new Set<number>();
  const cleared: ClearedTexture[] = [];
  for (const e of errors) {
    const found = (e as { found?: unknown }).found;
    const m = e.code === 'asset_reference_missing' && typeof found === 'string' && !assetIds.has(found) ? CLEARABLE.exec(e.path) : null;
    if (m === null) return null;
    const i = Number(m[1]);
    const mat = next[i];
    if (mat === null || typeof mat !== 'object') return null;
    if (!copied.has(i)) {
      next[i] = structuredClone(mat);
      copied.add(i);
    }
    const [field, key, rest] = m[2]!.split('/') as [string, string, string?];
    const target = next[i]!;
    // The holder of the value: textures / values (by key), or a parameter (its default).
    const holder = field === 'parameters' ? ((target['parameters'] as Record<string, unknown>[] | undefined)?.[Number(key)] ?? null) : ((target[field] as Record<string, unknown> | undefined) ?? null);
    const name = field === 'parameters' ? (rest ?? 'default') : unescape(key);
    if (holder === null || typeof holder !== 'object') return null;
    const layer = m[3];
    if (layer !== undefined) {
      const list = holder[name];
      if (!Array.isArray(list) || list[Number(layer)] !== found) return null;
      list[Number(layer)] = '';
    } else if (holder[name] !== found) return null;
    else if (field === 'parameters') holder[name] = '';
    else delete holder[name];
    cleared.push({ materialId: String(target['materialId']), where: m[2]! + (layer !== undefined ? `/${layer}` : ''), assetId: found as string });
  }
  return { content: { ...(content as Record<string, unknown>), materials: next }, cleared };
}
