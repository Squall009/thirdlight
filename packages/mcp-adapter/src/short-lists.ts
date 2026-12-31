/**
 * A command's answer as an agent reads it. A batch command's change and its
 * report name every file of it: thousands of asset records are megabytes,
 * more than an agent can read and more than it needs to go on. The editor
 * gets the whole change; here each long list keeps its first entries, and
 * says beside it how many there are.
 */
import { isPlainObject } from '@thirdlight/shared';

/** The entries a long list keeps. */
export const LISTED_MAX = 32;

/** The changes that list many items. */
const BATCH_CHANGES: ReadonlySet<unknown> = new Set(['importAssets', 'updateAssets', 'importResources', 'deleteResources', 'moveResources', 'setLabels']);

/** What a command, a Play start or a file check says of the project's files beside its answer. */
const FILE_REPORTS = ['folderImport', 'assetUpdate', 'check'] as const;

/** An answer with the lists of a batch change and of the file reports cut: `added` of 5,000 is its first 32 and `addedCount: 5000`. */
export function withShortLists(body: unknown): unknown {
  if (!isPlainObject(body)) return body;
  const out: Record<string, unknown> = { ...body };
  if (isPlainObject(out['change']) && BATCH_CHANGES.has(out['change']['type'])) out['change'] = cutLists(out['change']);
  for (const report of FILE_REPORTS) if (out[report] !== undefined) out[report] = cutLists(out[report]);
  // A folder import repeats rejected files at the top level so callers do not miss them.
  if (isPlainObject(out['folderImport']) && Array.isArray(out['rejected']) && out['rejected'].length > LISTED_MAX) {
    if (out['rejectedCount'] === undefined) out['rejectedCount'] = out['rejected'].length;
    out['rejected'] = cutLists(out['rejected'].slice(0, LISTED_MAX));
  }
  // The refusal of an update names each asset.
  if (isPlainObject(out['error']) && Array.isArray(out['error']['details'])) out['error'] = cutLists(out['error']);
  return out;
}

/** The value with every list in it cut (a list of the kinds removed holds a list of ids each). */
export function cutLists(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(cutLists);
  if (!isPlainObject(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    const long = Array.isArray(v) && v.length > LISTED_MAX;
    out[key] = cutLists(long ? v.slice(0, LISTED_MAX) : v);
    // A count the change has already is the one to go by (it may count more than the list holds).
    if (long && value[`${key}Count`] === undefined) out[`${key}Count`] = v.length;
  }
  return out;
}
