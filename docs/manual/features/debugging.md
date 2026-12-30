# Testing, debugging and quality settings

Starting Play somewhere else, debug commands and the in-game console, frame
statistics, the frame-rate cap, and the render settings: ambient occlusion,
render scale, dynamic resolution and quality levels. What players change of
them, and the menu they do it in: [Graphics settings for players](graphics-settings.md).
Play-testing step by step: [the play-testing guide](../guides/playtesting.md);
measuring: [Performance](performance.md).

<a id="test-and-debug-entry-points"></a>
## Play from…

To start where you are working, use *Play from here*
([Playing](editor.md#playing)). **Play from…** (the toolbar button next to
it) starts Play somewhere other than the game's start:

- **Scene** — loads the scene together with its start scenes (they hold the
  camera and the player), skipping the title, and the player starts at the
  scene's first player spawn (else the game's own).
- **Variables** — a JSON object the scripts read with `ctx.save.get(key)`
  from the very first step (the save's rules: at most 64 keys of 4 KB JSON
  each). With a save they are added on top of the save's values.
- **Save slot** — continue from one of the project's save slots of the Play
  page (a project with a save schema).
- **Players at this machine** — how many are in the game when it starts, so
  two characters can be seen without a second gamepad (a project with
  [player settings](players.md)).

MCP's `tl_play_start` takes the same options — `sceneId`, `place`
(`{position: [x, y, z], yaw?}`: the player stands with its feet at that point
instead of at a spawn, facing `yaw` degrees about +Y, 0 towards +Z; with
`sceneId`, once that scene is loaded), `variables`,
`save` (a project save document, `format: "thirdlight.save"`, at most 1 MiB;
loaded at the first step, an older version migrated) or `saveSlot` (`1`–`99`,
within the schema's slots), `players` (a number, or `[{slot, name?}]`: who is
there when the game starts), and `mode` (a game-mode id: checked when the
project defines game modes, otherwise ignored and named in the result's
`start.notes`). The backend checks them against the project (an unknown
scene, a save in a project without a save schema, a save newer than the
schema or a slot past its slots is refused) and the result echoes the
resolved start; `tl_game_observe` reports what the game did with it as
`start {ok, applied | reason}`. It works with the headless editor too (no
browser open).

## Debug commands

**Debug commands** are declared by the project's scripts:

```ts
ctx.debug?.command('giveItem', {
  description: 'Give the party an item',
  args: [{ name: 'item', type: 'string' }, { name: 'count', type: 'number', optional: true }],
}, (args) => { /* runs once per call, in this step */ });
```

The call also returns this step's calls (a list of argument objects) for a
script that prefers to loop over them. Every script instance that declares
the command receives each call, in the `intent` phase. The first declaration
fixes the arguments (a second one with other arguments is refused: it gets
no calls, and a log line says why); at most 32 commands per game. A command runs **inside the
simulation step as part of that step's input** (the input frame carries it),
so it is deterministic and a recording that carries it replays it exactly;
`tl_game_observe` lists `debugCommands {registered, applied [{stepIndex,
name, args}] (the last 16)}` — the steps a playtest needs to reproduce a run.
Run one from:

- MCP: `tl_game_control` with `command: "debugCommand"`, `name` and `args`
  (refused with `game_command_invalid` when no script declared it or the
  arguments do not match);
- **Signals from tools:** the engine declares `signal {name}` in every game.
  `tl_game_control {signal: "door"}` (or the console's `signal door`, or
  `debugCommand` with `name: "signal"`) emits the signal in the next step as a
  script's `ctx.signals.emit` would: switches, movers, timelines
  (`playOnSignal`), effects, event sounds and scripts react, so they are
  testable without a script. Signals carry no value (a `value` is refused).
  It is input like any debug command, so a recording replays it;
- the **in-game console**: press **`** (backquote) in Play — it lists the
  commands (`help`), takes `giveItem lantern 2` (the declared order) or
  `giveItem count=2 item="iron key"`, and prints each call the game ran with
  its step. Play always has it. An exported game has it only when **Project
  settings → Gameplay → Engine → Debug console in export** (`debug_console`) is on —
  off by default, so a release build never ships a console by accident.
  The same setting shows the export's build line (snapshot, build id,
  play state) at the top left; a release game shows only its own UI.

## Frame statistics

`ctx.stats` (read-only; also `$flow.stats` for UI
bindings) gives `fps`, the frame time, the page thread's CPU time and the
GPU time (each `{avg, worst}` over the last 500 ms; GPU `null` where the
browser has no timestamp queries — never estimated), the last frame's draw
calls and triangles, resident texture bytes against the texture budget,
the loaded models' geometry bytes, the object count, the quality level and
the frame-rate cap the page draws under (`frameRateCap`, null: none).
`prepared` `{done, total}` is how far the shaders the page builds ahead have
come: those of the scenes loading, then, once a scene is ready, of every
effect in the project, one now and then. A title or loading screen can bind a
bar to it (`$flow.stats.prepared.done` over `.total`), warn that going on
early may cost a few late frames, and let the player go on all the same: the
rest are built while the game runs. The engine draws no bar of its own.
`shaders` `{done, total, ready}` is how far `ctx.app.compileShaders()` is, which
compiles every shader of an exported game at once and counts them exactly
([All shaders in the start menu](../guides/desktop-export.md#all-shaders-in-the-start-menu)).
It is presentation like `ctx.ui.view()`: not in the digest or a save. The
project setting **Engine → Stats overlay** (`stats_overlay`: 0 off and no
key, 1 shown with **F3** hiding it, 2 hidden until F3) draws them top right in Play
and the export; **Shift+F3** adds the frame profiler's view under them ([The frame profiler](profiler.md)). Play diagnostics carry the same `frameTimes` and the
environment renderer's post passes, quality, samples and fallback
(`renderer.environment`).

## GPU errors, stalled frames and pool limits

What the GPU refuses is named, never a silent black or stale frame:

- **GPU errors.** The WebGPU device's uncaptured errors (a binding past a
  limit, an invalid pipeline: work the GPU refused and did not draw) are
  counted in Play diagnostics as `renderer.gpuErrors` `{count, newest {type,
  message}, lastFrame, runFrame}`, and each new message is one Problems line
  (`gpu_error`). A screenshot after them is refused with the frame numbers
  ([Play tools](play-tools.md#screenshots)).
- **Stalled frames.** The page's watchdog (the `watchdog` part of Play
  diagnostics: `{stalls, last {kind, ms, phase, frame}, sinceFrameMs}`) names a
  frame that took 2 s or more by its span of most own time (the
  [frame profiler](profiler.md)'s spans: the host's and the renderer's stages,
  program and pipeline builds), and 2 s with no frame by the spans open then,
  or as "between frames" when the next frame was not called (the GPU or the
  browser holds it) with the last frame's slowest span. Each phase is one
  Problems line (`frame_stalled`). A page whose own thread never returns from
  a task runs no timer: it can report nothing more, and its last report stands.
- **Instance pools.** The culled table's pools (every culled instance copy and
  ground-cover place) stay within the device's storage binding limit
  (`renderer.occlusion.instances.poolLimit`, in copies). What asks past it is
  refused, not grown: it is named in `poolRefused` and once in Problems
  (`copy_pool_limit`); a ground-cover species or copy set refused is not drawn
  by the table, an instanced draw is drawn whole, and everything else draws as
  before. A ground-cover species holds places for the plants it holds (its
  points rounded up to blocks of 256, doubled as they grow, packed down when
  they go), not a fixed pool. A copy keeps its level in a few bits: a model
  whose level chain is longer than 30 (an authored `_LOD<n>` chain) draws its
  first 30, the last of them standing in for the rest, named once in Problems
  (`copy_levels_limit`).
- **Many effects at once.** A few new effect plays are built a frame (their
  programs and buffers); the rest of a cue's starts wait for the next frames in
  the order asked (`renderer.effects.waiting`). Every start plays; a finished
  play kept in the effect's pool starts at once.

## Frame-rate cap

A game caps how many frames a second Play and the export
draw, so a phone with a 120 Hz display does not burn its battery drawing a
game that needs 30 or 60. The cap is **30, 60 or 120 fps, or none** (the
display's own rate, the default). Game time does not change with it: the
simulation keeps its fixed step and a frame that is not drawn runs its steps
in the next drawn one, so a recorded replay plays the same at any cap. Four
ways set it, all live:

- the project setting **Quality → Rendering → Frame-rate cap** (`frame_rate_cap`: 0
  none, 30, 60, 120; Project Settings → Quality) — the start value;
- the player: *Frame rate limit* in the [graphics menu](graphics-settings.md),
  the UI action `{ do: 'engine', action: 'setSetting', setting:
  'frameRateCap', value: 30 | 60 | 120 | 'none' }` (no value: `step` ±1 moves
  along 30 → 60 → 120 → none), or a field of the save schema's settings
  document bound with `engine: 'frameRateCap'` (an enum of `30`, `60`, `120`
  and/or `none`). The choice is kept for the next start, and picking another
  quality level leaves it;
- a game's own default: that field's default, which is the game's cap until
  the player chooses one;
- scripts: `ctx.display.frameRateCap` (30, 60, 120 or null) and
  `ctx.display.setFrameRateCap(fps | null)` (false for another value; in a
  visual script the **Frame-rate cap** and **Set frame-rate cap** nodes, 0 for
  none). Presentation like `ctx.stats`: not in the digest or a save.

How it paces: the page skips the animation frames that come early for the
cap and keeps the drawn ones on a fixed grid, so the average is the cap on
any faster display (144 Hz at 60 alternates two and three refreshes); a frame
less than half a refresh early still draws, so vsync jitter never halves a
60 Hz display at 30, and a drawn frame a whole refresh late starts the grid
again there (a 50 ms frame is followed by 33, not by a quick 17). The
display's rate is the shortest cluster of the recent callback intervals or of
those after a skipped callback, and rises only on the latter, once they stay longer: a page whose frames take
longer than a refresh gets no callbacks for the refreshes it works through, so
its own interval is never taken for the display's. A cap at (or within 10 % above)
the display's rate draws every frame, as does a cap above it. A page that keeps missing
refreshes is drawn every second, third or fourth one instead of a mix, down to
the quality level's cap, or 30 a second where it has none (`steadyEvery`). Where
more than a fifth of its frames miss even that one, each is drawn as soon as it can be
(`steadyMissed`), until nearly all of them come in time for a rate again; that one is then tried, less and less
often while it does not hold. A display of 95 Hz and more is another matter: a frame a refresh late is hardly told
from the others there, and waiting costs a page that makes 90 frames a second a third of them. So frames are drawn as
they come (`free`: how often, and what the page's own work takes of it, ms), and wait only where 60 even ones or more
cost at most one in eight.

A page that is quicker than its GPU does not get far ahead of it. Left alone it hands over frame after frame, four or
five wait in line, and what the player does is seen that much later at the same rate. So a frame is begun once the GPU
has one before it at most, on a display slower than 95 Hz two. One that has to wait for that is drawn the moment the GPU
is done with another, between two animation frames, and is shown with the next (`ahead`: how many the GPU may have before
it, how many frames waited and for how long). Where the page needs about as long for a frame as the GPU does, one before
it is too few: the GPU is done with that before the next has made its way through the browser, and stands idle. On a
display of 95 Hz and more a frame is therefore begun with two before it once the GPU will need it, by what the last
frames took (`ahead.ahead` counts those). `?picturesAhead=1|2|3|off` in the page's address pins the number for a
comparison, and none is begun sooner then. WebGPU only: WebGL 2 does not say what it is done with. Such a frame is often
begun right behind the last, before the simulation's worker has answered with the steps it is to show. It then waits for
them too, 4 ms at most (`forAnswer` counts those), and not where the answers usually take longer than that. One begun
for a GPU that will need it waits the same way: mostly its answer came while the page drew the last frame and is only
read first, and without that the view would stand still for a frame and take two steps with the next.

With the simulation in its worker the
tick for a drawn frame goes out on the animation frame just before it, so the
worker computes one frame per drawn frame and the input it samples reaches the
screen a display refresh later. Play diagnostics report `framePacing`
(`frameRateCap`, `drawnFrames`, `skippedFrames`, `displayMs`, `variableRefresh`, `callbackMs`
(the last intervals' least, median and most), `steadyEvery`, `steadyMissed`, `free`, `ahead` and `pinned`),
the stats overlay shows the cap. The page URL flag `?frameRateCap=none|30|60|120`
pins the pacing whatever the game sets (Play takes the editor's); the
performance harness always runs with `none`.

A display with a variable refresh rate (G-SYNC, FreeSync) shows a frame when it is ready. The browser does not say that
a display is one; the times between the animation frames tell, within a few seconds of uneven frames, and
`framePacing.variableRefresh` is then `true` with `displayMs` the shortest refresh seen. Frames are drawn as they come
there at any rate, none waits for a second refresh, and dynamic resolution has a sixtieth of a second. A game that keeps
the display's full rate looks like one on a fixed display, and is drawn the same. `?variableRefresh=on|off` in the page's
address says it is one or is not, for a comparison.

## Ambient occlusion, render scale and dynamic resolution

Four render
settings a game sets in **Project Settings → Quality → Rendering** and a
player may change:

- **Ambient occlusion** (`ambient_occlusion`: 0 off, 1 SSAO, 2 GTAO) is the
  kind drawn where a scene's look turns AO on (Post → Ambient occlusion, its
  radius and intensity). A project that does not set it draws GTAO, so an
  existing game keeps its look; new
  projects (empty or from a template) are made with SSAO written into their
  settings. It darkens only the *indirect* light — ambient, sky and probe
  light, reflections — in creases and corners; the sun and per-pixel lamps are
  never dimmed. With AO off (the look, a quality level or the setting) no
  lit pixel samples the occlusion; turning it on or off while a game runs
  builds the lit shaders again on the next frame (a short hitch). SSAO is
  three's fast screen-space AO at half resolution; GTAO is darker and more
  exact, at about twice its cost. Each frame uses the occlusion computed from
  the previous one, reprojected (a surface just uncovered gets none for one
  frame; nothing is drawn twice). Transparent materials take none.
- **Render scale** (`render_scale`, 0.5–1, default 1) draws the 3D view of
  Play and the export at that share of the screen's resolution — 0.75 draws
  about half the pixels, the post effects included — and upscales it with AMD
  FidelityFX Super Resolution 1 (an edge-adaptive upscale, then sharpening),
  or with temporal upscaling where that draws (below).
  The Scene view always draws at full resolution. A colour sky is shown as
  its colour (not tone mapped) under a render scale or dynamic resolution
  as at full resolution, so Play and the Scene view agree; an image sky under
  a render scale is tone mapped with the scene.
- **Temporal upscaling** (the look's **Anti-aliasing** `taau`, and the
  engine's medium and high quality levels where the look anti-aliases):
  each frame is drawn at the render scale with the camera moved by a
  sub-pixel step, and the picture at the screen's resolution is built up
  over frames from those samples and the last frames' picture moved along
  each pixel's motion. It anti-aliases and upscales in one pass, in place of
  SMAA or FXAA and FSR 1. Every material kind reports its motion (moving,
  skinned, instanced and batched objects, the wind bending foliage and ground
  cover, a graph's vertex offset over time, opaque particles); glass,
  blended particles and decals keep the motion of what is behind them, so a
  fast transparent thing can smear for a frame. An [instance
  set](instance-sets.md) that only a script moves reports none yet: its texture
  smears while it moves. Once the camera has stood
  still for two seconds the sub-pixel steps stop and a pixel whose samples
  did not change keeps its picture: a still view settles to one picture
  (not while anything moves by itself, be it a person, a rolling ball, wind,
  water or another animated material: the steps go on, so moving blades stay
  smooth). Ground a person or an animal has just walked away from is built up
  anew from that frame on; what a crate or a car uncovers fades in over a
  second or two.
  WebGPU in Play and the export only; WebGL 2 and the editor's Scene view
  (drawn only when something changes) draw SMAA in its place.
- **Dynamic resolution** (`dynamic_resolution`, 0 off — the default — or 1)
  lowers the render scale, down to 0.5 (where only the engine's high level
  turns it on, to 80 % of the render scale), while the GPU takes longer than a
  frame and raises it again, up to the render scale, when it has room. A
  frame is the interval of the cap the frames are paced by (a page's
  `?frameRateCap=` pin over the game's; no cap: as many whole refreshes as
  still make 60 fps, and on a display of 95 Hz and more a sixtieth of a second,
  or what the page's own work takes where that is longer), never shorter than
  the refreshes a frame is shown for (a level held at an even 30, a 50 Hz display, or a
  cap of 120 on a 60 Hz one). It reads the GPU's time from timestamp
  queries (turned on for it), the voxel light volume's update with it; where
  the browser has none it reads the time between frames and only acts when the page's own work is well inside the
  frame (fewer pixels do not help a frame slow on the CPU). Decisions are
  made every 250 ms, a step down needs two slow windows in a row, a step up
  six fast ones (twelve at an even 30: as many frames) predicted to stay fast
  at the higher scale, and a step up that does not hold doubles the wait for
  the next one, so the scale does not flicker. A step up leaves the same few
  milliseconds free at an even 30 as at 60. Timestamps leave out a part of what
  a frame costs the GPU: frames that keep coming late while the page waits for
  them (in 4 of the last 16 windows) count as a GPU at its limit whatever the
  timestamps add up to, until half a minute has passed without one
  (`unseenMs`: what was added). Where the page's own work takes more than 60 % of
  the frame, what it does besides is as likely late, and at most half of what is
  timed and 2 ms are added. Late frames that go on at the lowest scale, though less
  than half of the frame is timed, are not the GPU's: for eight minutes they are
  not counted, and the scale goes back up. When frames are to come faster again the scale
  that fits the shorter time is taken at once. On WebGPU a step costs no more
  than any frame: the pictures' textures keep the size of the highest scale and
  a smaller picture uses a part of them (so GPU memory does not shrink with the
  scale); SMAA, FXAA and FSR 1 still make theirs again.
- **Sharp pixels** (`sharp_pixels`, 0 off — the default — or 1) draws every
  pixel at every quality level, for a game whose [sprites](sprites.md) or
  pixel art should keep their edges: the render scale stays 1, dynamic
  resolution off and nothing is smoothed over time, whatever the project, the
  level and the player set for those. A level then trades shadows, light and
  effects, not sharpness.
  - *On a scaled display* (125 %, 150 %) a game is otherwise drawn at one
    pixel for each CSS pixel and enlarged by the browser, which softens it.
    With sharp pixels each drawn pixel covers a whole number of the display's
    own, enlarged without smoothing. A full HD screen is drawn at its own
    1920 × 1080 whatever it is scaled to. A larger one is drawn at its own
    pixels as long as they are at most twice those the level would draw, and
    else at one for each 2 × 2 of them: a 4K screen at 150 % or 200 % is drawn
    at 1920 × 1080. A level's **Pixel density** above 1 allows more.
  - *Edges of the 3D world* stay smooth: multisampled where the look has no
    post effect, and by SMAA where it has one, which leaves the sprites'
    pixels as they were drawn.
  - *What it costs*: low and medium draw 2.25 times the pixels they do at
    their scale of 0.667, and SMAA adds its three passes to a look with an
    effect. That has not been measured on a graphics card yet: as an
    estimate, a scene whose GPU time at low is under 7 ms should still make
    60 frames a second, and one under 15 ms at medium an even 30. Try it on
    the slowest machine the game is for (`?sharpPixels=on` and `off` on an
    export's address compare the two), or leave the choice to the player.
  The Scene view draws with it too.

A player sets each of these for themselves in the engine's
[graphics menu](graphics-settings.md), or in a menu of the game's own: with
the `setSetting` action, or a field of the save schema's settings document
bound to one (`engine: 'renderScale'`). Such a field reads what is drawn now;
its default overrides nothing (a `quality` field's neither; volume and
`frameRateCap` fields apply theirs from the start). The Saves panel gives a new binding its shape.
Play diagnostics report `renderer.render` (`ambientOcclusion`, `renderScale`,
`dynamicResolution`, `sharpPixels`, the `scale` drawn now, `upscale` (`fsr1`, `bilinear` or
`taau`), `internal`: the scene's size in pixels, `taauHolding`: temporal
upscaling held a still picture on the last frame, and dynamic resolution's
state: its source `gpu` or `frame`, the last load, steps down and up).

## Quality levels

A quality level is a preset of the graphics settings: what a player picks in
the [graphics menu](graphics-settings.md). A project makes its own in **Project
Settings → Quality → Presets**, one table of every setting at every level
(`environment.qualityLevels`, lowest first; the first change starts from the
engine's three); a project that
lists none has the engine's three, one per [lighting tier](#lighting-tiers):
low (the integrated-GPU target: no bloom, ambient occlusion or depth of
field; drawn at render scale 0.667 with dynamic resolution, a 720p screen
from 853 × 480, anti-aliased as medium is — temporal upscaling where the look
anti-aliases, else MSAA and FSR 1; capped at 60 frames a second
(`frameRateCap`); voxel worlds at the tier's smaller rings, far detail and
budgets; largest shadow map 2048), medium (no ambient occlusion or depth of
field; drawn at render scale 0.667, a 1080p screen from 1280 × 720, with
dynamic resolution — for low and medium both only where the project sets no
`render_scale` or `dynamic_resolution` of its own) and high (the look as
authored, at the project's render scale; dynamic resolution, unless the
project sets its own, lowers it to 80 % at most, only while the GPU is over
its budget, in a scene whose look has post effects — one without is drawn
straight to the screen, as authored). A level's `frameRateCap` (30, 60
or 120) paces the frames with the game's own cap: the lower one holds, and
dynamic resolution budgets from it. A level with a cap keeps to it, a late frame
now and then included; one without draws every display refresh it can, and where it
keeps missing them every second or third, evenly, down to 30 a second. Resolution
goes first: a slower rate is taken when more than one frame in ten is late over 120 and no
lower scale would end it, or when a few in every hundred stay late for four times as long and the GPU
needs longer than the refresh (or the slower rate is still 60 or more). A faster
one is tried again only when the page's work and the GPU's time fit it. Low is designed to a memory budget
(`LOW_MEMORY_BUDGET_MIB`: about 4 GB of an 8 GB minimum-spec machine, page
heap 1.5 GiB and GPU memory 2.5 GiB), which the voxel headroom and coverage
benches report against; the other levels have none of their own yet, and none
of their budgets is below low's. *Players start at* is
`environment.quality` (absent: the device's level, below). Each level has an
`id` (what a player's setting and game control name), a `name`, and changes
only what it sets:

- `post` — per effect (`bloom`, `ssao`, `dof`, `vignette`) the fields it lays over each
  scene's look *where the look has the effect on* (a smaller AO radius, a
  weaker bloom); `enabled: false` (Off) turns the effect off; `antialias`
  replaces the look's kind where the look has anti-aliasing (`none`: off; the
  engine's medium and high take `taau`, temporal upscaling). A
  level never turns on an effect or anti-aliasing the look leaves off, and
  tone mapping, exposure and grading stay the look's.
- renderer settings — `renderScale` (0.5–1), `pixelRatio` (1–2: the most
  drawing-buffer pixels per CSS pixel; absent 1), `msaa` (0 or 4 — WebGPU
  multisamples at 4 only; absent: the renderer's), `shadowMapSize` (512–4096:
  the largest map the sun (the directional light) draws; its larger own size
  is lowered to it — point, spot and area lights have no maps of their own,
  see `shadowAtlas` below),
  `ambientOcclusion` (off/ssao/gtao), `lodBias` (0.25–4, over `lod_bias`) and
  `dynamicResolution`. What a level leaves out is the project's setting; what
  the player chose by themselves lays over the level, and the page flags (`?ao=`,
  `?renderScale=`, `?dynamicResolution=`) over everything.
- the world — `voxelRings` (0.25–4: how far a voxel world is drawn in
  detail), `voxelTexelDensity`, `voxelRelief`, `voxelFarError` (each its
  lighting tier's where absent; see [Streaming](voxel/streaming.md)),
  `water` and `fog` (`low`, `medium`, `high`: that tier's liquids and
  drifting fog, so a level may draw better water than its light) and
  `groundCover` (0–1: the share of the grass, flowers and small stones drawn).
- `lighting` — the level's lighting tier (`low`, `medium`, `high`; absent
  medium) and the settings it sets, each of which the level may name
  itself: `surfaceCacheMiB` (16–2048: the memory the surface cache, the
  static surfaces' light, holds around the view), `surfaceLightMs` (0–8: the
  GPU time a frame may spend lighting what changed in the surface cache,
  nearest the camera first; a settled scene spends none; 0 draws saved light
  only, as WebGL 2 always does), `contactShadows` (screen-space contact
  shadows on the sun's light with the look's post effects — see [Contact
  shadows](lighting.md#contact-shadows)) and `reflections` (off/medium/high:
  glossy surfaces' reflections on WebGPU with the look's post effects — see
  [Reflections](lighting.md#reflections)) and `shadowAtlas` (512–8192
  texels a side: the one depth texture every shadowed point, spot and area
  light draws its shadow into, a tile each; the lights largest on screen get
  the larger tiles and a light without room lights unshadowed — a quality
  budget, never a count of lights; see [the shadow
  rules](lighting.md#local-light-shadows-shadow-rules)).
  A level has no count of local or shadowed lights: projects that stored
  `localLights` or `shadowedLights` lose them on open ([Migration
  notes](migration.md#light-counts-retired)).

### Lighting tiers

One table in the engine (`LIGHTING_TIER_SETTINGS`) says what each tier sets:

| Tier | Surface cache | Live light a frame | Contact shadows | Reflections | Rays a texel | Finest texels reach | Shadow atlas |
|---|---|---|---|---|---|---|---|
| low | 32 MiB | 0 (saved light and probes, the sun's shadow map) | off | off | — | — | 2,048² (8 MiB) |
| medium | 64 MiB | 1.5 ms | on | medium (screen-space, traced where the screen has no answer, probes on rough surfaces) | the engine's counts | 12 m | 4,096² (32 MiB) |
| high | 128 MiB | 3 ms | on | high (more steps, more traced rays) | twice | 24 m | 8,192² (128 MiB) |

Voxel worlds are lit by the [voxel light volume](voxel/world.md#light-in-a-voxel-world)
on WebGPU at medium and high; the tier's `voxelLightVolume` settings say how
(high lists 24 lamps a brick and refines twice as long). Low draws direct
light and shadows only, the flat ambient at the tier's `indoorShare` (0.2)
under a roof; a level's `voxelLight` (`volume` or `off`) lays its own choice
over its tier's, and `ctx.scenes.ready` then has no volume to wait for
(`nearSettled` reads true).

Fluids take the tier's `fluid` row: low draws no refraction and no light
shafts under water, a 16 m ripple field and four waves a surface; medium
and high refract, draw shafts, a 32 m and a 64 m ripple field and up to
eight waves ([Quality tiers](voxel/fluids.md#quality-tiers)).

The device picks the starting level when neither the player, the game
(game control, `environment.quality`) nor the page names one: once its
renderer is up it takes the device's tier and starts at the highest level
whose tier is at most that (none: the lowest level). A level that names no
tier counts as medium, and a name the levels lack (a mistyped `?quality=`, a
removed starting level) is passed over for the device's choice. The rule,
written to the console once (`[thirdlight] quality: …`):

- WebGL 2 or a software adapter (SwiftShader, llvmpipe): low — no compute,
  so the light is the saved light whatever the level.
- WebGPU on a phone or tablet GPU (Qualcomm, ARM, Imagination, Samsung): low.
- WebGPU on Intel's integrated graphics (Iris Xe, UHD, and the "Intel Arc
  Graphics" of Core Ultra laptops, Xe-LPG and Xe2-LPG): low — the engine's
  floor GPU.
- WebGPU on another integrated GPU (Apple, an AMD APU that names itself
  one): medium.
- WebGPU on a discrete GPU (NVIDIA, an Intel Arc A- or B-series card, AMD
  Radeon RX or Pro): high. Intel's architecture decides first; without one,
  the card's model number in its name.
- Anything the adapter does not tell apart: medium.

Scripts read the tier and whether the light has
settled in `ctx.lighting` (`tier`, `live`, `settled`, and `justSettled`, true
in the one step after it settled — a loading screen can lift then); UI
documents read `$flow.stats.lighting`, which also says whether the voxel light
round the camera has settled (`nearSettled`, what `ctx.scenes.ready` waits
for until the scene is first ready after its load; it may turn false again
after an edit or a lamp change beside the camera while the flag stays true).

The player picks the level in the [graphics menu](graphics-settings.md), with
the `setSetting` action (`quality`: a level's id, or `auto` for the one the
game starts at) or in a settings field bound with `engine: 'quality'` (an enum
of the project's level ids and `auto` — the project check refuses one it
lacks), and changes single settings over it. A running Play switches level for the rest of
the session with game control — `tl_game_control {command: 'setQuality',
level}` or `POST …/play/<id>/control {"command":"setQuality","level":"low"}`
(presentation only: not simulation input, not the player's saved setting, and
without the changes they made to theirs; a level the project lacks is
refused) — to compare levels in one session.
Scripts read the level drawn in `ctx.stats.quality` (UI documents:
`$flow.stats.quality`). Play diagnostics report `renderer.quality` (`level`,
`levels`, `source` page/chosen/project/device/highest, `tier`, `device` (the device's tier, its GPU class and the rule's line), `pixelRatioCap`,
`shadowMapSize`, `lodBias`, `keyShadowMapSize`: the key light's
map as drawn) beside `renderer.render` and `renderer.environment` (passes,
samples). The page flag `?quality=<id>` pins a level (the perf harness's
`--switches quality=low`). The Scene view draws the starting level (the
device's when the project names none) at full resolution. A level change rebuilds the post stack only when the passes
change and frees the old one; shadow-casting lights are made again at the new
size.
