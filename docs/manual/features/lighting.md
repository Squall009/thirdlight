# Lighting

How to light and bake a scene step by step: [the lighting guide](../guides/lighting.md). Quality levels, ambient occlusion and render scale are described with the other render settings in [Testing, debugging and quality settings](debugging.md#ambient-occlusion-render-scale-and-dynamic-resolution).

## How lighting works

One system lights every static model: the **surface cache**. It holds the
diffuse light falling on static models, a texel about every 10 cm near the camera and coarser
farther away. Everything else reads from it: the surfaces themselves, the
light probes (bounced light), and the reflections. The cache is computed
only where something changed, so a still scene costs almost nothing once
its light has settled. The same system, run until it settles and saved, is
the bake: there is one baker, not two. A voxel world is lit by its own
**voxel light volume** on WebGPU ([Light in a voxel
world](voxel/world.md#light-in-a-voxel-world)); this page is about the
surface cache, the probes and the lights every scene shares.

**What is cached, what is per pixel.**

| Light | Where it is computed | Notes |
|---|---|---|
| Direct diffuse light of point, spot and area lights and static glowing boxes, with soft traced shadows | Surface cache texels | Every light in the scene counts |
| The sun's diffuse light on static surfaces | Per pixel, with its shadow map (the cached static map with moving casters on top, drawn each frame where the view reads it) | Sharper than a cache texel; the cache keeps how much of the sun reaches a texel, for the probes and reflections |
| Bounced light | Probes, updated by rays that read the cache where they hit | Static surfaces, moving objects, foliage and ground cover all read the probes |
| Contact shadows | Per pixel, screen space | The sun's fine detail its map misses |
| Highlights (specular) | Per pixel, through the light clusters | Point and spot lights as three draws them; area lights with three's rectangle-light maths; each scaled by the cache's shadowing |
| Reflections | Per pixel: screen-space rays, then rays traced through the static world reading the cache | Glossy surfaces only; rough ones keep the environment and probes |

**Who reads what.**

| Surface | Diffuse light | Bounce |
|---|---|---|
| Static models with a second UV set (UV1) | The cache at their UV1 | Probes |
| Static models without UV1 | The cache at surfels spread over them at import (no unwrap needed; the light steps at the surfel spacing) | Probes |
| Static boxes, moving objects, skinned characters, foliage, ground cover, particles | Per-pixel sun, point, spot and area lights and effects' lights (through the light clusters) | Probes |

A surface with no cache texel under it yet (not resident) is lit per pixel until it has one. Moving objects **receive**
all of this but do not **block or bounce** it: they cast the sun's and
local lights' per-pixel shadows, not the cache's, and a character in a
doorway darkens nothing in the bounced light.

**Light kinds.** Directional (the sun), point, spot and `area` (rect or
line, [Area lights](#area-lights)) lights light the cache; the sky's light
and `baked` or `mixed` ambient and hemisphere lights are held in the probes,
`realtime` ones are added on top (see [Probes](#probes)); a static box
that glows lights the cache as rectangle lights ([Emissive
light](#emissive-light)). Each light's `mode` (`realtime`, `baked`, `mixed`)
decides only what a bake saves; live, every light lights the cache.

**Live or saved.** Which one a device draws is its quality level's
[lighting tier](debugging.md#lighting-tiers):

- **Low** (WebGL 2 always; WebGPU on Intel's integrated graphics; any device
  on a level whose `surfaceLightMs` is 0): the saved bake — cache pages and probes — plus the sun's shadow map and
  the per-pixel lights. Nothing is lit live; a scene without a bake has its
  per-pixel lights and the sky's, ambient and hemisphere light only (no
  bounce).
- **Medium** (WebGPU, an Apple or AMD integrated GPU, the engine's default): the cache and
  the probes are lit live within 1.5 ms of GPU a frame, contact shadows,
  reflections, temporal upscaling from a 0.667 render scale (where the
  project sets no render scale of its own).
- **High** (WebGPU, discrete GPU): medium with 3 ms, twice the rays a texel,
  the finest texels twice as far out, more reflection rays, a 128 MiB cache.

A WebGPU device at medium or high starts from the scene's bake where it has
one and lights live from there: only what the bake lacks is lit again.

**Updates follow changes.** A light switched, dimmed, recoloured (2 % or
more) or moved (1 cm or more), the sun or time of day turning half a degree,
a static object moved, added or removed: each marks the cache units and probes it touches
stale. A sun that only changes its colour or intensity shows on every surface
in the next frame, and only the probes are lit again (a `baked` sun is held
in the cache whole, as other lights are). An object that has just joined can
be drawn up to a second before the light round it counts it. The level's GPU time a frame re-lights stale work nearest the camera
first (work that waits long moves up). Measured on the Iris Xe at the
medium tier (before the old level systems were retired): a lamp switched in
a closed room re-lit the room's texels in about 270 ms and its probes with
it in about 450 ms; a sun step re-lit the whole village perf class's
surfaces in about 2.5 s and its probes in about 16 s. A large change (a sun
sweep) shows the light catching up over frames.

**Memory.** The cache's size is the quality level's `surfaceCacheMiB`
(32 / 64 / 128 MiB by tier): a budget, never a count of surfaces or lights.
Tiles stay resident round the camera at texel sizes from 10 cm (to 12 m;
24 m on high) to 3.2 m, coarser with distance; when the budget is full the
farthest tiles take coarser texels, then are let go.

**What it traces.** Shadow and bounce rays go through the static scene as
the engine knows it: static models as distance-field bricks made at import (cached with the model and shipped in
the export for models placed static). Static boxes, moving objects, foliage
and ground cover are not traced.

## Emissive light

What glows into the cache today, and what does not:

- **Static glowing boxes** — a box with **Static** ticked and a `surface`
  whose `emissive` colour and `emissiveIntensity` are above 0 lights the
  cache: each of its faces is a one-sided rectangle light as bright as the
  box glows (radiance × the face's area), with soft traced shadows; faces
  under 5 % of its largest face (a sign's edges) are left out. Its light
  bounces through the probes like any other. It gives no per-pixel
  highlight (a polished floor shows it through the reflections). Its
  surface's **Glow mode** (`emissiveMode`) is its light mode, as a light's
  `mode`: `baked` by default (a bake saves its direct light and bounce, so
  WebGL 2 and the low tier draw its pool), `mixed` (only its bounce is
  saved: on WebGL 2 and the low tier it lights only through the probes, as
  it has no per-pixel light) or `realtime` (nothing saved: there it lights
  nothing around it).
- **Everything else that glows** — a model whose material is emissive, a
  graph material's emission: they draw their glow on their own
  pixels (and bloom takes it) but light nothing around them, neither in the
  cache nor through the probes. A neon sign that should light the street
  needs a static glowing box behind it or an area light in front of it.

Emissive surfaces do show in reflections where the screen shows them (the
screen-space rays take the frame's own colour).

## Baked lighting

The lighting a scene saves is the live lighting itself (see [the surface
cache's live light](#the-surface-caches-live-light)), run until it settles:
**Bake lighting** in the Lighting window (Window → Lighting, floating over
the Scene view; it names the scene it edits and its picker makes another
scene active), or `tl_bake_lighting {sceneId}` from an agent (the backend
asks the editor — the connected browser, else a headless one — to run the
same bake; the editor's changes go through the commands). It runs on the
Scene view's renderer and needs **WebGPU**; on WebGL 2 the button is off and
the window says so.

This is the only baker. The earlier ones — the browser lightmap bake
(*Bake preview*, *Bake final*), the probe-grid bake and the Blender (Cycles)
final bake with its backend service and `THIRDLIGHT_BAKE_*` settings — are
gone; what they baked still draws (below).

- **What is saved** — the static surfaces' light (static models: the Scene view reads each static model's
  distance-field file from the backend, which makes it first for a model
  imported before such files existed; a model with nothing to make one of
  keeps its per-pixel lights and the probes)
  and the probes (the bricks). The lights' modes decide what: a `baked` light's direct
  light and its bounce, a `mixed` light's bounce (its direct light stays per
  pixel, with its shadows), a `realtime` light nothing. The bake first lets
  the baked and mixed lights light the cache, then starts the probes over
  from it (none of the light they held live before is kept) until both
  settle, then holds the probes and lets only the baked lights' direct light
  settle in the cache. Static boxes are not saved (they never read
  the cache, live or saved). With
  several scenes open, all are lit together (each lights and shades the
  others) but only the baked scene is saved: its surfaces at the level
  that fits them, the probes over them and its own lights.
- **How fine** — every tile at one level, the finest whose pages fit
  32 MiB together (`SAVED_SURFACE_CACHE_MIB`,
  the low lighting tier's whole cache budget): 10 cm texels for a small
  scene, coarser for a large one, so a low-tier device holds a scene's
  saved light whole.
- **Files** — the saved file (the cache's tiles and pages as RGBA half
  floats, the probes' tiles as the probe lighting holds them) travels as
  texture assets named `lighting <scene>` (16-bit PNGs used as byte
  containers, up to 4,096 rows of 8 KiB each; a large scene takes several).
  Each bake publishes new assets; the previous bake's are deleted only once
  the new record is taken, so a bake that fails or is refused leaves the
  previous one whole, and undo (the deletes, then the record) brings it back
  with its own files. The scene's bake records them
  (`lighting[sceneId].surface`: `files`, `level`, `tiles`, `pages`,
  `probes`, `bytes`, `millis` — the run's time — and the hashes).
- **Who draws it** — WebGL 2, a quality level without a live budget
  (`surfaceLightMs` 0: the low [lighting tier](debugging.md#lighting-tiers)) and a live light still starting
  draw the saved light: each tile where the bake put it (a tile whose
  geometry changed since keeps its per-pixel lights), read by the same
  lookup and material variants as the live light, its light added to the
  per-pixel lights of mixed and realtime lights; the saved probes go to the
  probe lighting as live ones do. WebGPU at medium and high lights live (it
  draws the saved light until its live light starts), and the live light
  starts from the bake: tiles at the bake's level and probes take their
  saved light, and only what the bake lacks is lit again — the direct light
  of mixed and realtime lights, the bounce of realtime lights, and lights
  changed since the bake (the bake records its lights). A tile whose
  geometry changed since, one added since and one gone since (where the bake
  saved it) are marked as an edit is: the light round them is lit again,
  the rest keeps the bake. Baked lights are not drawn per pixel while a bake is used.
- **What stops light** — static models (their distance fields); static
  boxes and moving objects do not.
- **The Scene view as Play** — both draw through the same adapter: the same
  quality level decides saved or live, the same lookup and the same probe
  lighting. The editor keeps drawing while the live light settles.

A bake whose static objects, baked or mixed
lights or the sky's turn changed since is shown as stale; it is still drawn
until it is baked again or cleared (Clear bake). A bake made by the earlier
bakers (lightmaps and probe grids, before "Bake lighting") keeps drawing as
it did — lightmaps on the objects they were baked for, probe tiles streamed
round the camera — and the window shows it as stale until the scene is
baked again. A scene with a bake cannot be deleted until the bake is
cleared. MCP clears a bake with `setLighting {sceneId, lighting: null}`.

Measured on this host (Iris Xe, WebGPU, 1920 × 1080; the run to settled,
then saving): the village perf class 2.4 s (16 tiles at 10 cm, 10,240
probes, 195 KB of files), the landscape class 17.6 s (49 tiles at 20 cm,
30,016 probes, 394 KB), the interior class 12.8 s (13 tiles, 9,984 probes,
244 KB), the look-reference scenes 3.3–4.9 s (41–258 KB). On WebGL 2 the
saved light costs the main thread about 0.3–2 ms a frame (most of it with
many saved probes).

### The far light of voxel worlds

What a voxel world draws past its near field takes the sun's shadow from a
marched field and a flat fill in place of the sky's and the ground's light.
**Bake far light** (the Lighting window, for a scene with a voxel world)
replaces both with traced light: how much of the sun each spot sees, and the
light that reaches it from the sky, from sunlit ground and walls, and from
glowing materials. It is baked **once a look**: the scene's own, and one for
each environment preset, so a game with fixed times of day has the right
light at each of them. An agent runs the same with
`tl_bake_lighting {sceneId, far: true}`.

- **Where it is drawn.** In the far view of voxel worlds, at every quality
  level, in the Scene view, in Play and in exports, on WebGPU. It costs a
  pixel two texture reads and saves it the sun's march. WebGL 2 and the
  far view drawn as meshes keep the light they had.
- **When it is drawn.** While its look is shown whole and the sun stands
  within 3° of where the bake had it. A blend from one preset to another is
  lit as without a bake while it runs, and the baked light fades in once the
  look has arrived. A script's change of the picture or the air over a preset
  (a player's brightness, the fog) leaves the bake fitting; a change of its
  sky or lights does not. A sun that turns all day finds no bake.
- **What stays live.** The sun itself, every lamp's own light, fog and
  water, and the near field unless its light is baked too (below).
  Lamps set to **baked** or **mixed** add their bounced light to the bake;
  lamps left **realtime** add nothing to it, since a script may switch them.
  Models placed in the scene cast nothing into the bake.
- **When to bake again.** After changing the sun, the sky, a preset's lights
  or voxel materials' colours, and after larger edits of the ground. The
  parts of the far view an edit changed are drawn without the bake until
  then, so a stale shadow never stays on ground that is gone; ground beside
  the edit keeps the light it had. The window names the looks with no bake
  and the worlds edited since.
- **How it runs.** The Scene view shows each look for a few seconds and
  tells the backend what lights it; the backend traces it in the background,
  on the processor (all threads but one, at most 12, about 200 MB each), so
  it needs no graphics card, and the editor stays usable. It is kept with
  the far cache, not in the project's history: no undo step, and never in
  git. **Clear far light** removes the scene's bakes.

Measured on a city of 700 m by 700 m with buildings to 60 m: four looks,
two of them lit the same, took 4 minutes on four processor cores and 11.4 MB
(3.6 to 4.5 MB a look). Both grow with the ground covered: a town of 2 km by
2 km is about eight times that.

### The near light of voxel worlds

Near the camera the light volume traces the bounced light as the game runs:
it takes seconds to settle after a start, and time of the graphics card
whenever the camera comes to new ground. Tick **Near light too** beside
**Bake far light** (an agent: `tl_bake_lighting {sceneId, far: true, near:
true}`) and the same bake holds that light for every surface of the world,
rooms included, a value each half metre of wall, floor and ceiling. The
volume then starts from it: the light is right in the first picture, and
only what changed since is traced.

- **Where it is drawn.** At every quality level that has the light volume
  (medium and high, or a level whose `voxelLight` is `volume`). A level's
  `voxelBakedLight` chooses how much of a bake it draws: `near` (all of it,
  the default), `far` or `off`.
- **What is traced all the same**, starting from the baked light: 16 to 32 m
  round everything the game or an edit changed (a wall blown up, a tree
  felled), and wherever a lamp that shines otherwise than in the bake tells: a
  flashlight, a lamp shot out, one that flickers, every lamp left
  **realtime** (by day a lamp's bounce is lost in the daylight, and the
  baked light stays). Set lamps that never change to **mixed**: their bounce
  is baked too. Once such a lamp is off, or as it was, the baked light is
  taken again. Light in open air away from surfaces is always traced.
- **What stays live** as with the far light: the sun and its shadows, each
  lamp's own light, moving things.
- **What it costs.** Far more work and files than the far light: see below.
  Worlds stored in chunks of 16 cells have none.

As measured on a city of about 500 by 500 m, baked for three different times of
day with 4 processor cores: 22 minutes for the far and the near light
together (the far light alone takes a few), 12 MB of near light a time of
day, and about 6 MB of it held in memory while the game runs. The page reads
only the squares near the player and of the time of day it shows. A world of
2 by 2 km built that densely all over would take some 5 hours on such a
machine for three times of day, and up to 200 MB each; open land costs far
less than streets and rooms.

### Probes

**How the probes light the scene.** Every lit 3D object — models, boxes,
graph and kit materials, foliage and water, instance sets,
skinned characters, moving or not — takes its indirect light per pixel from
the probes around it, in place of the flat ambient light, wherever it is
inside a probe tile (a brick); outside every tile the flat
ambient light stays. What the probes replace: the sky's image-based diffuse
light and the ambient and hemisphere lights whose mode is `baked` or
`mixed` (the probes hold them); `realtime` ambient and hemisphere lights are
added on top, and direct light (sun, point, spot, effect lights) is
unchanged. The sky's reflections are darkened where the probes are darker
than the light they replace (a closed room does not mirror the sky).
Lightmapped surfaces of an earlier bake keep their lightmap and ignore the
probes.

- A pixel samples the probes half a spacing off its surface, but never
  across a wall: an inside wall, floor or object standing by a closed wall
  reads only the probes on its own side, so sunlight outside does not leak
  in. Moved probes count half, filled ones hardly at all.
- The probes hold first-order light (soft directional indirect light; four
  texture reads a pixel).
- Light layers: the probes light every layer (they are indirect light).
- A light with mode `baked` that a bake holds is off for moving objects
  too: they get its bounce from the probes, not its direct light; `mixed`
  lights stay per pixel for direct light and their bounce is in the probes.
- An earlier bake's probe tiles stream: only the tiles nearest the camera
  are loaded, as many as the probe memory budget holds (128 MB,
  `PROBE_RESIDENT_BYTES`); Play diagnostics `renderer.probes` report them.
  The saved probes of "Bake lighting" are all on the GPU while their scene
  is loaded (not streamed).
- `?probes=off` on a game page draws without probes (a diagnostic
  comparison, like `?shadowcache=off`).
- **View → Light probes** in the Scene view draws every probe as a small
  sphere lit by its own light (the live probes, else the saved ones);
  probes moved out of geometry have a yellow rim, filled ones a red rim.
- A **Probe volume** component (GameObject → Light → Probe volume) placed
  the earlier probe bake's probes; it is not read now (the live probes stand
  where the scene's geometry puts them).

## Light layers

Which lights light an object and whose shadows it casts (Godot's light cull
mask and shadow caster mask, Unity's rendering layers). There are 8 layers
(`LIGHT_LAYER_COUNT`, project-model `light-layers.ts`); every mask is a bit
mask, bit n = layer n + 1, 255 = every layer.

- **Objects** — a box, model or instance set has **Light
  layers** in the Inspector (`lightLayers`, 1–255; absent: every layer): the
  layers it is in. An object is in at least one layer.
- **Lights** — every light has a **Light mask** (`lightMask`, 0–255): it
  lights an object only when they share a layer; a directional, point,
  spot or area light also has a **Shadow caster mask** (`shadowCasterMask`, 0–255):
  only objects sharing a layer with it cast its shadow (the cached static map
  and the dynamic one alike). 0 lights nothing / takes no shadow.
- **Names** — Project Settings → **Light layers** names the 8 layers
  (`content.lightLayers`, `setLightLayers {layers}` from MCP); the names are
  only labels for the Inspector's checkboxes, the data holds the masks.
- **Scripts** — `ctx.entity(light).set('light', { lightMask, shadowCasterMask })`
  while the game runs (page, worker and replay alike).
- **Cost** — the defaults (every layer) cost nothing: such a light is an
  ordinary three.js light and the shaders are the same as without layers
  (village class: same 52 shader modules and 34 pipelines, frame time
  unchanged). A light with a narrower mask tests each drawn object's layers
  on the CPU and multiplies its colour by the result: one shader for every
  mask combination, so changing a mask builds nothing; a light turning from
  every layer to fewer (or back) rebuilds the lit shaders once, as adding a
  light does. Batching, static merging and instancing keep objects of
  different layers in different draws.
- A drawable a light leaves out skips the light's work altogether (a
  branch on the draw's own test), so layers make lit pixels cheaper, not
  dearer.

## Area lights

An area light (`light` with `type: "area"`) is a light with a size: a lit
ceiling panel, a window, a light strip down a hall. Its light and shadows
soften with its size, and close by it lights a surface from its whole face
rather than one point. Add one with **GameObject → Light → Area light** (a
1.2 × 0.6 m warm-white ceiling panel, 40 cd, reaching 10 m).

- **Fields** — `shape`: `rect` (absent) or `line`; `width` (metres, 0–50,
  absent 1): a rect's side along the object's local X, or a line's length;
  `height` (metres, 0–50, absent 0.5, rect only): its side along local Z;
  `twoSided` (absent false). Like point and spot lights it has `color`,
  `intensity` (candela along its facing axis, for the whole light: far away
  it lights like a point light of that intensity; 0–1000), `range` (0:
  unlimited), `castShadow` (absent **true**: soft shadows are what an area
  light is for), `mode` (realtime, baked, mixed), `lightMask` and
  `shadowCasterMask`.
- **Where it faces** — the object's transform places it: a rect lies in the
  object's local XZ plane, centred on it, a line runs along its local X, and
  it shines toward local −Y (both ways when two-sided). Unrotated, an area
  light is a ceiling panel shining down; rotate the object to aim it (it has
  no direction field). The Scene view draws its outline and a tick on the
  side it shines toward.
- **How it lights** — on static surfaces through the surface cache: on
  WebGPU at medium and high quality its light and soft shadows are traced
  into the cache of the static surfaces around it, and static models draw
  its diffuse light
  from there and only its highlight per pixel. Everything else — moving
  objects, static boxes, characters, foliage, and every surface on WebGL 2
  or where no cache texel is found — gets its light per pixel through the
  light clusters, on both renderers, with three.js's rectangle-light maths
  (standard, physical, graph and layered materials: diffuse and highlight;
  Lambert, Phong and custom-lit graphs: its diffuse light as its exact form
  factor toward its centre), its shadow (when it casts one, the default)
  five faces of the shadow atlas seen from its middle (six when two-sided). A line
  light is drawn as a 2 cm strip along it. Its light fades over its reach
  from its centre as the cache's does, so a moving object and the wall
  beside it get the same light. Every area light reaching a pixel is drawn
  (no count). A baked area light (once baked) is drawn from the saved light
  only. Bake lighting saves its light by its `mode`, as any light's.

## The surface cache's live light

On WebGPU at the medium and high [lighting tiers](debugging.md#lighting-tiers)
(`surfaceLightMs` above 0 in the quality level; high also casts twice the
rays a texel and keeps the finest texels twice as far out), the static surfaces' light is computed on the GPU into the
surface cache, a little each frame within the level's GPU time, and again
only where something changed:

- **What lights it** — the sun (soft shadows over its disc), point and spot
  lights, area lights (soft shadows over their shape) and static glowing
  boxes (a `surface` with an emissive colour: each face lights as a
  rectangle light as bright as the box glows). Every light in the scene
  counts, baked ones included.
- **Shadows** — traced through the static scene (static models). A light with **Cast shadows** off
  lights through everything. **Light mask** and **Shadow caster mask** work
  as they do per pixel: a light lights only surfaces sharing a layer with
  its mask, and only objects in its caster mask cast its shadow.
- **Bounced light** — live probes carry it: bricks of 4 × 4 × 4 probes placed
  by the geometry — 2 m apart where surfaces meet (a wall on a floor,
  steps, props, buildings), 6 m over flat ground, 18 m in the open above
  it, none far up in the sky. A probe that would stand inside geometry is
  left out (one just under the ground is moved up onto it). When the static
  scene changes (a static model moved) the probes are placed again within about a second, a little each
  frame, and the ones that kept their place keep their light; a new brick lights things once all its
  probes have light, and the wider brick around it does until then. Each stale probe casts rays that read the
  cache's light where they hit, the probes' own light there and the sky
  where they hit nothing, so bounces build up over a few updates. None is
  lit before the sky's own light is known, a few frames into a scene. The
  updates share the level's GPU time: a third of it while the surface light
  has stale work, all of it once that is done; an update that costs more
  (its least cost is its slowest rays, through models' distance fields)
  is followed by frames without one, so a scene of many models settles its
  probes more slowly (the village perf class: about 16 s after a sun step,
  its surface light in about 2.5 s). Every lit material — moving objects, foliage and ground cover
  too — reads them through the usual probe lighting, in place of baked
  probes while the light is live. A bounce takes the colour of the surface
  it leaves: the surfaces that read the cache write their own colour beside
  it (one frame in 30, at half the cache's resolution); where no material has drawn yet, it bounces as albedo 0.3.
  When colours change — the scene comes in, a model is moved, a material
  is edited — the colours
  are written on the next frame and the probes round the change update
  once more, so their bounce takes the new colours.
- **Leaks** — interiors of models keep the probes' walls: [Leaks
  through walls](#leaks-through-walls).
- **Light modes** — live, every light lights the cache whatever its mode.
  What "Bake lighting" saves follows the mode (see [Baked
  lighting](#baked-lighting)): a `baked` light's direct light and its
  bounce, a `mixed` light's bounce only, a `realtime` light nothing; a
  static glowing box's surface names its own (`emissiveMode`, absent
  `baked`).
- **What surfaces draw** — static models (in a built game and in the
  editor's Scene view, from their distance-field files) read their diffuse
  light from the cache: a model
  with a second UV set (UV1) at its UV1, filtered; any other at the surfel
  nearest the pixel (one value per surfel, so the light steps at the
  model's surfel spacing). A model placed whole with several top-level
  pieces reads each piece's own light. The cache gives the
  light of point, spot, area lights and glowing boxes with their soft
  traced shadows; the sun is still drawn per pixel with its shadow map
  (sharper than a cache texel), so the cache's share of it is left out; the
  probes give the bounce; point, spot and area lights drawn per pixel keep
  only their highlights there (see Area lights), and effects' lights (which
  the cache does not hold) light it whole. Highlights are
  shadowed by the cache: each is scaled by the share of those lights' light
  the cache's texel sees (its traced, soft-shadowed light over the light the
  same lights would give the pixel unshadowed), so a lamp's highlight fades
  in its shadow. It is one share for all of them: a pixel in one lamp's
  shadow and another's light takes the mix. A pixel with no cache texel under it (its surface not
  resident yet) is lit per pixel as before. A
  surface that has a baked lightmap keeps drawing it until the scene is
  baked again. Static boxes, moving objects, foliage and ground cover are
  lit as before (probes and per-pixel lights). Add
  `?surfaceRead=0` to a game page's address to light the cache without any
  surface reading it (to compare), or name the kinds that read it,
  `?surfaceRead=model`.
- **What it is not** — WebGL 2 and the low tier compute nothing live
  (they draw the saved light, [Baked lighting](#baked-lighting)). The rest
  is in [What the lighting does not cover](#what-the-lighting-does-not-cover).
- **Looking at it** — add `?surfaceCacheView=1` to a game page's address to
  draw every lit cache texel as a small square on its surface, shaded as a
  mid-grey surface would be by its light and its probes' bounce;
  `?probesView=1` draws the live probes, each a small sphere lit by its own
  light. The editor's Scene view has the same views in its **View** menu
  (see [In the Scene view](#in-the-scene-view)).

### In the Scene view

The Scene view draws the same lighting Play does, through the same path:
on WebGPU at a level with live-light time the light runs live (static
models included), elsewhere it draws the saved light. The toolbar's
**light: game** shows the scene's own lights (it switches to them once the
scene has a light; **light: editor** is a fixed rig).

**View** menu (each switch on or off; view only, nothing is saved):

- **Cache texels** — every lit cache texel as a small square on its
  surface (`?surfaceCacheView=1`).
- **Light probes** — every probe as a small sphere lit by its own light
  (`?probesView=1`; the saved probes where the light is not live).
- **Stale pages** — an orange box round each unit of the cache still to be
  lit (none once the light has settled).
- **Light clusters** — a heat map of the local-light lists: the view is
  cut into 16 tiles across (rows to match the aspect) and 24 depth slices,
  each listing the point, spot and area lights that can reach it. Every lit
  pixel shows how many lights its cell lists, from blue (one) through green
  and yellow to red (64 or more), black where none; dimmer where the listed
  lights do not actually reach the pixel. Sky, unlit and emissive surfaces
  draw as usual; objects set to take no local light draw black
  (`?clusterView=1`).
  Diagnostics `renderer.clusters` give the lists' counts and costs, and
  `atlas` the shadow atlas's: its side, the shadowed lights, those in view
  with a tile, those waiting for one and those out of view whose tiles are
  kept (`unseen`), views and texels drawn the last frame, the share of the
  atlas in tiles, the frames the longest-waiting lamp waited for its turn
  (`longestWait`) and its memory (MiB); `cookies` the point and spot lights
  projecting a cookie and `cookiesDropped` those past the cookie atlas.
- **Lighting pass times** — an overlay in the view's corner: the level and
  tier drawn, live or saved (and why), the cache's re-lighting GPU time a
  frame against its budget and the stale pages, the probes' update time and
  stale probes, the reflections' traced rays and their time, whether TAAU
  draws (the Scene view draws SMAA in its place), and whether the light has
  settled. A time reads "—" until the GPU has measured one.

**Lighting window** (Window → Lighting), above the bake:

- **Preview level** — the quality level the Scene view draws at, with its
  lighting tier; *As Play* is the project's starting level, else this
  device's (view only).
- **Live lighting** — off draws the saved light only, as WebGL 2 and the
  low tier do (view only).
- The previewed level's **Surface cache (MiB)**, **Live light (ms a
  frame)**, **Contact shadows** and **Reflections** — the project's quality
  level settings (empty or *Tier*: the tier's value). An edit is
  `setEnvironment` on the project's quality levels, the command Project
  Settings → Quality and MCP send; with the engine's levels it saves a copy
  of them first, and an edit that takes the copy back to the engine's
  removes it again.

## Leaks through walls

Light must not leak through a closed wall. The probes record how far each
one sees along its axes (`edgeWalls`), and a pixel samples the probes on its
own side of a wall only: an inside wall, floor or object by a closed wall
does not read the sunlit probes outside. The cache's direct light needs
nothing extra: its shadow rays meet the models' distance fields. A voxel
world's interiors are held by the voxel light volume's own walk ([Light in
a voxel world](voxel/world.md#light-in-a-voxel-world)).

## Local light shadows (shadow rules)

Interiors are lit by many small lamps, and a lamp's shadow is the dearest
thing it does (a point light's is six views of the scene, a spot's one).
The engine follows these rules, and games should too:

- **No shadow by default.** A light casts only when its `castShadow` says
  so.
- **A budget of shadowed lamps per view.** Shadowed point, spot and area
  lights share the quality level's shadow atlas (`shadowAtlas`, a memory
  budget): the lamps largest on screen (their reach over their distance),
  in view, get the larger tiles, and a lamp the atlas has no room for lights
  unshadowed. A spot takes one tile (128–1,024 texels); a point light six
  faces (64–512 each, ranked at half weight); an area light five (six when
  two-sided). Prefer spots where a shadow matters.
- **Fade with distance.** Atlas shadows fade out between 30 and 40 m
  (`LOCAL_SHADOW_DISTANCE`), and in or out over a quarter second when a
  lamp gains or loses its tiles, so nothing pops.
- **Cached tiles.** A lamp's tiles are drawn when it gets them and when it
  moves, and one view of it alone when something moves in that view, has just
  left it, or a static caster changed there; a lamp in a still room draws its
  tiles once. A figure that only stands counts as still until a joint has gone
  5 mm, and a view is drawn again once what moves in it can have gone as far
  as one texel of its tile, seen from the lamp: a runner is that far in every
  frame, a banner in a light wind every few. A static caster that changes shows
  at once; those that follow in the same view, as when a voxel wall is shot
  at, are gathered for a second. A lamp out of view, switched off or in a room that is not seen keeps
  its tiles until another lamp needs their room, so looking away and back draws
  nothing again. The sun's shadow keeps its cached static map and dynamic map;
  held instance sets that do not move are static casters of the cached map,
  with every one in its reach drawn into it whether the view shows it or not.
- **A budget of views per frame.** Each view of a lamp is a pass of its own
  over what casts near it, so a frame draws 2 at low, 3 at medium and 4 at
  high (by the atlas's side); one whose standing casters are drawn too, not
  only what moves, counts as three. The views that have looked the most wrong
  for the longest go first (how far what moves in them went, by how large the
  lamp is on screen): with many people walking by many lamps the shadows under
  the smaller ones follow some frames behind. A lamp that moves has its views
  drawn together and keeps its last shadow until then: a lamp that is
  carried about costs all its views each time, so keep those few.
- Diagnostics: `renderer.clusters.atlas` {side, lights, tiled, waiting,
  unseen, drawn, drawnTexels, used, longestWait, mib}.

## Contact shadows

Screen-space contact shadows add the sun's shadow detail its shadow map is
too coarse for: where a small thing meets the ground, a crease, a seam
between a wall and the floor where the map lets light through. After the
scene is drawn each pixel looks 0.3 m toward the sun through the frame's
depth (6 steps, at half the render scale); a step behind something there
darkens the sun's light at that pixel on the next frame (moving objects' contact shadows lag a frame,
as ambient occlusion does). They fade out from 25 to 40 m away, where the
map's own texels are as fine. Only the sun's direct light darkens; lamps,
sky and bounce do not.

- **Setting** — the quality level's `contactShadows` (absent: its lighting
  tier's — low none, medium and high on). They are drawn
  with the look's post effects: a look with any post effect or
  anti-aliasing has them, a look with none has none (a render scale,
  occlusion culling or MSAA off change nothing). Perspective cameras only; a
  logarithmic depth buffer has none.
- **What casts them** — everything in the depth buffer, an object whose own
  **Cast shadows** is off included (the depth holds no caster flags);
  transparent surfaces receive none.
- **When they cost nothing** — while no sun shines with its shadows on (a
  night without a moon, a scene of lamps) they are not computed.
- **Both renderers** — WebGPU and WebGL 2 alike. Add `?contactShadows=0` to
  a game page's address to draw none at any level (to compare).

## Reflections

Glossy surfaces (a standard or graph material's roughness up to 0.5)
reflect what is around them, on WebGPU.

- **On screen** — each glossy pixel, at half the render scale, casts one
  ray turned at random within its roughness and marches it through the
  frame's depth; where it meets something the picture shows, the reflection
  is that point's own lit colour (emissive surfaces included).
- **Off screen** — where the screen has no answer (the ray left it or went
  behind something), one pixel in every few casts its ray through the static
  world instead and reads the surface cache where it hits: the direct light
  of every light the cache holds, its soft shadows and the probes' bounce,
  times the surface's colour. So a polished floor shows the lit ceiling
  above the camera. How many rays depends on the GPU time they cost: the
  quality's budget (medium 0.5 ms, high 1 ms) sets one ray per 2 × 2 to
  16 × 16 pixels. Rays that meet nothing within 32 m fall back to the
  environment.
- **Blending** — each frame's rays are blended into the last frames'
  (reprojected with the camera), which turns a glossy surface's scattered
  rays into its blur; while the view stands still the rays stop turning, so
  a still view settles. From roughness 0.35 to 0.5 the reflection fades into
  the environment's light (as the probes darken it indoors); rougher
  surfaces only have that. Fresnel, metalness and ambient occlusion apply as
  to any reflection.
- **Setting** — the quality level's `reflections`: `off`, `medium` or
  `high` (absent: its lighting tier's — low off, medium medium, high high;
  high marches more steps and casts more traced rays). As
  contact shadows, they are drawn with the look's post effects; a look with
  none has none. Perspective cameras only.
- **When it costs nothing** — once nothing as smooth as roughness 0.5 has
  been in view for 120 frames (two seconds at 60 a second) none of this
  runs. A small look at the drawn picture, one pixel of every 16 × 16, goes
  on asking for a glossy one, and the reflections are back a few frames
  after the first is met.
- **What it is not** — WebGL 2 keeps the environment and probes (no
  reflections). The traced rays see only what the surface cache holds:
  static models; glowing boxes,
  moving objects and foliage show only where the screen shows them. Mirror-
  sharp reflections of things off screen are out of scope.
- **Comparing** — add `?reflections=0` to a game page's address to draw none,
  `?reflections=screen` for screen-space rays only, `?reflections=always` to
  run them with nothing glossy in view too, `?reflections=view` to draw the
  reflections alone (`renderer.environment.reflections.resting` in the
  diagnostics says whether they run).

## Local lights per object

Whether point, spot and effect lights reach an object. The sun, ambient
light and probes reach every object.

- **Objects** — a box, model or instance set has **Local lights** in the
  Inspector (`localLights`): **Per pixel** (highlights and shadows) or
  **None** (no local light at all: a far backdrop, a sky dome, a look lit by
  the sun and sky alone). "—" (absent) follows the material, else per pixel.
- **Materials** — standard, foliage and kit materials have a **Local lights**
  parameter (`object` follows the object), graph materials a **Local lights**
  field on their PBR and Custom-lit outputs. An object's own mode wins.
- The surface cache and the probes ignore every object's and material's
  mode: a lamp's bounce off a surface set to **None** still reaches the
  probes.
- **Cost** — none unless used: the default draws the same shaders as without
  it. **None** adds one program per material it is used with (light layers
  add none on top).
- **No per-vertex lights.** Shading local lights at the vertices was measured
  no cheaper than per pixel (Iris Xe, 1080p, scene pass: the village perf
  class 2.718 vs 2.705 ms, with 12 lamps over its scatter 6.88 vs 6.78 ms)
  while it cost shader variants, so the engine does not offer it. A project that stored `localLights:
  "vertex"` (or a light's or a *Lights* block's `importance`) opens with
  them per pixel and one Problems line counting them.

## What the lighting does not cover

The design's limits, and what is not built yet:

- **Moving objects add nothing to the light.** They receive the cache's
  bounce through the probes and the per-pixel lights, and cast per-pixel
  shadows, but they do not block or bounce the cached light: a crate pushed
  in front of a lamp shades nothing in the cache, a red car lends no red to
  the wall beside it.
- **Lights on what does not read the cache.** Moving objects, static boxes,
  foliage, ground cover and surfaces with an earlier bake's lightmap get
  point, spot and area lights per pixel (every one, through the light
  clusters) and glowing boxes only as bounce through the probes.
- **Static boxes** neither stop the cache's light nor read it, and a bake
  does not save their light: a lamp behind a static box lights the wall
  behind it through the box. Use a model (or a voxel world) for walls that
  must stop light.
- **Emissive materials** light nothing but their own pixels; only static
  glowing boxes light the cache ([Emissive light](#emissive-light)).
- **What a bake leaves out.** Static boxes (they read no cache); an
  environment preset's `lightmap`
  multiplier does not reach the saved light (only an earlier bake's
  lightmaps); the saved probes are all on the GPU while their scene is
  loaded, not streamed; the **Probe volume** component is not read.
- **Reflections** are screen-space with a traced fallback that sees only
  what the cache holds (static models). Mirror-sharp reflections of things off screen are out of scope;
  WebGL 2 has no reflections.
- **Approximations you may see.** A large change shows the light catching
  up over frames; a probe keeps some (10–30 %) of the light it held before a
  change for a few updates; light can step in brightness where one cache
  chart meets the next; models without UV1 show their light in steps of
  their surfel spacing; models are traced through distance fields, coarser
  than their meshes; contact shadows
  are cast by everything in the depth, an object with **Cast shadows** off
  included; a pixel's highlights share one shadowing value for all its
  lights. A bright procedural sky can wash out the probes' bounce (open).
- **Cost on an integrated GPU.** Measured on the Iris Xe at medium, 1080p
  from 1280 × 720, at the 60 Hz cap: every perf class holds 60 frames a
  second (p95 16.7 ms, no missed frames), and WebGL 2 at low is no slower
  than before the surface cache. Reading the cache costs more than a
  lightmap lookup (+0.7–1.6 ms of scene pass); a light change on a scene of
  many models runs a little over its 1.5 ms while it re-lights; temporal
  upscaling takes about 1 ms. The high tier has not been measured on a
  discrete GPU.
- **Clustered lighting.** Point, spot, area and effect lights reach every
  pixel they light through per-cell light lists, however many there are, on
  both renderers (there is no count of local lights). A shadowed light's shadow is tiles of one shared shadow atlas:
  a spot one (128–1,024 texels), a point light six faces (64–512 each,
  ranked at half weight), an area light five (six when two-sided). The
  lamps largest on screen get the larger tiles, a lamp the atlas has no
  room for lights unshadowed, and a shadow fades in and out over a quarter
  second as lamps gain and lose tiles. The atlas's side is the quality
  level's `shadowAtlas` (texels; absent: the tier's, low 2,048, medium
  4,096, high 8,192: 16-bit depth and nothing else, 8, 32 and 128 MiB). A lamp's
  tiles are drawn when it gets them or moves, and a view of it when what
  moves in that view has gone a texel or has just left it, 2, 3 or 4 views a
  frame at most by the atlas's side (above 60 Hz as many a second, two a frame
  at least), the most wrong on screen first; a still lamp's
  tiles are drawn once. A light's cookie
  is a 256² tile of the cookie atlas, which is the area lights' tables
  texture grown to 2,048² half floats (32 MiB) while any light projects one:
  63 cookie images at once (lights sharing an image share its tile), the
  lights largest on screen first; past that a light draws no cookie. A
  GPU-compressed (KTX2) cookie is read back on the GPU first and shows a
  frame or two later. No light has a shadow map, cookie texture or program
  of its own: adding, moving or switching a light builds no shader.
- **What the light clusters cost.** The view is cut into 16 tiles across ×
  rows by the aspect × 24 depth slices; each frame the CPU lists, per cell,
  the lights whose reach touches it (point: a sphere, spot: its cone, area:
  the box in front of it), and each pixel loops over its cell's list only.
  The cost is the lights reaching a pixel, not the lights in the scene.
  Measured on the Iris Xe at 1080p and the 60 Hz cap (the many-lights perf
  class, `node tools/perf/run.mjs lights`: a floor point reached by about
  4, 18 and 70 lights): building and sending the lists takes about 0.2,
  0.45 and 1.3 ms of main thread a frame at 64, 256 and 1,000 lights; the
  scene pass about 2, 4 and 12 ms on WebGPU, where the earlier loop over
  every light took 6, 20 and about 99 ms. 64 and 256 lights hold 60 frames
  a second on both renderers; 1,000 with ~70 lights a pixel does not (about
  50 fps). The lists' index memory is capped at 16 MiB
  (`CLUSTER_INDEX_MIB`); past it the lowest-ranked lights leave the cells
  that did not fit (never the nearest), `renderer.clusters.overflow` counts
  them and the console warns once, naming the scenes.
