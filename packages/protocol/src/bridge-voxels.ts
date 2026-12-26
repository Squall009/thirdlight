/**
 * The voxel world changes the editor forwards to a running play over the
 * bridge (`tl.voxels.changed`), and the worlds the play says it streams
 * (`tl.voxels.streams`): the editor sends a change only for those.
 *
 * A change is the editor feed's `voxelsChanged` without what a play does not
 * read (the op, the request id, the origin), or, when that would pass the
 * bridge's message bound (a very large copy), only the world and its
 * revision with `whole`: the play then reads the world again whole, as it
 * does after a change it missed. A change that lists no chunks but
 * `reread: 'box'` (a heightmap import) keeps it: the play reads again what it
 * holds in the box, as the editor does. Pure: no I/O.
 */
import { isPlainObject } from '@thirdlight/shared';
import { VOXEL_WORLD_NAME_RE } from '@thirdlight/voxel';
import { BRIDGE_MESSAGE_MAX_BYTES } from './delivery';
import type { VoxelsChangedPayload } from './ws-events';

/** A change's own bound inside a bridge message (the envelope's fields take the rest of BRIDGE_MESSAGE_MAX_BYTES). */
export const BRIDGE_VOXEL_CHANGE_MAX_BYTES = BRIDGE_MESSAGE_MAX_BYTES - 1024;

/** The change fields a play reads (the feed's, without op, requestId and origin). */
const CHANGE_KEYS = ['world', 'before', 'revision', 'chunks', 'reread', 'box', 'parts', 'materialSwaps', 'files', 'grids', 'water', 'plantTiles'] as const;
const BOX_KEYS = ['minX', 'minY', 'minZ', 'maxX', 'maxY', 'maxZ'] as const;

/** A change as the bridge carries it (`whole`: only its world and revision; read the world again). */
export type BridgeVoxelChange = Pick<VoxelsChangedPayload, (typeof CHANGE_KEYS)[number]> | { readonly world: string; readonly revision: number; readonly whole: true };

/** The feed's change as a play is sent it: its fields a play reads, or its world and revision alone past the bound. */
export function bridgeVoxelChangeOf(c: VoxelsChangedPayload): BridgeVoxelChange {
  const kept: Record<string, unknown> = {};
  for (const k of CHANGE_KEYS) if (c[k] !== undefined) kept[k] = c[k];
  if (JSON.stringify(kept).length <= BRIDGE_VOXEL_CHANGE_MAX_BYTES) return kept as BridgeVoxelChange;
  return { world: c.world, revision: c.revision, whole: true };
}

const int = (v: unknown, min = Number.MIN_SAFE_INTEGER): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const ints = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every((x) => int(x));
const list = (v: unknown, each: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(each);
const boxOk = (v: unknown): boolean => isPlainObject(v) && Object.keys(v).length === BOX_KEYS.length && BOX_KEYS.every((k) => int(v[k]));
const chunksOk = (v: unknown): boolean => list(v, (c) => ints(c, 3));
export const isVoxelWorldName = (v: unknown): v is string => typeof v === 'string' && VOXEL_WORLD_NAME_RE.test(v);

/** Why a bridged change is refused (null: it is one). */
export function bridgeVoxelChangeProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'change must be an object';
  if (!isVoxelWorldName(v['world'])) return 'change.world must be a world name';
  if (!int(v['revision'], 0)) return 'change.revision must be an integer ≥ 0';
  if (v['whole'] !== undefined) {
    if (v['whole'] !== true || Object.keys(v).length !== 3) return 'a whole change is {world, revision, whole: true}';
    return null;
  }
  for (const k of Object.keys(v)) if (!(CHANGE_KEYS as readonly string[]).includes(k)) return `unknown change field "${k}"`;
  if (!int(v['before'], 0) || v['before'] > v['revision']) return 'change.before must be an integer from 0 to change.revision';
  if (!chunksOk(v['chunks'])) return 'change.chunks must be [cx, cy, cz] lists';
  if (v['reread'] !== undefined && v['reread'] !== 'box') return 'change.reread must be "box"';
  if (!boxOk(v['box'])) return 'change.box must be a cell box';
  if (!int(v['parts'], 0)) return 'change.parts must be an integer ≥ 0';
  if (!list(v['materialSwaps'], (x) => int(x, 0))) return 'change.materialSwaps must be integers';
  if (!list(v['files'], (f) => isPlainObject(f) && Object.keys(f).length === 2 && typeof f['name'] === 'string' && f['name'].length >= 1 && f['name'].length <= 256 && (f['etag'] === null || typeof f['etag'] === 'string'))) return 'change.files must be {name, etag} rows';
  if (v['grids'] !== undefined && !list(v['grids'], (g) => isPlainObject(g) && Object.keys(g).length === 2 && int(g['grid'], 1) && chunksOk(g['chunks']))) return 'change.grids must be {grid, chunks} rows';
  const w = v['water'];
  if (w !== undefined && !(isPlainObject(w) && Object.keys(w).length === 3 && boxOk(w['box']) && int(w['parts'], 0) && chunksOk(w['chunks']))) return 'change.water must be {box, parts, chunks}';
  if (v['plantTiles'] !== undefined && !list(v['plantTiles'], (t) => ints(t, 2))) return 'change.plantTiles must be [tx, tz] lists';
  return null;
}

/** Why a streamed worlds list is refused (null: it is one). It has no count of its own: the bridge's message bound holds it. */
export function bridgeVoxelStreamsProblem(v: unknown): string | null {
  if (!Array.isArray(v) || !v.every(isVoxelWorldName)) return 'worlds must be a list of world names';
  return null;
}
