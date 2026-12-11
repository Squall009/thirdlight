# Fix batch 1 (owner, 2026-12-11)

From the owner's play notes and the games' gap reports (triage: `docs/briefs/gap-triage-2026-12-11.md`). Lean run:
build each fix with its unit tests, one `tools/gate.sh check` before the merge, merge, deploy. Scope fixed; anything
new is one line under the roadmap's "noted for after". Each row: state, one line, commit.

| # | Fix | From | State |
|---|---|---|---|
| F1 | A scene transition waits for its scene to be ready by default (Play start included); `ready` covers what a player sees round the camera | owner; demo TL-DEMO-03, "Play start without the world" | done — every load, trigger, UI/save load and the start scenes wait for ready (`waitReady: false` opts out); the wait reads as phase `loading`; ready needs a presented frame (a precompile-held frame is unsettled); browser unverified, 8b5398c82 |
| F2 | Sound starts at Play: autoplay allowed in the Play frame, unlock tried at start and on every activating event until it holds | owner; Sprout TL-REQ-36; demo | done — `autoplay` on the Play frame; unlock asked at start and on every trusted pointer/key/touch event until it runs (audio-unlock.ts); `ctx.stats.audio` / `$flow.stats.audio`; browser unverified, 60173e4d5 |
| F3 | See-through thins every layer between camera and subject, never what stands behind it | owner; Temporal G53, G44 | done — cause: the depth margin (Temporal's 1.0) kept the layer nearest the subject in the cells and the shader; cells now take no margin, and nothing past the subject across the ground fades (cells, props); browser unverified, 4a7fb2288 |
| F4 | A collision-bound overrun never ends Play | Sprout TL-REQ-37, D466 | done — the sweep cuts a move past the bound back to it, counts it and keeps the largest (character, collider, amounts) as `physicsBoundOverrun` with a warning; the roof-plane snap did not reproduce on today's derive (test walks 1:2 and 1:1 planes), 5ec587c20 |
| F5 | Two ids on one texture file: a Problems row, and an open never refused over a dangling texture | Temporal G52 | done — a missing asset whose recorded bytes are another's file is `asset_ids_share_file` (`sameBytesAs`); an open blocked only by material textures no asset has reads them without (`material_texture_missing`, naming the twin), files unchanged, afeed1790 |
| F6 | Heightmap import reads the game folder where the documented upload writes | Temporal G36 | open |
| F7 | A failed import's folder can be deleted by command | Temporal G38 | open |
| F8 | A material on a glowing model's slot keeps the slot's glow unless it sets its own | Temporal G39 | open |
| F9 | Paint leaves liquid and fog cells alone (a filter) | Temporal G40; demo | open |
| F10 | Stamp materials never take ids in the project's reserved ranges | Temporal G43 | open |
| F11 | No empty `OutputType` WGSL error in editor Play (render passes with their own target) | demo TL-DEMO-07, D929 | open |
| F12 | A large KTX2 upload is not cut by the MCP adapter's 30 s timeout | demo TL-DEMO-03 rest | open |
| F13 | A river running downhill draws a smooth slope, not stairs | owner | open |
| F14 | Answer files for Sprout, Temporal and the demo in `docs/requests/` | — | open |

Calls made while building:
- F1: the wait reports phase `loading` (the `settling` phase is gone), so a loading screen bound to `loading` (Temporal's scene change) or to a non-null transition stays up; a start scene's hold ends without a swap (no fade-in); a transition whose scene is ready as it arrives ends at once; a reload of a loaded scene does not start a wait; graph Load scene's `waitReady` defaults to true.
- F2: the lock state rides the page's stats (`ctx.stats.audio`: locked, unlocked, blocked, unsupported; reported at its frame), no new page-to-simulation channel; an autoplay refusal a later gesture may lift reads as `locked`; a gamepad button is not listened for (browsers never count it as activation); where `navigator.getAutoplayPolicy` says disallowed the start ask is skipped (no console warning).
- F3: a world's cells take no depth margin (the margin stays for placed models, boxes and whole draws: a table the subject stands at); the in-front rule adds a ground test (past the subject's middle along the eye's ground direction by at most the body's radius, softened under 84° of pitch, `SEE_THROUGH_LEVEL_FLOOR`); the focus wire drops `margin` (stride 18). The props-behind half of G53 and G11's leaning plane did not reproduce on the CPU reference (the per-ray rule already kept them); the ground test makes it a rule. G44 (hallway behind a tall outer wall) is likely the same margin cause, unverified; Temporal can drop `see_through_depth_margin_m` 1.0 (for F14).
- F4: an overrun is cut back along the move's own direction (not skipped: a skipped step leaves a character stuck); the collider named is the one the step began inside, else the one under it. TL-REQ-37's roof-plane failure (engine c2e0ad71) did not reproduce on the real derive (1:2 and 1:1 roof planes across chunk seams, plane-locked, 120 Hz, Sprout's capsule and tuning, down and up; a minute at rest on flat cells): no overrun, so no snap change was made; Sprout's ramp colliders can go (for F14). A character standing still a few mm inside a face is the reproducible case (D466): it now works out at 1 mm a step.
- F5: both ids are kept while open (one sidecar a file, so the folded one cannot be kept across a reopen); nothing re-points references by itself (the row names the asset to point at). The open clears in memory only, so the material's file keeps the id and a texture put back is found at the next open; only material `textures` slots, texture parameter defaults and instance values are cleared, any other missing id still blocks (D64 stays open for those).
