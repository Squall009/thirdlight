# Plan — phase 65: sprites in a 3D world (HD-2D / 2.5D)

**Status: PROPOSED 2026-12-22, SPLIT 2026-12-24 by the owner** into a proof (65.0) that ends with a stop, 65a (a
working sprite) and 65b (the workflow), to be done without direct access to the owner's hardware (§6). The design is
not reviewed and nothing is built. The phase waits for Low 60 (`docs/briefs/low-60.md`).

Written from a read of `main` at `1430c8968`; the split from a read at `c1c10ab13` and a first trial without a
graphics card (§6). A statement about looks or cost below is a question for 65.0 unless it names a source. Sizes are
S / M / L, not days.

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
| Low and medium draw at 0.667 with TAAU; high uses TAAU at the project's scale. That scale and dynamic resolution are only defaults under the project's own | `quality-levels.ts:516`, `:559`; `quality-control.ts` `apply` | `antialias: none` in the look, `render_scale` 1 and `dynamic_resolution` 0 already draw sharp pixels at low (tried, §6); nothing names or explains that choice |
| With that choice the 3D world's edges are multisampled only while the look has no post effect; the post stack draws without samples | `environment.ts:1143` | With a colour grade the world's edges are stair steps (tried, §6); by the code, with bloom, depth of field or a fog volume too |
| A game view draws one pixel per CSS pixel unless its level raises it (`pixelRatio`, 1–2) | `environment.ts:221` | On a display scaled to 125 or 150 % the browser enlarges the finished picture and softens it (tried, §6) |
| TAAU follows surface motion. A pixel that reports none takes 2.5 % of each new frame; the rest is the old picture, held to the colours around it | `motion-vectors.ts`; `post-taau.ts` `TAAU_CURRENT_WEIGHT` | A new sprite frame on a still quad leaves the old colours at its texel edges for several frames (tried, §6). A still camera with no animated material holds its picture by another rule (`TemporalUpscaleNode`): not tried |
| Rows of the culled-instance table report no motion: a copy's previous place is its present one. A row's 16 values are all in use | `copy-rows-draw.ts:239`, `copies-gpu.ts:228`; `copy-rows-rule.ts` `COPY_ROW_FLOATS` | A walking sprite drawn as a plain row has torn edges under TAAU (tried, §6), and its frame, tint and mirror need room the row does not have |
| Depth of field: one fixed focus distance, off at low and medium by default, no way to spare an object | `environment-nodes.ts:450`, `materials.ts:1244` | Characters off the focus distance blur |
| Copies, sets, plants and impostors are rows of one culled-instance table | `voxel-engine.md` §6 row 6 | Sprites that share a sheet are rows there, never a new instance path |
| Effects have billboards and flipbooks | manual, effects | Hit sparks and magic exist; their sampling at pixel scale is unchecked |
| Barrier voxels are undrawn, collide and block walkers; whole stamped prop cells are walked round | `role-traits.ts`; manual, voxel edits, props and plants | Static blocking is solved; only moving bodies are outside `findPath` (§9) |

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
- **A row that moves or changes its frame leaves no old picture behind.** Where the level draws with temporal
  upscaling, the row reports where it was, and the pixels whose frame changed take the new picture. Copies that stand
  still must pay nothing for it. The reviewer says how (§10, 2) before 65.3 starts.
- Cut-out, depth-tested and depth-writing, so walls and other sprites sort by depth. Soft edges are out (§9).
- Sampling is sharp when enlarged (even texels, edges smoothed within one screen pixel) and stable when made small,
  never reading past the frame's rectangle.

### R5. Shadows and light

- The shadow pass turns the quad to the light about Y, so side light casts the full silhouette. It uses the frame shown.
- The figure must not shadow itself in bands or lose contact at its feet.
- Lit by the sun, lamps, probes and the light volume as a cut-out surface; normal map optional. A **light wrap** value
  softens the hard flip a flat quad shows as a lamp passes behind it.

### R6. Picture

- **Sharp picture** (65.5): one project setting, off unless a game turns it on, that holds at every quality level: full
  render scale, no temporal upscaling, no dynamic resolution. Quality levels then trade shadows, lighting and effects,
  not sharpness. It is one name for settings that exist, plus the two things they leave out (§2):
  - *The display's own pixels*: one drawn pixel covers a whole number of them, enlarged without smoothing, so a
    display scaled to 125 or 150 % is sharp too.
  - *The 3D world's edges*: smoothed without touching the sprites, or left as stair steps. The owner sees both in
    65.0's pictures (§8, 6); the reviewer says what smoothing them takes (§10, 6).
- Without the setting a sprite is as soft as the world around it, and still shows no torn edge and no old frame (R4).
- **Focus** (65.14): depth of field may follow the live camera's target, and marked sprites stay sharp with no halo.
  Allowed at low and medium where the project turns it on, its cost reported.
- **Camera step** (65.14): optional snapping to whole texels at the target's distance, for `track` and `fixed` cameras.

### R7. Editor

- Sheet editor on the existing asset and preview parts: slicing, pivot, frame times, events, directions, playback, and
  a view of padding problems. Drag a sheet into the Scene view to place a sprite.
- The Scene view draws sprites as Play does and can play their animation. All edits are commands: undo and MCP work.

R8 (presentation) and R9 (moving bodies on paths) left the phase on 2026-12-24 (§9).

## 4. Formats

New and versioned: sprite sheet content, sprite component. Added optional fields: render settings (65a); animator state,
timeline track, camera (65b). Canonicalizers rebuild field by field: each new field is added there and has a round-trip
test. No converters; nothing existing changes meaning.

## 5. Items (the contract)

### The proof, then a stop

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.0 | Proof with today's features, in a scratch project, drawn without a graphics card | – | S | §6's pictures and counts are recorded, R4–R6 are confirmed or changed by them, and the reviewer has answered §10, 2 and 6. **Then stop**: the owner looks at the pictures and says go |

### 65a. A working sprite: import, place, animate, light, export

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.1 | R1 sheet: format, commands, import, checks | 65.0 and the owner's go | M | A trimmed, padded, multi-direction sheet round-trips; each bad sheet is refused or warned by name |
| 65.2 | R2, R3 component and playback, page and worker | 65.1 | L | Exact step counts per frame; same digest in both; a save restores mid-animation; events fire once |
| 65.3 | R4 drawing as table rows | 65.2, renderer free | L | First, by itself: one row that walks and changes frame under temporal upscaling, with the camera still and moving, shows no torn edge and no old frame in a strip of frames. Then: frame changes compile nothing; sprites of one sheet share draws; culling and sorting correct |
| 65.4 | R5 shadows and light | 65.3 | M | Silhouette holds with the sun at 0°, 45° and 90° to the view; no banding |
| 65.5 | R6 sharp picture | 65.3 | S; M if the 3D edges are smoothed | Texels are even at 720p, 1080p and 4K and on a display scaled to 150 %, at every level; a project without the setting draws as before |
| 65.15 | Manual pages and export check for 65a | 65.1–65.5 | S | The manual tells how to make and place a sprite; a scene with sprites runs from an export with the backend stopped |

### 65b. The workflow

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.6 | R7 editor | 65.3 | L | A sheet becomes a walking character with no script or material graph |
| 65.7 | Animator states and timeline track | 65.2 | M | Idle, walk and action run from one controller; a cutscene plays a sprite |
| 65.14 | R6 focus and camera step | 65.3, renderer free | M | A marked sprite is sharp in front of blur with no halo; a slow pan moves the picture by whole texels at the target's distance |
| 65.13 | Manual, starter scene, export check | 65.6, 65.7, 65.14, 65.15 | S | The starter runs from an export with the backend stopped |

65.14 and 65.15 are new numbers for what the split divided: 65.14 was in 65.5, and 65.15 is 65.13's share of 65a.
65.8–65.12 left the phase (§9). Each part closes by the lean rules (owner, 2026-12-10): one `tools/gate.sh check` before
its merge, no close review, acceptance page or phase run.

**Start condition.** The phase waits for Low 60 (owner, 2026-12-24). 65.3, 65.4, 65.5 and 65.14 change renderer files
that other sessions are changing too (frame, culling table, shadows, render graph); "renderer free" means that work is
merged. 65.0 changes no engine file and measures no speed, so it could run earlier if the owner says so.

## 6. Proof and checks without the owner's hardware

The work runs in a container without a graphics card. The browser draws there in software: the picture comes out, but
far too slowly to time (59 to 104 ms a frame for a nearly empty scene at 1280 × 720).

| Question | Answered here | How |
|---|---|---|
| Looks: even texels, old frames, shimmer, shadow shape, halo | Yes, as drawn in software | Pictures, and the blended pixels counted in them |
| Counts: draws, programs built, texture memory | Yes | The page's diagnostics |
| Behaviour: playback, digest, saves, export | Yes | Unit tests, the boot check, an export with the backend stopped |
| Speed: frame rate, GPU time, page time | **No** | "Unverified on target hardware" until someone measures it (owed, below) |

**Rules**

- One drawn frame for each 1/60 s of game time, however long the drawing takes: a page script holds the browser's
  clock and moves it on a step at a time (tried: the simulation made exactly two steps a frame, with no engine
  change). A strip of frames then shows what a player at 60 Hz sees one after another.
- The level and its scale are pinned (`?quality=`, `?renderScale=`, `?dynamicResolution=off`); otherwise dynamic
  resolution follows the slow software frames down.
- Every picture is marked "software rendering". It answers its question and never stands for the product's look.
- No speed measured here is written down as a result: a number is an estimate with its source, or it is missing.
- The repo's check runs there without its memory cap: `TL_GATE_CAPPED=1 TL_VITEST_WORKERS=3 tools/gate.sh check`, about
  17 minutes. The boot check wants the container's Chromium under the folder name the repo's Playwright looks for
  (`PLAYWRIGHT_BROWSERS_PATH`). On 2026-12-24, with no code changed, build, lint and boot check were green and 9 of
  1,333 unit test files red: `world-host-grids`, `walk-graph-links`, `memory3d`, `media-inspect`, `staging` (no
  systemd), and `voxel-props`, `external-change-read-errors`, `ownership-liveness` and `recovery-snapshots` (they take
  away file permissions, which root ignores). Any other red is a new fault.

**What 65.0 records.** One test room, made by a script so that anyone can take the pictures again: ground, a wall with a
doorway, stairs, a lamp, the sun, barrier cells round props; pattern sprites on flat models with a Flipbook material.

1. A sprite standing, walking and changing frame at 8 a second, with the camera still and moving: strips of frames at
   low, medium and high as they are, against the sharp settings.
2. The same with no motion reported, which is what a table row does today.
3. Camera pan at walking speed: shimmer near and far.
4. The 3D world's edges beside a sprite with the sharp settings, with and without a post effect.
5. The sharp settings on a display scaled to 150 %.
6. Sun at 0°, 45° and 90° to the view: shadow shape, contact and banding.
7. 1, 50 and 200 sprites on one sheet, then 50 on 10 sheets: draws, programs and texture memory.
8. Depth of field with a sprite before and behind the focus distance: blur and halo.

**First readings** (2026-12-24, software rendering, an export at low, 1280 × 720, a checked pattern at 3 screen pixels a
texel). Share of the pixels inside the figure that are blended from two texels:

| Figure | Low as it is | Sharp settings |
|---|---|---|
| Standing | 41–53 % | 0 % |
| Walking at 1.5 m/s as an ordinary object | 56–66 %, soft but regular | 0 % |
| Walking with no motion reported | 46–64 %, torn edges | 0 % |

- After a frame change at low the old colours stay at the texel edges for 6 to 8 drawn frames; an animation of 8 frames
  a second changes every 7.5. With the sharp settings nothing is left of them in the first new frame.
- The sharp settings on a display scaled to 150 %: 37 % blended.
- The sharp settings and the 3D world's edges: smoothed in a look without post effects, stair steps with a colour grade.

**What the sharp picture may cost: an estimate, not a measurement.** GPU times recorded on the Iris Xe, times the pixels
full scale adds (2.25 times those of 0.667, 1.38 times those of 0.85), as if all of the time grew with them. Shadows do
not, so this is the high side; smoothing the 3D edges, or a scaled display's own pixels, would come on top. As a check:
from medium (0.667) to high (full scale) the town's near and far surfaces took 2.0 times as long.

| Recorded | As drawn | At full scale, at most | Reads as |
|---|---|---|---|
| Two game zones, low | 3.4 and 3.7 ms | 7.6 and 8.4 ms | holds 60 |
| The same zones, medium | 8.3 and 11.0 ms | 18.8 and 24.6 ms | misses 60, holds an even 30 |
| The 8 km town, low | 10.8 ms | 24.3 ms | misses 60, holds an even 30 |
| The busy plaza, medium at 0.85 | about 43 ms | about 59 ms | misses 30, as it does at 0.85 |

Sources: `docs/requests/top-reborn-client-2026-12-19.md` (Shaitan and Icicle), `docs/plan-phase-53.md` §9 (53.0),
`docs/briefs/low-60.md`. As a rule of thumb the sharp picture should hold 60 at low where a scene's GPU time today is
under about 7 ms, and an even 30 at medium where it is under about 15 ms.

**Owed on the Iris Xe.** Nothing in the phase waits for these. An export opened with `?capture=60` saves its timings to
a file every minute (manual, profiler), so whoever runs one on such a machine can pass the numbers on.

| Owed | If it comes out badly |
|---|---|
| The sharp picture at low (60) and medium (an even 30), against the same scene without it | Its hint says what it costs; drawing the world scaled and only the sprites at full scale gets a plan of its own |
| 200 sprites on one sheet at low: page and GPU time | The row writes get an item of their own |
| Focus at low: GPU time | It stays off at low and its hint says what it costs |
| A look at an exported scene on a real graphics card | What differs from the pictures is a defect |

## 7. Risks

- **The sharp picture may miss its frame rate**, and nobody will have measured it when it is built. So it is off unless
  a game turns it on, the manual gives the estimate as an estimate, and the measurement stays owed (§6).
- **Rows that move**: a row has no room for a previous place or a frame. Widening every row would cost every copy in
  every world; the answer to §10, 2 must not.
- **Software pictures** can differ from a graphics card's in filtering and rounding. They settle which way is right, not
  the last look.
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
| 1 | Sharp pixels at every quality level, even if low then has simpler light and shadow? | Yes, as a setting a game turns on; off by default since the split, because its frame rate can't be measured here (§6) |
| 2 | Do figures turn to the camera or stay fixed in the world? | Turn, upright; fixed is a choice per object |
| 3 | Blurred backgrounds at low, if the frame time allows? | Off at low, a project may turn it on |
| 4 | Build 65.8–65.12 now, or after a first game scene exists? | **Decided 2026-12-24**: they left the phase; small batches when a game needs them |
| 5 | Turn-based rules, party and inventory: a shared script kit in its own repo? | Yes, outside the engine |
| 6 | Beside sharp sprites, are the 3D world's edges smooth or stair steps? | Smooth, unless 65.0's pictures or the reviewer's answer say otherwise |

## 9. Left out

A 2D renderer, 2D scenes or 2D physics; tile maps (voxel worlds and models make the ground); soft-edged sprites;
skeletal 2D animation; an orthographic game camera; importers for any particular game's or tool's files; game rules;
making art; drawing the world scaled and only the sprites at full scale (only a measurement on the Iris Xe can ask for
it, §6).

**Left the phase on 2026-12-24** (owner), each a small batch when a game needs it, in `docs/roadmap.md` under "Noted for
after the merge": music loop points and pixel UI (was 65.8), screen transitions (65.9), string tables (65.10),
coverage-keeping mips, D1300 (65.11), moving bodies on paths (65.12).

## 10. Questions for the independent reviewer (architecture)

1. Is a sheet a content record naming texture assets, or a new asset kind?
2. Do sprite rows fit the culled-instance table as it stands after the current renderer work, given that they move and
   change values often, that a row's 16 values are all in use, and that a row tells temporal upscaling it stands still?
   What makes a row that walks or changes frame leave no old picture (a previous place per moving row, a mark on the
   changed pixels, or both), at no cost to rows that stand still? **65.3 waits for this answer.**
3. Extending the animator to sprite states: one controller kind with two state kinds, or a controller per kind?
4. Is the shadow quad's turn a vertex stage chosen per pass, and does the program warmer build it ahead?
5. Can focus exemption use an existing scene-pass target, or does it need a new one, and at what cost at low?
6. With the sharp picture, what can smooth the 3D world's edges once a look has post effects: multisampling kept under
   the post stack, or another way that leaves sprites alone? What would it cost at low? **65.5 waits for this answer.**

## 11. Progress

| Item | State |
|---|---|
| 65.0 | not started (a first trial of its method is in §6); waits for Low 60 |
| 65a: 65.1–65.5, 65.15 | not started; waits for 65.0 and the owner's go |
| 65b: 65.6, 65.7, 65.14, 65.13 | not started; waits for 65a |

## 12. Decision log

- **2026-12-24, owner**: the phase is split as proposed (a proof and a stop, a working sprite, the workflow; 65.8–65.12
  as small batches later), and the work is done without direct access to the owner's hardware.
- **2026-12-24, what follows from it** (the session that wrote the split; the owner may change it): the proof was to
  show whether the sharp picture holds its frame rate, and without the hardware it can't. So the setting is built in
  65a but off by default, with its frame rate owed (§6). 65.5 keeps the sharp picture; focus and the camera step became
  65.14. 65.6 now follows 65.3, not 65.2: its Scene view draws sprites as Play does.
