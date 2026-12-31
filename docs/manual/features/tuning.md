# Tuning values, limits and defaults

The values every limit and default has in this build are listed, generated from the engine's source, in [the limits reference](../reference/limits.md#limits-index); what they mean for a game is in [the limits guide](../guides/limits.md).

## Tuning values

Every gameplay value a designer tunes is data with an engine default; a
project that sets none plays exactly as one made before the value existed (recorded replays stay
valid). The values are in the component descriptor registry, so the generic
Inspector lists them in groups with units and tooltips; MCP sets them with
the same commands (`setComponent`, `setGameConfig`, `setSettings`; `null`
puts an optional value back to its default).

- **Player (`controller`)** — *Movement*: acceleration 40 m/s²,
  deceleration 60 m/s². *Jump*: coyote time 0.05 s, jump buffer 1/15 s
  (0.067), jump release 0.5 (the share of the upward speed kept when jump is
  released early; 1 = fixed jump height). *Collision*: ground snap 0.1 m,
  skin 0.01 m, autostep off (on: climbs steps up to its height, default
  0.25 m, without jumping). The steepest walkable slope, run speed, jump
  speed and gravity stay project settings (`max_slope_climb_deg` …).
- **Patrol** — for edge walkers the wall probe (0.05 m ahead) and ledge
  probe (0.4 m down from 0.1 m above its underside).
- **Mover** — max push 60 m/s: how hard it shoves a player out of its way
  (0.5 m per step at 120 Hz; a safety limit). The gap it keeps is the
  player's skin plus 1 mm.
- **Collectible without a size** — a 1 m area centred on the object.
- **Engine timing** — drop-through time 0.125 s (down + jump on a one-way
  platform), settle time 0.1 s (the world settles before the first frame).
- **Project settings (engine)** — fixed step 60 / 120 / 240 Hz (default
  120; times in seconds keep their length, a replay is recorded at one
  rate), sound voices 8 (at most 32), music fade 1 s, animation blend 0.2 s
  (the idle/run/airborne model animation; animator transitions have their
  own durations). These are stored only when set.

### Engine limits (constants)

These protect the runtime and are not tuning values. A project has **no count
limit on its assets or resources** (models, textures, audio, fonts,
prefabs, scripts, scenes, materials, animators, timelines, UI documents and
themes, dialogues and speakers, effects, graphs, script libraries,
environment presets, event sounds, voxel kits and scatters): each is its own
file, and only one file's size and the runtime's memory are bounded
(`tests/count-caps.test.ts` and `tests/integration/count-caps` guard it). Each
limit below is a per-file size, a per-object size or a runtime budget, with
its reason (the same line is next to its constant in the code):

| Limit | Value | Why |
|---|---|---|
| Content file | 1 MiB of canonical JSON per file: each resource record (material, dialogue, UI document, …, environment preset, prefab) and `content.json`'s project-wide settings | What one parse and one change carry; the number of files is not bounded |
| Asset file | A model file 1.3 GiB with its pictures inside (`MAX_CONVERTED_SOURCE_BYTES`: the geometry a model may have and sixteen 4096² pictures, however busy; a GLB whose textures are extracted, or an FBX), 512 MiB as the game loads it (`MAX_MODEL_BYTES`: all it may decode to); audio 32 MiB, of any length; fonts 4 MiB; images 65.3 MiB (`MAX_TEXTURE_SOURCE_BYTES`: a 4096² RGBA PNG stored uncompressed, so the largest texture imports however busy); the upload stage takes the largest (`MAX_IMPORT_BYTES`), four of them per project at once | One read and one inspection in the backend's memory |
| Disk | An import or upload is refused only when the disk the game folder is on would keep less than 64 MiB free; the message gives the free space | No project quota |
| Runtime content manifest | `manifest.json` of a Play build or an export (version 5): the build's identity, settings, start scenes and the catalog's location, about 2 KB at any project size. The catalog's files (`content/sha256/<digest>`: its root, each block — prefabs, materials, UI documents, dialogue, behaviors, … — in parts of about 1 MiB, the entry shards, each scene's dependency file) are 32 MiB each, the content file cap | One file of the build |
| Play build in memory | 32 MiB per file the build generates (the manifest's content files, scene files, compiled scripts); no cap on the whole build. The project's files (assets, instance buffers) are not held: Play serves them from disk at their digest URLs, verified while sent | One file the backend holds; what the page reads of the project is read from disk per request |
| Fixed-step catch-up per frame | 100 ms of game time (12 steps at 120 Hz, 24 at 240 Hz; the rest are dropped) | A slow frame must not make the next one slower; a time, so a fast step rate keeps real-time speed at 30 fps |
| Script physics queries | 1,024 per step, 2D and 3D together (1,024 rays cost Rapier about 1.6 ms with 16,384 colliders) | Runtime budget against a runaway loop |
| Game-view events kept | 32 | A display ring |
| Sound voices | 32 at most (the `audio_voices` setting's range; default 8) | Mixing cost; as Unity's real-voice default |
| Audio plays | 64 script sound handles alive; 32 plays per step; a sound whose file is not ready starts late up to its `maxLateMs` (default 500 ms, a dialogue voice 1,000 ms, at most 60 s) or is dropped | Runtime budget per step; decoded audio has no count: each file is held by what plays or preloads it and freed after |
| Script asset handles | 64 answers per input frame (the rest ride the next frames, never refused); keys up to 256 characters | What one input frame carries; handles themselves are not counted |
| Timelines playing | 8 at once | Runtime budget per step |
| Spawns | 64 per step (a spawn costs about 0.1 ms with 16,384 alive); 16,384 alive (one scene's entity capacity) | Runtime budget per step; spawned copies live like a scene's entities |
| Timers | 64 per script instance | Named timers of one script, saved with it; a script needing more keeps a list |
| Script intents (move, jump, transform, pose, respawn) | 40 per script instance per step (a transform and a pose on each of its 16 owned entities and its control intents); per step at most 64 or 40 × the running script instances, whichever is larger | Defense in depth against a runaway script |
| Script entity writes (`ctx.entity(id).set`) | 65,536 per step (four for every entity of a full scene) | Runtime budget against a runaway loop |
| Colliders | none of their own: every entity may carry one (16,384 static colliders step in about 3 ms in Rapier, measured); 3D hull and mesh points 1,048,576 per scene (a thousand full meshes build in about 2 s at load) | The load cost of mesh colliders |
| Scenes / entities | As many scenes as the game needs; as many objects in a scene as its memory budget holds (`SCENE_OBJECT_BUDGET_BYTES`, 32 MiB of scene document, about four times 16,384 plain objects; `tl_inspect target="project"` shows each scene's `objectBytes`); a big world is several scenes loaded together | A scene is one load unit and one file; no count of objects |
| Prefabs | 1,024 entities and 16 levels per prefab; 1 MiB (the content file cap) | One definition is one file and one command's copy |
| Collision layers / tags | 15 named layers (+ `default`) / 32 tags | Rapier's 16-bit collision groups / a 32-bit tag mask |
| Local lights | No count: every point, spot, area and effect light of the loaded scenes is drawn; shadowed ones share the shadow atlas (`shadowAtlas`, a memory budget per quality level) | A pixel evaluates only the lights its cell of the light clusters lists (one in local-light mode None skips them, see [Local lights per object](lighting.md#local-lights-per-object)) |
| Light layers | 8 (`LIGHT_LAYER_COUNT`) | Masks are small integers kept per object and per light; the names are labels in Project Settings |
| Fog volumes | 16 per scene | A fixed-size uniform array in the shader |
| Surface cache | A memory budget per quality level (`surfaceCacheMiB`: 32 / 64 / 128 MiB by lighting tier, 16–2,048), GPU time a frame for live light (`surfaceLightMs`: 0 / 1.5 / 3 ms); a bake's saved light within 32 MiB of pages (`SAVED_SURFACE_CACHE_MIB`); no count of surfaces or lights | Budgets, not counts: farther tiles take coarser texels, then are let go; a bigger scene's bake is coarser ([How lighting works](lighting.md#how-lighting-works)) |
| Lightmaps (earlier bakes) | 16 atlases and 4,096 entries per scene bake, 64 baked lights | The earlier baker's format, still read; Bake lighting makes none |
| Probe grids (earlier bakes) | Tiles of at most 64 intervals a side (`PROBE_TILE_INTERVALS`; any number of tiles), at most 8 bounces; the tiles nearest the camera are resident within 128 MB of GPU memory (`PROBE_RESIDENT_BYTES`; the textures may take 1.25× for gaps, `PROBE_ATLAS_SLACK`), the rest are not loaded (flat ambient light there; `beyondBudget` in diagnostics and a `probe_budget` problem); one 3D texture of at most 2,048 texels a side (`PROBE_PACK_MAX_EDGE`) holds the resident tiles | A world of any size streams its probes like its scenes; 128 MB holds about 1 km² of 2 m probes 16 m high; 2,048 is WebGPU's default 3D texture limit, above the budget's need. A pixel finds its tile through a grid index in constant time however many tiles are resident |
| Texture arrays | 256 layers | What WebGL 2 and WebGPU both guarantee |
| Texture edge | 4,096 px | Kept after streaming: the KTX2 encoder makes at most about 3,500² (12 Mpix), WebGL 2 promises only 2,048 and many devices stop at 4,096, and a streamed texture close to the camera still needs its full-size level |
| Texture budget | The machine's, at least 512 MiB (`texture_budget_mb`, 1–65,536, an upper bound) | A runtime budget that grows with the machine's memory (up to four times the quality level's floor; a player may lower it in settings): streamed textures' mips fit it, the least needed dropped first; the mip tails and textures that do not stream are counted, never dropped |
| KTX2 encoding | 12 Mpix an encode (across a packed array's layers); one image up to 32 Mpix (`KTX2_IMAGE_PIXELS_MAX`) | 12 Mpix is a known limit of the pinned encoder (Basis Universal 2.5), kept; a larger image (an authored 4096² tile) is encoded in UASTC stripes and assembled, bounded by an encoder worker's memory |
| Joined KTX2 array (UASTC layers packed as stored: the pack route and layered materials' slots; voxel sets are never joined) | 256 MiB in the largest mip level, all layers (64 layers of 2048², 16 of 4096²) | The join holds that level twice while it compresses it |
| Material instances | 8 parents deep | A chain resolved at build; deeper chains are an authoring smell |
| Graphs | 4,096 nodes per graph (the kind may set fewer; 256 for a script or effect system graph, which compile into one bounded module) | The editor and the compiled output of one document |
| UI documents / timelines | 512 widgets and 48 KiB per document; 256 keys per track and 48 KiB per timeline | Each is saved in one 64 KiB command |
| Dialogue | 1,024 nodes per conversation; 256 dialogue variables; 8,192 seen lines | One conversation is one document; the variables and the seen set are saved with the game |
| Model rigs | 4,194,304 key numbers per model, packed (clips past it are left out) | What one model adds to the catalog; per model, never per project |
| Folder listing | 500 entries per `tl_content_query target="projectFiles"` listing | A page of one folder; the project window and `queryIndex` page through any number of files |
| Command request | 64 KiB per request (a folder import names the folder, not its files); 16 MiB for one that names project items (`deleteResources`, `moveResources`, `setLabels`: over 100,000 of them) or several objects (`entityIds`) | One request's parse; larger edits are staged or name a folder |
| Upload stages | 8 open, and four of the largest files staged per project at once | Uploads in flight in the backend; each is committed or expires |
| Scripts | 256 KiB of source, 16 files of 64 KiB each, 128 KiB compiled output per script; no count of scripts (a game runs as many as it has) | One compile and one module |
| Model import | 2,000,000 vertices, 4,000,000 triangles, 256 animations (16,384 channels), 64 images, 512 MiB decoded (geometry and images, 256 MiB each) per model; images extracted into textures do not count | What one model's inspection and the page's decode hold |
| Instance sets | 65,536 copies per set | One buffer file and one draw set |
| Instance brush | 256 dabs and 1,536 places per stroke (`INSTANCE_BRUSH_LIMITS`); no count of strokes or painted copies beyond a set's | One stroke with its surface is one 64 KiB command; a longer drag is the next stroke |
| Splines | 2–4,096 points, width up to 1,000 m, 64 profile points and 16 kit pieces per spline (`SPLINE_LIMITS`); meshes made in 64 m pieces (`SPLINE_MESH_PIECE_METRES`), each with its own levels | One component; a piece is one draw and one collider build; no count of splines |
| Trim sheets | Sheets up to 4,096 px a side (`MAX_TEXTURE_EDGE`, a texture's import limit: a larger table or layout is refused where it is declared), 1–65,536 px a metre, padding up to 256 px | A sheet's textures are textures: their limit is the sheet's |
| Height fog | Density ≤ 1, height and start ≤ 10,000 m, falloff ≤ 10, glow exponent 1–64 (`HEIGHT_FOG_LIMITS`) | A value's range in the look, not a count |
| Retired level settings | Project: `block_chunk_storage` and `streaming_budget_mb` are kept as stored and read by nothing ([Retired level systems](migration.md#retired-level-systems)) | — |
| WebSocket message to the editor | 1 MiB (a larger Play snapshot is fetched over HTTP; a larger change makes the editor re-read the project; anything else over it is dropped and listed under Problems) | One frame |

### Engine defaults

Every default is sized for any project, not for a sample: sizes are set
against the default 1.8 m character and its 1.25 m jump, and each default has
its reason next to it in the code (`project-model/src/descriptors.ts` and the
constants it names). The GameObject menu's camera (Cameras → Camera, a
fixed shot) and lights are the same values as "+ Add component" and a new
project's starter camera and lights (a white key light at 1.2 with shadows
and a cool fill at 0.6; the starter camera is that shot at the lowest
priority, kept loaded, with the project's 60° lens).
A gradient sky is grey below the horizon; an instance scatter starts as a
20 × 20 m square. Games keep their own values in their own data. HUD prompts
(`$flow.prompts`) name the game's actual bindings (the player's rebinding
included), with pad button names while a pad is in use. Scene validation
refuses negative directional/ambient light intensities and surface
roughness/metalness/glow (the range is `0 ≤ v`). Other fixed values: the
camera's "no move" threshold 1e-9 m and a 16:9 aspect until the host reports
the viewport, the model animation's run threshold 0.05 m/s, the shadow-follow
extent 24 m and a stick dead zone of 0.2 (per action: `deadZone`). New
objects get `<kind>-N` ids with at least six digits (`box-000001`), unique
across the project and without a bound (older four-digit ids load and stay).
