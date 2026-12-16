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

## Fix batch 8 (deployed 2026-12-16, `df573f97`): W17, S1, W20 first half — check and close

- **W17:** `importAssets {folder, generateLods, partFor: rigId}`: every new model of the folder becomes a part of that
  rig before conversion, so version 1 has skinned levels [0.5, 0.25, 0.125] (over about 300 triangles). A file whose
  bones the rig lacks is rejected alone (`part_bones_missing`, nothing created); a file already imported keeps its
  record, and one named for another rig is rejected unchanged (`part_for_differs`; change it with `setAssetOptions`).
  An unknown rig refuses the command. MCP only for now (the editor's folder import has no rig picker).
- **S1:** `ctx.system = {browser, os}`, frozen; browser `Chrome`/`Edge`/`Firefox`/`Safari`/`desktop`/`other`, os
  `Windows`/`macOS`/`Linux`/`Android`/`iOS`/`other` (an iPad reporting as a Mac reads `iOS`). Exports read the player's
  families; every Play (editor, MCP, playtest, headless) reads `other`/`other`. Not in the step digest; a recording file
  is now `{start: {system}, frames}` (older bare lists still read) and a replay supplies the recorded value. Visual
  script nodes Browser and Operating system.
- **W20, first half:** a set's draws go only to a pass that needs them: hidden when the view sees none of its blocks,
  kept for the sun's shadow maps while a block lies where they take casters (or near the eye); sets now end by their
  size with the large plants' band (impostor sets draw impostors out to that end); a set no pass needs gets no
  per-frame work. Bench here (300 sets × 20 copies over 8 × 8 tiles, low, 30 Hz): page frame 35.1 → about 5.5 ms;
  view draws 2,534 → 82; shadow draws 1,262 → 36. Still resident: every set's model and buffer (phase 60). Unverified
  on your scene, and with the camera moving; please read `renderer` frame times on scene-garner.

## Phase 60 (deployed 2026-12-16, `8c1526cd`): W20 second half — check and close

- A set is **loaded by 256 m tile**: held (model and buffer) while its tile is within its own draw end by size plus
  32 m of the camera or of where it is heading, let go past end + 64 m; tiled sets never hold `ctx.scenes.ready`.
  A set is tiled when it has `instances.bounds`, its scene gives it a draw end (one voxel world) and nothing above it
  moves it by itself (movers, controllers, net transforms…); otherwise it loads whole as before.
- `instances.bounds` (the copies' box and largest scale) is written by the backend at every write of a set's buffer;
  a client's value is replaced, never refused. **Sets stored before 2026-12-16 have no bounds until their next write:
  rebuild the garner tiles (or write each set once) to get tiling.** Old exports: export again.
- **Set impostors:** optional `instances.impostorSize` (as scatter rules and large plants have): flat stand-ins from
  that screen size out to the set's draw end, on the same impostor store and budget (low holds about four models'
  atlases at once). Past the draw end each set is your choice: stamped into the voxels (the far field shows it),
  impostors up to the end, or nothing.
- Diagnostics `lod.instances.sets {total, tiled, held, whole, late, models}` and the memory reading `instanceSets`.
- The editor's Scene view lets far sets go too: they stay in the hierarchy and Inspector; framing one loads it.
- Bench here (300 sets over 8 × 8 tiles, low, 30 Hz): held 300 → 29 at the start view, 14–69 in a 150 m/s flight;
  objects walked 5,547 → 669; with every set let go the empty holders cost nothing measurable. One of two flight runs
  hitched under heavy host load (unconfirmed as ours); please report `late` and frame times on scene-garner.

## Fix batch 9 (deployed 2026-12-16, `59c5a865`): building a 4 km world fast — check and close

- **One import for the whole map.** `importHeightmap` (and the heightmap start of `createVoxelWorld`) takes the
  whole 8,192² image at 0.5 m in one call; no need to cut it into tiles. Bench on a synthetic 4×4 km map: 130–141 s
  for the import with materials, then 246–370 s for the far cache and the sea flood (your run: ~3.5 h). A tile
  re-import is ~33 s plus ~35 s of far rebuild.
- **Materials in the same import:** `materials: {image, depth?}`. The image is the heightmap's size (nearest pixel
  otherwise), one u16 material id per pixel (your ids 50–91 as they are); 0 means the import's `material`. Each
  column's top `depth` metres (default 4 m, 0.5–32 m) take the pixel's material, below it `material`; a cliff taller
  than `depth` shows `material` in its face. Errors: `materials_unreadable`, `materials_size`, and
  `materials_layered` (a layered world refuses it). The answer counts columns per material. Your PAINT_BLOCK
  fills and per-material imports can go. Sea-only tiles belong in the same image (their height under sea level).
- **The check:** `queryVoxels {columns: {min, max, step}}` returns per column height (f32), cell (i16), material
  (u16), role, shape, over (u8) and water (f32) as base64 channels, up to 1,048,576 columns a call (MCP: 16,384).
  Whole map 74 s in 64 calls; a 512² tile 0.1–0.4 s. `over === 12` replaces your barrier read. Known gap (D879):
  it does not read the sea yet, so `water` is 0 on sea-only columns.
- **W21 declined** (owner): a sea drawn past the region files has no voxels under it: no sea bed, no collision.
  Put the sea's area in the heightmap instead (one import, see above).

## Next

- **W18 (crowd drawing):** phase 61, held by the owner until your next fix list is seen.
