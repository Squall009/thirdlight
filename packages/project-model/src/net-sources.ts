/**
 * Where a play's network endpoints connect for a test — a setting of Play
 * and playtests (never project data, never in an export), per endpoint id:
 *
 * - `live`: the endpoint's own Play address (the default for an endpoint
 *   not named);
 * - `recording`: a recorded run's file in the game folder plays the server:
 *   each connection the game opens receives what that run's connection
 *   received, at the same times after it opened (no server needed);
 * - `mock`: a server script in the game folder (a Node module) plays it.
 *
 * The backend serves a recording or a mock on this machine and gives Play
 * that address for the endpoint. Pure: no I/O.
 */
import { NET_ENDPOINT_ID_RE } from './net-endpoints';

export type NetEndpointSource =
  | { readonly source: 'live' }
  /** `connection`: which of the run's connections plays the server (its number; absent: the first). */
  | { readonly source: 'recording'; readonly file: string; readonly connection?: number }
  | { readonly source: 'mock'; readonly script: string };

/** The largest recording a source reads (bytes). */
export const NET_SOURCE_RECORDING_MAX_BYTES = 64 * 1024 * 1024;
/** The longest game-folder path a source names (characters). */
const PATH_MAX = 256;
/** At most this many endpoints named in one play's sources. */
const SOURCES_MAX = 16;

/** Whether a path is relative, inside the game folder, with the given endings. */
function folderPathProblem(path: unknown, ends: readonly string[]): string | null {
  if (typeof path !== 'string' || path.length < 1 || path.length > PATH_MAX) return `a path in the game folder of 1-${PATH_MAX} characters`;
  if (path.startsWith('/') || path.includes('\\') || /^[A-Za-z]:/.test(path) || path.split('/').some((p) => p === '..' || p === '' || p === '.')) return 'a relative path inside the game folder (no "..", no leading "/")';
  return ends.some((e) => path.endsWith(e)) ? null : `a file ending in ${ends.join(' or ')}`;
}

/** The sources checked and rebuilt field by field, or why not (`path`: the field). */
export function netSourcesOf(value: unknown): { ok: true; value: Readonly<Record<string, NetEndpointSource>> } | { ok: false; path: string; message: string } {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { ok: false, path: '', message: 'net sources are an object { endpointId: { source: live | recording | mock, ... } }' };
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > SOURCES_MAX) return { ok: false, path: '', message: `at most ${SOURCES_MAX} endpoints` };
  const out: Record<string, NetEndpointSource> = {};
  for (const [id, raw] of entries) {
    const at = `/${id.slice(0, 40)}`;
    if (!NET_ENDPOINT_ID_RE.test(id)) return { ok: false, path: at, message: 'an endpoint id (a lower-case letter, then lower-case letters, digits, _ or -)' };
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, path: at, message: 'a source is { source: live } | { source: recording, file, connection? } | { source: mock, script }' };
    const r = raw as Record<string, unknown>;
    const allowed = r['source'] === 'live' ? ['source'] : r['source'] === 'recording' ? ['source', 'file', 'connection'] : r['source'] === 'mock' ? ['source', 'script'] : null;
    if (allowed === null) return { ok: false, path: `${at}/source`, message: 'source is live, recording or mock' };
    const extra = Object.keys(r).find((k) => !allowed.includes(k));
    if (extra !== undefined) return { ok: false, path: `${at}/${extra.slice(0, 40)}`, message: `a ${String(r['source'])} source takes ${allowed.join(', ')}` };
    if (r['source'] === 'live') out[id] = Object.freeze({ source: 'live' });
    else if (r['source'] === 'recording') {
      const p = folderPathProblem(r['file'], ['.json']);
      if (p !== null) return { ok: false, path: `${at}/file`, message: `file is ${p}` };
      const c = r['connection'];
      if (c !== undefined && (!Number.isSafeInteger(c) || (c as number) < 1)) return { ok: false, path: `${at}/connection`, message: 'connection is a connection number of the recorded run (1 or more)' };
      out[id] = Object.freeze({ source: 'recording', file: r['file'] as string, ...(c !== undefined ? { connection: c as number } : {}) });
    } else {
      const p = folderPathProblem(r['script'], ['.mjs', '.js']);
      if (p !== null) return { ok: false, path: `${at}/script`, message: `script is ${p}` };
      out[id] = Object.freeze({ source: 'mock', script: r['script'] as string });
    }
  }
  return { ok: true, value: Object.freeze(out) };
}
