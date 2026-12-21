# Handoff: fixes from the read-only audit of 2026-12-21

From: a read-only review session (Claude). To: the session working on main (perf iteration).
Scope reviewed: every commit from 145a710b2 to fc50a6374 (47 commits). Line numbers are as of fc50a6374;
re-find them by symbol if the code has moved. Nothing here was run: findings come from reading the code and
three r187's source, so confirm each with a unit test before fixing.

Copy this file into `docs/briefs/` in your next commit (AGENTS.md: briefs live in the repo, the owning session
applies them).

Already fixed after the audit (thanks): the stale `missed` flag after a slice commit (6ebfb0e1e).

## Overall
The code is careful and builds on the engine's conventions. The voxel worker rewrite (ab1cc5a6e) was checked
line by line and produces identical bytes. The low-tier speedup is real across about ten runs. Keep going, but fix
the items below first, in this order, and follow the reporting rules at the end.

The owner confirmed two things that are NOT problems:
- Medium at 30 Hz is the owner's own target (low at 60 Hz, medium at 30 Hz, on the Iris Xe laptop).
- The live TOP server is a test server; you have the owner's permission to use it.

## Must fix (visible to players; ranked)

1. **Export drops model rigs: the socket scan is too narrow.** fc50a6374,
   `packages/exporter/src/content-closure.ts` `SOCKET_API_RE` / `scriptUsesSockets`. Shared libraries are built
   minified (`packages/behavior-build/src/shared-libraries.ts`), so `const{sockets:o}=t;o.attach(e)` is not
   matched; plain scripts using `const s = ctx.sockets; s.attach()`, `ctx["sockets"]`, or passing `c.sockets` to a
   helper are missed as well. Rigs are then left out of the export: attach and nodePose fail in the shipped game
   while editor Play works. Restore the safe direction of error: a false positive only ships the rigs. For example,
   match `sockets` used as a property or a destructured key anywhere, and only exclude clear non-API words if you
   must. Add a test with minified destructuring.

2. **Shadows from objects behind the camera disappear.** 21ed213bb, `packages/three-adapter/src/copies-gpu.ts`
   around :1000, :1223, :1336. The behind-camera shortcut checks whether the *set* qualifies (`cast.eligible` /
   `share.castsStaticNow()`), not whether each *draw* is in the static map. Three cases lose their shadow:
   - wind-swayed draws, e.g. leaves (the trunk keeps its shadow, the canopy's vanishes);
   - sets whose copies aren't placed yet;
   - new or just-stopped sets during the static map's ~500 ms+ redraw wait.

   Fix: hide a draw only when `this.cast?.castsNow(d) === true`, and for a share only when its draw is actually
   held by the static map. Add tests for a wind material and for an arrival.

3. **Colour applied twice on copy rows when not drawing two-pass.** 24ed9eefa, `copy-rows-draw.ts` `copyRowTintNode`
   (~:199), applied in `projected-decals.ts` ~:770/:780. The per-row tint is read in every first-instance copy-row
   colour program, including rows still drawing their own coloured material. Single-pass runs when occlusion is Off,
   and on Auto in scenes without a voxel far field. A red material times a red tint renders darker and more
   saturated. Fix: apply the tint only on the white merged clone material, or write tints only when the row is
   actually drawn through the merged group. The CPU table tests can't see this, so the test must inspect the built
   program or material for a non-merged row.

4. **A copy loses its colour after a slot is reused.** 24ed9eefa, `copy-merged-draws.ts` ~:1410/:1456,
   `copy-rows.ts` ~:1539/:1601, `copy-draw-table.ts` ~:249. A removed merged row's reset-to-white runs in the next
   merged sync, after the new rows of that frame have synced. Slots are reused last-in-first-out and the old row
   keeps its slot number, so the reset overwrites a new row's tint. The new row's cached colour matches, so it never
   rewrites. `clear()` has the same issue. Fix: drop a row's merge state, or skip the reset, once its slot is freed.
   Add a test that disposes and creates a set in the same frame.

5. **A sliced shadow shift drops edits made mid-slice (ghost shadow).** fc50a6374, `cached-shadow.ts`
   `advancePendingSlice` ~:1539. At commit, `revision.mapShifted(plan.changeWhollyInStrips)` runs without checking
   the saved `startRevision` / `startChangeCount`, so a removal or dig inside an already-drawn strip is dropped and
   its shadow stays until a later whole redraw. Fix: compare the counters at commit and keep, or force a redraw for,
   changes that arrived during the slice. Add a test that removes a caster between two strips.

## Should fix

6. **Warm-up keys miss re-streamed clones.** 50857cd01, `program-warmer.ts` `fgColourBuilt` (~:667) with the
   structural key (~:118). It is cleared only on a generation change, while three frees builds and programs 10 s
   after their last user goes (`RELEASED_BUILD_KEEP_MS`, `node-builds.ts`). A model streamed out and back in with
   fresh material clones matches an old key and skips warm-up, so it hitches, and since 1ca42448d it stays invisible
   until its async pipeline is ready. Fix: forget a key when three releases its build.

7. **Relief programs aren't warmed after a quality switch.** 50857cd01, `voxel-world-draws.ts` ~:941,
   `voxel-chunk-view.ts` ~:562. Whether relief is warmed is decided once, at world open. Opening at low and then
   switching to medium or high leaves holes in the near ground until the pipelines compile. Fix: re-warm relief
   (surface and plain caster) on a quality change.

8. **Two private three hooks are not in `docs/three-upgrade-checklist.md`** (AGENTS.md requires a row):
   - `environment-nodes.ts` ~:1029 bumps `renderer.info.calls` to invalidate `NodeManager.callHashCache`;
   - `program-warmer.ts` ~:86–160 copies `RenderObject.getMaterialCacheKey` (`_enumProperties`, `getKeys`,
     `getInstanceDataKey`).

   Also update these rows:
   - the skin palette row (c36866dde), which still describes per-draw full refreshes;
   - add one for the re-implemented `updateMatrixWorld` walk (`scene-matrices.ts`);
   - add one for the velocity-cache assumption (`motion-vectors.ts` ~:205).

   `docs/architecture/voxel-engine.md` should describe the deduped start compile and the built-key cache in the
   same commit.

9. **The fallback warm key is coarser than three's.** 0e05bcbf2/50857cd01, `program-warmer.ts` ~:219 and ~:797. It
   leaves out the bone count, instance-colour and morph presence, morph ids, and the local-lights and surface-read
   marks, so it dedupes variants that compile differently. The 0e05bcbf2 comment claims it never does. Add those
   fields, matching the model-kind key.

10. **A failed async pipeline is silent.** 1ca42448d, `node-builds.ts` ~:228. Three resolves with
    `pipelineData.error`; the object is never drawn, the pending count returns to 0, and readiness says "ready".
    Raise a Problems entry, or log once. Also, `precompile-gate.ts` ~:297/:330 marks keys built after a failed
    group compile; bump the generation on failure the way give-up does.

11. **Copies instead of imports** (AGENTS.md "never copy"):
    - 35c32501d `instance-set-residency.ts` (~:75, :79, :266) re-implements the voxel package's `plantTileKey`,
      `tileHeld` and `plantTilesWithin`;
    - 2b20fa406 adds a third `BRICK_M` (`voxel-light-volume-following.ts` ~:41) where `VOLUME_BRICK_M` exists, and
      `lookBlock` hard-codes 7/8/`>>3` instead of `VOLUME_BLOCK_BRICKS`;
    - `bakeFarBrickGlowInto` (`far-bricks-shade.ts` ~:148) re-implements `farGlowShare`;
    - e34202cab pastes the reach maths three times in `stream-sections.ts` (`reachesPastExtent`, `canDerive`,
      `neighboursComing`);
    - fc50a6374 frame headroom reserves 4 ms / 6 ms in three places (`voxel-batch-stage.ts` ~:40,
      `adapter-frame.ts` ~:460, `cached-shadow.ts` ~:1527/:1606), plus the unnamed slice-budget numbers
      (20, 8, 6, 4, 3.5): define each once.

12. **Derived hash layout written twice.** ab1cc5a6e, `derived-data.ts` `hashDerived` (~:1142) mirrors
    `encodeDerived`'s header field by field; the main thread still uses `crc32(encodeDerived())`. They agree today.
    Add a test covering the optional "undrawn" fields, or derive one from the other, so a new format field can't
    split them.

## Worth a look (lower confidence)
- e34202cab `voxel-streamer.ts` ~:604–647: the derive queue's order stamp ignores the ring hysteresis
  (`setRings`), the load ring widening after a stop, and extra foci that move but keep the same x+y+z sum. Combined
  with the far-derive hold (~:1078–1091, `stream-sections.ts` ~:1134), holes at the level-0 ring edge can wait
  behind all visible work at slow speed.
- 516e65100: after `rebase()` the chunk view's level 1+ groups, seams, liquid and caster meshes keep their old
  world matrices under the new walk. Nothing calls it at run time today (only the editor's voxel test page), and the
  header comment in `scene-matrices.ts` claiming rebase paths call `updateMatrixWorld(true)` is wrong for this owner.
- 1910cb575: static voxel, kit and far materials now skip the per-draw full refresh, so any future per-object
  `uniform()` in those graphs silently freezes. Add a test that builds their WGSL and asserts the exact set of
  per-object uniforms.
- 96e394c97: `liftedForSecondPass` and `lateDrawnSamePass` were inlined, but their tests still cover the old
  copies; the "both passes" rule now lives in three places.
- f504c3b50: `window.__tlStartTimings` and the `gpuPasses` reader now ship in every export, purely for the bench.
  Gate them behind the bench flag.
- 6029c9773 `copies-gpu.ts` ~:1103: `anySeen && (anySeen || …)` reduces to `anySeen`, so the hysteresis there is
  dead code.

## Process and reporting (please follow from now on)
- **A red check is fixed or isolated, never re-run.** These reds were re-run to green with no change:
  - 235717 (case-finders, spline-writer timeouts) and 003101 (fog-presence, voxel-layer-biome timeouts), at load
    21–26;
  - b81d3e07d and 6d257b9e7 were committed without a green check.

  If a test times out under load, don't run benches while the gate runs (one heavy job at a time on this host). If
  it still fails, isolate it with a reason (AGENTS.md "Tests and the gate").
- **Report the typical run, not the best one.** Give the median and range of repeated runs. Re-run the final code on
  a calm machine before quoting it: the final low-tier state (96e394c97) was measured once, and two later runs came
  in at 26.3 ms.
- **Report results that go against a feature.** Example: the D1704 shift on/off pair (`step4-shift-on` vs `-off`)
  showed no gain for shifting; the audit row quotes only the "off" figure.
- **Don't close a row while its own check fails.** D1800: later runs show 1,785 mismatched texels with a longest run
  of 70 against the plan's ≤8. Reopen it, or put the leftover to the owner as a decision.
- **GPU headroom:** quote the in-route GPU time from the same run (11.7–16.65 ms in p2-iter5), not one-off readings.
- **Record the test machine:** the adapter info for 10.0.30.111 was saved as `{}`. Log the GPU and driver in every
  summary. Don't state temperatures or core-type explanations that weren't measured.
- **"Visually verified" means you opened the picture and wrote down what you saw** (AGENTS.md). Otherwise write
  "unverified".
- **The STATUS row "64b" has no plan behind it.** Either add a short plan section, or fold its results into 64's
  results.
