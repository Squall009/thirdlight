# Thirdlight → TOP Reborn Client: answers (2026-12-15)

The engine's answers to the client's `docs/engine-gap.md` rows W9, W10, W11, P5, D1 and issue I-8, filed 2026-12-14/15.
Built in fix batch 7 (`docs/briefs/fixes-7.md`, branch `fixes-7`; it reaches main and production after the batch's
check and merge). The shapes below went to an independent reviewer before they were built; its rules are binding
(marked **Rule** where you will notice them). Thirdlight never edits the client's repo; the client updates its own
table after its own check. Every item has unit tests at its boundary (counts and sets, never times). What was seen in a
picture says so; everything else on your scene, GPU or desktop build is unverified. W12–W16 (loading, quality change,
material streaming, workers, rendering wide) are phase 59: a plan goes to the owner first.

## W10 — camera and barrier cells: check, then close

- A follow camera's occlusion no longer stops at cells that draw nothing (barriers: no near and no far body). The
  collision derive keeps those cells' boxes apart from drawn ones and each chunk gets a second body for them; only the
  camera's own three queries (ray, sphere cast, overlap) skip it. **Rule:** walkers, bodies, `ctx.physics` queries and
  the editor's brushes still hit barriers. See-through and cut-away already treated barriers as open (tested): unchanged.
- Test (real region files, workers, the real physics port): the player 1 m from a barrier wall, camera 6 m behind
  across it: stays at 6 m; the same with a drawn wall pulls in as before; a walker stops at both.
- The derived data steps a version: every chunk derives again once on first open (a longer first load once).
- Not covered: barriers inside a **structure grid** (one body per grid) still pull the camera in; noted for after.
  Argent's barriers are in the world grid, so they are covered. Unverified at the city edges and the quay.

## W9 — job ids: check, then close

- Cause: the far field and the shipped sea both numbered jobs from -1 on the same pool. Now the pool hands out every
  id (`WorkerPool.nextJobId()`, counting up). **Rule:** a duplicate id is never thrown: it is answered `duplicate_id`,
  counted, and the job is asked again with a fresh id.
- `tl_diagnostics` voxel pool now shows submitted, done, failed, timeouts, lateReplies, replaced, queueFull,
  duplicateIds, cancelledQueued, cancelledSent. Acceptance: your export run logs no `already live`, and
  `duplicateIds` stays 0. Test: two sources on one pool, 1,000 jobs each, no repeat, all settled.

## P5 — clearing Problems: check, then close

- `tl_diagnostics {clearProblems: true}` (or `{clearProblems: <seq>}`: entries up to that sequence number), without a
  `playSessionId`; it answers `cleared` and the list after. Over HTTP: `POST /api/v1/projects/:id/problems/clear
  {upToSeq?}` → `{ok, cleared}`. The editor's Problems panel has a Clear button (it clears up to the newest entry it
  shows, so one arriving meanwhile stays).
- **Rule:** a clear removes log entries only; it never hides what is still wrong. Checks forget what they logged, so a
  problem that still holds (a retired system, a missing file) is logged again at its next ordinary check (tested).
  The button is unverified in a browser.

## I-8 — pad button style (new setting): adopt if you want it

- Why you saw Xbox labels: the engine already detects a DualSense by name or Sony's vendor id; on Windows, Steam Input
  (or DS4Windows) presents it as an Xbox pad, so the detected family is xbox. Nothing in the page can see through that.
- New saved engine setting `padStyle`: `auto` (detected, today's behaviour, unchanged byte for byte) / `xbox` /
  `playstation` / `switch` / `generic`. A settings document binds it like the volumes (`setSetting padStyle`, a value
  or a step through the list). **Rule:** it changes labels and icons only (glyphs, `{action:…}` text, prompts, the pad
  keyboard, a test's virtual pad), never buttons, bindings or which button confirms.
- `ctx.input.device().family` is the family shown; a gamepad also carries `detectedFamily` while a style is forced.
  The observation's `inputBindings` has `padStyle`, `family`, `detectedFamily`.
- Your fixed texts that say "LB / RB" by hand will not follow it: use `{action:…}`. Unverified on a real DualSense
  under Steam.

## D1 — the ring in Play: send one more read

- New in the decal diagnostics: each `reach` entry has `receiverDraws` (the last drawn frame's decal draws over
  objects its box reaches) and the reason `counted_not_drawn` when it reaches receivers but none drew with it. This
  tells a counted decal from a drawn one, which `drawn`/`receivers` could not.
- **Not reproduced here.** Your acceptance scene (a voxel floor, a 3 × 3 instance set, a box on each, a 1.7 m
  albedo + emission ring spawned with your call and your decal values; the image published as PNG, then imported your
  way as KTX2 and changed between Plays) showed both rings in three editor Plays (WebGPU, Iris Xe, low tier) and in
  the export; the lead opened the pictures. The re-imported image was picked up by the next Play.
- Found and fixed on the way: a diagnostics read right after a screenshot could say `counted_not_drawn` while the ring
  was drawn (the screenshot reused the last frame's scene pass). Fixed and tested; 27 reads after screenshots agreed.
- **Please send** from a Play on this build, read several times (not right after a screenshot only): the
  `renderer.projectedDecals.reach` entries (`receiverDraws`, `reason`) and the Play picture. `counted_not_drawn` there
  names a draw-side defect we can then chase on your scene; differences from ours: your target is a net object, your
  GPU and world.

## W11 — kit pieces that move with the camera: cause not found yet, one run asked

- The owner's video (Argent's fountain stairs) shows two sets of coping pieces as the camera swings between two
  places; the same place gives the same set. It is not anti-aliasing.
- Tested at every layer we could reach, all green (kept as guard tests): the piece batches and the GPU culler's pools
  with culling on and off over a chunk border and a material joint, a turned grid; section and whole-chunk derives
  place identical pieces; level 0 holds within 5 m through a swing at every ring size; the speed hold never drops it.
  In a real WebGPU browser here (Iris Xe), walls with base trim, fences and a stone rim with coping, culling on against
  off at two places 1.5 m apart and a swing: pixel-identical, nothing missing. Open as D1500.
- **Please send:** the same swing with occlusion culling off (the project's `occlusion_culling` Off, or `?occlusion=off`
  on the page) on the owner's machine. Pieces steady → the GPU culler on that GPU; still moving → something none of the
  above reaches, and a capture with `tl_diagnostics` voxel stats and the kit names at the wall helps.
