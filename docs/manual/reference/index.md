# Engine reference

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

What the engine offers, generated from its source: the objects, components and content documents a project holds, the command ops that edit them, the script API, the node graph catalogues and the limits. For a lookup by topic (`component.light`, `op.editBlocks`, `ctx.grid`, `node.material.pbr`, `limit.MAX_TAGS`), `index.json` maps each topic to its page and section.

| Page | Sections |
|---|---|
| [Objects and components](objects.md) | Object fields, Components, Scene-view handle kinds |
| [Components: Object](components-object.md) | transform — Transform, socketAttach — Socket, viewAttach — Held in the view |
| [Components: Rendering (part 1)](components-rendering-1.md) | 15 sections |
| [Components: Rendering (part 2)](components-rendering-2.md) | voxelWorld — Voxel world, voxelStructure — Voxel structure, waterBody — Water body, fogBody — Fog body, voxelPortal — Portal |
| [Components: Physics](components-physics.md) | collider — Collider, physicsBody — Physics body, controller — Player controller, characterBody — Character body |
| [Components: Gameplay](components-gameplay.md) | 14 sections |
| [Components: Camera](components-camera.md) | virtualCamera — Virtual camera, cameraPath — Camera path, cameraRegion — Camera region |
| [Components: Lighting](components-lighting.md) | light — Light |
| [Components: Audio](components-audio.md) | audioSource — Audio source |
| [Components: Animation](components-animation.md) | animator — Animator, parts — Parts, faceMovement — Face movement, modelAnimation — Model animation (old) |
| [Components: Scripting](components-scripting.md) | behavior — Script, behaviorGroup — Behavior group, sharing — Online sharing, netObject — Network object, netTransform — Network transform |
| [Components: Organisation](components-organisation.md) | prefab — Prefab link, folder — Folder |
| [Content documents](content.md) | Content blocks |
| [Content documents (environment to input)](content-blocks-environment.md) | environment — Environment, input — Input |
| [Content documents (materials to materials)](content-blocks-materials.md) | materials — Materials |
| [Content documents (animators to modes)](content-blocks-animators.md) | animators — Animator controllers, effects — Effects, scriptLibraries — Script libraries, voxelKits — Voxel kits, dressings — Scatters, spriteSheets — Sprite sheets, biomes — Biomes, materialProfiles — Physical profiles, uiDocuments — UI documents, modes — Game modes |
| [Content documents (behaviorGroups to assets)](content-blocks-behavior-groups.md) | 21 sections |
| [Content documents (prefabs to lighting)](content-blocks-prefabs.md) | prefabs — Prefabs, behaviors — Behaviors, behaviorTrust — Script trust, lighting — Baked lighting |
| [Scene environment](scene-environment.md) | sky — Sky, fog — Fog, heightFog — Height fog, post — Post-processing, wind — Wind, wetness — Wetness |
| [UI documents](ui.md) | UI document, Widget, Style, Tween |
| [Command ops](ops.md) | The request, Every op |
| [Command op arguments (acknowledgeBehaviorTrust to publishAsset)](ops-detail-a-p.md) | 63 sections |
| [Command op arguments (publishBehavior to writeKitTestScene)](ops-detail-p-w.md) | 61 sections |
| [Types (AcknowledgeBehaviorTrustArgs to FloodEdit)](types-a-f.md) | 100 sections |
| [Types (FloodValue to NetEndpoint)](types-f-n.md) | 94 sections |
| [Types (OCCLUSION_CULLING_MODES to ShellSimulate)](types-o-s.md) | 95 sections |
| [Types (SkyConfig to VOXEL_SURFACES)](types-s-v.md) | 75 sections |
| [Types (VOXEL_TEXTURE_MAPS to WindOctave)](types-v-w.md) | 23 sections |
| [Script API](script-api.md) | What a script exports, The context (`ctx`), Context members in full, `BehaviorPrepareConfig`, `BehaviorInstanceInfo` |
| [Script API types (from `BehaviorContext`)](script-types-behavior-context.md) | 13 sections |
| [Script API types (from `BehaviorInputView`)](script-types-behavior-input-view.md) | 25 sections |
| [Script API types (from `BehaviorNav`)](script-types-behavior-nav.md) | 17 sections |
| [Script API types (from `BehaviorDisplay`)](script-types-behavior-display.md) | 53 sections |
| [Script API types (from `InputDeviceStatus`)](script-types-input-device-status.md) | 49 sections |
| [Script API types (from `CameraBlendOptions`)](script-types-camera-blend-options.md) | 80 sections |
| [Script API types (from `VoxelRegion`)](script-types-voxel-region.md) | 61 sections |
| [Graphics settings](graphics-settings.md) | Display, Light and shadows, Effects, World |
| [Node graphs](graphs.md) | Graph kinds |
| [Graph: Animator layer](graph-animator.md) | Animator layer, States |
| [Graph: Animator override layer](graph-animator-layer.md) | Animator override layer, States |
| [Graph: Animator of a sprite](graph-animator-sprite.md) | Animator of a sprite, States |
| [Graph: Blend tree](graph-animator-blend.md) | Blend tree, Blend |
| [Graph: Visual script (part 1, from Visual script)](graph-behavior-1.md) | Visual script, Events, Flow, Variables, Functions, Constants, Maths, Logic, Text, Vectors |
| [Graph: Visual script (part 2, from Cross product (`vec.cross`))](graph-behavior-2.md) | Lists, Maps, Random, Debug, Script, Action, Intents, Settings |
| [Graph: Visual script (part 3, from Physics)](graph-behavior-3.md) | Physics, Tags, World, Scenes, Input |
| [Graph: Visual script (part 4, from Animator)](graph-behavior-4.md) | Animator, Sprite, Timers, Signals, Messages, Game, Health, Patrol, Hitbox, Collectible, Body, Character |
| [Graph: Visual script (part 5, from Character impulse (`api.character.impulse`))](graph-behavior-5.md) | Look, Audio, Effects, Decals, Save, Splines, Voxels, Navigation, Walker, Senses |
| [Graph: Visual script (part 6, from Forget somebody (`api.senses.forget`))](graph-behavior-6.md) | Camera, Sockets, Materials, Parts, Saves, Assets, Players, Online |
| [Graph: Visual script (part 7, from Host game (`api.online.host`))](graph-behavior-7.md) | UI, Stats, Display, System, App, Lighting, Dialogue, Modes, Lifecycle, Timeline, Environment, Entity |
| [Graph: Visual script (part 8, from Get component (`api.entity.get`))](graph-behavior-8.md) | Shell |
| [Graph: Script function (part 1, from Script function)](graph-behavior-function-1.md) | 31 sections |
| [Graph: Script function (part 2, from Scenes)](graph-behavior-function-2.md) | 23 sections |
| [Graph: Script function (part 3, from Senses)](graph-behavior-function-3.md) | 22 sections |
| [Graph: Shared script function (part 1, from Shared script function)](graph-behavior-library-1.md) | 21 sections |
| [Graph: Shared script function (part 2, from Input)](graph-behavior-library-2.md) | 23 sections |
| [Graph: Shared script function (part 3, from Camera)](graph-behavior-library-3.md) | 21 sections |
| [Graph: Material graph](graph-material.md) | Material graph, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions, Output |
| [Graph: Material function](graph-material-function.md) | Material function, Interface, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions |
| [Graph: Particle system](graph-effect.md) | 82 sections |
| [Graph: Dialogue](graph-dialogue.md) | Dialogue, Flow, Lines, Logic, Events |
| [Limits and defaults](limits.md) | By package |
| [Limits and defaults: asset-pipeline](limits-asset-pipeline.md) | `inspect-font.ts`, `limits.ts`, `simplify.ts` |
| [Limits and defaults: behavior-build](limits-behavior-build.md) | `limits.ts` |
| [Limits and defaults: game-host](limits-game-host.md) | `audio.ts`, `play-recording.ts`, `rebind.ts`, `storage.ts` |
| [Limits and defaults: project-model (part 1, from `animation-range.ts`)](limits-project-model-1.md) | 31 sections |
| [Limits and defaults: project-model (part 2, from `impact-fields.ts`)](limits-project-model-2.md) | 28 sections |
| [Limits and defaults: project-model (part 3, from `quality-levels.ts`)](limits-project-model-3.md) | 28 sections |
| [Limits and defaults: project-model (part 4, from `voxel-fluid.ts`)](limits-project-model-4.md) | `voxel-fluid.ts`, `voxel-kit.ts`, `voxel-materials.ts`, `voxel-pool-size.ts`, `voxel-portal.ts`, `voxel-world.ts`, `walker.ts`, `water-body.ts`, `wind.ts` |
| [Limits and defaults: protocol](limits-protocol.md) | 13 sections |
| [Limits and defaults: runtime](limits-runtime.md) | 35 sections |
| [MCP tools (part 1, from tl_bake_lighting)](mcp-tools-1.md) | `tl_bake_lighting`, `tl_command` |
| [MCP tools (part 2, from tl_command: Models, bulk creation, deleting, asset options, imports, labels, addresses, files)](mcp-tools-2.md) | 12 sections |
| [MCP tools (part 3, from tl_command: People and animals that can be bumped into (characterBody))](mcp-tools-3.md) | 17 sections |
| [MCP tools (part 4, from tl_command: Voxel worlds: createVoxelWorld, importHeightmap, importCity, importVoxels, renameVoxelWorld, deleteVoxelWorld, editVoxels, writeKitTestScene, one undo)](mcp-tools-4.md) | `tl_content_job`, `tl_content_query`, `tl_content_upload`, `tl_diagnostics`, `tl_docs`, `tl_game_control` |
| [MCP tools (part 5, from tl_game_observe)](mcp-tools-5.md) | `tl_game_observe`, `tl_input_exercise`, `tl_inspect`, `tl_instance_buffer`, `tl_play_start`, `tl_play_stop`, `tl_playtest`, `tl_screenshot`, `tl_script_publish`, `tl_sessions`, `tl_studio` |

The topic kinds: `component`, `components`, `content`, `ctx`, `entity`, `graph`, `graphics`, `graphs`, `handles`, `limit`, `limits`, `node`, `op`, `ops`, `scene-environment`, `script-type`, `script`, `tool`, `type`, `ui`.
