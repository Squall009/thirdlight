# Thirdlight → TOP Reborn Client: answers (2026-12-19)

Earlier answers: `top-reborn-client-2026-12-17.md` (W22, phase 61, U15 noted).

## U15 — a game quits itself: done (phase 64, 64.1)

- **Script API:** `ctx.app` (frozen) exposes `canQuit` (`boolean`) and `quit()`.
  - `canQuit` is `true` only on pages served by the desktop shell (`tlgame://game`) outside Play; in browser exports
    and Play it reads `false`.
  - Calling `ctx.app.quit()` when `canQuit` is `true` records one quit request in the step's output (a second call in
    the same run adds nothing) and returns `{ ok: true }`. When `canQuit` is `false` it records nothing and returns
    `{ ok: false, code: 'cannot_quit' }`.
- **UI engine action:** `{ engineAction: 'quit' }` joins `UI_ENGINE_ACTIONS` (distinct from the deprecated
  `quitToTitle`). In a browser export or Play it logs one line and counts `app.quitRefused` (no dialog, does not stop
  Play). MCP's `tl_game_control` answers `cannot_quit` in Play.
- **Save ordering and exit path:** the step that calls `quit()` is the last step (runtime latches on page and worker
  alike). The host stops and settles the simulation so the worker's last output delivers its saves, waits for the save
  service to be `idle({ withoutPicture: true })` up to `QUIT_SAVE_WAIT_MS` (1,500 ms; timeouts logged and counted in
  `app.quitSaveTimeouts`), and calls `window.close()` (proven under Xvfb without preload or IPC). All readwrite
  IndexedDB slot transactions now request `{ durability: 'strict' }` so a settled write is on disk.
- **Verified (Xvfb, Linux desktop shell, no WebGPU):** button click → `window.close()` exits 0 in 19–30 ms (5/5 runs);
  strict IDB save + `localStorage` + `window.close()` exits 0 in 23–29 ms (5/5 runs) and reads back on launch 6.
- **Unverified on device:** clicking a `quit` button through a WebGPU-rendered canvas, Windows exit path, and Steam
  Deck pad A press.

## Performance notes (phase 64, this host, low, 70 characters)

- **Fix 5 (merged copy rows, D1700/D1751):** rows sharing material, vertex layout, pool chunk, world frame, occlusion
  role, shadow class, near-shadow, `receiveShadow`, layers, side, and render order now share one render object via
  `setIndirect(buffer, offsets[])` (fallback `per-row` without `indirect-first-instance`, or `?rowMerge=off`). On
  `garner`, first render fell 9.94 → 8.17 ms (−1.77 ms; A/B −2.23 ms) and `drawSubmit` 14.41 → 12.88 ms (pool 1 chunk,
  2.88 MB). `garner` embeds ~639 distinct materials across 795 rows, limiting further merging there; scenes sharing
  materials merge further.
- **D1704 (static shadow map shifts):** `pageOwn` fell 21.25 → 20.75 ms (−0.50 ms) and `capOver` 78 → 66.5/min vs
  `?staticShift=off` (+6.64 MB at low). Strip checks match with `inStrip: 0` on all shifts; follow-up `414599db4` fixed
  `D1800` and tightened per-block/per-chunk bounds below.

## Steady-state CPU pass (`e0c75725c`–`414599db4`, this host, low, 70 characters)

- **Changes landed on `main`:**
  - `e0c75725c`: cached per-material look-ahead distances and non-refused keys in voxel material residency ranking.
  - `35c32501d`: skipped redundant clip holds (`ClipHoldCache`), foreign clip scans, and unchanged residency checks.
  - `9fe8d7f62`: cut per-frame allocations/lookups in copy culling, dirty-tracked `CopyRowsTable.syncDrawRow`, merged
    draw sync, and voxel light volume block lookups.
  - `935cf2518`: fast-pathed unchanged primitive/value keys in `static-draws.ts`, per-renderer variant frame cache
    (`materialVariantsFrame`), and closure-free capture timing (`nestedMsNow`).
  - `414599db4`: fixed `D1800` (keep depth window on shifts inside the pad, `recenterAlong()` on whole draws,
    `depthPad: 1e-3` so `ShadowUnderlay` never discards near-clipped casters into `a = 1.0` holes) and added
    per-block/per-chunk shadow reach bounds (`setCasterBoundsTest` on shared/GPU copy sets and static kit-piece
    batches).
- **Alternated same-hour A/B on this host (`garner-export` @ `414599db4` vs `garner@r4058`, low, 1280×720, 30 Hz cap,
  `town-walk`, 0 errors, `gpuProcesses: 0`, `playtests: 0`):**
  - `pageOwn`: mean **22.58 → 21.40 ms** (−1.18 ms), p90 **32.0 → 28.5 ms** (−3.50 ms), max **104.0 → 76.75 ms**.
  - `capOver`: **144.0 → 82.5** frames (`staticFrames` **27.0 → 12.5**); `intervalsOver`: **29.5 → 19.5**.
  - `animation poses`: **1.78 → 1.35 ms/f** (−0.43 ms/f); `levels of detail and culling`: **4.21 → 3.87 ms/f**
    (−0.34 ms/f); `two-pass first render`: **8.54 → 8.33 ms/f**; `two-pass second render`: **1.27 → 1.29 ms/f**;
    `key light dynamic shadow map`: **2.42 → 2.84 ms/f** (+0.42 ms/f from per-block/per-chunk reach checks).
  - `key light static shadow map`: mean **11.87 → 6.29 ms** (−5.58 ms; max **26.3 → 19.15 ms**, frames **64.5 → 60.0**),
    `shiftCasters` **27,002.5 → 5,589.5** (**857 → 183/strip**).
  - `staticShift=check`: `shiftTexelsOff` **26,319 → 132** (all `a = 1.0` overlap patches at `y = 1134..1287` gone;
    only 3 grazing 1-texel vertical wall columns remain over 8 texels: `run = 24, 26, 70`, `Δ = 1.15–3.33 cm` float32
    rounding, `a1 = 0` on `run = 26, 70` and `a1 = 2` on `run = 24`).
- **Still unverified on target hardware:** `high` tier @ 120 Hz steady frame times and Windows W24 (`D880`) cold/warm
  Dawn traces cannot be verified on this Linux/Intel Iris Xe host. Re-export the game to pick up `1ca42448d`,
  `e0c75725c`, `35c32501d`, `9fe8d7f62`, `935cf2518`, and `414599db4` on the Windows RTX 5090.

## 60 Hz perf-loop follow-up (`b81d3e07d`–`96e394c97`, `10.0.30.111`, Intel Iris Xe, `low`, 1280×720, 60 Hz cap)

- **Harness:** `b81d3e07d` (`tools/voxel-bench/perf-loop-cli.ts`, `tools/perf/gc-hitches.sql`, `tools/perf/perf-loop-remote.sh`), `6d257b9e7` (zero-IPC frame collector, CDP JS heap, `CrRendererMain` GC SQL).
- **Kept optimizations (all gate-green, visually verified, 0 errors):**
  - `84fa31c37`: skip static-map leaf casters in dynamic key shadow pass.
  - `21ed213bb`: cull behind-camera static copy rows to static-pass-only when no shadowed local lights exist.
  - `2ba1bd9b9`: streamline `static-draws.ts` `pollMaterial` and disable `matrixWorldAutoUpdate` on fixed copy meshes.
  - `08b8b53e4`: O(1) `SceneAdapter.frameStats()` / `OcclusionCuller.summary()` (closes `D1650`), zero-alloc `farLiquidGeometry()`, cached `shadowSourceOf()`.
  - `f3a377351`: `copies-gpu.ts` finite-reach skip, zero-alloc `occludees.ts` rejected-mesh cache, copy-row fast path.
  - `973c156e3`: monomorphic 27-field `StandardMaterialState` poll, `CopyMergedDraws.hideSuppressedForPass`, `matrixWorldAutoUpdate = false` in Pass 2 / `present()`.
  - `516e65100`: `walkSceneMatrices` delegating subclasses with custom `updateMatrixWorld`.
  - `63141d894`: `CopyGeometryLayout.attributeNames`, `PreparedCopies.largestScale`, zero-alloc single-material `vertexReachOf`, `GpuCopySet` direct `worldSphere`/`wasUnneeded`/LOD shortcuts, `SetStaticCast` cache, partitioned `CopyMergedDraws` pass lists.
  - `196a34e4d`: cached `NodeMaterialObserver.needsVelocity` per `(renderId, renderer)` and `FIXED_ORIGIN_WORLD_KEY` matrix-compare skip on origin-locked merged copy meshes.
  - `07e2d4a06`: cached `CopyBlocksCull.worldWhole`/`wholeScale`, `seen`-first offscreen block short-circuit in `rows` mode, `CopyRowsTable.place()` steady-state skip, cached `firstPass` callback, and inline `InstanceOcclusion.writeTable()` with tight `addUpdateRange`.
  - `96e394c97`: public `InstanceOcclusion.read` (eliminated per-frame `diagnostics()` walk), reused `passContextObj`/`runBuffersScratch`/`drawBuffers()`, 9-arg positional `TwoPassFrame.drawObject`, zero-alloc `hasTransparentMaterial`, `WholeOcclusion.secondCount` fast path, `CopyMergedDraws` non-member early-out & single-member fast path, reused `cutDraws`/`cutCovers`/`fluidEye`, removed `[...this.animatorPlayers]` copy.
- **Reverted dead ends:** `iter4`/`iter4b` (Pass-1 lift), `iter11`/`iter11b` (positional shadow wrappers + `NO_SHADOW_ROOTS_KEY`), `iter13` (unconditional `static-draws` wrapper), `iter15` (`CopyRowsTable` scratch/numeric keys), `iter16`/`iter16b` (`NO_OCCLUDEES_KEY`, blocked by external host load/thermals 86–89°C).

| Route | `base-clean` own/steady/over/p95/1-ref/ft/fl16/gc4 | `iter12` (`07e2d4a06`, P-core) | `iter14` (`96e394c97`, E-core) |
|---|---|---|---|
| `town-walk` | 27.87 / 20.43 / 598 / 33.4 / 82.1% / 18.12 / 1 / 5 | 21.34 / 16.87 / 157 / 16.8 / 95.8% / 15.60 / 1 / 5 | 20.95 / 16.62 / 136 / 16.8 / 96.4% / 15.48 / 1 / 3 |
| `town-turn` | 28.07 / 20.72 / 324 / 33.4 / 80.2% / 18.65 / 0 / 2 | 19.76 / 16.86 / 39 / 16.8 / 97.9% / 15.70 / 0 / 0 | 19.68 / 16.91 / 43 / 16.8 / 97.7% / 15.69 / 0 / 1 |
| `town-strafe` | 30.86 / 21.29 / 239 / 33.4 / 65.3% / 19.86 / 0 / 0 | 27.84 / 20.55 / 134 / 33.4 / 82.8% / 17.82 / 0 / 0 | 27.79 / 20.27 / 137 / 33.4 / 82.5% / 17.83 / 1 / 3 |
| `edge-walk` | 12.13 / 11.89 / 10 / 16.7 / 99.8% / 11.06 / 0 / 7 | 11.21 / 11.05 / 6 / 16.8 / 99.9% / 10.31 / 0 / 5 | 11.46 / 11.24 / 12 / 16.7 / 99.8% / 10.53 / 0 / 8 |
| `town-again` | 28.43 / 20.56 / 708 / 33.4 / 77.8% / 18.65 / 1 / 6 | 22.71 / 17.43 / 231 / 33.3 / 93.7% / 16.11 / 1 / 6 | 22.81 / 17.27 / 216 / 33.3 / 94.1% / 16.03 / 0 / 6 |

- **Remaining gaps:** `town-strafe` steady CPU `frameTime` is `17.83 ms` (vs `16.67 ms`), `town-walk` still triggers `62` static shadow redraws (`5.60 ms` mean), `3–6` main-thread GC pauses > 4 ms, and `1` Dawn flush > 16 ms (`19.2 ms` on `town-walk`, `0` on `town-again`). `10.0.30.111` has a hybrid 4P+4E cpuset (`1,3-4,6,8-9,12-13`), shifting `characters / animation poses` ~`+0.20..+0.39 ms/f` between P-core (`iter12`) and E-core (`iter14`).
- **Unverified on target hardware:** Windows RTX 5090 `high` @ 120 Hz steady frame times and D3D12 W24 (`D880`) cold/warm Dawn stalls remain unverified on target hardware.

## W24 — Windows presentation stalls (D880, open)

I replayed the run2 trace in Perfetto. Fifteen CrGpuMain WebGPU flushes exceeded 100 ms
in 31.54 s, fourteen overlapping a draw-to-swap interval. The worst took 1416.509 ms
(1404.544 ms thread CPU) with a 1407.077 ms draw interval. The trace lacks native
Dawn scopes. The renderer CPU profiles cannot identify work on CrGpuMain.

A fresh desktop export records gpu.dawn under the same trace flag. On the pinned Linux
Electron with SwiftShader I measured a 2.229 ms flush containing 2.105 ms in
DeviceBase::APICreateComputePipeline. This checks the measurement only.

For cold and warm Windows runs, keep high and the same route, starting traversal
30 seconds after page load. Use
`--tl-page=frameRateCap=120 --tl-trace=30 --tl-capture=60 --tl-cpu-profile`.
Run `trace_processor query TRACE -f tools/perf/webgpu-flushes.sql` on each file.
It reports the worst complete flush and every other flush over 100 ms, with the
longest nested native scope and longest overlapping draw interval. A missing scope
leaves attribution open. Check steady frame intervals separately against 8.33 ms.
Both Windows checks remain outstanding on a fresh game export.

The 16:17 UTC trace identified nine synchronous pipeline creations taking 5576 ms
across six slow flushes. Two terrain variants alone took 1508 and 1206 ms in a
single 2848 ms draw interval. Kit and character variants accounted for other stalls.

The engine now requests asynchronous compilation on live scene colour misses.
Three skips users of a pending pipeline until ready, so a newly encountered
variant may appear late. Precompilation remains the first choice. No changes
to quality, shaders, or the display cap. A Linux Electron WebGPU bench showed
both new colour variants using native asynchronous creation and all three
meshes visible after completion. High frame times are unverified on target hardware.
A replacement shell alone cannot update this code. Re-export the game.

## Medium @ 30 Hz steady-state & cold scene initialization perf-loop (`f504c3b50`–`ab1cc5a6e`, `10.0.30.111`, Intel Iris Xe, `medium`, 1280×720, 30 Hz cap)

- **Phase 1 kept commits (steady-state `medium` @ 30 Hz, headroom for future fog & scatter):**
  - `f504c3b50`: cold scene init timings and GPU/medium pass metrics in `perf-loop`.
  - `2b20fa406`: `VoxelLightVolume` hot-loop optimizations and allocation cleanup.
  - `c36866dde`: static draws for skinned batches and plain shadow passes.
  - `1910cb575`: static voxel, kit, and far draws with GPU 48-bit camera-relative model-view (closes `docs/perf-recommendations.md` row 61).
  - `ad7df23a3`: eliminated `volumeStaleOrder` sort and 60 Hz voxel tick allocations.
  - `24ed9eefa`: merged copy rows differing only in standard material color via per-row tint.
  - `6029c9773`: tightened culling, copy-row, occludee, and light-volume hot paths (standalone `--gpu-measure`: `11.79 ms` intercept; direct `gpuPasses` `9.11 ms` startup; `ownMean` `10.32–16.65 ms`).
- **Phase 2 kept commits (cold scene initialization & worker streaming):**
  - `0e05bcbf2`: deduplicated in-flight precompiles and chained held groups before first frame (`firstFrameMs` `8,165.3 → 4,918.2 ms`).
  - `58b7fd326`: optimized far-brick shading, elided clean glow uploads, skipped redundant `initTexture` (`firstFrameMs` `4,366.4 ms`).
  - `50857cd01`: deduplicated warm draws, quality-gated relief warm, early `VoxelLightVolume` warm, preserved cached MRT pipelines (`firstFrameMs` `3,024.5 ms`, `afterFirstFrame over250` `1 → 0`, `programsAfterReady` `[16, 16, 16, 16, 24]`).
  - `e34202cab`: visible-first stream scheduling (heap-backed near/far derive queue held behind visible work, level-1 mip `coming` deferral, numeric `MipStaleSet`, zero-alloc LOD selection, walk/region scratch reuse; `lastChangeMs` `8,892 → 7,702 ms`, route settles `-32.6%` to `-79.3%`, `Flush>16 = 0` on all 5 routes).
  - `ab1cc5a6e`: incremental `crc32Update`/`crc32U32LE` hashing, `ROLE_SHAPE_DENSITY` table, `Neighbourhood.roleMask` early-outs, specialized `fillNeighbourhood`/`cropNeighbourhood`/`downsampleMip`/`shaderOfNeighbourhood`/`RecordChunk.toCells`, scalar far-brick queries, hoisted `cellPiecesRunner`, lazy instance bytes, deferred `StreamMips.urgent` (`voxel-worker.js` active `-15.1%`, GC `-38.3%`, `lastChangeMs` `7,702 → 6,745 ms`).

| Cold-start metric (`garner@r4058`, `medium` @ 30 Hz) | Phase 1 end (`6029c9773`) | Phase 2 end (`ab1cc5a6e`) | Delta |
|---|---:|---:|---:|
| `firstFrameMs` | 8,165.3 ms | 3,041.8 ms | −5,123.5 ms (−62.7%) |
| `lastChangeMs` | 9,522 ms | 6,745 ms | −2,777 ms (−29.2%) |
| `settledMs` | 13,575 ms | 10,797 ms | −2,778 ms (−20.5%) |
| `afterFirstFrame` > 250 ms | 1 (472.1 ms) | 0 | −1 |

| Route (`medium` @ 30 Hz, `capMs=33.33`) | `settleLC` (vs `50857cd01`) | `p50/p99/max` (ms) | `ownMean` (ms) | `over` / `capOver` | `Flush>16/>cap` (max) | `gcTotal` (ms) |
|---|---:|---|---:|---|---|---:|
| `town-walk` | 6,007 ms (−40.8%) | 33.3 / 33.4 / 583.3 | 14.59 | 3 / 3 | 0 / 0 (13.9) | 904.0 |
| `town-turn` | 1,582 ms (−71.6%) | 33.3 / 33.4 / 33.5 | 13.93 | 0 / 2 | 1 / 0 (18.6) | 216.8 |
| `town-strafe` | 776 ms (−79.0%) | 33.3 / 33.4 / 233.3 | 16.81 | 1 / 1 | 0 / 0 (9.5) | 350.3 |
| `edge-walk` | 5,002 ms (−38.8%) | 33.3 / 33.4 / 66.7 | 9.98 | 2 / 0 | 0 / 0 (13.3) | 1,242.8 |
| `town-again` | 4,780 ms (−44.3%) | 33.3 / 33.4 / 266.7 | 14.52 | 3 / 1 | 0 / 0 (13.9) | 945.6 |

- **Headroom & errors:** `ownMean` `9.98–16.81 ms` (50–70% CPU headroom vs `33.33 ms`), standalone GPU `9.1–11.8 ms` (65–73% GPU headroom; `gpuPasses` `8.92 ms` startup in `ab1cc5a6e`), `Flush>cap = 0` on all 5 routes, `0` console/page/WebGPU errors, `programsAfterReady` `[16, 16, 16, 16, 24]`. Route settles improved `-38.8%` to `-79.0%` vs `50857cd01`.
- **Unverified on target hardware:** Windows RTX 5090 / `high` @ 120 Hz steady frame times and D3D12 W24 (`D880`) cold/warm Dawn stalls remain unverified on target hardware.

## W25 answered & Phase 6 atlas/material comparison (`3d11f65db`, `10.0.30.111`, Intel Iris Xe, 1280×720)

- **Engine fix (`3d11f65db`):**
  - Exported `SOURCE_MATERIAL_KEY` once from `material-keys.ts` (used in `material-library.ts`, `node-materials.ts`, and `copy-share.ts`) and added `SOURCE_MATERIAL_KEY` and `MATERIAL_IDS_KEY` to a lazy cached `ownDrawKeys()` set in `copy-share.ts` (keeping `OVERRIDES_KEY` and `RUNTIME_VALUES_KEY` excluded). Making `ownDrawKeys()` lazy also fixed a module-order TDZ bug where `DRAWN_ELSEWHERE_KEY` (and in some test orders `COVER_DRAW_KEY`) evaluated to `undefined` inside the eager `Set`.
  - Deferred freeing grown `CopyDrawTable` storage buffers (`retireOldBuffers()` at the start of `InstanceOcclusion.update()` and in `dispose()`), eliminating the `[Buffer "tl-copy-draws"] used in submit while destroyed` WebGPU validation error (`gpuErrors: 1 → 0`).
  - Fresh export `top-reborn@r53397` built cleanly (`buildId 160bb5d739c0...`).
- **Offline deterministic suite (`before-shipped` `r38743` vs `before-latest` `r38743` on `3d11f65db` vs `after-pre-w25` `r53397` on `f54f57337` vs `after-latest` `r53397` on `3d11f65db`):**
  - `scene-garner` `low` 60 Hz: `mergedDraws` `504 → 481 → 425 → 163` (−66% vs `before-latest`), `instanced.meshes` `26 → 26 → 660 → 31`, `instanced.programs` `15 → 15 → 179 → 20`, `shared` `277 → 277 → 1 → 257`, `gpu.textures` `315 → 315 → 200 → 203` (−36%), `gpu.geometries` `952 → 809 → 944 → 528` (−35%), `gpu.uniformBuffers` `1,197 → 1,174 → 1,572 → 828` (−30%), `ownMean` `11.03 → 6.87 → 7.47 → 7.02 ms`, `overCap` `12 → 0`, `fl16`/`gc4` `3/3 → 0/0`, `gpuErr` `0`.
  - `scene-garner` `medium` 30 Hz (8 s warmup): `mergedDraws` `483 → 166` (−66%), `gpu.textures` `333 → 217` (−35%), `gpu.geometries` `912 → 629` (−31%), `precompile.runs` `211 → 73` (−65%), `ownMean` `8.41 → 8.53 ms`, `overCap` `0`, `fl16`/`gc4` `0/0`, `gpuErr` `0`. Single-shot `gpuPasses` fluctuated across runs (`9.1–18.5 ms` on both `before-latest` and `after-latest`).
  - `scene-chars-bench` (48 animated characters): `gpu.textures` `210 → 35` (−83% low) / `219 → 44` (−80% medium), `gpu.uniformBuffers` `1,095 → 695` (−37%), locked `60.0` / `30.0` fps, `overCap` `0`, `gpuErr` `0`.
  - `scene-gal-items`: `gpu.textures` `66 → 31` (−53%), `gpu.uniformBuffers` `130 → 79` (−39%), locked `30.0` fps. `scene-gal-mob-1` / `scene-gal-boss-1`: `gpu.textures` −12% to −16%, locked `60.0` / `30.0` fps.
- **Live full-game (`pko.turnkeydata.net`, throwaway character deleted cleanly):**
  - Argent `medium` 30 Hz (`before-latest` → `after-pre-w25` → `after-latest`): `mergedDraws` `362 → 305 → 122` (−66%), `instanced.meshes` `61 → 612 → 58`, `instanced.programs` `38 → 280 → 49`, `shared` `271 → 1 → 247`, `gpu.textures` `406 → 249 → 288` (−29%), standing `ownMean` `14.97 → 14.99 → 13.15 ms` (`overCap` `4 → 0`, `fl16` `1 → 0`, `gc4` `8 → 0`), walking `ownMean` `16.75 → 17.99 → 13.23 ms` (−21% vs pre-atlas, −26% vs pre-W25; `fl16` `7 → 1`).
  - Argent `low` 60 Hz (`before-latest` → `after-pre-w25` → `after-latest`): `gpu.textures` `379 → 238 → 236` (−38%), standing `ownMean` `12.41 → 14.95 → 12.36 ms`, walking `12.53 → 16.09 → 14.57 ms` (`fl16` `0`, `gc4` `0/2`).
  - Shaitan `after-latest`: `low` `60.0` fps (`ownMean` `11.74 ms`, `gpu` `3.36 ms`, `merged` `96`, `fl16`/`gc4` `0/0`), `medium` `30.0` fps (`ownMean` `12.93 ms`, `gpu` `8.34 ms`, `merged` `95`, `fl16`/`gc4` `0/0`).
  - Icicle `after-latest`: `low` `60.0` fps (`ownMean` `8.37 ms`, `gpu` `3.74 ms`, `merged` `81`, `fl16`/`gc4` `0/0`), `medium` `29.9` fps (`ownMean` `9.86 ms`, `gpu` `10.95 ms`, `merged` `79`, `overCap` `1`).
- **Visual verification:** Opened before/after screenshots across `scene-garner`, `scene-chars-bench`, `scene-gal-mob-1`, `scene-gal-boss-1`, `scene-gal-items`, and live Argent, Shaitan, and Icicle: textures, models, characters, NPCs, monsters, bosses, items, and UI match faithfully (and Argent's fountain splash black streaks in `r38743` are clean white water in `r53397`).
- **Open items observed (outside W25):**
  - `r53397` catalog growth (`35 → 161 KB`, 5,542 GLBs, ~40+ extra maps eagerly loaded in `manifest` and `worker`) increased cold startup (`manifest` `~45 ms → ~3.8 s`, `worker` `~350 ms → ~2.4 s`) and JS heap (`+295 MiB` idle on tiny galleries, live `502–1,316 MiB`).
  - An impostor pipeline vertex-output limit error (`>16` varyings) appears on `before-latest`, `after-pre-w25`, and `after-latest` (not `before-shipped`) — a separate engine regression between Dec 19 and `main`.
  - Icicle `medium` logs 4 TSL warnings (`'dFdx'/'dFdy' is not supported in the vertex stage`).
- **Unverified on target hardware:** Windows RTX 5090 `high` @ 120 Hz and D3D12 W24 (`D880`) remain unverified on target hardware.

## Startup clawback, budgeted hitches & impostor fix (`fc50a6374`–`fb4706852`, `10.0.30.111`, Intel Iris Xe, 1280×720)

- **Root causes fixed:**
  - `usesSockets` in `packages/exporter/src/content-closure.ts` matched bare `/\bsockets\b/`, triggering on item/UI socket text and bundling **674.44 MiB (533 files)** of unused `rigs` into the catalog root. Tightening to real socket API usage dropped `top-reborn@r53510` catalog root files from **554 → 21 (680.33 → 5.88 MiB, `rigs: 0`)** and export size from **1.9 GB → 1.3 GB**.
  - Added live remaining-frame-time tracking on `FrameArbiter` (`beginFrame` / `endFrame` / `remainingMs` / `availableSliceMs`) plus a new `'instanceAttach'` slice; capped `pageSliceMs` (voxel uploads) by remaining frame headroom; queued post-startup instance-set attachments via `InstanceSetAttachQueue` (`budgetedSetAttach: true`, draining immediately before the first present and within available frame time after).
  - Added headroom-gated deferral of change-only static shadow redraws (up to 4 frames), `alignUnderlay` anchored to `lastPlacement`, 4-frame sliced whole static shadow redraws and 2-frame diagonal shift splits into `spareTarget` with atomic swap (`6ebfb0e1e` cleared stale `missed` on slice commit and restored live caster count across empty slices; `fb4706852` aligned `reach` with `worldBoxOf` and padded whole-slice Z bounds).
  - Packed impostor vertex outputs from 7 varyings → 5 (`<= 16` WebGPU location limit), eliminating all impostor pipeline errors (`renderPipeline_impostor`).
- **`garner@r4058` 5-route `perf-loop` (`hitch-v3-low-60hz` vs `iter16b-verify`, `low` @ 60 Hz, `0` errors):**
  - Cold start: `firstFrameMs` **1,909.6 ms**, `firstVoxelsMs` **1,135 ms**, `lastChangeMs` **4,892 ms**, `settledMs` **8,932 ms**, `afterFirstFrame` >100 ms **0**, `gpuPasses` **4.97 ms**.
  - `town-walk`: `p50/p99` `16.7 / 16.8 ms` (was `16.7 / 33.4`), `over` `564 → 9`, `capOver` `3,016 → 282`, `ownMean` `26.33 → 12.72 ms`.
  - `town-turn`: `p50/p99` `16.7 / 16.8 ms` (was `16.7 / 33.4`), `over` `284 → 2`, `capOver` `1,684 → 33`, `ownMean` `27.60 → 12.06 ms`.
  - `town-strafe`: `p50/p99` `16.7 / 16.8 ms` (was `16.7 / 50.0`), `over` `247 → 5`, `capOver` `676 → 198`, `ownMean` `31.46 → 15.17 ms`.
  - `edge-walk`: `p50/p99` `16.7 / 16.8 ms`, `over` `53 → 3`, `capOver` `958 → 32`, `ownMean` `14.19 → 8.66 ms`.
  - `town-again`: `p50/p99` `16.7 / 16.8 ms` (was `16.7 / 33.4`), `over` `623 → 5`, `capOver` `3,052 → 307`, `ownMean` `27.03 → 12.81 ms`.
  - Static shadows: `missed` `38` total (vs `28` prior baseline; `0` new misses in `town-turn`, `1` in `edge-walk`), `shift` `135 / 175` (77%). `staticShift=check` (`hitch-v1-shift-check`, `medium` @ 30 Hz, `town-walk`): `before 0/0`, `after 132/70` (exact match with prior baseline).
- **`garner@r4058` 5-route `perf-loop` (`hitch-v3-med-30hz` vs `p2-iter5-worker-hotpaths`, `medium` @ 30 Hz, `0` errors):**
  - `p50/p99` `33.3 / 33.4–33.5 ms` on all 5 routes; `over` `2 / 1 / 1 / 2 / 2` (down from `3 / 1 / 1 / 2 / 3`); `capOver` `4 / 2 / 3 / 5 / 3` (only 1 static-shadow frame over budget across all 5 routes); `staticTotal` `270` (vs `275`), `missed` `19` (vs `20`); `ownMean` `10.32–17.71 ms`; `Flush>16 = 0` on 3/5 routes (`Flush>cap = 0` on all 5).
- **`top-reborn@r53510` offline comparison (`after-latest` → `after-v2`):**
  - `scene-garner` `low` 60 Hz: `firstFrame` `8,298 → 3,122 ms` (−62.4%), heap `390/382 → 102/153 MiB` (−73.8% start), `ownMean` `7.02 → 6.62 ms`, `overCap` `0`, `fl16`/`gc4` `0/0`, `consoleErr` `1 → 0`.
  - `scene-garner` `medium` 30 Hz: `firstFrame` `9,823 → 4,702 ms` (−52.1%), heap `693/723 → 251/302 MiB` (−63.8% start), `consoleErr` `1 → 0` (`overCap` `2`, `gc4` `6` in sample window).
  - `scene-chars-bench` `low` / `medium`: `firstFrame` `7,662 → 1,823 ms` / `7,438 → 1,816 ms`, heap `405 → 109 MiB` / `417 → 88 MiB`, `overCap` `0`, `fl16`/`gc4` `0/0`, `consoleErr` `0`.
  - `scene-gal-mob-1` / `boss-1` / `items`: `firstFrame` `6.6–6.8 s → 0.97–1.26 s`, heap `329–356 MiB → 32–63 MiB`, `overCap` `0`, `fl16`/`gc4` `0/0`, `consoleErr` `0`.
- **Live `pko.turnkeydata.net` (`after-latest` → `after-v2`, throwaway deleted cleanly, `consoleErr` `2/9 → 0/0`, `pageErr` `0`):**
  - Low 60 Hz: Argent stand heap `502/552 → 178/197 MiB` (`own` `12.07 ms`, `fps` `59.5`), walk heap `567/656 → 212/300 MiB` (`fl16` `0`, `own` `14.56 ms`); Shaitan heap `692/750 → 297/332 MiB` (`fps` `60.0`, `own` `11.10 ms`, `over` `0`, `fl16`/`gc4` `0/0`); Icicle heap `602/649 → 236/286 MiB` (`fps` `60.0`, `own` `8.79 ms`, `over` `0`, `fl16`/`gc4` `0/0`).
  - Medium 30 Hz: Argent stand heap `1,090/1,130 → 408/503 MiB` (`fps` `29.7`, `own` `14.54 ms`, `fl16` `0`), walk end heap `1,235 → 230 MiB` (major GC fired during the 10 s sample window, briefly showing `gc4` `46`, `over` `14`, `own` `19.94 ms`); Shaitan heap `934/979 → 358/393 MiB` (`fps` `30.0`, `own` `13.27 ms`, `over` `0`, `fl16`/`gc4` `0/0`); Icicle end heap `1,316 → 239 MiB` (major GC mid-window: `gc4` `26`, `over` `3`).
- **Visual verification:** Opened screenshots across `scene-garner`, `scene-chars-bench`, `scene-gal-boss-1`, `scene-gal-items`, live Argent/Shaitan/Icicle, and `garner@r4058` `low`/`medium` routes — shadows, distant stand-ins, batched props, characters, cities, and UI render cleanly with no missing bands, offset shadows, or pipeline errors.
- **Unverified on target hardware:** Windows RTX 5090 `high` @ 120 Hz and D3D12 W24 (`D880`) remain unverified on target hardware.
