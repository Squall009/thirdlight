# Engine gap triage — new and changed requests vs main 0e9093ea (2026-12-12)

Read only. Follows `gap-triage-2026-12-11.md` (main 1f5dab2d). Since then: fix batch 1 (F1–F14, `a2f9472d8`), fix
batch 2 (S1–S7, `f003fedb7`), phase 56a (`e00aa0ed8`) and 56b (`52efb4562`) merged. Sources: TOP Reborn client
`docs/engine-gap.md` (rows filed 2026-12-12) and `docs/server-requests.md`; Cursed Night `docs/engine-gaps.md`
(never triaged); Temporal `docs/art-remake/ENGINE-GAPS.md` and `docs/engine-gaps.md`; the engine's answers
`docs/requests/*-2026-12-1[12]*.md`, `docs/briefs/fixes-1.md`, `fixes-2.md`, the 56 answers. Code grep where an answer
was missing; "code read" means not run.

## 1. Summary

| Source | DONE | PARTIAL | OPEN | NOT ENGINE / OBSOLETE | UNCLEAR | Total |
|---|---|---|---|---|---|---|
| TOP Reborn (C1, W1–W8, N15, U1–U4, R5) | 0 | 2 | 12 | 1 | 0 | 15 |
| Cursed Night (E1–E9, October) | 3 | 1 | 1 | 4 | 0 | 9 |
| Temporal (art-remake 3 lines; rows after 12-11) | — | — | — | — | — | 0 new |
| 12-11 OPEN/PARTIAL list (39 rows) | 19 | 3 | 15 | 1 (host) | 1 | 39 (TOP N6 counted done: the client closed it) |

Temporal: `art-remake/ENGINE-GAPS.md` is a note to its own kit work ("No new engine defect confirmed"), no request.
`docs/engine-gaps.md` was last changed 2026-12-09 (G53); nothing newer to triage. TOP's U1–U4 were filed 2026-12-12 too
and were not in the 12-08 answer, so they are triaged here.

## 2. New OPEN and PARTIAL

Size: S = days or less, M = about a week-sized item, L = phase-sized.

| Id | Requester | What is missing | Size | Overlaps |
|---|---|---|---|---|
| C1 | TOP (P0, M1) | Skinned parts from separate GLBs bound by bone name to one rig, one bone palette, swapped by script (`ctx.parts`) without restarting the animator; prefab default parts; LOD all parts together; 150×5 bench. Nothing like it in code or roadmap (grep: no shared-skeleton parts) | L | N9 (parts load on demand); the 54 crowd bench never measured skinned crowds |
| W1 | TOP (P0, M1) | A "barrier" role: blocks walkers and collision, open to light, never meshed or far. The role table can take it (a row with `nearBody:false`, `blocksWalkers`=`collides`; `checkRoleTraits` allows that pair) but no row exists; plus bulk write from a 1-bit mask between two heights as one undo, an editor overlay, a `queryVoxels` count | M | Role traits table rule (a new row, traits already exist); 56 layers (a mask layer could write it) |
| W2 | TOP (P1, M1) | A world-level sea drawn to the horizon past region files. `limits.md` lists it as not built; `voxel-far-liquid.ts` draws the sea "to the world's edge, not past it" | M | Demo / Temporal far water steps; W4 |
| W3 | TOP (P1, bug) | `importAssets {generateLods}` "internal error" on a 2-primitive 736-tri GLB. Likely cause (code read): `glb-lods.ts` `levelsOf` takes `p[Math.min(l, p.length-1)].indices`; a primitive the simplifier gives no level (`per` entry empty) is `p[-1]` = undefined → TypeError. Fix: such a primitive keeps its own indices; any other throw becomes a named reason | S | — |
| W4 | TOP (P2) | Far-field liquid depth tint: far water is the fluid's deep colour, flat, one shade; needs a depth (bed height) per far rect and a shallow→deep blend | M | W2; G51 (depth bands) |
| W5 | TOP (P2) | 4096² PNG to UASTC+mips took ~2 min here vs the manual's "about 40 s on the GPU host" (`assets.md:205`). Measure on this host; fix the number or the encode (parallel mips/threads) | S | perf-recommendations, not a D-row unless slower than intended |
| W6 | TOP (P2, bug) | Re-importing a folder skips any path the catalog knows (`folder-import.ts`: `skipped: scan.known`), changed digest or not, until `content/files/check` runs. Needs a digest compare against `sourceDigest` | S | — |
| W7 | TOP (P2) | The full kit-check report (each T-row, triangles per slot, texture sizes) has no route or MCP query; only warn/err lines reach Problems (`voxel-kit-problems.ts`) | S | — |
| W8 | TOP (P2), PARTIAL | A kit already names its texture set (`material`, `kits.md:133`); T9 still says "the kit format names no texture set for its layout yet" and checks no size/aspect against `sheetLayout` | S | W7 |
| N15 | TOP (P2), PARTIAL | `netTransform.ground` stands paths and the predicted object on the surface (`net-motion.ts groundAt`, `net-predict.ts`), not snapshot-interpolated objects | S | — |
| U1 | TOP (P1) | A built-in pad on-screen keyboard for `input`, with N14's password guarantees for its keys | M | N14 |
| U2 | TOP (P1, bug) | `setUiDocument` refuses `{action:submit}` in text: `textRefs` (`project-model/src/ui-documents.ts:656`) sends every placeholder through `uiBindPathProblem`; `rich-text.ts` renders it. Accept known action ids | S | — |
| U3 | TOP (P2) | A virtual pad frame (`tl_input_exercise`, playtests) does not set `anyPressed` / last-used device / glyphs | S | U2 (glyphs) |
| U4 | TOP (P0) | Endpoint address patterns (`wss://{host}/ws`) filled by script with a player's host, checked by the engine. Today Play's CSP `connect-src` lists each declared URL exactly (`static-routes.ts:75`), so any-host needs a `wss:` scheme source (or suffix wildcards) in Play's policy and the export's, plus the host validation in `ctx.net.open` | M | N2; a security call for the owner/reviewer (any-host connect from a game page) |
| E6 | Cursed Night (bug, Oct) | Likely still live (code read): `moveEntities` across scenes records change type `moveEntitiesScene` (`commands/change-types.ts:768`), and it is the only change type missing from the loader's `V2_CHANGE_TYPES` (`workspace/src/envelope.ts:705`), so a retry record holding one is refused at reopen (`retry_records_invalid`). No test reopens after a cross-scene move (`backend/src/scene-model.test.ts:87`) | S | — |
| E9 | Cursed Night, PARTIAL | Play start now awaits `headless.ensure` before the session check; its failure reason is still only logged (`play-routes.ts:286`), not on the 503 | S | — |

**R5 (TOP): NOT ENGINE, closed by the client.** R5 is a client→game-server request (`server-requests.md`), not an
engine gap. The 403 came from the game server's gate (`[gate] ws_allowed_origins`) refusing
`Origin: https://thirdlight-play.turnkeydata.net`. That origin is the backend's preview origin, a host setting
(`THIRDLIGHT_PREVIEW_ORIGIN`, `backend/src/index.ts:64`; Play's `playBase`, `play-routes.ts:509`). The browser sends it
as the WebSocket's Origin. The engine's own policy is only the page's CSP `connect-src`: `'self' blob:` plus each
declared endpoint URL exactly (`static-routes.ts:75`). It already let the socket out (the 403 is the server's answer).
The server side now allows any `*.turnkeydata.net` origin. The client plays through `wss://pko.turnkeydata.net/ws`
(client `e5fe1a1`). Engine change: none. Host change: none (the reverse proxy name is the owner's). Export: Origin is
wherever the export is served; `network.json` beside `index.html` sets the URL.

## 3. The 12-11 OPEN list, updated

Numbers are the 12-11 table's.

**Now DONE** (browser behaviour unverified unless the game rechecks):
- #1 ready before the world is drawn → F1 `8b5398c82`.
- #2 sound unlock → F2 `60173e4d5`.
- #3 see-through every layer (G53, G44 likely) → F3 `4a7fb2288`.
- #4 TL-REQ-37 / D466 overrun ends Play → F4 `5ec587c20`. The roof snap did not reproduce.
- #6 G42 → 56b (bounded far build, column files, restart resumes). The 10 km peak is not measured. G38 → F7 `beab4a902`.
- #8 G36 → F6 `0716d2a01`.
- #9 G52 → F5 `afeed1790`.
- #10 G39 → F8 `768bc2156`.
- #11 G40 / demo paint → F9 `d0aab5e05` (edit v7, `only`). Rest open: a fog body owning its gas.
- #12 G43 → F10 `d2afb8e15`.
- #15 G45 → S1 `a6cb7df33`. Rest: large plants in structures, noted for after.
- #16 G46 → S5 `dff6f8c3e` (`plantsAdd`/`plantsErase` brushes, in place of the instance brush).
- #17 G48 → S3 `1e20e7224`.
- #18 G49 → S4 `1edf0d223`.
- #21 D929 → F11 `a6b91d0c0`.
- #23 MCP upload timeout → F12 `77d4cac28`.
- #24 paint by raster/class map → 56b `importBiomeMap` + biome rules. The one-stroke chunk budget no longer binds
  paint: 56a paint layers.
- #27 spacing between large species → S2 `clearOthers` `619ab10da`.
- #36 TOP N6 → the client closed it (2026-12-12 check). M7 replay stays noted for later.

**PARTIAL**
- #19 G51 / demo river. F13 `62a0b2364` draws a falling river as a slope. Still open: depth and rim in 0.5 m cells,
  `waterDepth` bands, far water stepping, a river inside a lake's reach becoming lake.
- #25 sky/roof mask paint. Biome rules read `sky` on the top surface's ground (56b, `biomes.md:34`). A built cell
  (roof, wall top) keeps its own material, so snow on roofs is still not possible.
- #38 TOP N4. Built. The 30-minute hidden-tab run and the 100/250/500 crowd bench are still not run.

**Still OPEN**
- #5 G41: coarse floor → fine collision under a tall ring (M).
- #13 G33: curved/tapered construction (L, noted for after with large stamps).
- #14 G37: km-wide cloud deck (M).
- #20 G47: keep only the KTX2 (S).
- #26 per-piece/species LOD screen sizes (S).
- #28 `ctx.effects.setParams` (S).
- #29 residency events in `ctx.voxels.changes` (S).
- #30 effect spawn on the voxel surface (M).
- #31 writable `interactor.strength` (S).
- #32 wakes from scripted movers (S).
- #33 reverb and default fluid sounds (M). The voxel room query exists; the engine has no reverb.
- #34 field pass time through MCP (S).
- #35 TOP N9: worlds on demand (L, phase 55 next in roadmap order, no plan).
- #37 TOP N12: recording a Play for tools (S–M).
- #39 Skyforge E87: diagnostics trim drops the voxel row (S).

**Host / UNCLEAR**
- #7 restarts during Plays: host change for the owner (headless browsers outside the backend's cap).
- #22 TL-DEMO-01 black patching at 1,250 m: unchecked after 53.

## 4. DONE and NOT ENGINE / OBSOLETE (new sources, compact)

**Cursed Night DONE**
- E2 script-driven look change: `ctx.environment.set` / `blend` (`environment.md:63`).
- E4 emotion per line: dialogue lines carry `expression`, speakers have portraits per expression (`dialogue.md:15,20`).
- E5 actor handoff across scenes: `moveEntities` with `sceneId` (ids and refs kept, one undo) and Keep loaded.

**Cursed Night NOT ENGINE / OBSOLETE**
- E1 timing-bar widget: game UI on UI documents and the view model.
- E3 skip a turn: the game's turn loop.
- E7 run restart: owner decision, game flow is game-owned. `ctx.lifecycle.restart` stays deprecated in favour of
  `ctx.scenes.reload`.
- E8 (OBSOLETE) deployed backend lagging a pin, `layerWeights` terrain material: layered terrain retired in 48.

**TOP NOT ENGINE**
- R5 (above). The TOP "sections to come" (U, F, S) are still unfiled, apart from U1–U4.
