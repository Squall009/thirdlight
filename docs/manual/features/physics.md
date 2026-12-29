# Physics

The player's collision capsule, where the simulation runs (worker or
page), the one physics backend with its planes, queries and the 3D
character. Side views are planes, not a kind of project:
[2D and 3D](../concepts/2d-and-3d.md). Every collider and controller field:
[Physics components](../reference/components-physics.md).

## The player's collision capsule

The player (the object with the controller) collides as an upright capsule.
Select it: the Player controller section's **Collision** group shows the capsule's radius,
height (end caps included, at least twice the radius) and offset (where the
capsule's centre sits relative to the object's origin). A model that brings a capsule (its [file's settings](assets.md)) gives it to
the player when the controller is added. Without an own
capsule it uses the default — radius 0.3 m, height 1.8 m, centred. **Fit to model** sizes it to the player's
model and its children's models (their height, half the smaller of width and
depth, the feet at their lowest point); **Default** goes back to the default.
[People and animals](#people-and-animals-you-bump-into) have such a capsule too.
Objects under the player show "collides with its parent's capsule".

The Scene view draws the capsule in the collider colour (Gizmos → collider
outlines); clicking its outline selects the player. While the player is
selected, white handles on the capsule's top and side drag its height (the
feet stay where they are, so the offset follows) and its radius — one undo
step per drag, sizes snap to 5 cm with snapping on (hold Shift for exact
sizes). Every other sized object has handles too — see [Scene handles](editor.md#scene-handles).

Everything uses the capsule: physics (walls, ceilings, slopes, one-way
platforms), spawn and respawn placement (the object's origin goes to the
spawn marker; with the offset at half the height the origin is the feet, so
a spawn on the ground puts the feet on the ground), collectibles, hitboxes,
triggers, switches and moving platforms' push-out. MCP: `setComponent` `controller`
`{capsule: {radius, height, offset?} | null}`; `tl_inspect` shows it.

## Simulation thread (worker)

The game's simulation — the runtime with its fixed steps,
Rapier physics, the gameplay blocks, animators, timers, spawns, effect and
sound requests, and the project's scripts — runs in a dedicated **worker**,
in Play and in exported games. The page keeps what needs the page: input
(keyboard, pads; sampled once per frame and sent with the frame), sound (the
worker sends the sound requests; the page's audio owner plays them), the
HUD, menus, the game shell and saves (browser storage), and rendering (the worker
sends each frame's interpolated transforms, visibility, fades, animator
poses, counters and effect requests). A long simulation step does not
delay a frame or an input event. Results are identical to running in the
page: the same fixed steps with the same inputs (a test compares a digest of
every step's state in both modes), recorded replays and bots included.

**Where it runs.** In this order:

1. the page URL flag: `?threads=off` (also `single`, `main`) forces the page's
   main thread, `?threads=on` (`worker`) the worker — on the editor's URL it
   is passed on to Play (like `?renderer=`); on an exported game's URL it
   applies directly;
2. the project setting **Engine → Simulation thread** (`sim_thread`: Worker /
   Main thread);
3. otherwise the worker.

A browser that cannot start the worker (no `Worker`, a blocked script) plays
in the page instead. Every Play and export page logs its choice to the
console, e.g. `[thirdlight] simulation: worker (the default); transforms by
messages (cross-origin isolated: no)`; `tl_game_observe` and
`tl_diagnostics` report it as `simulation: { mode, transport, isolated }`,
and an exported page has it in `window.__thirdlightThreading`.

**Files.** Play loads the worker from the preview origin (`/sim-worker.js`,
built next to the preview bundle; the preview CSP allows `worker-src
'self'`). An export ships it as `js/sim-worker.js` next to `js/main.js`;
Rapier's WebAssembly is inside that bundle (no fetch, no URL), and the export
scan checks it like the main bundle. The compiled scripts are imported by
the worker from the same `behaviors/<digest>.js` files the page would use.

**Shared memory (optional).** The per-frame transforms go as messages
(transferred typed arrays; only the entities that moved when few did). Where
the page is *cross-origin isolated* they go through a `SharedArrayBuffer`
instead — the same results, one copy less per frame:

- *Exported games:* serve the game with
  `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp` (every file of the export is
  same-origin, so nothing else is needed). Without these headers the game
  works exactly the same with messages.
- *Play:* start the backend with `THIRDLIGHT_CROSS_ORIGIN_ISOLATION=1`. The
  editor page and every preview-origin response then carry COOP + COEP (the
  play page also `Cross-Origin-Resource-Policy: cross-origin`, as it is
  embedded by the editor). Off by default: it changes how the editor page is
  isolated (a cross-origin resource the editor would load without CORP
  headers would be blocked), and Play works the same without it.

**Limits.** The physics engine's WebAssembly memory may grow to
512 MiB (`PHYSICS_MEMORY_CAP_BYTES`, an engine limit far above any side-view level);
past it the worker stops the simulation with `physics_memory_limit` instead
of growing without bound. Stopping Play (or leaving an exported page) frees
the worker's runtime and Rapier world before the worker ends. The physics
query budget (32 rays and overlaps per step) and overlap queries are the
same in the worker.

**What stays different.** Commands from the page (a level switch, pause, a
scene load, run start/replay) reach the worker in order and apply at its next
step boundary, as in the page; a level switch the worker refuses is logged
(`simulation worker refused startLevel …`) instead of being refused
synchronously. The page never waits for the worker: each frame it applies
the newest finished worker frame, sends the next tick (with this frame's
input) and draws at once, every object blended between its last two finished
steps, so the picture is one frame behind the simulation and a key press
reaches the screen one frame later than in single-thread mode (Play's
`inputToDrawMs`, about 17 ms at 60 fps, measured in a real page; no test checks it).

**Measuring.** `node tools/perf/run.mjs --surfaces play,export --threads
worker,off` measures Play and the export in both modes; the report adds the
page's main-thread task time per frame (`mainThread`).

**Rendering stays on the page.** A render worker (the canvas moved to an
`OffscreenCanvas` in a worker) was built, measured and not
adopted: on the CPU-rendered test host it freed the page's main thread but
drew no more frames, and it showed unexplained stalls on WebGPU. Real-GPU
measurements are pending.

## One 3D backend; planes

Every project and scene simulates on one backend, Rapier 3D
(`@dimforge/rapier3d-compat` 0.20.0). A side view locks bodies to a plane:
a scene's default plane (`setScenePlane`), a collider's or controller's own
`plane`, or a script's `setPlane` (below; the idea:
[2D and 3D](../concepts/2d-and-3d.md)). The project setting
`physics_dimension` is retired; a project that had it is upgraded on open
([Migration notes](migration.md#a-side-view-project-moves-onto-planes)).

Colliders, free or on a plane:

- a box collider's depth is its **Half depth** field (`hz`, metres; its
  Scene handle becomes a 3-axis box that turns with the object once the
  depth is set);
- the flat shapes take their **3D form**: a box without `hz` is a box the
  collider's **Depth** deep (`depth`, metres; absent: 1 m), a polygon a
  prism that deep (a concave outline is split into convex prisms, always the
  same way), along the plane's normal: Z, or X when the collider is locked
  to an X plane (its outline then stands in Y/Z, its x along −Z). A
  circle's 3D form is a **cylinder** along that normal. The orientation
  comes from the collider's authored plane: a plane a script sets later
  moves the body and never reshapes it;
- a collider's **Shape** may also be a **sphere** (radius), a
  **capsule** (radius and total height, standing along the object's Y), a
  **cylinder** (radius and full height, standing along the object's Y; turn
  it to lay it along another axis), a
  **convex hull** (up to 64 points) or a **triangle mesh** (up to 1,024
  vertices and 2,048 triangles; static level geometry — never on a mover).
  Hulls and meshes are made from a model: dragging a model with a `_COL`
  node into a scene gives it a mesh collider from that node (a convex
  hull when it is too big for a mesh), and the Inspector's **Box / Convex
  hull / Mesh from model** buttons make one from the object's model (its
  `_COL` node(s), else its LOD0 geometry). A 3D collider takes its object's
  scale (any positive scale for a box, hull or mesh; uniform for a sphere,
  capsule or cylinder). The Scene view draws every 3D collider as a wire outline; a
  sphere has a radius handle, a capsule a height and a radius handle.
  "+ Add component" offers every shape in every project (Box, Flat box
  (depth), Polygon (prism), Sphere, Capsule, Cylinder, Convex hull, Mesh),
  and GameObject → Gameplay → One-way platform makes a one-way shelf;
- **triggers** are 3D volumes: a **box** with a depth (`size` [w, h, d]),
  a **sphere** or a **capsule** (radius and height), turned with their
  object and tested exactly against the player's capsule — enter and exit
  signals, `mode: stay`, `once` and scripts' trigger events work the same
  on a plane. A flat trigger is taken as is: a circle is the sphere of its
  radius, a box `[w, h]` is as deep as it is wide, so a plane through it
  cuts the area it names. **Switches** test the player's capsule
  in their box the same way (`size` [w, h] or [w, h, d], turned with
  their object);
- **one-way** colliders (`oneWay: true`) hold only from the side their
  local +Y faces: a platform is jumped up through and landed on, a turned
  one is a one-way wall, and in a full 3D level it is a one-way floor.
  Down + jump drops a player standing on one through it, free or on a
  plane. The rule is the shape's lowest point along the platform's up
  against the platform's top (within 6 cm), and the shape not moving up
  through it, so a player half way through is never caught by it. One-way
  A spawn
  inside a one-way platform is not blocked: the player drops to what is
  below. Free in 3D, a drop through a 1 m deep shelf can push the
  character up to 0.5 m along its depth (a known defect);
- **movers** move 3D colliders (box, sphere, capsule, hull) along their
  waypoints and carry the player standing on them; a script may drive a
  collider no mover moves through its transform intents (the runtime turns
  it into a moving body; the player standing on it rides along);
- colliders may be rotated about any axis (on a plane, about its normal
  only); the player controller stays upright; the capsule's **Offset** may
  have a z component;
- colliders that share a face or overlap (a floor of tiles, a wall of
  stacked boxes, a slope cut in pieces, a voxel world's chunk pieces) act
  as one surface: a character does not stand on or catch at the seams;
- every collider shape takes a `center` ([x, y, z]; a plane reads x and y)
  and a `rotation` (a quaternion [x, y, z, w]; about Z only on a plane),
  placed in the object's space; `{type: "compound", shapes: […]}` is a list
  of primitives on one body (no nesting); `{type: "model"}` is every mesh
  under the object's model's `<piece>_COL` node(s) as a convex hull of up to
  64 points, read from the file when the game is built (the manifest's
  `modelColliders`; Draco or flat parts are left out and Play/export warn
  `collider_model`). A turned shape under an uneven scale is built from its
  moved points (a box becomes its corners' hull);
- colliders on child objects (not on the controller, not a mover's own
  collider) sit where their parents put them: static, or kinematic and
  posed every step once the object or a parent is moved by a script owning
  its transform, a timeline's transform track or a mover — they then push
  the player as a mover does (a mesh collider stays static, one log line).
  In 3D with the controller a push can leave the player about 0.1 m inside
  (a known defect);
- a follow camera moves in front of a collider that comes between it and its
  target, but looks past people, animals and loose objects: they only pass
  by. A collider's **Follow camera** (`camera`) says otherwise for one:
  **Stops in front** (`stop`) for a boulder that would fill the view,
  **Looks past** (`pass`) for a lamp post, a pane of glass or a curtain
  ([Cameras](scenes-and-cameras.md#what-stands-in-a-cameras-way));
- those who [notice others](senses.md) do not see through a collider, and one
  hides behind it. Its **Eyes** (`sight`) set to **See through it** (`pass`)
  say otherwise: a pane of glass, a fence, a net;
- a collider between a sound and the listener muffles it, as a closed door
  does. **Muffles sound** (`muffle`, 0–1, 0.5 when absent) says how much: 0
  for a fence or a grate ([Walls and rooms](audio.md#walls-and-rooms));
- `colliderFromModel {entityId, kind: box | convex | mesh | polygon |
  compound}` (MCP/HTTP) is what the Inspector's model collider buttons do
  (**Compound of _COL parts** included): one `setComponent`, one undo;
- in Play and the export the player is a kinematic **3D character**
  (below; cameras: [Cameras](scenes-and-cameras.md#cameras-virtual-cameras));
- `tl_game_observe` reports such a play with `state: "running"`, its
  step and `player: { x, y, z }`; an exported page has the same observation
  in `window.__thirdlightObserve()`.

### Queries

One `ctx.physics` surface for every scene. The argument's shape picks the
form:

- **World** (`[x, y, z]` arrays): `raycast(origin, direction, maxDistance =
  100, filter?)` → `{ entityId, point, normal, distance }` or null;
  `overlapSphere(center, radius, filter?)`, `overlapBox(center, half,
  rotation?, filter?)`, `overlapCapsule(center, radius, height, rotation?,
  filter?)` → sorted ids (at most 64). `raycast3d` and `overlapBox3d` are
  other names for the same calls.
- **On a plane** (`{x, y}` points): `raycast`, `overlapBox(center, half,
  filter?)` and `overlapCircle(center, radius, filter?)` ask on the plane
  the calling script's object is locked to, else its scene's default
  plane, else Z at 0 (engine modules, which have no object: Z at 0). x
  runs along the plane's right (+X on a Z plane, −Z on an X plane); a ray's
  hit gives its object, distance and normal, the normal in the plane. An overlap on a plane is a 2 cm
  sliver across it, so it finds what crosses the plane, not what stands
  beside it.

A filter is `{ tags?, layers?, exclude? }` and works on every form. Queries
never find the player. At most 1,024 queries a step for all scripts
together (then nothing; warned once in the play log). Picks through the
camera (`pickAt`, `pickAtPointer`): [Input](input.md).

### Plane locks

Any object with a collider, and any player controller, can be locked to an
axis-aligned **plane**: a side-scrolling stretch of a 3D game, and back,
at any moment, with no reload. The plane is `{ axis: 'x' | 'z', origin }`:
its normal is the world X or Z axis and `origin` is where it lies along
that axis (m). A locked body does not move along the normal and only turns
about it.

- In data: the `plane` field of the `collider` and `controller` components
  (absent or null: free). The body starts on its plane.
- In scripts: `ctx.physics.setPlane(id, plane | null)` for any object with
  a collider or a player controller, `ctx.character.setPlane(id, plane |
  null)` for a player character (id absent or null: the first), and
  `ctx.physics.planeOf(id)` to read the plane in effect. A change takes
  effect at the next step boundary, in the page and in the simulation
  worker alike. Locking snaps the object onto the plane (its coordinate
  along the normal set to the plane's, its rotation reduced to the turn
  about the normal) and drops its speed along the normal; a locked
  character walks, jumps and is pushed only along the plane. Freeing
  leaves it where it is, free in all six degrees of freedom. A plane a
  script set lasts until changed, until the object leaves the game, or
  until the run restarts (then the authored plane applies again).
- A locked child object's body is on the plane; its own transform stays
  where its parent puts it (only a root object's transform is snapped).
- The camera and the input are the game's: a side view is a camera the
  script switches to (`ctx.camera`).

### Loose objects: crates, barrels, balls

A collider stands where it was placed. Give its object a **Physics body**
(+ Add component → Physics; GameObject → Gameplay → **Crate to push** makes a
ready crate) and it is loose: it falls, slides, rolls and stacks, characters
knock it over and shove it along, and it stays where it comes to rest.

- **Its shape** is its collider's, with the colliders on its children: a
  table and its four legs are one body, until a child gets a physics body of
  its own. Box, sphere, capsule, cylinder, convex hull and compounds of them
  work; a triangle mesh (it has no inside) and a one-way platform do not.
- **Its weight** decides who moves whom. It is the size of its shapes times
  the **Density** (100 kg/m³, a hollow crate; the presets offer solid wood,
  stone, metal and glass, and a ball), or the **Mass** you set.
- **How it moves**: **Friction** (0 slides as on ice), **Bounce** (0.8 is a
  rubber ball), **Drag** and **Spin drag** (what slows it down and stops it
  rolling), **Gravity scale** (below 0 it rises), **Turns** (any way, only
  about its upright axis so that it never falls over, or never) and **Start
  asleep** (it stays exactly as placed until something touches it: a wall
  of bricks, a rock on a ledge).
- **Only physics moves it.** It may sit under a parent, but it does not
  follow it. An object whose transform a script owns, or while a timeline
  moves it, is not loose: it goes where it is told and pushes the loose ones
  in its way (a script that wants both uses `ctx.body`, below; the Console
  says so once). It cannot share its object with a mover.
- **Over ground that is not loaded** it waits, and goes on as it was moving
  when the ground arrives ([below](#bodies-outside-the-loaded-world)). Far
  from every player it does not roll on for ever
  ([Far from the players](#far-from-the-players)).
- **A plane** (its collider's, its scene's or a script's) holds it like any
  other body ([Plane locks](#plane-locks)).
- **A follow camera** looks past it, so a crate that flies between the camera
  and the player leaves the view where it is. For a big one that would hide
  the player, set its collider's **Follow camera** to Stops in front.

**What characters do with them.** The Player controller's **Pushing** group
says what a character weighs (**Weight**, 80 kg) and how heavy a thing it
shoves along flat ground (**Push strength**, 100 kg; 0: it only bumps
things). A character running at 4 m/s with these values into a crate 0.8 m
across:

| The crate weighs | What happens |
|---|---|
| up to 60 kg | It flies ahead; the runner hardly slows down. |
| 80 kg | The runner shoves it along at about 3 m/s. |
| 100 kg | The runner shoves it along, slower and slower: 2 m/s after a second. |
| 150 kg | It slides a metre, then the runner stands. |
| 400 kg and more | It stops the runner as a wall does. |

Several at once count together: a small pile is run through, a big one holds.
What is low enough to step onto is stepped onto, and small light things (a
ball, a can) are kicked on. The other way round the same law holds: a light
ball bounces off a character, a boulder takes it along. A loose object
carries who stands on it and gives way under their weight, so a plank on a
block is a seesaw. A crouched character gets up under a loose object no
heavier than itself, lifting it. People and animals push crates and are pushed
by them too ([below](#people-and-animals-you-bump-into)).

**In water**, and in every other fluid of a voxel world, they float or sink
by their weight for their size, ride the waves and drift where it flows; a
flat box is a raft that carries a player down a river
([Buoyancy](voxel/fluids-in-games.md#buoyancy)).

**What hits what.** A knock that changes a body's speed by at least its
**Impact speed** (1 m/s) is an `impact` event for both sides, in the next
step: scripts get `onImpact(state, e, ctx)` (visual scripts: **On impact**;
`ctx.events` lists them too) with the object (`entity`), the `other` side,
how hard it was (`speed`, m/s), where (`point`) and from which side
(`normal`). So a pot breaks when it lands hard, and a wall knows that a
crate flew into it. **Impact sound** plays a sound where it hit, at
**Impact volume** from **Full volume at** (8 m/s) on and quieter in
proportion below, heard within **Heard within** (30 m). A pile that comes
down plays the loudest of its thuds, not hundreds of them.

**Scripts** move loose objects with `ctx.body`
([all of it](../reference/script-api.md#ctx-body)); each call answers false
(`get`: null) for an object that is not loose:

```ts
export default {
  step(_state, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.input.pressed('attack')) {
      // Throw the stone: 12 m/s ahead, a little up, tumbling.
      ctx.body.setVelocity('stone', [0, 3, -12], [4, 0, 0]);
      // 60 kg·m/s against the crate's upper edge: it falls over.
      ctx.body.push('crate', [60, 0, 0], [0, 1, 0]);
    }
    if (ctx.signals.on('boom')) {
      // Everything loose within 6 m, players too; the ids of what flew.
      const hit = ctx.body.blast([4, 0, 2], 6, 12);
    }
  },
};
```

`ctx.body.get(id)` reads its velocity, spin, weight and whether it lies
still; `place(id, position, rotation?)` puts it somewhere, at rest.

**Saves.** *Objects' state* ([Saves](saves.md)) keeps where each one lies
and how it moves; loading a save puts the ones the save does not name back
where they started.

**Cost.** A body at rest costs nothing, however many lie about. 100 crates
falling, colliding and being pushed took 0.6 ms a step where this was
measured, 300 took 1.7 ms. Runs, replays, the page and the worker compute the
same motion.

**Not built.** Joints (a chain, a hinged door), ragdolls, and a crate pushing
a trigger or a switch down: a script can do these with the events above.

### People and animals you bump into

A player walks through a person without a collider, and stops dead at one with
a collider. Give them a **Character body** (+ Add component → Physics;
GameObject → Gameplay → **Bystander** makes a ready one) and there is somebody:
who walks into them pushes them aside, who runs into them throws them back and
stumbles, and afterwards they go back to where they belong. They bump into
each other the same way, so two walkers who meet get past each other and a
crowd parts for who comes through. The **Street starter** is a street of them
to run through, and [its guide](../guides/street.md) says how to make one;
people who also have something to do all day come
[ready-made](../guides/townspeople.md).

- **Their size** is an upright capsule like a player's, with a **Length** for
  what is longer than it is wide: a dog, a cow. **Fit to model** takes both
  from the model (somebody upright is taken a quarter as wide as they are tall
  or wider: held out arms say nothing about shoulders); the Scene view draws
  the outline (Gizmos → collider outlines). The presets are an adult, a child,
  a passer-by who steps aside, a guard who stands firm, a dog, a cow, a horse
  and a chicken.
- **Their weight** (75 kg) decides who moves whom, against the **Weight** and
  the **Push strength** of a player ([above](#loose-objects-crates-barrels-balls))
  and the weight of each other.
- **Balance** (3 m/s) is the hardest bump they take on their feet. A harder one
  throws them: they stagger and catch themselves a step or two further on.
- **Sway** says how far they lean and turn with a bump. Only the picture does:
  rays, triggers and scripts find them upright.
- **Steps aside** (0: they do not see you coming) is how long before a player
  would run into them they start to make room: 0.5 s is somebody who looks
  where they go.
- **Gives way** switched off makes a post of them: a guard, a sleeping bear.
  Who walks into them slides round.
- **Goes back**: **After** 0.8 s they walk back at 1.2 m/s, round what stands
  in the way. Switched off, they stay where they were pushed to.

With a player's default values and somebody straight ahead:

| In the way stands | Walking into them (2 m/s) | Running into them (5 m/s) |
|---|---|---|
| A child, 30 kg | They go half a metre aside; you walk on at 1.6 m/s. | They fly back up to 2 m; it hardly slows you down. |
| An adult, 75 kg | They go half a metre aside; for a quarter of a second you walk at 1.2 m/s. | They stagger back about a metre; you stumble, to under 3 m/s for a moment. |
| Somebody of 120 kg | The same, at 1 m/s. | They stagger back up to 0.9 m; you stumble, to 2 m/s. |
| A cow from its side, 600 kg | You shove it along at 0.3 m/s: go round it. | It stops you as a wall does; then you shove it along at 0.7 m/s. |

**What moves them goes on.** They may stand, walk a [patrol](gameplay.md), find
their own way as [walkers](walkers.md) (who look out for everybody else here), ride
a mover or a platform, or be moved by a script or [their server](online.md): a
push is on top of that, and it ends where they would be by then. A patrol
waits for a walker who was pushed more than 1.5 m off it. A
[timeline](timelines.md) has them exactly where it puts them, and others go
out of their way. An edge patrol and the Gravity component take the body's
measures when they have no size of their own.

**Crates, barrels, balls.** They and [loose objects](#loose-objects-crates-barrels-balls)
move each other by weight. Somebody who comes to a crate on their way shoves
it along if they can, goes round it if not (round a whole row of them if need
be), and kicks a ball on. What lies in their place when they come back they
shove off it, or they stop beside it. What rolls into them or falls on them is
a bump like any other, with **Balance**, **Sway**, the trigger `bumped` and
the way back; what is shoved at them they step aside for, and with a wall
behind them they hold it. One who does not give way is a post to it. With the
default values, 75 kg:

| The crate weighs | Somebody who walks into it at 1.4 m/s |
|---|---|
| up to 40 kg | Shoves it along at nearly their own pace, and is past it after 3 m. |
| 60 kg | The same, at 1.1 m/s. |
| 80 kg | Shoves it half a metre, at 0.7 m/s, and goes round it. |
| 150 kg and more | Hardly moves it, and is round it a second later. |

| The barrel weighs | It rolls into them at 3 m/s | At 5 m/s |
|---|---|---|
| 10 kg | It bounces off. | It bounces off. |
| 60 kg | They step back 15 cm. | They step back half a metre. |
| 120 kg | They step back 40 cm. | They stagger back more than a metre. |
| 400 kg | They stagger back a metre; it rolls on. | They are thrown back nearly two; it rolls on. |

**The level holds them.** Pushed, they step onto kerbs and down stairs, but not
through a wall, onto what is higher than their knees or over an edge, and
where they cannot go the one who pushes does not get on either. Thrown (run
into, or by a blast), somebody with a **Gravity** component goes over the edge
and falls, and is back up there in the end. They need no collider for any of
this. With one, rays hit them, and characters push them aside all the same:
nobody stands on them, climbs them or hangs from them. A collider on an object
below them (a cart behind a horse) is a wall that moves with them. Two who are in each other when the game starts (a hug, a
rider) stay so until they have come apart.

**Animations.** Animators on them and on what is below them get `speed`,
`velocityX` and `velocityZ` (to their right and forward), `grounded`,
`velocityY` and the trigger `landed` as a player's do
([Animation](animation.md)), and the trigger `bumped` with `bumpX` and `bumpZ`:
where they were pushed to from their own point of view, 1 being right and
forward. So one controller plays a walk for a walker, a stagger for a bump
from the left and another for one from behind. A
[motion matching](../guides/motion-matching.md) state needs none of these: it
knows how fast and which way they are thrown, when they will stand again, when
they step aside or go back, and picks recorded steps that go there. **Drives
animators** off leaves all of them to scripts.

**What hits what.** A bump in which the two come together at the **Impact
speed** (1 m/s) or faster is an `impact` event for both, as for a loose
object, and plays their **Impact sound**: an "oof", a moo. A loose object
that hits them they feel as hard as somebody of their own weight who comes
with the same energy: a football shot at 15 m/s is a `speed` of 1.6 for an
adult, a barrel of 60 kg at 5 m/s one of 4.7.

**Scripts** act on them with the same `ctx.body`: `push`, `blast` and `get`.
`ctx.body.setActive(id, false)` takes somebody out of everybody's way, for as
long as they lie on the ground or are carried. A collider on them or below them
goes with it, so that no ray hits the air where they stood:

```ts
export default {
  onImpact(_state, e, ctx) {
    // Run into hard enough, they fall and stay down: everybody walks over them.
    if (e.speed < 4) return;
    ctx.animator(ctx.entityId)?.trigger('fall');
    ctx.body.setActive(ctx.entityId, false);
  },
};
```

**Saves.** *Objects' state* ([Saves](saves.md)) keeps where somebody stands who
does not go back, and who was taken out of the way. Everybody else stands
where they belong after loading.

**Online**, somebody their server moves is pushed aside in the game of the
player who walks into them, and goes back to where the server has them; the
other players do not see it.

**Cost.** 300 whom nobody touches took 0.4 ms a step where this was measured,
100 who walk through each other in a crowd 0.7 ms, 300 of them 2.1 ms; with
100 crates lying about among them that they shove along, 1.7 ms and 4.4 ms.
That is for those near a player ([Far from the players](#far-from-the-players)).
Runs, replays, the page and the worker compute the same motion.

**Not built.** Ragdolls. People weigh on nothing they stand on (a plank does
not tip under them), and do not climb onto crates or carry them.

### Far from the players

A level may hold thousands of people, animals, crates and barrels over
kilometres. They do something to each other only near somebody who plays:
within the **Bumping range** (File → Project Settings… → Physics; 60 m along
the ground) of a player character or whatever else a player drives, of a
camera, or of what a camera follows. With [several players](players.md) that
is round each of them.

- **People and animals farther away** walk, turn and play their animations as
  always, but through each other and through objects. Somebody who was pushed
  goes back to their place first. A script's push or blast throws them
  wherever they are.
- **Loose objects farther away** fall, roll, land and float as they do near a player.
  One that would roll or slide on for ever lies still after 20 seconds and
  goes on as it was when a player comes near, or when something touches it.
- **Those who [notice others](senses.md)** look about four times less often.
- **What to set.** At 60 m a person is about 35 pixels tall on a 1080p screen,
  and whether two of them brush past each other or walk through each other
  cannot be made out. A game that looks closer (a telescope, a rifle's scope)
  or from high above needs more; a game with a crowd round the player and
  little time to spare can do with less (10 m at the least).

What 1,000 of them add to a step, three kilometres from the player and without
animators, where this was measured:

| 1,000 of these, far away | Each step | Of that for bumping |
|---|---|---|
| People who stand | 0.2 ms | under 0.1 ms |
| People who walk a patrol, apart or crowded | 0.9 ms | 0.15 ms |
| Crates that lie still | 0.2 ms | under 0.1 ms |
| The same in a voxel world that streams | under 0.1 ms | too little to measure |

The rest is what any object costs that is in the level, and a route that
somebody walks. The animators of 1,000 people far away add 0.2 to 0.3 ms
([Far from the players](animation.md#far-from-the-players)), near a player
1 to 2 ms.

### Bodies outside the loaded world

A voxel world's collision is loaded only round the camera, its target and
the players. A player character, a person or an animal, a patrol, gravity body
or loose object over ground whose collision is not loaded is suspended (no
gravity, movement or contacts, its state kept) and resumes in the step that
ground's collision arrives; `ctx.physics.isSuspended(id)` reads it. A loose
object that lies still resumes within a fifteenth of a second of it, and a
heap of them as one. See [Streaming](voxel/streaming.md).

### The 3D character

The object with the **Player controller** walks, runs, jumps and climbs,
free or on a plane. Its settings are fields of the controller (Inspector;
Autostep is the arcade profile's, below), each with a default that fits any
genre:

- **Movement:** Walk speed (2 m/s), Run speed (absent: the project's run
  speed setting — used while the `run` input action is held; with **Run
  switches** a press switches it on and off, and letting go of the move input
  ends it), Acceleration /
  Deceleration, Air control (0.5: the share
  of acceleration in the air), Gravity scale (× the project's gravity), Turn
  speed (720°/s; 0 turns at once) and Face movement (on: the object turns
  about its up axis so its +Z faces where it moves — its model turns with it),
  **Face the view** (off; on: it faces where the live camera looks, moving or
  not, while that camera follows it, so it strafes and walks backwards — for a
  [first person](scenes-and-cameras.md#a-first-person-view) or over-the-shoulder
  view; while another camera is live it faces its movement),
  **Move relative to** (`moveFrame`: **Camera** `view`, the default — pushing
  up walks away from the live camera, world axes while no camera is live; or
  **World axes** `world` — up pushes along −Z and right along +X whatever the
  camera does);
- **Jump:** Can jump (on), Jump speed (absent: the project's jump velocity),
  with the controller's coyote time, jump buffer and jump release;
- **Collision:** Slope limit (absent: the project's max slope setting),
  **Step-up height** (0.3 m, a stair riser — steps up to it are climbed
  without a jump, straight on or at a slant, and stairs at full pace when
  their treads are a little deeper than half the capsule's radius; taller
  blocks stop the character; 0 turns it off; the ground snap is at least
  this height, so it also walks down stairs without falling), **Ledge
  climb** (off; when on, pushing against a ledge up to **Ledge height**
  (1.2 m) with a walkable top and room for the capsule pulls the character
  up onto it over **Climb time** (0.6 s)).

The step-up and ledge heights have Scene-view handles above the capsule's
feet (drag up or down; 5 cm snapping; one undo).

**Movement profile** (`profile`, Movement group). Either profile works
free in 3D or locked to a plane:

- **Character** (`character`, the default): everything above.
- **Arcade** (`arcade`): the feel of a classic side-scroller, the rules of
  the old 2D controller, with the same tuning fields:
  - one speed (the run speed; Walk speed and `run` are not used);
    Acceleration while below the target speed along an axis and
    Deceleration while above it, in the air as on the ground (Air control
    is not used);
  - releasing jump while rising keeps **Jump release** of the upward speed
    and ends the jump;
  - **Autostep** (up to its **Step height**): the capsule rides up over a
    step's edge and loses speed doing so (stairs steeper than about 40° it
    slides back down), where the character profile keeps its pace; Step-up
    height and Ledge climb are not used, and the ground snap is as set (not
    raised to the step height);
  - a character resting on a slope steeper than the project's slide angle
    slides down it at the run speed;
  - Face movement is off unless set;
  - on a plane it reads the move input's x along the plane's right (+X on
    a Z plane, −Z on an X plane: right for a camera on the plane's positive
    side, looking back), whatever the camera; free in 3D it reads the move
    as the character profile does (**Move relative to**).

Both profiles have **coyote time** and the **jump buffer** (a jump pressed
just after leaving the ground, or just before landing, still jumps),
**climbing** in climb volumes, **wall slide** and **wall jump** (below),
**one-way platforms** with down + jump to drop through, and **movers**
carrying the character standing on them (a mover rising beside it pushes
it aside, within the plane when it is locked).

**Climbing and walls** (both profiles, free or on a plane; the player
controller's group of that name): **Climb speed** and **Climb action** (see Climb volume);
**Wall slide** (off; when on, falling in the air while pushing into a wall
slides down it no faster than **Wall slide speed**, 2 m/s) and **Wall jump**
(off; when on, jump in the air next to a wall it touches — or touched within
the coyote time — pushes it off at **Wall jump away** (absent: the run speed)
and **Wall jump up** (absent: the jump speed); the input does not steer for
**Wall jump lock** seconds — absent: until the top of that jump; a landing
ends it). Both are off unless turned on. The group's other fields are how it
grabs ledges, climbs walls and passes over obstacles that are marked for it:
[Climbing and parkour](climbing.md).

**Stances** (both profiles; the player controller's group of that name): a
character stands, and **Can crouch** and **Can lie down** (both off) give it
two lower stances. In a stance its capsule is lower with its feet in place,
so it passes under what is over its head and is behind cover it would look
over standing; triggers, hitboxes and collectibles test it as it is then.

| | Crouched | Lying down |
|---|---|---|
| Whole height | 1.2 m | 0.6 m |
| Speed (running makes no difference) | 1 m/s | 0.5 m/s |
| Input action | `crouch` | `prone` |
| **… switches** | off: it lasts while the input is held | on: a press switches it on, the next one off |
| Jump | from a held crouch it jumps; one that was switched on it leaves instead | gets it up when it was switched on |

A height is never under twice the capsule's radius and never over the
standing height; each has a handle in the Scene view. From one stance to
another takes the **Stance time** (0.25 s; 0: at once). It gets up only
where the whole taller capsule fits: under a table it stays down after the
key was let go, and stands up once it is out (or gets up as far as there is
room, from lying to a crouch). One-way platforms and other characters are
never in the way. While it climbs or swims it stands. A placement (a
respawn, a script, a loaded game) stands it up, or where the place is low
puts it in the tallest stance that fits. The actions are the project's own:
add `crouch` and `prone` buttons in the Input window (a project without
them never crouches, whatever the switches say).

A script puts it in a stance with `ctx.character.setStance('crouch')`
(`'prone'`, `'stand'`), which lasts like a switched-on one and counts over
a key that is held at the time. `ctx.physics.characterState()` reads
`stance` and `height` (how tall it is now, for a camera at its eyes), and
an animator on the player gets the stance as the parameter `stance` (0
standing, 1 crouched, 2 lying down).

**Input.** The move is a 2D vector: a project without its own input actions
gets the free 3D defaults (W/A/S/D and the arrow keys or the left stick
move, Shift or the left-stick press runs, Space jumps), or the side-view
ones when its first start scene has a default plane (`move` a 1D axis); a
project's own `move` action moves in two axes when it is a 2D axis (a 1D
`move` only moves sideways).
The vector is read relative to the active virtual camera's yaw (see
[Cameras](scenes-and-cameras.md#cameras-virtual-cameras): forward walks away from the camera); a scene without virtual
cameras walks along world axes (+x input along +X, forward along −Z).
`tl_input_exercise` frames take an optional `moveY` (the forward axis) and
named `actions` (e.g. `run`).

**Scripts** can drive the character with intents (intent phase): `{ kind:
'character_move', x, z, run? }` walks it along a world direction this step,
`{ kind: 'character_place', position: [x, y, z] }` teleports it,
`{ kind: 'character_enable', enabled }` switches the controller off (it stays
where it is: no input, no gravity) or on, and `control_move` takes an
optional `y` (the forward input). `ctx.physics.characterState(id)` reads its
position, velocity, grounding, contacts, whether it is on and climbing, what
it [does with its hands](climbing.md#in-scripts), its stance and height, and
its facing. On a plane they keep the character on it (the part of a move
or a placement along the normal is dropped). A recorded
input replays the same positions in the page, the simulation worker and the
export.

**Files.** The physics backend is a separate script, so a game without
physics downloads none of it: Play loads `/physics-3d.js` from the preview
origin; an export ships `js/physics-3d.js` with rapier's WebAssembly beside it
as its own file (`js/physics-3d.wasm`, 1.9 MB, 0.7 MB gzipped), fetched when
the physics starts, and lists the `@dimforge/rapier3d-compat` license. One
engine ships for every game, side views included: a side-view game's
export is 551 KiB larger (208 KiB gzipped) than when side views had a 2D
backend of their own; a 3D game's is unchanged ([Migration
notes](migration.md#a-side-view-project-moves-onto-planes)). The backend loads in
the simulation worker or, single-threaded, in the page, and registers itself
through game-host's dependency-free `physics-global` module; an export's page
and worker scripts carry no physics of their own.
