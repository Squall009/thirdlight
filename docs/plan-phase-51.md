# Plan — phase 51: fog

**Status: APPROVED 2026-12-07 by the owner with every §6 default and F1–F5 as §3 words them** (§7). Written from a
read-only survey of main 7f4c8625 (49g merged); re-read against main 3827208a (49h, 53.0 and 50 merged) in §2d, which
is read with §4. Branch `phase-51` from main 3827208a; merged into main and deployed at the close. Roadmap item 10: "lit fog in the fog node, the slab march, the interactive ground fog
on the interaction field; painted fog seen at distance (the far channel of 49); froxels last."

## 1. Where this comes from

The survey, with file:line evidence, the open rows and the measurements it asks for:
`~/.cache/thirdlight-plans-50-53/survey-51-fog.md`. **Read it before building anything.** Sources it read: the design
page (§2 gas and its known limits, §3 *Gas*, the far liquid channel, §6), the owner register (2026-11-12 fog rows,
"froxels last", 11-27 fog cubes, 11-29 the fog body), `docs/research/fog.md`, plans 47b (47b.7, 47b.12, 47b.13), 49
(W7) and 49g, the performance list, the audit, and Temporal's G13 and G15.

## 2. What the survey found

### 2a. What fog is today

Fog is a `gas` voxel (shape bits the density, the material the fog type), made by the fog brush, a flood or a fog
body. It is drawn inside the detail ring only, as one flat unlit colour: both gas programs have `lights = false`
(`three-adapter/src/voxel-gas-draw.ts:189,221`). The gas part (`voxel/src/derived-gas.ts`) carries hull quads with
two densities and column runs with a density sum; there is no per-cell density on the GPU, so nothing can be marched.
Apart from it, a scene's **fog volumes** are an unlit post pass (`environment-nodes.ts:740`), not in the fog node
(`height-fog.ts:116`), capped at 16 a scene.

### 2b. Defects and requests

- **D841** (open): free-standing fog shows its cells. Cause verified (opacity from the scene depth behind each face;
  the eye slab has no end sideways); the look is from picture E8. The owner's "fog cubes that do not thin toward
  their edges" (2026-11-27) is the same fault.
- **D782, gas half** (open, verified): a gas-only edit is not treated as the liquid's is
  (`workspace/src/voxel-worlds.ts:1245`), and nothing far draws gas.
- **G13** (Temporal): "No light shafts (god rays / volumetric light)". Verified absent above water.
- **G15** (Temporal): "A fog volume's colour and density can't change at run time… Wanted: `color` and `density`
  writable from scripts". The draw reads the documents each frame, so a writer would show at once.
- Reported only: D922 (far liquid lost under the level-1 ring), which a far gas channel built the same way inherits.
- There is no froxel fog code; the only froxel grid is the CPU clustered light grid.

### 2c. The low tier

Low is direct light and shadows only since 49g: lit fog there is the sun's colour by the sun field's shade plus a
flat ambient, with no light volume read. Every march cost on the floor GPU is unmeasured; 51.0 measures before 51.4
chooses its resolution.

### 2d. What 49h, 53.0 and 50 changed (re-read at approval, main 3827208a; read §4 with it)

None of these changes a format entry or a §4 row's goal.

- Texture units are counted on main by a ratchet test (`three-adapter/src/voxel-texture-units.test.ts`, 49h.0/49h.3):
  every voxel program is within 16. The gas programs bind **2** (the see-through 3D texture and the scene depth), not
  the survey's 1 / 3. The near surface is at 14 (16 with decals) and the far shade is **full at 16** since 49h.8's
  far glow: 51.2 and 51.4 read the sun field, the light volume and the density window through storage buffers or
  their own programs and record the count in that test; 51.6 adds no texture to the far shade (§5's "at 20 before
  49h" is history).
- 49h made voxel surface textures KTX2 only with a slot pool keyed by (map, texture). A gas material has no texture
  and F1's fields are numbers: the detail noise is procedural, never a texture of the pool.
- 49h.8's far glow is run time only (a glow palette by material, a byte beside coarse bricks' colours; far GPU bytes
  80.6 → 95.0 MB at low, perf row 57): nothing on disk changed, so `FAR_CACHE_FORMAT` is still **4** and F2's
  4 → 5 stands as worded.
- The post stack is readable since 53.0 (D661: hidden by the stack's own scene pass and one quad; post 0.99 ms at
  low in 53.0's table, 0.62 ms in 50's run). Fog volumes are a post pass: 51.0 reads their cost from `post` rather
  than guessing it.
- The simulation thread was fixed in 53.0 (the fluid fall sweeps, 87.1 → 6.3 ms a frame). Fog adds no per-cell sweep
  to it: the interactive fog is a GPU pass on the interaction field (51.5), and 53.0's lesson holds (read every
  thread in a report, not only the GPU).
- The frame arbiter has **15** slices since 50.4 (`impostorBake`), not 14; memory has the `impostors` entry
  (48/80/120 MiB). The density window and the presence field each become a `MEMORY_BUDGET_BY_TIER` entry; a slice
  only if window upkeep runs on the page.
- GPU pass categories are eight since 50.1 (`near`, `far`, `shadows`, `lighting`, `post`, `effects`, `fluids`,
  `plants`). The march's pass is registered in `gpu-pass-hides.ts` in a category of its own, `fog` (render): a budget
  table entry, default chosen.
- The phase run's perf step runs three rounds with their spread (53.0). The baseline is 53.0's before table
  (plan-53 §9: GPU low / medium / high 10.81 / 15.94 / 31.23 ms, post 0.99 ms at low); 50's run read GPU 11.31 ms at
  low. Pictures' baseline is phase 50's pack `~/.cache/thirdlight-pictures/gate-phase-20261207-081117/` (its E30 a
  retake; its read.md says what is expected), no longer 49g's.
- The survey's file:line references are at 7f4c8625; several have moved (`environment-nodes.ts` places fog volumes
  near :411). Read the code, not the line numbers. The survey's risk "the 49h table is on a branch only" is gone.
- Open rows unchanged: D841, D782, D922, D852, D446, D900 are all still open.

## 3. Format entries (only those the owner approves, §6)

| # | Entry | What changes |
|---|---|---|
| F1 | Fields on a gas material beside `color` and `density` | A small set only: one scatter number (how much light the fog takes), `glow`, a detail noise scale, `interactive` with a regrow time. Add-only; absent reads today's look. The research note's longer list is not proposed. |
| F2 | A gas channel on far-cache nodes | Far cache format 4 → 5: one run a 2 m column (bottom, top, mean density, type), as the liquid channel is kept. Versioned step; rebuilt alone after a gas-only edit. |
| F3 | The gas part's density data | A derived-version step (derived, never stored): the part carries what the density window uploads. |
| F4 | A fog row in the quality tier table | The march's resolution and steps, the window's size, interactive fog on or off, a tier. Add-only. |
| F5 | A fog volume's colour and density writable by a script (G15) | A run-time write on `ctx`, saved as any other component state. No stored format change. |

No voxel record, region file or edit command changes.

## 4. Items (the contract)

Order inside an item: schema and commands, then runtime/adapter/host, then editor, exporter, tests, docs.

| Item | Builds | Proven by |
|---|---|---|
| 51.0 | **Opening.** three.js check (assess only); `df`; the slow list once; the measurements the survey lists (§6 there): the plain fog's cost with hull and eye layer apart, the depth copy the gas programs force, a march at half and quarter resolution on the floor GPU at the cap, how much fog the 2 m level keeps on the bench, which light reads bind from a transparent pass and what they add to the unit count. | the numbers in §9 |
| 51.1 | **Formats** (F1–F5 as approved). **Owner stop** before any is built: the entries' text on one page. | project-model round trips; exporter unit tests |
| 51.2 | **Lit fog.** The gas programs take the sun's colour by the sun field's shade plus ambient (the light volume's at medium and high, flat at low); fog volumes move onto the same term and their colour and density become writable at run time (G15). | unit against a CPU reference of the lit term; WGSL built with the texture count recorded; pictures L23 and L24 at noon and at night |
| 51.3 | **The density window.** A 3D texture of gas density round the camera on the shared camera window (`CameraWindow`, `region-texture.ts`), fed by the gas part's new density data as chunks arrive and change. | unit through real workers: the window's bytes equal the voxels' densities; a moved window re-reads only the slabs it entered (counts) |
| 51.4 | **The slab march.** Replaces the hull and the eye layer: a march through the window between the fog's bounds, trilinear density, so a bank thins toward its edges (D841, the owner's cubes); at medium and high a few sun samples a step give shafts (G13). Resolution and steps from the tier row. | unit against a CPU reference march; pictures E8, L23, L24, E10 and a bank's edge up close |
| 51.5 | **Interactive ground fog.** A 2D presence field aligned to the interaction field: a subject's passage thins the fog and it regrows over the material's time; no pressure solve. | unit against a CPU reference of the field's step; a wake picture; **motion unverified** until the owner walks through it |
| 51.6 | **Far fog** (F2). A gas channel in the far cache, built from level-0 tops where the 2 m level loses the fog, rebuilt alone after a gas-only edit (D782's gas half); drawn as its own geometry beside the far shade, adding no texture to it. | twins of the far-liquid channel's unit tests; pictures of a bank at 300 m and 2 km |
| 51.7 | **Froxels** (last; may be cut, q5). A froxel volume for haze and local lights in fog at medium and high; off at low. | unit against a reference on numbers; a lamp in mist at night |
| 51 close | Review by a fresh agent, fixes, the phase run, the read against the previous pack, the acceptance page; merged on the owner's word. | as every close |

## 5. How this phase is run

As 49g and 49h (`docs/briefs/voxel-agent-brief.md`, a "51" section). Foundations named first (design page §6): the
camera window and region texture, the interaction field, the far cache's medium channel, the budget table and frame
arbiter, the quality tier table; fog builds none of its own. The far shade is at 20 sampled textures before 49h
brings it within 16, so 51.6 adds nothing to it. Pictures: new ids for a bank's edge, a wake, a bank at 300 m and at
2 km, a lamp in mist. Motion (the wake, shafts under a moving sun) is the owner's to judge by hand.

**Estimate** (agent time, unmeasured): 36–52 h. 51.0 2–3, 51.1 2–3, 51.2 4–6, 51.3 5–7, 51.4 6–8, 51.5 5–7, 51.6
6–8, 51.7 6–10 (may be cut), close 4–6.

## 6. Questions for the owner (each with the default that stands if unanswered)

1. **A gas material's fields** (F1). Default: the small set (scatter, glow, detail noise scale, `interactive` with a
   regrow time).
2. **Far fog in the far cache** (F2: format 5, every world's far cache rebuilt once). Default: **yes**.
3. **What low gets.** Default: lit fog and the march at reduced resolution; interactive fog only if its measured
   cost fits the frame; no shafts and no froxels.
4. **Fog volumes.** Default: **kept**, lit and script-writable (G15); shafts come from the march at medium and high
   (G13). The other choice is to retire the component in favour of fog bodies.
5. **Froxels** (51.7). Default: built last and **cut if the march carries the look** in 51.4's pictures. Interactive
   fog simulates one layer (the subject's storey only): accepted.

## 7. Decision log

- 2026-12-05: plan proposed from the survey; no owner decision yet.
- 2026-12-07 (owner): plan 51 **APPROVED with every §6 default**: q1 the small set of gas fields (scatter, glow,
  detail noise scale, `interactive` with a regrow time); q2 far fog in the far cache, yes (format 5, every far cache
  rebuilt once); q3 low gets lit fog and the march at reduced resolution, interactive fog only if its measured cost
  fits, no shafts, no froxels; q4 fog volumes kept, lit and script-writable; q5 froxels built last and cut if the
  march carries the look. The formats F1–F5 are approved as §3 words them; 51.1's owner stop stays: the entries'
  text on one page before any is built. The phase runs to its close, then is merged into main and deployed. §2d (the
  re-read against main 3827208a) found no stale line that changes a format entry or a §4 goal. Approval commit on
  branch `phase-51`; §1–§6 are the contract from it.

## 8. Progress

| Item | Status |
|---|---|
| 51.0 | not started |
| 51.1 | not started |
| 51.2 | not started |
| 51.3 | not started |
| 51.4 | not started |
| 51.5 | not started |
| 51.6 | not started |
| 51.7 | not started (may be cut) |
| 51 close | not started |

## 9. Results

Nothing yet.
