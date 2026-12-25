#!/usr/bin/env node
/**
 * Redefinition check. A helper that more than one package needs has one home
 * (the shared leaf for generic algorithms, project-model for domain
 * constants); a second definition drifts from the first, and two copies of a
 * digest or a seeded generator that drift change content digests and saved
 * worlds. So the names below are owned: defining one anywhere but its owner
 * fails the build.
 *
 * A definition is a function, class or variable declaration with an owned
 * name, at any depth (a variable that only aliases another binding, such as
 * `const sha256Hex = sha256HexAsync`, is not a copy). Families whose copies
 * go by many names also carry fingerprints: a numeric constant only that
 * algorithm uses (mulberry32's increment, the CRC-32 polynomial, SHA-256's
 * first round constant). A file that holds a fingerprint but no named
 * definition of the family counts as one copy, listed as `<family> fingerprint`.
 * A family can instead be marked by the shape it builds (`shape`: property
 * names an object literal has all of, inside a named function, in the files
 * under `scope`): the test helpers that build a command envelope are found so,
 * whatever they are called, listed under the helper's name.
 *
 * Copies that exist today are named in the ratchet list (RATCHET_FILE). It
 * only shrinks: the check fails on a copy not on the list, and on a listed
 * copy that is gone (drop its entry with --update). Entries for files in the
 * areas the voxel world retires carry `retired: true`; those files keep their
 * copies until they are deleted with their area.
 *
 * Usage: node tools/check-redefinitions.mjs            (check; exit 1 on a violation)
 *        node tools/check-redefinitions.mjs --update   (drop entries that are gone; never adds)
 *        node tools/check-redefinitions.mjs --list     (every copy found, by family)
 */

import ts from 'typescript';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { committedEntries, handEdits, handEditText } from './ratchet-base.mjs';
import { checkedFiles } from './check-size.mjs';

/** The ratchet list, relative to the workspace root. */
export const RATCHET_FILE = 'tools/redefinition-ratchet.json';

/** This tool names the fingerprints, so it is not scanned itself. */
const SELF = 'tools/check-redefinitions.mjs';

/**
 * The owned names, by family. `owner`: the one file that may define them (it
 * need not exist yet: until a family moves there, every copy is on the
 * ratchet list). `names`: the identifiers copies use. `fingerprints`: numeric
 * constants that mark a copy whatever it is called.
 */
export const OWNED_FAMILIES = Object.freeze([
  {
    family: 'sha256',
    owner: 'packages/shared/src/sha256.ts',
    names: ['sha256Hex', 'sha256HexOfText', 'sha256HexAsync', 'sha256Words'],
    // The first round constant K[0].
    fingerprints: [0x428a2f98],
  },
  {
    family: 'canonical-json',
    owner: 'packages/shared/src/canonical-json.ts',
    names: [
      'canonicalJson',
      'canonicalJsonText',
      'canonicalJsonTextStrict',
      'canonicalJsonKey',
      'canonicalJsonUtf16',
      'canonicalJsonValue',
      'indentedJsonText',
      'canonicalize',
      'compareCodePoints',
    ],
  },
  {
    family: 'utf8',
    owner: 'packages/shared/src/utf8.ts',
    names: ['utf8Encode', 'utf8Decode', 'utf8Length', 'utf8ByteLength', 'utf8LengthPairingAnyHigh', 'utf8LengthPairingHigh'],
  },
  {
    family: 'crc32',
    owner: 'packages/shared/src/crc32.ts',
    names: ['crc32'],
    // The reflected CRC-32 polynomial.
    fingerprints: [0xedb88320],
  },
  {
    family: 'seeded-random',
    owner: 'packages/shared/src/random.ts',
    names: ['mulberry32', 'seededRandom'],
    // mulberry32's state increment.
    fingerprints: [0x6d2b79f5],
  },
  {
    family: 'value-noise',
    owner: 'packages/shared/src/noise.ts',
    names: ['valueNoise', 'valueNoise01', 'fractalNoise01', 'terrainNoise', 'latticeHash', 'latticeHash4', 'seedCellHash', 'tileHash', 'NOISE_HASH_LANES'],
    // The lattice hash's x lane multiplier, which the brushes', ground cover's, wind's and camera shake's hashes share.
    fingerprints: [0x27d4eb2d],
  },
  { family: 'quaternion', owner: 'packages/shared/src/quat.ts', names: ['mulQuat', 'quatMul', 'quatMultiply', 'multiplyQuat', 'quatFromRotation'] },
  {
    family: 'mat4',
    owner: 'packages/shared/src/mat4.ts',
    names: ['mulMat4', 'mat4Multiply', 'multiplyMat4', 'invertMat4', 'composeMat4', 'decomposeMat4'],
  },
  {
    family: 'glb-container',
    owner: 'packages/shared/src/glb.ts',
    names: ['glbChunks', 'readGlb', 'parseGlb', 'splitGlb', 'glbJson', 'writeGlb', 'glbBytes', 'GLB_MAGIC', 'GLB_CHUNK_JSON', 'GLB_CHUNK_BIN', 'CHUNK_JSON', 'CHUNK_BIN'],
    // The JSON chunk type: every reader and writer of the container names it.
    fingerprints: [0x4e4f534a],
  },
  {
    family: 'image-signatures',
    owner: 'packages/shared/src/image-signatures.ts',
    names: ['PNG_SIGNATURE', 'KTX2_IDENTIFIER', 'KTX2_ID', 'isPng', 'isKtx2', 'isKtx2Bytes', 'hasPngSignature', 'hasKtx2Signature'],
  },
  { family: 'png-writer', owner: 'packages/shared/src/png.ts', names: ['pngChunk', 'pngBytes'] },
  {
    family: 'objects',
    owner: 'packages/shared/src/objects.ts',
    names: ['isPlainObject', 'isPlainObjectStrict', 'isPlainRecord', 'isRecord', 'isObject', 'isObj', 'isPlain', 'isRow', 'isMap', 'deepFreeze', 'deepFreezeAll', 'deepFreezeExceptViews', 'deepFreezeForTest'],
  },
  { family: 'lru', owner: 'packages/shared/src/lru.ts', names: ['LruCache', 'LRUCache', 'LruMap', 'BoundedLru'] },
  // The one waypoint follower movers, patrols and networked objects on a server's path advance through.
  { family: 'path-follower', owner: 'packages/runtime/src/path-follower.ts', names: ['pathLengths', 'advancePath', 'pathPosition', 'reversePath', 'seekPath'] },
  // One search core (A*, Dijkstra) and its open list. Block layers' walk (project-model block-walk.ts: its `Heap`,
  // `findWalkPath`, `walkReach`) keeps its own until it retires with them; the ratchet takes no entry added by hand,
  // so its names are not listed here.
  { family: 'path-search', owner: 'packages/shared/src/path-search.ts', names: ['PathSearch', 'MinHeap', 'BinaryHeap', 'PriorityQueue', 'aStar', 'astar', 'dijkstra'] },
  // The CPU ramps light and fade arithmetic share with the shaders they stand for.
  { family: 'falloff', owner: 'packages/shared/src/falloff.ts', names: ['smoothstep', 'distanceAttenuation'] },
  // A stamp comparable across a page's threads (time origin + monotonic clock).
  { family: 'wall-clock', owner: 'packages/shared/src/clock.ts', names: ['wallClock'] },
  // The frame profiler's spans and the one frame arbiter every per-frame time slice comes from.
  { family: 'frame-profiler', owner: 'packages/shared/src/profiler.ts', names: ['SpanRecorder', 'threadProfiler', 'SPAN_CATEGORIES', 'PROFILER_THREADS'] },
  { family: 'frame-arbiter', owner: 'packages/shared/src/frame-arbiter.ts', names: ['FrameArbiter', 'frameArbiter', 'frameSliceMs', 'FRAME_SLICE_DEFAULTS'] },
  {
    family: 'strict-json',
    owner: 'packages/shared/src/strict-json.ts',
    // The parser and its helpers; the callers' own wrappers (protocol's parseStrictJson, the importer's
    // strictJsonParse) map its failures to their error shapes and are not copies.
    names: ['parseStrictJsonText', 'findDuplicateKey', 'escapePointer', 'pointerSegment', 'hasUtf8Bom'],
  },
  {
    // The command errors; fieldMissing/fieldType/fieldValue are left out because project-model's own
    // (cls-less) model errors use those names too.
    family: 'command-errors',
    owner: 'packages/commands/src/errors.ts',
    names: ['invalidRequest', 'fieldUnexpected', 'entityNotFound', 'behaviorPublicationUnavailable', 'behaviorTrustUnacknowledged', 'withBoundedFound'],
  },
  {
    // The workspace's variants of the command errors (another found encoding, key order and wording).
    family: 'workspace-errors',
    owner: 'packages/workspace/src/errors.ts',
    names: ['envelopeInvalidRequest', 'queryFieldUnexpected', 'queryEntityNotFound', 'fieldTypeError', 'fieldValueType', 'behaviorPreparationUnavailable', 'behaviorTrustUnacknowledgedToPrepare', 'diagnosticFound'],
  },
  {
    family: 'digest-format',
    owner: 'packages/project-model/src/content-helpers.ts',
    names: ['DIGEST_RE', 'isDigest', 'PREPARED_DIGEST_RE', 'SOURCE_DIGEST_PATTERN', 'HEX64'],
  },
  { family: 'bounded-found', owner: 'packages/project-model/src/validate.ts', names: ['withFound', 'boundedFound'] },
  { family: 'request-id-format', owner: 'packages/project-model/src/request-id.ts', names: ['REQUEST_ID_RE'] },
  // The voxel world ops: the route, the protocol, the workspace and MCP read the one list.
  { family: 'voxel-world-ops', owner: 'packages/commands/src/mutation-ops.ts', names: ['VOXEL_WORLD_OPS', 'isVoxelWorldOp'] },
  // The query ops: the wire's envelope check, the workspace's query envelope and dispatch, and MCP read the one list.
  { family: 'query-ops', owner: 'packages/commands/src/mutation-ops.ts', names: ['QUERY_OPS', 'isQueryOp', 'V3_QUERY_OPS'] },
  {
    // The page's on-unless-off diagnostic switches; the names are the per-switch parsers each view once kept.
    family: 'page-flags',
    owner: 'packages/shared/src/page-flags.ts',
    names: [
      'pageFlagOn',
      'architectureFromUrl',
      'batchingFromUrl',
      'decalsFromUrl',
      'mergingFromUrl',
      'paintFromUrl',
      'portalsFromUrl',
      'probesFromUrl',
      'scatterFromUrl',
      'shadowCacheFromUrl',
      'splinesFromUrl',
      'terrainFromUrl',
      'terrainHorizonFromUrl',
    ],
  },
  // The test and benchmark support (tests/support): the static file server, the backend process and the command
  // envelope; a spec helper that builds the envelope itself (op, expectedRevision and requestId together) is a copy.
  { family: 'serve-dir', owner: 'tests/support/serve-dir.ts', names: ['serveDir', 'SERVE_DIR_TYPES'] },
  { family: 'backend-process', owner: 'tests/support/backend-process.ts', names: ['launchBackend', 'backendEnv'] },
  {
    family: 'test-command',
    owner: 'tests/support/commands.ts',
    names: ['commandEnvelope', 'sendCommand', 'mustCommand', 'newRequestId', 'projectRevision'],
    shape: ['op', 'expectedRevision', 'requestId'],
    scope: ['tests/', 'tools/'],
  },
  // A pointer's client position over its element to a ray from the view's camera: the Scene view's tools aim through it.
  { family: 'pointer-ray', owner: 'packages/editor/src/viewport/scene-queries.ts', names: ['aimAtPointer', 'PointerRect'] },
  // Domain constants and lists: one definition in the model, read by every package that names them.
  { family: 'shadow-defaults', owner: 'packages/project-model/src/scene-v3.ts', names: ['DIRECTIONAL_SHADOW_DEFAULTS'] },
  { family: 'surface-presets', owner: 'packages/project-model/src/types-v3.ts', names: ['SURFACE_PRESETS', 'SURFACE_PRESET_NAMES'] },
  { family: 'animation-roles', owner: 'packages/project-model/src/types-v3.ts', names: ['ANIMATION_ROLE_KEYS'] },
  {
    family: 'manifest-identity',
    owner: 'packages/project-model/src/manifest.ts',
    names: ['ENGINE_VERSION', 'RUNTIME_CONTENT_TYPE', 'BUILD_OPTIONS_RECORD', 'buildOptionsRecordBytes'],
  },
  { family: 'save-format', owner: 'packages/project-model/src/save-schema.ts', names: ['PROJECT_SAVE_FORMAT', 'PROJECT_SAVE_FORMAT_VERSION'] },
  { family: 'message-limit', owner: 'packages/project-model/src/errors.ts', names: ['MESSAGE_LIMIT', 'clipMessage'] },
  { family: 'move-quantum', owner: 'packages/project-model/src/input.ts', names: ['MOVE_QUANTUM', 'quantizeMove', 'quantizeIntentMove'] },
  { family: 'import-extensions', owner: 'packages/project-model/src/descriptor-types.ts', names: ['IMPORT_EXTENSIONS', 'IMPORTABLE', 'importKindOf'] },
  // The recorded toolchain; behavior-build names its two pins as aliases of these, and tools/check-deps.mjs checks them against the installed pins.
  { family: 'toolchain-pins', owner: 'packages/project-model/src/manifest.ts', names: ['TOOLCHAIN_PINS', 'ESBUILD_PIN', 'TYPESCRIPT_PIN'] },
  { family: 'shell-screens', owner: 'packages/project-model/src/shell.ts', names: ['SHELL_SCREENS', 'UI_SHELL_SCREENS'] },
  { family: 'ui-engine-actions', owner: 'packages/project-model/src/ui-documents.ts', names: ['UI_ENGINE_ACTIONS', 'ENGINE_ACTIONS', 'UI_SAVE_SLOTS', 'SAVE_SLOTS'] },
  // The camera-following window (placement, world ↔ texel mapping, scroll, state textures): every camera-centred map sits on it.
  { family: 'camera-window', owner: 'packages/three-adapter/src/camera-window.ts', names: ['CameraWindow', 'windowUvSteps', 'windowEdgeSteps', 'scrolledSource', 'scrolledSourceAt', 'WindowTargets'] },
  // Arithmetic written once for numbers and shader nodes.
  { family: 'scalar-ops', owner: 'packages/shared/src/scalar-ops.ts', names: ['ScalarOps', 'CPU_SCALAR_OPS'] },
  { family: 'field-ops', owner: 'packages/three-adapter/src/field-ops.ts', names: ['TSL_SCALAR_OPS'] },
  // Growing a buffer by copy: one growth policy and one copy for typed arrays; the GPU's scratch buffers grow by it too.
  { family: 'buffer-grow', owner: 'packages/shared/src/grow.ts', names: ['grownCapacity', 'grownArray'] },
  { family: 'gpu-buffer-grow', owner: 'packages/three-adapter/src/tracer-gpu.ts', names: ['grownGpuBuffer'] },
  // The memory budgets in one table per tier, and the per-thread registry of what each holds now.
  { family: 'memory-budgets', owner: 'packages/project-model/src/quality-levels.ts', names: ['MEMORY_BUDGET_BY_TIER', 'PHYSICS_MEMORY_CAP_BYTES', 'PROBE_RESIDENT_BYTES', 'SCENE_OBJECT_BUDGET_BYTES'] },
  { family: 'resident-bytes', owner: 'packages/shared/src/resident-bytes.ts', names: ['ResidentBytes', 'MEMORY_BUDGET_IDS'] },
  // A region of a texture three owns written from the CPU, a texture grown by copy, and a new texture's version: the private three hooks they take live in this module alone.
  { family: 'region-texture', owner: 'packages/three-adapter/src/region-texture.ts', names: ['uploadTextureRegion', 'copyTextureInto', 'freshTexture'] },
  // Fast 64-bit text hashes for cache keys and layout digests (not SHA-256's job).
  { family: 'text-hash', owner: 'packages/shared/src/text-hash.ts', names: ['textDigest', 'hashText64'] },
  // A voxel world's draw distances: each constant in the package that owns it, composed once into the resolved draw
  // block (project-model voxel-draw.ts) that the cut, the plants, cover, the pieces and the far fade read.
  { family: 'stream-rings', owner: 'packages/voxel/src/stream-ring.ts', names: ['DEFAULT_STREAM_RING', 'DEFAULT_COLLISION_RING', 'DEFAULT_LEVEL_RINGS', 'MIP_RING_HYSTERESIS_CELLS', 'VOXEL_RING_SCALES', 'VOXEL_REACH_SCALES', 'PROP_CELLS_LEVEL_BY_TIER'] },
  { family: 'far-error', owner: 'packages/voxel/src/far-field.ts', names: ['FAR_ERROR_PIXELS_BY_TIER', 'FAR_VIEW_PIXELS_PER_RADIAN'] },
  { family: 'far-fine-reach', owner: 'packages/voxel/src/far-fine.ts', names: ['FAR_FINE_HOLD_M_BY_TIER', 'FAR_FINE_FADE_START_SHARE', 'farFineFade'] },
  { family: 'cover-reach', owner: 'packages/project-model/src/scatter.ts', names: ['SCATTER_COVER_DISTANCE_DEFAULT', 'COVER_FADE_START'] },
  { family: 'draw-distances', owner: 'packages/project-model/src/voxel-draw.ts', names: ['resolveVoxelDraw', 'objectDrawEndM', 'coverReachOf', 'COPY_LEVEL_FADE_S', 'DRAW_FADE_BAND_SHARE'] },
  // Level of detail by screen size with hysteresis, for the CPU and shaders (voxel rings keep their own rings).
  { family: 'limited-tasks', owner: 'packages/shared/src/limited.ts', names: ['taskLimiter', 'mapLimited', 'mapLimit', 'pLimit'] },
  { family: 'lod-level', owner: 'packages/shared/src/lod-level.ts', names: ['lodLevelOf', 'lodLevelStep', 'lodSwitchMargin', 'copyLevel'] },
  // The module ids; the runtime's and the exporter's named ids alias these (a string literal id is not caught by name).
  {
    family: 'module-ids',
    owner: 'packages/project-model/src/modules.ts',
    names: ['MODULE_IDS', 'PORT_MODULE_IDS', 'PORT_MODULES', 'PHYSICS_3D_MODULE_ID', 'PHYSICS_3D_MODULE', 'CHARACTER_3D_MODULE_ID'],
  },
]);

/**
 * The areas the voxel world retires (block layers, terrain, the architecture
 * generator's meshes and colliders with the room drawing that lays them out on
 * a block layer, and their specs): their files keep their copies until they
 * are deleted, so their entries are marked rather than moved. The files
 * themselves were listed in archive/tools-retired-48/retiring-files.json. Scatter, paint, trim
 * sheets, voxel kits, spline meshes and the gameplay building blocks
 * (`blocks.ts`: movers, triggers, switches) are kept, so they are not marked.
 */
export const RETIRED_AREAS = Object.freeze([
  /(^|\/)block-/,
  /(^|\/)terrain[-.]/,
  /(^|\/)architecture[-.]/,
  /(^|\/)arch-/,
  /(^|\/)room-(?:draw|tool|walls)\./,
  /(^|\/)rooms-drawing\./,
]);

/** Whether a path lies in an area the voxel world retires. */
export function isRetired(file) {
  return RETIRED_AREAS.some((re) => re.test(file));
}

function scriptKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(?:js|mjs|cjs)$/.test(file)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

const byName = new Map(OWNED_FAMILIES.flatMap((f) => f.names.map((n) => [n, f])));
const byFingerprint = new Map(OWNED_FAMILIES.flatMap((f) => (f.fingerprints ?? []).map((v) => [v, f])));
const SHAPED = OWNED_FAMILIES.filter((f) => f.shape !== undefined);

/** True when a variable only names another binding (an alias or re-binding, not a copy). */
function isAlias(init) {
  return init !== undefined && (ts.isIdentifier(init) || ts.isPropertyAccessExpression(init));
}

/**
 * The owned definitions in one source text: `[{ name, family, line }]`, a
 * fingerprint-only copy as `{ name: '<family> fingerprint' }`. The owner file's
 * own definitions are left out.
 */
export function definitionsIn(text, file) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, scriptKind(file));
  const lineOf = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const named = [];
  const printed = new Map();
  const shaped = SHAPED.filter((f) => f.scope.some((prefix) => file.startsWith(prefix)));
  // The named functions the walk is inside (null: an anonymous one, such as a test's body).
  const within = [];
  const visit = (node) => {
    let id;
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) id = node.name;
    else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !isAlias(node.initializer)) id = node.name;
    if (id && byName.has(id.text)) named.push({ name: id.text, family: byName.get(id.text).family, line: lineOf(node) });
    if (ts.isNumericLiteral(node)) {
      const fam = byFingerprint.get(Number(node.text.replaceAll('_', '')));
      if (fam && !printed.has(fam.family)) printed.set(fam.family, lineOf(node));
    }
    if (shaped.length > 0 && ts.isObjectLiteralExpression(node) && within.length > 0 && within[within.length - 1] !== null) {
      const keys = new Set(node.properties.map((p) => (p.name && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) ? p.name.text : null)));
      const fn = within[within.length - 1];
      for (const fam of shaped) {
        if (fam.shape.every((k) => keys.has(k)) && !named.some((d) => d.family === fam.family && d.name === fn.name)) named.push({ name: fn.name, family: fam.family, line: fn.line });
      }
    }
    const fnName = functionName(node);
    if (fnName !== undefined) within.push(fnName === null ? null : { name: fnName, line: lineOf(node) });
    ts.forEachChild(node, visit);
    if (fnName !== undefined) within.pop();
  };
  visit(sf);
  const out = [...named];
  for (const [family, line] of printed) {
    if (!named.some((d) => d.family === family)) out.push({ name: `${family} fingerprint`, family, line });
  }
  const owners = new Set(OWNED_FAMILIES.filter((f) => f.owner === file).map((f) => f.family));
  return out.filter((d) => !owners.has(d.family));
}

/** A function's name for the shape test: its own, the variable or property it is bound to, null when it has none; undefined: not a function. */
function functionName(node) {
  if (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return node.name && ts.isIdentifier(node.name) ? node.name.text : null;
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const p = node.parent;
    if (p && (ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text;
    return null;
  }
  return undefined;
}

/** Every copy under `root`: `[{ file, name, family, line }]`, sorted by file then name. */
export function findCopies(root) {
  const out = [];
  for (const file of checkedFiles(root)) {
    if (file === SELF) continue;
    for (const d of definitionsIn(readFileSync(join(root, file), 'utf8'), file)) out.push({ file, ...d });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name) || a.line - b.line);
}

const keyOf = (e) => `${e.file}\u0000${e.name}`;

/**
 * The copies found against the ratchet entries (`[{ file, name, retired? }]`):
 * `{ problems: [{ entry, problem: 'new' | 'stale' | 'marker' | 'added', line? }], updated }`.
 * Two copies of one name in one file are one entry (the file is what moves). `committed`: the list as
 * HEAD has it (null: no comparison), so an entry added by hand fails and an update drops it.
 */
export function compareRatchet(found, entries, committed = null) {
  const foundKeys = new Map();
  for (const e of found) if (!foundKeys.has(keyOf(e))) foundKeys.set(keyOf(e), e);
  const hand = new Set(handEdits(entries, committed, keyOf).map((h) => keyOf(h.entry)));
  const listed = new Set();
  const problems = [];
  const updated = [];
  for (const entry of entries) {
    const key = keyOf(entry);
    if (hand.has(key)) {
      problems.push({ entry, problem: 'added' });
      continue;
    }
    listed.add(key);
    if (!foundKeys.has(key)) {
      problems.push({ entry, problem: 'stale' });
      continue;
    }
    const retired = isRetired(entry.file);
    if (Boolean(entry.retired) !== retired) problems.push({ entry, problem: 'marker' });
    updated.push(retired ? { file: entry.file, name: entry.name, retired: true } : { file: entry.file, name: entry.name });
  }
  for (const [key, e] of foundKeys) {
    if (!listed.has(key)) problems.push({ entry: { file: e.file, name: e.name }, problem: 'new', line: e.line, family: e.family });
  }
  return { problems, updated };
}

/** One violation as a line of the check's output. */
export function problemText({ entry, problem, line, family }) {
  switch (problem) {
    case 'new': {
      const owner = OWNED_FAMILIES.find((f) => f.family === family)?.owner;
      return `${entry.file}:${line}: '${entry.name}' is defined again; import it from its owner ${owner} (if the boundary rules forbid that, change the rule in its own commit; never copy)`;
    }
    case 'added':
      return handEditText(`${entry.file}: '${entry.name}'`, { problem }, RATCHET_FILE);
    case 'marker':
      return `${entry.file}: '${entry.name}' — its retired marker must say whether the file lies in a retired area; run node tools/check-redefinitions.mjs --update`;
    default:
      return `${entry.file}: '${entry.name}' is no longer defined there; drop its entry: node tools/check-redefinitions.mjs --update`;
  }
}

/** Reads the ratchet list under `root` (an absent file is an empty list). */
export function readRatchet(root) {
  let text;
  try {
    text = readFileSync(join(root, RATCHET_FILE), 'utf8');
  } catch {
    return [];
  }
  return JSON.parse(text).entries;
}

/** Writes the ratchet list: one entry per line, sorted, so a change reads as a one-line diff. */
export function writeRatchet(root, entries) {
  const sorted = [...entries].sort((a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name));
  const lines = sorted.map((e) => `    ${JSON.stringify(e)}`);
  mkdirSync(dirname(join(root, RATCHET_FILE)), { recursive: true });
  writeFileSync(join(root, RATCHET_FILE), `{\n  "entries": [\n${lines.join(',\n')}\n  ]\n}\n`);
}

/** The check over a workspace root: `{ found, problems, updated }`. */
export function checkRedefinitions(root) {
  const found = findCopies(root);
  return { found, ...compareRatchet(found, readRatchet(root), committedEntries(root, RATCHET_FILE)) };
}

function main(argv) {
  const root = process.cwd();
  if (argv.includes('--list')) {
    for (const e of findCopies(root)) console.log(`${e.family.padEnd(18)} ${e.file}:${e.line}  ${e.name}${isRetired(e.file) ? '  (retired area)' : ''}`);
    return 0;
  }
  const { found, problems, updated } = checkRedefinitions(root);
  if (argv.includes('--update')) {
    writeRatchet(root, updated);
    const left = problems.filter((p) => p.problem === 'new');
    for (const p of left) console.error(`check-redefinitions: ${problemText(p)}`);
    console.log(`check-redefinitions: ${RATCHET_FILE} updated (${updated.length} entries)`);
    return left.length > 0 ? 1 : 0;
  }
  if (problems.length > 0) {
    for (const p of problems) console.error(`check-redefinitions: ${problemText(p)}`);
    console.error(`check-redefinitions: FAIL — ${problems.length} problem(s). Owned helpers are defined once; ${RATCHET_FILE} lists today's copies and only shrinks.`);
    return 1;
  }
  const retired = updated.filter((e) => e.retired).length;
  console.log(`check-redefinitions: OK — ${found.length} definition(s) of owned names outside their owners, each on the ratchet list (${updated.length} entries, ${retired} in retired areas).`);
  return 0;
}

// Realpath-based, so a symlinked or relative tool path still runs the check.
function isMain() {
  const invoked = process.argv[1];
  if (!invoked) return false;
  try {
    return realpathSync(invoked) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (isMain()) process.exit(main(process.argv.slice(2)));
