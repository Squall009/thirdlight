# Environment

How to set a scene's sky and fog step by step: [the environment guide](../guides/environment.md).

## Grading and fog volumes

In the Environment window, post-processing grading has **lift**
(raises the blacks, −0.5–0.5), **gamma** (mid-tones, 0.2–5; above 1
brightens) and **gain** (scales the whites, 0–4); the defaults (0, 1, 1)
leave the image unchanged. A **fog volume** (Inspector) has *thins with
height*: its density fades by e^(−k·height) above the box bottom (k per
metre, 0–10; 0 = even fog). It is lit as voxel fog is
([Fog](voxel/fog.md#how-fog-looks)): its colour by the sun where the sun
reaches its middle, by the sky's light and by the lamps that reach into
it (read at several points through the box, so a lamp inside glows round
its place and the box's faces do not show), so it is dark at night but
round a lamp. A script can change a fog volume's
**colour** and **density** while the game runs
(`ctx.entity(id).set('fogVolume', { color: '#ff4020', density: 0.6 })`,
or the graph's "Set component" node); the box's size and edges stay as
authored. The written values show from the next frame, are saved with the
game's other written fields and go back to the authored ones on a new run.

## Depth of field

**Depth of field** (Environment window, post-processing) blurs what is nearer
or farther than the focus, as a lens does: the more, the further off it is.

- **Focus distance** is what is sharp, in metres from the camera.
- **Focus on the camera's target** makes that the distance of what the live
  camera follows or looks at, wherever it goes. While the view blends from one
  camera to another, so does the focus. Where a camera has no target, the focus
  distance holds.
- By command ([`setEnvironment`](../reference/ops-detail-r-w.md#op-setEnvironment),
  `post.dof`) also `maxBlur`, how wide the blur may become (a share of the
  picture's width, 0.01), and `aperture`, how soon it does: it is full
  `maxBlur / aperture` metres off the focus (0.002: 5 m).

What is sharp keeps its edge, and none of its colours run into the blur behind
it. Something blurred close to the camera lies softly over what is behind it. A
sprite can be [**Always in focus**](sprites.md#in-and-out-of-focus).

The engine's low and medium levels leave depth of field out. A game that rests
on it gives its project [quality levels of its own](debugging.md#quality-levels)
and turns *Depth of field* on in them. What it takes there has not been measured
on a graphics card yet: compare the post stack's time with and without it
([Measure GPU](profiler.md)) on the slowest machine the game is for.

## Height fog

A scene's look (and an environment preset) can carry an exponential
**height fog** (`heightFog`; Environment window → *Height fog*; MCP
`setEnvironment {sceneId, environment: {heightFog}}`): fog of `density`
per metre at the world height `height`, thinning by e^(−`falloff`) per
metre above it and thickening below, from `start` metres away from the
camera on, in `color`; `inscatterColor` adds a glow towards the sun (the
key light's, else a physical sky's; `inscatterExponent` 1–64 narrows it).
It thickens with distance and lies in valleys, and it fogs the sky towards
the horizon too (a dome just inside the camera's far plane), so the far
edge of a level — terrain at its coarsest level, the end of the streaming
rings — fades into it: no separate vista ring is needed. With the classic
linear/exp2 fog also set, both draw (the classic first). Presets blend it
like the rest of the look (a look without one thins it). Absent: no height fog.

- Defaults of absent fields: `height` 0, `falloff` 0.05 (halves every
  14 m), `start` 0, `inscatterExponent` 8; a new height fog in the window
  starts at density 0.02, `#c8d2dc`. Ranges: density 0–1, height ±10,000 m,
  falloff 0–10, start 0–10,000 m.
- Set the camera's far plane (`camera_far_m`) to where the level should end:
  the sky takes the fog's colour at that distance.
- Fog is part of every shader that takes it. The kinds of fog the project's
  presets and the loaded scenes' looks have are built in from the first
  picture. One that comes while the game runs (with a scene loaded then, or a
  script's override) is built beside the frames, and rises over half a second
  once it is there; from then on it comes and goes with the look.
- Cost (this host's Iris Xe, 1080p, the landscape class with a valley haze
  and sun glow over its exp2 fog, WebGPU): the scene pass +0.3–0.45 ms GPU,
  +1 draw; the uncapped frame +0.4–0.6 ms on both renderers (about the added GPU
  time; not split further).

## Sky rotation

An image sky (`sky.mode` `texture`, an equirect or six cube faces) turns
about the vertical axis by `sky.rotation` (degrees, −360–360, absent 0;
counter-clockwise seen from above): the background and the sky's
image-based lighting and reflections turn together, on both renderers, in
the Scene view, Play and the export. A turn changes two rotation uniforms:
no image is reloaded and no lighting re-baked. Other sky modes ignore it
(the physical sky's sun already follows the key light). Set it in the
Environment window (*rotation (°)* under the panorama) or MCP `setEnvironment {sceneId, environment: {sky: {…,
rotation}}}`. Scripts turn a sky through environment presets: two presets
with the same image and different turns blend the turn the short way round
(`ctx.environment.set` / `blend`); there is no per-field sky setter.

## Clouds

The physical sky (`sky.mode` `procedural`) draws clouds with its own cloud
term (no extra pass): `cloudCoverage` (0–1, the share of the sky covered;
0 = clear; default 0.4) and `cloudDensity` (0–1, how solid they are;
default 0.4); absent fields draw the clouds three.js's sky draws (an
older project's physical sky keeps its clouds, which now drift). They **drift with
the scene's global wind**: along its direction at its gust speed (`speed`,
metres per second, see *Wind*) on a layer 1 km up; wind zones are local
ground wind and do not move them. `cloudTime` (seconds, 0–86,400, default
0) is how far they have drifted when the clock starts, so every run and
replay starts on the same sky; under a steady wind the sky at second *t* is
the same in every run. A wind change (`ctx.environment.setWind`, a preset
blend) carries the clouds on from where they are, never a jump. Set them in
the Environment window (*cloud cover*, *cloud density*, *cloud start* under
the physical sky) or MCP `setEnvironment {sceneId, environment: {sky: {…,
cloudCoverage, cloudDensity, cloudTime}}}`; scripts change them through
environment presets (`ctx.environment.set` / `blend` blend all three). Their
colour comes from the sky's sun and atmosphere, not a setting. The Scene
view draws on demand: its clouds move while something keeps it drawing
(animated materials such as foliage, Play), otherwise they catch up on the
next frame. Cost: on the meadow perf class, clouds at 0.6 cover added
about 0.55 ms of WebGPU GPU time to the physical sky.

**Align the sky's sun to the key light** (Environment window button) finds
the sun in the image — the centre of its brightest area: the pixels within
3/255 of the brightest one, gathered round the 10° cell holding most of
them, read at 512 × 256 (64 × 64 per cube face) — and sets the turn that
puts it at the azimuth the active scene's directional light comes from. It
matches the azimuth only (a turn cannot raise or lower a painted sun) and
says where it found the sun. Images in a compressed (KTX2) format cannot be
read for this; set the rotation by hand.

## Environment presets (runtime environment changes)

An **environment preset** is a named look a game switches or blends to at
run time — the same village by day and by night, a storm rolling in. A
preset is project content (`environment.presets`, at most 64) with any of:

- `sky` and `fog` — a whole sky / fog (the Environment window's shapes);
- `post` — post-processing merged per effect over the base (exposure, tone
  mapping, grading incl. lift/gamma/gain/tint, bloom, vignette, …);
- `lights` (at most 32 entries) — colour, intensity, direction (directional
  and spot) and ground colour (hemisphere) for the scene lights an entry
  names: by `entity` id, by `tag` name or by light `type` (e.g. every
  `ambient` or `hemisphere` light), every light when it names none; later
  entries win per field;
- `lightmap: { intensity?, tint? }` — a multiplier on baked lightmaps;
- `wetness` (0–1) — the scene's wetness under the preset (rain), blended
  linearly (a look without it is dry): materials with a **Scene wetness**
  node (the height-blended layers template) add it to their painted wetness.

A part a preset does not set is the **base look**'s: the active scene's look, and the lights as authored.

**Editor.** The Environment window's *Presets* section: type a name and
**capture current as preset** — the environment's sky, fog and post and
every scene light's colour, intensity and direction are stored (one
`setEnvironment`, undo/redo like any edit). **preview** shows a preset in the
Scene view (with game lighting); *blend from* / *blend to* and the **blend
preview** slider show a mix; **stop preview** goes back. Previewing stores
nothing. **delete** removes a preset. MCP: `setEnvironment` with
`environment.presets`.

**Scripts.** `ctx.environment`:

- `set(presetId, { blend?, easing?, override? })` — switch to a preset (`''`
  = the base look) over `blend` seconds (0–600; absent: at once), easing
  `linear` (default: a time-of-day fade progresses evenly), `easeIn`,
  `easeOut` or `easeInOut`; an interrupted blend continues from the look on
  screen. `override` changes fields of the preset for this change only
  (`{ fog: { color: '#ff0000' } }`: sky, fog, post and lightmap merge over
  the preset's, lights add entries). False (and a warning in the play log)
  for an unknown preset or a bad option.
- `blend(a, b, t)` — hold a mix of two presets (t 0–1), for a timeline or a
  script that drives t itself.
- `state()` → `{ target, progress, blending }`, `weight(presetId)`,
  `presets()`.
- `setWind({ … }, { blend?, easing? })` — change the scene's global wind:
  any of `direction`, `strength`, `gust`, `gustFrequency`, `turbulence`,
  `speed`, `scale`, `noise`, added to the last change's, over `blend`
  seconds. `setWind(null, { blend })` goes back to the scene's own wind.
  Wind zones keep laying their values over it. Simulation state: it
  replays, runs alike in the simulation worker and is saved.

Visual scripts have the same as *Set environment*, *Blend environments*,
*Environment state*, *Environment weight* and *Environment presets*
(category Environment). The blend is simulation state: it replays, runs the
same in the simulation worker and in exports, and is in the step digest once
a script used it (games that never do are unchanged). A project save
document includes it when the save schema lists the `environment` section.
`tl_game_observe` (and an export's `window.__thirdlightObserve()`) reports
`environment: { target, progress, weights }` once a script changed it.

**How it draws.** Numbers blend linearly, colours in linear light, light
directions are normalized, the sun's azimuth goes the short way round. The
renderer changes them in place every frame — sky colours and parameters,
fog colour and distances, exposure, grading, vignette, bloom, depth of field
and ambient occlusion are uniforms, so a blend compiles no new shaders.
Switching bloom, grading (with the vignette and the LUT), depth of field or
ambient occlusion on and off compiles none either once a look had them, and none
at all for what the project's look, its presets and the loaded scenes' looks
have: that is built with the first picture and draws nothing until a look asks
for it. A fog volume stays built in the same way once a scene had one. Another
tone-mapping mode or anti-aliasing and the first fog volume are another set of
passes: it is made ready beside the frames,
with the programs of everything in view where they differ, and takes over in one
frame. The first time that can be a few seconds after the look was asked for, and
the look before it is drawn until then; let the looks of one game share them.
Two presets with **different skies** (another mode, or
another sky image) **cross-fade**: one of them stays below, the others are drawn
over it as domes, each with its share as opacity; the image-based lighting is the
heavier sky's. A sky that is not ready yet (its image is loading, its program is
being built) leaves the one before it on the screen until it is. The light of a
sky is made a few draws a frame, over a quarter of a second to a second or two (a
large image's), and the scene is lit as it was meanwhile; the sky that gains in a fade
has its light made ahead. A sky that only changes its numbers has it made again
at most every 30th frame, and only once it has moved past a
threshold from the last one (a colour channel by more than
0.01, a procedural sky number by more than 1 %, the sun by more than 0.5°). All
of them go into one map, so the scene's environment texture stays the same
(but between images of different sizes). A blend that only changes fog, exposure, grading or
lights makes no light again. A script may give `blend(a, b, t)` a new t every step:
measured on the GPU host (Iris Xe), no step is dropped once loaded
(a measurement, not a check). Fog of different kinds converts (linear
↔ exp2 by density = 2 / far); a look without fog thins it. Tone mapping,
anti-aliasing, AO, depth of field and the LUT image cannot blend: the
heavier look's is used.

**Baked lighting.** A bake holds the light of the moment it was baked:
changing a baked light's colour in a preset does not change the baked
surfaces (a light a bake holds is not drawn per pixel at all). Give such
presets a `lightmap` multiplier — e.g. `{ intensity: 0.2, tint: '#8090ff' }`
for night — and an earlier bake's lightmapped surfaces darken and tint with
the blend; the saved lighting of "Bake lighting" does not take the
multiplier yet.

## Wind

One wind per scene: the scene's look holds the **global wind**
(Environment window → *Wind*; `setEnvironment {sceneId, environment: {wind}}`)
and **wind zones** change it locally. Foliage materials bend by it (every
foliage mesh: ground cover, large plants and instance copies, placed models),
a character's hair and cloak and [hanging cloth](animation.md#hanging-cloth)
blow with it, and a graph's *Wind* node reads the same field.

- `direction` [x, z], `strength` (base bend), `gust` (extra strength at the
  gust pattern's peaks), `turbulence` (small-scale variation).
- The **gust pattern** is a tiling texture read from above over the world
  and scrolled along the wind: `noise` (a texture asset, its red channel;
  absent: the engine's neutral noise, a 128² tiling value noise made in
  code with no look of its own), `scale` (metres it spans, default
  20), `speed` (metres per second it travels; absent: `gustFrequency` ×
  `scale`), and `octave` `{scale, speed}`: a finer second layer as shares of
  the first (default 0.27 and 1.6) so the pattern does not visibly repeat.
- A plant bends by the wind's strength where it stands × its vertex's bend
  weight (COLOR_0 R, squared) × its height above its root: tall grass bends
  further than short grass (0.12 m of lean per metre of height at strength
  1, so a 1 m plant moves as the old fixed sway did). A mesh without COLOR_0
  sways by its height share of its first metre. The material's `windBend`
  and `windFlutter` scale it, and its `windDistance` (m) keeps the wind's
  work near the camera ([the foliage policy](#foliage-best-practice-the-foliage-policy)).
- **Occlusion baked into a plant**: COLOR_0 is the wind, so a plant carries
  how much sky each vertex cannot see in trim data (`_TL_TRIM_DATA`, R: 0 open,
  1 hidden). The foliage material takes all of it from the ambient light and up
  to 0.7 of it from the sun and lamps. How strong it is, is set where the plant is
  made; a plant without it draws as before.
- The physical sky's clouds drift along the global wind at its `speed`
  (see *Clouds*).
- **In the editor** foliage holds still in the Scene view (the view draws
  only when something changes) until the toolbar's **wind** switch (*wind:
  off* / *wind: on*) turns the wind preview on: then it sways as in Play,
  zones included. Only that view; nothing is saved, and Play always moves.

**Wind zones.** Add a *Wind zone* (GameObject → Light → Wind zone, or the
`windZone` component on any object): a **box** (turns with the object about
up; a new one is 20 × 10 × 20 m) or a **sphere** (radius 10 m), read from
above (height is ignored). A new zone changes nothing until it sets a
value. Any of `direction`, `strength`, `gust`,
`turbulence`, `speed` and `scale` it sets replaces the wind around it; it
fades in over `blend` metres inside its edge (default 2 m, smoothstep;
nothing outside the shape, so the gizmo is its whole reach; the Scene view draws the shape
solid and where the blend ends dashed); where zones overlap, the higher
`priority` is laid on top (equal priorities by object id). Zones are
ordinary objects: move, hide or switch them off and the wind follows. There
is no limit on zones: the renderer bakes the zones round the camera into a
small map (256 m across, 4 m texels, so an edge is no sharper than 4 m),
made again only when a zone, the wind or the camera's 32 m square changes.
The noise texture and its second layer are the scene's only. Where a zone
changes the pattern's direction, speed or size, the pattern flows into the
zone's (two reads half of a 6 s period apart, as flow maps do); elsewhere
it scrolls exactly. Scripts change the global wind with
`ctx.environment.setWind` (see *Scripts* above); zones keep laying their
values over a script's wind.

**Costs** (the meadow perf class at the 60 Hz cap, Iris Xe, 1080p): wind
on foliage and a calm zone in view held the cap on both renderers (p95
16.8 ms, no missed frame); past the wind map, or with no zone near, shaders
read the global wind alone and skip the map.

### Foliage best practice (the foliage policy)

Foliage is most of a landscape's copies, and the shadow map is where it
costs most: every caster is drawn once more per shadow pass, and a swaying
one cannot live in the cached static map. The engine's defaults follow this
policy, and games should too:

- **No map shadows by default.** Instance sets cast nothing unless they say
  `castShadow`; grass and small plants never should. A voxel world's ground
  cover casts none ([Scatter](voxel/scatter.md)).
- **Wind only near.** A foliage material's `windDistance` (m; 40 m is the
  policy's near ring) moves vertices only that close to the camera; past it
  they skip the wind's work and stand still (it fades out over the last
  fifth). Absent or 0: everywhere. A plant's level of detail that is only
  ever drawn past that distance (and an impostor) is built without the wind
  at all, so a far forest costs no wind work. The shadow of an object that
  wears it is kept past that distance (from 46 m on) and not drawn anew in
  every frame, so a `windDistance` saves the most where plants stand about
  as objects.
- **Thin out with distance.** Ground cover thins to nothing at its reach on
  its own; keep large plants and rocks to what the view needs.

## Foliage gives way to interactors

Foliage materials give way to every object with an **interactor**
component, however many there are, and to the view's **subjects** (the
camera's target, or the objects a script names with
`ctx.camera.setSeeThrough({ subjects: [...] })`, whether see-through is on
or off) even without one. Each frame every such object is stamped into the
**interaction field**, a 64 m square round the camera (256 × 256 cells of
0.25 m): a soft footprint round its body, swept from where it stood a frame
ago, holding how hard it pressed, its velocity (m/s), its body's
feet-to-top span and which way what it pressed lies: on with an object that
moves and out to its side, straight away from one that stands. It keeps
lying that way while somebody stands on it, and the next one who comes
pushes it over again. What was pressed stands up again over the object's
recovery time; round one standing still the plants stay parted.
The field is visual only: scripts and the simulation never read it. Water's
ripples and interactive fog ([Walking through fog](voxel/fog.md#walking-through-fog))
read the same field. Curtains and other cloth that gives way
([Hanging cloth](animation.md#hanging-cloth)) are pushed by the same objects,
by their bodies themselves and not by the field: the `radius`, and how large a
`strength` above 0 is, make no difference to them.

A plant gives way a **stem** at a time. A stem leans one way, by what
presses at its foot, and turns about that foot by its bend weights
(COLOR_0 R; most of the bend lies near the ground), so it keeps its length
and what it carries (petals, a reed's head) keeps its shape. It lies nearly
flat at most, never past. The engine finds the stems in the model by itself,
so a whole patch of flowers in one mesh gives way flower by flower:

- A stem is what the triangles join above the root: above the vertices of
  bend weight 0, or in a mesh without weights from where it comes to the
  ground. Petals, leaves and heads that are parts or meshes of their own go
  with the stem they are nearest to, so let them touch it.
- A card of grass, or anything else with a wide foot, leans over along its
  whole foot; a card wider than 0.6 m gives way further where it is touched.
- A bush or a tree (it reaches more than 0.45 m out past its foot, or its
  model stands higher than 3 m) gives way only where it is touched, by up to
  0.3 m, and only as high as the body stands.
- A body lower than a stem bends it less (a ball half as high as a reed, a
  quarter as far), and one that passes over it (on a bridge) not at all.

How hard an object presses, and how readily a plant gives way:

- The `interactor` component (Inspector → *Add component* → *Interactor*)
  sets `radius` (metres; absent: the body's radius + 0.3 m), `strength`
  (0–4, default 1: a tip leans by about its own height at the body; 0
  presses nothing) and `recovery` (seconds, default 1). A subject without
  it uses these defaults. Projects that used the older `foliageBend`
  component open with it renamed (same fields).
- A script changes how hard an object presses while the game runs
  (`ctx.entity(id).set('interactor', { strength: 0.2 })`: a creature
  crouching, a vehicle's engine off); the field presses with it the frame
  after, a save keeps it and a new run puts the authored value back. Its
  `radius` and `recovery` stay as authored.
- A scatter or cover rule's `bendAway` (0–4, default 1; the rule card's
  *Gives way* slider) scales how readily its copies give way (0 for trees
  or rocks drawn with a foliage material).
- The field is a WebGPU compute pass. On WebGL 2 (the fallback) there is
  no field: stems lean only straight away from the view's subjects (at most
  the nearest four; an `interactor` component on one gives its radius,
  strength and recovery), with the same falloff, lean and recovery behind a
  moving subject; other objects with the component do not press there.
- `tl_diagnostics` `renderer.interaction` lists the objects pressing now
  (each with its ease in), the field's state (stamps, passes, centre,
  bytes) and `pageTime`: the field's stage on the page's thread as the
  frame profiler measured it over its last frames (gathering what presses,
  submitting the pass, and the ripples and fog presence that read it):
  `frames` it ran in, `meanMs` and `maxMs`. It is page time, not the
  GPU's; the GPU's share is measured with the particles' (*particles and
  the interaction field* in the GPU measurement). The frame profiler shows
  the same span as *interaction field* and the state in *Counters*.
- Cost: nothing until something presses (no texture on the GPU, no pass);
  then about 2 MiB of GPU memory, one compute pass a frame while anything in
  it still moves or stands up again (none while everything pressing stands
  still), a vertex-stage read (two texels a vertex) that skips vertices
  which cannot lean, and 16 bytes a vertex for a plant model's stems. On
  the meadow perf class at the low tier, drawn at 30 Hz: 0.03–0.14 ms of page
  time a frame, the pass 0.1 ms of GPU time with one mover and 0.8 ms with
  eight at the cap's ~520 MHz (about 0.3 ms at full clock), no missed frame.
