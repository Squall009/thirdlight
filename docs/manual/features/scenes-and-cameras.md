# Scenes and cameras

The view and its cameras, kept objects, several players' controllers,
scenes and loading them while the game runs, and virtual cameras. The
idea: [Projects and scenes](../concepts/projects-and-scenes.md) and
[Game flow belongs to your game](../concepts/game-flow.md); step by step:
[the cameras guide](../guides/cameras.md), [the game-flow guide](../guides/game-flow.md)
and [local co-op](../guides/co-op.md).

## The view, cameras and kept objects

The engine owns the view. A camera is a shot: a `virtualCamera` (GameObject
→ Cameras → Camera for a plain one; follow, orbit, top-down, rail and track
rigs as before) in any scene, any number of them. The view shows the enabled
camera with the highest priority (on a tie the one activated last); its
lens is the camera's own `fovY`/`near`/`far`, else the project's camera
settings (Gameplay → Camera: `camera_fov_deg` 60, `camera_near_m` 0.1,
`camera_far_m` 100). Where a voxel world draws, the far plane is at least
the detailed ground's reach: models, plants and kit
pieces show as far as the detailed ground even with a shorter lens, and the
far field draws past it whatever the lens; hide things with fog or the
world's draw distances, not the far plane. With no camera live the view holds a default pose
(1.6 m up, 6 m back along +Z, looking down −Z): Play and the export start
anyway and write one Problems line ("no camera is live when the game
starts"); the game's log warns whenever the view falls back to it.
There is one view, or one for each player on a
[split screen](players.md#the-screen). All of what is said here then holds
for each of them on its own: every camera of the scene is there in every
view, and one that follows a player's character follows each view's own
player. While a [screen that splits](players.md#one-picture-that-splits) is
one picture, that camera follows the middle of all of them.

Checked when the game starts (Play and the export), not per edit — each a
Problems line: no camera live (warning), a player in a scene the game does
not start with (warning: loading it is refused while the game runs), one id
kept loaded in two scenes (refused), Keep loaded under an object that is not
kept (warning). Any number of player controllers may start together
(see [Several player controllers](#several-player-controllers-local-co-op)).

### Several player controllers (local co-op)

A scene may hold several objects with a Character controller. Each has its
own physics body (they pass through each other and are never in the way of a
ray or an overlap query), its own input and its own state. They share one
view, unless the players have a [split screen](players.md#the-screen).

**With [player settings](players.md)** (Project Settings → Players) each
controller belongs to the player its **Player** number names: everybody reads
the same actions on their own device, players join and leave, and a
character's script means its own character. This section says what holds for
several controllers either way, and how a game without player settings tells
them apart: there one player drives them all, and each reads its own actions.

- **Input.** Without player settings, each controller names the actions it reads — `moveAction`,
  `jumpAction`, `runAction` (3D), `climbAction` — so the second player reads
  `move_p2` and `jump_p2` (any names) bound to its own keys. A gamepad
  binding may name one pad: `pad` is the pad's slot (0 for the first pad the
  browser lists, up to 3; Project Settings → Input, "pad 1"…"pad 4"), so each
  player plays on a pad of their own; without `pad` a binding reads the pad
  used last, as a one-player game does.
- **Scripts.** Every call about "the player" names the controller's object
  and defaults to the first controller (the first in the scene's order; with
  player settings, to the script's own character, else the first player's), so
  a one-player game never names it: the intents `control_move`,
  `control_jump`, `character_move`, `character_place`, `character_enable`
  and `respawn` take `entityId` right after `kind`;
  `ctx.character.impulse(v, entityId?)` (and `place`, `walkTo`, `turn`,
  `stop`, `setEnabled`), `ctx.lifecycle.respawn(spawnId?,
  entityId?)`, `ctx.physics.characterState(entityId?)`,
  `ctx.physics.characterResult(entityId?)`, `ctx.game.health(entityId?)`.
  Visual-script nodes drive the first controller (their player input picks
  another where they have one).
- **Triggers, switches, pickups.** Every player takes part: a trigger's
  `enter`/`exit` events name the player (`by`), its signal fires when the
  first player enters and its exit signal when the last one leaves; a
  switch or a collectible reacts to any player (a collect event's `by` names
  who).
- **Placement.** A scene transition's arrival, a listed scene's spawn (each
  kept player) and a run restart place every player; a respawn or a
  `character_place` places the one it names.
- **Saves.** The save's `world.character` is the first player's place;
  `world.characters` keeps the others by their object (an older save has
  none: they stay where they are).
- **Observation.** `tl_game_observe` (and the export's
  `window.__thirdlightObserve`) add `players` [{id, x, y, z}] when there are
  several; `player` stays the first one's.
- A player may be in any scene: it arrives with its scene, where it stands
  there, and joins the others after them. It leaves with its scene unless
  it is kept loaded, and comes back where the scene puts it.

**Upgrade (schemaVersion 7, on open).** A project's scene `camera` entity
becomes a fixed virtual camera at the lowest priority, where it was placed
(the view whenever no other camera is live, as before); its lens becomes the
project's camera settings where it was not the default. The camera and the
player (each start scene's controller) were never unloaded before, so the
object at the top of each one's hierarchy gets **Keep loaded**. A game with a
camera entity in a start scene, or a title scene holding the camera and the
player, plays as it did; clear Keep loaded to let them go with their scene.
A 3D character moves as it did: a project then on 3D physics without any virtual camera
moved along the world axes, so the upgrade sets each controller's **Move
relative to** to **World axes** (`moveFrame: "world"`); a project with virtual
cameras keeps **Camera**, as they turned the input before. Only where such a
project's old scene camera, turned about Y, is the one live shot does the
input now follow its heading; the upgrade notes name that camera.

Scripts: `ctx.spawn(prefab, {position, keepLoaded: true})` spawns a kept
copy; `ctx.entity(id).set('object', {keepLoaded})` keeps an object (and its
children) or lets it go (refused for an object under a kept parent, and for
a kept object whose scene is not loaded); `get('object').keepLoaded` reads
it. A save's world (an opt-in section, see [Saves](saves.md)) never destroys a kept
object; the engine saves nothing for them — a game fills them in from its
own save data.

## Scenes

A project has one or more scenes, one file each. Entity ids are
unique across the whole project. One command edits one scene.

- **Start scenes.** The game starts with the scenes in the start set,
  merged. The player (the controller) is made when the game starts, so it
  is in a start scene; cameras and spawns may be in any scene.
- **New objects** go into the scene the editor has active (or their
  parent's). Over the API `createEntity`, `createEntities`,
  `instantiatePrefab` and `pasteEntities` need a `sceneId` or a `parentId`:
  there is no default scene (copies of objects named by `entityIds` stay in
  the originals' scene without either).
- **Copying into another scene**: copy the objects, make the other scene the
  active one and paste ([Duplicate, copy and paste](editor.md#duplicate-copy-and-paste)),
  or `pasteEntities {entityIds, sceneId}`: they stand where the originals do.
- **Moving between scenes**: drag objects onto another scene's header or
  rows in the hierarchy, or `moveEntities {entityIds, parentId, beforeId?,
  sceneId}`: they move with their children into that scene, ids (and so
  every reference to them) and world positions kept, one undo for both
  scene files.
- **Lights belong to scenes** ([Lighting](lighting.md)). Any scene may hold any light:
  at most one directional, one ambient and one hemisphere light per scene,
  and any number of point, spot and area lights. With scenes loaded together (start scenes in
  their listed order, then loads in order), the most recently loaded
  scene's directional light is on and the others are off; the same for
  ambient and hemisphere lights, each kind on its own (a scene with only a
  sun keeps the fill light below it). When that scene unloads, the previous
  one's light comes back. Such a change only sets values: no program is
  built for it, and the sun changes together with its shadows once those are
  drawn, a few frames later. Point, spot and area lights of every loaded
  scene are all on (no count; each pixel loops over the lights of its light
  cluster). The Scene view applies the same rule to the open scenes, in
  hierarchy order. Play diagnostics (`renderer.lights`) name the
  directional, ambient and hemisphere lights that are on and count the local ones.
- **Spot light cookies**: Inspector → Light → Cookie picks a
  texture the spot projects through its cone (as three's `SpotLight.map`
  does; white passes the light, black blocks it, colour tints it), in the
  Scene view, Play and the export, on WebGPU and WebGL 2, from a tile of
  the cookie atlas ([Lighting](lighting.md)). A GPU-compressed (KTX2)
  texture is read back on the GPU first, so its cookie shows a frame or
  two after the others. Directional lights take no cookie.
- **Point light cookies**: the same field on a point light patterns its
  light all round (a lantern's bars, a chandelier's arms) for the price of
  one texture read, without shadow tiles. The picture is octahedral, one
  square holding every direction: straight down in its middle, the
  object's +X to the right and +Z to the bottom, the horizon the inner
  square standing on its corner, straight up in the four corners. It turns
  with the light's object. A lamp's own model should not also cast its
  shadow: leave the model out of the light's `shadowCasterMask`, or turn
  its shadow off.
- **What no cookie patterns**: fog, bounced light, and the diffuse light of
  static models that read the surface cache (medium and high quality;
  voxel walls, moving objects and everything at low quality take it).
- **In the editor.** Each open scene is a header in the hierarchy.
  - Click a header to make that scene active. New root objects go into the
    active scene; a child goes into its parent's scene.
  - **+ Scene** creates a scene, which becomes the active one.
  - Double-click a header name to rename the scene.
  - ★ adds the scene to the start set, or takes it out.
  - 🗑 deletes a scene. It shows only on an empty scene.
  - × closes a scene in this browser. Closed scenes are listed under
    "open scene…". Which scenes are open is remembered per browser, not in
    the project.
  - Drag objects onto another scene's header to move them there (above).
  - An editor session loads up to 65 536 objects over all scenes.
- **Loading at run time.** Scripts get `ctx.scenes`:
  - `load(sceneId, {at?: [x, y, z]})` requests a load. The page fetches
    `scenes/<id>.json` and checks its digest; the scene joins at the next
    step boundary. `at` offsets its root objects.
  - `unload(sceneId)` removes the scene at the next boundary.
  - `reload(sceneId)` puts a loaded scene back as authored at the next
    boundary: its objects return where they were authored (where it was
    loaded with `at`), the copies its objects' scripts spawned go, its
    scripts start over (disposed and made again, as at the start: no
    `onDisable`/`onDestroy`, `onEnable` again), its sounds stop. Kept
    objects (their scripts too), `ctx.save`, the counters and the other
    scenes stay as they are; a kept player arrives at the scene's listed
    spawn as on a load, and its other players come back where it puts them.
    An unloaded scene loads; a scene being loaded is left to arrive. A UI
    button does the same with the
    engine action `{do: "engine", action: "reloadScene", scene?}` (absent
    scene: the active one); `{do: "engine", action: "loadScene", scene}` and
    `{do: "engine", action: "unloadScene", scene}` are `load` and `unload`
    for a button (refusals are logged like a script's).
  - `status(sceneId)` returns `unloaded`, `loading` or `loaded`.
  - `loaded()` lists the loaded scenes.
  - A loaded scene brings its colliders, script instances, tags and triggers.
    An unload releases them: colliders leave the physics world, scripts get
    `dispose`, meshes and textures are freed, and a model no loaded object
    uses any more is released.
  - Kept objects (Keep loaded) stay when their scene unloads: they belong to
    no scene from then on (as spawned copies), and loading their scene
    again does not bring a second copy. A kept object's reference to an
    object of a scene that went reads as empty (one Problems line per Play).
    The player is the one object that cannot go: a scene holding a player
    that is not kept does not unload. When a scene of the shell's scene
    list loads, however it was loaded, a kept player arrives at that
    entry's spawn (a transition or the list naming its own spawn wins).
  - A replay returns to the start scenes. A start scene unloaded and
    loaded again takes its kept objects back, so a replay keeps them.
- **Scene transitions**: a trigger's scene transition loads and unloads
  scenes when the character enters it and can name a spawn it arrives at
  (see [Scene transitions](gameplay.md#scene-transitions-impulses-facing-camera-tracking-looks-and-event-sounds)).
- **Game rules in scripts.** There are no level bounds or kill heights any
  more.
  - `ctx.world.transform(entityId)` reads any loaded object's position,
    rotation and scale this step, local to its parent (as the Inspector
    shows them; for an object without a parent that is its world
    transform). `ctx.world.worldTransform(entityId)` (or
    `transform(entityId, {space: 'world'})`) composes them up the parents:
    where the object is drawn. Under a parent scaled unevenly and turned,
    its scale is the length of each world axis (Unity's `lossyScale`).
  - `ctx.lifecycle.respawn(spawnId?)` puts the character back at a spawn,
    facing the spawn's **Yaw**.
  - `ctx.emit({kind: 'pose', entityId, rotation: {yaw, pitch, roll}, scale})`
    (transform phase, an entity the script owns; degrees, applied yaw then
    pitch then roll; `scale` is a number or `[x, y, z]`; either may be left
    out) turns or scales it — a spinning sign, a pulsing light. It is visual:
    colliders keep their shape.
  - A call the runtime refuses does not stop the run: `ctx.emit` returns
    false for a refused intent (a bad value, the wrong phase, an entity the
    script does not own, a second write of a channel in one step) and
    `ctx.debug.command` answers no calls for a refused declaration; each
    refusal is one Console line. `ctx.game.add` refuses (false, one line) a
    counter name a save cannot keep (a letter or _, then up to 31 letters,
    digits or _); a save holding such a name still loads the rest.
  - Play diagnostics (the Console, `tl_diagnostics`) fit 16 KiB: a big
    report folds copies of one row (`×16`), then drops the oldest rows of
    other lists, then the oldest log lines, and its errors last, and says
    what went (`trimmed`). See [playtesting](../guides/playtesting.md). `physicsPenetrationCorrectedCount` counts steps
    the 3D character began inside a collider; `physicsDeepestOverlap` names
    the deepest one's entity pair. `physicsBoundOverrun` (present once there
    was one) counts the character moves the physics answered past its
    collision bound: each is cut back to the bound and the play goes on; it
    names the largest one's bodies and amounts and carries a warning.
  - Camera bounds are optional (Gameplay → Camera → "Keep the camera
    inside bounds").
- **Play and export** ship every scene file and load the others on demand.
  An exported game needs nothing else.
- **MCP.**
  - `tl_command createScene {name, sceneId?}`, `renameScene`,
    `deleteScene` (only an empty scene), `setStartScenes {sceneIds}`.
  - `createEntity`/`instantiatePrefab` take `sceneId` (or a parent: a
    create with neither is refused). `createEntity` takes every component
    `setComponent` adds, except those its `kind` makes (box, model).
  - `tl_inspect target="entities"` takes `sceneId` and names every entity's
    scene; `target="project"` lists the scenes.
  - `tl_game_control` takes `loadScene`/`unloadScene` with `sceneId`.
  - The game observation lists the loaded scenes.

## Preparing a scene, and scene transitions

A scene loaded during play is prepared before it appears:
its file, models, textures and instance buffers are read and parsed first
(its status stays `loading` until then). A scene that joins the loaded ones
then comes into the picture over the next frames, as many objects a frame as
fit about an eighth of it (two thousand objects take a second or two), and
the picture never stops for it: an object that needs a new shader appears
when that is built, one with new textures when the graphics card has them (they
go there a few a frame). Behind a loading screen that lets nothing of the
picture be seen, all of it comes at once and is ready much sooner
([Game flow](../concepts/game-flow.md)). A scene that is unloaded goes the same way, its lights
at once. A scene that takes another's place (`unload`) is shown whole in one
frame, and the last picture stays until its shaders are built: to walk from
one part of a world into the next without a stop, load the next scene without
`unload` and unload the one left behind once the player is past the border.
A voxel world streams the chunks round the camera once the
scene is in. The scenes a game is likely to
load next — the targets of the scene transitions in its loaded scenes and
the shell's next listed scene — are read ahead in the background (at most
four). A scene transition (a trigger's, the deprecated move along the shell's scene list,
or `ctx.scenes.load(id, {unload: [...]})`) keeps the scenes it unloads in
view until its scene is in, then swaps them in one step, so the view never
shows an empty world. Its optional `fade` (seconds, 0–5; `fadeColor`) fades
the view out before the swap and back in once the new scene is drawn; set it
in the Inspector under the trigger's Scene transition or on a scene list
entry. Scripts read the loading state with `ctx.scenes.loading()` and
`ctx.scenes.transition()`; UI documents with `$flow.scenes.loading`,
`$flow.scenes.scenes` and `$flow.scenes.transition.phase` (`out`, `loading`);
`tl_game_observe` shows `scenes.transition`, `preloading` and `preloaded`.
Every transition waits for its scene to be ready: a `ctx.scenes.load` with or
without `unload` and `fade`, a trigger's transition, a UI load action, a save's
scenes, and the start scenes at Play's start. Until the scene is ready the
transition stays in its `loading` phase (`ctx.scenes.transition()` non-null)
and a fade stays faded out: ready means its voxel worlds drawn within 16 m of
the camera at full detail in a frame the page presented, their light round
the camera settled (where the quality level draws a light volume), colliding
and with their far field in view, for at most 30 s of game time. A loading
screen shown while `$flow.scenes.transition` (or `ctx.scenes.transition()`)
is set therefore lifts on a drawn world, at Play's start too
([Game flow](../concepts/game-flow.md)). `ctx.scenes.load(id, {waitReady:
false})` opts out: its transition ends as the scene arrives (a scene loaded
in the background, with nothing to hide).
Each scene load in `startTimings.sceneLoads` also says whether it was read
ahead, when it was prepared, and the draw calls before it, of the frame that
attached it and the fewest in between.

## Cameras (virtual cameras)

A scene can hold **virtual cameras**: shots the game cuts or blends to.
Add one to any object with **+ Add component → Virtual camera** (Camera
group; presets: follow/orbit, orbit a point, top-down, fixed, first person),
or make one with GameObject → Cameras → Camera or First person camera.

**Which camera is live.** The enabled virtual camera with the highest
**Priority** (on a tie the one activated last, then the first in the scene).
**Enabled at start** off keeps a camera waiting for a script. Without an
enabled virtual camera the view holds the default pose (see
[the view](#the-view-cameras-and-kept-objects)).

**Rigs** (the **Rig** field; the Inspector shows the fields each uses):

- **Follow / orbit** — circles its **Target** at **Distance**, **Yaw** and
  **Pitch** (limits **Pitch min/max**), plus a **Target offset** (e.g. head
  height). The player turns it with the **Turn action** (an axis; a 2D axis
  turns with x and tilts with y), tilts it with the **Tilt action** and zooms
  with the **Zoom action** (between **Min/Max distance**). With **Occlusion**
  Pull in (below) it is pulled in front of colliders between it and the
  target. **Damping** lets it lag behind a moving target.
- **Orbit a point** — circles the **Point** (a world point with a Scene
  handle; absent: the target, else where it is placed). Each press of the
  **Turn left/right action** turns one **Turn step** (90° by default), eased
  over **Turn time**; tilt and zoom as above.
- **Top-down** — straight down onto its target from **Distance**, turned by
  **Yaw**.
- **Fixed / look-at** — where it is placed; with a target it looks at it.
- **Rail (path)** — rides a **Camera path** (another component: points as
  offsets from its object, drawn and dragged with the path handle; **Closed**,
  **Smooth**). **Progress** (0–1) is where it starts, **Rail speed** (m/s)
  how fast it rides, **At the end** stop, loop or back and forth. It looks at
  its target, or along the path.
- **First person** — through the eyes of its target
  ([below](#a-first-person-view)).

### A first person view

A camera with the rig **First person** looks out of its **Target**: the
player, or any other character. Its eyes sit **Eyes below the top** (0.1 m)
under the top of the character's capsule as tall as it is now, so crouching
and lying down lower them; **Target offset** moves them on, in the
character's own axes (z ahead). A target that is no character is looked out
of where it stands, plus the offset.

- **Looking.** The **Turn action** turns the view and the **Tilt action**
  tilts it (a 2D axis on Turn does both), between **Pitch min** and **Pitch
  max** (−85 and 85). A mouse turns it by how far it moved, not by how long:
  **Mouse speed** degrees for 100 pixels (6), the same at any frame rate.
  Bind the action to the pointer's movement counted in pixels
  ([Pointer bindings](input.md#pointer-input-and-3d-queries)) and set the
  map's cursor to locked. A stick or keys turn it at **Turn speed** (degrees
  a second). Zoomed in (a smaller field of view set by a script), both turn
  it less, by as much as the picture is enlarged. A follow camera has the
  Mouse speed too; without one it turns by the pointer as it always did.
- **Where it looks first.** The way its target faces, unless **Yaw** is set.
  A spawn, a respawn or a script that places or turns the character turns the
  view with it.
- **Walking the way you look.** Turn on the player controller's **Face the
  view** ([the 3D character](physics.md#the-3d-character)): the character
  faces where the view looks, so it strafes and walks backwards.
- **Leaning.** A **Lean action** (a 1D axis: −1 left, 1 right) moves the eyes
  to the side by **Lean distance** (0.4 m), tilts them by **Lean angle**
  (12°) and lowers them a little, over **Lean time** (0.2 s). A wall, or a
  crate beside the head, stops the lean where its **Collision radius** (0.2 m) leaves no more room. The
  character's body stays where it is: what can be hit of it while it leans is
  the game's to decide (a script reads `ctx.camera.get(id).lean`).
- **Stairs.** The eyes follow the ground's height over **Step smoothing**
  (0.08 s), so a stairway reads as a slope; jumps, falls and crouching are
  not smoothed.
- **The character itself** is left out of the picture while the view is
  inside it, with everything below it and what rides on its sockets; its
  shadow still falls. **Show target** keeps it in the picture (a body
  whose head is left out by its own model, for example).

Occlusion does not apply: the view is in its target.

`ctx.camera.kick(up, side?, seconds?, roll?)` pushes the view for a moment and
lets it swing back: a shot's recoil, a blow. Kicks add up, and what a script
aims through the view (`screenToRay(0.5, 0.5)`, the middle of the screen) goes
where the kicked view looks. For a recoil the player pulls back down, turn the
camera itself as well (`ctx.camera.set(id, { pitch })`).

### An object held in the view

A tool, a weapon, a lantern or a cockpit goes wherever a camera looks. Add
**+ Add component → Held in the view** to the object, or make one with
GameObject → Cameras → Object held in the view; what belongs to it (models,
boxes, an Animator, a Socket's riders) goes under it.

- **Camera** — the virtual camera it is held in. It is in the picture only
  while the view is there: a cutscene's camera does not show it, nor does a
  view on its way to another camera. Left empty: whichever camera is live.
- **Place** — metres to the right, up and ahead of the camera. **Rotation**
  turns it from facing ahead (a model faces its +Z, as models are made),
  **Scale** is its size there.
- **Own field of view** — it is drawn with this one whatever the view's is.
  A wide view stretches what is near its edge, and a view that zooms in
  enlarges everything: with a field of view of its own the object keeps its
  shape and size. 45 to 55 suits a tool in a view of 60 to 100.

**In the Scene view** it stands before its camera, where that camera's rig
puts it when Play starts, and its camera's frustum shows while it is selected.
The gizmo moves, turns and scales it there along its own axes (no grid: its
steps are the world's) and stores its place in the component. Its Transform is
not used. The Scene view draws it with the Scene view's own lens; its own
field of view shows in Play.

**In the game** it is placed by the very camera each frame is drawn with, so
it never trails behind the view, and drawn in front of everything that is not
held: it never cuts into a wall the player walks up to. It casts no shadow.
Where it reaches into a wall it is lit as at arm's length, depth of field
keeps it sharp, and it throws no shading on what stands behind it.

**Scripts** move it in its picture: `ctx.entity(id).set('viewAttach', {
position, rotation, scale, fovY })`, any of them, over what is authored. That
is a tool's sway, a recoil, a reload, a pair of sights brought to the eye.
Where it stands in the world a script reads as of any object, and what hangs
below it (a muzzle, a lamp, an effect) is there too. A shot goes from the
camera (`ctx.camera.screenToRay(0.5, 0.5)`), not from the muzzle, which may be
on the far side of a thin wall. A visual script has the same with **Set
component**.

It cannot also carry what places an object by itself: a collider or a loose
body, a controller, a mover, a patrol, gravity, a socket, a camera. A Socket on
one of its nodes works, and its rider is held with it.

Known limits: a part that reaches through a thin wall may take the light of the
other side; a held model with bones is placed no more exactly than any other
such model, which shows some kilometres from the world's origin; what is seen
through a held glass with a field of view of its own is a little off.

### What stands in a camera's way

**Occlusion** (the camera's **Occlusion** section). Each camera chooses
what it does about what stands between it and its target:

- **Pull in** (`pullIn`, the default) — a follow camera casts a sphere of
  **Collision radius** (0.2 m) from its target out to its distance, and sits
  where the sphere first meets a collider, so its near plane never cuts into
  a wall. What stands there or runs on rails counts: walls, the ground, props
  with colliders, lifts. It looks past what only passes by (characters,
  people, animals and [loose objects](physics.md#loose-objects-crates-barrels-balls))
  and past a voxel world's barrier cells, which nothing draws (walkers still
  stop at them). A collider's **Follow camera** says otherwise for one
  object: **Stops in front** for a boulder that would fill the view, **Looks
  past** for a lamp post or a pane of glass.

  It moves in fast: **Pull-in time** (0.1 s) is how long it takes to cross
  its whole distance while only the sphere grazes an edge; a collider that
  hides the target, or a move that would pass into one, puts it in front at
  once, as a cut (no drawn frame slides through the wall). Once the way back
  is clear it holds for **Hold time** (0.3 s), so a doorway or a pillar
  passing by does not pump it, then eases back out over **Ease-out time**
  (0.6 s). A zoom while nothing is in the way is followed at once. It may
  come closer than Min distance (never inside a wall).
- **See through** (`seeThrough`) — the camera stays where its rig puts it
  and what stands in front of its target thins to a dither (below; the
  project's see-through settings). For interiors and fixed or isometric
  views.
- **Cut away** (`cutAway`) — see through, and in a voxel world the room its
  target stands in is cut open from the target's head up: the room's roof
  and its overhang, its walls above the head and every storey over it are
  not drawn, read from the world's cells over the room (the classic
  roof-off view of top-down games). The roof still casts its
  shadow. Outdoors, or with no target, it is See through
  ([Rendering → See-through](rendering.md#see-through)).
- **None** (`none`) — neither.

A camera without a choice takes **See through** when the project's
Rendering → See-through is on, else Pull in (and None if its older
**Collision** switch is off), so a project made before the choice keeps its
look. The mode does not blend: a blend takes the incoming camera's at its
midpoint (see-through then eases its own fade; pull-in has already moved
each camera's pose, which blends as usual).

**Exposure** (the camera's **Exposure** section). **Auto exposure** makes
the camera expose the picture itself, as an eye adapts: each frame the
renderer measures the scene's average brightness (a log-average of a small
grid over the frame, before bloom and tone mapping) and moves the exposure
toward the one that puts that average on middle grey. **Metering**
Centre-weighted (the default: the middle of the frame counts most, a bright
sky at the edge less) or Average (the whole frame alike). **Compensation**
(EV, 0) shifts the result brighter or darker in stops. **Brighten speed**
(1 /s) is how fast it opens up after stepping into the dark and **Darken
speed** (3 /s) how fast it closes down in the light: per second, of the gap
in stops, so it settles to 95 % in about 3 / speed seconds (1 s into the
light, 3 s into the dark). **Min exposure** (0.0625) and **Max exposure** (2)
bound it, as multipliers like the look's Exposure: a night or a cellar never
opens past the max and stays dark, a sunlit plain never closes past the min.
Off (the default), the environment look's fixed Exposure stands. The
settings blend with the camera blend: blending to a camera without auto
exposure narrows its range to the look's exposure as the blend goes on, and
a cut to one shows the look's exposure at once. Bloom compares its threshold
with the exposed colour, so an adapted bright sky no longer blooms over the
frame. The cost is two tiny passes and a read-back, only while a camera that
adapts is on screen (see [Rendering](rendering.md)); the game canvas reports
the exposure drawn in `data-tl-exposure`.

**Blends.** When the live camera changes, the view moves from what is on
screen to the new camera: **Blend in** cut, linear or eased over **Blend
time** (back to the default pose: the camera being left sets it). A change
during a blend continues from the blended view.

**Lens and effects.** **Field of view**, **Near** and **Far** (absent: the
project's camera settings — a camera with a far plane of kilometres draws distant
scenery), **Letterbox** (black bars over the top and bottom, each that share
of the view height, blended with the camera) and a constant **Shake**
(amplitude, frequency, rotation).

**Pixel art.** **Pixels per metre** (any rig; the
[sprite sheet](sprites.md)'s own number) moves the picture in whole pixels of
that size at the target's distance. Without it the columns of a pixel picture
change their width one after the other while the view slides slowly. What the
camera moves together with its target is not stepped: the figure it follows
stands still in the picture, and the world goes past smoothly. The steps show in
a pan of the camera's own and in the ease that catches up with somebody who has
stopped. Only what is drawn is stepped, by at most half a pixel of the art:
replays, scripts and `worldToScreen` have the camera as it moves.

<a id="how-a-stick-turns-the-view"></a>
**How a stick turns the view.** A follow, orbit-a-point or first person camera
turns by its **Turn speed** with the stick all the way out. More of it, in the
camera's *Input* group:

- **Tilt speed**: up and down by themselves (absent: the turn speed).
- **Stick curve**: 1 turns as evenly as the stick is pushed. 2 turns a
  quarter as fast at half a push and as fast as ever at the rim, so small
  corrections get finer. The stick keeps its direction.
- **Faster at the rim** and **Rim time**: how many times faster it turns
  sideways once the stick has been at its rim for that long, for turning round
  quickly. It ends as soon as the stick leaves the rim. Not for an
  orbit-a-point camera.

None of these touch the mouse, which has its own **Mouse speed**.

**The player's own settings** lie over that, for every camera alike: how many
times as fast the stick and the mouse turn the view (0.1–5), and whether up
looks down, each for the stick and for the mouse. Add fields to the
[save schema's settings](saves.md) that drive `stickLookSpeed`,
`stickLookInvert`, `mouseLookSpeed` and `mouseLookInvert`. A menu's buttons
change them with the engine action `setSetting` (`step` 1 or -1: a tenth more
or less, or the other way up; or a `value`, a switch's being `on` or `off`) and
show them from `$flow.settings.<the field's key>`; a script may set them with
`ctx.saves.setSetting`. They are kept with the player's settings, and a
recording replays with them.

**Depth precision.** Project settings → Quality → Rendering → **Depth precision**
(`depth_buffer`): Standard (the default), Logarithmic or Reversed Z. The last
two keep close objects sharp while scenery kilometres away still sorts
correctly; reversed Z needs WebGPU or a WebGL 2 browser with
`EXT_clip_control` and falls back to standard otherwise. The game canvas
reports the mode in `data-tl-depth`.

**Scripts** (`ctx.camera`, and the Camera nodes of visual scripts):
`activate(id, {blend?, time?})`, `deactivate(id, …)`, `setPriority`,
`setTarget`, `set(id, {distance, yaw, pitch, progress, railSpeed, fovY,
letterbox, point, targetOffset, rotateSpeed, tiltSpeed, pointerSpeed, lean})`
(slow the turn while the player aims with `rotateSpeed`; the tilt goes along
unless `tiltSpeed` is given too. The player's own sensitivity is a
[setting](#how-a-stick-turns-the-view), not this. `lean` holds a first person
camera's lean, null gives it back to its action), `turn(id, steps)`,
`shake(amplitude, seconds, frequency?, rotation?, seed?)`, `kick(up, side?,
seconds?, roll?)`, `live()`, `blending()`, `get(id)`,
`worldToScreen(position)` and `screenToRay(x, y)` (screen coordinates 0–1
from the top left, with the aspect of the view the game is drawn in).
`setSeeThrough({enabled?, subjects?, radius?, softness?, maxFade?,
depthMargin?, fadeTime?, padding?})` changes see-through over the project's Rendering
settings (`subjects`: entity ids; `null` goes back to the camera's target;
`enabled` true or false holds over every camera's Occlusion until
`enabled: null` gives it back to the cameras).
Changes take effect at the end of the step; the camera is resolved in the
simulation step, so replays, the simulation worker and the export give the
same camera (and the same screen rays) bit for bit.

**See-through.** What stands between the camera and its target (or the
subjects a script names) thins to a dither in a soft circle round it. Only
true occluders fade: what stands in the space from the camera to the
subject's body (widened by the padding), nearer the camera than the body
along each pixel's own ray, and higher than half the subject's height above
its feet. Walls behind or beside the subject and floors never do. It is on
while a camera whose **Occlusion** is See through is on screen (the project
setting in Project Settings → Quality → Rendering is the choice of cameras
that make none), previewed with the Scene view's **see-through** switch
and changed by scripts with `setSeeThrough`. What fades, the subject list,
opting out, the setting's effect on loading and the cost are in
[Rendering → See-through](rendering.md#see-through); a voxel world's
cut-aways hide the storeys above ([the map and views](voxel/map-and-views.md#cut-aways-and-voxel-views)).

**Editor.** A selected virtual camera shows its frustum where its rig puts
it (the same maths as Play) and a line to what it looks at; the orbit point
and camera path points are Scene handles (one undo step per drag). What is
[held in its view](#an-object-held-in-the-view) is drawn before it.

**Observing.** `tl_game_observe` (and `window.__thirdlightObserve()` in an
export) reports `camera: { live, blend: {from, progress, style} | null,
position, rotation, fovY, near, far, letterbox, shake, target?, focus?,
heading?, leftOut?, held?, occlusion?, seeThroughLoaded?, seeThrough?,
exposure?, autoExposureLoaded? }`
while the game has virtual cameras (`target`: what the live camera follows or
looks at; `focus`: how far along the view that is, `{distance, share}`, with a
`share` below 1 while the view blends to or from a camera without one;
`heading`: the way a first person view is turned, without what shakes and
kicks it; `leftOut`: the objects it is inside of and does not show; `held`:
what is held in the view, `[{id, was, now, fovY?}]`, each place as ten numbers
in the camera's own axes: position (x right, y up, −z ahead), rotation, scale;
`occlusion`: the mode of the camera on screen;
`seeThroughLoaded` while a loaded camera chooses see-through; `seeThrough`
once a script set it; `exposure`: the auto-exposure on screen, blended —
`{auto, min, max, brighten, darken, center, compensation}`;
`autoExposureLoaded` while a loaded camera has auto exposure).
`tl_diagnostics` reports `renderer.environment.exposure {value, target,
metering, readings}`.
