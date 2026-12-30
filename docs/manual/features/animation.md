# Animation

Animator controllers (states, transitions, blend trees, layers and bone
masks, look-at; the states of a sprite's animations), character parts worn on a rig, what a crowd costs, and
sockets: objects riding on a model's nodes. Step by
step: [the animator guide](../guides/animator.md). Each node of the animator
graphs: [Animator layer](../reference/graph-animator.md).

## Animator controllers

Models with clips (skinned or not) play them through **animator
controllers**: parameters (float, int, bool, trigger), states that play a
clip or a 1D blend tree or match recorded motion, transitions with
conditions, crossfade and exit time, an entry state, and clip events. The project window lists the
controllers (`t:animator`); choose the model whose clips a new controller
uses, then Create → **Animator controller** or **Animator controller:
character locomotion** (idle/run/jump/fall/land states from a model's clips,
driven by the character's speed, grounded, velocityY and landed); a
controller opens in the editor window as **Animator: <controller>** with a
double-click (a new one opens by itself). The Inspector's "+ Add component" →
**Animator** puts a controller on a model object.

**The Animator editor** shows a layer's state machine on the node-graph editor
(all its gestures work, see [Graph editing](editor.md#graph-editing)):

- **Nodes**: one per state — **State** (plays a clip), **Blend tree**, on
  the base layer **Motion matching**, and on override layers **Empty state** —
  plus the fixed **Entry** (its one wire
  goes to the state the layer starts in; drag a new wire from Entry to
  change it) and **Any State**. Add states with a right click, Space or
  **+ Node** (a new state plays the model's first clip until you pick one);
  Delete removes the selected states (Entry and Any State stay; deleting the
  entry state makes the first remaining state the entry).
- **Transitions**: drag from a state's output (or Any State's) to another
  state's input (a state may also go to itself). One wire stands for every
  transition between that ordered pair; a pair with several shows **×n** on
  the wire. A new wire starts as one transition at exit time 1 with a 0.1 s
  crossfade; deleting the wire removes the pair's transitions.
- **Inspector** (right dock): a selected state shows its name, clip (or the
  blend parameter and **Open blend tree**), its time, speed and its ×
  parameter, loop, **Set as entry state**, its clip events and the
  transitions leaving it (click one to select its wire). **Time** is either
  passing at that speed, or a float parameter: 0 is the start of the clip and
  1 its end, for a move the game times (a climb, a door, a charged shot). A selected wire lists its transitions in
  the order they are checked (↑ reorders): conditions, crossfade, exit time,
  interruption; **Add transition** adds another between the same states.
  Tab onto a wire's handle (the dot in its middle) to select it with the
  keyboard.
- **Blend trees** open as their own graph (double-click the node's body, or
  **Open blend tree**): one **Clip** node per blend clip (threshold and clip
  in the Inspector; clips stay in threshold order) feeding the fixed
  **Blend** node; the path above the graph (**Base layer › Blend tree:
  …**) leads back.
- **Layers** are the tabs above the graph; **Parameters** and, on an
  override layer, the layer's settings are on the left.
- **Live preview**: a pane inside the tab (the **Preview:** buttons dock it
  **Right**, at the **Bottom** or **Hide** it; remembered in the browser).
  **Preview** runs the controller on its model with the parameters as
  sliders, checkboxes and trigger buttons (nothing is saved); the states it
  is in are outlined in the graph.

Every gesture is one command and one undo step (Ctrl+Z works while the tab
is in front): graph gestures (states, wires, moves, groups, comments) are
`graphEdit` on the controller, the rest (transition details, parameters,
layers, events, the name) `setAnimator`. Positions, groups, comments and
collapsed nodes are stored in the controller (editor-only: exports drop
them); a controller without them (older projects, or made by MCP) opens
with an automatic layout, columns by distance from the entry state.

The game steps animators with the simulation (deterministic; a replay looks
the same). An animator on the player (or on a model under the player) gets
`speed` (horizontal m/s), `velocityX` and `velocityZ` (the same, to its right
and forward from the way it faces; negative: to its left and backward),
`grounded`, `velocityY`, `stance` (0 standing, 1 crouched, 2 lying down:
[Stances](physics.md#the-3d-character)), a `landed` trigger and four
parameters about [climbing](climbing.md#animating-it) automatically, when its
controller defines them. The speeds are those over what the player stands on
or holds: who stands still on a lift, a ferry or a raft stands still for the
animator too. A 1D blend tree on `velocityZ` with a clip for steps
back at a negative value and one on `velocityX` for steps to either side let
somebody keep their face to one thing while they walk another way. People and
animals [you bump into](physics.md#people-and-animals-you-bump-into) get the
first five and `landed` as well, with a `bumped` trigger and where the bump
sent them. Scripts use
`ctx.animator(entityId)?.set(name, value)`, `.trigger(name)`, `.state()` (the
same object at every call, for as long as the object is in the game);
clip events of the previous step are in `ctx.events`. MCP: `setAnimator` /
`deleteAnimator` through `tl_command`, or the graph ops through `graphEdit
{owner: {kind: "animator", id}}` (id `<controllerId>` = the base layer,
`<controllerId>@<n>` = override layer n, `<controllerId>#<stateId>` = a blend
tree; the node ids are the state ids, `ENTRY`, `ANY` and, in a blend tree,
`OUT` and `C0`, `C1`, …) — it changes the controller exactly as
`setAnimator` would (one undo step); `tl_game_observe` reports each
animator's current state.

**Layers and bone masks.** "Add layer" (the layer tabs above the graph) adds an
override layer — up to three — on top of the base layer, e.g. an attack
played by the upper body while the legs keep running. Each layer has its own
states, transitions and entry state and shares the controller's parameters
(a trigger reaches every layer that tests it in the same step). The panel
left of its graph sets the name, the weight (0–1, optionally times a float parameter, so
a script can fade the layer in and out) and the **bone mask**: a checkbox per
bone of the model's skeleton ("+ children" takes a bone and everything under
it; no bone picked = every bone). A layer state may be **empty** (right
click → **Empty state**): the layer plays nothing and the layers under it
show through, so the usual layer is Empty → Attack (on a trigger) → back to
Empty at its exit time. A masked bone that the layer's clip does not animate
goes to its rest pose while the layer plays. `tl_game_observe` reports the
states as `Run | Upper body: Attack`; scripts read a layer's state with
`ctx.animator(id)?.state(1)`.

**Motion matching.** A base layer state can hold a set of recorded clips
that go somewhere (starts, stops, turns, walks, runs) and pick from them, ten
times a second, the moment that goes on best from how the body is along the
way the object is steered; nobody draws transitions between them. A clip can
also be for one thing only: being low, being pushed off balance, being in the
air, and each [move with the hands](climbing.md) (grab, hang and along, a
corner, climb up, jump up, leap, wall, vault). It then plays while the
character does that, from the pose the body is in, on the way the move goes,
with the hands kept on the edge. The object
goes where its controller takes it. The bone that carries the clips over the
ground is put where the clips' own steps have brought the body, never further
from the object than a quarter of its legs' length, and a foot that stands
holds its place (switch it off per state). A state whose clips cannot be
matched (made to play on the spot, or on a model with no feet to be found)
plays its first clip, and says so in the Animator and once in the game's
console. It speeds up and slows down with the state's speed, its parameter
and the animator's speed; layers, look-at, clip events, sockets and
crossfades to other states work as with any state. A game with such a state
ships its models' skeletons and clips for the simulation too. Step by step,
with the clips it needs: [Motion matching](../guides/motion-matching.md).

**Animation-only files.** A GLB with bones (and clips, or nothing else) but
no mesh imports as a model asset: an animation file, or a skeleton-only rig
that [character parts](#character-parts) are worn on. Choose it in the project window and set **clips for rig of**
to the model it animates: its clips then appear in the Animator's clip lists
for that model (as `clip · file`) and play on it, matched by bone names (the
field reports animated bones the rig does not have; those stay still). MCP:
`setAssetOptions {assetId, clipsFor: rigAssetId | null}`. An animator's clips
play on every model whose bones have the same names, not only on the one they
were made for: the animator of a ready-made pack goes on a character of your
own. Bones only one of the two has stay still, and as clips also hold where
bones are, the two should be built alike. Clips that move a face
(morph targets) come in a file with that head in it, marked the same way, and
find the model's by the name of its mesh, also where only one of the two files
has levels of detail (`Head`, `Head_LOD0`).

**A sprite's animations.** An object that shows a [sprite](sprites.md) takes an animator
too, whose states play animations of its sprite sheet by their names. Make
one with Create → **Animator controller of a sprite**, or **Animator
controller of a sprite: character locomotion** (from the sheet's idle and run
or walk, and jump, fall and land where it has them): the sheet shown in the
Inspector is used, else the project's first. Parameters, conditions, exit
times (how often the animation has gone through), speeds and Any State work as
above. Pictures do not mix, so a transition cuts: it has no crossfade and
nothing to interrupt, and there are no layers, blend trees, morph targets or
clip events (a sheet's steps name their own events, and scripts hear them in
`ctx.events` as a clip's).

- A controller names animations, not a sheet, so figures drawn alike share
  one. The sheet picked in the tab's toolbar is where the **Animation**
  pickers take their names from: that of an object that plays the controller,
  until you pick another. A name the sheet of an object lacks is a line in
  Problems; in the game the picture before it stays, with a warning.
- Only a controller of sprite animations goes on a sprite, and only one of
  clips on a model; the other is refused.
- The states say what is shown: `ctx.sprite(id)`'s `play`, `queue`, `stop`,
  `show` and `setSpeed` then change nothing (a warning once), while turning
  the figure (`setDirection`, `face`) and changing its sheet work as before.
- The sprite's own speed multiplies the states'.
- The preview pane runs the controller on a figure of that sheet: set its
  parameters and fire its triggers there.

MCP: `setAnimator` with `motion: {kind: "sprite", animation}` in every state;
the graph's kind is `animator-sprite`.

**Saves.** A project save that includes the objects' state brings every
animator back into its states, at the time in them and in the crossfade it was
in, with its parameters (see [Saves](saves.md)).

**Older projects' idle/run/airborne animation.** A model object that still has the
old `modelAnimation` profile keeps playing it until the project is opened
again; on open it becomes an animator controller "Idle/run/airborne
(<model>)" (the same three clips, airborne while not grounded, else run
above 0.05 m/s, else idle, 0.2 s crossfades), written as one new revision.
If a clip length cannot be read from the model file the old component stays
and keeps playing.

## Character parts

A character can wear **parts** — a chest, boots, gloves, a head, a weapon —
each a skinned mesh in its own GLB, made on the character's skeleton and
swapped while the game runs. The character is an object with a `model` (the
**rig**: any skinned model, or a skeleton-only file) and a **Parts**
component; its animator moves the rig's bones and every part bound to them,
in the same frame, with no clips of the parts' own.

**Making a part.** Import the part's GLB as a model, choose it in the
project window and set **part for rig of** to the rig's model (MCP
`setAssetOptions {assetId, partFor: rigAssetId | null}`). Every bone the part
is skinned to must exist in the rig by name; otherwise the change is refused
with `part_bones_missing`, naming the first bones (up to 8) and how many. The
check reads the joint names recorded at import, so a file imported before
they were recorded is refused until it is imported again. A part's own clips
are ignored; its levels of detail are its `_LOD<n>` nodes or generated ones
([Generated levels of detail](assets.md#generated-levels-of-detail)).

**The bind rule.** A part's bind pose may differ from the rig's by one
transform common to all its bones (the whole bind moved, turned or scaled, as
some exporters write it): the part is fitted to the rig's bind. Where no
single transform fits every bone, the part is refused at the build and when
the page prepares it (`part_bind_mismatch`, naming the worst bone): it is
listed in Problems, named in the play log and not drawn. A part is never
reparented bone by bone.

**Wearing parts.** "+ Add component" → **Parts** on the rig's object: a slot
map (slot names are the game's, `chest`, `boots`: a letter then letters,
digits or `_`; at most 32 slots an object, each a draw a character), and in
each slot the **Part** (the picker lists only parts of this object's model;
none: the slot is empty) and **Casts shadows** (on unless turned off: small
parts save a shadow draw). Any part of the rig fits any slot. A slot change
is one command and one undo step and is worn in place in the Scene view (the
pose and animator are kept); a click on a part selects its object. MCP:
`setComponent {entityId, component: "parts", value: {slots: {chest: {asset:
"chest-plate"}, boots: {asset: null}}}}`.

**One skeleton a character.** All the skinned meshes of a placed model draw
from one skeleton, and the parts it wears bind to it: the bones are worked out
once a character, however many meshes and parts it has. (Every model works
this way. A model component's old **Skeleton: Shared** choice is kept where a
project has it and does nothing.)

**In the game.**

- A part is loaded on first use. While a new part loads the old one stays
  drawn, then the new one is worn in one frame; the animation never restarts.
  To have a part ready before it is worn, load it first with
  `ctx.assets.load(partId)` and read the handle's state.
- **Scripts** (`ctx.parts`): `set(entityId, slot, assetId)`, `clear(entityId,
  slot)`, `get(entityId, slot)` (the part set last, loaded or not; null when
  empty), `slots(entityId)` and `setMany([{entityId, slot, assetId | null}])`
  to dress a crowd in one step (returns how many were accepted). A refused
  write (an unknown object, an object without a model, a bad slot name, a
  model that is not a part of this rig) returns false and writes a warning to
  the play log. `ctx.entity(id).set('parts', {slots: {chest: {asset} | null}})`
  writes too (null: back to the authored part). Visual scripts: **Wear part**,
  **Take off part**, **Part worn**.
  Every part made for a rig the game ships can be set from the first step,
  also one no scene or prefab names: the build lists each part with its rig.
  An older export whose scripts' writes are refused as "not a part this game
  ships" lists only the parts its start scenes name: export it again.
- Worn parts are simulation state: a replay, a save (as material swaps are
  saved) and the run digest include them, and a restart returns the authored
  slots. Nothing is sent over the network by itself: a game sets parts from
  its own messages.
- **Levels of detail and culling** are the character's, never a part's alone:
  one level switch over the rig and its worn parts (as many levels as the one
  with most; level k shows each one's level k, or its last), at the rig
  model's switch points on the character's size, and one bounding sphere (the
  bind poses of rig and parts with a quarter of its radius to spare), so the
  whole character is culled together. A clip that carries the character far
  from its bind pose (root motion, a long leap) can leave that sphere and be
  culled while still on screen.
- Sockets keep working: they ride on the rig's bones whatever is worn.
- **Export**: every part whose **part for rig of** names a model the game
  ships is shipped too (so the game may dress anyone in anything; the export
  grows by the wardrobe), fetched once from the build on first use however
  many characters wear it.
- **Cost**: a part is drawn together with the same part on every other
  character that wears it, at the same level, with the same material and
  shadow flag ([Crowds](#crowds)). So a slot is a draw a pass for each distinct
  part in the scene, not for each wearer. A part whose bind differs from its
  other wearers' (`bind`) draws alone. A bench of 150 characters on four rigs
  wearing six of 40 parts each draws 159 part draws a pass instead of 900 (one
  a distinct part) and costs about half the page CPU of drawing them alone; at
  48 characters (137 distinct parts) it draws 137 instead of 288 and costs
  about a fifth less. Turn shadows off on small slots and use the rig's levels
  and cull size to keep a crowd's cost down.
- **Observing**: `tl_game_observe` reports `parts` (characters, parts worn
  and drawn by level, still loading, culled, skeleton updates and draws a
  frame: of them `instanced` (batches drawn from the palette pool) and `alone`
  with `aloneBy` naming why, `palettes` (characters on the pool), and failures
  with their codes); `tl_diagnostics` reports the same block, and the
  Profiler tab's counters a row of it. The pool's bytes read under
  `sceneObjects` in the profiler's memory table.

## Crowds

Characters that show the same model are drawn together. Every copy's same
mesh, at the same level of detail, with the same material and shadow flag, is
one draw, however many copies there are: a hundred copies of a character of
two meshes are two draws a pass, not two hundred. Nothing has to be set for
it. The copies share the mesh, not the pose: each has its own animator, its
own moment of a clip, its own look-at, its own swinging parts and its own face
(morph targets), and its bones sit with everyone else's in one shared buffer.

What a crowd costs, and what keeps it cheap:

- **Draws go by how many different meshes there are**, not by how many
  characters: ten models placed ten times are ten times the draws of one model
  placed a hundred times. A model whose body is one mesh with one material is
  the cheapest; every further mesh or material on it is another draw a pass.
- **Bones go by how many characters are seen.** A character's bones are worked
  out once a frame whatever it draws, and only those that moved since the last
  frame are sent to the graphics card: a character standing still sends
  nothing. Where it was measured, a character of 60 bones that plays one clip
  took the page about 0.02 ms a frame, and each further clip mixed in over all
  its bones (a blend, a crossfade) about 0.006 ms more. The copies share their
  clips, so those take the memory of one character however many there are.
- **Faces go by the morph targets at work.** Only a target whose weight is not
  0 is looked up while a mesh is drawn: a face at rest costs next to nothing,
  however many expressions it has. Where the targets move the vertices is on
  the graphics card once a model: 8 bytes for each vertex and target, as much
  again where they turn the normals too. A head's weights are worked out and
  sent once, however many materials and levels of detail it has.
- **Shadows**: the sun's shadow and every shadowed lamp draw only the
  characters in their own reach, again one draw for all copies there.
- **Levels of detail** are chosen for each character by its own size on
  screen, so a crowd is one draw a mesh for each level in use. A new character
  gets coarser levels by itself, each drawn from where the difference cannot be
  seen ([Generated levels of detail](assets.md#generated-levels-of-detail)); one
  imported without draws all its triangles however far it stands, until
  **Import again…** with levels of detail gives them to it. A cull size stops
  drawing it at all beyond a distance.

A character's mesh is drawn by itself when it needs something a shared draw
cannot give it: a transparent or a displaced material, a material of its own (a
look override: `own material`), values a script or the object set on its
material (`run-time material parameters`, `per-object material parameters`), a
material graph that reads the object's own space or its instance number (`reads
object space or index`), being the see-through subject, morph targets that move
vertex colours (`morph targets`), or no room left in the buffer the graphics
card allows (`palette limit`). To colour the members of a crowd differently,
make a few materials and share them out, rather than giving every character a
look of its own.

**Poses nothing draws are skipped.** A character with an animator is posed
in a frame only when its sphere (its model's bind bounds with the quarter
margin, placed where its object stands this frame) meets the view, the key
light's moving-caster shadow map or a shadowed lamp's reach. Others keep
their last pose untouched until one of these reaches them; that frame they
are posed from the animator's newest pose, so the animation never freezes or
jumps (the animator goes on in the simulation). A character behind
a wall stays posed. Sockets, animation events and transforms come from the
simulation and are unchanged; a page read of a model's nodes
(`renderedNodes`) poses a skipped character first.

**Far away in the view a pose is kept while nobody could tell.** A character
past its model's cull size is not drawn, so it is not posed. One that is
drawn is posed again once what has moved on it since comes to half a pixel of
the picture: at 1080 lines a person who walks is posed in every frame up to
300 m away, some sixteen times a second at 1 km and four times a second at
7 km. It goes by the picture, so a zoom lens or a sharper screen poses them
more often, and a crowd is posed evenly over the frames. Of 1,000 people in
the view, where this was measured, posing and sorting took the page 16 ms a
frame at 20 m, 7 ms at 1 km, 4 ms at 3 km and 2 ms past their cull size.

`?poseSkip=off` on the page (`--tl-page=poseSkip=off` on a desktop build)
poses every character every frame, for comparison. Counted in `parts` as
`posed`, `poseSkipped`, `poseKept` (in the view, left as it was) and
`poseOccluded` (posed in view, hidden by occlusion at its last answer;
characters drawn alone only).

**Observing.** `tl_game_observe` reports `characters`: the models with bones
placed and how many are drawn now, their meshes, the `batches` those are drawn
in, those drawn `alone` with `aloneBy` naming why, and the poses and bytes sent
to the graphics card in the last frame. `tl_diagnostics` reports the same block,
and the Profiler tab has a row for it. `?batching=off` on the page draws every
mesh by itself, for comparison.

### Far from the players

Near somebody who plays an animator runs in every step of the simulation.
Farther away it runs a few times a second, each time for all the time that
has gone by, and the page plays its clips on in between. It is told of an
animator there only when that starts to do something else. So a level may hold
thousands of animated people and animals over kilometres, and pays for those
round the player.

**What is near** is what is within the **Animation range** (File → Project
Settings… → Animation; 60 m along the ground) of a player character or
whatever else a player drives, of a camera, or of what a camera follows. With
[several players](players.md) that is round each of them. The range is said
for somebody the size of a person; a model twice as large has twice the range.
Who takes part in bumping
([the bumping range](physics.md#far-from-the-players)) counts as near, too.

**What stays the same**: the states and their transitions, the pace of every
clip, the beat of its events (footsteps), a look-at, matched movements, and an
object in somebody's hand, which goes with the hand in every step. Scripts and
timelines read and set these animators like any other. A push or a blast that
throws somebody is felt in the step it happens in. Runs, replays, the page and
the worker compute the same.

**What is different**: what somebody does next begins up to a quarter of a
second later, and so do the clip events and what a script sets. A new state
takes at least 0.2 s to replace the last. The turn of a look-at, the weight of
a layer and a face (morph targets) change as often as the animator runs, with
nothing between. Matched movements do not hold a standing foot to the ground.

**What to set.** At 60 m a person is about 35 pixels tall on a 1080p screen,
and none of this can be made out. A game that looks closer (a telescope, a
rifle's scope) needs more; one with a crowd round the player and little time
to spare can do with less.

What the animators of 1,000 people add to each step of the simulation, where
this was measured:

| 1,000 of these | Far away | Near a player |
|---|---|---|
| People who stand | 0.2 ms | 1.3 ms |
| People who walk | 0.3 ms | 2.2 ms |
| People who walk and hold something | 2.9 ms | 12 ms |
| People who walk by matched movements | 2.3 ms | 35 ms |

What the page is told of 1,000 walkers near a player takes another 3 ms a
frame, and of those far away nothing.

## Sockets (objects on model nodes)

An object can ride on a named node — a bone or any node —
of another object's model: equipment in a hand, a rider on a mount, a pilot
in a cockpit, a flash at a muzzle. (An object that goes with a camera instead of
a bone is [held in the view](scenes-and-cameras.md#an-object-held-in-the-view).)
Select the object and **+ Add component → Socket**: **Target** is the object whose model carries the node, **Node** is
picked from that model's node list (read from its GLB, the names the game
uses), and **Offset** / **Rotation offset** / **Scale** place it relative to
the node. **Attached at start** off keeps the socket as data a script
attaches later.

The simulation places attached objects at the end of every fixed step,
after the animators, so an object follows the target's animation (its
animator's clips, blends, crossfades and layers, the way the renderer poses
the model) and replays, the simulation worker and the export agree bit for
bit. The object's own children ride along. An object on a socket cannot be a
physics body (collider, controller, mover) or the scene camera; a script's
transform writes on it are overridden while it is attached. Works free and on a
plane.

**Scripts** (`ctx.sockets`): `attach(entityId, targetId?, node?, position?,
rotation?, scale?)` (no target: the object's own Socket component),
`detach(entityId, keepWorld = true)` — it stays where the node left it, or
snaps back to its transform from before the attach with `false` —,
`attachedTo(entityId)` (`{target, nodeName}` or null) and `nodePose(targetId, node)` (a node's world
position and rotation now, e.g. where to spawn a projectile). A refused
attach (an unknown node, a loop, a physics body) returns false and writes a
warning to the play log. Visual scripts have the same nodes under
**Sockets**.

**How the game knows the nodes.** The runtime never loads models, so a
project that uses sockets (a Socket component anywhere, or a script naming
`ctx.sockets`) gets each model's **rig** — its nodes and the node animation
channels of its clips — read from the GLB into the play/export build (the
manifest's `rigs`). Engine limit: 4,194,304 packed key numbers per model, its
animation-only files included (clips past that are left out and a socket on
them warns once); no budget is shared across the project. A project using neither sockets nor look-at ships no rigs.

**Animation speed and morph targets.** `ctx.animator(id)?.setSpeed(x)`
sets one object's playback speed (every clip and crossfade; 1 as authored,
0.5 half speed, 0 holds the pose; 0–10) — slow motion for a prompt, an
animation-speed setting; `.speed()` reads it. The Animator's live preview has
a **speed** slider that plays the controller the same way. A controller's
**morphs** list (MCP `setAnimator`: `morphs: [{target, parameter}]`) drives a
morph target (blend shape) by a float parameter (clamped to 0–1);
`ctx.animator(id)?.setMorph(name, weight)` / `.morph(name)` set and read any
morph target from scripts. Morph weights are presentation: the renderer
applies them to every mesh of the model that has that target, at every level of
detail, and to the parts it wears (a head worn as a part smiles with its body's
controller). A part's other targets keep the weights its file gives them.

**Ground speed in a blend tree.** A blend clip may carry the **ground
speed** (m/s) it was authored for (the blend clip Inspector; MCP
`children: [{threshold, clip, speed}]`). With a speed on every clip of the
tree, the tree reads its parameter as a ground speed and scales time so the
blended clips cover exactly that speed — below the first threshold (a slow
walk plays the walk slower), between thresholds and past the last one
(Unity's homogeneous speed). Below 0 it is that speed the other way: a clip
for the left goes at a threshold below 0, with the speed it covers. Clip i plays at the rate that makes
Σ wᵢ·sᵢ·(its seconds per second) equal the parameter. A tree with a speed on
only some clips plays as authored. Where the blended speed is 0 (a standing
clip alone) the tree plays as authored too.

**Start time.** The `animator` component's **start time** (0–1, normalized)
starts every layer's entry state part-way; **random start** draws it from
the game's seed (the `random_seed` setting and the object's id), so a crowd
of copies does not breathe in step and a replay, a scene reload or the
export starts each copy at the same place. Scripts start a state part-way
with `ctx.animator(id)?.play(state, fade?, layer?, time?)` (Unity's
`Animator.Play(state, layer, normalizedTime)`; layer 0 is the base layer).
`tl_game_observe` with an `entityId` returns that object's animator pose
(`animator: {state, clips: [{clip, time, weight}], layers?, look?}`) and
its model's bones as drawn (`renderedBones: {name: {position, rotation}}`).

**Look-at.** The `animator` component's **Look at** turns the head
(optionally the neck and the chest) toward a **target** object or a world
**point** after the clips pose them (Unity's Animation Rigging multi-aim).
Each bone of the chain has a yaw and a pitch limit (degrees each way;
picked from the object's own model in the Inspector); the turn is split
over the chain in proportion to the limits, so the head ends facing the
target when it is within their sum and stops at it otherwise. Angles are
measured in the model's space from its front (+Z, the glTF front) at the
head bone as the clips pose it. The **weight** (0–1, optionally times a
float controller parameter) scales the turn, and the head moves at the
**turn speed** (degrees a second, 360 by default) toward a new target and
back when the weight drops to 0 or the target goes. Scripts:
`ctx.animator(id)?.setLookTarget(entityId | null)`,
`.setLookPoint([x, y, z])`, `.setLookWeight(w)`. The constraint is
simulation state (a replay turns the head the same way; sockets on the head
follow it); a project using it ships its models' rigs in the build, as one
with sockets does.

**Swinging parts.** A model file can carry spring joints: hair, cloaks,
skirts and, a little, soft tissue that move by themselves after the clips
pose the character (the spring bones of VRM and Unity's Dynamic Bone).
They lag behind its steps, turns and stops, blow with the scene's wind and
its wind zones (the wind that moves the plants around it), and stay outside
capsules on its body. Thirdlight Studio writes them into its characters.
Nothing has to be set on the object. With an `animator` they swing after its
clips; without one (a curtain, a banner) they swing from the model's pose at
rest, and may give way to whoever walks into them: [Hanging cloth](#hanging-cloth).

- The `model` component's **Swinging parts** turns each kind down or off for
  one object: `springs: {hair, cloth, body}` from 0 (off: as the clips say) to
  1 (as the file says), and `wind` from 0 to 3 (1: as it blows).
- It is presentation only: scripts, sockets in the simulation and replays do
  not see it. A paused game holds it still; a character that jumps more
  than 2 m or was not drawn for a while starts from its pose.
- It runs for characters that are drawn and fill at least about 7 % of the
  view's height, and fades out below that. `?springs=off` on the game page
  (`--tl-page=springs=off` on a desktop build) turns it off, to compare its
  cost; the renderer's diagnostics count `springs` (characters) and
  `springJoints`.
- The file's part is `extras.thirdlight.springs` on the skeleton's root node
  (any node above the joints will do): `version: 1`, `touch`
  ([Hanging cloth](#hanging-cloth)), `colliders` (capsules: `bone`, `a`, `b`, `ra`, `rb`),
  `chains` (`kind` hair, cloth or body; `joints` from the top down; `end`;
  `from` rest or clip; `upright`; `stiffness` in swings a second; `damping`;
  `gravity`; `air`; `radius`; `limit` in degrees; `colliders`; `out`, a skirt's ways outwards in
  its parent's frame, at most four: the strip then goes round its colliders,
  so a striding leg ends up under the cloth, and stays above the ground the
  model stands on; `touch`, in place of the set's own) and `rings` (chains
  side by side that keep their distance, `closed` for a skirt). A part that
  does not hold is left out and the model still loads.

**Observing.** `tl_game_observe` (and `window.__thirdlightObserve()` in an
export) reports `sockets: [{ entityId, target, node, position }]` (the
drawn world position) while something rides on a socket.

## Hanging cloth

Curtains, banners, flags, strip doors and hanging plants swing by the same
spring joints as a character's cloak (*Swinging parts* above). A model whose
file has them swings from its pose at rest: its object needs no `animator`,
and nothing has to be set on it.

**Giving way.** With `touch: true` in the file, on the whole set or on a
chain (whose own word counts), whoever walks through the cloth pushes it
aside; it slides over or past them and swings back.

- **Who.** Every object with an [`interactor`](environment.md#foliage-gives-way-to-interactors),
  and the view's subjects (the player the camera follows) without one: the
  same that bend the grass. An interactor's `strength` 0 touches nothing; any
  other touches alike. Its `radius` is not used, since that is wider than the
  body: cloth waits until somebody is there.
- **What of them.** An upright capsule from their feet to their top: their
  `controller`'s or `characterBody`'s (with its `length`, for a cow), else
  what fits their model. Hands and feet reach past it, further ahead and
  behind the faster somebody goes. What has no bones (a cart, a crate, the
  leaf of a door) is the box it draws, or as round as it is; it needs no
  physics body, so an object that a script moves pushes too. Everybody is
  where they are drawn. Who crouches is as tall for the cloth as who stands.
- Their whole way since the last frame counts, so nobody skips through at
  a run or at few frames a second.
- It is presentation only: it holds nobody up and hides nobody from a
  [guard](senses.md), and scripts, saves and replays do not know of it. The
  pictures of a [split screen](players.md) all show the same cloth.
- On a character's cloak `touch` makes it give way to others; its own body it
  keeps clear of by the file's `colliders`, as before.

**Wind and rest.** Hanging cloth blows with the scene's wind and its
[zones](environment.md#wind). A scene has a light breeze unless it says
otherwise, and it blows indoors too: lay a wind zone with `strength` 0 and
`gust` 0 over a house, or set `wind` 0 under an object's Swinging parts.
Where the air is still and nobody is near, cloth that has come to rest sleeps
and costs nothing until somebody comes into it, the wind reaches it or its
object moves. What nobody sees waits, and so does cloth that sways too slowly
for a picture to show it, until it has moved by half a pixel. It gives way from
about 2.5 % of the view's height on, and blows from 5 %.

**Making one.** Chains of joints side by side from the rail down, each with
the cloth's skin on it. A ring over them (`closed: false`) makes one sheet of
them, which goes over whoever walks into it in one piece; without a ring each
strip hangs alone and they part (a strip door).

```json
{ "thirdlight": { "springs": { "version": 1, "touch": true, "colliders": [], "chains": [
  { "kind": "cloth", "joints": ["strip_01_a", "strip_01_b", "strip_01_c"], "end": [0, -0.33, 0], "from": "rest",
    "stiffness": [0.25, 0.1], "damping": 4.5, "gravity": 9.8, "air": 1.5, "radius": 0.035, "limit": 80 },
  { "kind": "cloth", "joints": ["strip_02_a", "strip_02_b", "strip_02_c"], "end": [0, -0.33, 0], "from": "rest",
    "stiffness": [0.25, 0.1], "damping": 4.5, "gravity": 9.8, "air": 1.5, "radius": 0.035, "limit": 80 } ],
  "rings": [{ "chains": [0, 1], "closed": false }] } } }
```

- These numbers are a curtain's or a banner's. A plastic strip door hangs
  well with `stiffness` [0.6, 0.4], `damping` 3, `gravity` 9.8, `air` 1 and
  `radius` 0.02. Stiffer cloth with less gravity stands out like a board;
  more `air` lets a breeze lift it further. With less `damping` it swings for
  longer, with much more it creeps back.
- `radius` is how far it stays off a body: make it a little more than its
  pleats are deep, or their folds cut into who is behind them.
- Joints of up to about 0.35 m go well over a shoulder. Strips no further
  apart than about 0.25 m follow a body closely; wider ones stay further off
  it, as the cloth between two of them is flat.
- `limit` (the most a joint turns from its pose) holds for the wind and
  for swinging. Over somebody the cloth bends as sharply as it must.
- The set of one file swings, sleeps and wakes as one, so curtains that
  hang apart are models of their own. Objects marked static swing as well;
  the copies of an instance set (`instances`) do not.
- On WebGL 2 the engine shows no model with bones, characters neither.
  `?skinBatching=off` shows them one by one, and cloth gives way there too.

**Cost.** Measured in a browser without a graphics card, page time a frame:
a curtain of 10 strips of 6 joints about 0.6 ms while somebody goes through
it, 0.3 ms while it swings on alone. While everything sleeps a house with 20
of them takes 0.03 ms, the same as one with a single curtain: that is the
look at who might walk into one (somebody too far off for the largest of them
to give way in the picture is not looked at). All 20 are drawn in one call.
`?springs=off` leaves everything hanging as it was made. `tl_diagnostics`
`renderer.cloth` counts the `objects`, those `swinging` now with their
`joints`, and those `touched`.
