# Fluids in a game

What a running game (Play or an export) does with
[fluids](fluids.md): characters swim, crates and rafts float and drift,
scripts read the water with `ctx.water`, the camera sees under the surface,
splashes, wakes and mist play, water sounds, and a material can draw its
fluid with a graph of its own. Part of the [voxel chapter](index.md).

## Swimming

A character with the 3D `controller` (either profile, free or on a plane)
swims when the fluid over its feet stands deep enough: its gravity stops,
it moves at its swim speed where the input points plus the fluid's flow,
and it floats with a share of its height under the surface. Jump held
rises; the climb action, when the controller names one, pushed down dives.
Swimming against a bank no higher than its climb-out height over the
surface, the character profile pulls itself out by its ledge climb; the
arcade profile (no ledge climb) leaves the water with a jump.

Its numbers are optional controller fields
([the controller's fields](../../reference/components-physics.md#component-controller)):

| Field | Default | What it is |
|---|---|---|
| `swimDepth` | 0.6 | Swims where the fluid over its feet is this share of its height (walks again under 0.5). |
| `swimFloat` | 0.75 | The share of its height under the surface while it floats. |
| `swimSpeed` | 2 m/s | How fast it swims. |
| `swimClimbOut` | 1 m | The highest bank over the surface it climbs out onto. |

## Buoyancy

[Loose objects](../physics.md#loose-objects-crates-barrels-balls) (what has
a **Physics body**) float, sink and drift by their weight and their shape,
with nothing to set up. A fluid does three things to them:

- **It lifts them** by the weight of what they push aside. What is lighter
  for its size than the fluid floats, as deep as its weight asks for, and
  turns until it lies steadily: a hollow crate (100 kg/m³) a tenth under
  water, solid wood (600 kg/m³) more than half, a barrel on its side. Stone
  sinks.
- **It holds them back.** What falls in is slowed, what drifts comes to
  rest, and a thick fluid (lava, or any with a low `flowRate`) holds back
  much more than water does.
- **It takes them along** where it flows: crates go down a river at its
  speed, and gather where it is still. A swimming player is taken along the
  same way.

They ride the waves `ctx.water` reads and the page draws. A light crate
follows each of them; a raft lies across them; what is under water moves
with them less the deeper it is, and what lies on a deep bed lies still.

**A raft** is a flat box with a Physics body. It carries who stands on it
along and gives way under their weight, and it bears what its volume of
water weighs more than itself: 3 x 2.4 x 0.3 m of wood is 2,160 litres,
weighs 1,300 kg, and bears 860 kg before its top is under. Two fields of the
body, in its group **In water**, say otherwise:

| Field | Default | What it is |
|---|---|---|
| **Buoyancy** (`buoyancy`) | 1 | How strongly a fluid lifts it. 0: it sinks whatever it weighs. 2: it holds more air than its collider shows (a deck on barrels), or has to bear more. |
| **Water drag** (`fluidDrag`) | 1 | How strongly a fluid slows it and takes it along. 0: it glides through, and stays where it is in a stream. |

A fluid's own weight is its material's (`physical.density`; 1,000 kg/m³ when
it says nothing, as water): give your lava 3,000 and stone floats on it.

**A boat** is a game's: a loose object whose script pushes it at the stern
([`ctx.body.push`](../physics.md#loose-objects-crates-barrels-balls)), beside
the middle to steer.

**Not built.** A fluid lifts what has its middle over it, with open air or
more of the fluid above: a plank that lies on the bank with the larger half
is not lifted, and nothing floats in a flooded pipe or under the ceiling of a
sunken room. People, animals and `gravity` bodies do not float: they go down
to the bed.

**Cost.** Afloat on a rough sea, 100 crates near the player took 3.3 ms a
step where this was measured (loose on land, colliding, 0.6); on still water
they come to rest and cost next to nothing. Far from every player what floats
goes on for 20 seconds and then waits where it is until somebody comes near
([Far from the players](../physics.md#far-from-the-players)).

## `ctx.water`

Scripts read the fluids of the loaded voxel worlds
([`ctx.water`](../../reference/script-api.md#ctx-water); it is absent where
no voxel world is loaded):

- `ctx.water.at(x, y, z)`: the fluid at a point, in it or under it within
  4 m through open air (null on dry ground, or under a roof over water).
  The answer: `inFluid`, the fluid's voxel `material`, `surfaceY` (with the
  waves the fluid draws), `stillY` (the cells' level), `depth` (how far the
  point is under the surface; negative over it), `bedY`, `flow` and
  `speed`, the surface's `normal`, and the fluid's `density`.
- `ctx.water.raycast(origin, direction, maxDistance)`: the first fluid
  surface a ray crosses (with its waves): `point`, `normal`, `distance`,
  `material`, and `fromBelow` when the ray came up out of the fluid.
- `ctx.water.events()`: the previous step's `fluidEnter` and `fluidLeave`
  events, in order: the object, the fluid's material, where it crossed and
  its vertical speed. Player characters (by their feet), gravity bodies and
  loose objects (by their underside) and every other object with an
  `interactor` (by its origin: what a script moves, such as a wading animal)
  are followed; an event fires 0.1 m under the level
  going in and 0.1 m over it coming out, so waves do not make it chatter. A
  loose object goes in and out by the waves it rides instead: a crate that
  floats is in the water, on a crest and in a trough.
  The same events reach the owning scripts' `ctx.events`. They are not
  saved: after a load an object in a fluid is reported going in at the
  first step.

The surface's waves `ctx.water` reads are the same function the surface is
drawn with (one wave sum for the simulation and the shader), so a float or
a splash a script places sits on the drawn water (at the low tier a fluid
with more than four waves draws only its first four).

What a fluid does to things is the game's: lava that burns, acid that
hurts, a current that sweeps a player away, a fire put out. Read
`ctx.water` and its events in a script; mixing fluids (lava meeting water)
is a `ctx.voxels` edit the game makes.

```ts
// Who went into lava this step: the fluid's material record names it.
for (const e of ctx.water?.events() ?? []) {
  if (e.type !== 'fluidEnter') continue;
  if (ctx.voxels?.materialOf(e.material)?.name === 'lava') ctx.log('info', `${e.entity} fell into lava at ${e.speed} m/s`);
}
const p = ctx.world.worldTransform(ctx.entityId)?.position;
const here = p === undefined ? null : (ctx.water?.at(p[0], p[1], p[2]) ?? null);
if (here !== null && here.depth > 1.2) ctx.log('info', `under ${here.depth} m, flow ${here.speed} m/s`);
```

What the game then does (its own damage, a sound, a scene change) is its
script's ([Script a voxel world](scripting.md) for `ctx.voxels`).

## Under the surface

When the camera is in a fluid, or its view crosses the surface:

- **The waterline** splits the view where the near plane crosses the
  moving surface, with a thin dark line along it.
- **Under it** the fluid's tint and fog colour what is seen by the metres
  of water a ray runs through (the fluid's `underwater` fog colour,
  density and tint; dimmer at night).
- **Looking up**, the world above shows through **Snell's window**; outside
  it the surface mirrors the water under it.
- **Caustics** play on the ground under the surface (the fluid's
  `caustics`; every tier), and **light shafts** fall toward the sun
  (medium and high).
- **Sound** is muffled: the sfx and voice buses pass through a low-pass by
  the fluid's `muffle` while the listener (the camera) is in it; music and
  menu sounds are not.

## Water sound

The engine places ambient loops from the fluids near the listener: at
falls, over flowing surfaces and along shores, pooled so that at most eight
play, each from the fluid's `sound` set (`still`, `flowing`, `falling`,
the project's own audio assets). A fluid naming no sounds is silent: the
engine ships no water sound.

## Splash, wake and mist

The engine plays three effects of the Basic Kit (add it with `addPack
"basic-kit"`: `basic-splash`, `basic-wake`, `basic-mist`):

- a **splash** when something falls in faster than 3 m/s (it also rings
  the ripples on the surface);
- a **wake** behind something moving through a fluid faster than 0.5 m/s
  against its flow (an object a script moves needs an `interactor` to be
  followed; its speed is its move from one step to the next; of the loose
  objects the 16 nearest to the camera make one);
- **mist** at the foot of the nearest falls of a metre or more round the
  camera.

Their particles draw the kit's soft round sprite (`basic-soft-dot`, a
64 × 64 texture of 1.6 KB); change it, or point the effects' Billboard
blocks at your own texture, like any copy of the kit. Every fluid plays
the same three; a fluid cannot turn one off or name another effect yet. A
project without the kit draws none. Ripples from
walkers and swimmers moving through the water are drawn by the surface
itself, round the camera ([Quality tiers](fluids.md#quality-tiers)).

## Your own fluid look: a graph

A liquid material may draw its surface with a material graph in place of
the built-in look. The graph's **Fluid** node (`fluid`,
[Material graph](../../reference/graph-material.md#node-material--fluid))
reads, on the fluid's surface: `flowDirection` (world x, z) and
`flowSpeed` (m/s), `depth` (metres to the bed), `shoreDistance`, `foam`
(0 to 1), `rippleHeight` and `rippleNormal`, `waveHeight` and `waveNormal`,
and `below` (1 seen from under the surface). On any other draw every output
reads 0. The waves still move the surface's vertices whatever the graph
draws (its own vertex offset is not applied on a fluid).

To use one: make a graph material, then on the liquid's
[Fluid card](fluids.md#the-fluid-card) pick it as **the look's graph** (its
graph and exposed parameters are copied into the liquid); **the built-in
fluid look** takes them out again.

### A lava example

A crust that cracks open where the lava runs:

1. **Fluid** → `flowDirection` × `flowSpeed` × **Time** gives how far the
   surface has moved; subtract it from **Position**'s x and z (a
   **Swizzle** `xz`), so the pattern travels with the flow.
2. **Noise** (Voronoi, scale 0.5) on that point gives cells; a
   **Smoothstep** of its distance output marks the cracks between them.
3. **Smoothstep** of `flowSpeed` from 0.05 to 0.4 m/s: still lava crusts
   over, running lava stays open. Multiply the cracks by one minus it and
   take the larger with it (**Maximum**): the share that glows.
4. **Colour ramp** from a dark crust (`#2a1208`) to orange (`#ff8a20`) by
   that share into the **PBR output**'s base colour; the same share × an
   orange into its emissive; roughness 0.8.

The light lava casts on its surroundings is the material's own glow (its
`emissive` and strength, with the block's `look.glow` on), not the graph's
emissive output: keep the Lava preset's glow on the material.

Next: [Fog](fog.md).
