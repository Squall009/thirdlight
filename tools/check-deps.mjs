#!/usr/bin/env node
/**
 * Thirdlight dependency pin check.
 *
 * One root lockfile (npm). Package `dependencies` use exact
 * pinned versions (no ranges) from the `PINS` table. This check:
 *
 *   1. runs `npm ls --depth=0 --json` and FAILS on npm execution or tree
 *      errors before anything else — a non-zero npm exit (e.g. ELSPROBLEMS:
 *      a package manifest added without `npm install`), any top-level
 *      `problems`/`error` record, and any missing/invalid tree entry
 *      (workspace packages INCLUDED — they are filtered only from the pin
 *      comparison, never from error reporting);
 *   2. compares every installed non-workspace package against the pins —
 *      a version drift fails, and an installed package that is not a pin
 *      at all fails (any addition is an owner-approved decision change);
 *   3. checks every declared dependency spec (root + workspace packages,
 *      all dep sections) is an exact version — no `^`, `~`, ranges, `*`,
 *      `file:`, `workspace:` — and, for pinned names, equals the pin;
 *      workspace-internal deps must equal the target's current version.
 *
 * Pins not yet installed are NOT a failure: their consumer package is not
 * implemented yet (the lockfile reflects only implemented packages) — they
 * are reported as pending.
 *
 * Plain Node, no new dependency. Any violation ⇒ non-zero exit.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

/** The approved stack pins. */
export const PINS = {
  typescript: '5.9.3',
  esbuild: '0.28.2',
  vitest: '5.0.5',
  ws: '8.23.4',
  three: '0.187.0',
  '@types/three': '0.187.0',
  '@modelcontextprotocol/sdk': '1.32.3',
  react: '19.3.0',
  'react-dom': '19.3.0',
  '@types/react': '19.3.0',
  '@types/react-dom': '19.3.0',
  // The physics backend (decision 0007).
  '@dimforge/rapier3d-compat': '0.20.0',
  '@playwright/test': '1.62.1',
  'playwright-core': '1.62.1',
  '@types/node': '22.20.4',
  '@types/ws': '8.18.1',
  // The script editor (CodeMirror 6, editor bundle only).
  '@codemirror/state': '6.7.6',
  '@codemirror/view': '6.43.13',
  '@codemirror/language': '6.12.4',
  '@codemirror/commands': '6.11.1',
  '@codemirror/autocomplete': '6.20.3',
  '@codemirror/lint': '6.9.7',
  '@codemirror/search': '6.7.2',
  '@codemirror/lang-javascript': '6.2.5',
  '@lezer/common': '1.5.3',
  '@lezer/highlight': '1.2.4',
  '@lezer/lr': '1.4.10',
  '@lezer/javascript': '1.5.5',
  // KTX2 encoding on import: the Basis Universal
  // encoder (its bundled WASM build) and a JPEG decoder for JPEG sources.
  'ktx2-encoder': '0.6.0',
  'jpeg-js': '0.4.4',
  // libwebp's decoder (WASM) for WebP sources: a WebP texture or a model's
  // WebP image is encoded to KTX2 like a PNG.
  '@jsquash/webp': '1.5.0',
  // A voxel world's heightmap import: TIFF and GeoTIFF read a strip or tile at a
  // time (integer and float samples, the GDAL no-data tag). MIT.
  geotiff: '3.0.5',
  // Generated levels of detail: meshoptimizer's simplifier and the triangle
  // order of its encoder (their bundled WASM builds), for models without
  // authored levels and meshes the engine makes.
  meshoptimizer: '1.1.1',
  // `npm run lint` (root dev only): ESLint's flat config, typescript-eslint for
  // the typed rules, and the React hooks rules for the editor.
  eslint: '10.17.0',
  'typescript-eslint': '8.76.0',
  'eslint-plugin-react-hooks': '7.1.1',
  // The voxel chunk codec's zstd frames in the browser (no native zstd there):
  // a pure-JS decoder, in the editor bundle (the voxel workers), in an
  // export's js/voxel-worker.js, in the game server's voxel worker, and
  // measured by tools/voxel-bench.
  fzstd: '0.1.1',
};

/** Scope/consumer notes for the pending-pin report. */
const PIN_CONSUMERS = {
  ws: 'backend (packet 09), game-server (the port players connect to)',
  three: 'three-adapter (packet 08)',
  '@types/three': 'three-adapter, dev (packet 08)',
  '@modelcontextprotocol/sdk': 'mcp-adapter (packet 11)',
  react: 'editor (packet 10)',
  'react-dom': 'editor (packet 10)',
  '@types/react': 'editor, dev (packet 10)',
  '@types/react-dom': 'editor, dev (packet 10)',
  typescript: 'workspace (root dev) + behavior-build (the script check\'s type checker; loaded from node_modules, never in a browser bundle)',
  esbuild: 'workspace build script (root dev) + exporter (packet 12)',
  vitest: 'workspace (root dev)',
  '@types/node': 'Node-side packages (backend, workspace, exporter, mcp-adapter), dev — replaces the hand-written ambient stubs (D21)',
  '@types/ws': 'backend, game-server, dev',
  '@codemirror/state': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/view': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/language': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/commands': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/autocomplete': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/lint': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/search': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@codemirror/lang-javascript': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@lezer/common': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@lezer/highlight': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@lezer/lr': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  '@lezer/javascript': 'editor (phase 16.3 script editor; never in the runtime/export bundle)',
  'playwright-core': 'backend (phase 11: the headless editor for MCP play; same version as @playwright/test)',
  'ktx2-encoder': 'backend (phase 25.19: KTX2 encoding on import, in a worker thread; never in a browser bundle; decision 0006)',
  'jpeg-js': 'backend (phase 25.19: decodes JPEG sources for KTX2 encoding; decision 0006)',
  '@jsquash/webp': 'backend (decodes WebP sources for KTX2 encoding, in the encoder worker; never in a browser bundle; decision 0006)',
  geotiff: 'backend (a voxel world\'s heightmap import reads TIFF and GeoTIFF with it, a window of rows at a time; never in a browser bundle)',
  meshoptimizer: 'asset-pipeline (the mesh simplifier and the triangle order: generated levels of detail at import; loaded on first use)',
  eslint: 'workspace lint (root dev; never in a bundle)',
  'typescript-eslint': 'workspace lint (root dev; never in a bundle)',
  'eslint-plugin-react-hooks': 'workspace lint (root dev; never in a bundle)',
  fzstd: 'tools/voxel-bench (root dev), editor (the voxel world page\'s, Play\'s and the Scene view\'s voxel workers) the export\'s js/voxel-worker.js and the game server\'s voxel worker: decode the region files\' zstd chunk frames',
  '@dimforge/rapier3d-compat':
    'physics-rapier — the exact 0.20.0 pin (decisions 0005, 0007); only in the separate physics-3d.js bundle a game with physics loads',
};

/** Exact semver string: no ^, ~, ranges, *, file:, workspace:, etc. */
const RE_EXACT = /^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/;

/**
 * Walk an `npm ls --depth=0 --json` tree; collect {name, version, where}
 * for registry packages. npm keys dependency entries by package name and the
 * entry objects carry `version`/`resolved`/`invalid` (no `name` field), so
 * the name comes from the key.
 */
export function collectInstalled(nodeLsJson) {
  const out = [];
  const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const SECTION_KEYS = new Set([
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
    'workspaceDependencies',
    'node_modules',
  ]);
  const isEntry = (v) =>
    isObj(v) &&
    (typeof v.version === 'string' ||
      typeof v.invalid === 'boolean' ||
      typeof v.missing === 'boolean' ||
      typeof v.resolved === 'string');
  const walkEntry = (o, where, name) => {
    if (
      name !== undefined &&
      (typeof o.version === 'string' || o.invalid === true || o.missing === true)
    ) {
      out.push({
        name,
        version: typeof o.version === 'string' ? o.version : '(invalid/missing)',
        where,
        invalid: Boolean(o.invalid) || Boolean(o.missing),
      });
    }
    for (const [k, v] of Object.entries(o)) {
      if (!isObj(v)) continue;
      if (SECTION_KEYS.has(k)) {
        for (const [k2, entry] of Object.entries(v)) {
          if (isObj(entry)) walkEntry(entry, where ? `${where}.${k}.${k2}` : `${k}.${k2}`, k2);
        }
      } else if (isEntry(v)) {
        walkEntry(v, where ? `${where}.${k}` : k, k);
      }
    }
  };
  walkEntry(nodeLsJson, '', undefined);
  return out.filter((e) => !e.name.startsWith('@thirdlight/'));
}

/**
 * Report npm tree health: top-level `problems`/`error` records and
 * missing/invalid entries — workspace packages INCLUDED (they are filtered
 * only from the pin comparison, never from error reporting).
 */
export function collectTreeIssues(tree) {
  const issues = [];
  const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const SECTION_KEYS = new Set([
    'dependencies',
    'devDependencies',
    'peerDependencies',
    'optionalDependencies',
    'workspaceDependencies',
    'node_modules',
  ]);
  if (Array.isArray(tree.problems)) {
    for (const p of tree.problems) issues.push(`npm tree problem: ${String(p)}`);
  }
  if (isObj(tree.error)) {
    const parts = [tree.error.code ?? 'ERROR'];
    if (tree.error.summary) parts.push(`— ${tree.error.summary}`);
    if (tree.error.detail) parts.push(`(${tree.error.detail})`);
    issues.push(`npm tree error: ${parts.join(' ')}`);
  }
  const walkEntry = (o, where, name) => {
    if (name !== undefined) {
      if (o.missing === true) {
        issues.push(
          `missing npm tree entry: '${name}' at ${where || 'root'} (UNMET — the ` +
            `manifest exists but the workspace link/install is missing; run \`npm install\`)`,
        );
      } else if (o.invalid === true) {
        issues.push(
          `invalid npm tree entry: '${name}' at ${where || 'root'} (invalid per npm ls)`,
        );
      }
    }
    for (const [k, v] of Object.entries(o)) {
      if (!isObj(v)) continue;
      if (SECTION_KEYS.has(k)) {
        for (const [k2, entry] of Object.entries(v)) {
          if (isObj(entry)) walkEntry(entry, where ? `${where}.${k}.${k2}` : `${k}.${k2}`, k2);
        }
      } else if (
        typeof v.version === 'string' ||
        typeof v.invalid === 'boolean' ||
        typeof v.missing === 'boolean' ||
        typeof v.resolved === 'string'
      ) {
        walkEntry(v, where ? `${where}.${k}` : k, k);
      }
    }
  };
  walkEntry(tree, '', undefined);
  return issues;
}

/**
 * Check 6, steps 1+2: npm execution/tree health (before pin filtering), then
 * the pin comparison of the non-workspace installed tree. `ls`: the raw
 * `{ status, stdout, stderr }` of `npm ls --depth=0 --json`.
 */
export function checkInstalledTree(ls, pins = PINS) {
  const violations = [];
  if (ls.status !== 0) {
    const errs = (ls.stderr ?? '')
      .split('\n')
      .filter((l) => l.startsWith('npm ERR!'))
      .filter((l) => !l.includes('complete log') && !l.includes('debug-0.log'))
      .map((l) => l.replace(/^npm ERR!\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 3)
      .join(' | ');
    violations.push(
      `npm ls --depth=0 --json exited with status ${ls.status} — the workspace ` +
        'install is broken (a package manifest added without `npm install` is ' +
        `the typical cause; dependencies.md §2); npm said: ${errs || '(no npm ERR output)'}`,
    );
  }
  let tree = null;
  try {
    tree = JSON.parse(ls.stdout);
  } catch {
    if (ls.status === 0) {
      violations.push(
        'could not parse `npm ls --depth=0 --json` output as JSON (stdout head: ' +
          `${String(ls.stdout).slice(0, 200).trim() || '(empty)'})`,
      );
    }
    return { violations, installed: [], pending: Object.keys(pins).sort() };
  }
  // tree health (top-level problems/error records + missing/invalid entries,
  // workspace packages included) is reported once by collectTreeIssues;
  // the execution failure above is a distinct fact (npm's exit status).
  violations.push(...collectTreeIssues(tree));
  const installed = collectInstalled(tree);
  const cmp = compareInstalled(installed, pins);
  violations.push(...cmp.violations);
  return { violations, installed, pending: cmp.pending };
}

/** Compare installed packages against the pins. */
export function compareInstalled(installed, pins = PINS) {
  const violations = [];
  const seen = new Map(); // name -> [versions]
  for (const { name, version, where } of installed) {
    if (name === 'thirdlight') continue;
    const list = seen.get(name) ?? [];
    list.push(version);
    seen.set(name, list);
    if (pins[name] && pins[name] !== version) {
      violations.push(
        `version drift: '${name}'@${version} installed at ${where || 'root'} but the dependencies.md §7 pin is ${name}@${pins[name]}`,
      );
    } else if (!pins[name]) {
      violations.push(
        `unpinned dependency: '${name}'@${version} at ${where || 'root'} is not in the dependencies.md §7 pin table — any addition is an owner-approved decision change (dependencies.md §9)`,
      );
    }
  }
  const pending = Object.keys(pins)
    .sort()
    .filter((n) => !seen.has(n));
  return { violations, pending, installed: Object.fromEntries(seen) };
}

const DEP_SECTIONS = [
  'dependencies',
  'devDependencies',
  'peerDependencies',
  'optionalDependencies',
];

/**
 * Check declared dependency specs for exact versions (no ranges) and pin
 * agreement. `pkgs`: [{ name, file, pkgJson, version }] including the root.
 */
export function checkDeclaredDeps(pkgs, pins = PINS) {
  const violations = [];
  const byName = new Map(pkgs.map((p) => [p.name, p]));
  for (const p of pkgs) {
    for (const section of DEP_SECTIONS) {
      const deps = p.pkgJson[section] ?? {};
      for (const [name, spec] of Object.entries(deps)) {
        if (typeof spec !== 'string' || !RE_EXACT.test(spec)) {
          violations.push(
            `${p.file}: ${section} entry '${name}' uses '${spec}' — dependency versions must be exact (no ranges), dependencies.md §5.6`,
          );
          continue;
        }
        if (name.startsWith('@thirdlight/')) {
          const unit = byName.get(name);
          if (unit && unit.version !== spec) {
            violations.push(
              `${p.file}: ${section} entry '${name}'@${spec} — workspace dep must equal the target's current version ${unit.version} (exact versions, no ranges, dependencies.md §5.6)`,
            );
          }
          continue;
        }
        if (pins[name] && pins[name] !== spec) {
          violations.push(
            `${p.file}: ${section} entry '${name}'@${spec} — the dependencies.md §7 pin is ${name}@${pins[name]}`,
          );
        } else if (!pins[name]) {
          violations.push(
            `${p.file}: ${section} entry '${name}'@${spec} — not in the dependencies.md §7 pin table (any addition is an owner-approved decision change, dependencies.md §9)`,
          );
        }
      }
    }
  }
  return violations;
}

function readWorkspacePkgs(root) {
  const out = [];
  const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  out.push({
    name: rootPkg.name ?? '(root)',
    file: 'package.json',
    pkgJson: rootPkg,
    version: rootPkg.version,
  });
  const dir = join(root, 'packages');
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const f = join(dir, e.name, 'package.json');
    if (!existsSync(f)) continue;
    const pkgJson = JSON.parse(readFileSync(f, 'utf8'));
    out.push({
      name: pkgJson.name ?? e.name,
      file: join('packages', e.name, 'package.json'),
      pkgJson,
      version: pkgJson.version,
    });
  }
  return out;
}

/** The engine's own record of its toolchain (TypeScript: this tool reads its text, it cannot import it). */
export const TOOLCHAIN_PINS_FILE = 'packages/project-model/src/manifest.ts';

/**
 * The toolchain the engine records in manifests (`TOOLCHAIN_PINS` in
 * TOOLCHAIN_PINS_FILE) must be the installed pins: a pin moved here and not
 * there would record a bundler or renderer the build does not use.
 * `text`: that file's source. Returns violations.
 */
export function checkToolchainPins(text, pins = PINS) {
  const m = /export const TOOLCHAIN_PINS = Object\.freeze\(\{([^}]*)\}/.exec(text);
  if (m === null) return [`${TOOLCHAIN_PINS_FILE}: no TOOLCHAIN_PINS = Object.freeze({ … }) found`];
  const violations = [];
  const entries = [...m[1].matchAll(/([A-Za-z_$][\w$]*|'[^']+')\s*:\s*'([^']*)'/g)];
  if (entries.length === 0) violations.push(`${TOOLCHAIN_PINS_FILE}: TOOLCHAIN_PINS names no pin`);
  for (const [, rawName, version] of entries) {
    const name = rawName.replace(/^'|'$/g, '');
    if (!(name in pins)) violations.push(`${TOOLCHAIN_PINS_FILE}: TOOLCHAIN_PINS.${name} is not an approved pin`);
    else if (pins[name] !== version) violations.push(`${TOOLCHAIN_PINS_FILE}: TOOLCHAIN_PINS.${name} is ${version}, the pin is ${pins[name]}`);
  }
  return violations;
}

/** The Electron release desktop builds use (not an npm package: its version and per-platform zip hashes). */
export const ELECTRON_PIN_FILE = 'packages/backend/src/desktop/electron-pin.json';
/** The desktop shell's hand-copied Electron declarations, whose header names the release they were copied from. */
export const ELECTRON_DECL_FILE = 'packages/desktop-shell/src/electron.d.ts';
export const ELECTRON_PLATFORMS = ['win32-x64', 'linux-x64'];

/**
 * The Electron pin is well formed (an exact version, one SHA-256 per platform zip and nothing else) and the shell's
 * declaration file was copied from that same release.
 */
export function checkElectronPin(pinText, declText) {
  let pin;
  try {
    pin = JSON.parse(pinText);
  } catch {
    return [`${ELECTRON_PIN_FILE}: not JSON`];
  }
  const v = [];
  const version = pin?.version;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) return [`${ELECTRON_PIN_FILE}: version must be an exact x.y.z`];
  const files = pin.files;
  if (files === null || typeof files !== 'object' || Array.isArray(files)) return [`${ELECTRON_PIN_FILE}: files must be an object`];
  const want = ELECTRON_PLATFORMS.map((p) => `electron-v${version}-${p}.zip`);
  for (const name of want) {
    if (!(name in files)) v.push(`${ELECTRON_PIN_FILE}: no hash for ${name}`);
    else if (typeof files[name] !== 'string' || !/^[0-9a-f]{64}$/.test(files[name])) v.push(`${ELECTRON_PIN_FILE}: ${name} is not a SHA-256`);
  }
  for (const name of Object.keys(files)) if (!want.includes(name)) v.push(`${ELECTRON_PIN_FILE}: ${name} is not a pinned platform zip`);
  const extra = Object.keys(pin).filter((k) => k !== 'version' && k !== 'files');
  if (extra.length > 0) v.push(`${ELECTRON_PIN_FILE}: unknown field(s) ${extra.join(', ')}`);
  {
    const m = /Electron (\d+\.\d+\.\d+)/.exec(declText.slice(0, 2000));
    if (m === null) v.push(`${ELECTRON_DECL_FILE}: its header names no Electron version`);
    else if (m[1] !== version) v.push(`${ELECTRON_DECL_FILE}: copied from Electron ${m[1]}, the pin is ${version}`);
  }
  return v;
}

function main() {
  const root = process.cwd();

  // 1+2: npm execution/tree health, then installed tree vs pins.
  const ls = spawnSync('npm', ['ls', '--depth=0', '--json'], {
    cwd: root,
    encoding: 'utf8',
  });
  const { violations, installed, pending } = checkInstalledTree(ls);

  // 3: declared exactness + pin agreement.
  violations.push(...checkDeclaredDeps(readWorkspacePkgs(root)));
  // 4: the engine's recorded toolchain equals the pins.
  violations.push(...checkToolchainPins(readFileSync(join(root, TOOLCHAIN_PINS_FILE), 'utf8')));
  // 5: the Electron pin desktop builds use, and the shell's declarations copied from that release.
  violations.push(...checkElectronPin(readFileSync(join(root, ELECTRON_PIN_FILE), 'utf8'), readFileSync(join(root, ELECTRON_DECL_FILE), 'utf8')));

  if (violations.length > 0) {
    console.error(`check-deps: FAIL — ${violations.length} violation(s):`);
    for (const v of violations) console.error(`  ${v}`);
    process.exit(1);
  }

  console.log('check-deps: OK');
  console.log(`  installed (npm ls --depth=0, non-workspace):`);
  for (const e of installed) {
    if (e.name === 'thirdlight') continue;
    console.log(`    ${e.name} ${e.version} (= §7 pin)`);
  }
  if (pending.length > 0) {
    console.log(
      '  §7 pins not yet installed (consumer package not implemented — dependencies.md §2):',
    );
    for (const n of pending) {
      console.log(`    ${n}@${PINS[n]} — ${PIN_CONSUMERS[n] ?? 'dependencies.md §7'}`);
    }
  }
  console.log('  declared dependency specs: all exact versions (no ranges)');
}

// CLI guard — realpath-based, so it also works when the tool is invoked
// through a symlinked or relative path. (The naive
// `pathToFileURL(argv[1]) === import.meta.url` comparison silently skips
// main() for symlinked tool paths — a silent no-op check.)
function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    return realpathSync(invoked) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) {
  main();
}