# Visual effects

Particle effects authored as node graphs: the effect tab, systems and
their blocks, the preview, playing effects on objects and from scripts,
[flocks of birds and fish](#flocks-birds-and-fish), the two executors and
their caps, diagnostics. Step by step:
[the effects guide](../guides/effects.md). Every node:
[Particle system](../reference/graph-effect.md).

## The effect tab

Effects are particle systems authored as node graphs,
run by a WebGPU compute executor or a CPU fallback on WebGL 2 and
previewed in their tab. They are **visual only**: nothing in an
effect changes the game simulation, so recorded replays never depend on
them.

The project window's Create → **Effect**, named in place, makes one; it
opens in the editor window as an **Effect: <name>** tab (double-click it in
the project window to reopen it; rename it in the editor's header, delete it
from the Inspector — an effect an object still plays cannot be deleted). In
the tab:

- **Effect settings** (left): the cycle **duration** (bursts and the effect
  time refer to it), **loop** (off: spawning stops after one cycle and the
  effect ends when its particles are gone), the random **seed** (the same
  seed gives the same particles), and the culling **bounds** (a box around
  the origin). New effects: 2 s, looping, seed 1, a 4 m box 1 m above the
  origin.
- **Systems**: **+ System** adds a particle system (up to 16; they run in
  list order). Each has a name, **max particles** (its capacity, default
  1000; an executor may cap lower) and its **space** (local: the particles
  move with the object; world: they stay where they were born). The system
  tabs choose which graph is shown.
- **Exposed parameters**: float, vec3 or colour values the graphs read with
  **Parameter** nodes; public ones can be overridden per object (below),
  private ones are the effect's own.
- **The graph** of the shown system (the [graph editor](editor.md#graph-editing), with the effect
  catalogue). Every system has four fixed **context** nodes — **Spawn**,
  **Initialize**, **Update**, **Output** — and each runs a **chain**: wire
  the context's `then` to a block's `in`, that block's `then` to the next
  block's `in`, and so on; the chain order is the execution order. A chain
  only takes blocks of its context (a force cannot go into Initialize, a
  renderer only into Output); a block off every chain does nothing.
  - *Spawn*: Constant rate (per second, fractions carry over), Burst (count
    at a time of the cycle, repeated `cycles` times every `interval`
    seconds; 0 cycles = forever), Over distance (per metre the object
    moves), From event (particles born where another system's particles die,
    are born or collide; they may inherit its velocity and colour).
  - *Initialize*: positions (Point, Sphere, Box, Circle, Cone, Line, Mesh
    surface of a model asset — a shape also sets the direction that
    **Velocity from direction** uses), Velocity, Lifetime (with **Hold while playing** a
    particle does not age while the effect plays, so it stays, and lives its
    lifetime once the effect is stopped), Size, Colour, Colour from
    gradient, Rotation (angle and spin), Mass.
  - *Update*: Gravity (−9.81 m/s² by default), Drag, Wind (follows
    Environment → Wind and its gusts), Vortex, Turbulence (curl noise),
    Attractor; Collide with plane (bounce, friction, lifetime loss, kill),
    Collide with scene (depth buffer — **honoured only on WebGPU**, the CPU
    fallback ignores it); Size over life (a curve), Colour over life (a
    gradient), Speed limit over life (a curve); kills (behind a plane,
    inside/outside a sphere or box, when slower than a speed). *Steering*:
    Flock, Stay inside, Flee characters and Cruise
    ([below](#the-steering-blocks)).
  - *Output*: Billboard (facing the camera, along the velocity or around a
    fixed axis; texture (a texture asset, found in Play and an export as any
    asset is, the build's catalog included; until it is loaded nothing is
    drawn of its particles; one that cannot be found, read or
    decoded draws its particles untextured, white, and is one Problems line,
    `effect_asset_missing`; a Mesh particles model the same), flipbook over the life or at a frame rate,
    blending alpha/additive/premultiplied/multiply/opaque, soft particles,
    unlit/lit or a project material; in a voxel world a lit particle takes
    the [light volume's](voxel/world.md#light-in-a-voxel-world) light once
    at its centre), Mesh particles (a model asset, drawn at its full detail
    without its collision parts, in its vertex colours where the asset's
    **Vertex colours** option says so; its **Orientation** is upright or the
    way it goes, its **Motion** beats its wings or bends its body as a fish
    swims),
    Ribbon/trail (a strip through each particle's recent positions, or one
    ribbon joining the particles in birth order), Lights (a point light on
    up to 16 of the oldest particles).
  - Every number, vector and colour field of a block is also an input of
    the same name: a wire from a value node replaces the field — Float,
    Vector, Colour, Parameter, Random (fixed per particle), Random vector,
    Curve and Gradient (read at the particle's normalized age, the effect
    time or a random position), Particle attribute (position, velocity, age,
    size, colour, …), Effect time, and maths (add, subtract, multiply,
    divide, min, max, lerp, one minus, sine, length, normalize, combine,
    split). A float feeds a vector or a grey colour; a vector and a colour
    convert both ways.
- **Curves and gradients** are edited in the Inspector: a curve shows a plot
  (drag its keys) and a row per key (time 0–1, value; **+ key** adds one in
  the widest gap); a gradient shows a preview bar and a row per stop (time,
  colour, alpha; **+ stop**).
- **The preview** (right column) plays the effect in a looping
  view of its own — its own renderer (the editor's backend), the project
  environment (a dark backdrop when the project has none) and a grid at the
  effect's origin; drag to orbit, the view frames the effect's bounds. It
  uses the executor Play would use (WebGPU compute on the WebGPU backend
  when the graph allows it — else the CPU executor, with the reason in the
  status line — and the CPU executor on WebGL 2), and it follows every edit
  (graph, settings, parameters) at once, continuing from the time it
  showed.
  - *Timeline*: **▶/❚❚** plays or pauses, **⟲** restarts from the seed, the
    slider scrubs. Time runs in fixed 1/60 s steps, and a scrub
    re-simulates from the seed up to that time (the CPU executor re-runs the
    reference evaluator, WebGPU re-runs the compute passes), so the same
    time always shows the same particles and counters. At the **preview
    length** (default: two cycles of a looping effect, one cycle plus a
    second for a one-shot; up to 60 s) the preview starts over.
  - *Spawn counters*: per system, particles **spawned** since time 0 and
    **living** now (on WebGPU read back from the GPU a few times a second).
  - *Frame cost*: GPU time from timestamp queries where the device has
    them (the WebGPU executor's compute passes and the render passes);
    otherwise CPU time — the line says which (the CPU executor's
    simulation is always CPU time).
  - *Preview parameters*: a slider per float parameter (its min/max, else a
    range around its value), three per vector, a colour picker per colour
    — preview only, never saved (**reset** goes back to the effect's
    values; objects set theirs in the Inspector's Effect component).
  - The effect plays in the editor window's preview pane; closing the
    window disposes the pane's renderer, buffers and materials (one renderer
    for every preview while the window shows); the page's `data-tl-previews`
    attribute counts the pane's renderers opened, closed and released.

## Flocks: birds and fish

A flock is a particle system whose particles steer: they keep together,
stay in an area and keep away from characters. They are particles like any
others: visual only, simulated on the GPU on WebGPU, one draw for the whole
flock.

**The ready-made ones.** Create → **Flocks: birds and fish (ready-made)**
adds four effects and their three models to the project as its own items
(the folder `assets/flocks`; one undo step). Put one on an object
(**+ Add component → Effect**):

| effect | what | keeps to |
|---|---|---|
| Flock of birds | 160 birds | 70 × 20 × 70 m, its middle 14 m above the object |
| Cloud of starlings | 3,000 birds of few triangles, to be seen from afar | 110 × 40 × 110 m, 36 m above |
| Gulls | 14, gliding more than they flap, each more its own way | 60 × 16 × 60 m, 14 m above |
| School of fish | 150 fish | 16 × 3 × 16 m round the object: put it 2.5 m under the surface or deeper, or they swim out at the top |

The copies are the project's own: how many (the system's **max particles**
and the Burst's **count**, both), their colours, size, speed and area are
fields of the effect.

### The steering blocks

Four blocks of the Update chain, category *Steering*. All of them push the
velocity, so they add up with the forces (turbulence, wind).

- **Flock**: each particle goes by those of its system it **sees within** a
  distance: it turns the way they go (**Turn together**), gathers with them
  (**Close up**) and moves off any nearer than it **keeps apart** (**Push
  apart**). One a system. Turning together strongly flies as one; closing up
  strongly makes a ball; both weak and a wide distance apart is gulls. The
  cost of a particle is the same however dense the flock is: it reads sums
  of the cells round it, not each neighbour.
- **Stay inside**: turns particles back as they come within **Turns within**
  of the sides of a box. It is a push, not a wall: a fast one goes past the
  side before it has turned (by up to two thirds of that distance in the
  ready-made flocks), so keep the box clear of the ground by that much, and
  the effect's culling bounds as much larger than the box.
- **Flee characters**: pushes them away from what moves about the scene: the
  object the camera follows and every object with an
  [Interactor](../reference/components-rendering-1.md#component-interactor)
  component, the same ones the grass bends round (of more than 16, the 16
  nearest the effect). **Within** counts from the outside of the character,
  not from its middle. The Scene view has no camera that follows someone:
  only objects with an Interactor are kept away from there.
- **Cruise**: keeps the speed between a **slowest** and a **fastest** and
  the path no steeper than an angle, and **leans** each into its turns. It
  sees what the blocks before it did, so it goes last of the four.

*Flee characters* counts in metres of the world whatever the size of the
object the effect is on; the others count in the system's own space.

### Making one

1. **Spawn**: a **Burst** of as many as the system's **max particles**.
2. **Initialize**: a shape inside the area, a **Velocity**, and a
   **Lifetime** with **Hold while playing** on. A flock that stays needs
   both: without Hold they die, and a Burst smaller than the max particles
   adds that many more every cycle of a looping effect.
3. **Update**: a little **Turbulence** (it keeps them from settling into a
   ring), **Flock**, **Stay inside**, **Flee characters**, **Cruise**; a
   **Size over life** that ends at 0 has them shrink away when the effect is
   stopped.
4. **Output**: **Mesh particles** with a model that faces +Z, *Orientation:
   velocity* and *Motion: flap* or *swim*. **Beats** are wing (or tail)
   beats a second, each particle in a time of its own; **Glide** is the
   share of the time a bird holds its wings out. A vertex moves by how far
   it is from the middle line (a wing) or how far back it is (a fish), so
   the model needs vertices along the wing or the body, and no skeleton.

What a flock does not do: it does not see the ground, walls or trees (give
it an area clear of them); each play is a flock of its own; it casts no
shadow; the game cannot read where its birds are.

## Playing effects

Select an object, **+ Add component → Effect** and
pick the effect. **Play on start** (on by default) starts it with the scene;
the **Parameters** rows set this object's values for the effect's public
parameters (× goes back to the effect's value). **Play on signal** restarts
it whenever that signal is sent (a switch, trigger or script) and **Stop on
signal** stops its spawning (living particles finish) — turn Play on start
off for an effect that waits for its signal.

A project script plays an effect where a game event happens (no built-in
game component plays one). Scripts play and stop effects: `ctx.effects.play(effectId, {position?,
entityId?, params?})` returns a handle (0 when refused: a bad id or more
than 32 plays in one step) — with `entityId` the effect follows that object
and `position` is an offset from it, else `position` is a world point —
and `ctx.effects.stop(handle | entityId)` ends spawning. `ctx.effects.setParams(handle, {key: value})`
changes public parameters of a running play (merged over its own; the next particles read them: a rain's
intensity, a fire's size) and answers `{ok: true, changed}` or `{ok: false, reason, message}`: `unknown_handle`
(not handed out in this run, stopped by a script, or older than the run's newest 1,024 plays), `unknown_param`
(the effect has no such public parameter) or `invalid` (a value of the wrong type or out of its range, more than
32 calls in one step). Visual scripts have
the same nodes (**Play effect**, **Stop effect**, category *Effects*; the
entity defaults to the script's own object). All of these are presentation
events: they are recorded in step order and played by the renderer, and the
game simulation never reads them back (replays do not depend on effects).

**Where effects play.** Play (the preview) and exported games draw every
effect of the project (the export's `manifest.json` carries them in
`effects`; their textures and models travel with the game). The **Scene
view** plays the selected object's effect while **Gizmos → Play selected
effects** is on (a finished one-shot starts again; off stops it); an edit of
the effect (in its tab or over MCP) shows there at once.

## Executors and caps

One graph, two executors:

- **WebGPU** (the renderer draws on WebGPU): the graph runs as TSL compute
  passes over storage buffers — one moves the particles of every effect,
  one gives birth to them (the CPU counts births with the rate carry, bursts and distance; the GPU
  initialises them with the reference's random stream, so a particle
  starts and moves as the CPU reference would, to float precision — checked
  particle by particle in the tests); a free list of slots is the pool;
  alpha and premultiplied outputs are sorted back to front each frame on
  the GPU (all plays of a system in one pass, which up to 128 particles
  each do in the memory of one workgroup; up to 65 536 slots per system,
  beyond that they draw unsorted). The draws read the particles where the
  passes left them: more plays of an effect add draws, no passes. Caps: 262 144 particles per system, 1 048 576 over all
  playing effects, 64 playing effects.
- **CPU** (the WebGL 2 backend; on WebGPU also the effects with *From
  event* spawns, which tie systems together): the reference evaluator of
  `@thirdlight/effects` over typed arrays, drawn instanced, sorted back to
  front on the CPU. Lower caps: 4 096 particles per system, 16 384 over all
  playing effects, 64 playing effects.
- **Per system on WebGPU.** A system whose particles are used on the CPU —
  a *Lights* block, ribbons/trails, a *Mesh surface* shape, or more than
  four spawn blocks — is simulated on the CPU beside the effect's GPU
  systems, in the same step (same time, origin, parameters and random
  stream: it moves exactly as on the CPU executor), at the CPU caps. So a
  fire's flames and smoke stay on the GPU and only its light system runs on
  the CPU; nothing is read back from the GPU and the light is not a frame
  late. An effect left with no GPU system plays on the CPU executor alone.
- **All effects share two passes on WebGPU.** The graphics card ends each
  pass that writes particles before it begins the next, and with passes of
  its own for each system a street with fires waited over a hundred times a
  frame. Now a frame's step is one list of what there is to do, and a block
  and what it is given are read as numbers, so one program runs any chain:
  there is nothing to compile when another effect is first played either. A
  system whose particles are gone is left out until it has births again. A
  system has two passes of its own (a flock four) when it has a *Flock*,
  *Flee characters*, *Cruise* or *Collide with scene* block, or when what is
  wired to a block's input differs from particle to particle or with time
  (parameters, constants and simple maths on them do not).
  `?effectsJoint=off` gives every system its own, to compare.
- **Plays share a batch on WebGPU.** Every play of one effect
  definition takes a slot in a shared batch (up to 64 plays, or fewer when
  a play holds many particles: about 16 384 particles a batch), and a
  system's own passes step the slots its plays are in; the frame's sorts (of
  those slots too) go to the GPU in one more call. So the GPU works on the
  plays that are going, not on the room a batch has for more; a play costs
  the main thread its spawn planning and a few numbers, not passes of its
  own; and small systems stay on the GPU (16 fires of three small systems on
  the Iris Xe: 2 compute passes a frame instead of 101, 0.49 ms of effects
  work instead of 2.2). A new batch builds the passes of its own it has on
  its first frame (about 8 ms); later plays of the effect join it.

A system's *max particles* is capped to its executor's cap; a play past the
total or the instance cap is refused (counted in the diagnostics). Point
lights: one pool shared by all effects, listed by the light clusters like
any local light: when Play or an exported game starts and one of its
effects has a *Lights* block, the pool joins the scene before the first
frame, so no effect light ever recompiles a lit material (a game without
light-emitting effects carries none; an edit that adds the first *Lights*
block in the Scene view adds it then, once). No count caps them: the pool
grows with the lit particles (a block's *Max lights* goes up to its
system's particles), and each light costs only the pixels its cells reach
(the clusters' memory budget, see
[What the lighting does not cover](lighting.md#what-the-lighting-does-not-cover)). The surface
cache does not hold effect lights: a static wall reading the cache gets
their light whole, per pixel. A *Lights* block has **Light layers (mask)** (bit n is
layer n + 1; 255, the default, every layer: its lights light only objects
in those layers, as a scene light's mask; 0 lights nothing and takes no
slot); its lights are shaded per pixel, as a scene point light's (see
[Local lights per object](lighting.md#local-lights-per-object)). A game whose effect
lights all light every layer needs no extra programs; one with a narrower
mask builds the lit programs with the test once, before its first frame. A frame longer than
1/30 s is split into up to four steps.
*Collide with scene (depth)* is honoured on WebGPU only (the depth of the
last frame the player drew); *Soft particles* fade against the scene depth
on WebGPU only. A billboard's pixels where its texture is empty end before
they are lit (*Alpha* and *Additive* blends), so what is left empty round a
puff costs little; `?effectHoles=off` lights them too, to compare. Output block inputs (a billboard's axis, soft distance, a
ribbon's width, a light's intensity and range) are read once per frame
(their field, or their wire in the spawn context), not per particle.
An effect whose bounds box (around its origin) is in no picture is not drawn.
It keeps simulating, in one step for four frames, and is as old as it should
be when it comes into view.

## Diagnostics and the API

`tl_diagnostics` has `renderer.effects` — the executor
(`webgpu` | `cpu`), its caps, what plays and how many particles (GPU counts
are read back every half second), refused plays, effect ids no effect of
the game has, and per playing effect its executor (and why an effect runs
on the CPU on WebGPU) with each system's executor (`systems`: `webgpu` |
`cpu`, and why a system of a GPU effect runs on the CPU), the pool lights in use (`lights`) and in the scene
(`lightPool`: the slots the pool holds, 0 until an effect emits light), the starts waiting for the frame's build budget
(`waiting`) and the GPU batches of passes held (`batches`); `tl_game_observe` has a compact `effects` block.

Many effects started together (a village set alight at a cue) are built a few a frame: a play not taken from the
effect's pool builds its buffers and programs, and past four new plays a frame the rest of the starts wait for the
next frames, in the order asked (a stop of a waiting play drops it). Every start plays; a finished play kept in the
pool starts at once. The
game canvas carries `data-tl-effects` (the executor), `data-tl-effects-playing`,
`data-tl-effects-particles` and `data-tl-effects-lights` (pool lights in use).

Every graph gesture is one `graphEdit {owner: {kind: "effect", id:
"<effectId>/<systemId>"}, ops}` (one undo step); `setEffect {effect}`
creates or replaces an effect (settings, parameters, systems with their
graphs — adding or removing a system is a `setEffect`), `deleteEffect
{effectId}`, `renameEffect {effectId, name}`; the component is
`setComponent "effect" {effectId, playOnStart?, params?, signal?,
stopSignal?}` (naming no effect of the project is refused, and so is
deleting an effect something names). The effects travel in `queryGameConfig` (`effects`) and
`tl_content_query target="game"`. Limits: 16 systems and 32
parameters per effect (as many effects as the project needs), 256 nodes per system graph, up to 1 048 576 max
particles per system (capped by the executor, see above).

The CPU reference semantics of every node live in the runtime-safe package
`@thirdlight/effects` (deterministic per seed; unit-tested); the CPU
executor runs it and the WebGPU executor mirrors it (three-adapter
`effects-gpu.ts`).
