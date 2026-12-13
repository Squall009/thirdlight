# Thirdlight → TOP Reborn Client: answers (2026-12-12)

The engine's answers to the client's `docs/engine-gap.md` rows filed 2026-12-12 (W1, W3, W5–W8, N15, U2–U4) and to
N12 (54.17, now usable from a Play). Built in fix batch 3 (`docs/briefs/fixes-3.md`, branch `fixes-3`; merged into
main and deployed after its check). Thirdlight never edits the client's repo; the client updates its own table after
its own check. Every item has unit tests; nothing below was run in the client's project or in a browser, so
"unverified" marks what only a browser shows.

Not in this batch: C1 (swappable character parts, phase 57, proposed), U5–U8 (filed after the triage). W2, W4 and
U1 came in fix batch 4 (below).

## Fixed: check, then close

- **W1 — barrier cells.** A new voxel role `barrier` (12): drawn nowhere (near or far), read as air by light, the
  open regions and the far levels; walkers (walk graph, `ctx.voxels.findPath`, a character controller) and bodies
  stop at it at any coverage. Bulk write as one undo step: `editVoxels` with edit command `"v": 9`, a `fill` in
  `place` mode, `voxel: {material: <any id>, role: 12, wetness: 0}`, from the lowest to the highest row, and a
  `mask`: `{image: "maps/blocked.png"}` (a game-folder file, one pixel a column from the box's min corner, its size
  the box's columns; a pixel above half its range is set), `{runs: [unset, set, …]}` (x fastest, then +z) or
  `{polygon: [x, z, …]}` (metres). A `dig` with the same mask removes them. Count them: `tl_content_query
  {target: "voxels", world, roles: {min, max}}` (metres) → `counts.barrier` (at most 16,777,216 cells a box). The
  editor's world and structure edit modes show them in magenta (View → Voxels → Barriers); never in Play or an
  export. Manual: `features/voxel/edits#player-bounds-a-barrier-from-a-mask`.
  **Limits:** a cell holds one value, so water and fog do not fill a barrier cell (start a fence above the water,
  or leave the water's columns out of the mask). Plants still grow under it. **Unverified:** the overlay's look in
  a browser; your acceptance 2 and 3 (a controller stopping, a screenshot before and after) were not run.
- **W3 — `generateLods` "internal error".** A primitive the simplifier gives no level keeps its own indices at
  every level (the two-primitive GLB imports); a simplifier failure is that node's skip reason, any other failure
  the file's named `error`, never "internal error".
- **W5 — 4096² to UASTC with mips.** Measured on this host: 157 s on one encoder worker (the manual's 40 s was
  wrong). A large image's stripes and lower levels are now separate jobs over the encoder's workers: about 51 s on
  four, the same bytes. **Limit:** the production service's 8 GB memory cap gives it one encoder worker, so there it
  stays about 2.5 min (`docs/perf-recommendations.md` row 59). The manual (`features/assets`) gives both numbers.
- **W6 — folder re-import.** `importAssets {folder}` now re-imports a known file whose bytes changed (hashed
  against its stored version) and skips only unchanged ones; the answer's `folderImport.reimported` lists them.
  Each re-import is its own undo step, made after the command.
- **W7 — the whole kit check.** `GET /api/v1/projects/<project>/content/voxel-kits[?voxelKitId=<id>]` and
  `tl_content_query {target: "voxelKits", voxelKitId?}`: each kit's full report (every rule row with ok and info,
  each slot mesh's triangles and textures, totals, worst state), run when asked.
- **W8 — T9 against the kit's texture set.** T9 reads the sizes of the maps of the material the kit names
  (`material`) and compares them with the trim layout's `sheetLayout.size`: not square is an error, another side a
  warning, a size not read a warning; a kit with no `material` is reported (info), not checked. T9's text updated.
- **N15 — ground for snapshot objects.** `netTransform.ground` now also stands snapshot-interpolated objects on the
  voxel surface (the paths' ground read); the snapshot's y only seeds the read.
- **U2 — `{action:…}` in UI text.** `setUiDocument` accepts `{action:<name>}` in a text when `<name>` is one of the
  project's input actions (the engine's defaults when the project has no input settings); the page draws its glyph.
  An unknown name, or settings that drop a named action, is refused by name.
- **U3 — the virtual pad as a pad.** A virtual pad's frames (`tl_input_exercise`, playtests) carry the button that
  went down (`ctx.input.anyPressed`) and make the pad the last-used device once per exercise; the page's glyphs
  follow it until a key is pressed. **Unverified:** on a real Play page (tested in Node).
- **U4 — any server the player types.** Mark an endpoint **Player chooses** (`setNetEndpoints`, `address:
  "player"`; `url`/`playUrl` become an optional default) and open it with `ctx.net.open('realm', { url: typed })`.
  The engine accepts `wss://` only (in Play also `ws://` to `localhost` or `127.0.0.1`) and refuses as an `error`
  plus `close` 1006 whose reason names the rule: `address refused (scheme|credentials|query|form|none)`. A `url` on
  a fixed endpoint is refused at the call (`net_endpoint_fixed`), another `url` while connected
  (`net_open_invalid`). Play's page then allows any `wss:` address; an export's `network.json` is
  `{endpoints, player}`. **Limits:** a typed LAN `ws://` address does not work in Play: declare that server as the
  endpoint's `playUrl` (listed exactly). An export sets no content policy of its own; a host that serves it under its
  own policy adds `connect-src wss:`. **Unverified:** a real socket to a typed host from a Play page.

## N12: recording a Play, replayed by a playtest

- **Record:** `tl_game_control {playSessionId, command: "recordStart"}` restarts the game and records every step's
  input frame from the new run's first step (actions, pointer, UI events, debug commands, the network events that
  arrived, the messages sent; a `secret: true` send by its length only). `{command: "recordStop"}` ends it; the
  editor files it as `.thirdlight/recordings/<playSessionId>-<n>.json` in the project folder and the answer's
  `recording` is `{file, frames, bytes, fromStep, toStep, truncated?, error?}`. At most 216,000 steps are kept.
- **Replay:** `tl_playtest {recording: "<file>", net: {game: {source: "recording", file: "<file>"}}}`: the
  recording's actions and pointer are the input script at their run steps, for as many steps as it spans, and the
  recording plays the server's side of its first connection, so no server is needed. Waiting on a message
  (`waitNet`, already built) works as before. Manual: `features/online#testing-without-a-server`.
- **Limits:** a playtest does not send the recorded UI events, debug commands or dialogue inputs (the result's
  `recording.notReplayed` counts them), so a login typed into a text field is not replayed: script the login as
  frames, or let the game log in from its start variables. A restart keeps an open connection open, so a recording
  made while connected is timed from its first step. A Play cannot yet start from a recording as its whole input
  (the exact, digest-for-digest replay; the engine does that in Node tests).
- **Unverified:** the page-to-editor path (record and file from a real Play page) is tested over HTTP and MCP with a
  stand-in editor, and the recorder in the game host in Node (page thread and worker, replayed to the same step
  digests); not in a browser.

## Fix batch 4: W2, W4, U1 (`docs/briefs/fixes-4.md`, branch `fixes-4`)

Merged into main and deployed after the batch's check. Unit tests only: none of it was looked at in a browser or
used with a real pad.

- **W2 — the sea to the horizon** (`f178ee8b5`). A world with a sea (`voxelWorld.sea`: its level and fluid) now draws
  it past its region files: four flat quads from the sea mask's box out to the far field's reach, and the region
  columns inside the world that hold no region file and whose mask bits are sea, at the sea's level in the fluid's
  deep colour, fogged by the far fog, by the far water's own geometry and program (hidden where level 0 draws). Far
  water of the sea's fluid within one height step of the level is drawn at the level, so the two meet without a
  step. Nothing new is stored or set: the sea's level, fluid and `sea.bin` are enough; a world with no sea draws
  nothing new. Manual: `features/voxel/fluids#far-away`.
  **Limits:** drawn only. Past the region files there are no cells: nothing swims there, a body falls through,
  `ctx.water` finds no water and there is no buoyancy; bound play with the barrier role (W1) inside the files. A
  structure grid's far nodes over a gap column overlap the sea plane (no hole is cut under them). Flat at the level
  (no waves far out beyond what far water draws today). **Unverified:** the look and the seam, in a browser.
- **W4 — far water tinted by depth** (`9185806ce`). The far cache's liquid channel (version 2) keeps a depth byte
  per column: the surface less its bed (the highest far body cell under the liquid), in 0.25 m steps (254 = 63.5 m or
  deeper, 255 = no bed in reach, drawn deep); a coarser level takes the mean of its child columns holding its liquid.
  Far rects merge on log2-metre depth bands and carry four corner depths, and the far water shader blends the
  fluid's shallow to deep colour by `1 − e^(−absorption × depth)`, as near water does. No new setting: the fluid's
  existing shallow and deep colours and absorption drive it.
  **Limits:** a far cache built before this is stale and rebuilt once when the world first opens (the liquid
  channel alone steps its version; `FAR_CACHE_FORMAT` stays 7), so the first open after the update takes one far
  build. **Unverified:** the look in a browser.
- **U1 — a pad keyboard** (`21f49d961`). A UI `input` used from a gamepad (A on the focused field while a pad was
  the device used last) opens the engine's on-screen keyboard in the field's document: D-pad or left stick moves, A
  types, B deletes (on an empty field it closes without submitting), X shift, Y space, Start is done (the field's
  submit, as Enter). Text goes into the field as typing does (`maxLength` holds). A field opts out with
  `keyboard: "off"` (`setUiDocument`; absent = `"auto"`). Styled by the document's or theme's styles `keyboard`
  (panel) and `keyboardKey` (each key, `focus` the key under the cursor). While it is open the pad that opened it
  is held out of the input frames (its buttons, sticks and triggers read at rest, its presses are not
  `anyPressed`; other pads play on); after it closes a button still down stays released until let go. The menu
  edges gain the pad's X and Y (`west`, `north`). A password keeps N14's guarantees: its keys are never in
  recordings, logs or diagnostics; the keys are not widgets (`tl_game_observe` reports only
  `ui.keyboard: {doc, widget}`) and moving over them sends no focus event. Manual: `features/ui`, `features/input`.
  **Limits:** in worker mode the pad's hold may start one frame late (the page tells the worker by message). The
  hints use the generic pad glyphs, not a project's glyph images. Shift is a toggle; one layout (digits, qwerty, `-,._`). **Unverified:** the look in a browser and real
  pads (tested with the virtual pad, whose password run left no trace of the value).
