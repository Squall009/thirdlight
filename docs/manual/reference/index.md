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
| [Components: Camera](components-camera.md) | virtualCamera — Virtual camera, cameraPath — Camera path, cameraRegion — Camera region |
| [Components: Lighting](components-lighting.md) | light — Light |
| [Components: Gameplay](components-gameplay.md) | playerSpawn — Player spawn, mover — Mover, trigger — Trigger, switch — Switch, health — Health, collectible — Collectible, patrol — Patrol, hitbox — Hitbox, climbVolume — Climb volume, climbable — Climbable, ledge — Ledge, gravity — Gravity |
| [Components: Audio](components-audio.md) | audioSource — Audio source |
| [Components: Animation](components-animation.md) | animator — Animator, parts — Parts, faceMovement — Face movement, modelAnimation — Model animation (old) |
| [Components: Scripting](components-scripting.md) | behavior — Script, behaviorGroup — Behavior group, sharing — Online sharing, netObject — Network object, netTransform — Network transform |
| [Components: Organisation](components-organisation.md) | prefab — Prefab link, folder — Folder |
| [Content documents](content.md) | Content blocks |
| [Content documents (environment to input)](content-blocks-environment.md) | environment — Environment, input — Input |
| [Content documents (materials to materials)](content-blocks-materials.md) | materials — Materials |
| [Content documents (animators to behaviorGroups)](content-blocks-animators.md) | animators — Animator controllers, effects — Effects, scriptLibraries — Script libraries, voxelKits — Voxel kits, dressings — Scatters, spriteSheets — Sprite sheets, biomes — Biomes, materialProfiles — Physical profiles, uiDocuments — UI documents, modes — Game modes, behaviorGroups — Behavior groups |
| [Content documents (shell to prefabs)](content-blocks-shell.md) | 21 sections |
| [Content documents (behaviors to lighting)](content-blocks-behaviors.md) | behaviors — Behaviors, behaviorTrust — Script trust, lighting — Baked lighting |
| [Scene environment](scene-environment.md) | sky — Sky, fog — Fog, heightFog — Height fog, post — Post-processing, wind — Wind, wetness — Wetness |
| [UI documents](ui.md) | UI document, Widget, Style, Tween |
| [Command ops](ops.md) | The request, Every op |
| [Command op arguments (acknowledgeBehaviorTrust to revertPrefabOverrides)](ops-detail-a-r.md) | 69 sections |
| [Command op arguments (revokeBehaviorTrust to writeKitTestScene)](ops-detail-r-w.md) | 52 sections |
| [Types (AcknowledgeBehaviorTrustArgs to FloodValue)](types-a-f.md) | 97 sections |
| [Types (FLUID_FIELDS to PastedObject)](types-f-p.md) | 96 sections |
| [Types (PasteEntitiesArgs to StrokeSurfaceSample)](types-p-s.md) | 97 sections |
| [Types (StructureOpening to WindOctave)](types-s-w.md) | 71 sections |
| [Script API](script-api.md) | What a script exports, The context (`ctx`), Context members in full, `BehaviorPrepareConfig`, `BehaviorInstanceInfo` |
| [Script API types (from `BehaviorContext`)](script-types-behavior-context.md) | 13 sections |
| [Script API types (from `BehaviorInputView`)](script-types-behavior-input-view.md) | 25 sections |
| [Script API types (from `BehaviorNav`)](script-types-behavior-nav.md) | 20 sections |
| [Script API types (from `BehaviorModes`)](script-types-behavior-modes.md) | 61 sections |
| [Script API types (from `AudioStingerOptions`)](script-types-audio-stinger-options.md) | 58 sections |
| [Script API types (from `BehaviorDialogueState`)](script-types-behavior-dialogue-state.md) | 98 sections |
| [Node graphs](graphs.md) | Graph kinds |
| [Graph: Animator layer](graph-animator.md) | Animator layer, States |
| [Graph: Animator override layer](graph-animator-layer.md) | Animator override layer, States |
| [Graph: Animator of a sprite](graph-animator-sprite.md) | Animator of a sprite, States |
| [Graph: Blend tree](graph-animator-blend.md) | Blend tree, Blend |
| [Graph: Visual script (part 1, from Visual script)](graph-behavior-1.md) | Visual script, Events, Flow, Variables, Functions, Constants, Maths, Logic, Text, Vectors, Lists |
| [Graph: Visual script (part 2, from Get item (`list.get`))](graph-behavior-2.md) | Maps, Random, Debug, Script, Action, Intents, Settings, Physics |
| [Graph: Visual script (part 3, from Plane of (`api.physics.planeOf`))](graph-behavior-3.md) | Tags, World, Scenes, Input, Animator, Sprite |
| [Graph: Visual script (part 4, from Hold sprite picture (`api.sprite.stop`))](graph-behavior-4.md) | Timers, Signals, Messages, Game, Health, Patrol, Hitbox, Collectible, Body, Character, Look, Audio |
| [Graph: Visual script (part 5, from Stop sound (`api.audio.stop`))](graph-behavior-5.md) | Effects, Decals, Save, Splines, Voxels, Navigation, Camera, Sockets, Materials, Parts |
| [Graph: Visual script (part 6, from Take off part (`api.parts.clear`))](graph-behavior-6.md) | Saves, Assets, Players, Online, UI, Stats, Display, System, App, Lighting, Dialogue |
| [Graph: Visual script (part 7, from Dialogue events (`api.dialogue.events`))](graph-behavior-7.md) | Modes, Lifecycle, Timeline, Environment, Entity, Shell |
| [Graph: Script function (part 1, from Script function)](graph-behavior-function-1.md) | 31 sections |
| [Graph: Script function (part 2, from Scenes)](graph-behavior-function-2.md) | 23 sections |
| [Graph: Script function (part 3, from Sockets)](graph-behavior-function-3.md) | 20 sections |
| [Graph: Shared script function (part 1, from Shared script function)](graph-behavior-library-1.md) | 21 sections |
| [Graph: Shared script function (part 2, from Input)](graph-behavior-library-2.md) | 24 sections |
| [Graph: Shared script function (part 3, from Parts)](graph-behavior-library-3.md) | 18 sections |
| [Graph: Material graph](graph-material.md) | Material graph, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions, Output |
| [Graph: Material function](graph-material-function.md) | Material function, Interface, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions |
| [Graph: Particle system](graph-effect.md) | 82 sections |
| [Graph: Dialogue](graph-dialogue.md) | Dialogue, Flow, Lines, Logic, Events |
| [Limits and defaults](limits.md) | By package |
| [Limits and defaults: asset-pipeline](limits-asset-pipeline.md) | `inspect-font.ts`, `limits.ts`, `simplify.ts` |
| [Limits and defaults: behavior-build](limits-behavior-build.md) | `limits.ts` |
| [Limits and defaults: game-host](limits-game-host.md) | `audio.ts`, `play-recording.ts`, `rebind.ts`, `storage.ts` |
| [Limits and defaults: project-model (part 1, from `animator.ts`)](limits-project-model-1.md) | 31 sections |
| [Limits and defaults: project-model (part 2, from `input.ts`)](limits-project-model-2.md) | 26 sections |
| [Limits and defaults: project-model (part 3, from `quality-levels.ts`)](limits-project-model-3.md) | 28 sections |
| [Limits and defaults: project-model (part 4, from `voxel-materials.ts`)](limits-project-model-4.md) | `voxel-materials.ts`, `voxel-pool-size.ts`, `voxel-portal.ts`, `voxel-world.ts`, `water-body.ts`, `wind.ts` |
| [Limits and defaults: protocol](limits-protocol.md) | `bridge-voxels.ts`, `bridge.ts`, `content.ts`, `delivery.ts`, `diagnostics-bound.ts`, `http.ts`, `job-export.ts`, `m3.ts`, `play-problems.ts`, `play-sections.ts`, `wire-change.ts`, `ws-events.ts` |
| [Limits and defaults: runtime](limits-runtime.md) | 34 sections |
| [MCP tools (part 1, from tl_bake_lighting)](mcp-tools-1.md) | `tl_bake_lighting`, `tl_command` |
| [MCP tools (part 2, from tl_command: Materials, instances, graph materials and material functions)](mcp-tools-2.md) | 19 sections |
| [MCP tools (part 3, from tl_command: Voxel kits and scatters)](mcp-tools-3.md) | `tl_content_job` |
| [MCP tools (part 4, from tl_content_query)](mcp-tools-4.md) | `tl_content_query`, `tl_content_upload`, `tl_diagnostics`, `tl_docs`, `tl_game_control`, `tl_game_observe`, `tl_input_exercise`, `tl_inspect`, `tl_instance_buffer` |
| [MCP tools (part 5, from tl_play_start)](mcp-tools-5.md) | `tl_play_start`, `tl_play_stop`, `tl_playtest`, `tl_screenshot`, `tl_script_publish`, `tl_sessions` |

The topic kinds: `component`, `components`, `content`, `ctx`, `entity`, `graph`, `graphs`, `handles`, `limit`, `limits`, `node`, `op`, `ops`, `scene-environment`, `script-type`, `script`, `tool`, `type`, `ui`.
