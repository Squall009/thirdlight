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
- 2026-12-07 — 51.0, defaults chosen, owner to confirm (item agent): (1) two bench tools kept for 51.4's before and
  after, nothing shipped: `run.mjs headroom --fog-inside` and `run.mjs fog-march` (a stand-alone march and depth copy
  on this GPU). (2) "Half" and "a quarter" resolution read as a fraction of the render size a side (427 × 240 and
  213 × 120 at low). (3) The density window's plausible sizes for the arithmetic: low 1 m cells over 64 × 32 × 64 m,
  medium and high 0.5 m cells over 64 and 128 m across, 32 m high. (4) Fog volumes' `post` share not measured (no
  bench volume; the host's `post` read 1–6 ms this hour): read in 51.2.

- 2026-12-07 (owner): the 51.1 questions were delegated to an independent reviewer ("spawn a fable sub agent to
  review the questions and either approve … or give a better recommendation, then do whatever it says"). Its verdict
  stands (docs/briefs/formats-51.1.md, "The verdict"): F1 changed (`scatter` renamed `lit`, absent = lit: fog is lit
  by default, `lit: 0` keeps the flat look), F2 gains a drawing rule (far fog from the density window's edge out),
  F3–F5 approved, 51.3's window keeps a material byte. At the owner's request (patches of different fog, like real
  life) a new add-only entry **F6** (a fog body's `patchiness` and `patchMetres`) and the fog brush through the noise
  mask are built in 51.1. These are the owner's word: they override §3's F1 text where they differ (§3 itself is not
  edited).

- 2026-12-07 — 51.1, defaults chosen, owner to confirm (item agent): (1) **F2 and F3 are not built in 51.1**: the far
  cache's format 5 is built with 51.6 and the derived step 41 → 42 with 51.3, the items that fill them; bumping them
  now would rebuild every far cache (and derive every part) twice for no data. (2) The GPU pass category `fog`
  (render) is added now with no pass registered (the measurement lists it absent, as `plants` was before 50.1).
  (3) The density window's memory entry `fogWindow` is the tier row's cells at 2 bytes a texel (density and material
  slot): 256 KiB, 2 MiB, 8 MiB; no slice. (4) Names: `VoxelGasLookResolved` (what `voxelGasLook` answers; an absent
  `noiseMetres` is null), the limits `gasLitDefault` 1, `gasGlowMax` 4, `gasNoiseMetresMin/Max` 0.5/64,
  `gasRegrowSecondsMin/Max/Default` 0.5/600/4; `FogVolumeOverride` (project-model, the written fields' type the
  runtime and the adapter share); `FOG_BODY_PATCH_METRES_DEFAULT/MIN/MAX` 8/1/256 (re-exported through the `limits`
  subpath for the editor); the patches' one seed `FOG_PATCH_SEED` (voxel `fog/body.ts`). (5) The fog brush's mask
  applies to Fog only (Erase and Smooth never read it, as Sculpt never does); a masked fog stroke keeps its soft rim
  up and down its one-cell columns. (6) To keep `RuntimeInstance` within its size ratchet while adding
  `fogVolumeOverrides`, its private `buildEntityAccess` was folded into the constructor (no behaviour change).

- 2026-12-07 — 51.2, defaults chosen, owner to confirm (item agent): (1) **The volume's route**: its read exported
  from our own code (`volumeOpenAirRead`, a lit particle's open-air read: pool and index, +2 textures), not a lit
  material (`lights = true` binds what a lit draw binds, 7 fragment textures, and gives the 51.4 march nothing to
  reuse). (2) **One term**, three-adapter `fog-light.ts` over `ScalarOps`: light = (key light's colour × the sun
  field's `all` line at the point offset straight up + ambient) × 1/π, ambient = flat × the stand-in's share ×
  (1 − w) + the volume × w (the surfaces' cover and share); colour × (lit × light + 1 − lit + glow). The Lambert
  factor makes lit fog as bright as a matte surface of its colour facing the light (noon's bench mist reads about
  half its flat colour). (3) The flat ambient is the visible ambient lights plus each hemisphere light's mean of sky
  and ground; the environment map's diffuse light is not in it (low's fog under an image sky reads darker than its
  ground). (4) Lamps (the clustered lights) and the key light's shadow map are not read (the field's lines carry the
  sun's shade). (5) The hull reads the shade at each pixel and the ambient at its vertices (read at the corners the
  shade drew bands along the quads' diagonals, L23's first take); the eye's layer reads it all at each pixel at the
  middle of the fog its ray crosses; fog volumes once a pixel at the middle of their rays' fog, the scene's lights
  handed to the post stack, `lit` 1 and no glow, the stack built again when what they read changes. (6) `lit` and
  `glow` are a new block of the surface's material table (`GAS_LIGHT_BLOCK`, +64 KiB of the table's buffer).
  (7) Bench takes (no picture-list entry): `fog-bank-night`, `fog-inside-night`, a second angle `fog-bank-b`,
  `fog-inside-b` and their nights, `volume-night`; `--fog-volume` (one bench fog volume over street-noon's street).

- 2026-12-08 — 51.3, defaults chosen, owner to confirm (item agent): (1) **The material slot is a slot of the window,
  not the table's index**: the table's gas block is indexed by material id (12 bits; the bench mist is 4010), which a
  byte cannot hold, so a texel's byte names a window slot (1 … 255, given when the window first meets a gas) and
  `slotMaterials` names each slot's material id, which indexes `gasLook` / `gasLight`; past 255 gases in one window's
  life the rest draw as slot 255 (counted, `slotOverflow`), the slots starting again when the window is made again.
  At low a texel's slot is its densest cell's gas (the first such in the runs' order). (2) **Toroidal**, the texture
  repeating, so a move sends only the slabs it entered; the origin moves in steps of 4 texels (2 m at medium and
  high, 4 m at low); the box is centred on the eye's height (`CameraWindow` gained `layers`: the floor follows the
  height as x and z follow the ground). (3) **A slice**: `fogWindow`, 1 ms of chunk reads a frame on the page
  (`voxelApply`), at least one; a move's slabs are read whole on its frame (a slab of 4 texels is 8–65 K texels).
  (4) Fed by the chunk view's gas draws (`VoxelGasDraws.changed` from a draw shown, replaced or removed and a batch's
  `gas` entry; the frame from `VoxelWorldDraws`' tick round the page's eye), not a member of the four classes at
  their limit. (5) Structure grids' gas is not in the window (their frames are their own; noted for after).
  (6) Diagnostics: `voxelWorlds().worlds[name].gas.window` (its shape, gas chunks, GPU bytes and what it sent).

- 2026-12-08 — 51.4, defaults chosen, owner to confirm (item agents): (1) **The march's place**: a post stage after
  the screen stages, before the fog volumes and the underwater stage, over the transparent draws (a pane in front of
  fog gets fogged). (2) One window drawn a page (the first world with gas). (3) A ray crossing two gases takes their
  weighed means of colour, `lit` and `glow`. (4) Low shades once a ray at the fog's weighed middle (no shafts);
  medium and high shade each step and read `sunSamples` toward the sun at 2, 4, 8 and 16 texels; the ambient once a
  ray. (5) A rim texel's slot is the highest of its 8 blended texels' when the nearest holds none. (6) The start
  offset moves each frame only under TAAU (still in the Scene view). (7) Detail noise: `FOG_NOISE_STRENGTH` 0.7,
  three's `mx_noise_float` on the world's grid, static (no drift). (8) Upsample: 4 texels weighed by bilinear ÷
  (1 + 40 × the relative depth difference). (9) **Structure grids' gas is not drawn** (not in the window; the hull drew
  it before): filed D1200 (M), fixed at the close if small, else after. (10) The standalone voxel world page draws no
  fog (no post stack). (11) The gas part's quads are still derived, drawn by nothing (noted for after). (12) The
  material table's GPU gas blocks are read by nothing on the GPU (noted for after). (13) Bench: two fog bodies
  (`BENCH_FOG_BODIES`, even and patchy, one a run on the empty lot at x −62 m) placed with the bench fog and undone
  first; picture L62 (`fog-edge`) added to the list (92); takes `fog-edge-b`, `fog-patchy`, `fog-patchy-b`.

- 2026-12-08 (the owner's delegate): F6's fill rule corrected after 51.4's patchy take read as an even bank: a
  per-column coverage threshold (patchiness = the share of ground left clear), thin places lower, holes whole columns;
  fields and ranges unchanged (docs/briefs/formats-51.1.md, the verdict's last entry).

- 2026-12-08 — 51.5, defaults chosen, owner to confirm (item agents): (1) **The field**: a 2D state on the
  interaction field's own window and texels (256² × 0.25 m), the share cleared with the band (feet, top) and the
  regrow rate kept multiplied by it; no pressure solve (q5's one layer). (2) **Carve**: the press × the mover's share
  of 1 m/s (`FOG_WAKE_FULL_SPEED_MS`; one standing still clears nothing); the band the mover's; the rate the regrow of
  the gas its band crosses, read from the density window at three heights (0.25 m in from its feet and top, and its
  middle); thinning fades over 0.5 m past the band (`FOG_WAKE_FADE_M`). (3) **Drift**: the wind's share 0.05 of its
  speed (`FOG_WAKE_WIND_SHARE`: about 0.3 m/s at the default breeze), **by whole cells only**, carried over frames;
  **no drag** by the mover (the first build dragged a pocket at 0.3 of the mover's velocity and drifted by fractions
  of a texel through a filter: the lane smeared to nothing within metres, no wake in Play; both dropped). (4) **Low
  stays off** (F4's medium/high on): the presence pass alone read 0.36 / 0.36 ms stand-alone at low's resolution
  (`run.mjs fog-march --presence`, load 4–5), above resolution, a cost the 30 Hz frame is not given. (5) The page
  flag `?fogInteractive=on|off` sets it at any tier (the editor forwards it to Play). (6) The library's `rippleFrame`
  became `fluidFrame` (ripples and presence, one call after the interaction field's pass). (7) The wake picture E31
  is an editor screen on staging's town (`fog-wake-screen.ts`: the bench fog's even body made interactive with a
  30 s regrow, a walker box with the character controller, Play with `&fogInteractive=on`), not a lighting camera
  L63: a walk needs Play and a controller. (8) Memory `fogPresence` 1 MiB where it runs (0 at low).

- 2026-12-08 — 51.6, defaults chosen, owner to confirm (item agents): (1) **Gas-only nodes** (a node holding only a
  gas run's top) join the far index, so the fog is drawn where no ground node is. (2) A run's **density** is its
  cells' amount over its cells; a parent's is weighted by run height. (3) **Structure grids' gas** is left out of
  the channel (the far world's own cells only; D1200's kind). (4) The far fog draws **boxes in its own program**
  (no texture on the far shade; 0 / 4 at medium and high, 0 / 2 at low) by the face rule (toward the eye from
  outside, away from it from inside), reads **no depth** (a hill inside a coarse column is fogged through). (5) The
  far water and fog are held as one `FarMediaViews` member (the 80-member class limit). (6) **The soft shape**: each
  box side blends to the mean with the columns past it (to none where they are empty) over 3 columns, its top thins
  over the upper 0.6 of its run (amount kept), the density gathered in 8 steps; lit an optical metre in, the sun's
  part dimmed by half the run's density above that point toward the sun (through the top only); the key light's
  direction joins the shared fog term (`FogLightTerms.toSun`). (7) The bench's far bank is a soft bank (18 m tall,
  fade 14 m, 30 % of its ground clear in 24 m patches), and L64–L66 have second angles (`fog-far-300-b`,
  `fog-far-2km-b`) taken with them.

- 2026-12-08 (lead, q5's default applied): 51.7 froxels CUT: the march carries the look in 51.4's pictures (L23,
  L24, L62 two angles, the patchy body), and 51.5 and 51.6 draw on it; what froxels would add (lamps and local lights
  in fog, haze) is noted for after. D1201 recorded (found and fixed in 51.4's fixes, 259f1513).

- 2026-12-08 (owner, acceptance 51): q1 CHANGED: fog lit by every light type, not only the sun and sky; q2 CHANGED:
  a structure grid's fog is its own (as props placed into a grid): world fog not drawn inside a structure, the
  structure's fog only where placed in its grid (separate indoor and outdoor looks; D1200); q3–q5 defaults stand.
  Both changes are work after 51's merge (a follow-up, not reopened here).

## 8. Progress

| Item | Status |
|---|---|
| 51.0 | done 2026-12-07: three 0.187.0 is newest; 14 G free; slow list green (321 tests, 390 s); plain fog not resolved in Play (busy host); depth copy below resolution (0.04 ms), kept from the first gas part until the world goes; march at half res 0.31/0.46 ms (32/64 steps, whole view); 2 m keeps 53 % of columns; sun lines and cover bind, volume +2 textures. §9 |
| 51.1 | done 2026-12-07: built F1 (gas lit, glow, noiseMetres, interactive, regrowSeconds; absent lit = 1), F4 (fog tier row, fogWindow 256 KiB/2/8 MiB, GPU category fog), F5 (fogVolume color/density written, saved), F6 (fog body patchiness, patchMetres), the fog brush through the mask; F2, F3 left to 51.6, 51.3; draw unchanged. §9 |
| 51.2 | done 2026-12-07: one fog term (`fog-light.ts`, ScalarOps): key light × sun-field shade + ambient (the volume's open-air read at medium/high, flat under the stand-in at low), the gas's `lit`/`glow`; hull 2/3 textures (0/3 low), eye layer 0/4 (0/2); fog volumes on it in post. L23/L24 noon and night, two angles. Check green 455 s. §9 |
| 51.3 | done 2026-12-08: F3 (gas part densities, a nibble a cell; derived 42); density window: toroidal RG8 3D texture (density, material slot) on the camera window (a box), region uploads, fed by the chunk view's gas changes, slabs on a move, slice `fogWindow` 1 ms; nothing drawn. Bench fog: 8 / 57 KiB a chunk, bank 0.4–1.5 ms CPU. Check green after one fix. §9 |
| 51.4 | done 2026-12-08: slab march (post stage over the density window, tier steps, sun reads, upsample, overlay); hull and eye layer deleted; D841 fixed; D1200 filed. Fixes: F6 rule corrected (cleared shares 0.32/0.59/0.91); gas into an empty chunk was dropped (E10, fixed); window height held over the gas. §9 |
| 51.5 | done 2026-12-08: fog's presence field on the interaction field's window (carve by a mover's pass and speed, per-gas regrow, one band, wind drift by whole cells: the filtered drift had left no wake in Play), march reads it; medium/high on, low off (0.36 ms); 0/6 textures, 1 MiB; ?fogInteractive; E31 wake, motion unverified. §9 |
| 51.6 | done 2026-12-08: F2 far gas channel (format 5, G<level>/, level-0 cells, rebuilt alone after a gas-only edit: 1.5–1.7 s on staging), far fog as soft boxes in its own program (sides blend to neighbours, top thins, 8 steps, sun-dimmed; no texture on the far shade); 365 KB a km² of bank; D782 closed; L64–L66 two angles, 2 km still a small pale patch (D1202). §9 |
| 51.7 | CUT 2026-12-08 by q5's default: the march carries the look (51.4's banks, edge and patches; 51.6's far banks build on it). Lamps lighting fog, the one thing froxels would add, goes to the roadmap's "noted for after" |
| 51 close | done 2026-12-08: review (2 MUST fixed, D1200 open), phase run GREEN at 29fdf0e8 (5,065 s, 96/96 pictures, GPU 10.8 ms low), read (L23 lift = auto-exposure, E11/E20 bench: D1203, D1204), acceptance-51 on the review page with 50; D841, D782, D1201 moved to audit-closed; merged and deployed |

## 9. Results

### 51.0

Work folder `~/.cache/thirdlight-phase51/work/51.0/` (`runs/`: every run's JSON, log and host load; `units-probe.txt`,
`keep-probe.txt` and the two throwaway probe files under `probes/` and beside them; `progress.txt`). 2026-12-07,
18:40–20:00 UTC, uptime 16.7 d. **The host was busy the whole time**: production's headless Chrome (an MCP session's
page, 30–90 % CPU, on the same GPU) and a Blender job of another session (up to 774 % CPU), 1-minute load 3–11.

**three.js.** npm's newest is 0.187.0 (`latest`, 2026-10-30), the version pinned: nothing to assess, no update.

**Disk.** `df -h /`: 63 G, 47 G used, **14 G free (78 %)**.

**Slow list** (`tests/slow-unit-files.json`, 29 files), run once in two parts in a 10 G scope, 6 workers,
`TL_UNIT_SET=slow`: part 1 (far-world, stream-levels, derived, voxel-fluid-formats, stream-speed, collision: 6 files,
77 tests) GREEN 225 s; part 2 (the other 23, 244 tests) GREEN 165 s. 29 files, 321 tests, green, 390 s. No red.
`tools/typecheck.test.mjs` (slow list) once more after the bench tools were added: green, 30 s.

**Bench tools added** (bench only, nothing shipped): `run.mjs headroom --fog-inside` (the bench fog with the eye inside
the bank: 2 m from the hollow's middle, 1.7 m over its floor, looking out and 17° up; the JSON's `gas.eyeInside` true
in every such run) and `run.mjs fog-march` (`fog-march-cli.ts`: a stand-alone WebGPU page, no engine, timed as the
page's GPU measurement times a pass: a full-screen ballast loads the frame past the cap to about 50 ms so the GPU runs
at its busy clock, frames timed by `onSubmittedWorkDone`, each case's window between two without it, five repeats with
the order turned, median and interquartile spread, a control case giving the routine's noise; `--depth-copy` the
scene depth's copy instead of a march). Adapter: `intel`, `gen-12lp` (the Iris Xe).

#### a. The plain fog's GPU cost (hull, eye layer) — not resolved

Headroom, low, WebGPU, 1280 × 720 (render 853 × 480, TAAU), its 30 Hz cap, `--copies none --scales none`, staging's
8 km town, a 6 G scope each, alone, one round a call, the four runs of a round back to back (A B C D, three times,
18:44–19:48): A `--fog` (the bank about a quarter of the view, the hull's 130 triangles drawn), B the same with
`&voxelGas=off`, C `--fog-inside` (the eye layer drawn), D C with `&voxelGas=off`. The gas draws and the eye layer are
children of the near view, so they are read inside `near`.

| Run | A (outside, gas) | B (outside, off) | C (inside, gas) | D (inside, off) |
|---|---|---|---|---|
| 1 | near 5.24 (2.22); GPU 10.72; res 0.22 | near ≥ 4.65 (3.53); GPU 28.5; res 2.43 | near below (1.73); GPU 8.07; res 3.51 | near below (0.60); GPU 8.16; res 0.59 |
| 2 | no reading (ballast unit negative, GPU 161) | no reading (D923's kind) | near below (−2.14); GPU 33.78; res 7.28 | near below (1.90, spread 6.89); GPU 14.25; res 1.12 |
| 3 | near ≥ 7.23 (2.08); GPU 23.65; res 1.14 | near 5.79 (1.46); GPU 11.57; res 0.13 | near 4.48 (1.12); GPU 11.27; res 1.04 | near below (2.23, spread 6.02); GPU 23.25; res 1.62 |

(ms; near's median with its spread; GPU the frame's GPU ms at the busy clock; res the routine's resolution.) The same
camera's frame read 8–161 ms of GPU across rounds and `post` 1.0–5.9 ms: the shared GPU, not the fog. **No change
measured** with the gas drawn or not, outside or inside: the hull's and the eye layer's costs are inside `near`'s
spread (1.1–2.2 ms in the readable rounds), as perf row 47 found. What bounds them, from the stand-alone bench: a
one-step full-screen layer at the render size (the eye layer's work: a depth read and an `exp` a pixel) read below
resolution (median 0.28 ms over the whole view, 0.42 over a quarter; noise 1.32 that run), and a 32-step march over a
quarter of the view at the render size read 0.23 ms: the plain fog is under the in-Play routine's resolution
(0.13–0.22 ms at its best) to a few tenths of a ms. The before for 51.4 is therefore "below what Play resolves on this
host", and 51.4's march is read against the stand-alone bench's numbers below and in Play by a `fog` category of its
own (§2d), not against these rows.

#### b. The depth copy the gas programs force

Read in code: both gas programs read `viewportDepthTexture()`; three's `ViewportTextureNode` updates once a render
(`NodeUpdateType.RENDER`) by `copyFramebufferToTexture`, which on WebGPU ends the scene's pass, copies its depth, and
begins the pass again loading colour and depth (`WebGPUBackend.copyFramebufferToTexture`). The eye layer is made with
a view's first gas part, never culled (`frustumCulled = false`), and taken out only when the view goes
(`VoxelGasDraws.dispose`): **so the copy runs on every scene render from the first gas part a world draws until the
world is unloaded, even after its gas has left the ring and while the eye is outside** (the layer's vertices are
collapsed to a point, its draw and its node update still run). **A world that never had gas has no copy** (no gas
program is made). Cost, stand-alone (`--depth-copy`, 7 repeats): the pass split with a 32-bit 853 × 480 depth copied,
**below resolution, median 0.04 ms** (spread 0.50, control 0.03 ± 0.38). A march in a post-stage or its own pass reads
the scene pass's depth target directly and needs no copy.

#### c. Fog volumes from `post` — not measured

No bench scene holds a fog volume, and placing one is a scene component's command (not cheap to set up with the bench
fog's undo pattern inside this item's time); `post` itself read 1.0–5.9 ms across this hour's rounds (53.0: 0.99), so
a volume's share could not have been told from the host's noise. 51.2 moves volumes onto the lit term and reads them
then (a bench volume, `post` with and without, A B A B).

#### d. A march at half and quarter resolution on the floor GPU

`run.mjs fog-march`: a full-screen pass at a fraction of the render size 853 × 480 (half: 427 × 240, a quarter:
213 × 120, a fraction a side), every covered pixel marching the full step count (no early exit: the worst case of a thin
bank) between the eye and a scene depth of 20–50 m, one trilinear read a step of a 3D texture of **128 × 128 × 64 one
byte a texel (1 MiB: 0.5 m cells over 64 × 64 × 32 m, medium's plausible window)**, an `exp` and a blend a step, then a
composite at 1280 × 720 over the canvas (in every reading). The bank is a centred square of the stated share of the
view; pixels outside it read one depth texel and stop. ms a frame past the cap, median (spread):

| Case | round 1 (19:23) | round 2 (19:54) |
|---|---|---|
| 32 steps, half, bank over a quarter | 0.22 (0.08) | below (−0.01) |
| 32 steps, half, whole view | **0.31** (0.10) | below (0.52, spread 0.66) |
| 32 steps, quarter, a quarter | below (0.12) | below (0.38) |
| 32 steps, quarter, whole view | 0.15 (0.10) | below (−0.10) |
| 64 steps, half, a quarter | below (0.17) | below (0.11) |
| 64 steps, half, whole view | **0.46** (0.22) | **0.46** (0.16) |
| 64 steps, quarter, a quarter | below (0.10) | below (−0.24) |
| 64 steps, quarter, whole view | 0.17 (0.13) | below (0.07) |
| reference: 32 / 64 steps at the full render size, whole view | 0.69 (0.09) / 1.16 (0.20) | — |
| reference: 32 / 64 steps at the full render size, a quarter | 0.23 (0.04) / 0.34 (0.16) | — |
| control (nothing drawn) | −0.02 (0.12) | −0.51 (0.42) |

With one more texel load a step (`--shade`, the sun field's shade line's stand-in; 19:27, control noise 0.33): 64 steps
half whole view 0.53 (0.03), quarter whole view 0.36 (0.12), every other case below resolution (0.14–0.32): the read
adds nothing measured over the march without it (0.46). **At low (33.3 ms) a half-resolution march of up to 64 steps
over the whole view reads about 0.5 ms (1.5 % of the frame); a quarter resolution under 0.2 ms; a bank over a quarter
of the view is below resolution at either.** Not measured: the window's upload, a march with sun samples a step
(medium and high only), the march inside the engine's frame (its pass, its depth, its composite against transparent
draws). Low draws through TAAU (`antialias: 'taau'` at every level), so a jittered march has a temporal resolve at
low: the survey's FSR-1 risk (§8 there) does not apply to the shipped levels.

#### e. How much fog the 2 m level keeps on the bench

The bench fog's hollow and flood (`fogHollowStroke`, `fogFloodCommand`) applied in Node to the real town's lot (5, 6)
(`townWorld` 512, shifted by `FAR_TOWN_SHIFT_CELLS` as staging's world is), its chunks mipped by `MipTree` (the far
cache's rule): **4,372 gas cells in 748 level-0 columns; at 1 m, 174 of the 201 columns holding level-0 gas keep gas
(87 %), 82 % of the fog's amount (density × volume); at 2 m, 32 of 60 (53 %), 58 % of the amount** (48 cells). A
4.5 m-deep bank loses about half its columns at the 2 m level, more than 47b.4's thin mist on a slope lost (41 of 64
kept): the far gas channel must be built from level-0 tops where the 2 m level loses the fog, as F2 and 51.6 say.

#### f. Which light reads bind from a transparent pass or a post-stage pass

A throwaway probe (not committed; `probes/` and `units-probe.txt`) built candidate programs under the worst scene
(`worstScene({ voxel: true })`, see-through armed, shadows received) and counted them as the ratchet test does
(`stageTexturesOfMesh`; vertex / fragment textures, fragment storage buffers):

| Program | Textures | Fragment storage buffers |
|---|---|---|
| a gas-like program (unlit, blended, the depth read): today's gas | 0 / 2 (see-through mask, depth) | 0 |
| + the sun field's shade lines (`SunField.lit`) | 0 / 3 (+ `voxel sun shade lines`) | 0 |
| + the sun field's cover (`SunField.covered`) | 0 / 2 | 1 (the tops) |
| + both | 0 / 3 | 1 |
| + a 3D density window and the shade lines (low's march) | 0 / 4 | 0 |
| + the light volume's pool and index read directly (two texel textures) | 0 / 4 | 0 |
| a lit transparent material (`lights = true`) with the particle read, volume off / on | 1 / 7, 3 / 7 | 1 |

Per read: **the sun field's cover binds** (a storage buffer, no texture); **the shade lines bind** (one texture); both
from an unlit transparent program or a post-stage pass handed the `SunField` (the voxel draws hold it), with no new
private three hook (or through `builder.lightsNode.getLights()`, already listed in the upgrade checklist's row for
`voxel-sun-field.ts`). **The light volume binds only as a scene light** (a `lights = true` material, its particle read
in the vertex stage: +2 textures there); from an unlit program or a post pass its read (`volumeReadLevels`, private to
`voxel-light-volume-read.ts`) would have to be exported (own code, no three hook) and costs **two textures** (pool and
index). A lit transparent material takes everything a lit draw takes (the key light's map, the clusters' tables:
7 fragment textures) but is within 16.

#### g. Bytes

**The density window by tier** (arithmetic; one byte a texel, the density only; a toroidal window as `region-texture`
keeps; a page copy of the same size if it keeps one): low 1 m cells over 64 × 32 × 64 m = 64 × 32 × 64 = **128 KiB**;
medium 0.5 m cells over 64 × 32 × 64 m = 128 × 64 × 128 = **1 MiB**; high 0.5 m over 128 × 32 × 128 m =
256 × 64 × 256 = **4 MiB**. A material byte beside each density doubles them. Against the tiers' memory tables these are
small (the impostors' entry is 48/80/120 MiB).

**The gas part's growth with per-cell density** (the bench fog's real chunks, from e): 4 chunks, **8 derive sections
hold gas, 31–1,686 gas cells each (4,372 in all; a section holds 4,096 cells)**. Today's parts: **7,024 bytes**
(65 quads, 1,040 B; 748 runs, 5,984 B), 136–2,032 B a section. A density a gas cell in the runs' order: a nibble
+2,186 B (+31 %), a byte +4,372 B (+62 %); a dense grid a section with gas: 2,048 B (nibbles) or 4,096 B (bytes) a
section, +16,384 / +32,768 B (×3.3 / ×5.7). The runs already order the cells, so F3's data can be the densities in
run order.

**What this changes for 51.2–51.4.** (1) 51.2's lit term can bind the sun field's lines and cover from the gas
programs as they are (2 → 3 textures, one storage buffer) without lighting them; the volume at medium and high needs
its read exported (two textures) or a lit material. (2) 51.4 can afford a half-resolution march at low (about 0.5 ms
at 64 steps over the whole view) and a post-stage or own pass reads the scene's depth without the copy the gas
programs force. (3) 51.6 must build the far channel from level-0 tops (the 2 m level keeps about half of a deep bank).
(4) The eye layer's copy outliving the gas is gone with the march (51.4 replaces the layer); nothing to fix before.

### 51.1

Built exactly the formats page's text with its verdict (no draw changes; 51.2 on read the fields). Commits 26d93123
(code) and the docs commit after it. Work folder `~/.cache/thirdlight-phase51/work/51.1/`.

- **F1** (project-model `voxel-materials.ts`): five optional fields in `voxel.gas`, canonical order `color`,
  `density`, `lit`, `glow`, `noiseMetres`, `interactive`, `regrowSeconds`, absent left absent (`lit` reads 1 through
  `voxelGasLook`), `field_value` at the field's path ("a gas's lit is 0-1"), merged field by field along an instance
  chain; the content descriptor's five rows; the Material card's rows Lit, Glow, Wisp size, Interactive, Regrow time;
  the exporter ships them with the record (closure-materials test). Render spec §1, `format-versions.md`'s schema-8
  row, the materials manual page.
- **F4** (`quality-levels.ts`): `FogTierSettings`, `FOG_BY_TIER` (the page's values) in `LIGHTING_TIER_SETTINGS`, passed
  by `levelLighting`; `FOG_WINDOW_BUDGET_BYTES_BY_TIER` as the `fogWindow` memory entry (`MEMORY_BUDGET_IDS` in
  shared); the GPU pass category `fog` (render). A test holds each row and its window within its entry.
- **F5**: `SCRIPT_WRITABLE.fogVolume` `['color', 'density']`; `EntityAccess` keeps, answers, saves (`fields`'
  `fogVolume`), checks and restores them, a new run clears them; `Runtime.fogVolumeOverrides`, mirrored from the sim
  worker (`sim-state`, `sim-protocol`, `sim-remote`); the adapter's frame hands them to `fogVolumesNow`, which the
  environment's volumes read that frame. `MAX_FOG_VOLUMES` unchanged. The save row in `format-versions.md`, the
  environment manual page; the reference lists the two fields as written by scripts.
- **F6**: `fogBody` `patchiness`, `patchMetres` (schema, canonical form, `sceneFogBodies`, descriptor, the Inspector's
  Patchiness and Patch size rows); the fill in voxel `fog/body.ts` with `valueNoise01` at the cell's middle on the
  world grid (`FOG_PATCH_SEED`); the workspace's spec passes them, so a changed field rewrites the body in the
  command's undo step as density and fade do.
- **The fog brush through the mask**: `voxelStrokeCommand` lays a masked `fog` stroke as a Paint's one-cell columns
  in one `gas` command; the brush tool and its cursor take the mask for Fog.
- **Tests added**: project-model `voxel-materials.test.ts` (two), `quality-levels.test.ts` (the fog row),
  `fog-body.test.ts` (one), `descriptors.test.ts` bases; exporter `closure-materials.test.ts`; runtime
  `entity-access.test.ts` (write, read back, refusals, save, check, restore, reset, leave); integration
  `m25-entity-access` (a script's fog write in page and worker, alike); voxel `fog/body.test.ts` (patchiness 0 byte for
  byte, patches vary and clear to air by the formula, two bodies agree with one over both, chunk order); integration
  `voxel-fog.test.ts` (setComponent of patchiness and patch size over HTTP: written again, one undo step each, bytes
  back); editor `voxel-brush.test.ts` (the masked fog command).
- **Checks**: generators run (the reference changed), `npm run build` and `npm run lint` green, `check-docs` OK; the
  slow-list files `voxel-fluid-formats.test.ts` and `tools/typecheck.test.mjs` green once (100 s). `tools/gate.sh
  check`: the first, called straight, was cut by the agent's 540 s bound in its unit step with the host at load
  26–32 (no result); the second, detached, RED in 799 s (load mean 42.7, peak 56.7): two failures were this item's
  (`script-fields.test.ts`: fogVolume's fields newly writable, the access table re-pinned within schema 8 as its
  comment asks; `manual-links.test.mjs`: gen-reference moved `component-voxelStructure` to
  `components-rendering-2.md`, the structures page's link moved with it), fixed; four others failed under that load
  (`case-finders.test.ts` past its 30 s, `ECONNRESET` from the test backend in `voxel-sea`, `voxel-props`,
  `voxel-world`). `check --failed` after the fix: GREEN, the six files passed (98 s, load mean 17.2).

### 51.2

Commits 63b363af (the term, the programs, the table block, the counts), a0bf8a5b (the hull's shade at each pixel; the
bench takes and `--fog-volume`) and the docs commit after them. Work folder `~/.cache/thirdlight-phase51/work/51.2/`
(`pics/`, `pics2/`: the takes and their logs; `gpu/`: the `post` runs; `progress.txt`).

**Built.** `fog-light.ts` (three-adapter): `fogAmbient`, `fogLight`, `gasLitColour` over `ScalarOps` (one arithmetic:
the shader runs them on nodes, `fogLightOf` / `gasLitColourOf` on numbers), `fogLightSources` (the key light, ambient
and hemisphere lights, the sun field's light, the volume's or its stand-in's, found among a build's lights) and
`fogLightNode` (a node built from them; the fog volumes' post pass is handed the scene's lights,
`environment-nodes.ts` `postSceneLights`, and `environment.ts` builds the stack again when what they read changes:
`PostWanted.fogVolumes` holds `fogLightKey`). `voxel-light-volume-read.ts` exports `volumeOpenAirRead`. The gas hull
and the eye's layer draw `gasLitColour` (§7's 51.2 entry); the material's `lit` and `glow` reach them through the
surface's table (`GAS_LIGHT_BLOCK`, `VoxelSurface.gasLight`, `tableEntry().gasLight`). Fog volumes: their written
colour and density (51.1's F5) reach the draw unchanged, confirmed in the code: `fogVolumesNow` lays
`fogVolumeOverrides` over the documents each frame and the post pass lights that colour (the runtime's side is held
by 51.1's `m25-entity-access`, the boxes by `environment-nodes.test.ts`; the adapter's overlay itself has no unit
test). Not read: `noiseMetres`, `interactive`, `regrowSeconds` (51.4,
51.5).

**Texture units** (`voxel-texture-units.test.ts`, the worst scene; vertex / fragment): gas hull at medium and high
(the volume) **2 / 3** (pool and index in the vertex stage; see-through mask, depth, shade lines), at low **0 / 3**;
the eye's layer **0 / 4** and **0 / 2** (it reads no see-through mask); before 51.2 the hull was 0 / 2. Fog volumes'
post quad: the shade lines bound, the volume +2 (`fog-light.test.ts`). The far shade untouched (0 / 16).

**Tests.** `fog-light.test.ts` (CPU reference): noon and night from the bench's two looks (night under a fiftieth of
noon and bluer; a hidden light gives nothing; the shadow-casting directional light is the key); a point east of a 30 m
tower in a real `SunField`'s composed windows reads shade 0 by the field's own CPU march, one in the open 1, and the
shaded point's light is the ambient alone (under a roof the stand-in's 0.2 of it); `lit` 0 gives the flat colour
exactly by day and night, 1 the colour × light, a half between; glow adds 2 × colour × α through the blend at α 0,
0.3, 1; the volume's light replaces the flat term by its weight, weight 0 is the flat term, and low's lights (the
stand-in, no volume) and a page reading no volume build as `f-i` / `f--` (no volume); the fog volumes' post program
built with and without the volume (+2 textures). `voxel-texture-units.test.ts` records the counts above for both
tiers. `voxel-gas-draw.test.ts`, `environment-nodes.test.ts` green as they were (titles reworded).

**Pictures** (the item's takes, `light-shots --props 2 --rooms off --ways 'low@low;volume@low&voxelLight=volume'`,
staging's 8 km town, low, WebGPU, 1280 × 720; host load 7–21; the night takes are marked "REFUSED: no voxel surface
in the frame" by the bench's own check, too dark to tell voxels from the hidden frame: the pictures are kept and
read). Against phase 50's pack (`gate-phase-20261207-081117`, L23, L24 at noon; it has no night take of the bank):

- **L23** (`pics2/shots/low/fog-bank.png`) — Sees: the bank in the hollow from 17 m, grey-white, a little darker
  along its near-left side under the rim's shade. Wrong: the first take (`pics/…/fog-bank.png`, shade read at the
  quads' corners) drew terraces of lighter and darker bands along the soft top's quads; fixed (shade at each pixel)
  and retaken: none. Sure: high. Against the previous pack: the bank greyer (lit at about half its flat colour, as
  the ground beside it is lit), the same outline and edges, no new banding.
- **L23 with the volume** (`pics2/shots/volume/fog-bank.png`, medium's and high's read at low) — Sees: the bank
  whiter than at low (the volume's sky light is brighter than the flat ambient), faint steps along the soft top's
  quads at its lower right (the volume read at the quads' corners). Wrong: those faint steps (the hull is replaced in
  51.4). Sure: medium.
- **L23 second angle** (`fog-bank-b`, 15 m north-west, 3 m up) — Sees: the bank across the hollow, grey, smooth, its
  near rim's shade on its near side; houses behind. Wrong: nothing. Sure: high.
- **L23 at night** (`fog-bank-night`, `fog-bank-b-night`) — Sees: the bank a faint dark blue in a dark lot, the
  street lamp's light on the ground and a house front beyond it; the mist is not lit by the lamp. Wrong: nothing
  against the item (lamps do not light fog: §7). Sure: high (dark pictures). Before 51.2 the bank drew its flat
  pale colour at night (by code; no older night picture).
- **L24** (`pics2/shots/low/fog-inside.png`) — Sees: from inside the bank, houses and sky through the mist, clearer
  upward. Wrong: nothing. Sure: high. Against the previous pack: as before, the mist a shade greyer and the sky at
  the top a little clearer.
- **L24 second angle** (`fog-inside-b`, looking west, level) — Sees: the mist round the eye even and grey, the roofs
  and sky above the far rim. Wrong: nothing. Sure: high.
- **L24 at night** (`fog-inside-night`, `fog-inside-b-night`) — Sees: nearly black, the house's outline barely there.
  Wrong: nothing (the night look's ambient is 0.08). Sure: high.
- **The bench fog volume** (`pics/volume/low/street-noon.png`, `volume-night.png`; no older picture holds a volume)
  — Sees: at noon a grey haze over the street from 4 m ahead, the far houses veiled, its soft side edge on the grass
  as a pale curve; at night a dark veil over the lamp-lit street beyond it. Wrong: nothing against the item. Sure:
  medium.

**Fog volumes' cost from `post`** (51.0 deferred it): one round each at street-noon (`--gpu --gpu-only post`), A
with `--fog-volume`, B without, 23:38–23:43 UTC, load 6–8: A **below resolution** (median 0.89 ms, spread 4.56;
the routine's resolution 10.6 ms, frame GPU 33 ms: the GPU was shared); B **no reading** (the ballast unit was never
measured, D923's kind). Not resolved on this host.

**Checks.** Generators run (nothing changed). `npm run build` and `npm run lint` green. Slow-list files the change
reaches, once (TL_UNIT_SET=slow, a 6 G scope, load 20–25 with the picture run beside it): `voxel-light-volume-
reference.test.ts`, `level-materials.test.ts`, `check-size.test.mjs`, `typecheck.test.mjs` green;
`voxel-light-volume-glow.test.ts` 15 of 16 green, the white furnace **timed out** (67 s against its 60 s; its sums
printed as in 51.0's green run: aimed 0.734, refined 0.966): the host's load, not this change (it reads the table's
glow block, which passed). `node tools/check-docs.mjs` OK. **`tools/gate.sh check` GREEN** (detached, at a0bf8a5b with
this item's docs uncommitted: build 29 s, lint cached, 1,061 unit files, boot 5/5; 455 s, load mean 14.8, peak 19.4).

### 51.3

Commit 104c5958 (code) and the docs commit after it. Work folder `~/.cache/thirdlight-phase51/work/51.3/`
(`progress.txt`, `fill-times.txt`).

**Built.** **F3**: `GasPart.densities` (voxel `derived-gas.ts`), a nibble a gas cell in the runs' order, low nibble
first; `joinGas` packs the sections' in the joined order (repacked after a section with an odd count);
`checkGasDensities` refuses a length that is not the runs' cells halved, rounded up (in the join and every read of
the window's fill); the transfer lists (derive results, parts-only results, draw batches) carry the new buffer;
`DERIVED_FORMAT_VERSION` 41 → **42**; `format-versions.md`'s derived row. **The fill** (voxel `gas-window.ts`,
`fillGasWindowBox`): a box of window texels from chunks' gas parts, two bytes a texel (density over the full
density in 0 … 255, the material slot), `k` cells a texel (low's 2: the mean of 2 × 2 × 2). **The window**
(three-adapter `fog-density-window.ts`, `FogDensityWindow`): an `rg8unorm` `Data3DTexture` made on the GPU with no
data, repeat-wrapped, placed by `CameraWindow` (now a box with `layers`), written through `region-texture.ts`
(`uploadTextureRegion`) a box at a time (split where the texture wraps); a chunk's box when its gas arrived, changed
or left; a move's entered slabs (x, then z outside it, then y outside both: no texel read twice); zeros through the
whole only on a jump past its size. Uniforms `box` and `phase` for 51.4 (`fogWindowTexel` the CPU form). Held by
`VoxelGasDraws.window`; `VoxelGasDraws.changed` is called from the chunk view's commit and remove and from a gas
entry; `VoxelWorldDraws`' tick runs `windowFrame` for each world grid round the page's eye with the tier's `fog`
row, within the new arbiter slice `fogWindow` (1 ms, `voxelApply`, page). Resident bytes registered as `fogWindow`.
Nothing draws from it (51.4).

**Tests.** `derived-gas.test.ts` (+3: densities in runs' order with their bytes; a part after an odd count
repacked; a mismatched length refused in check and join; the joined chunk's every cell's density equals the whole
chunk's; the gas-only apron derive's densities byte for byte). `gas-window.test.ts` (2: the fill against the
voxels at 1 and 2 cells a texel across a chunk border; a box cutting chunks; the same bytes for either chunk
order). `camera-window.test.ts` (+1: the box's floor follows the height; a 2D window never moves up).
`tools/voxel-bench/fog-window.test.ts` (6, real derive workers over region files, the voxel package's draw batcher,
a chunk view, uploads recorded in place of the GPU): a world without gas makes no window, texture or resident
bytes; the bench fog flooded in as a gas-only edit gives, at each tier, every texel of the window equal to the
voxels' (density, and the slot's material), the bytes 256 KiB / 2 MiB / 8 MiB and a point in the bank at its
texel through the uniforms; a gas-only edit of 9 cells sends only the boxes of the chunks its `gas` entries name
(texels and bytes counted, no slab) and the window still equals the voxels; moves of one step on x, x and z, y,
and three axes read exactly the entered texels in one slab an axis, no chunk box, across the wrap, the window
equal to the voxels after each; a jump past its size clears once and reads every gas chunk again; three chunk
orders give the same bytes; a drained world lets it go. 15 s, in the check (not real scale).

**Measured** (Node, the bench test's real-worker parts of the bench fog: 4 chunks, 4,372 gas cells; 7 runs, median,
2026-12-08 00:24 UTC, load 9–10, host shared; page CPU only, the GPU's copy not timed): densities **2,188 bytes**
(parts 9,212 bytes against 7,024 before, +31 %, as 51.0 g reckoned). **Upload a chunk arriving**: low 8 KiB (16³
texels), medium and high 57 KiB here (the window's floor cut the chunk to 28 rows; 64 KiB a whole chunk); the
whole bank 32 KiB at low, 224 KiB at medium and high. **Fill time** (every chunk read and sent once, as at Play
start): low **0.40 ms** (0.36–2.18), medium **0.94 ms** (0.72–1.34), high **1.50 ms** (0.92–1.92): within a few
frames' 1 ms slice. In Play not measured (the bench fog's Play start would read the same four chunks; not run).
A move's slab: 4 texels deep, 8 K texels at low to 65 K at high; not timed.

**Checks.** Generators run (the limits page took the new slice). `npm run build` and `npm run lint` green.
Slow-list files that read derived bytes or the gas part, once (TL_UNIT_SET=slow, 10 G scope, 6 workers, load
10–17): `derived`, `liquid`, `liquid-derive`, `kit-pieces`, `relief-ring`, `typecheck`, `check-size` green (121
tests, 212 s); `stream`, `stream-levels` green (29 tests, 224 s).
`tools/gate.sh check` (detached, at 8c6b7422): **RED** in 492 s (load mean 17.3, peak 22.7): one failure, this
item's (`voxel-gas-draw.test.ts`: the world stats' `gas` gained the `window` read, the test's expected object
did not have it); fixed (`window: null`: those draws name no eye, so no window is made). `check --failed`:
**GREEN** (54 s, load mean 15.6), and `voxel-gas-draw.test.ts` alone green.


### 51.4

Commits a893e56e (the march, its tests, the hull and the eye's layer deleted), bea807f5 (design page §3 Gas), the
bench and docs commit after them. Work folder `~/.cache/thirdlight-phase51/work/51.4/` (`progress.txt`; `pics1`–`pics5`:
the takes and their logs; `runs/`: the measurements; `fix/`: the staging clean-up below).

**Built.** `three-adapter/src/fog-march.ts`: `FogMarch` (in `LibraryFluids`, one a page) takes the views' gas
(`watch`), draws the first window holding gas, and gives the post stack a stage keyed by the tier's `marchSteps`,
`marchScale` and `sunSamples`. The march renders into a half-float target at the render scale × `marchScale` (rgb
premultiplied, a = transmittance); each pixel's ray runs from the eye to the scene's depth (the scene pass's depth
target: no copy) clipped to the gas's bounds (chunks holding gas ∩ the window), `marchSteps` even steps with an
interleaved-gradient start offset (moved each frame only under TAAU), an early exit under 1 % transmittance; density
trilinear × the window's edge fade × detail noise (`noiseMetres`, factor 1 ± 0.7); light from fog-light's one term
(`fogLitNode`, `fogLightTerms`): low shades once a ray at the fog's weighed middle, medium and high each step ×
exp(−τ) from `sunSamples` reads toward the sun. The composite is a 4-tap depth-weighed upsample. The density overlay
ramps the densest density along the ray. The GPU pass hide is category `fog`, pass `voxel fog march`. The hull, the
eye's layer, their depth copy and `VoxelGasLook`/`gasGeometry`/`GAS_DEPTH_CAP_M`/`GAS_EYE_FADE_M` are deleted;
`VoxelGasDraws` is now the window's feed and the march's source. A CPU reference (`fogMarchReference`) runs the
same arithmetic over the window's bytes.

**Texture units** (`voxel-texture-units.test.ts`, vertex / fragment): the march at medium and high **0 / 5**
(window, depth, the shade lines, the volume's pool and index), at low **0 / 3**; the composite **0 / 3** at every
tier. Before: the hull 2 / 3 (0 / 3 low), the eye's layer 0 / 4 (0 / 2).

**Tests.** New `fog-march.test.ts` (10, against the CPU reference): a box in air ends where the gas ends whatever the
scene behind (1 m or 190 m: the D841 case), its edge thins over about a texel with no step over 0.2 between rays
5 cm apart; a fog body's soft rim has no step over 0.06 between rays 10 cm apart; inside a 2 m blob the far scene is
more than half seen at 50 m; a patchy body (F6) spreads its opacity (> 0.15) where an even one does not (< 0.02); the
noise factor exactly 1.7 / 0.3; sun reads darken deeper fog at medium (2) and high (4), low the same at any depth;
the colour is fog-light's term exactly (lit 1, 0, 0.5, glow 2); the window's edge fade; the post stack has a
`fogMarch` pass only with a stage. `voxel-gas-draw.test.ts` rewritten (8 tests; its old 10 tested the deleted hull and
eye layer). `voxel-texture-units.test.ts`: the gas rows replaced by the march's and the composite's, built per tier.
`bench-fog.test.ts` +2 cases (a fog body placed after the strokes and undone first; two bodies on one lot refused).

**Pictures** (low, WebGPU, 1280 × 720, staging's 8 km town; editor screens on a fresh backend; all opened; host load
8–30). Against phase 50's pack (`gate-phase-20261207-081117`):

- **L23** (`pics3/shots/low/fog-bank.png`) — Sees: the bank in the hollow from 17 m, grey, its rim a soft edge into
  the hollow's sides, a little darker along the near-left rim. Wrong: nothing. Sure: high. Against the previous pack:
  changed, better (the sawtooth cell edges along the near rim are gone; the mist greyer as 51.2 lit it).
- **L23 second angle** (`pics3/shots/low/fog-bank-b.png`) — Sees: the bank across the hollow from 15 m north-west,
  grey, smooth, its far rim soft. Wrong: nothing. Sure: high. Against the previous pack: new id: holds.
- **L24** (`pics4/shots/low/fog-inside.png`) — Sees: from inside the bank, houses and sky through mist, clearer
  upward. Wrong: nothing. Sure: high. Against the previous pack: changed, better (the sky and the house above the rim
  clearer, the haze no longer a flat veil to the top).
- **L24 second angle** (`pics4/shots/low/fog-inside-b.png`) — Sees: the mist round the eye even and grey, the roofs
  above the far rim greyed, sky above. Wrong: nothing. Sure: high. Against the previous pack: new id: holds.
- **L62** (`pics3/shots/low/fog-edge.png`, the new picture) — Sees: a fog body standing free on an empty lot from
  4 m off its corner: a soft grey bank whose sides and top thin into the air, houses behind seen through its thin
  parts, no cell steps, no cards. Wrong: its edge reads very soft (more a cloud than a bank). Sure: high. Against the
  previous pack: new id: holds. (The first take stood the body on a lot with a house in it, x −40 m; moved to x −62.)
- **L62 second angle** (`pics3/shots/low/fog-edge-b.png`) — Sees: the same body from 6 m off its south side and 4 m
  up: its top fading into the air, the grass through its near edge, no steps. Wrong: nothing. Sure: high. Against the
  previous pack: new id: holds.
- **Patchy body** (`pics2/shots/low/fog-patchy.png`, `fog-patchy-b.png`; patchiness 0.8, 4 m patches) — Sees: a soft
  bank on the empty lot, a little uneven in thickness from above, its sides thinning into the air. Wrong: the patches
  read weakly (the body looks mostly even from 17 m). Sure: medium. Against the previous pack: new id: wrong (patches
  faint).
- **E8** (`pics5/pack/E08-world-fill.png`) — Sees: the Fill rail on the yard; the fog brush's blob in the near hollow
  a soft grey cloud; the far hollow's fill a thinner grey; the leak's red ring and the status line as before. Wrong:
  nothing. Sure: high. Against the previous pack: changed, better (the blob's bright square cards and stepped outline,
  D841, are gone).
- **E8 density overlay** (`pics5/pack.raw/screen-world-fill-density.png`) — Sees: both fogs drawn in the ramp's
  colours, the blob pink to blue at its rim, the far fill yellow to blue. Wrong: the overlay's outline shows small
  steps a texel wide. Sure: high. Against the previous pack: new id: holds (no density take in the pack).
- **E10** (`pics5/pack/E10-fog-body.png`) — Sees: the body laid by the drag, its mist grey in the dug hollow, the
  Inspector's fog body section. Wrong: the mist lying on the grass round the hollow (the box's top metre, inside its
  1.5 m fade) is not seen at all; the hull drew it as a pale slab before. Sure: medium. Against the previous pack:
  changed, expected (the hull's slab was D841's look; a body this thin over the ground reads as nothing; the take ran
  alone, `--only E8,E10`, so the yard lacks the earlier screens' hill, grass and kit assets).
- **Medium** (one shafts take): not taken. The run's medium way (`low@low;medium@medium`, fog-inside) lost its browser
  and then the backend's connection after the low takes; its clean-up could not run (below). Shafts are proven by
  unit only (`fog-march.test.ts`); **motion unverified**.

**The staging clean-up.** That cut run left the bench fog, five lamps, two props and the subject in staging's
`voxel-slice`. Taken out by commands (`fix/fix.ts`): the fog drained by the flood's own walk, the hollow's three ground
layers added back into the open cells only (`fill`, mode `add`, by layer: 1,639 + 2,733 + 778 = the dig's 5,150
cells), the objects and the mist material deleted, the far cache read. `fix/diff.ts` compared the world's cells over
x −60 … −14, y −14 … 6, z −20 … 24 with the world as generated (`farWorldChunks`): **0 cells differ**.

**Measured** (headroom, low, WebGPU, 1280 × 720, 30 Hz cap, `--copies none --scales none`, 6 G scope, 01:54–02:14
UTC, load 8–17, the host shared): A `--fog` 1: no reading (the ballast unit negative); A 2: the routine's resolution
9.1 ms (`fog` 12.8, `post` 20.2: the shared GPU), no reading; C `--fog-inside` 1: `fog` **below resolution** (median
0.58, spread 1.22); D (inside, `&voxelGas=off`) 1: no reading; B (outside, `&voxelGas=off`) **failed 3 runs of 3**:
"no GPU frame times arrived" at the first ballast, its no-load window with 10–12 stalls against none in A, C and D
(not explained; noted for after). A third round not run (time; every reading so far inside the host's noise).
`run.mjs fog-march` at low's row (64 × 64 × 32 window, 32 steps, half a side, a shade read a step; 02:14 UTC, load
14): control 0.89 ms (spread 8.79): bank over a quarter 0.42 (7.83), whole view 1.84 (4.95), both below resolution.
**No change measured**; the march's cost in Play is not resolved on this host (51.0 d's stand-alone bound stands:
about 0.3–0.5 ms for a half-resolution march over the whole view). Medium not measured.

**Checks.** At a893e56e (agent 1): generators unchanged; `npm run build`, `npm run lint` green; the slow-list files
the change reaches (typecheck, check-size, light-volume glow and reference: 71 tests) green; `tools/gate.sh check`
GREEN 527 s (build 35 s, 1,064 unit files, boot 5/5; load mean 19.9, peak 32.5).
After the bench and docs (agent 2): generators unchanged; `npm run build`, `npm run lint` green; `node
tools/check-docs.mjs` OK; `tools/gate.sh check` **GREEN** (detached, at 35587655 with this commit's changes
uncommitted: build 41 s, lint cached, 1,064 unit files passed / 4 skipped, boot 5/5; 588 s, memory peak 10.9 GB,
load mean 27.4, peak 39.4: over the 5 minutes by the host's load).

**Fixes** (a second agent, 2026-12-08; work folder `~/.cache/thirdlight-phase51/work/51.4fix/`). **F6's fill rule
corrected** as the reviewer's verdict writes it (`formats-51.1.md`, "F6's rule CORRECTED"; `fog/body.ts`
`fogPatchWeight`): a column's 2D noise at its middle, the smoothstep remap, w 0 below p and 1 above p + min(p, 0.25),
w 0 no gas at any height, else the top lowered to T = minY + h × (0.4 + 0.6 w), the fade measured to T, each cell
round(density × fade × w); p 0 is the even fill byte for byte (its test kept). The noise is `valueNoise01` on the
engine's `FOG_PATCH_SEED` (the verdict's third argument read as "2D", the seed kept). Tests (`body.test.ts`): the
cleared share of a 64 × 64 m body at 4 m patches **0.317 / 0.592 / 0.914 at p 0.3 / 0.6 / 0.9** (bound: within
0.06), a cleared column empty at every height, thin columns' tops lower and no denser than round(density × w), each
cell against the rule written out, two bodies side by side equal to one, chunk order; `fog-march.test.ts`'s patchy
case at p 0.6 (a cleared column passes clear); the HTTP command test (`voxel-fog.test.ts`) writes the new rule out. Manual (`fog.md` "Patches", the generated reference) and the
Inspector hint say a body shows patches only when several patches wide, and patches under 2 m blur at low's 1 m
texels. **E10's lost mist** had none of the suspected causes: the window held it (eye 7.1 m up, window −14 … 18 m),
the bytes were right (a CPU chain from the real derive and window gave 18–25 % over the grass) and nothing was below
an 8-bit step, the 1 % stop or the edge fade. The density overlay showed the march found no gas over the grass:
the body's top metre lies in the chunks over the ground, which were all air before and drawn empty (the page keeps
no draw for such a chunk), and a gas-only change there went as a `gas` entry to a draw that did not exist and was
dropped (`chunk-batch.ts`). Phase 50's take drew it because its yard had the earlier screens' kit and grass in those
chunks; 51.4's ran `--only E8,E10`. Fixed: the batcher keeps the chunks it drew empty (`bare`) and sends a part
arriving there as a whole draw (test `voxel-gas-draw.test.ts`, real derive and batcher: gas written into an air
chunk by a gas-only change reaches the window). The suspected window fault is real too, for an eye over about 16 m
above a bank (an editor camera, a cliff): its height now follows the eye only within the gas chunks' span under its
square, a step past it each way (`fog-density-window.ts` `heightFor`; no texel added; test: a bank 2–3.5 m up held
at every tier for eyes 3, 25, 28 and the window's height + 12 m up; it failed at low with the eye 25 m up, floor
8 m); `fog-window.test.ts`'s move case now reads the window's own move (its vertical step no longer moves a window
whose bank fits its height). The page diagnostic now tells the window's corner, the eye it was placed from, the gas bounds and the chunks
it knows; the fog-body screen keeps a density take beside its picture.

**Fixes' pictures** (opened; against the 51.4 pack and phase 50's):

- **E10** (`51.4fix/pe10f/pack/E10-fog-body.png`) — Sees: a faint, soft mist sheet over the grass filling the box
  round the hollow, its rim fading, the hollow greyer. Wrong: the sheet is faint (the box's top metre holds 5 and 2
  of 15 under its 1.5 m fade; the march draws it at its depth, about a fifth, where the hull drew a pale slab to the
  ground behind). Sure: high. Against 51.4's: fixed (the mist over the grass is back); against phase 50's: changed,
  expected (soft and thin, no box faces). Its density take (`pack.raw/screen-fog-body-density.png`) shows the whole
  box, the hollow densest; 51.4's showed the hollow only.
- **E8** (`pe10f/pack/E08-world-fill.png`) — Sees: the brush's blob in the near hollow now also stands as a soft cloud
  over the ground beside it. Wrong: nothing. Sure: high. Against 51.4's: changed, better (the same fault hid its part
  over the ground).
- **Patchy body** (`pp1/shots/low/fog-patchy.png`, `fog-patchy-b.png`; the bench body now 32 × 18 m over two empty
  lots, p 0.6, 4 m patches; low) — Sees: separate low soft banks with clear grass lanes between them, from the
  south-east corner 5 m up along its length and from 28 m south 14 m up. Wrong: the banks are small and soft (4 m
  patches at 1 m texels), and the south take's right side is cut by a house roof. Sure: high. Against 51.4's: fixed
  (no longer an even bank).
- **L23** (`pp2/shots/low/fog-bank.png`) — Sees and against 51.4's: the same picture (nothing moved).

Staging: each run's bench fog undone by its own steps; after both, the world's cells over x −180 … −14, y −14 … 14,
z −24 … 30 (cells) equal the generated world (0 differ, `51.4fix/fix/diff.ts`) and the scene holds its 5 objects.

Fixes' checks: generators unchanged but the fog body's reference row; `npm run build`, `npm run lint` green; `node
tools/check-docs.mjs` OK; the touched files' own tests green (body, chunk batch, gas window, gas draw, march, bench
fog, the HTTP fog test). `tools/gate.sh check` **RED** (488 s; build 44 s, 1,063 of 1,064 unit files, boot 5/5; load
mean 19.5, peak 33.5): `fog-window.test.ts` asserted the window rising with the eye over a bank that fits it; the
test reads the window's own move now; `check --failed` **GREEN** (50 s).

### 51.5

Commits c054a51f (the field, its reference and tests, the march's read, the flag, the measurement, E31), dbf434e6
(Play's wake debugging, the flag forwarded to Play, the field's state in diagnostics), a32b950f (the drift by whole
cells: the wake's fix), the docs commit after them. Work folder `~/.cache/thirdlight-phase51/work/51.5/`
(`progress.txt`; `pw1`–`pw7`, `pwA`–`pwK`: the takes and experiments with their logs; `runs/`: the measurements).

**Built.** `three-adapter/src/fog-presence.ts`: `FogPresence`, held by the march (`FogMarch.presence`), on a
`CameraWindow` of the interaction field's texels (256² × 0.25 m) with one pair of `WindowTargets` (rgba16float:
the share cleared, × the band's feet, × its top, × the regrow rate; heights relative to a base at the eye's whole
metre). Each frame after the interaction field's pass (`MaterialLibrary.fluidFrame`, renamed from `rippleFrame`)
one compute pass: each texel read upstream by whole cells (the window's move less the wind's drift), filled back at
its rate, cleared again where the interaction field presses (press × the mover's share of 1 m/s), taking the
mover's band and the rate of the gas its band crosses (the density window's slot at three heights, its material's
`regrowSeconds` in `gasLight`'s fourth value; 0 for a gas not interactive). The march multiplies an interactive
gas's density by 1 − the field's thinning (`presenceThinSteps`) once the field has run (stage key `/presence`).
Nothing is made before a drawn window holds an interactive gas and something presses; the pass stops the window's
longest regrow after the last press. The arithmetic once over `ScalarOps` (`presenceCarveSteps`,
`presenceStepSteps`, `presenceThinSteps`, `presenceBandReads`), the drift in `PresenceDrift`; a CPU reference
(`fog-presence-reference.ts`). Tier row `interactive` (low off, medium and high on), `?fogInteractive=on|off`
(the editor forwards it to Play), memory `fogPresence` (1 MiB; 0 at low), GPU pass hide `fog presence field`,
`tl_diagnostics` `renderer.interaction.fogPresence`, the Play hook `__tlVoxelPlay.interaction()`.

**The missing wake** (agent 1 handed it off: the pass ran in Play, forcing the field cleared everywhere cleared all
fog, yet no lane showed). A temporary GPU readback of the field in Play (`pwK`, reverted) showed the state
**persisted** (texels over 5 % cleared grew 15 → 89 along the walk) but those over half cleared stayed about 10,
round the walker only. The cause: the drift moved the state by a **fraction of a texel each frame through a
bilinear read** (the mover's drag, 0.3 of the stamp's velocity, which in Play alternates 3–6 m/s and 0.06 m/s
between frames, plus the wind's share): numerical diffusion smeared a lane two or three texels wide to under half
cleared within a few metres. The CPU reference did the same (a lane 0.35 cleared where 0.77 was due). Fixed: the
drift is by whole cells only (the wind's share carried over frames until it makes a cell, added to the window's
move; the pass reads one texel upstream, `scrolledSource`), and the mover's drag is dropped. New test: a walker of a
person's size crossing 8 m at 2 m/s through a 30 s fog in the default breeze leaves a lane that holds along its
whole length, cleared ≥ 1 − (time since it passed) / regrow − 0.1 (failed before the fix: 0.40 < 0.76).

**Texture units** (`voxel-texture-units.test.ts`): the march reading the field **0 / 6** at medium and high (one
more than without), 0 / 4 at low with the flag. The pass's WGSL: one store, two filtered reads of the interaction
field, four loads (one upstream, three of the density window).

**Tests.** `three-adapter/src/fog-presence.test.ts` (4): made and run only once a drawn window holds an interactive
gas and something presses, then a pass a frame until the regrow is over; hidden by the GPU measurement's fog
category; one compute program (its reads counted); the page flag. `tests/fog-presence.test.ts` (7): the pass's TSL
equals the reference in doubles and 32 bits on a crossed field; a pocket closes over the regrow time; a walker
standing still clears none; one on another storey leaves the fog under it; a gas not interactive is never cleared,
nor thinned by the march; a pocket drifts downstream with the wind (within a cell of its travel); the lane in a
breeze (above).

**Pictures** (low with `&fogInteractive=on`, WebGPU, 1280 × 720, staging's town; `run.mjs pictures --only E31`,
`pw7`; all opened; load 9–13). Against phase 50's pack (`gate-phase-20261207-081117`): E31 is a new id.

- **E31 before** (`pw7.raw/screen-fog-wake-before.png`) — Sees: the walker (a red box) at the bench bank's corner,
  the bank a soft grey mass beyond it, houses behind. Wrong: nothing. Sure: high. Against the previous pack: new id:
  holds.
- **E31 behind** (`pw7/E31-fog-wake.png`, `pw7.raw/screen-fog-wake.png`) — Sees: after a 4 s walk (7.8 m) the walker
  in the bank from behind and above; a darker, greener lane runs from the bottom of the view to the walker's feet
  where the grass shows through the fog. Wrong: the lane reads faintly (the bank is 4 m deep and the walker clears
  only its own 1.8 m, so fog above its head stays over the lane). Sure: medium. Against the previous pack: new id:
  holds.
- **E31 above** (`pw7.raw/screen-fog-wake-above.png`) — Sees: from 60° over the path, a clear green lane through the
  bank from the bottom of the view to the walker, about its width, edges soft. Wrong: nothing. Sure: high. Against
  the previous pack: new id: holds. (The second Play kept the first's field, 727 passes before its walk; the first
  lane, on the same path about 40 s before with a 30 s regrow, had filled back.)

The lane filling back, its drift and the walker parting the fog as it goes: **motion unverified** (the owner's,
walking through it).

**Measured** (agent 1; `run.mjs fog-march --presence --window 64x32x64`, low's render 853 × 480, 30 Hz cap, load
4–5; `runs/p1.json`, `p2.json`): the presence pass over 256² every texel cleared, with its copy, **0.36 / 0.36 ms**
(spread 0.04 / 0.07; control 0.01 / 0.14 spread): above resolution; with an interaction-like pass of 1 stamp 0.45 /
below, of 8 stamps 0.30 / 0.39; the march's 32 steps over the whole view at half a side 0.24 / 0.26 ms, with the
field read a step 0.46 / 0.36. **Low stays off** (§7). Measured with the first build's filtered drift (four loads a
texel); the fix's pass reads one: not measured again. In Play the routine cannot resolve under a millisecond on
this host (51.0, 51.4). Medium and high not measured: unverified on target hardware.

**Checks.** Generators run (no change); `npm run build` (after the STATUS row was cut to 400), `npm run lint` green;
`node tools/check-docs.mjs` OK; the slow-list files the change reaches (typecheck, check-size: 48 tests) green.
`tools/gate.sh check` at 618aef62 **RED** (512 s; build 33 s, lint cached, 1,063 of 1,066 unit files, boot 5/5; load
mean 15.7, peak 21.0): the lane test timed out at 30 s in the shared pool (135 reference steps of every texel; now
23 steps of 0.2 s, 3 s alone, still failing on the old code); the hide test read the page's shared registry, where
another file's march still held a presence hide (it now counts its own going); `manual-links` found
`vertex-paint.md`'s two links to anchors the item's generated limits moved to `limits-project-model-3.md` (fixed).
`check --failed` **GREEN** (88 s; the 3 files; load mean 16.7).

### 51.6

Commits 3d3b0522 (the gas channel's data), 328d3517 (export test, format 5 in the far tests, the editor's range
source), 8acea7c6 (the far fog draw), 376b1bdb (bench bank, cameras, format spec §3.11, format versions, design
page), 30bc4b17 (the draw made soft, the bench bank soft), the docs commit after them. Work folder
`~/.cache/thirdlight-phase51/work/51.6/` (`progress.txt`; `pics1`–`pics4-nopatch` the takes with their logs;
`measure.log`).

**Built.** `@thirdlight/voxel` `far-gas.ts` (the channel: a 2 m column's run, bottom and top in eighths of the
node's cell, mean density, gas; its blob) and `far-gas-build.ts` (built from level-0 cells with the nodes, coarser
levels from the finer, `farGasBoxes`: a channel's columns merged into boxes). Far cache **format 5** (F2): the
manifest's `gas` record, `G<level>/` region files; a format-4 cache reads as 5 with no gas channel and is stale
(built again once). A gas-only edit (a fog stroke, a fog body written, their undo) gathers its chunks as gas-only in
the far follow and rebuilds only the gas channels of their node columns (`voxel-far-gas-build.ts`
`rebuildFarGas`): no node, no brick. The far field reads the channel into its brick jobs (`FarNodeDraw.gas`); the
shipped world, the editor's served and range sources and the export carry `G` files. Three-adapter
`voxel-far-gas.ts` (`FarGasView`, in `FarMediaViews` beside the far water): each node's boxes drawn in groups of 8 ×
8 node columns, its own program, from the density window's edge out (the window's span taken off). **The soft
shape** (the look's fix): a box's sides blend toward the columns past them (to their mean where gas goes on, at
whatever level is drawn there, to none where they are empty) over 3 columns, its top thins over the upper 0.6 of
its run with the run's amount kept, and the density is gathered in 8 steps along the ray's span; lit by the shared
fog term an optical metre in, the sun's part dimmed by the fog above that point toward the sun (`fog-light.ts`
`FogLightTerms.toSun`). Diagnostics `far.fog`; texture units (`voxel-texture-units.test.ts`): far fog **0 / 4**
(medium, high), **0 / 2** (low); the far shade unchanged.

**The look** (the owner's complaint: the first take, `pics1`, drew the 300 m bank as an opaque, flat, uniformly
grey slab with hard straight edges). Attempt 1 (`pics2`): the rim soft, but the top a translucent plate ruled by
lighter lines with darker panels between: the sun's dimming took the way out through a box's side, and box sides
are mostly seams. Attempt 2 (`pics3`): the dimming through the top only, the light an optical metre in, and the
bench bank made a soft one (it was a 220 × 140 × 11 m box with a 2 m fade: a hard box; now 18 m, fade 14 m, 30 %
clear in 24 m patches). A diagnostic take with the bank unpatched (`pics4-nopatch`) shows the soft rim and a plain
translucent top: the patches are what make it read as a bank.

**Pictures** (light-shots low, WebGPU, 1280 × 720, staging's town, one placement of the far bank, all undone;
`pics3`, all opened; load 5–10). Against phase 50's pack (`gate-phase-20261207-081117`): L64–L66 are new ids.

- **L64 fog-far-300** (`pics3/fog-far-300.png`) — Sees: south of the town, the bank as soft pale lumps on the
  meadow, their rims thinning into the grass, the ground showing through its clear patches, tops brighter than
  their lower parts. Wrong: some lumps still read as rounded rectangles (the runs' boxes are rectangles of 2 m+
  columns; the shape blends only 3 columns at a side), a few with flat tops and a straight lower edge. Sure:
  medium. Against the previous pack: new id: holds.
- **L64 second angle fog-far-300-b** (`pics3/fog-far-300-b.png`) — Sees: from the south-west over the road, a soft
  cloud-like bank beside the town, edges feathered, the road showing through a thin gap, its tops lighter and its
  underside greyer. Wrong: nothing. Sure: high. Against the previous pack: new id: holds.
- **L65 fog-far-2km** (`pics3/fog-far-2km.png`) and **fog-far-2km-b** (`pics3/fog-far-2km-b.png`) — Sees: the bank
  still there beside the town from both angles, not vanished. Wrong: at 2 km it is a small pale patch (about 40 × 15
  pixels) with straight edges, a slab more than a bank: the coarse levels join the patches and their 3-column blend
  is a few pixels (D1202). Sure: medium. Against the previous pack: new id: wrong.
- **L66 fog-handover** (`pics3/fog-handover.png`) — Sees: the bank across the view from its east end, soft-topped;
  a vertical step in its middle, a lower, darker part left of a taller, lighter one. The same camera with the bank
  unpatched (`pics4-nopatch/fog-handover.png`) shows one continuous soft bank, no seam, gap or band where the march
  hands over: the step is a patch's edge, not the hand-over. Wrong: that patch edge reads as a straight vertical
  step. Sure: medium (the window's edge is not marked in the picture). Against the previous pack: new id: holds.

**Measured** (staging's 8 km town, one run, load 5–10; `measure.log`). The bench bank placed (220 × 140 m,
0.0308 km²): the gas channel **11,238 bytes** over levels 2–8 (level 2 6,386; 3 2,386; 4 1,120; 5 513; 6 350; 7
257; 8 226), **365 KB a km² of bank** (level 2 alone 207 KB). A **gas-only edit's rebuild**: **1,711 ms** (the body
placed) and **1,457 ms** (its undo), 106 chunks changed, 21,504 chunks read for the tops of their node columns up to
level 8, no node or brick built. The whole cache built again once to format 5: 38 min 58 s (10G unit, load 9–20).
No frame cost measured (the far fog's boxes draw only where a far node holds gas); medium and high unverified on
target hardware.

**Staging** after the takes and the measurement (four placements of the far bank, each undone, the hollow and its
fill undone with them): the scene holds its 5 objects, none the bench's; the bank's ground (x −112 … 112 m, y −3 …
18 m, z −302 … −158 m) matches the world as generated in five narrow boxes read cell by cell (its middle row and its
four rims, 4–8 cells deep): **0 cells differ** (the whole box read was over 500 s and was stopped).

**Tests.** `voxel/src/far-gas-build.test.ts` (4), `workspace/src/voxel-far-gas.test.ts` (3: format 5 from level-0
cells, format 4 stale, a gas-only edit's counts and its G files equal a full build's), `three-adapter/src/
voxel-far-gas.test.ts` (4: the hand-over's CPU twin, no gap and no double for rays out of the window in every
direction; a box once a ray; a node's boxes; **the soft bank**: two nodes side by side, the opacity of rays straight
down rising from the rim inward, the rim under a tenth of the middle, equal either side of the nodes' seam, depth
level through it falling toward the top with the column's amount kept, the faces shaped again when the neighbour
comes and goes, the sun's way through the top), texture units, the export test's G files.

**Checks.** Generators run (no change); `npm run build`, `npm run lint` green; `node tools/check-docs.mjs` OK; the
slow-list files the item reaches run once first (agent 1: `voxel-fluid-formats`, `far-world`, `far-liquid-channel`,
`voxel-far-fine`; after the soft draw: `typecheck`, `check-size`, 48 tests) green. `tools/gate.sh check` at 30bc4b17
with the docs uncommitted **GREEN** (437 s; build 28 s, lint cached, 1,069 unit files passed and 4 skipped, boot 5/5;
memory peak 10.7 GB; load mean 13.4, peak 18.2).

### 51 close

**Review** (a fresh agent that built none of 51, read only, 3827208a..0add1ac9; its page
`~/.cache/thirdlight-phase51/work/51-close/review.md`). What was done to each finding:

- MUST 1, D1200 (structure grids' gas not drawn): **left open, an owner question.** A structure grid is placed by a
  yaw of any angle and a position in metres (`GridFrame`), so its cells do not fall on the window's texels: filling
  the window from it is a resample, not a small fix. For the owner's page: *Fog painted inside a house's or a ship's
  own grid is not drawn at the moment. Fog bodies, the fog brush on the world and world fog all draw as before.*
- MUST 2 (far gas rebuilt on every solid edit, columns read whole): **fixed.** The gas part reads only its unit's own
  cells (its hull quads, drawn by nothing since the march, dropped: derived version 43), so `changeFeeds` feeds it only
  where a side of the change is gas; the far follow passes only chunks whose change fed gas to the gas rebuild (a
  structure's move and the sea's change none; chunks gathered during a full build all, as before), and the rebuild
  skips a chunk column once each of its cell columns found its highest run closed below (`FarGasTops.closed`; a column
  with no gas is still read to the bottom). Tests over real files: a dig away from the bank builds no gas channel and
  writes no G file; rock set into the bank builds its node column and the G files equal a full build's.
- SHOULD 1 (march parity with its reference): **not done.** `tests/support/tsl-cpu.ts` evaluates expressions only;
  the march is a loop with breaks, variables and texture loads, and a single-source loop would rebuild the shader
  (pictures again). Left for after (one line in the roadmap's list at the phase's close).
- SHOULD 2 (window slots never freed): **fixed.** When the byte's slots are all given, the slots of gases no known
  chunk holds are freed and the known chunks read again; the march's slot loops skip holes. Test: 300 gases met one
  after another each drawn as itself, no overflow (it failed at gas 254 before); 256 held at once still overflow.
- SHOULD 3 (`windowTex` on a disposed texture): **fixed**, the blank texture once no window is drawn; test.
- SHOULD 4 (dead data): **fixed.** Hull quads gone (above); a gas's light (`lit`, `glow`, noise, regrow) kept in a CPU
  array beside the material table (only `tableEntry` read it), the table's last block dropped (64 KiB of GPU table).
- SHOULD 5: the 2026-12-08 row in owner-decisions.md (F6's corrected fill rule, 51.7 cut).
- SHOULD 6: `FAR_CHANNEL_HEIGHT_MAX` defined once (voxel `far-liquid.ts`), both channel builds import it.
- NOTEs: the chunk view's class doc moved back over its class; "F6" references out of test titles, comments and the
  bench cameras. Not changed: `FogPresence.rest()` keeps its targets (freeing them needs the march's program rebuilt
  without the field: not a one-line fix); the far fog groups rebuilt on any table upload; one window a page; the far
  gas encoder's 255 gases a node (approved format); fog volumes' runtime overlay untested; D1202 open.

**Needs the owner's eyes** (from the review): the wake (E31) in motion; shafts at medium and high under a moving sun;
all fog now lit (greyer by day, near black at night, no env-map ambient, no lamps); the near and far hand-over while
moving, and the 2 km bank; patchy bodies (straight patch edges in L66); fog in structure grids (D1200).

**Checks.** Generators run (no change); `npm run build`, `npm run lint` green; `node tools/check-docs.mjs` OK.
Slow-list files reached run once first: `liquid` (14), `liquid-derive` (10), `far-world` (9, 231 s) green.
`tools/gate.sh check` at 6c3bcace **RED** (502 s; build 48 s, lint cached, 1,068 unit files passed, 2 failed, boot
5/5; load mean 19.4, peak 27.9): `role-traits.test.ts` and `voxel-world.test.ts` still expected a geometry change
with no gas to feed the gas part (the old rule); their oracle and expectations moved to the new rule (every part
but gas). `check --failed` GREEN (62 s, the two files alone).


**After the phase run** (phase run GREEN at 29fdf0e8; its read found three things against 50's pack). Diagnostic takes
in `~/.cache/thirdlight-phase51/work/51-after/` (the pack left as taken; bench switches only, the bench's placings
undone each run, staging's scene and the hollow's cells checked equal to before and to the generated world).

- **L23 paler all over (+16 levels off the bank, L12 +3): the camera's auto-exposure, not fog.** Staging's Perf far
  camera has `autoExposure` on (the bench's `--auto-exposure` only forces it on; the read took it as off). With voxel
  gas off the frame is still +14 against 50's, and hiding the far field darkens the near ground by 34: the meter.
  With the exposure held fixed for a run (the camera's flag set off by a temporary bench edit, set back, not
  committed) gas on and gas off differ only in the bank's rows (0.0 elsewhere, both angles and L12): the march and
  the far fog add nothing where no gas is. 50's bank was a bright white slab; 51's lit bank is grey, the frame meters
  darker and the exposure rises. No code change, no row; whether the lit bank should be brighter by day is the
  owner's look (all fog now lit).
  - L23, exposure fixed (`d2/shots/a/fog-bank.png`, beside `d2/shots/b/fog-bank.png` gas off) — Sees: the bank a
    soft grey pool in the hollow, its far rim's wall faint through it; houses, grass and sky as with gas off. Wrong:
    nothing. Against the previous pack: darker overall than 50's (fixed exposure, not the adapted one); off the bank
    identical to gas off.
  - L23 second angle (`d3/shots/a/fog-bank-b.png`) — Sees: the bank across the hollow, grey, smooth, the houses
    behind. Wrong: nothing. Against: off the bank identical to gas off (`d3/shots/b/`).
  - L12 (`d2/shots/a/house-above.png`) — Sees: the roof from 18 m, the pool at the left grey with a darker rim at its
    upper left. Wrong: nothing. Against 50's: the pool greyer and soft-edged (no sawtooth), the rest the same.
- **E11's Plants edit took a bush: not caused by 51; D1203 (L).** The Pick takes the plant whose foot stands nearest
  the hit point (2.5 m), not the plant whose cells were hit: the pack's press landed on tree `1:0,2`'s trunk and the
  bush `2:1,4` 1.1 m off stood nearer (50's own drag moved a bush by the same rule). Which pixel the bench presses
  varies with how fast the hover pick answers: the pack skipped the crown rows. Retaken alone (`e11/`, hover cells
  logged by a temporary edit, removed): it pressed the crown as 50 did and erased the aimed tree; its drag then took
  no plant and the view moved (`e11.raw/screen-large-plants-edited.png`). The bench's aim stays as it is.
- **E20's background from under the ground: not caused by 51; D1204 (L).** The editor's camera is the same in 50's and
  51's takes (gizmo and camera marker at the same pixels); the screen shoots 0.8 s after the preview without waiting
  for the Scene view, so it shows what has streamed: 50 the near ring, 51 far terrain round an undrawn patch at the
  camera, a retake alone (`e20/E20-heightmap-dialog.png`, opened) nothing drawn yet. Whether the far field leaves a
  hole round the eye while the near ring arrives is the row's question.

No code changed: no check run; `node tools/check-docs.mjs` OK.
