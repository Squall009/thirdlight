# Fix batch 4: sea to the horizon, far water depth, pad keyboard, tall-ring collision (owner, 2026-12-12)

From `docs/briefs/gap-triage-2026-12-12.md`. Runs after fix batch 3 is merged. Lean run
(`docs/briefs/lean-agent-brief.md`): each fix with its unit tests, one `tools/gate.sh check` before the merge, merge,
deploy. These are week-sized: each row starts with a short design note in this file's calls (what it sits on, from
`docs/architecture/voxel-engine.md` §6), format questions to the independent reviewer. Each row: state, one line,
commit.

| # | Fix | From | State |
|---|---|---|---|
| W2 | A world-level sea drawn to the horizon past the region files: the world's sea level and fluid drawn as one far plane beyond the last region (and in gaps no region covers), meeting the far liquid without a seam; it reads no region file | TOP W2 | done — `FarSeaView` lays gap rects + 4 quads to the far reach through `farLiquidGeometry` (one program, deep), sea rects snapped at draw time; via `FarNodeSource.sea` → `FarDrawWire.sea`; look unverified (no browser), f178ee8b5 |
| W4 | Far water tinted by depth: each far liquid rect keeps a bed height (far cache, add-only, rebuilt once), and far water blends the fluid's shallow to deep colour by it, as near water does | TOP W4; Temporal G51 depth bands | done — liquid channel v2 depth byte (0.25 m, parent mean), rects 8 fields with packed corner depths, shallow→deep blend in the far shader; look unverified (no browser), 9185806ce |
| U1 | An on-screen keyboard for pads in UI `input` fields: opens on focus from a pad, moves by stick or d-pad, glyphs from the last-used device; a password field keeps N14's guarantees (its keys never in recordings, logs or diagnostics) | TOP U1 | done — `ui-osk.ts` pad keyboard (`keyboard: auto/off`), typing pad held out of frames (browser + relay), virtual-pad password test clean; browser look unverified, 21f49d961 |
| G41 | Under a tall far ring, the coarse floor hands over to fine collision without a drop: a body standing on coarse collision stays up while the fine chunk arrives, at 150 m/s too | Temporal G41 | done — rows asked: floor band + feet (4 m under, reach over), not the camera's; stranded section in them blocks; set-down by ray at hand-over; mean corners ≤ 2 m; red first; largest hand-over 1.6 m (set-down test), 0.04 m at 150 m/s; in-game unverified, 7972bbb37 |
| A1 | Answers in `docs/requests/top-reborn-client-<date>.md` (W2, W4, U1) and `temporal-<date>.md` (G41, G51's depth part) | — | done — W2, W4, U1 in `top-reborn-client-2026-12-12.md`; G41, G51 depth in `temporal-2026-12-12.md` |

Not in the batch (listed so they are not lost; noted for after in the roadmap): G37 the km-wide cloud deck, effects
spawned on the voxel surface, reverb and default fluid sounds, the rest of G51 (rims in 0.5 m cells, a river inside a
lake's reach becoming lake).

Internal calls:
- W2: past the last region the sea is flat at the world's sea level (no waves far out beyond what the far liquid
  draws today), fogged by the far fog; a world with no sea level draws nothing new.
- W4: the depth is the far rect's liquid top minus its bed, taken when the far cache is built; one far cache
  rebuild on the first open, as format steps do.
- W4 (builder): `FAR_LIQUID_RECT_FIELDS` = 8 packs the four corner depth bytes two to a u16 (`farLiquidRectDepths`
  reads them); the bed is the highest far-body cell seen under a liquid top, so chunks may come in any order; the
  lowest-level column also takes the mean over its cell columns of its liquid; 255 is drawn as 63.75 m (deep); the
  worker test lives in `tests/integration/` (backend may not import voxel), `createFarCacheJobs` exported from
  `@thirdlight/backend/testing`.
- W2 (builder): the sea reaches the page as `FarDrawWire.sea` (`farSeaWire`: the mask's box and gap rectangles, sent
  with the far change that finds the far source's `sea()` changed; null when it goes); gaps are region columns inside
  the mask's box holding no world-grid region file (a structure grid's far nodes over a gap are not subtracted); the
  four outer quads use the coarsest level whose cell divides the box's corners, out to `FAR_DEPTH_MAX_M` (cut to fit
  a u16 rect field); the sea's groups are the far water's own (`FarLiquidView.setSea`), not counted as far nodes.
- U1: the keyboard is the engine's (no game UI needed), styled from the UI theme; a game may turn it off per field.
- U1 (builder): grid 1–0 / qwerty / asdf…- / zxcv…,._ plus Shift, Space, Delete, Done; shift toggles; opens on confirm
  over a focused input when the last device is a pad; drawn in the field's document root, styled by styles named
  `keyboard`/`keyboardKey`, hints use the generic pad glyphs (not project glyph images); X/Y are new optional menu
  edges `west`/`north` (`UiSample`, `UiEdges`, virtual pad, `RELAY_UI_EDGES`); the virtual pad's actions ride apart as
  `RelayTestFrame.padActions` so the relay can hold them (`relay.hold` message in worker mode: up to a frame late).
- G41 (builder): red first without the fix (the 16 m ring, camera 10 m up: 4 floors, 0 handed over). Rows asked
  reach 4 m (`COLUMN_GROUND_DEPTH_CELLS`, = `FLOOR_LIFT_M`) under the band or feet, not a whole chunk: a chunk's
  under that is the load ring's floor, whose lowest sections are always stranded, so a chunk below never settled.
  A stranded section counts only in the heights a body stands or walks in (band/feet less 4 m to its top), not
  over it (a body was held for good under an unknown ceiling); asked for no height (`collisionReadyAt(x, z)`), it
  stands as the world's edge as before. A column keeps its floor's band after the hand-over (else it asks no rows
  and takes a floor back every step). Sections wait only on chunks the read list holds (else they waited for good).

## Design notes

**W2, the sea past the regions.** Sits on §6 row 3: the far water's draw (`FarLiquidView`'s material: the fluid's
look, `far-depth.ts`, scene fog, hidden where level 0 draws) and the world's sea mask `sea.bin` beside the far cache
(already built and shipped). No new channel, window or fill. Code: a `FarSeaView` beside `FarLiquidView` in
`FarMediaViews` (three-adapter `voxel-far-sea.ts`, `voxel-far-mesh.ts`), drawing flat quads at the sea's level in its
fluid's look: (a) four quads from the mask's box out to the far plane's reach, placed again on a re-base; (b) the
region columns no region file covers (`regionFilesColumns`) whose mask bits are sea, merged into rectangles. The sea
spec (`voxelWorld.sea`, which `VoxelWorldOpenOptions.sea` already carries) is handed to the far view too. Seam: a far
liquid rect of the sea's material within one height step of the level is drawn at the level exactly
(`farLiquidGeometry`), so a coarse node's quantized sea (up to 4 m steps at level 6) meets the plane flush. No stored
change. Tests (~6, vitest): quad sets for a mask with gaps (area equals the gap sea columns, none over a region
column), no sea draws nothing, the seam snap; one far build in a real worker of a one-island world on disk (only the
island's region files, the plane's quads read from its cache and mask).
Questions for the reviewer: does the sea need any new stored field, or is the level, fluid and `sea.bin` enough (my
answer: enough)? Past the mask's box, is no cell composed for swimmers and `ctx.water` acceptable for this row?

**W4, far water by depth.** Sits on §6 row 3's liquid channel (`Q<level>/`, built with the nodes and alone after a
liquid-only change); no new channel. Code: `@thirdlight/voxel` `far-liquid.ts` (channel blob), `far-liquid-build.ts`
(`FarLiquidTops` reads on down past a liquid top to the first far-body cell, the bed, capped at 255 steps; `complete()`
waits for beds; `farLiquidParent` carries the depth of the column it takes, mean on ties), `stream-handlers.ts`,
three-adapter `voxel-far-liquid.ts` (a depth attribute; the look gains the fluid's shallow colour and absorption;
colour = mix(shallow, deep, 1 − e^(−absorption × depth)), the near shader's falloff with the vertical depth).
Format: liquid channel blob v1 → v2, add-only: after the columns, `edge × edge` depth bytes (eighths of the node's
cell, as height; 255 = deep or no bed within reach). A v1 blob decodes as depth 255 (today's look), so old exports
still draw. Rebuild once: `farCacheStale` answers stale when the manifest's `liquid.version` is not the current one;
the column keys (`farColumnKeys`) hold that version, so every column is built again once; `FAR_CACHE_FORMAT` stays 7.
The worker→page rects gain a field (`FAR_LIQUID_RECT_FIELDS` 6 → 7, not stored). Tests (~8): v1/v2 round trips and the
v1 read; beds over a 2 m shelf and a 20 m basin from real cells, in any chunk order; parent depth; the stale check;
one far build in a real worker, the shelf's rects shallower than the basin's.
Questions for the reviewer: (1) depth as a third byte a column in the v2 blob (above) or a bed height; (2) the version
step on the channel alone with the manifest's `liquid.version` as the stale test, or `FAR_CACHE_FORMAT` 7 → 8; (3) rects
merge on (height, liquid, depth band): bands of log2 metres (≤ 8 bands), or exact depth (more quads on a sloping bed).

**U1, pad keyboard.** No §6 row (not voxel): sits on the UI layer's focus navigation (`ui-nav.ts`, `handleEdges`),
`glyphs.ts` (`padButtonGlyph`, `gamepadFamily`, the last-used device), the theme's styles, and N14's path (the DOM
field holds the text; `runActions(..., secret)` → `queueUiEventChecked` puts only the length in the frame). Code: a new
game-host `ui-osk.ts` (ui-layer.ts is at 1,692 lines): opened by confirm on a focused `input` from a pad; d-pad/stick
move, A types, B backspace, X shift, Y space, Start done (submits through the existing path); it writes the DOM field's
value as typing does, never a UI event or the view model. While it is open the pad is held: input `browser.ts` gets a
hold beside `withoutConfirm`/`suspend` so frames carry the pad released (real and virtual pads), like the editable
suspension does for keys; the menu edges still reach `sampleUi`. `observe()`/`elements()` list the keyboard as open,
never its focused key or the field's text; no focus events per key. project-model `ui-documents.ts`: optional
`keyboard: false` on an `input` (validation, the field list at line 633, the canonicalizer). Tests (~7): a playtest
types a password with virtual pad frames only, submits, the script gets it once; the recording, `tl_game_observe`,
diagnostics and the save searched for the value and for the key sequence (0 hits); frames during typing carry no pad
buttons; `keyboard: false` opens nothing; glyphs follow the pad family.
Questions for the reviewer: (1) the field's name and shape (`keyboard: false` or `keyboard: 'off' | 'auto'`); (2) is
holding the pad out of frames while the keyboard is open (any input, not only a password) the right protocol rule?

**G41, coarse floor hand-over.** Why a body drops or sticks today (read from code, not yet reproduced in a test):
`CollisionRing.columnSettled` is all-or-nothing over every chunk row within the collision height of every focus (the
camera ~10 m over the body among them), and a row counts only after a `chunk` event put it in the host's `derived`
set or a collision-only source exists (`chunkCollides`). A row whose sections are all stranded (their apron reaches a
chunk never loaded) is ready to the sections but gets no `chunk` event, so it never counts and the floor is never
handed over; a 16 m ring asks rows an 8 m one does not. When a column does settle, `VoxelFloors.update` removes the
floor in one step: the floor's corners take the higher ground (up to ~1.5–2 m over the fine floor), so a body on it
falls that far (only the lift case, `riseAt`, is handled); a floor beside a settled column stands in the way. Sits on
the collision ring and the coarse floor (from the far cache's ground tops, §6 row 3's runner); no new ring or budget.
Code: `collision-ring.ts` (a column settles when the rows a body there can touch are in: from its floor's lowest corner
less a chunk to the highest plus the body's reach; a row past the world's cells, air with air round it, counts as
ready), runtime `voxel-world-host.ts` (`chunkCollides`: a chunk whose sections are all air or stranded counts),
`voxel-floor.ts` (at hand-over a body the floor held is set on the fine top under it by a ray down, `lowered`, as
`riseAt` lifts). No stored data: the floor stays derived. Tests (~6, real files and workers, the Rapier port): the
16 m ring with the camera 10 m over the body hands every floor over (from below and from above); a body on a floor
1.5 m over the fine ground ends on it with no step airborne; a body at 150 m/s over 8 columns is never neither held
nor suspended; diagnostics name the chunk a floor waits for.
Questions for the reviewer: none on format (derived only); is setting the body down at hand-over (a snap of up to 2 m)
acceptable, or should the floor be built lower (a mean of the column's tops, not its highest corner)?

## Reviewer's verdict (independent Fable reviewer, 2026-12-12; binding, the builder follows it)

All four rows approve-with-changes.

- **W2.** No new stored field (sea level, fluid, `sea.bin`; gap columns already carry sea bits via `markSeaOpenAir`).
  Past the mask's box: drawn only, no cells for swimmers or `ctx.water` (A1 says so; bound play with the barrier
  role). (1) No second material or draw path: `FarSeaView` only supplies rects through `farLiquidGeometry` and the one
  far-liquid look, W4 depth "deep". (2) Hidden where level 0 draws, as `FarLiquidView`; test a gap column next to the
  camera. (3) Seam snap only on rects of the sea's material within one height step of the level, at draw time only.
- **W4.** (1) A depth byte per column in fixed 0.25 m steps: 0–254 (254 = 63.5 m or deeper), 255 = no bed in reach;
  constant once in `far-liquid.ts`; a parent takes the mean depth of its child columns holding its liquid, ignoring
  255 unless all are. (2) Step the liquid channel version alone (`FAR_CACHE_FORMAT` stays 7); `farCacheStale` checks
  `m.liquid.version` before the revision check. No v1 reader (a v1 cache is stale and rebuilt; the decoder throws on
  other versions); no "v1 read" test. (3) Merge on log2-metre bands (≤8) but draw interpolated: each rect carries four
  corner depths (`FAR_LIQUID_RECT_FIELDS` = 8); a corner is the mean of the same-liquid columns touching it within the
  node; bank strips 0 at outer corners.
- **U1.** (1) `keyboard?: 'auto' | 'off'` (absent = auto) in validation, `TYPE_KEYS.input`, the canonicalizer. (2)
  Hold the opening pad (buttons, sticks, triggers) out of input frames while the keyboard is open on any input; other
  pads neither drive it nor are held; after close each button stays released until let go (as `withoutConfirm`);
  ui-nav's confirm/cancel mapping, not raw indices; cancel on an empty field closes without submitting; typing
  through the field's normal DOM `input` path respecting `maxLength`; keyboard keys never in `elements()`/`observe()`,
  no focus events; tests search recordings for the value and the stick/button sequence.
- **G41.** First write the 16 m ring test and see it red; if not red, stop and report. (1) A stranded chunk does not
  count as colliding. (2) Rows asked = the floor's band (lowest corner less a chunk to highest plus the body's reach)
  plus each body's own rows (y less a chunk to y plus reach); `collisionReadyAt(x, z, y)` the same. (3) Corners take
  the mean of their four tops when they span ≤ 2 m, else the highest; at hand-over, in the same step, a body the floor
  held (within `FLOOR_UNDER_M`, not airborne) is set on the fine top by the ray, down bounded by `FLOOR_LIFT_M`, up
  stays `riseAt`; no gravity fall. No floor built from fine cells (a second derive). (4) Tests: 150 m/s over 8
  columns, held at every step; the height change at each hand-over asserted against a bound, the largest reported.
  `voxel-floor.ts` header and the design page updated in the same commit.
