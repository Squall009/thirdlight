/**
 * Export bundle import-graph check,
 * verified over the esbuild `--metafile` output.
 *
 * Allowed: the export bootstrap file (packages/exporter/src/export-bootstrap.ts
 * only), the shared production composition `game-host` and the generic engine
 * packages — `runtime` (with its `nav`), `three-adapter` (with its
 * `effects`), `project-model` (with the pure `voxel` formats it names),
 * `input`, `physics-rapier`, `shared` — plus `three`, the pinned
 * `@dimforge/rapier3d-compat` (the backend's `js/physics-3d.js` of a game
 * with physics), the pinned `fzstd` (in the graph of `js/voxel-worker.js`
 * only, a game with voxel worlds), and the per-snapshot
 * virtual module the export build generates in memory
 * (`thirdlight:export-modules`). A
 * module package outside that set is allowed only when the manifest names
 * one of its modules.
 *
 * Forbidden (any node): `backend`, `editor`, `workspace`, `commands`,
 * `mcp-adapter`, `protocol`, `exporter` beyond the entry and its content
 * reader (`export-content-reader.ts`), `behavior-build`,
 * `asset-pipeline`, and any `node:` builtin. A bundle built from the frozen
 * engine (`export-engine.ts`) may link no engine source of the working tree:
 * the copy and the live tree must never mix. Pure data processing, no I/O.
 */

import { ENGINE_PACKAGES, inFrozenEngine, modulePackagesOf } from './export-engine';

export interface GraphReport {
  ok: boolean;
  /** The forbidden module names (≤ 8 reported). */
  forbidden: string[];
}

const MAX_REPORTED = 8;

/**
 * The exporter's one shared platform file: the reader of the export's own
 * files, linked by the page and the simulation worker alike.
 */
const CONTENT_READER_FILE = 'export-content-reader.ts';

/** The virtual-module keys the export build generates (esbuild namespaces them). */
const VIRTUAL_KEYS = new Set(['thirdlight-export-modules:export-modules']);

/** Metafile keys are absolute or cwd-relative; normalize separators. */
function normalize(p: string): string {
  return p.replace(/\\/g, '/');
}

/** A path from its `packages/` segment on, so absolute and relative keys compare equal. */
function toRepoRel(p: string): string {
  const i = p.lastIndexOf('packages/');
  return i >= 0 ? p.slice(i) : p;
}

/** The voxel worker's entry file (`js/voxel-worker.js`): the one bundle that decodes region files' chunk frames. */
export const VOXEL_WORKER_ENTRY_FILE = 'export-voxel-worker.ts';

function allowed(p: string, packages: readonly string[], zstd: boolean): boolean {
  if (packages.some((name) => p.includes(`packages/${name}/src/`))) return true;
  if (p.includes('node_modules/three/')) return true;
  // The pinned zstd decoder of voxel region files' chunk frames, in the voxel worker's graph only.
  if (zstd && p.includes('node_modules/fzstd/')) return true;
  // The approved physics pin (decision 0007): the compat build and its inlined WASM module.
  return p.includes('node_modules/@dimforge/rapier3d-compat/');
}

/**
 * Check every module in the export bundle's metafile input graph against the
 * engine packages plus the packages of the manifest's modules (`moduleIds`).
 */
export function checkBundleGraphM3(metafile: { inputs: Record<string, unknown> }, bootstrapEntry: string, moduleIds: readonly string[]): GraphReport {
  const boot = toRepoRel(normalize(bootstrapEntry));
  const zstd = boot.endsWith(`/${VOXEL_WORKER_ENTRY_FILE}`);
  const frozen = inFrozenEngine(bootstrapEntry);
  const packages = [...new Set([...ENGINE_PACKAGES, ...modulePackagesOf(moduleIds)])];
  const forbidden: string[] = [];
  const reject = (p: string): void => {
    if (forbidden.length < MAX_REPORTED) forbidden.push(p);
  };
  for (const key of Object.keys(metafile.inputs ?? {})) {
    const p = normalize(key);
    if (p.startsWith('node:')) {
      reject(p);
      continue;
    }
    if (VIRTUAL_KEYS.has(p)) continue;
    if (toRepoRel(p) === boot) continue;
    if (p.includes('packages/exporter/')) {
      // Only the entry file and the content reader of the exporter may enter the graph (from the same engine).
      if (toRepoRel(p) !== `packages/exporter/src/${CONTENT_READER_FILE}` || (frozen && !inFrozenEngine(p))) reject(p);
      continue;
    }
    if (frozen && /(^|\/)packages\/[^/]+\/src\//.test(p) && !inFrozenEngine(p)) {
      reject(p);
      continue;
    }
    if (allowed(p, packages, zstd)) continue;
    reject(p);
  }
  return { ok: forbidden.length === 0, forbidden };
}
