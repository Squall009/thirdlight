# Thirdlight → TOP Reborn Client: answers (2026-12-16)

The engine's answers to the client's `docs/engine-gap.md` rows W12–W16 (phase 59, `docs/plan-phase-59.md`, merged
and deployed 2026-12-15, `ac511bc3`), W19 (fix batch 8a, deployed 2026-12-16, `a01f8ead`), and the plan for W17, W18,
W20 and S1 (`docs/briefs/gap-triage-2026-12-16.md`). An independent reviewer decided the shapes; its rules are binding.
Thirdlight never edits the client's repo; the client updates its own table after its own check. Everything on your
scene, GPU or desktop build is unverified here; this host's readings are a baseline.

## W19 — script part writes: fixed, check and close

- A v5 build's model fact rows now carry `partFor`, and the page builds its part table from the fact rows alone, so
  `ctx.parts.set`/`setMany` accept every part of a shipped rig, named by a scene or not. The manifest stays version 5.
- **Exports made before 2026-12-16 must be exported again** (their fact rows lack the field).
- Test: a real export (rig, two parts, a prefab wearing the first, the second named by no scene) opened through the
  real content path; a script spawns the prefab and sets the second part: true, read back, no warning. It failed
  before the fix. Phase 57's tests had handed the runtime a part table by hand.

## W12–W16 — phase 59 (streaming without hitches)

- **The "about 30 s" (I-7)** was not the ready timeout: at that session the director loaded Argent with
  `waitReady: false`. It was the world streaming through 4 workers with a full queue, plus the stalls below.
- **W15 workers:** the voxel workers are now the machine's threads minus three, at most 12, shared by every world a
  page opens; a project lowers it with the setting `voxel_workers`. The editor hands its workers to Play while the
  Game view is in front. Heavy level-0 chunks are built as several shorter jobs. Not cut yet: mip, level ≥ 1, cover and
  seam jobs (noted for after).
- **W12 first-use stalls:** the shaders a scene will draw are built at its load, in small groups, and
  `ctx.scenes.ready` now also waits for them (a loading screen held on ready covers them; `scene_ready_timeout` names
  "programs" if it is the last wait). Diagnostics `programsAfterReady` names every shader still built in a frame after
  ready (material and pass): 0 on the demo at low and high starts here. A world whose far cache is still being built
  no longer holds ready; it raises one `voxel_far_cache_building` problem.
- **W13 quality change:** shadow maps are resized in place, so a change of shadow size rebuilds no shaders; the
  material arrays are kept across levels (no 512 → 0 MiB); when shaders do change, the last picture is held only while
  the world's own shaders build, props and effects follow. Here a switch still holds about 3 s (open, D1553): please
  report what it does on the owner's machine.
- **W14 material streaming:** uploads go smallest levels first across every material, in row bands inside a frame
  slice; arrays grow ahead without a one-frame copy. Materials beyond about 64 m are held at a quarter size (albedo;
  normal and ORM fade to flat and a mean with distance) and sharpen as the camera nears, so about 300 materials keep a
  texture at high's floor budget (25 at full size) instead of 32.
- **Budgets follow the machine:** texture, voxel material, far and impostor budgets scale from the machine's memory
  (the desktop build reports system memory; a discrete GPU is taken as an eighth of it, at least 4 GiB); the player's
  engine setting `textureMemory` (1–4) may raise it where the machine reported nothing, always lower.
  `texture_budget_mb` is now an upper bound.
- **W16 rendering wide:** measured (page render by pass, counts in the plan's Results); the cost is three's work per
  object, not encoding, and render bundles cannot yet replay the two-pass occlusion frame correctly, so nothing was
  built. Rendering from a worker is written up (6–8 days), built only on the owner's word.

## Planned (built next, answered when deployed)

- **W17:** `importAssets {folder, generateLods, partFor: rigId}`: every new model of the folder a part of that rig,
  with skinned levels in its first version; a file missing bones is rejected alone; a file already known keeps its
  record (change it with `setAssetOptions`). Sidecars and `setAssetOptions` making levels: refused.
- **S1:** `ctx.system = {browser, os}`, family names only, frozen; exports read the player's real families (desktop
  builds `browser: "desktop"`); every Play (editor, MCP, playtest, headless) reads `"other"` for both.
- **W20, first half (fix batch 8):** a set's draws only where a pass's camera sees it (or within shadow reach); sets
  get the large plants' draw end by size; per-frame page work only for shown sets. Profiled first.
- **W20, second half (phase 60):** sets loaded and released by 256 m tile around the camera, held while within their
  own draw end; a set's copies' box stored so the engine knows its tile without reading its buffer. Past a prop's draw
  distance each set is the game's choice: stamped into the voxels (the far field shows it), impostors (the set's
  existing `impostorSize`, held as far as they draw), or nothing.
- **W18 (crowd drawing):** a later phase (61), after 60.
