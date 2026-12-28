# Play tools

What the MCP play tools (and their HTTP routes) do: reading this manual
over MCP, driving a play step by step, the engine's version, headless
play-tests, screenshots, replays, plays that ended, where a Play's start time
went and how a Play loads.
Connecting MCP: [Deployment](../../deployment.md#mcp-coding-harness); step
by step: [the play-testing guide](../guides/playtesting.md).

## Reading the manual over MCP

The MCP server's instructions tell an agent to start at
`tl_docs {topic: "getting-started/first-project"}` and to look an op, a
component or a script call up before using it. `tl_docs` answers from the
manual of the running build:

- no topic: the contents (the manual's index and the reference's topic
  kinds with their counts);
- a page: its path without `.md` (`guides/terrain`, `concepts/game-flow`,
  `reference/ops`, `deployment`);
- a section: `page#anchor`, from its heading to the next heading of its
  level; a link copied from a page (`../features/voxel/world-editor.md#sculpt`)
  works as it is;
- a reference topic: `op.editVoxels`, `component.light`, `ctx.voxels`,
  `node.material.pbr`, `limit.MAX_TAGS`, `tool.tl_command` (a tool's full
  text; `tool.tl_command.voxel-worlds` one area of it);
- `query`: topic names and titles holding every word, best first (up to 40;
  when nothing is named so, the sections whose text holds them).

An answer carries at most 20,000 characters of text. A longer page or
section comes in parts: the answer says `part`, `parts` and `next` (the
call for the next part), and a page in parts lists its sections so you can
ask for one. An unknown topic is `docs_topic_not_found` with suggestions.
The tool descriptions in `tools/list` are short summaries; each points at
its `tool.<name>` topic, which holds everything the description used to say.
Over HTTP: `GET /api/v1/docs?topic=…` (or `query=…`, `part=n`) with any
token.

## Driving a play step by step

`tl_input_exercise` drives a play step by step. A frame may
hold for `steps` steps (up to 7,200 in one call; its first step as written,
the rest with pressed actions held); steps no frame covers are neutral. A
frame's `ui` edges (`up`, `down`, `left`, `right`, `submit`, `cancel`,
`pause`) drive menus like the keys, also while the game is paused. Its
`pointer` goes through the UI hit test: a press and release on a UI button
clicks it, and scripts read `ctx.input.pointer().overUi` (the real mouse
too). A `gamepad` `{buttons, axes}` is a virtual standard pad read through the
project's bindings, and it acts as a real pad: a button going down is
`ctx.input.anyPressed()` (`button0`…), and its use makes a pad the device in
use (`ctx.input.device()`, the glyphs of texts and `glyphLabel`) until a key or
the mouse is used. `tl_game_observe` lists the shown widgets' rectangles in
`ui.elements`. With `restart: true` the exercise restarts the
game and applies its frames from the new run's first step;
`tl_game_observe`'s `run.lastInput.digest` is the world's digest right after
its last step, so the same frames run twice give the same digest when the game
is deterministic. With `hold: true` the game holds right after
the exercise's last step until the next exercise, which begins at exactly the
next step: a tool can observe, decide and go on step for step, whatever the
time between its calls. `tl_play_start {threads: "worker"|"single"}` picks
where one play's simulation runs; start `variables` apply at the start and
again at every restart (a replay, a shell's New game).

## Which engine is running

`tl_inspect target="engine"` (or
`GET /api/v1/engine` with any token) answers the version, commit and lockfile
the backend started with, the build it started with (`dist/build-info.json`,
written by `npm run build`), its start time, and `dist.newerThanProcess`: true
when dist/ was rebuilt after the backend started — restart the service
(`sudo systemctl restart thirdlight`) to run it. `manual {dir, pages, topics}`
says which manual `tl_docs` reads: the copy in `dist/docs/` the build made,
read when the backend started (else the checkout's `docs/`), so it describes
the code that runs. Graph materials are compiled
by the backend when it loads a project and after every change:
`tl_diagnostics` lists the broken ones in `materialProblems` (and logs a
`material_graph_problems` entry when problems appear), and
`tl_content_query target="materials"` pages every material with its
problems (`withProblems: true` for the broken ones only).

## A run that failed

`tl_game_observe`'s `state` is `running`, `paused` (the engine pause, a
menu, a game mode) or `failed`: an engine error stopped the run (a physics
or module failure, or a script's `prepare` or `instantiate` at the game's
start). A failed run takes no more steps, not even a replay; start a new
play. Its observation adds `error` `{code, message}` (and, when known,
`stepIndex` and `moduleId`), the error that stopped it; `tl_diagnostics`
`runtime.errors` has the same entry with its source line. A play-test whose
game fails ends with `playtest_game_failed` and that error.

A script that throws does not fail the run: that script on that object is
switched off, everything else keeps stepping and `state` stays `running`
([what stops and what does not](../concepts/scripts-and-the-step-model.md)).
Its error is one `runtime.errors` entry (with `entityId`, the step and the
source line), one Problems line per different error, and in a play-test the
run's `errors`. Read `tl_diagnostics` after every play: a game that "runs"
may have a script switched off.

## When the game cannot go on

A run that failed keeps its last frame for good, and a page without a
graphics device shows black while the simulation goes on behind it. The page
says so itself, in a box over the whole game, in Play and in an exported
game:

| Box | When | What it offers |
| --- | --- | --- |
| **The game stopped** | the run failed (`state: "failed"`), with the error in small type | **Start again** |
| **Bringing the picture back** | the graphics device is gone for more than a second and is asked for again ([the renderer](rendering.md#renderer-backends)) | nothing to do: the box goes once the scene is drawn again with its voxel ground round the camera, or 30 s after the first frame |
| **No picture** | no device came back (the renderer's state is `failed`), or every frame has failed for 5 s, with the reason in small type | **Start again**; over frames that fail the box goes by itself when one is drawn |

**Start again** reloads the page of an exported game: it begins as at a
start, with its saves. Play has no button there; the box says to stop Play
and start it again. A game that held the mouse pointer gives it back when a
box with a button opens. The box carries `data-tl-run-notice` (`run_ended`,
`picture_lost`, `picture_gone` or `picture_fails`), which a page test can
wait for.

A desktop build has one more way to end, its page's process: see
[Playing a build](../guides/desktop-export.md#playing-a-build).

## Diagnostics and observations that fit

`tl_diagnostics` with a play id and `tl_game_observe` answer at most
16 KiB, and they never drop an error to fit:

- **Copies are one row.** Rows that differ only in the step and the object
  (the same error from 16 copies of an object, a log line written every
  step) fold into one with `count`, `firstStep` (`stepIndex` is the newest)
  and the first four objects in `entityIds`. The Console shows it as `×16`
  with the step range and the objects (a script error's text leaves its
  object out, so the copies fold; `entityId` names it). The play log keeps 32 rows; log lines never hold
  more than half of them while errors need the room.
- **Trimmed, never refused.** Over the bound, copies fold first; then the
  other lists lose their oldest rows (the longest list first); then
  `runtime.errors` its oldest log lines; then whole parts go (largest
  first); errors go last. An observation's header (ids, step, `state`,
  `error`, `inputMode`, `sound`) is never cut. The answer's `trimmed` note
  says what went, by path, with counts (`logEntries`, `errorEntries`,
  `lists`, `omitted`, `merged`).
- **`sections`** asks for only the parts you need, chosen before the trim:
  `tl_diagnostics {playSessionId, sections: ["runtime"]}` (the errors and
  log lines live in `runtime`), `tl_game_observe {playSessionId, sections:
  ["player", "scenes"]}` (the header always comes too). An unknown name is
  refused with the list of valid ones.
- **UI values by name.** An observation's `ui.values` is the UI view model
  only while the whole model's JSON fits 4 KiB; past that it gives
  `ui.valueKeys` (the model's top-level keys) instead. A test bot that
  reads one screen names it: `tl_game_observe {playSessionId, uiValues:
  ["battle"]}` (or `POST /play/<id>/observe` with `uiValues`; 1-16
  top-level keys) gets those keys in `ui.values` whatever the model's size,
  with `valueKeys` beside them; the rest of the observation is trimmed
  round them (the `trimmed` note says what went). `ui.valuesLeftOut`
  `[{key, reason, bytes?}]` names each key not returned: `absent` (the
  model has no such key) or `too_large` (that value alone passes the room
  the 16 KiB bound leaves). With `sections` too, only those parts come
  besides the header and the `ui` part carrying the asked values.

## Headless play-tests

`node tools/playtest.mjs <game folder>
--input script.json` (or the MCP tool `tl_playtest {frames}`) plays the game
from its start with an input script — `tl_input_exercise` frames counted from
the run's first step, as long as an hour — and prints JSON: per run the run
digest and the observed fields (`--fields player,ui.values`, `--at 60,400`
for observations inside the run) and whether the runs agreed. `--runs N`
plays it N times, `--threads both` in the simulation worker and on a single
thread; every run begins with a restart and the script is sent as exercises
that hold the game in between, so the runs of a deterministic game give the
same digests. `tl_playtest {recording}` takes a Play's recording (`tl_game_control`
`recordStart` / `recordStop`) as the script instead ([Online](online.md), "Recording a Play").
A restart starts the run as the first one started: the
physics world rebuilt round the players' start places, scripts, timers,
random numbers, counters, conversations, timelines, sounds and the save play
time from the start, a streamed world's rings round the start (a streamed
terrain once the page holds its start tiles). `--driver bot.mjs` runs the project's own driver instead: a
Node module of the game folder whose default export `async (game) => result`
plays each run with `game.step(frames)` (returns the observation after them),
`game.wait(n)`, `game.observe()` and `game.log()` — a genre's test bot is
game code and lives in the game's repository; the engine ships none. Drivers
run from the command line only (the MCP process runs no project code). With
no editor open the backend plays in its headless editor; the game runs at its
step rate. The exit status is 0 when every run finished and they agreed.

## Screenshots

`tl_screenshot` draws the game's UI (documents, fades, the pause panel,
overlays) over the frame; `ui: false` (also on the HTTP route) gives the
frame alone. It always answers: a capture the preview cannot make comes back
as `relay_failed` with the preview's code in `cause` (`screenshot_failed`,
`render_failed`, `not_ready`) and its reason in the message. The first
capture after GPU errors in the frames just drawn is refused
(`screenshot_failed`; the message names the frames: the canvas may still hold
the one before them; see `renderer.gpuErrors` in [Debugging](debugging.md)).
While the same errors go on (a refused binding repeats every frame), later
captures answer the picture with `stale`: why, with the frame numbers, so a
lasting error does not blind every screenshot. A blank picture is refused:
every pixel transparent, or every pixel plain white while GPU errors are near.
A frame drawn all one colour without GPU errors (a fade to white or to black)
is a picture. A PNG over the
1 MiB bound is captured again at a smaller width; the reply's `width` says
which. It works the same on the WebGPU and WebGL 2 renderers. Over MCP the
PNG comes back as an image block next to the reply's JSON, so an agent can
look at it; the HTTP route answers it as a `dataUrl`.

## Replays

`tl_game_control` `replay` answers once the restart is applied: `runId` is
the new run (`<snapshotId>#<run>`, the run counting every restart of the
play) and `restart {state: "applied", atStep}`. When the game takes no step
within half the relay's timeout (paused, held by the debugger, a
busy page), it answers `restart {state: "pending"}` with the run id the
restart will have; the restart still applies at the next step, and
`tl_game_observe`'s `runId` shows it.

## Plays that ended

A play that has ended says why. `tl_game_observe`, `tl_diagnostics`,
`tl_game_control`, `tl_screenshot`, `tl_input_exercise` and `tl_play_stop`
on it answer `play_not_found` with `ended {reason, presented, at, detail?}`
(`request`, `preview_failed` with the preview's code and message,
`preview_timeout`, `expired`, `session_lost` — the editor page that ran it
closed or was loaded anew, another browser opened the project while the page
was gone, or the owner's browser took the project over from the headless
editor) and the reason in the message. A play
that ended before it was presented (other than by a Stop or a reported
preview failure) is also listed in the project's problems
(`tl_diagnostics` without a play id). The backend keeps the last 64 ended
plays for an hour (their end, not their scene); an older one answers a
plain `play_not_found`, as does an id the backend never had.

**A play lost to a backend restart** answers `play_ended` (404) with
`ended {reason: "backend_restart", presented, at}` (`at`: when the backend
started again) and a message saying so, on the same tools, for an hour
after the restart: the play is gone (start a new one), and it was not the
game that ended it. The backend writes the ids of its live plays to
`.live-plays.json` in its data folder whenever one starts, is presented or
ends, so the next run knows them however the last one ended (a stop, a
crash or a kill); it reads the file once at start and empties it.

## How long a play lives

A play in a person's editor lasts for as long as that editor is open. One
that the backend's own headless editor runs ends by itself after 30 minutes
in which nothing used it (`ended` reason `expired`). Anything that reads or
drives it (`tl_game_observe`, `tl_game_control`, `tl_input_exercise`,
`tl_screenshot`, `tl_diagnostics`) pushes that limit forward:
`tl_play_start` answers its `expiresAt`. The play's content (its scenes,
scripts and files, `playContent.expiresAt`) stays readable for as long as
the play lives, so a long play-test can still load a scene it unloaded, and
for a minute after the play is stopped (a play that ends by itself after
its 30 minutes takes its content with it).

**When the editor's connection breaks** (the line drops, the computer
sleeps), the game runs on in the page and the play waits for it with its
files. The editor connects again by itself, within seconds of the line
being back, and the play goes on. Until then tools that ask the page get
`session_unavailable`; `tl_play_stop` works. A play whose page is not back
within the 30 minutes ends (`expired`), as does one whose page is loaded
anew or whose project another browser opens (`session_lost`). An editor
that comes back with a play the backend no longer has says so over the
game: what the game has not loaded yet stays missing, so stop it and press
Play again.

## Where a Play's start time went

`tl_diagnostics` on a play
has `startTimings` — stages in ms from the preview page's time origin
(`epochMs`): `bundleFetch`/`bundleEval` (the game bundle), `handshake`,
`snapshot`, `manifest`, `startScenes`, `worker` (overlaps the reads),
`assets`, `mount`, `models`, `ready`, `rendererInit` and `firstRender` (the
first drawn frame's own call), then `firstFrameMs` and the frames in the
10 s after it (how many over 50/100/250 ms, the worst eight), and each scene
loaded during play (request, read, the frame that attached it, the frames
after). The reply's `buildTimings` is the backend's part (session, state,
capture, bundle, `closure.*`, publish, total; `closure.assets.arrays` the
texture arrays' part of the assets stage); the play-start reply carries
the same as `timings`.

While a start is being answered, `GET /api/v1/projects/:projectId/play/progress`
says which stage the backend is preparing (`stage`, `what` in words,
`elapsedMs`, `stageMs`, the stages done); the editor's Play button shows it
beside the button, and a refused or timed-out start names the stage it was in
(the editor's notice; `tl_play_start`'s `startProgress`). A start never waits
for a voxel material's texture arrays to be encoded: a map whose array is
still being made draws the preview an editor view made of it, else its
layers' mean colours (the colours the editor's Scene view shows first);
only when not even those can be made does every voxel map draw its plain
look. The reply's `textureStandIns` counts those maps, and the next Play has
the arrays. On a server with no texture encoder the arrays are never made:
each such Play draws the stand-ins, and the project's Problems say so
(`converter_unavailable`). An export always waits for them. Time to the first voxels is measured by
`node tools/voxel-bench/run.mjs play-start` (the press to the first near
chunk and far node drawn, stage by stage).

## How a Play loads

A Play (and an exported game) builds its shaders before it shows the first
picture and before it shows a scene that takes another's place: the
`precompile` stage above, and `renderer.precompile` in the diagnostics
(runs, failed, gave up, the last one's ms). Meanwhile the previous picture
stays. A scene that joins the loaded ones stops nothing: its objects come a
few a frame, each when its shaders are there. A scene's load hands everything it will draw to that build (the
world's surfaces in every pass, its kit pieces, far draws, models, ground
cover), and `ctx.scenes.ready` waits until none is still building, so a
loading screen held on ready covers the builds and the first frames after it
do not stall on a new shader (the first entry in a browser session pays the
most; the diagnostics' `programsAfterReady` names any shader still built
after ready, by material and pass: the aim is none). A shader the load did not
foresee is compiled beside the frames, by the graphics driver's own threads:
what needs it appears a few frames later, and a shadow map drawn without it is
drawn again; no frame waits. The textures of what is drawn for the first time go
to the graphics card a few a frame too (about 4 MB at 60 Hz; a larger one in a
frame of its own), and it appears when it has them: many new objects in one
frame, as after a quick turn of the camera, come one after the other instead of
stopping the picture. A lamp of a kind the scene did not have (its first
area light, its first lamp with a shadow, a cookie or its own light layers)
makes every lit shader another one: the game goes on with the ones it has while
the others are built, then the objects change over a few a frame, and the new
lamp, or its shadow, appears when all of them have. A quality change while
playing builds only what it changes: a
larger or smaller shadow map is resized without new shaders; a level that
changes shaders (another lighting tier, post effects, ambient occlusion)
holds the picture until the world, sky and fog are built (about half a
second is the aim, three seconds at most), then the game draws on while
the other objects' shaders build a few a frame, those objects hidden until
theirs are ready; while the game is paused, as behind its graphics menu, the
picture waits for all of them (`renderer.precompile`: `qualityHolds`, `qualityHoldMs`,
`qualityHoldsOver`, `background`). The voxel world's detail switches as
its chunks are rebuilt for the new level, and its textures are never
dropped: they stay drawn and sharpen in place (see
[voxel materials](voxel/materials.md)). Nothing goes black. Repeated objects of one material are drawn with one shader however
many batches or instance-set chunks they form (`renderer.batching.programs`;
`renderer.instanced` counts both).

From the second Play on, the browser takes the game's scripts and the
project's files from its cache: the preview origin serves the
game bundle and the worker scripts under `/play-build/<digest>/`, and a
project's models, textures, scene files and compiled scripts by their digest
under a per-project address, with `Cache-Control: private, max-age=31536000,
immutable` and the digest as `ETag` (a proxy in front of the preview origin
should pass these headers on). The page still checks every file against the
build before using it. The addresses change when the backend restarts.

A Play (and an exported game) reads only its start scenes' files before it
starts: the models, textures and bakes its start scenes use,
eight at a time, each checked against the build. A scene loaded later reads
its own when it loads (see [Scenes: preparing a scene](scenes-and-cameras.md#preparing-a-scene-and-scene-transitions)), and a sound is read when it first plays. The
diagnostics' `assetReads` counts what has been read so far.

The first picture of a Play or an exported game waits for its start scenes'
models and their shaders, the player's character included. It does not wait
for what is still being read or made: a voxel world's ground near the camera,
its far landscape and what grows on it, textures a material asks for later,
instance sets, clips and sounds are in it if they are there by then, and arrive
after it if not. A game that should show none of that keeps a loading screen up
until its scene is ready ([Game flow](../concepts/game-flow.md)). A Play that is still
loading keeps sending progress: the 15 s present timeout counts from the
last progress (a stage done, a file read, a model prepared), not from the
start, so a large project is not stopped while it loads and a hung one still
is.

## Component and content descriptors

`tl_content_query {target:"game", includeDescriptors:true}` also returns the
component and content descriptor registry: for every component and content
block, each field's type, unit, range, step, default, group, label, tooltip,
when it applies and which Scene-view handle edits it (about 120 KB; the
command route answers `queryGameConfig {args:{descriptors:true}}` the same
way, and the editor reads it with its first game query).
