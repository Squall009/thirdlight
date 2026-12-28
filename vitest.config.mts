/**
 * Root vitest configuration.
 *
 * Timeouts: 30 s for a test and a hook, not vitest's 5 s. The check runs the
 * suite on six workers on a shared host, and tests with real workers and files
 * on disk that take 3–4 s alone ran past 5 s under load. A test must not
 * assert wall-clock time; the limit only catches a hang.
 *
 * Global test-root hygiene: disposable test
 * roots live on ext4 under /home/dadmin (/tmp is tmpfs); in-process cleanup
 * never runs when a run is killed by a signal, so tests/test-hygiene.ts
 * reaps stale roots in globalSetup/globalTeardown instead. Every command a
 * test applies is held to the op table's declared records
 * (THIRDLIGHT_CHECK_OP_RECORDS, read by the commands package). Everything
 * else stays at vitest defaults (npm test is plain `vitest run`).
 *
 * Two projects, by isolation. Half of the suite's time was each file
 * evaluating the same package graph again in a fresh process (project-model
 * alone about 0.45 s a file). The `shared` project runs files without
 * isolation, so a worker evaluates that graph once; it holds the packages
 * whose tests are in-memory and leave no process state behind. The
 * `isolated` project keeps a fresh process a file for everything that starts
 * backends or child processes, writes roots and signal handlers, or builds
 * bench worlds: run unisolated, those workers kept every file's worlds and
 * servers and the run reached 12 GB in 85 s. A file that fails only without
 * isolation is isolated, never rerun: by its kind (ISOLATED_KINDS, read from
 * its text, so a new file of that kind is isolated too) or named
 * (ISOLATED_FILES, with the reason).
 *
 * TL_UNIT_SET picks a part of the suite: `fast` leaves out the slow unit
 * files (tests/slow-unit-files.json; `tools/gate.sh check` runs this set),
 * `slow` runs only them, unset runs everything. Agent worktrees under
 * .claude/ are never collected.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slowUnitFiles } from './tools/check-slow-units.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const UNIT_SET = process.env['TL_UNIT_SET'] ?? 'all';
if (!['all', 'fast', 'slow'].includes(UNIT_SET)) throw new Error(`TL_UNIT_SET=${UNIT_SET}: use fast, slow or leave it unset`);
const slow: string[] = UNIT_SET === 'all' ? [] : slowUnitFiles();

/** Folders whose files keep a fresh process each. */
// The bench builds real-scale worlds: sharing its workers bought no time (146 s against 147 s) and kept their
// memory, taking the run to its 12 GB cap.
const ISOLATED_DIRS = ['tests/crash/', 'tools/voxel-bench/'];
/**
 * Kinds of file that keep isolation by what they do, found in their text, so a file added or one archived (which
 * changes which files share a worker before another) cannot turn the check red: each kind once failed only because
 * of the files that ran before it in a shared worker.
 */
const ISOLATED_KINDS: readonly { readonly why: string; readonly is: (text: string) => boolean }[] = [
  {
    // three numbers its nodes from a counter the whole process shares, so the files run before change the programs' text.
    why: 'compares node programs (WGSL) with stored digests',
    is: (t) => /\b(SHADER_TYPE_WGSL|PLAIN_GRAPH_WGSL)\b/.test(t) || (/test-wgsl/.test(t) && /'[0-9a-f]{16}'/.test(t)),
  },
  {
    // Two compiles of one file, compared whole: in a shared worker the second declared and set `ambientOcclusion` in
    // another place than the first (three's node state, process wide, left by the files before it).
    why: 'compares two of its own node programs, text by text',
    is: (t) => /expect\(wgslOf\(.*\)\.(not\.)?toBe\(wgslOf\(/.test(t),
  },
  {
    // Free space the files before left in Rapier's WASM heap, or their buffers not yet collected, absorb or add to a measure.
    why: 'measures memory the whole process shares',
    is: (t) => /physicsMemoryBytes3D\(|process\.memoryUsage\(/.test(t),
  },
  {
    // A voxel worker pool run by an earlier file records its jobs into the page's recorder (an open frame between
    // frames keeps them), so a file that reads it saw another file's job time in its own frame.
    why: 'reads the page profiler every file in the process records into',
    is: (t) => /\bthreadProfiler\b/.test(t),
  },
  {
    why: 'vi.mock does not take on a module the worker already loaded for an earlier file',
    is: (t) => /\bvi\.(mock|doMock)\(/.test(t),
  },
  {
    // A module that changes three once a process does it again when the files run after it load it anew.
    why: 'vi.resetModules takes the modules an earlier file loaded from every file after it',
    is: (t) => /\bvi\.resetModules\(/.test(t),
  },
];
/** Files elsewhere that keep isolation, each with why (their failure in a shared worker had no kind above). */
const ISOLATED_FILES: string[] = [
  // Fakes `performance`, the clock wallClock() reads; the two profiler files below failed after it in one worker.
  'packages/three-adapter/src/clipped-decals.test.ts',
  // Failed only when sharing a worker (their spans lost their order and times); cause not traced further.
  'packages/shared/src/profiler.test.ts',
  'packages/game-host/src/profile-view.test.ts',
  // Failed only when sharing a worker (no unit marked, no bounce); old probe lighting, cause not traced.
  'packages/three-adapter/src/surface-relight.test.ts',
  // A real backend and an MCP client over loopback HTTP in the test's own process: in a shared worker, after the
  // backend's far-cache and play files, one step's request ended "fetch failed" (no answer from the backend, nothing
  // refused); alone it passes. Not seen again in three shared runs (the files before it in one worker, those beside it
  // on six, the whole shared set); the tool error now carries the transport failure's cause code, so the next red names it.
  'tests/integration/voxel-world/voxel-guide.test.ts',
  // The same kind as the file above: a real backend's far route polled while its far cache builds; in a shared worker
  // (the check at 8c3c880d, after a new backend test file joined the pool) two reads ended "fetch failed" with
  // ECONNRESET, nothing refused; alone it passes. Isolated, it was red once more on a loaded host (load 27): a GET after
  // a long far build reused an idle keep-alive socket the backend had just closed (server 5 s, client 4 s, the client's
  // timer late); its JSON GETs now resend once on that reset. Kept apart: a real backend and its far worker.
  'tests/integration/voxel-world/voxel-sea.test.ts',
  // Puts a refresh rule of its own in the place of the skinned batches', which the process has once and nothing sets again.
  'packages/three-adapter/src/kept-draws.test.ts',
  // Compares two of its own node programs' WGSL text (a look record changed: the program stays). In a shared worker the
  // second compile declared and set `ambientOcclusion` in another place than the first: three's node state, process
  // wide, left by the files before it moves its order. The state was not traced; in a process of its own both start alike.
  'packages/three-adapter/src/voxel-material-looks.test.ts',
  // Heavy for a moment, nothing kept: each raised its shared worker's resident memory by 350–960 MB (16,384 live
  // spawns, the whole reference generated, every lit program compiled, a 600 m heightmap imported, ...) and the
  // worker never gave it back, though its heap fell again after the file. Six workers each holding the highest file
  // they had run took the shared project alone to 12.6 GB and the check to its 14 GB cap; in a process of its own the
  // memory goes when the file ends.
  'packages/runtime/src/spawn.test.ts',
  'tools/gen-reference.test.mjs',
  'packages/commands/src/create.test.ts',
  'packages/voxel/src/structures/spline-writer.test.ts',
  'packages/three-adapter/src/lit-texture-units.test.ts',
  'packages/three-adapter/src/voxel-light-volume-sun.test.ts',
  'tests/integration/voxel-world/heightmap-import-box.test.ts',
];
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$/;
const EXCLUDE = ['**/node_modules/**', '**/dist/**', 'archive/**', '.claude/**', ...(UNIT_SET === 'fast' ? slow : [])];
/** Every unit test file, listed, so each lands in exactly one project (an exclude glob cannot give one file back). */
const allFiles: string[] = ['packages', 'tools', 'tests'].flatMap((top) =>
  (readdirSync(join(ROOT, top), { recursive: true }) as string[])
    .map((f) => `${top}/${f}`)
    .filter((f) => TEST_NAME.test(f) && !/(^|\/)(node_modules|dist)\//.test(f)),
);
/** Files of an isolated kind (read once a run: the text of every unit file, a few milliseconds). */
const ofKind = new Set(allFiles.filter((f) => !ISOLATED_DIRS.some((d) => f.startsWith(d)) && ISOLATED_KINDS.some((k) => k.is(readFileSync(join(ROOT, f), 'utf8')))));
const isolated = (f: string): boolean => ISOLATED_DIRS.some((d) => f.startsWith(d)) || ISOLATED_FILES.includes(f) || ofKind.has(f);
const inSet = (f: string): boolean => (UNIT_SET === 'slow' ? slow.includes(f) : UNIT_SET === 'fast' ? !slow.includes(f) : true);

// A limit is there to end a test that hangs, not to time one. GitHub's machines take two to three times as long as a
// desktop: a test that needs more than about 30 s there gives its own.
const common = {
  testTimeout: 90_000,
  hookTimeout: 90_000,
  globalSetup: './tests/test-hygiene.ts',
  globalTeardown: './tests/test-hygiene.ts',
  env: { THIRDLIGHT_CHECK_OP_RECORDS: '1' },
};

export default {
  test: {
    ...common,
    exclude: EXCLUDE,
    projects: [
      { test: { ...common, name: 'shared', isolate: false, setupFiles: ['./tests/shared-worker-setup.ts'], include: allFiles.filter((f) => !isolated(f) && inSet(f)), exclude: EXCLUDE } },
      { test: { ...common, name: 'isolated', include: allFiles.filter((f) => isolated(f) && inSet(f)), exclude: EXCLUDE } },
    ],
  },
};
