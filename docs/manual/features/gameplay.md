# Gameplay

The gameplay components (movers, triggers, switches, collectibles, health,
patrols, gravity, climb volumes, hitboxes), scene transitions, impulses,
facing, camera tracks and regions, look overrides, event sounds, and the
game shell. The idea: [the game shell](../concepts/game-shell.md); every
field: [Components: Gameplay](../reference/components-gameplay.md).

## Gameplay blocks

The GameObject menu's create entries come from the component descriptors
(each component's `create` list; MCP reads them with the
descriptors). In a v4 project: **Spawn point**; **Gameplay** → a one-way
platform, a moving platform, a door (opens on the signal
`open`), a trigger, a scene transition (a trigger that moves the character
to another scene; needs a second scene), a switch, an object
with health, a collectible, a patrolling object, a hitbox, a crate to push and
a bystander ([physics](physics.md#loose-objects-crates-barrels-balls)); **Cameras**
→ a camera track and a camera region; **Light** → a fog volume. Colliders,
hitboxes and triggers are made with a depth. The hierarchy and Scene
view icons come from the descriptors too. Any object can get these in the Inspector
("+ Add component", Gameplay):

- **Mover** — a path of offsets from where the object stands (waypoints, x/y/z each),
  speed, ping-pong / loop / once, a wait at each stop, smooth easing, and
  "waits for signal" (a door or a lift that starts when a switch or trigger
  fires). With a box or polygon collider it carries the player standing on
  it (also one standing on its edge, its centre past the rim) and pushes
  every player it moves into; any collider that can move (box, sphere,
  capsule, convex) does, by its bounding box, and a
  plane-locked player is pushed within its plane. A mover rising beside or under the player
  (a gate opening, a pillar) pushes the player aside, never up: only a player
  above it rides it up. The Scene view draws its path. More
  signals — **Stop on signal** holds it where it is, **Toggle on signal** moves
  a held mover and holds a moving one (with **Moving** off it waits for the
  first toggle), **Reverse on signal** turns it around (a finished once-mover
  goes back to its start), **Return on signal** sends a once-mover back to its
  start from wherever it is, and its start signal out again; and a **gravity**
  easing: from rest at each point,
  speeding up evenly until the next (each stretch takes as long as at its
  speed). A script reads a signal's hold as `get('mover').active`.
  A door that is open while somebody stands on a plate needs no script: a
  trigger on the plate with mode "stay", signal `open` and exit signal
  `close`, and a door that starts on `open` and returns on `close`. Several
  plates may send the same two signals: the start signal wins when both come
  at once, so the door stays open until the last one is left.
- **Trigger** — an area that sends a signal when the player enters it
  (and, if set, another one when the player leaves it). Its shape is a box
  (width, height) or a circle (radius; tested against the player's capsule
  itself, not its bounding box); switching the shape in the Inspector
  replaces the size with a radius (1 m) and back. Mode "stay" sends the signal
  every step while the player is inside instead of once per entry. The
  Scene view draws a circle trigger as a circle with one handle that drags
  its radius (5 cm snapping, Shift for exact, one undo per drag).
- **Switch** — `interact` (the interact action while inside) or `stand`
  (a pressure plate); sends a signal. Its box is `size` [w, h] or [w, h, d]
  (absent depth: the width), centred on it.
- A collider's **one-way** flag: jump up through it, land on it from above,
  Down + Jump drops through, on a plane and in free 3D alike (turned, it
  holds only from the side its local +Y faces: a one-way wall). A spawn
  inside one is not blocked (the player drops to what is below).
- Colliders that share a face or overlap (a floor of tiles, a wall of
  stacked blocks, a slope cut in pieces) act as one surface: the player
  does not stand on or catch at the seams between them.

A HUD document shows counters and health through its bindings (see [the game shell](#the-game-shell-menus-and-hud-as-ui-documents)). `tl_game_observe` reports `counters` and `health`. Scripts use
`ctx.signals.emit(name)` / `.on(name)` (seen the next step),
`ctx.game.counter(name)` / `.add(name, n)` / `.health()` /
`.setVisible(entityId, visible)` (until the next run; it still collides),
and `ctx.physics.raycast(origin, direction, maxDistance, filter?)`,
`.overlapBox(center, half, filter?)` and `.overlapCircle(center, radius, filter?)` (the
entities whose colliders overlap, never the player; 1,024 queries per step
in all). With `{x, y}` points they ask on a plane: the plane the script's
object is locked to (`ctx.physics.setPlane`; its x along −Z on an X
plane), else its scene's default plane, else z = 0, finding what crosses
it; with `[x, y, z]` arrays `raycast` and `overlapBox` ask in the world
(see [Physics: queries](physics.md#queries)). Visual scripts: **Set plane**, **Set character
plane** (axis `none` frees it) and **Plane of**.

### Generic primitives

Components that work the same on a plane and in free 3D (the
Inspector's "+ Add component", Gameplay). They
carry no game rules: what a collected item, a hit or 0 health *means* is the
project's scripts' decision.

- **Collectible** — the character (the controller's object) touching its
  area (width, height and depth; default 1 m; `[w, h]` is as deep as it
  is wide) adds **amount** to a
  named **counter** (any name), hides it, sends its **on collect** signal and
  comes back after **comes back after** seconds (0: never). Scripts:
  `ctx.collectible.collected(id)`, `ctx.collectible.restore(id)`.
- **Health** — on any object: **maximum** and **start**. Scripts:
  `ctx.health.get(id)` → `{current, max}`, `ctx.health.damage(id, n, source?)`,
  `ctx.health.heal(id, n)`, `ctx.health.events()` (every object's events of
  the last step). There is no grace time, knockback or death rule: a script
  decides what `died` means (for example `ctx.lifecycle.respawn()` and a
  heal).
- **Patrol** — the object walks by itself at **speed**: **Edge to edge**
  (straight ahead from its **start direction**; turns at a wall ahead or a
  ledge past its front, probing from its **body** box with the wall and ledge
  probe distances; needs the physics world) or **Waypoints** (offsets from
  its start, back and forth or a **loop**), waiting **wait** seconds at each
  turn. With a [character body](physics.md#people-and-animals-you-bump-into) it is
  somebody who can be bumped into, that is its body, and a collider goes with
  it (without one a patroller has none). With a
  [Walker](walkers.md) on the same object the waypoints are where it goes, and
  it finds the way between them, round walls and people. Scripts: `ctx.patrol.get(id)` → `{direction, active}`,
  `ctx.patrol.setActive(id, on)`, `ctx.patrol.turn(id)`. The start
  direction may point anywhere (a y part walks it up or down, turning at a
  wall that way; only a walk along the ground looks for ledges).
- **Walker** — the object goes where a script or its patrol sends it, by
  itself: round walls, through doors, up stairs, out of other people's way:
  [Characters that walk by themselves](walkers.md).
- **Senses** — the object notices others: it sees who comes into its view and
  is not behind anything, hears noises and remembers where somebody was:
  [Characters that notice others](senses.md).
- **Gravity** — an object that is not a character (a patroller,
  an item, a prop without a collider) falls under the project's gravity
  (times its **scale**, capped at the project's fall speed) until its
  **body** (a box centred on it, 1 m by default; its character body, when it has
  one) rests on a collider below;
  it falls again when the floor goes. An edge patroller with gravity walks
  off nothing it did not before but follows the ground's height. Not with a
  mover or a waypoint patrol, and with a collider only when it has a character
  body too. Saves keep its height and fall.
- **Climb volume** — a box (centred on the object, turned with
  it) the character climbs in: while its capsule's centre is inside, pushing
  up or down (the move action's up/down, or the controller's **Climb
  action**) takes hold and moves it along the box's up axis, sideways input
  moves it across, at the controller's **Climb speed** (2 m/s), with no
  gravity; a jump press lets go with a jump, and leaving the box lets go. A
  game whose move action is left/right only (the side-view default) names
  an up/down axis as the controller's climb action. Scene-view size handle; GameObject →
  Gameplay → Climb volume.
- **Climbable** — marks the object's colliders, and those of the objects
  under it, as something a character may hang from, climb or jump over;
  **Ledge** — one edge to hang from, placed by hand:
  [Climbing and parkour](climbing.md).
- **Hitbox** — a box or sphere. A hitbox touching
  another hitbox or the character sends both a `contact` event (the other
  object and the contact **normal**, a unit vector toward the other: `[0, 1,
  0]` when the other came from above) and a `separate` event when they part.
  An object never touches its own parents or children. **Damage** takes that
  much health from the other side (or its nearest parent with health) on
  each new contact. Scripts: `ctx.hitbox.setActive(id, on)`,
  `ctx.hitbox.touching(id)`.

Their events (`damaged`, `healed`, `died`, `collected`, `restored`,
`turned` with `wall`/`ledge`/`end`/`script`, `contact`, `separate`, a
walker's `arrived` and `blocked`, `noticed`, `lost`, `forgotten` and `heard`
of somebody with senses) arrive in
`ctx.events` in the step after they happened, for the objects a script owns
(its own, those below it, and those its object properties name). A save
schema's **components** section keeps health, collected collectibles,
patrollers and switched-off hitboxes. The play observation
(`tl_game_observe`) reports the named `counters` and every object's `health`.

### Scene transitions, impulses, facing, camera tracking, looks and event sounds

These work on a plane and in free 3D alike.

- **Trigger → Scene transition** (Inspector, a trigger's "+ add"): entering
  the trigger loads **Load scene**, unloads **Unload scenes**, and once the
  scene is loaded moves the character to **Arrive at** (a player spawn in
  that scene or the trigger's own; it becomes the spawn `ctx.lifecycle`
  respawns at). A trigger's `enter`/`exit` events reach the scripts that own
  it (`ctx.events`; `by` names the player that entered or left).
- **Character impulse**: `ctx.character.impulse([x, y, z], entityId?)` adds a velocity
  (m/s) at a player's next move (a push, a launch, a bounce; up lifts it
  off the ground; on a plane the part along its normal is dropped; absent
  id: the first player).
- **Moving a character from a script** (free or on a plane; absent id: the
  first player): `ctx.character.place([x, y, z], facing?, entityId?)` puts
  it there from rest; `ctx.character.walkTo([x, y, z], { run?, arrive?,
  facing?, entityId? })` has its own controller walk it to the mark (the
  player's input does not move it meanwhile) and returns a handle —
  `ctx.character.walkState(handle)` is walking, arrived, blocked (it got no
  closer for a second) or stopped; `ctx.character.stop(entityId?)` ends the
  walk; `ctx.character.turn(facing, entityId?)` turns it (degrees about +Y);
  `ctx.character.setEnabled(false | true, entityId?)` switches its controller
  off and on. A call in the intent phase applies right after that phase,
  in the same step, and has the last word over a script's own move of that
  character; a new walk, a placement, `stop` or a loaded save ends the walk
  under way, as does the end of the character's scene (`stopped`; a scene
  still loading is waited for). A turn gives way to the player's input once
  the walk has ended. A blocked walk ends
  where it is with a log line: place the character or walk it round.
  On a plane a walk goes along the plane, and under the arcade profile
  `run` changes nothing (it has one speed). The
  timeline's Character track goes the same way ([Timelines](timelines.md)).
- **Facing**: Face movement **Face velocity** turns a model toward its
  motion in any direction (3D too; **Yaw offset** for a model authored facing
  another way; at the top of the hierarchy it follows its own motion). A
  player spawn's **Yaw** is the way the character faces on arrival (the
  character turns to it).
- **Switch → Action**: an interact switch reads the input action you name
  (default `interact`).
- **Virtual camera → Track (dead zone)**: keeps its placed rotation and
  follows its target at its placed offset (or **Offset**), moving only when
  the target leaves the **Dead zone** box, lagging by **Damping**, and keeping
  the framed point inside **Bounds min/max**. No fixed camera distance.
  **Look-ahead** frames that many seconds of the target's
  movement ahead of it, per axis (a vertical look-ahead `[0, t, 0]` shows the
  ground below a fall), capped by **Look-ahead max** (3 m) and eased by
  **Look-ahead smoothing** (0.2 s). With the camera selected the Scene view
  shows the dead zone around its target and the bounds box, each dragged by
  its grips (one undo step).
- **Camera region** (GameObject → Cameras → Camera region): a
  box on the world axes (no depth: every depth). While a track camera's
  target is inside, the camera uses the region's **Dead zone**, **Bounds**
  (from the region's position) and **Distance** (along its offset), each
  absent one keeping the camera's own; entering or leaving blends over the
  region's **Blend time** (0.5 s). **Camera** limits it to one track camera;
  overlapping regions: the highest **Priority**, then the one entered last.
  Scene handles for its size, bounds and dead zone. `tl_game_observe`
  reports the live camera's `region`.
- **Look overrides**: `ctx.look.set(id, {emissive, emissiveIntensity, tint})`
  glows and tints an object on both renderers until `ctx.look.clear(id)` or a
  new run (`ctx.look.get(id)` reads it; saved in the `components` section).
- **Event sounds** (Project Settings → Audio): rows that play a sound when a **signal** is
  sent (by name) or an **event** happens (`enter`, `exit`, `collected`,
  `damaged`, `died`, `contact`, `impact`, … or an animator clip event's name;
  optionally only one object's), at a volume on a bus. The export carries
  their sounds. MCP: `setEventCues {cues}`.

### The game shell: menus and HUD as UI documents

The **Game shell** (Project Settings → Game shell; MCP: `setShell {shell}`) draws
the menus and HUD with the project's own UI documents (make them in the
project window: create ▾ → UI document):

- **Screens**: **Title** (shown before play; the game waits behind it),
  **Pause** (Escape / pad Start; absent: the engine's pause panel, with Resume, [**Graphics**](graphics-settings.md) and, in a game played online, **Play online**),
  **Settings**, **Controls** (rebinding), **Save** and **Load**. Their buttons
  use engine actions: `resume` (from the title too: it starts play), `reloadScene`, `continue` (the newest save),
  `back`, `open` (a screen), `save` / `load` (slot 1–3, the project saves of
  Project Settings → Saves), `setSetting`, `rebind`, `connectPad` (the browser asks the player for a
  [DualSense the game may use directly](input.md#which-gamepad-does-what)),
  `loadScene` / `unloadScene` (a scene), `graphics` (the engine's [graphics menu](graphics-settings.md)), `online` (the engine's screens for [playing online](playing-online.md#joining-hosting-leaving)), `quit` (closes a desktop build outside Play after saving; refused and logged in a browser export or Play), and the deprecated `quitToTitle`
  (see [Migration notes](migration.md#the-run-restart-and-the-engines-new-game-deprecated))
  and `nextScene` (see [the scene list move](migration.md#moving-along-the-shells-scene-list-deprecated)).
- **Own screens**: more screens by names of your own (`ownScreens: [{screen:
  "extras", document: "extras-doc", simulate?}]`). The `open` action opens one
  like the built-in ones: it takes the place of the screen it was opened from,
  so nothing lies over it, and `back` (Escape, pad B) returns there. Use one
  for a page behind the pause menu; a document shown with `show` lies under
  the pause menu whatever its `layer`.
- **HUD**: documents shown while the game plays. Bindings read
  `$flow.counters.<name>` (named counters: collectibles, scripts),
  `$flow.health.<objectId>.current|max`, `$flow.prompts` (made from the
  project's input actions, e.g. "A/D move x · E interact"), `$flow.shell`
  (screen, scene, `canContinue`, `saves.<n>.label`, `note`) and script values
  (`ctx.ui.set`).
- **Scene list**: the game's scenes in order, each with the spawn a kept
  player arrives at whenever that scene loads. The list does not change
  levels: your game does, with
  [`ctx.scenes.load` / `unload`](../reference/script-api.md#ctx-scenes)
  (or the `loadScene` / `unloadScene` buttons), in its own order, and picks
  whose look (sky, fog, post-processing) shows with `ctx.scenes.setActive`.
  Moving along the list (the `nextScene` action, `ctx.shell.nextScene()`) and
  the deprecated `newGame` still work, with one Problems line per Play; see
  [Migration notes](migration.md#moving-along-the-shells-scene-list-deprecated).
- **Pause allowed**, and a debug **Status line** (screen, scene, prompts).

A save from the shell includes the named counters in the `components`
section and (save format version 2) which scenes are loaded and where
the character stands. `tl_game_observe` reports `shell {screen, scene, hud,
note}`.
