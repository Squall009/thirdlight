#!/usr/bin/env node
/**
 * Run the voxel storage harness.
 *
 *   node tools/voxel-bench/run.mjs [options]          # the storage harness; options: tools/voxel-bench/cli.ts
 *   node tools/voxel-bench/run.mjs decode [options]   # the browser decode bench; options: tools/voxel-bench/decode-cli.ts
 *   node tools/voxel-bench/run.mjs costs              # apron and rebuild costs per chunk edge (costs-cli.ts)
 *   node tools/voxel-bench/run.mjs region [options]   # region file sizes, write amplification, range reads, repo growth (region-cli.ts)
 *   node tools/voxel-bench/run.mjs edits [options]    # edit apply, undo bytes, saves and dirty rewrites (edits-cli.ts)
 *   node tools/voxel-bench/run.mjs stream [options]   # a simulated flight streamed through real workers (stream-cli.ts)
 *   node tools/voxel-bench/run.mjs stream-page [options]  # the browser streaming page at the display's cap (stream-page-cli.ts)
 *   node tools/voxel-bench/run.mjs derive [options]   # derived-data bytes and µs per chunk, mips, prop channel (derive-cli.ts)
 *   node tools/voxel-bench/run.mjs join [options]     # joining derive sections into chunk draws, µs a chunk (join-cli.ts)
 *   node tools/voxel-bench/run.mjs collision [options]  # chunk bodies: heightfield share, bytes, add ms, Rapier heap (collision-cli.ts)
 *   node tools/voxel-bench/run.mjs mesher [options]   # terrain mesher candidates: hard cases, triangles, heightfields, µs a section (mesher-cli.ts)
 *   node tools/voxel-bench/run.mjs cases [options]    # the case pass on the town: µs a 16³ section, keys seen, cases (cases-cli.ts)
 *   node tools/voxel-bench/run.mjs mips [options]     # mip nodes through the derive: triangles, bytes, heightfields, µs a node per level (mips-cli.ts)
 *   node tools/voxel-bench/run.mjs seams [options]    # seams between levels on two-level patches: cracks, triangles, µs (seams-cli.ts)
 *   node tools/voxel-bench/run.mjs relief [options]   # the near ring's relief mesh: triangles, bytes, µs a section per radius and n (relief-cli.ts)
 *   node tools/voxel-bench/run.mjs slice-world --project-dir DIR   # the thin slice's test world into a project folder (slice-world-cli.ts)
 *   node tools/voxel-bench/run.mjs far-world --project-dir DIR     # the multi-km mountain test world and its far cache, measured (far-world-cli.ts)
 *   node tools/voxel-bench/run.mjs slice [options]    # the voxel world page on a running backend: frames, edits, reload (slice-cli.ts)
 *   node tools/voxel-bench/run.mjs kits [options]     # the placeholder kits (kits/) imported and set on a running backend, kit check rows (kits-cli.ts)
 *   node tools/voxel-bench/run.mjs textures [options] # the placeholder voxel texture sets written and measured, or imported as voxel materials on a running backend (textures-cli.ts)
 *   node tools/voxel-bench/run.mjs many-sets generate|bind|build [options] # N generated voxel texture sets, bound as N voxel materials, their arrays built and timed (many-sets-cli.ts)
 *   node tools/voxel-bench/run.mjs headroom [options] # the GPU headroom meter at the 60 Hz cap: room, ms per pass, without timestamps (headroom-cli.ts; how-to there)
 *   node tools/voxel-bench/run.mjs coverage [options] # a world kept round a camera at racing speed: holes, ground under it, inside a far stand-in (coverage-cli.ts)
 *   node tools/voxel-bench/run.mjs export-memory --export | --dir DIR  # the exported game's memory without the editor: town orbit, flights (export-memory-cli.ts)
 *   node tools/voxel-bench/run.mjs light-shots [options] # the five fixed lighting cameras' pictures on the 8 km town, refused unless settled and showing voxels (light-shots-cli.ts)
 *   node tools/voxel-bench/run.mjs walk [--play]   # the occupancy walk's rays a millisecond: CPU in Node, the simulation worker and the GPU in Play (walk-cli.ts)
 *   node tools/voxel-bench/run.mjs props [options]  # the prop lighting channel's stamping: a move, a move among N lit props, N arriving in one step (props-cli.ts)
 *   node tools/voxel-bench/run.mjs cull-page [options]  # occlusion culling at the connectivity views in Play: draws kept by the pyramid, seen by the oracle, a perfect pre-filter's page and GPU ms (cull-page-cli.ts)
 *   node tools/voxel-bench/run.mjs connectivity [options]  # connectivity culling measured: the flood's units and chunks against the frustum, rays and the page's lists (connectivity-cli.ts)
 *   node tools/voxel-bench/run.mjs town-grids --variant w|g0|g30|g45|restore  # the 8 km world's town houses in the world grid or each in its own grid at 0°, 30°, 45°: bench data, staging stopped (town-grids-cli.ts)
 *   node tools/voxel-bench/run.mjs stand-woods place|remove # the bench stand's rule-grown woods on staging by hand (the cover run places and removes them itself; stand-woods-cli.ts)
 *   node tools/voxel-bench/run.mjs bench-forest [--seed N] [--density D] [--impostor-size S] # the bench forest (bench-forest.ts) placed on staging, read back and taken out again, the project's files compared (bench-forest-cli.ts)
 *   node tools/voxel-bench/run.mjs bench-world forest|cover|water [--rebuild] # a cached bench world: the town copied with hard links beside it on staging, the bench placed once, keyed (bench-world-cli.ts)
 *   node tools/voxel-bench/run.mjs bench-water remove # what a cut picture run left of the bench water taken out on staging (bench-water-cli.ts)
 *   node tools/voxel-bench/run.mjs heightmap-import [--size N] # a generated N × N heightmap imported over HTTP into a real backend at V8's default heap: peak heap, RSS, answer bytes (heightmap-import-cli.ts)
 *   node tools/voxel-bench/run.mjs garner-import [--size N] # a 4 km island map: one heightmap import with materials, its far cache and sea, the whole-map columns check and one tile's import (garner-import-cli.ts)
 *   node tools/voxel-bench/run.mjs layer-costs fold|batch|project|http|speed [options] # a layer stack's compile costs: one column's fold, one batch's staged write and derive, the followers over HTTP; speed: a rule change on a one-import world (layer-costs-cli.ts)
 *   node tools/voxel-bench/run.mjs edit-times [options] # edit-time costs on a linked copy of a staging town: a plain command, a stroke, a large species on the grass, with their far follow-ups (edit-times-cli.ts)
 *   node tools/voxel-bench/run.mjs pictures [--out DIR] # the phase's picture set: the fixed list's world pictures and editor screens, settled, as a pack an agent reads (pictures-cli.ts; docs/pictures.md)
 *   node tools/voxel-bench/run.mjs instance-sets [options] # a staging scene of 300 instance sets over 2 km, about ten in view (or --dense: a town strip of 990), for play-start (instance-sets-cli.ts)
 *   node tools/voxel-bench/run.mjs play-start [--starter] # Play's start to its first drawn voxels, stage by stage, cold and warm (play-start-cli.ts)
 *   node tools/voxel-bench/run.mjs fog-march [options]  # a stand-alone fixed-step fog march at reduced resolution on this GPU: ms a frame past the cap by steps, size and share of the view (fog-march-cli.ts)
 *   node tools/voxel-bench/run.mjs scene-shots [options] # a project's own scene (the demo, in place) pictured from a fixed camera set and its frame measured (scene-shots-cli.ts)
 *   node tools/voxel-bench/run.mjs paths [--play]  # the walk graph: build ms a chunk, bytes, the fixed path queries three ways, 100 queued, an edit to its answer; in Play the path-finding span (paths-cli.ts)
 *   node tools/voxel-bench/run.mjs top-shaped compose|export|measure [options]  # a 4 km island world dressed as an open-world game (textured terrain, kitted houses, props by tile, a crowd), exported and walked at the cap: where the frame time and hitches go (top-shaped-cli.ts)
 *   node tools/voxel-bench/run.mjs crowd place|camera|remove --variant one|five|parts|pool [--count N]  # a crowd of skinned characters as a bench project on staging, measured by scene-shots (crowd-cli.ts)
 *   node tools/voxel-bench/run.mjs sprite-room [--only LIST] [--out DIR]  # flat pattern figures in a lit room, frame by frame, drawn in software with the page's clock held: texels, old frames, torn edges, shadows; nothing about speed (sprite-room-cli.ts)
 *   node tools/voxel-bench/run.mjs perf-loop rebuild|run [options]  # rebuild export JS/workers and run the unified multi-route 60 Hz perf-loop harness (perf-loop-cli.ts)
 *
 * Refuses to start outside a memory-capped cgroup (tools/perf/memory-cap.mjs):
 * the test worlds are generated chunk by chunk, but a dense window of a
 * world still takes hundreds of MB. Bundles cli.ts with esbuild into
 * dist/voxel-bench/cli.mjs and runs it. Not part of `npm test`.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as esbuild from 'esbuild';

import { CAPPED_COMMAND, NO_MEMORY_CAP_FLAG, memoryCap, refusal } from '../perf/memory-cap.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const uncapped = args.includes(NO_MEMORY_CAP_FLAG);
const why = uncapped ? null : refusal();
if (why !== null) {
  console.error(`voxel-bench: not started: ${why}. Start it in a capped scope:\n  ${CAPPED_COMMAND.replace('tools/perf/run.mjs', 'tools/voxel-bench/run.mjs')}\nor pass ${NO_MEMORY_CAP_FLAG} on a host where nothing else runs.`);
  process.exit(2);
}
const mode = ['decode', 'play-start', 'costs', 'region', 'edits', 'stream', 'stream-page', 'derive', 'join', 'collision', 'mesher', 'cases', 'mips', 'seams', 'relief', 'slice-world', 'far-world', 'slice', 'kits', 'textures', 'headroom', 'coverage', 'export-memory', 'light-shots', 'walk', 'props', 'connectivity', 'cull-page', 'paths', 'town-grids', 'pictures', 'stand-woods', 'bench-forest', 'bench-water', 'bench-world', 'many-sets', 'heightmap-import', 'garner-import', 'fog-march', 'scene-shots', 'edit-times', 'layer-costs', 'crowd', 'instance-sets', 'top-shaped', 'perf-loop', 'sprite-room'].includes(args[0]) ? args[0] : null;
const entry = mode === null ? 'cli' : `${mode}-cli`;
const rest = (mode === null ? args : args.slice(1)).filter((a) => a !== NO_MEMORY_CAP_FLAG);
const out = join(REPO, 'dist', 'voxel-bench', `${entry}.mjs`);
mkdirSync(dirname(out), { recursive: true });
await esbuild.build({
  entryPoints: [join(REPO, 'tools', 'voxel-bench', `${entry}.ts`)],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: out,
  // The decode bench drives a browser and builds the worker itself; the KTX2 encoder loads its WASM from beside
  // its own module: those stay node_modules imports.
  external: ['@playwright/test', 'playwright-core', 'esbuild', 'ktx2-encoder'],
  logLevel: 'warning',
});
const cap = memoryCap();
// --expose-gc: the access benchmark settles the heap before and after loading a window to measure what it holds.
const r = spawnSync(process.execPath, ['--expose-gc', out, ...rest], {
  stdio: 'inherit',
  env: { ...process.env, TL_VOXEL_BENCH_CAP: cap === null ? '' : String(cap.max), TL_VOXEL_BENCH_REPO: REPO },
});
process.exit(r.status ?? 1);
