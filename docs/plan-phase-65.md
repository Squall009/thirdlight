# Plan — phase 65: sprites in a 3D world (HD-2D / 2.5D)

**Status: PROPOSED 2026-12-22. Not approved, not reviewed, nothing built.** Written from a read of `main` at
`1430c8968` with another session's uncommitted renderer work in the tree. Nothing was run or measured: every statement
about looks or cost below is a question for 65.0 unless it names a source. Sizes are S / M / L, not days.

## 1. Where this comes from

The owner wants to make 2.5D games: pixel-art characters standing in lit 3D scenes, with towns, field and turn-based
battles, and cutscenes. He does not want the separate 2D mode back (charter: 2D and 2.5D are a constrained case of the
same 3D simulation). So this phase adds sprites to the one engine: no second renderer, scene kind, physics or editor.

**Aim.** A sprite character is an ordinary object: imported, placed, animated, lit, shadowed, saved and exported like a
model, with pixels that stay sharp at every quality level.

**Generic only.** The engine learns sprites, sheets and picture settings. Battle rules, parties, inventories,
encounters and follower behaviour belong to games, or to a script kit in its own repo. No game's name, art, file format
or rules enter the engine. Fixtures are test patterns made by a script (numbered cells, checkerboards, direction
arrows): they show a wrong frame, a bled edge or an uneven pixel better than finished art does.

## 2. What the read found

| Fact | Where | What it means here |
|---|---|---|
| No sprite component; `materialParams` needs a model, box, instance set or spline | reference, objects and `components-rendering-1` | A sprite today is a flat model with a hand-made material |
| The `animator` component needs a `model` | reference, `components-animation` | Its state machine cannot drive sprite frames |
| Material graphs have nearest sampling and a Flipbook node: a uniform grid, at most 64 × 64, no margins, no frame times | `material-graph-kinds.ts:357`, `:437`; `material-graph.ts:1119` | Enough for the proof (65.0), not for trimmed sheets |
| Nearest sets both filters to plain nearest, no mips | `sampler-texture.ts` `samplerCopy` | Sharp when enlarged; expected to shimmer when made small |
| Scripts set per-object material values with no recompile; a texture value makes a compiled copy | manual, material graphs, "Material parameters from scripts" | Frames by value are cheap; a sheet swap by texture override is not |
| KTX2 colour is ETC1S, normal and data are UASTC: all lossy. A PNG imported with no encoding stays a PNG | decision 0006; manual, assets | Sheets need a lossless route that is the default for them |
| Low and medium draw at 0.667 with TAAU; high uses TAAU at the project's scale. A look with `antialias: none` keeps none; a project may list its own levels | `quality-levels.ts:516`, `:554`, `levelPost` | A project can already avoid the softening; nothing names or explains that choice |
| TAAU follows surface motion; a new sprite frame on a still quad has none | `motion-vectors.ts`, `post-taau.ts` | Old frames may ghost inside the neighbourhood clip. Unproven: 65.0 looks |
| Depth of field: one fixed focus distance, off at low and medium by default, no way to spare an object | `environment-nodes.ts:450`, `materials.ts:1244` | Characters off the focus distance blur |
| Copies, sets, plants and impostors are rows of one culled-instance table | `voxel-engine.md` §6 row 6 | Sprites that share a sheet are rows there, never a new instance path |
| Effects have billboards and flipbooks | manual, effects | Hit sparks and magic exist; their sampling at pixel scale is unchecked |
| Barrier voxels are undrawn, collide and block walkers; whole stamped prop cells are walked round | `role-traits.ts`; manual, voxel edits, props and plants | Static blocking is solved. Only moving bodies are outside `findPath` |
| Audio loops whole files; no loop points found. Tracks over 60 s stream through a media element by default | `game-host` `audio.ts`; manual, audio | Intro-then-loop music needs a new option and a gapless route |
| Transitions offer a plain colour fade | manual, scenes and cameras | No wipe, shatter or mosaic |
| UI images: no pixel option; the 9-slice canvas smooths at high quality | `ui-slice-canvas.ts:371` | Frames, icons and portraits soften when scaled |
| Dialogue lines have stable ids "a future string table uses"; none is read | manual, dialogue | The key exists, the table does not |
| Fine cut-outs vanish with distance | D1300, open | Affects foliage and far sprites |

## 3. The design

Foundations: §6 row 6 (culled-instance table) for drawing, row 7 (budgets, profiler) for cost, the shared content
import, the simulation's fixed step, the existing post stack. No new instance path, clock, window or budget.

### R1. Sprite sheet (content)

- Names one colour texture and optional normal, packed (occlusion, roughness, metalness) and emissive textures of the
  same layout.
- **Frames**: rectangle, trim offset, untrimmed size. **Pivot**: per sheet, overridable per frame (the feet).
  **Pixels per metre**: per sheet.
- **Animations**: named; ordered frames each with its own duration; loop, once or ping-pong; events on a frame.
- **Directions**: an animation holds 1, 2, 4 or 8, each its own frames or a mirror of another. A mirrored direction
  flips the normal map's X too.
- Import from an image plus a documented JSON layout, or by grid slicing in the editor. The JSON is the engine's own
  and versioned; converters from other tools live in game repos.
- Lossless by default. Import warns about frames without enough padding, rectangles outside the image and maps of a
  different size. No cap on sheets, frames or animations; the texture edge limit applies.

### R2. Sprite component (object)

- Fields: sheet, animation, direction (fixed, from movement, or from script), speed, tint, flash colour and amount,
  opacity cut-off, casts and receives shadows, facing mode, focus exemption (R6).
- **Facing modes**: upright and turned to the camera about Y (default), fully to the camera, fixed in the world.
- Direction from movement is chosen relative to the camera's heading, with hysteresis at the borders.
- Stands on its pivot; needs no collider, model or animator. Works on prefabs, with `controller`, sockets, timelines,
  save sections and as a see-through subject.
- **Recolour**: an optional palette row (indexed colour sheet plus palette texture), so variants share one sheet.

### R3. Playback (simulation)

- Runs on the fixed step, in the worker and the page alike; in the digest, replays and saves.
- Scripts: play, queue, stop, set direction and speed, read animation, frame and time. Frame events arrive in
  `ctx.events` like clip events. Matching visual-script nodes and a timeline track.
- State machines: extend the animator so a state may name a sprite animation, rather than write a second one.

### R4. Drawing

- Sprites sharing a material and sheet draw together as rows of the culled-instance table; per-row values are frame
  rectangle, trim, tint, flash, palette row and mirror. A frame change writes a row and compiles nothing.
- Cut-out, depth-tested and depth-writing, so walls and other sprites sort by depth. Soft edges are out (§9).
- Sampling is sharp when enlarged (even texels, edges smoothed within one screen pixel) and stable when made small,
  never reading past the frame's rectangle.

### R5. Shadows and light

- The shadow pass turns the quad to the light about Y, so side light casts the full silhouette. It uses the frame shown.
- The figure must not shadow itself in bands or lose contact at its feet.
- Lit by the sun, lamps, probes and the light volume as a cut-out surface; normal map optional. A **light wrap** value
  softens the hard flip a flat quad shows as a lamp passes behind it.

### R6. Picture

- **Crisp picture**: a project setting that applies to every quality level: full render scale, no temporal upscaling,
  no dynamic resolution. Quality levels then trade shadows, lighting and effects, not sharpness.
- If 65.0 shows full scale is too dear at low: draw the world scaled and sprites at full scale. Decide on numbers.
- **Focus**: depth of field may follow the live camera's target, and marked sprites stay sharp with no halo. Allowed
  at low and medium where the project turns it on, its cost reported.
- **Camera step**: optional snapping to whole texels at the target's distance, for `track` and `fixed` cameras.

### R7. Editor

- Sheet editor on the existing asset and preview parts: slicing, pivot, frame times, events, directions, playback, and
  a view of padding problems. Drag a sheet into the Scene view to place a sprite.
- The Scene view draws sprites as Play does and can play their animation. All edits are commands: undo and MCP work.

### R8. Presentation

- **Music loop points**: start and end on an audio asset, gapless, for long tracks too.
- **Screen transitions**: a wipe driven by a greyscale mask, a mosaic and a dissolve between the old and new picture,
  for scene loads, mode switches and timelines. A project may supply the mask.
- **Pixel UI**: an image and style option for nearest scaling, 9-slice included, and whole-number UI scale.
- **String tables**: a table per language for dialogue ids and UI text keys, a fallback language, a script lookup, and
  a report of missing entries.

### R9. Moving bodies on paths

`findPath` stays voxels only. Add an optional set of moving discs a query avoids, so characters do not walk through
each other. Lowest priority; games can steer round bodies today.

## 4. Formats

New and versioned: sprite sheet content, sprite component, string table. Added optional fields: animator state,
audio asset options, transition kind, UI image and style, render settings, camera. Canonicalizers rebuild field by
field: each new field is added there and has a round-trip test. No converters; nothing existing changes meaning.

## 5. Items (the contract)

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.0 | Proof with today's features, in a scratch project | – | S | The §6 pictures and numbers are recorded and R4–R6 confirmed or changed |
| 65.1 | R1 sheet: format, commands, import, checks | 65.0 | M | A trimmed, padded, multi-direction sheet round-trips; each bad sheet is refused or warned by name |
| 65.2 | R2, R3 component and playback, page and worker | 65.1 | L | Exact step counts per frame; same digest in both; a save restores mid-animation; events fire once |
| 65.3 | R4 drawing as table rows | 65.2, renderer free | L | Frame changes compile nothing; sprites of one sheet share draws; culling and sorting correct |
| 65.4 | R5 shadows and light | 65.3 | M | Silhouette holds with the sun at 0°, 45° and 90° to the view; no banding |
| 65.5 | R6 crisp picture, focus, camera step | 65.3 | M | Texels are even at 720p, 1080p and 4K at every level; a marked sprite is sharp in front of blur |
| 65.6 | R7 editor | 65.2 | L | A sheet becomes a walking character with no script or material graph |
| 65.7 | Animator states and timeline track | 65.2 | M | Idle, walk and action run from one controller; a cutscene plays a sprite |
| 65.8 | R8 loop points and pixel UI | – | S | The loop has no gap at the join; UI texels are even at whole scales |
| 65.9 | R8 transitions | renderer free | M | Each kind runs over a load with no empty or stale frame |
| 65.10 | R8 string tables | – | M | Language switches at run time; missing entries are listed |
| 65.11 | D1300 coverage-keeping mips | – | S | A 45 % mask keeps its coverage down the mip chain |
| 65.12 | R9 moving bodies on paths | – | M | Two walkers in a corridor wide enough for both pass each other |
| 65.13 | Manual, starter scene, export check | all | S | The starter runs from an export with the backend stopped |

**Suggested split.** 65a: 65.0–65.5, the look. 65b: 65.6, 65.7, 65.13, the workflow. 65c: 65.8–65.12, presentation;
its items are independent of each other. If time runs short, drop from the end of 65c.

**Start condition.** 65.3, 65.4, 65.5 and 65.9 change files another session is editing on 2026-12-22 (adapter frame,
culling table, cached shadow, render graph). They wait until that work is merged. 65.0–65.2, 65.8 and 65.10 do not.

## 6. Bench and pictures (recorded, never gating)

One test room: ground, a wall with a doorway, stairs, a lamp, the sun, barrier cells round props; pattern sprites.
Measured at the display cap on this host's Iris Xe, low tier; medium and high are "unverified on target hardware".

1. The engine's low, medium and high against a custom level at full scale with no anti-aliasing.
2. A sprite standing and changing frame at 8 a second under TAAU: is there a ghost?
3. Camera pan at walking speed: shimmer near and far.
4. Sun at 0°, 45° and 90° to the view: shadow shape, contact and banding.
5. 1, 50 and 200 sprites on one sheet, then 50 on 10 sheets: draws, page time, GPU time, memory.
6. Depth of field on and off at low: GPU time.

## 7. Risks

- **Full scale at low may miss 30 Hz.** The largest open question; R6 names the fallback. Settle it before 65.5.
- **Turning the shadow quad** differs from the drawn quad: wrong contact shadows, and cached static shadows cannot hold
  an animating figure. Sprites are moving casters.
- **Several lights**: the quad turns per shadowed light, so each light's pass places it on its own.
- **A flat figure meets 3D**: a camera-turned quad can cut into a wall it stands beside. Try a small depth bias toward
  the camera, bounded by the collider's radius.
- **Lossless sheets with maps are large**: they count against the texture budget and do not stream (only KTX2 does).
  Report sizes at import.

## 8. Owner decisions (what he would notice in a game)

| # | Question | Default |
|---|---|---|
| 1 | Sharp pixels at every quality level, even if low then has simpler light and shadow? | Yes |
| 2 | Do figures turn to the camera or stay fixed in the world? | Turn, upright; fixed is a choice per object |
| 3 | Blurred backgrounds at low, if the frame time allows? | Off at low, a project may turn it on |
| 4 | Build 65c now, or after a first game scene exists? | After 65a and 65b |
| 5 | Turn-based rules, party and inventory: a shared script kit in its own repo? | Yes, outside the engine |

## 9. Left out

A 2D renderer, 2D scenes or 2D physics; tile maps (voxel worlds and models make the ground); soft-edged sprites;
skeletal 2D animation; an orthographic game camera; importers for any particular game's or tool's files; game rules;
making art.

## 10. Questions for the independent reviewer (architecture)

1. Is a sheet a content record naming texture assets, or a new asset kind?
2. Do sprite rows fit the culled-instance table as it stands after the current renderer work, given that they move and
   change values often?
3. Extending the animator to sprite states: one controller kind with two state kinds, or a controller per kind?
4. Is the shadow quad's turn a vertex stage chosen per pass, and does the program warmer build it ahead?
5. Can focus exemption use an existing scene-pass target, or does it need a new one, and at what cost at low?

## 11. Progress

| Item | State |
|---|---|
| 65.0–65.13 | not started; the plan waits for review and the owner |
