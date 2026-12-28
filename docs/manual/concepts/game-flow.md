# Game flow belongs to your game

The engine does not know what a level, a new game, a restart or "quit to
title" is. Those are your game's flow, and your scripts build them from a
few engine tools. This keeps the engine usable for any kind of game.

## The tools

- **Scenes** load, unload and reload while the game runs:
  [`ctx.scenes`](../reference/script-api.md#ctx-scenes) has `load`,
  `unload`, `reload`, `status`, `loaded` and more. UI buttons have the same as
  the engine actions `loadScene`, `unloadScene` and `reloadScene`. This is
  the one way a game changes levels.
- **The active scene** decides the look: its sky, fog, post-processing and
  wind. At the start it is the first start scene. A load that unloads the
  active scene (`ctx.scenes.load(next, {unload: [current]})`) makes the
  loaded scene active (an unload of the active scene alone hands it to the
  first scene still loaded); otherwise the active scene stays as it is until
  your game calls `ctx.scenes.setActive(sceneId, {blend})`. So a scene that stays
  loaded, such as a start scene that holds a kept player, stays the active
  look while levels come and go: call `setActive` for each level whose own
  look should show.
- **Loaded, then ready.** A scene is `loaded` the step its objects are in;
  a voxel world it names then still streams in. **`ctx.scenes.ready(sceneId)`**
  is true once the scene is loaded and every voxel world its objects name is
  drawn round the camera's focus (every chunk within 16 m at full detail, and
  drawn by the page in a frame it presented, not only sent to it), its light round the camera has
  settled (the light volume within about 8 m lit; nothing to wait for where
  the quality level draws no light volume), the page has built the shader
  programs it will draw them with (none still wanted or building, so the
  first frames after ready do not stall on one: a loading screen held on
  ready covers the builds, a second or two more the first time in a browser
  session), it collides under every
  character, and it has its far field in view. A far cache the editor's
  backend is still building (after a world's format changed, it can take
  minutes) does not hold the scene: it is ready without it, nothing is drawn
  past the near rings until the cache lands, and Problems says so once
  (`voxel_far_cache_building`, with the backend's words: columns written,
  paused). A scene with no voxel world is ready when loaded.
  Only what can be drawn is waited for: a camera outside a world's box waits
  for the box's nearest chunk only while it is within the world's load ring,
  a character outside the world waits for nothing, and a world that could not
  be opened (a warning says why) or ground whose file cannot be read
  ([Problems names it](../features/voxel/creating.md#a-damaged-world-file))
  holds nothing up.
  The light farther off may still be settling (`ctx.lighting.settled`).
  Once a scene was ready after its load (or reload), the near field, the far
  field and the light are not waited for again: an edit or a lamp change
  beside the camera makes the light there settle again, and the flag stays
  true meanwhile, so a loading screen bound to it does not flash while a
  player digs (collision under the characters is still asked each time). A light
  brick that cannot get a slot in the light volume (its pool full round the
  camera) is not waited for.
  **Every load waits for its scene to be ready** (`waitReady` is true unless
  you pass `waitReady: false`): once the scene is in (its unloads done),
  `ctx.scenes.transition()` still shows it in its `loading` phase and a fade
  stays faded out until it is ready, so a loading screen shown while the
  transition is set lifts on a world that is drawn and lit. It waits at most
  30 s of game time: past that the transition ends anyway, and the run reports
  `scene_ready_timeout` (a warning in the log, a line in Problems) naming what
  it still waited for (the world opening, near chunks drawn round the focus,
  collision under a player, the far field, the light round the camera, the
  shaders: `programs`).
  `waitReady: false` ends the transition as the scene arrives.
- **A solid loading screen loads faster.** While nothing of the picture can be
  seen, the page makes the scene that comes in all at once, its shaders once,
  for the light and the look the scene has when all of it is there, and the
  work it would spread over many frames (ground, props, textures) takes the
  time it needs. The frames meanwhile are few; what lies over the picture
  still moves. A picture is not seen while a fade is fully dark, or while a
  UI document's outermost widget lies over the whole view with a solid
  `background` (`#rrggbb`, no opacity, filter or fade on it at that moment).
  A loading picture with a see-through edge, or a panel over a part of the
  view, leaves the picture to be seen: the scene then comes in a little a
  frame beside a picture that stays smooth, which takes several times as long
  in a big level. A menu over a scene that was already seen changes nothing.
- **The start scene behind a loading screen.** The start scenes are in at
  Play's start with no load of their own; they are held the same way: from
  the first step `ctx.scenes.transition()` names a start scene in its
  `loading` phase until every start scene is ready (within the same 30 s). A
  loading screen your director shows at Play's start and hides once
  `ctx.scenes.transition()` is null and `ctx.scenes.loading()` is empty lifts
  on the drawn world, with no call of its own. Loading the first level from a
  kept boot scene with `ctx.scenes.load` waits for that level the same way.
- **`ctx.scenes.reload(sceneId)`** puts a loaded scene back as it was
  authored, at the next step: its objects return to their places, copies
  its scripts spawned go, its scripts start over and its sounds stop.
  Everything else stays as it is: kept objects, the other scenes, the
  counters and the values in `ctx.save`. A "restart level" is a reload plus
  whatever your game resets itself.
- **Keep loaded** is a flag on an object (Inspector, or `keepLoaded` in
  [`updateEntity`](../reference/ops-detail-r-w.md#op-updateEntity)). A kept
  object, with its children and scripts, survives its scene being
  unloaded, reloaded or replaced by a save. Use it for the player, the
  camera, a director script that runs the whole game, the music. In the
  starters, the camera and the player are kept; the Hierarchy marks them
  **K**. The player can only leave with its scene when it is not kept.
- **Respawn**: [`ctx.lifecycle.respawn`](../reference/script-api.md#ctx-lifecycle)
  puts the player back at a spawn point.

## The next level, built by your game

Your game keeps its own level order (a list in a director script, or a
`next_scene` property on each level's exit). To move on, the director:

1. loads the next level and unloads the current one in one step:
   `ctx.scenes.load(next, {unload: [current], fade: 0.5})`
   (the old level stays in view until the new one is in; the view fades back
   in once the new level's voxels are drawn and solid);
2. once `ctx.scenes.status(next)` is `loaded`, makes it the active look:
   `ctx.scenes.setActive(next)`;
3. places the kept player: a listed spawn of the shell's scene list does it
   on load, or `ctx.lifecycle.respawn(spawnId)` once
   `ctx.scenes.status(next)` is `loaded`.

## A new game, built by your game

A common pattern is one **director** script on a kept object. Your title
screen's *New game* button raises a UI event; the director answers it:

1. reset the counters and `ctx.save` values your game uses;
2. unload the scenes of the old run;
3. load the first scene (or reload it if it is already loaded);
4. place the kept player (respawn, or the scene list's spawn on load);
5. stop its music and switch to the game mode for playing.

*Quit to title* is the same in reverse, and a level restart is a
`reloadScene` (or `ctx.scenes.reload`) plus what the game resets itself.
Nothing restarts the whole engine run.

## The old engine actions

Older projects may still use the engine actions `restartLevel`, `newGame`
and `quitToTitle`, or `ctx.lifecycle.restart()`. They restart the whole
run. Others move along the shell's scene list: the `nextScene` action and
`ctx.shell`. They all still work but are deprecated: each use writes one
line to Problems per Play naming its replacement. New games should not use
them. Their exact behaviour is in
[Migration notes](../features/migration.md#the-run-restart-and-the-engines-new-game-deprecated).

A full walk-through: [title, new game, restart and scene changes](../guides/game-flow.md).
