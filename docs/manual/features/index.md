# Features

This part holds the full description of each feature area, one page per
area: everything a feature does, its settings and its edge cases. The
guides show how to do a task; these pages say everything there is to know.
Running the server itself is in [Deployment](../../deployment.md).

The pages, and the Deployment sections each took:

| Page | Deployment sections | Status |
|---|---|---|
| [editor.md](editor.md) | Editor window, Script editor, The Inspector, Hierarchy: folders and flags, Tags, Icons and gizmos, Scene handles, Graph editing, What you can do now (editor layout) | done |
| [projects.md](projects.md) | Projects, Projects in a game's own folder, What you can do now (asset scale and streaming; engine and game kept apart) | done |
| [assets.md](assets.md) | The asset database, The project window, Supported glTF extensions, KTX2 textures, Texture streaming, Textures inside models, Generated levels of detail, Packed textures and texture arrays, Per-layer texture slots, Job exports from asset tools, FBX, Levels of detail, Deleting assets and prefabs | done |
| [studio.md](studio.md) | — (new: assets made by Thirdlight Studio: adding saved ones, what is out of date, old beside new, updating with one click and one undo, changing their settings in the scene) | growing |
| [scenes-and-cameras.md](scenes-and-cameras.md) | The view, cameras and kept objects, Several player controllers (local co-op), Scenes, Cameras (virtual cameras), MCP: scene preparation and transitions | done |
| [instance-sets.md](instance-sets.md) | Instance sets | done |
| [lighting.md](lighting.md) | How lighting works (the surface cache), Emissive light, Baked lighting, Probes, Light layers, Area lights, The surface cache's live light, Rooms, portals and leaks, Contact shadows, Reflections, Local lights per object, What the lighting does not cover | done |
| [environment.md](environment.md) | Grading and fog volumes, Height fog, Sky rotation, Clouds, Environment presets, Wind, Foliage gives way to subjects | done |
| [rendering.md](rendering.md) | Renderer backends | done |
| [graphics-settings.md](graphics-settings.md) | — (new: the graphics settings players change: the engine's menu for them, the presets, the menu in a project's own look, a menu of a game's own) | done |
| [animation.md](animation.md) | Animation (Animator), Sockets | done |
| [sprites.md](sprites.md) | — (new: sprite sheets, the sprite component, its sides, playback, light and shadow, even pixels, costs) | growing |
| [material-graphs.md](material-graphs.md) | Material graphs, Trim sheets | done |
| [visual-scripts.md](visual-scripts.md) | Visual scripts, Debugging visual scripts in Play | done |
| [effects.md](effects.md) | Visual effects (particle graphs) | done |
| [gameplay.md](gameplay.md) | Gameplay blocks, Generic primitives, Scene transitions, impulses, facing, camera tracking, looks and event sounds, The game shell | done |
| [scripting.md](scripting.md) | Timers and trigger events, Spawning prefabs, Loading assets by name, Script libraries and JSON data, The Console, `ctx.entity`, Callbacks, Random numbers, Script properties, The ground at a point | done |
| [input.md](input.md) | Input actions, Pointer input and 3D queries, Input rebinding and glyphs | done |
| [players.md](players.md) | — (new: several players in one game: settings, who drives what, devices, joining, scripts, tests) | growing |
| [playing-online.md](playing-online.md) | — (new: one game on several machines: settings, what everybody shares, hosting and joining, scripts, saves, block worlds) | growing |
| [physics.md](physics.md) | The player's collision capsule, Simulation thread (worker), 3D physics, The 3D character | done |
| [navigation.md](navigation.md) | — (new: ways through a level for scripts: who walks, what is in the way, ground to keep away from, places to go to (cover, a flank), costs) | growing |
| [walkers.md](walkers.md) | — (new: characters that walk by themselves: sending them, patrols that find their way, what they do on the way, saves, costs) | growing |
| [senses.md](senses.md) | — (new: characters that notice others: what they see and how soon, noises, what they remember, telling each other, saves, costs) | growing |
| [climbing.md](climbing.md) | — (new: climbing and parkour: marks on objects, placed ledges and voxel materials, the moves, scripts, costs) | growing |
| [audio.md](audio.md) | Music, fonts and audio | done |
| [saves.md](saves.md) | Saves, Project save documents | done |
| [play-tools.md](play-tools.md) | MCP (coding harness): what the play tools do — stepping a play, the engine's version, headless play-tests, screenshots, replays, ended plays, start timings, how a Play loads, descriptors | done |
| [debugging.md](debugging.md) | Test and debug entry points | done |
| [tuning.md](tuning.md) | Tuning values, Engine limits, Engine defaults | done |
| [timelines.md](timelines.md) | Timelines (sequencer) | done |
| [decals.md](decals.md) | — (new: the decal component, decal layers, decal materials, trim sheet decal cells) | growing |
| [vertex-paint.md](vertex-paint.md) | — (new: vertex paint on models, instance copies and spline meshes; the paintVertices command; the Scene view's paint mode) | growing |
| [performance.md](performance.md) | Performance | done |
| [profiler.md](profiler.md) | — (new: the Profiler tab, the overlay's profiler view, capture files, the profile in `tl_diagnostics`) | done |
| [occlusion.md](occlusion.md) | — (new: occlusion culling, its setting and paths, `_OCC` stand-ins, switches and diagnostics) | done |
| [ui.md](ui.md) | Project UI (UI documents), The UI document editor | done |
| [game-modes.md](game-modes.md) | Game modes | done |
| [dialogue.md](dialogue.md) | Dialogue | done |
| [voxel/](voxel/index.md) | — (new: the voxel chapter, read in order: cells, materials and kits, creating a world, the world editor, structures, water and fog, splines, props, plants and scatter, the map and views, streaming, edits and undo, exports and saves, scripting, agents, limits) | growing |
| [online.md](online.md) | — (new: online games with a server of their own: endpoints, the connection, messages in the step, the server's clock, networked objects, testing without a server) | done |
| [migration.md](migration.md) | Migration notes | done |

Deployment keeps running the server: requirements, starting, the service,
the reverse proxy, the token, the MCP connection and the headless editor,
backup and restore (folder projects included), upgrading and verification.
