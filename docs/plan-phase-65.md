# Plan — phase 65: sprites in a 3D world (HD-2D / 2.5D)

**Status: BUILT and merged 2026-12-25** (pull request 5, after pull request 7, at the owner's word). Proposed 2026-12-22,
split 2026-12-24 into a proof (65.0), 65a (a working sprite) and 65b (the workflow); all of their parts are done, as the
owner asked on 2026-12-25: in a row, without a stop after the proof and without waiting for Low 60. It was done without
direct access to the owner's hardware: what §6 lists as owed is still to be measured there. An independent reviewer has
answered §10; §3 is written as those answers have it.

Written from a read of `main` at `1430c8968` and `c1c10ab13`. A statement about looks or cost names its source: §6's
pictures, or a figure recorded elsewhere. Sizes are S / M / L, not days.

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

A **content record in a file of its own** that names texture assets, like a dressing; not a new asset kind (§10, 1).

- Names one or more colour textures (**pages**, so frames are not bound to one texture's edge limit) and optional normal,
  packed (occlusion, roughness, metalness) and emissive textures of the same layout, page by page.
- **Frames**: page, rectangle, trim offset, untrimmed size. **Pivot**: per sheet, overridable per frame (the feet).
  **Pixels per metre**: per sheet.
- **Animations**: named; ordered steps, each a frame and its own duration; loop, once or ping-pong; events on a step.
- **Directions**: an animation holds 1, 2, 4 or 8, each its own frames or a mirror of another. All directions share the
  steps' durations and events, so turning the camera changes neither timing nor events. A mirrored direction flips the
  normal map's X too.
- Frames and steps are stored as short rows, not named fields: a sheet of 2,000 frames is then about 116 KiB (381 KiB
  with names; the reviewer's arithmetic). Edits are small commands (`editSpriteSheet` with ops and their inverses), a
  grid is sliced by one small command the backend expands, and a whole sheet comes in from a `<name>.spritesheet.json`
  in the game's folder through the resource import that exists. That JSON is the record itself, versioned; converters
  from other tools live in game repos.
- Lossless by default. Frames need no empty pixels between them: the engine reads no pixel outside a frame's rectangle
  (R4). Only a compressed image spreads one frame's colours into the next, by its blocks of 4 × 4 pixels. Problems
  names frames that share a block, maps of a different size, and a texture that is missing or has another shape than the
  frames were cut from; none of these keeps the project from opening. A bad record is refused. No cap on sheets,
  frames or animations.

### R2. Sprite component (object)

- Fields: sheet, animation or one frame held, direction (as the object is turned, from movement, or one side to every
  view), speed, a random start, tint, flash colour and amount, opacity cut-off, light wrap, palette row, casts and
  receives shadows, light layers, facing mode, always in focus (R6).
- **Facing modes**: upright and turned to the camera about Y (default), fully to the camera, fixed in the world.
- The simulation keeps the figure's heading in world terms; which direction's frames that shows is worked out per view
  from the camera's heading, with hysteresis at the borders.
- Stands on its pivot; needs no collider, model or animator. Works on prefabs, with `controller`, sockets, timelines,
  save sections and as a see-through subject.
- **Recolour**: an optional palette row (indexed colour sheet plus palette texture), so variants share one sheet.

### R3. Playback (simulation)

- Runs on the fixed step, in the worker and the page alike, in whole numbers (milliseconds times steps a second), so a
  frame of 100 ms lasts exactly the same steps every time; in the digest, replays and saves.
- Scripts (`ctx.sprite(id)`): play, queue, stop, show one frame, set direction, heading, speed and sheet, read
  animation, step and time; the look with `ctx.entity(id).set('sprite', …)`. Events arrive in `ctx.events` like clip
  events. Matching visual-script nodes (made from the same declarations) and a timeline track (65.7).
- State machines (65.7): one animator controller kind with a new kind of state that names a sprite animation; a
  controller is all model clips or all sprite animations. Changes of state are cuts. Frame and time stay in the sprite's
  own playback; the animator sets the animation and its speed and is its owner where an object has both.
- An animation or frame the sheet lacks is a Problems row and one warning, and the sheet's first picture stays. A side
  it lacks shows the nearest it has.
- The page gets only the sprites whose picture changed in a frame.

### R4. Drawing

- A sprite is one quad mesh that the automatic batches join as a third kind of member, built like the skinned one
  (§10, 2): its matrix stays in the instance columns, a row number rides beside it, and its own values (frame rectangle,
  trim, tint, flash, palette row, mirror, cut-off) live in one texture of sprite rows. Sheets share one program.
  A frame change writes a row and compiles nothing; a sprite that stands still writes nothing.
- The quad turns to the camera in the vertex stage, so a turning camera writes no row either.
- **A sprite that moves or changes its frame leaves no old picture behind.** Its row holds where it was drawn last, so
  it reports its motion. Beside the motion, in a value of the motion target nothing uses today, it says how fresh its
  picture is: 1 on the frame it changed, 1/(n + 1) on the n-th frame after. The temporal upscale takes the new picture
  by the larger of that and its own share, so the pixel is a running mean of the new frames only. A view with a sprite
  that changed in the last 40 frames does not count as still. The pixels beside a sprite that moves start over when it
  has left them, for what they hold may be the sprite's.
- Cut-out, depth-tested and depth-writing, so walls and other sprites sort by depth. Soft edges are out (§9).
- Sampling is sharp when enlarged (even texels, edges smoothed within one pixel of the screen, also where fewer pixels
  are drawn than shown) and stable when made small, never reading past the frame's rectangle.

### R5. Shadows and light

- For each light a figure stands as if on a card of its own, turned to the lamp's place or to the way the sun shines:
  about the way up, or altogether for one that looks at the camera. A fixed picture is its own card. The shadow pass
  draws that card, so side light casts the full silhouette of the frame shown. The program warmer builds that too.
- The picture runs over the card as the view's right does, so a raised left arm throws its shadow on the left. A shadow
  pass knows no view, and its map may be kept while the view turns: the way is kept in the sprite's row, in eighths of a
  turn, and followed once the view is three sixteenths of a turn from it.
- The figure looks its shadow up where its texel is on that card, a texel of the map toward the light and more where the
  light slants over the card, so it is not banded by the half of its own caster that stands before it. The caster's
  lower edge stays on the pivot.
- A figure that animates or moves is a moving caster; one on an object that never moves casts into the kept map while it
  shows one picture. Maps are drawn again for it only when its outline changed, not for a tint.
- Lit by the sun, lamps, probes and the light volume as a cut-out surface; normal map optional. A **light wrap** value
  softens the hard flip a flat quad shows as a lamp passes behind it.
- On block ground a standing figure is taken off the ground straight up where the sun's far shade and the roof are
  looked up, not along its face, which only follows the view.

### R6. Picture

- **Sharp picture** (65.5): one project setting, off unless a game turns it on, that holds at every quality level: full
  render scale, no temporal upscaling, no dynamic resolution. Quality levels then trade shadows, lighting and effects,
  not sharpness. It is one name for settings that exist, plus the two things they leave out (§2):
  - *The display's own pixels*: one drawn pixel covers a whole number of them, enlarged without smoothing, so a
    display scaled to 125 or 150 % is sharp too. At most twice the pixels the level draws, or 1920 × 1200 where that is
    more: beyond it the next whole number is taken, so a 4K display at 150 % is drawn at 1920 × 1080.
  - *The 3D world's edges*: smoothed by the existing SMAA stage with the sprites' pixels left as they are (§10, 6);
    a look without any post effect keeps its multisampling.
- Without the setting a sprite is as soft as the world around it, and still shows no torn edge and no old frame (R4).
- **Focus** (65.14): depth of field may follow the live camera's target, and marked sprites stay sharp with no halo: a
  sprite marks its pixels in the scene colour's alpha, and an own depth of field stage takes no marked pixel into its
  blur (§10, 5). Allowed at low and medium where the project turns it on, its cost reported.
- **Camera step** (65.14): optional, on a camera of any rig: what it moves by itself over the picture at its target's
  distance goes by whole texels; what it moves together with its target does not, or the target would tremble in it.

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

### The proof

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.0 | Proof with today's features, in a scratch project, drawn without a graphics card | – | S | §6's pictures and counts are recorded, R4–R6 are confirmed or changed by them, and the reviewer has answered §10. **Done 2026-12-25** |

### 65a. A working sprite: import, place, animate, light, export

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.1 | R1 sheet: format, commands, import, checks | 65.0 | M | A trimmed, padded, multi-direction sheet round-trips; each bad sheet is refused or warned by name |
| 65.2 | R2, R3 component and playback, page and worker | 65.1 | L | Exact step counts per frame; same digest in both; a save restores mid-animation; events fire once |
| 65.3 | R4 drawing as table rows | 65.2, renderer free | L | First, by itself: one row that walks and changes frame under temporal upscaling, with the camera still and moving, shows no torn edge and no old frame in a strip of frames. Then: frame changes compile nothing; sprites of one sheet share draws; culling and sorting correct |
| 65.4 | R5 shadows and light | 65.3 | M | Silhouette holds with the sun at 0°, 45° and 90° to the view; no banding |
| 65.5 | R6 sharp picture | 65.3 | S; M if the 3D edges are smoothed | Texels are even at 720p, 1080p and 4K and on a display scaled to 150 %, at every level; a project without the setting draws as before |
| 65.15 | Manual pages and export check for 65a | 65.1–65.5 | S | The manual tells how to make and place a sprite; a scene with sprites runs from an export with the backend stopped |

### 65b. The workflow

| # | Item | Needs | Size | Done when |
|---|---|---|---|---|
| 65.6 | R7 editor | 65.3 | L | A sheet becomes a walking character with no script or material graph |
| 65.7 | Animator states and timeline track | 65.2 | M | Idle, walk and action run from one controller; a cutscene plays a sprite; a save holds the animator's state and parameters |
| 65.14 | R6 focus and camera step | 65.3, renderer free | M | A marked sprite is sharp in front of blur with no halo; a slow pan moves the picture by whole texels at the target's distance |
| 65.13 | Manual, starter scene, export check | 65.6, 65.7, 65.14, 65.15 | S | The starter runs from an export with the backend stopped |

65.14 and 65.15 are new numbers for what the split divided: 65.14 was in 65.5, and 65.15 is 65.13's share of 65a.
65.8–65.12 left the phase (§9). Each part closes by the lean rules (owner, 2026-12-10): one `tools/gate.sh check` before
its merge, no close review, acceptance page or phase run.

**Order.** The owner said on 2026-12-25 to work through all of it, so nothing waits for Low 60 or for a look at the
pictures. 65.3, 65.4, 65.5 and 65.14 change renderer files that the branch `claude/project-thread-dja2ra` (late frames)
is changing too: they are built on top of that branch, and what does not need them first (65.7).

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

**The tool.** `node tools/voxel-bench/run.mjs sprite-room` builds the room by commands (ground, a wall with a doorway,
stairs, a lamp, the sun; barrier cells were left out: nothing below asks about them), exports it, opens the export with
the clock held and writes one picture a question, with the mixed pixels counted. Every later item is checked with it.

**What 65.0 found** (2026-12-25, software rendering, exports at 1280 × 720; the pictures are in the project's files
under `phase-65/`). Figures are flat boxes with a checked pattern.

| Question | Answer |
|---|---|
| Standing | Low and medium: soft texel edges, 23 % of the pixels mixed at 7 pixels a texel. High and the sharp settings: 0 % |
| Walking, motion reported | Taken again in 65.3, below: the figures of this picture stood still, as a mover did in any scene without physics (D1950) |
| Walking, no motion reported | Low and medium: texels bent and torn. This is what a row of the stored copies' table, and a moving member of an automatic batch, draws today |
| Changing frame 8 times a second | Low and medium: the old colours stay at the texel edges for 6 to 8 drawn frames. High and sharp: gone in the first new frame |
| Edges of the 3D world, sharp settings | Smooth without a post effect; stair steps on a thin post with a colour grade; SMAA over the whole picture smooths them and rounds the sprites' texel corners |
| Sharp settings, display at 150 % | 17 % mixed at 7 pixels a texel |
| Shadow, sun at 0°, 45°, 90° | Full, narrow, none: the shadow quad must turn to the light |
| 1, 50, 200 figures of one pattern | The same 8 draws and one set of programs: the automatic batches join them |
| Depth of field | A halo of the figure in focus in the blurred background round it; figures off the focus distance blur |

**What 65.3 found** (2026-12-25, the same room and way, the figures now real sprites of one sheet):

| Question | Answer |
|---|---|
| Standing | Low and medium: 24 % of the pixels mixed, one soft pixel at a texel's edge; high and sharp: 4 % |
| Walking and changing 8 times a second, camera still and moving at half its speed | Every level: texels whole, the new picture there at once, none of the old one's colours in it. At low a thin line of the last place stayed on the ground's edge behind the figure and under its feet; gone since the upscale looks after what lies beside a sprite |
| A camera moving past figures near and far | Whole at every level (65.0's picture of it had figures that stood still in front of it; it holds) |
| 1, 50, 200 sprites | The same 8 draws, 32 programs and 23 textures at low (6, 21 and 18 at high) |
| Before a camera's target | Only the part in front of the target thins out, as with any object |

**What 65.5 found** (2026-12-25, the same room and way, sharp pixels on):

| Question | Answer |
|---|---|
| Even texels at every level | Yes: 4 % of the pixels mixed at 1280 × 720 at low, medium and high alike, one soft pixel at a texel's edge at most; walking and camera-following figures whole |
| Displays | Full HD at 100, 125 and 150 %: drawn at 1920 × 1080, 6 to 9 % mixed (more pixels a texel, more soft edges beside figures that are smaller); without the setting 20 % at 150 %. 4K at 100 and 150 %: enlarged by whole numbers, no mixed pixel |
| Edges of the 3D world | Multisampled without a post effect; with one SMAA smooths them and leaves every sprite's texel as drawn. A face thinner than a pixel still shows as dashes under a post effect, as wherever only one sample is drawn |
| A project without the setting | Draws as before: the same program and the same passes, but for the mark in the alpha of sprites' pixels |
| Found on the way | At high a dark line on the ground at a figure's feet: contact shadows marched the face that is turned to the view. Sprites throw none now (D1954) |

**What 65.14 found** (2026-12-25, the same room and way; pictures `focus`, `slides`, `catches`):

| Question | Answer |
|---|---|
| A figure that always stays in focus, 9 m behind the focus | Sharp to its last pixel at low, high and with sharp pixels; the wall round it keeps its own colours up to its edge |
| A thin post close to the camera before that figure | Its blur lies over the figure as over the wall beside it, and the figure shows through its edge |
| The figure in focus, before a bright doorway | Untouched; no light of the doorway on it and none of it in the doorway |
| Drawn beside the same calculated on numbers, six scenes, WebGPU and WebGL 2 | Equal to within 0.0005 of the light (0.0085 where a distance is rounded across a limit) |
| A slow slide past a figure that stands, 4 pixels a texel | Without steps the picture moves by one pixel at a time and its columns change width; with them it rests, then moves by 4, and every column keeps its width |
| A camera that follows somebody and catches up when they stop | They stand still in the picture as they walk; the rest of the way goes by whole texels |

The first trial (2026-12-24, 3 pixels a texel) counted more, as smaller texels have more edge: 41–53 % mixed standing,
56–66 % walking as an ordinary object, 46–64 % walking with no motion reported, 37 % on the display at 150 %.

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
- **Batched things that move**: a moving member of an automatic batch reports no motion today (§6). Sprites bring their
  own last place; other moving batches keep the fault, which is a defect of its own.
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
| 6 | Beside sharp sprites, are the 3D world's edges smooth or stair steps? | Smooth: 65.0's pictures show stair steps as soon as a look has a post effect, and the reviewer found a way that leaves sprites alone |

## 9. Left out

A 2D renderer, 2D scenes or 2D physics; tile maps (voxel worlds and models make the ground); soft-edged sprites;
skeletal 2D animation; an orthographic game camera; importers for any particular game's or tool's files; game rules;
making art; drawing the world scaled and only the sprites at full scale (only a measurement on the Iris Xe can ask for
it, §6).

**Left the phase on 2026-12-24** (owner), each a small batch when a game needs it, in `docs/roadmap.md` under "Noted for
after the merge": music loop points and pixel UI (was 65.8), screen transitions (65.9), string tables (65.10),
coverage-keeping mips, D1300 (65.11), moving bodies on paths (65.12).

## 10. The independent reviewer's answers (architecture, 2026-12-25)

Two fresh agents that had not seen the plan's preferences read the code; questions 2 and 4 to 6 against the renderer as
`claude/project-thread-dja2ra` has it. Binding; what each asks for in files and tests is in the items' notes (§11).

1. *Is a sheet a content record or an asset kind?* A content record in its own file, as `dressing` is. As an asset every
   change of a frame's time would be a new version, and a texture keeps eight. Ops and inverse ops, never whole records
   in the history (it keeps up to 128). Ship what is used or loadable. Keyed by kind and id where kinds share a map.
2. *How are sprites drawn, and what leaves no old picture?* One quad mesh a sprite in the automatic batches, values in
   one storage buffer of rows (R4). Refused: rows of the stored copies' table (16 values taken, seven of eight storage
   buffers bound, always "stood still"), the effects' draw (copies every particle each frame, never culled), a hand-made
   instanced mesh a sheet (the batch again without its keys). The upscale's one change: it reads the freshness value.
3. *Sprite states in the animator?* One controller kind, a new state kind, never mixed with clips (R3). Refused: clips and
   sprite states in one controller, blend trees, layers, fades and own events in a sprite controller.
4. *The shadow quad's turn?* The same vertex stage built a second way for shadow passes; the pass's camera is the light.
   Not `castShadowPositionNode`: it makes every sprite a moving caster. The program warmer needs the new kind.
5. *Focus exemption?* No new target: a sprite writes 2, a kept-sharp one 3, into the scene colour's alpha, read by an own
   depth of field stage. It costs no memory and changes no other program; the stage is as many passes as today's.
6. *Smoothing 3D edges with sharp pixels?* The existing SMAA stage, its result kept off pixels that are or touch a sprite
   (the same alpha). Refused: multisampling under the post stack (fog, water, focus and occlusion read single samples;
   about 4.8 ms with ground cover on the Iris Xe, `docs/audit-closed.md`), the temporal upscale at full scale (texels
   soften and shift). Cost: SMAA's three passes, only with the sharp setting and only when the look has a post effect.

## 11. Progress

| Item | State |
|---|---|
| 65.0 | done 2026-12-25: §6's pictures, §10's answers, R1–R6 rewritten to them; the picture tool is `sprite-room` |
| 65.1 | done 2026-12-25: sheets as files, `setSpriteSheet`, `editSpriteSheet` (patches both ways, grid), `deleteSpriteSheet`; Problems; shipped when an object, a prefab or a script's address uses them; read through the project index |
| 65.2 | done 2026-12-25: `sprite` component; playback in the steps, page and worker alike; `ctx.sprite`; looks scripts write; events; saves in mid-animation; Problems for a missing animation or frame; a sheet an object shows or a script names isn't deleted. Drawn from 65.3 on |
| 65.7 | done 2026-12-25: states that play a sprite's animations, their graph, Create from a sheet, the animator and timeline tabs, the timeline's sprite track, Problems for the names they use, and project saves that keep every animator's state, a model's too |
| 65.3 | done 2026-12-25: sprites drawn in Play, exports and the Scene view, together through the automatic batches from the first one on; whole texels and no old frame under the temporal upscale; sharper texel edges at low and medium; picking, outline and see-through. Built on the late-frames branch (pull request 7) |
| 65.4 | done 2026-12-25: whole shadows from the sun and from lamps, thrown and received on a card turned to each light; no bands; light wrap; kept maps drawn again only for another outline; block worlds and WebGL 2 as well. Pictures `shadows` and `lamp` of `sprite-room` |
| 65.5 | done 2026-12-25: `sharp_pixels` in Project Settings, a level's settings and the player's; every level at full scale with nothing smoothed over time, whole display pixels, SMAA that leaves sprites alone; the Scene view too. Pictures `sharp-*` of `sprite-room`. Its frame rate stays unverified on target hardware |
| 65.15 | done 2026-12-25: the manual's page on sprites; the boot check's scene has a walking sprite, so the editor, Play, the headless play and an export with the backend stopped all start with one |
| 65.6 | done 2026-12-25: the sheet's tab (cut by a grid or by the picture, animations, times, events, sides, mirrors, maps, notes on compressed pages), a preview that plays as the game does, a sheet dragged into the scene, sprites that play in the Scene view and stand at a timeline's playhead as in the game, the animator's preview with a figure |
| 65.14 | done 2026-12-25: a depth of field of the engine's own that no sharp colour runs out of; focus on the camera's target, through blends too; sprites that always stay in focus, by a script as well; cameras that move by whole pixels of the art. Pictures `focus`, `slides`, `catches`. What it takes on a graphics card stays unmeasured |
| 65.13 | done 2026-12-25: the **Sprite starter** on the Projects page: an evening square built of blocks with a house, a terrace and a tree, a walker the player steers and two people who stand about; the manual says how to make a scene in this look. A template's setup can make buildings, water and roads now. It runs from an export with the backend stopped |

**three.js (checked 2026-12-25).** 0.188.0 came out on 2026-12-21; the engine pins 0.187.0. Assessed against
`docs/three-upgrade-checklist.md` by comparing the two packages' sources: none of the 63 members our hooks use is gone by
name, but the files they live in changed a lot (lines changed: `Renderer` 621, `NodeBuilder` 558, `NodeManager` 337,
`TAAUNode` 266, `TextureNode` 196, `NodeMaterialObserver` 194, `ShadowNode` 115). One is sure to need work: the temporal
upscale now has one history texture, not two, and jitters the projection matrix itself, where `post-taau.ts` reads
the first of two and wraps `setViewOffset`. Nothing in this phase needs 0.188.0. Not taken; only the owner may ask for it.

## 12. Decision log

- **2026-12-24, owner**: the phase is split as proposed (a proof and a stop, a working sprite, the workflow; 65.8–65.12
  as small batches later), and the work is done without direct access to the owner's hardware.
- **2026-12-24, what follows from it** (the session that wrote the split; the owner may change it): the proof was to
  show whether the sharp picture holds its frame rate, and without the hardware it can't. So the setting is built in
  65a but off by default, with its frame rate owed (§6). 65.5 keeps the sharp picture; focus and the camera step became
  65.14. 65.6 now follows 65.3, not 65.2: its Scene view draws sprites as Play does.
- **2026-12-25, owner**: work through all the parts until they are complete. Read as: no stop after the proof, no waiting
  for Low 60, 65a and 65b in order, without the owner's hardware as before. 65.8–65.12 stay out.
- **2026-12-25, building 65.1**: no rule about padding. The drawing clamps every read to the frame's own rectangle, so
  frames may touch; a warning would have sent people to repack sheets for nothing. It stays for compressed images.
- **2026-12-25, the independent reviewer**: §10. It changed the plan in four places: sheets have pages; frames and steps
  are rows and edits are ops; sprites are batch members and not rows of the stored copies' table; all directions of an
  animation share their timing.
- **2026-12-25, building 65.2**: a side the sheet lacks is no warning: a sheet with two sides is normal, and the page
  shows the nearest. A name the sheet lacks shows a held picture, not the first animation playing, so it is seen. A save
  keeps a sprite only when something else than its component brought it where it is. A heading taken from movement needs
  a centimetre of it, and more than 2 m in one step is a change of place, not a walk. A script that names a sheet by id
  needs it loadable, like an asset: the same Problems line.
- **2026-12-25, building 65.7**: taken before 65.3, which waits for the late-frames branch. A controller's first state
  says whether it plays a model or a sprite; one of the other sort is refused on an object. An exit time counts how
  often the animation has gone through, and a state's loop wins over the sheet's. Where an animator plays a sprite,
  scripts and timelines still turn the figure and change its sheet, and nothing else: two hands on one picture would
  fight. A skipped cutscene leaves a sprite exactly where watching it would have. Saves keep every animator from now on
  (states, crossfades, parameters, look-at); one made before leaves them as they are when it is loaded. The preview pane
  and the timeline's scrubbing play no sprites yet: that comes with 65.6's picture preview.
- **2026-12-25, building 65.3**: the sprites' values are a texture of rows, not a storage buffer: the vertex stage finds
  its row by a number, and WebGL 2, which the Scene view runs on where there is no WebGPU, reads nothing but textures by
  a number there. A batch of sprites forms from one member, so one program draws every sprite however many there are. A
  sprite keeps the picture it shows until the images of its next one are here. The upscale's four extra reads a pixel
  are paid only by a game that ships a sheet. The figures of 65.0's walking pictures stood still, which hid the line a
  walking sprite left; found and mended here (§6). In the Scene view a sprite has no icon, as a model has none.
- **2026-12-25, building 65.4**: the pictures showed the sun at 0°, 45°, 90° and 135° to the view and a lamp among five
  people, at low and with the sharp settings; for that the picture room got lit people, as its patterned figures glow and
  show no light. The reviewer's card is kept. Added to it: the way a picture runs (R5), and a rest before the shadow of
  a still object's sprite is kept again, two seconds and twice as long each time it did not last, up to a minute, so
  that a flag in the wind does not redraw what never moves. Contact shadows are left out for sprites: they are marched
  from where a pixel is drawn. Light wrap stays at 0.5. With everything on (a block world, motion, both sides) a sprite's
  program handed a pixel one value more than every device takes, and would not have been drawn: packed, two are spare now.
- **2026-12-25, building 65.5**: the setting lies over the render scale and dynamic resolution of the project, the level
  and the player; only a page's own switches lie over it. A player may turn it on or off where a game gives them the
  choice, and `?sharpPixels=` compares the two, as with the other render settings. A larger display is not drawn at every
  pixel it has: at most twice the level's pixels, else the next whole number, so that a 4K display costs no more than a
  full HD one at 100 %. Sprites write 2 in the scene colour's alpha, as §10's fifth answer has it: SMAA reads it now, focus
  later. SMAA whatever anti-aliasing the look names: FXAA also softens the detail inside a surface.
- **2026-12-25, building 65.15**: an export of a scene with everything sprites do was run with the backend stopped: figures
  walking, one played by a script, one by an animator, one by a timeline, a save made and loaded in between. All of it
  happened, no file was asked for outside the export, and nothing was logged. Found while writing the page: an object
  and a timeline could name only a frame whose id is written like a project id, though a sheet's frames may have any
  name (a drawing program's `Walk 01.png`). They can now. How to make a sheet is written for commands and files; the
  sheet editor's part comes with 65.6.
- **2026-12-25, the check of 65a** (`tools/gate.sh check` in the container, `TL_GATE_CAPPED=1`, 1,183 s): build, lint and
  the five boot tests green; of 1,403 files of tests 11 failed. Nine of them fail there on an untouched `main` too, for
  want of a graphics card, a sound device or time (`world-host-grids`, `walk-graph-links`, `memory3d`, `media-inspect`,
  `staging`, `voxel-props`, `external-change-read-errors`, `ownership-liveness`, `recovery-snapshots`). The two others
  were lists that did not know sprites yet (the script catalogue, the checklist of three.js hooks) and were mended.
- **2026-12-25, building 65.6**: a page is cut on what the browser shows of it, so what a cut finds is what is seen; a
  compressed page comes as a picture the backend decodes. The first cut asks how high the figure is, not how many pixels
  a metre has: that is the number a person knows. Frames with names in lines are read as the sheets of drawing programs
  are laid out: a line for a side, or a line for an animation. The Scene view shows sprites at rest, for a scene that
  moves is hard to work in; **Gizmos → Play sprites** has them play. A timeline's playhead runs the game's own playback
  up to it, so what is seen there is what the game shows, and a test compares the two at every step. The outline tree
  takes no sheet that is dropped on it, as it takes no prefab.
- **2026-12-25, building 65.14**: three's depth of field takes every pixel round one that is blurred, so what is sharp
  runs out of it; ours has a layer for what is nearer than the focus and one for what is farther, and a sharp pixel is in
  neither (`dof-gather.ts`, `post-dof.ts`). The arithmetic is written once for the shader and for numbers, and tests run
  the whole of it on small pictures. The first pictures showed two flaws at the edge of what is blurred close to the
  camera: it moved by whole pixels of the half-size picture, and a bright sky leaked into the middle of a dark post.
  Both were mended before it went in. three's stage also filled a background without a sky with black; ours leaves it. The
  size path the post stack kept for three's stage alone is gone. A camera's steps are the page's: the simulation's camera,
  replays and scripts know nothing of them. They are offered for every rig, not for `track` and `fixed` alone: what
  counts is not the rig but whether the camera moves by itself or along with its target.
- **2026-12-25, building 65.13**: the starter's scene is made by its setup, with commands anyone can give, so it is an
  example to read as well as to play. For that a template's setup can build with blocks, water and roads; one that stops
  is named by its world or its object. Every image in it was drawn for it by a script that ships beside it. Playing it
  brought two faults of 65.3's drawing to light, both mended with a test: a sprite that left its batch while the batch's
  program was still being built left a copy of itself standing where it was, and a figure was gone for a moment the first
  time the view was opened for it. Such a figure has a batch to itself now, drawn by the program that draws the others.
  A sprite stands on its object's place, so a player's capsule is lifted by half its height; the manual says so. The
  scene's tone mapping is `neutral`: the default one pales the colours of pixel art. Run from an export with the backend
  stopped (21.6 MiB), the figure walks and jumps by the keys, nothing is asked for outside the export and nothing fails.
- **2026-12-25, the check of 65b** (`tools/gate.sh check` in the container, `TL_GATE_CAPPED=1`, 1,137 s): build, lint and
  the five boot tests green; of 1,415 files of tests that ran 10 failed. Nine of them are those that fail there on an
  untouched `main` too (named under 65a's check). The tenth flies past sets of rocks and gave up waiting for its files
  after a number of turns, however long a file took: a busy processor was enough (run on one beside busy loops, the old
  wait fails and the new one passes). It counts only turns in which no file is on its way now.
- **2026-12-25, a last look in the editor**: the starter was made on the Projects page, opened and played there, with
  WebGPU drawn in software. Two things were mended. What had to wait for its program stayed away from the Scene view
  until the view was moved, the figures and the icons among it (D1955, older than this branch). And the view a scene
  opens with took in boxes and models only, so the starter opened on its lamp; it takes in sprites too now.
  The starter itself got an evening sky: its daylight one glowed through the bloom behind a figure and washed out the
  preview of its sheet. And its sun's shadow offset is 5 cm, for faint stripes lay on the paving (D1957).
  Its card's picture is of the new light, at high.
- **2026-12-25, joined with main** (pull request 6, the files in bulk): a delete of many items keeps a sheet that a
  script names, and an image that a sheet names stays now, for the single delete as well: its loss was only a line in
  Problems before. The editor lets go of a sheet deleted among other things. Both branches had reserved the same block of
  defect numbers; pull request 6's four rows are D1958–D1961.
  `tools/gate.sh check` on the result (1,140 s): build, lint and the boot tests green, of 1,426 files of tests the nine
  known ones red.
- **2026-12-25, joined with the rest**: pull request 7's last fixes, and pull request 9 (the studio's import settings,
  capsules and swinging parts). Lamps that never heard of a batch shown late were mended in both branches. Pull request
  7's way holds for all that waits and stays (D1939); the sprites' own is gone, and people round a lamp were looked at
  again: their shadows are whole. `tools/gate.sh check` on the result: build, lint and the boot tests green; of 1,432
  files of tests ten red, the nine known ones and `three-hooks`, red on `main` since pull request 9 for want of a row in
  the upgrade checklist. Its follow-up (pull request 10, the import's files alone) brought that row: joined after the
  check, with the backend's and the import's tests green.
