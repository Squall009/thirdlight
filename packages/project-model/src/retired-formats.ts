/**
 * The formats the voxel world retired: block layers (their cells, block
 * types, cell fields, stamps, a prop's footprint), heightfield terrain,
 * generated architecture with its four graph kinds, level kits, a spline's
 * terrain and scatter sections, the visual-script nodes that read them, and
 * their two settings.
 *
 * A project that holds them still opens: they stay known names, but are kept,
 * not read. Each is validated only as a JSON value (the size bounds every
 * document has still apply) and canonicalized as the value read, a deep copy
 * with its keys sorted, never field by field, so a save writes back what was
 * read. No command creates or edits them (`retired_format`); removing them
 * stays possible, so a project can be cleaned up by hand. Nothing draws,
 * simulates, collides, streams or ships them, and the Problems log lists them
 * (`retired-systems`) until the last of each kind goes.
 */
import { canonicalJsonValue, isPlainObject } from '@thirdlight/shared';

import type { ModelErrorV2 } from './errors';

/** A retired value as stored: a JSON object kept as read. */
export type RetiredObject = Record<string, unknown>;

/** The scene components that are kept, not read. */
export const RETIRED_COMPONENTS = Object.freeze(['blockLayer', 'blockFootprint', 'terrain', 'architecture'] as const);
export type RetiredComponent = (typeof RETIRED_COMPONENTS)[number];
const RETIRED_COMPONENT_SET: ReadonlySet<string> = new Set(RETIRED_COMPONENTS);
export const isRetiredComponent = (name: string): name is RetiredComponent => RETIRED_COMPONENT_SET.has(name);

/** The scene key holding block layers' cells and regions (the store splits its chunks into the scene's chunk files). */
export const RETIRED_SCENE_KEY = 'blocks';

/** The content lists that are kept, not read. */
export const RETIRED_CONTENT_KEYS = Object.freeze(['blockTypes', 'cellFields', 'blockStamps', 'kits'] as const);
export type RetiredContentKey = (typeof RETIRED_CONTENT_KEYS)[number];
/** The field an entry of each retired content list goes by (its id in messages and Problems lines). */
export const RETIRED_CONTENT_ENTRY_ID: Readonly<Record<RetiredContentKey, string>> = Object.freeze({ blockTypes: 'blockId', cellFields: 'key', blockStamps: 'stampId', kits: 'kitId' });

/** The graph kinds that are kept, not read (generated architecture's). */
export const RETIRED_GRAPH_KINDS = Object.freeze(['architecture-style', 'architecture-preset', 'room-program', 'furnishing-set'] as const);
const RETIRED_GRAPH_KIND_SET: ReadonlySet<string> = new Set(RETIRED_GRAPH_KINDS);
export const isRetiredGraphKind = (kind: unknown): boolean => typeof kind === 'string' && RETIRED_GRAPH_KIND_SET.has(kind);

/** A spline's sections that are kept, not read (they re-shaped terrains and kept their scatter clear). */
export const RETIRED_SPLINE_SECTIONS = Object.freeze(['terrain', 'scatter'] as const);

/** The project settings that are kept, not read. */
export const RETIRED_SETTINGS = Object.freeze(['block_chunk_storage', 'streaming_budget_mb'] as const);

/** The visual-script node families that read block layers, terrain surfaces and scatter (`api.grid.*`, `api.surface.*`, `api.scatter.*`). */
export const RETIRED_NODE_PREFIXES = Object.freeze(['api.grid.', 'api.surface.', 'api.scatter.'] as const);

/**
 * The ops kept for projects that hold retired data: these would create or
 * change it, so they are always refused `retired_format`.
 */
export const RETIRED_EDIT_OPS = Object.freeze(['editBlocks', 'editTerrain', 'setBlockType', 'setCellFields', 'setBlockStamp', 'setKit'] as const);
/** The ops kept so a project can remove retired data: they pass. */
export const RETIRED_REMOVE_OPS = Object.freeze(['deleteBlockType', 'deleteBlockStamp', 'deleteKit'] as const);

/**
 * Names that left the engine with the retired systems and must not be offered
 * as present by the manual, the reference or the MCP tool texts: the script
 * context members (`ctx.grid`, `ctx.surface`, `ctx.scatter`), the read ops and
 * the `tl_content_query` targets that read block layers, terrain and surfaces.
 */
export const REMOVED_CTX_MEMBERS = Object.freeze(['grid', 'surface', 'scatter'] as const);
export const REMOVED_QUERY_OPS = Object.freeze(['queryBlocks', 'queryTerrain', 'querySurface'] as const);
export const REMOVED_QUERY_TARGETS = Object.freeze(['blocks', 'terrain', 'surface'] as const);
export const isRetiredNodeType = (type: unknown): boolean => typeof type === 'string' && RETIRED_NODE_PREFIXES.some((p) => type.startsWith(p));

/** The error code of a command that would create or edit a retired format. */
export const RETIRED_FORMAT_CODE = 'retired_format';
/** Where a project rebuilds what it held: the manual's voxel chapter (a `tl_docs` topic). */
export const VOXEL_CHAPTER_TOPIC = 'features/voxel/index';

/** What each retired system was, for messages. */
export const RETIRED_SYSTEM_NAMES: Readonly<Record<RetiredComponent, string>> = Object.freeze({
  blockLayer: 'block layers',
  blockFootprint: 'block footprints',
  terrain: 'heightfield terrain',
  architecture: 'generated architecture',
});

/**
 * Why a value is not plain JSON (null: it is): only null, booleans, finite
 * numbers, strings, lists and plain objects. Walked without recursion, so a
 * deep value cannot exhaust the stack; its size is bounded by the document's
 * own byte bounds.
 */
export function jsonValueProblem(value: unknown): string | null {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || typeof v === 'string' || typeof v === 'boolean') continue;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return 'a number is finite';
      continue;
    }
    if (Array.isArray(v)) {
      for (const x of v) stack.push(x);
      continue;
    }
    if (isPlainObject(v)) {
      for (const x of Object.values(v)) stack.push(x);
      continue;
    }
    return 'a value is null, a boolean, a finite number, a string, a list or an object';
  }
  return null;
}

/** A retired value is validated only as JSON; `object`: it is a plain object (a component, an entry). */
export function validateRetiredValue(value: unknown, path: string, errors: ModelErrorV2[], what: string, object = true): void {
  if (object && !isPlainObject(value)) {
    errors.push({ code: 'field_type', path, message: `${what} is kept as stored (a retired format): an object`, found: value } as ModelErrorV2);
    return;
  }
  const bad = jsonValueProblem(value);
  if (bad !== null) errors.push({ code: 'field_value', path, message: `${what} is kept as stored (a retired format): ${bad}` } as ModelErrorV2);
}

/** A retired value's canonical form: the value read, deep-copied with its keys sorted. */
export const retiredCopy = <T>(value: T): T => canonicalJsonValue(value) as T;

/**
 * The scene's `blocks` list: kept as read, with the one shape the store needs
 * to split it into its chunk files (each entry names its layer; each chunk its
 * integer column `cx`, `cz`).
 */
export function validateRetiredSceneBlocks(value: unknown, path: string, errors: ModelErrorV2[]): void {
  if (!Array.isArray(value)) {
    errors.push({ code: 'field_type', path, message: 'blocks is kept as stored (a retired format): a list', found: value } as ModelErrorV2);
    return;
  }
  value.forEach((b, i) => {
    const p = `${path}/${i}`;
    validateRetiredValue(b, p, errors, 'a block layer entry');
    if (!isPlainObject(b)) return;
    if (typeof b['entityId'] !== 'string') errors.push({ code: 'field_value', path: `${p}/entityId`, message: 'a block layer entry names its layer (entityId)', found: b['entityId'] } as ModelErrorV2);
    const chunks = b['chunks'];
    if (chunks === undefined) return;
    if (!Array.isArray(chunks)) {
      errors.push({ code: 'field_type', path: `${p}/chunks`, message: 'chunks is a list', found: chunks } as ModelErrorV2);
      return;
    }
    chunks.forEach((c, j) => {
      if (!isPlainObject(c) || !Number.isSafeInteger(c['cx']) || !Number.isSafeInteger(c['cz'])) errors.push({ code: 'field_value', path: `${p}/chunks/${j}`, message: 'a chunk names its column (integer cx, cz)', found: c } as ModelErrorV2);
    });
  });
}

/** A visual-script node's message: what it read is gone (its compile fails naming it). */
export const retiredNodeMessage = (type: string): string =>
  `"${type}" reads ${type.startsWith('api.grid.') ? 'block layers' : type.startsWith('api.surface.') ? 'terrain and block surfaces' : 'stored scatter'}, which were removed with the voxel world: rebuild it with ctx.voxels (tl_docs "${VOXEL_CHAPTER_TOPIC}")`;
