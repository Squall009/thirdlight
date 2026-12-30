# Thirdlight traps

Collected from the manual's guides. Each names its guide for the details;
the exact fields and ops are in `tl_docs`.

## Commands

- **Whole documents and lists are replaced, not merged.** The environment
  document you name, the input actions, a scatter's species: read them
  first, change your part, send them back whole (`guides/environment`,
  `guides/input`, `features/voxel/scatter`).
- **A new object needs a scene** (or a parent); without one it is refused.
- **An input takes one wire** in material graphs and visual scripts: over
  the API, disconnect the old wire before connecting a new one.
- **An API instance brush stroke places nothing** unless it names its
  surface (`guides/instance-sets`).
- **Something in use cannot be deleted** (an asset, prefab, script or
  effect): the refusal lists the uses; remove them first.
- **An edit that changes nothing is refused with `no_change`.** A script
  that re-sends the values it read treats that answer as done.
- **Voxel worlds are edited by stroke commands, not by files**: the world's
  region files are the backend's; set and dig through the commands (or
  `ctx.voxels` in a running game) (`features/voxel/index`, `features/voxel/edits`, `features/voxel/scripting`).
- **A fluid's look is its material's**: a water body, river, sea or
  table only names a liquid material; change the look, waves and sounds on
  that material's `voxel.fluid` (one record serves every body using it).
  A body is finite unless `source`; the settle runs only in Play and
  exports (the editor writes bodies exactly), so dig in Play to see water
  run (`features/voxel/fluids`).
- **Block layers, heightfield terrain and generated architecture are
  retired**: a project holding them opens, Problems lists them
  (`retired-systems`), edits of them are refused `retired_format` and
  removing them passes. Build levels as voxel worlds; there is no
  converter (`features/migration#retired-level-systems`).

## Scripts

- **One script per object.** Attaching a second replaces the first; put
  more scripts on child objects or kept helper objects.
- **Unpublished code does not run.** Play runs the published script, and a
  running Play keeps the code it started with.
- **Only `check` type-checks.** A publish goes through with type errors;
  run `tl_script_publish {check: true}` first (`guides/scripts`).
- **A script that throws is switched off, quietly.** The game runs on
  without it; its error is in `tl_diagnostics` (`runtime.errors`) and
  Problems, not in the game's `state`.
- **Object and asset references start as `null`**, never `""`; a property
  default must be a literal.
- **A step that takes too long slows the game, not the picture**: the frame
  rate stays high while everything moves in slow motion. Look at the
  simulation in the profiler (`features/profiler`).
- **Library variables are shared** by every script importing the library;
  per-object state goes in the script's `state`.
- **Changing a library recompiles its users**; the change is refused while
  a user no longer compiles, and the new library version needs its own
  trust acknowledgment.
- **Events, signals, messages, spawns and scene loads arrive at the next
  step**, never in the step that asked.
- **`ctx.log` lines show among a run's errors** (code `behavior_log`); check
  the code before treating one as a failure.
- **Name assets through asset properties**, not string literals: an export
  ships only what objects and properties reference (or what carries a label
  or address).

## Game flow, saves and UI

- **The shell's title screen and its new game / quit to title actions
  restart the whole run** (deprecated). Show your own title mode or
  document.
- **Change levels with `ctx.scenes` `load` / `unload`**, not the shell's
  scene list (`ctx.shell`, `nextScene`: deprecated). A start scene that
  stays loaded stays the active look until `ctx.scenes` `setActive` names the
  level (`guides/game-flow`).
- **Under a paused shell screen nothing steps.** A button's UI event
  reaches scripts only once the game runs: add `resume` after it.
- **A scene reload does not move a kept player** and leaves a menu open;
  respawn the player and resume yourself (`guides/game-flow`).
- **Counters and `ctx.save` survive a reload**: reset what a new game must
  not keep.
- **A load arrives a step later**: restore scenes and the player when the
  result arrives, not right after asking (`guides/saves`).
- **A save never destroys or replaces kept objects**; fill them in from
  your own document.
- **Change the save document's shape, raise its version** and register a
  migration, or older saves stop loading.
- **A menu needs focus** (Modal or Takes focus) to take keys and pad.
- **Actions of an action map the current mode does not list read as
  released**: a mode listing only `ui` stops the character.
- **Scripts without a behavior group tick in every mode** (`guides/game-modes`).

## Play-testing

- **A big answer is trimmed, not refused**: read its `trimmed` note, and
  ask `tl_diagnostics` / `tl_game_observe` for `sections`. Repeated rows
  come as one with a `count`.
- **A test frame's action needs `p`** (none, pressed or released); a value
  alone does nothing. Frames count from the run's first step and must
  ascend.
- **`tl_playtest` refuses a game that starts paused** on a title screen:
  start it past the title with `sceneId`.
- **Nothing plays a sound before the first key press or click**; a
  headless play-test sees sounds as pending.
- **A rebind listens to the real device**; test input cannot answer it.
- **Pointer picks in 3D need 3D physics**; the 2D starter's physics is the
  2D plane. For a 3D project create from the `starter-3d` template (3D
  physics, follow camera, a small voxel ground, sky) instead of
  switching a 2D one.

## Cutscenes and characters

- **A sprite stands on its object's place**: with a player controller on the
  object, lift the capsule by half its height (`capsule.offset: [0, 0.9]`),
  or the figure floats that much above the ground (`features/sprites`; the
  `starter-sprites` template is set up so).
- **Motion matching needs clips that go somewhere**: a clip made to play on
  the spot cannot be matched, and the state then shows its first clip only
  (`guides/motion-matching`; the `starter-motion` template has a set).
- **A character climbs only what is marked, by its collider**: give the object
  `climbable` and a collider whose edge is where the hands should be; a move
  with no room for the body does not start (`guides/climbing` has sizes that
  work; the `starter-climb` template has them all, with an animator).
- **Walk a character with a Character track** (or `ctx.character` `walkTo`),
  not a Transform track: a transform key teleports the body; a walk uses
  its controller, collisions and animation (`guides/timelines`).
- **A character key acts one step after it fires**, and the track holds
  the player's input while it plays (its `playerInput` lets it through).
- **A walk can be blocked**: `walkState` says `blocked` after a second
  without getting closer; place the character or walk it round.
- **On the 2D plane** a walk goes along x and `run` changes nothing.
- **A player arriving with a later scene keeps its own controller
  settings**: give it Autostep to walk up low steps.

## Look, cameras and lighting

- **Keep one enabled camera in a start scene**; priority decides which
  camera is live, not order (`guides/cameras`).
- **Only the active scene's look shows** in Play; `ctx.scenes` `setActive`
  picks it (`guides/environment`).
- **Probe baking needs WebGPU**; a baked light gives moving objects only
  its bounce; changing an image sky after a bake makes probes stale
  (`guides/lighting`).
- **A graph material ignores the model file's own material**
  (`guides/material-graphs`).
- **Particles pass through the floor** without a collide block, and effects
  never change the game (`guides/effects`).
- **A per-object tint, fade or material parameter** takes that object out of
  its shared draw. Rare is fine; on every crate it is not
  (`guides/performance`).
- **A PNG texture does not stream** and is uncompressed on the GPU: import
  with a KTX2 encoding, except UI images (`features/assets#ktx2-textures`).
- **Instance sets cast no shadow and have no colliders** unless told
  (`guides/instance-sets`).

## Export

- **Serve the export over HTTP**; `file://` does not load.
- **An export is one revision**: change, then export again.
- **Changing the game's id loses the players' saves** (`guides/export`).
