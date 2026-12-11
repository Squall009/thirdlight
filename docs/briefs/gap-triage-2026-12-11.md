# Engine gap triage — all game requests vs main 1f5dab2d (2026-12-11)

Read only. Sources: each game's request doc; the engine's answers in `docs/requests/*.md`; STATUS, roadmap
"noted for after", audit; code grep where an answer was missing or ambiguous. The art-factory answers are out of scope (not a game).
Rows the engine answered as "built" were spot-checked in code (stampNoCollide, uiValues, prefab tags, ctx.scenes.ready,
script audio owner, worldTransform, LightPool), not re-played. Rows marked "recheck" wait on the game's own check.

## 1. Summary

| Game | DONE | PARTIAL | OPEN | OBSOLETE / not engine | UNCLEAR | Total |
|---|---|---|---|---|---|---|
| Sprout (TL-REQ-1…38 + questions) | 28 | 0 | 2 | 8 | 1 | 39 |
| Skyforge Tactics (E1–E106) | 93 | 2 | 0 | 9 | 2 | 106 |
| Temporal (G1–G53) | 29 | 2 | 16 | 6 | 0 | 53 |
| TOP Reborn client (N1–N14 + 5 sections to come) | 10 | 3 | 1 | 0 | 5 | 19 |
| Demo / Echo Lake (TL-DEMO-01…07 + stream notes) | 5 | 0 | 17 | 6 | 4 | 32 |

Notes on the counts. Skyforge's E1–E76 were answered on 2026-12-05 as "re-file what still matters, else closed or moot". All
were built in phases 23–38 (plans 25, 28, 28b, 29, 30, 38) or retired. Skyforge has re-filed none, and nothing after E106 is open.
Temporal's G36–G53 and the demo's notes from 2026-12-07 have **no engine answer file**. All the OPEN rows of those two games come from that unanswered backlog.

## The owner's three new reports: were they already reported?

1. **Scene ready / loaded fires before the voxel geometry is drawn.** It was reported before, three times.
   - Temporal **G9** (block-layer era, retired 2026-11-30): "a scene counts as ready before its block layers are drawn".
   - Demo **TL-DEMO-03**: the engine answered with `ctx.scenes.ready` and `waitReady` (49f.5, tightened in 49g to wait for the near field drawn and lit).
   - Demo, 2026-12-07, unanswered: **"Play start without the world"**. Twice the first frames showed an empty world
     (`voxelWorlds.open: false`) for about 20 s after a start or a teleport.
   - What `ready` waits for today (`runtime/src/types-scene.ts`; the check is in `runtime-scenes.ts ready()` → `host.worldsReady`):
     the chunks within 16 m at full detail, the light within about 8 m, collision under the characters, and the far field "in view".
   - What it does not wait for: the mid rings, props, plants and kit pieces. `waitReady` is off by default, so `loaded` alone never waits for anything.
   - D1353 (fixed in 53, 34398c60) was one cause: the settle did not wait for the far palette.
   - Status: **OPEN**.
2. **Audio starts before / needs a user gesture (autoplay).** It was reported, as Sprout **TL-REQ-36** (2026-10-24, never answered).
   The code is unchanged:
   - `game-host/src/game-page.ts:1368-1377` still unlocks on one `pointerdown` and one `keydown`, both `{once: true}`.
     A failed first try (Escape, a gamepad, a forwarded event) leaves sound off for the whole play.
   - The editor's Play iframe still has no `autoplay` in its `allow` (`editor/src/ui/shell/EditorShell.tsx:178`).
   - The AudioContext is created only inside `unlock()` (`audio.ts:1289`). That is gesture-gated by design, so a warning
     "before a gesture" more likely comes from an `unlock()` on a non-activating event such as Escape. That reading is unverified.
   - The demo noted the same: "headless Play blocks sound until a gesture".
   - Status: **OPEN**.
3. **See-through fades only the nearest of several occluding voxel layers.** It was reported, as Temporal **G53**
   (owner playthrough 2026-12-09, unanswered). It has a sibling, **G44** (a hallway behind a tall outer wall is never opened).
   - Not in the audit and not in any plan.
   - Places to look (`voxel/src/see-through-cells.ts`), unverified:
     - the cell mask is a 48-cell box round the subject (±12 m, 12 cells below the feet), so cells farther from the subject are never chosen;
     - the wall-thickness run (`WALL_CELLS` 4) is taken only where it ends in an open cell;
     - the shader's per-layer dither.
   - Status: **OPEN**.

## 2. OPEN and PARTIAL (the list that matters)

Duplicates across games are merged. Size: S = days or less, M = about a week-sized item, L = phase-sized.

| # | Requester(s) and id | What is missing | Size |
|---|---|---|---|
| 1 | Owner; Demo "Play start without the world" + TL-DEMO-03; Temporal G9 (retired form) | `ready` / `loaded` before the world is visibly drawn. `ready` covers only 16 m at full detail plus the far field "in view"; Play start does not hold the view by default | M |
| 2 | Owner; Sprout TL-REQ-36; Demo (headless sound) | Sound unlock: retry until `unlocked` on every activating event; `autoplay` in the Play iframe's `allow`; a lock state readable by scripts/UI; a hint for pad-only players | S |
| 3 | Owner; Temporal G53 + G44 | See-through thins only the nearest layer; stacked or tall walls behind it stay solid; G53 also reports props behind the subject fading | M |
| 4 | Sprout TL-REQ-37 (= audit D466) | `assertMoveBound` (`physics-rapier/src/port3d.ts:1040`) still throws and ends Play; walking down a voxel roof plane fails; asked: clamp and warn, then fix the snap | S–M |
| 5 | Temporal G41 | The coarse floor is not handed over to fine collision under a tall collision ring (`collision-ring.ts columnSettled`); workaround `collision.height` 8 | M |
| 6 | Temporal G42; G38 (rest) | Far-cache build of a 10 km world runs the backend past its 8 GB and it is killed. A failed import's half-written folder can't be deleted by command (`world_not_found`, no manifest) | M (G42), S (G38) |
| 7 | Skyforge E104 (PARTIAL); Temporal G19 restarts; Demo SIGTERMs | Backend restarts during Plays: logging done; headless Play browsers inside the backend's 8 GiB cap is a host change for the owner | S (host) |
| 8 | Temporal G36 | `importHeightmap` reads only the project dir (`backend/src/heightmap-readers.ts:132`), while the documented upload writes to the game folder (not re-tested) | S |
| 9 | Temporal G52 | Re-importing a texture over a file another asset id owns folds the ids together; materials dangle and the project won't open (`content_invalid`) | S–M |
| 10 | Temporal G39 | A material put on a glowing model's slot draws flat white unless it sets its own emissive | S |
| 11 | Temporal G40; Demo "paint changes liquid cells" | `paint` changes liquid and gas cells (fog-body gas never recovers; lake cells repainted). Wanted: a paint filter by role or current material (`only: [...]`) and paint that leaves gas/liquid alone | S |
| 12 | Temporal G43 | Stamp materials take the smallest free voxel id (two per stamped model) and land in the project's reserved ranges; wanted: a stamp id range or base | S |
| 13 | Temporal G33 | Curved or tapered construction (round towers, domes). Planned with "large stamps" in the roadmap's noted-for-after list; not scheduled | L |
| 14 | Temporal G37 (PARTIAL) | A cloud deck seen from afar or from above. 51 added far fog (gas channel, format 5); there is no km-wide cloud layer | M |
| 15 | Temporal G45 | Ground cover never grows on a structure's own floors (documented rule, `dressing.md:338`) | M |
| 16 | Temporal G46 (cf. Skyforge E55, retired form) | The instance-set brush can't paint onto voxel ground (`guides/instance-sets.md:24`) | M |
| 17 | Temporal G48 | Cover can't hang down a slope (no downhill axis for `align`/`yaw`) | S |
| 18 | Temporal G49 | Cover can't float on the water surface (stands on the bed) | S |
| 19 | Temporal G51; Demo "river inside a lake's reach" | Water depth and liquid edges come in 0.5 m cells (depth bands, stepped pale rim). A river inside a lake's circular reach becomes lake water, with no usable seed for the demo's outlet | L (G51), M (river) |
| 20 | Temporal G47 | No documented way to keep only the KTX2 of a PNG imported with encoding (the KTX2 lives only in the cache) | S (docs/op) |
| 21 | Demo TL-DEMO-07 (= audit D929) | Empty `struct OutputType` WGSL: the MRT is left set while side passes draw; asked: `setMRT(null)` in every own-target pass | S |
| 22 | Demo TL-DEMO-01 rest | Black patching at the focus in the 1,250 m watershed overview (near rings, geometry or draw order); not in the audit; may or may not be gone after 53 (D1353) | M (unclear) |
| 23 | Demo TL-DEMO-03 rest | The MCP adapter's 30 s request timeout aborts `tl_content_upload {ktx2}` of a 4096² map; needs a job or a longer timeout | S |
| 24 | Demo "no paint by raster or mask" | A paint op from a material or class image with a `from→to` map, heights unchanged (GIS land cover, splat maps) | M |
| 25 | Demo "no sky or roof mask for paint" | Paint only the top or sky-exposed surface, or a column-exposure query (snow, wetness, ash) | M |
| 26 | Demo "LOD screen sizes are per file" | Per-piece LOD settings, or a species-level override in `DressingSpecies` | S |
| 27 | Demo "large species ignore each other" | A dressing-wide spacing between large species (the roadmap notes "priority or exclusion between species") | S |
| 28 | Demo "effect parameters fixed per play" | `ctx.effects.setParams(handle, params)` (rain intensity, fire, exhaust) | S |
| 29 | Demo "streaming is not reported" | Residency (load/unload) events per chunk in `ctx.voxels.changes` | S |
| 30 | Demo "splashes cannot follow the ground" | An effect spawn block on the voxel surface or by depth | M |
| 31 | Demo "an interactor cannot be switched" | `interactor.strength` writable from scripts | S |
| 32 | Demo "scripted waders make no wake" | Fluid events (wakes) only from characters and gravity bodies; scripted or kinematic movers make none | S |
| 33 | Demo "audio" | No reverb; no engine default fluid sounds (game can supply) | M (reverb) |
| 34 | Demo "field counters" | The interaction field's pass time is not reported through MCP (profiler only) | S |
| 35 | TOP N9 (phase 55, unplanned) | Worlds and content loaded on demand with progress; exports ship every world whole (52 maps = GBs) | L |
| 36 | TOP N6 (PARTIAL) | Commands kept by sequence and replayed on a correction (M7) not built | M |
| 37 | TOP N12 (PARTIAL); roadmap "recording a Play for tools" | A Play/playtest can't hand its recorded run to a tool; asked: a start option that records and a bounded fetch | S–M |
| 38 | TOP N4 (PARTIAL) | Hidden page built; the 30-minute browser run was not done (unverified); the crowd bench of 100/250/500 was not run | S (verify) |
| 39 | Skyforge E87 (PARTIAL) | The diagnostics trim can drop the voxel world's row first in a large scene (ask with `sections`) | S |

## 3. DONE (compact)

**Sprout**
- TL-REQ-1…23 → phases 24–26: answer table in the Sprout doc.
- TL-REQ-24 (counter names) → 28.1.
- TL-REQ-25 (effect light pool) → 28.3 and 29.7.
- TL-REQ-26 (`ctx.world.worldTransform`) → 28.7.
- TL-REQ-27 (script sounds owned by a scene, `stopAll`) → 28.2 (`runtime/src/script-audio.ts`, `audio-mixer.ts`).
- TL-REQ-28 (prefab tags) → 38 (`project-model` prefab `tags`).

**Skyforge**
- E1–E17 → 23.
- E18–E40 → 25/26; E41–E51 → 26/27; E53, E43, E45, E70, E71, E72 → 29; E54 → 30.
- E56–E60, E63–E69, E73–E76, E78 → 28. E79 → 28b. E61 (river flow) → water redone in 47a/49.
- E83 (D151), E84 (Character track), E86 → 38. E85 resolved on the Skyforge side.
- E77 → 3e80c5a5. E48, E78 → 2bcceba2. E63 → a8ba22f2, 22344db2.
- 49h: E88, E89, E90, E91 (stampNoCollide, 49h.10), E94, E95, E96, E97, E98, E99, E101, E102, E103, E105, E106.
- E100: works as documented (plants keep off Static props; mark the props Static).

**Temporal**
- G1 (Character track), G2 (D155), G3, G5 → closed by Temporal.
- G4, G6, G12 → 49f and earlier. G11, G27 → 39b.6e, 49f.15.
- G16, G17, G21–G25, G29, G30 → 49f-a. G31 → 49f.9 / 49f.1. G18, G28 → 49f.13 / 49f.14.
- G26 → 49g. G19, G35 → 49h-a/49h-s (KTX2 by material, slot pool). G32, G34 → 49h.8 / 49h.6.
- G13 (lit fog / slab march), G15 (scripted fog volumes) → 51 (recheck: shafts through gaps).
- G50 (far forests as blobs) → 52 (props and plants through the mesh rings, far woods format 6; recheck).

**TOP Reborn**
- N1, N2, N3, N5, N7, N8, N10, N11, N13 (no packet loss, by design), N14 → phase 54 (`docs/manual/features/online.md`).

**Demo**
- TL-DEMO-01 (heightmap import, 49f.11). TL-DEMO-03 (staged start, `ready`, 49f.5). TL-DEMO-05 (explained, docs).
- KTX2-only voxel textures (re-imported). Far crowns as floating cells → 52.

## 4. OBSOLETE / not engine / UNCLEAR (compact)

**Obsolete: retired in 48 (block layers, terrain, architecture, kits) or declined as game-owned**
- Sprout TL-REQ-29, -30: shell scene list; declined in 38, game flow is the game's.
- Sprout TL-REQ-31…35: block-layer 2D collision, block questions, collision-only block, one-sided edge pieces, scatter-rule material.
- Sprout's question on static kit batching and movers (block-kit era).
- Skyforge E8, E39, E40, E52, E55, E80, E81, E82 (blocks, terrain, painted terrain, instance brush on terrain); E62 (game side).
- Temporal G7, G8, G9, G10, G14, G20 (block/terrain era; G9's substance lives on as item 1 above).

**Not engine**
- Demo TL-DEMO-02 (scan reads drafts: use dot-folders).
- TL-DEMO-04 (software adapter not a target).
- Spline cells kept as hand edits (by design).
- Backend SIGTERMs from outside (host; see item 7).
- Orbit in headless Play (did not reproduce).
- Wetness look and bend trails (owner's eyes).

**UNCLEAR**
- Sprout TL-REQ-38, questions never answered:
  - where a roof plane lies (docs);
  - is the 45° limit `<` or `<=`;
  - kit pieces have no LODs (by design);
  - should an object with its own (one-way) collider skip the stamp by default. Partly met by E91's explicit
    `stampNoCollide`; the default stays stamped.
- Skyforge E92 (Static props unseen; not reproduced in 49h.4) and E93 (script paint redraw; test passes): both wait for
  Skyforge's recheck.
- TOP sections to come (not filed yet):
  - C, modular skinned characters on one skeleton;
  - W, world from heights plus a walkable mask, weather;
  - U, drag-drop slot grids, movable windows, chat;
  - F, effects by id on bones, pooled;
  - S, script scale vs 64 KiB per file / 16 files per script.
- Demo TL-DEMO-06 (texture copy warning, not reproduced).
- Demo "hydroflattened lake writes no water" (the level fill fills only open cells over a partial cell).
- Demo one-stroke chunk budget (341 chunks).
- Demo large-publish revision races (worked around with the library stage).
