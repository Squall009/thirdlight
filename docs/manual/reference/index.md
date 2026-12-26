# Engine reference

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

What the engine offers, generated from its source: the objects, components and content documents a project holds, the command ops that edit them, the script API, the node graph catalogues and the limits. For a lookup by topic (`component.light`, `op.editBlocks`, `ctx.grid`, `node.material.pbr`, `limit.MAX_TAGS`), `index.json` maps each topic to its page and section.

| Page | Sections |
|---|---|
| [Objects and components](objects.md) | Object fields, Components, Scene-view handle kinds |
| [Components: Object](components-object.md) | transform — Transform, socketAttach — Socket |
| [Components: Rendering (part 1)](components-rendering-1.md) | 15 sections |
| [Components: Rendering (part 2)](components-rendering-2.md) | voxelWorld — Voxel world, voxelStructure — Voxel structure, waterBody — Water body, fogBody — Fog body, voxelPortal — Portal |
| [Components: Physics](components-physics.md) | collider — Collider, controller — Player controller |
| [Components: Camera](components-camera.md) | virtualCamera — Virtual camera, cameraPath — Camera path, cameraRegion — Camera region |
| [Components: Lighting](components-lighting.md) | light — Light |
| [Components: Gameplay](components-gameplay.md) | playerSpawn — Player spawn, mover — Mover, trigger — Trigger, switch — Switch, health — Health, collectible — Collectible, patrol — Patrol, hitbox — Hitbox, climbVolume — Climb volume, climbable — Climbable, ledge — Ledge, gravity — Gravity |
| [Components: Audio](components-audio.md) | audioSource — Audio source |
| [Components: Animation](components-animation.md) | animator — Animator, parts — Parts, faceMovement — Face movement, modelAnimation — Model animation (old) |
| [Components: Scripting](components-scripting.md) | behavior — Script, behaviorGroup — Behavior group, netObject — Network object, netTransform — Network transform |
| [Components: Organisation](components-organisation.md) | prefab — Prefab link, folder — Folder |
| [Content documents](content.md) | Content blocks |
| [Content documents (environment to input)](content-blocks-environment.md) | environment — Environment, input — Input |
| [Content documents (materials to materials)](content-blocks-materials.md) | materials — Materials |
| [Content documents (animators to behaviorGroups)](content-blocks-animators.md) | animators — Animator controllers, effects — Effects, scriptLibraries — Script libraries, voxelKits — Voxel kits, dressings — Scatters, spriteSheets — Sprite sheets, biomes — Biomes, materialProfiles — Physical profiles, uiDocuments — UI documents, modes — Game modes, behaviorGroups — Behavior groups |
| [Content documents (shell to lighting)](content-blocks-shell.md) | 22 sections |
| [Scene environment](scene-environment.md) | sky — Sky, fog — Fog, heightFog — Height fog, post — Post-processing, wind — Wind, wetness — Wetness |
| [UI documents](ui.md) | UI document, Widget, Style, Tween |
| [Command ops](ops.md) | The request, Every op |
| [Command op arguments (acknowledgeBehaviorTrust to revertPrefabOverrides)](ops-detail-a-r.md) | 69 sections |
| [Command op arguments (revokeBehaviorTrust to writeKitTestScene)](ops-detail-r-w.md) | 50 sections |
| [Types (AcknowledgeBehaviorTrustArgs to FloodValue)](types-a-f.md) | 96 sections |
| [Types (FLUID_FIELDS to PATH_PAINT_SIDES)](types-f-p.md) | 93 sections |
| [Types (PathPaintGrid to TimelineAsset)](types-p-t.md) | 92 sections |
| [Types (TimelineEasing to WindOctave)](types-t-w.md) | 63 sections |
| [Script API](script-api.md) | What a script exports, The context (`ctx`), Context members in full, `BehaviorPrepareConfig`, `BehaviorInstanceInfo` |
| [Script API types (from `BehaviorContext`)](script-types-behavior-context.md) | 14 sections |
| [Script API types (from `BehaviorAnimatorHandle`)](script-types-behavior-animator-handle.md) | 28 sections |
| [Script API types (from `BehaviorMaterials`)](script-types-behavior-materials.md) | 31 sections |
| [Script API types (from `AssetHandleAnswer`)](script-types-asset-handle-answer.md) | 58 sections |
| [Script API types (from `CharacterMoveIntent`)](script-types-character-move-intent.md) | 79 sections |
| [Script API types (from `NetSnapshotBatch`)](script-types-net-snapshot-batch.md) | 35 sections |
| [Node graphs](graphs.md) | Graph kinds |
| [Graph: Animator layer](graph-animator.md) | Animator layer, States |
| [Graph: Animator override layer](graph-animator-layer.md) | Animator override layer, States |
| [Graph: Animator of a sprite](graph-animator-sprite.md) | Animator of a sprite, States |
| [Graph: Blend tree](graph-animator-blend.md) | Blend tree, Blend |
| [Graph: Visual script (part 1, from Visual script)](graph-behavior-1.md) | Visual script, Events, Flow, Variables, Functions, Constants, Maths, Logic, Text, Vectors, Lists |
| [Graph: Visual script (part 2, from Index of (`list.indexOf`))](graph-behavior-2.md) | Maps, Random, Debug, Script, Action, Intents, Settings, Physics |
| [Graph: Visual script (part 3, from Overlap box (`api.physics.overlapBox`))](graph-behavior-3.md) | Tags, World, Scenes, Input, Animator, Sprite |
| [Graph: Visual script (part 4, from Turn sprite to (`api.sprite.face`))](graph-behavior-4.md) | Timers, Signals, Messages, Game, Health, Patrol, Hitbox, Collectible, Character, Look, Audio, Effects |
| [Graph: Visual script (part 5, from Play effect (`api.effects.play`))](graph-behavior-5.md) | Decals, Save, Splines, Voxels, Camera, Sockets, Materials, Parts, Saves, Assets |
| [Graph: Visual script (part 6, from UI)](graph-behavior-6.md) | 98 sections |
| [Graph: Visual script (part 7, from Scene list entry (deprecated) (`api.shell.sceneIndex`))](graph-behavior-7.md) | 2 sections |
| [Graph: Script function (part 1, from Script function)](graph-behavior-function-1.md) | 31 sections |
| [Graph: Script function (part 2, from Scenes)](graph-behavior-function-2.md) | 24 sections |
| [Graph: Script function (part 3, from Saves)](graph-behavior-function-3.md) | 15 sections |
| [Graph: Shared script function (part 1, from Shared script function)](graph-behavior-library-1.md) | 21 sections |
| [Graph: Shared script function (part 2, from Input)](graph-behavior-library-2.md) | 23 sections |
| [Graph: Shared script function (part 3, from Saves)](graph-behavior-library-3.md) | 15 sections |
| [Graph: Material graph](graph-material.md) | Material graph, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions, Output |
| [Graph: Material function](graph-material-function.md) | Material function, Interface, Inputs, Lighting, Maths, Vectors, Textures, Utility, Functions |
| [Graph: Particle system](graph-effect.md) | Particle system, Contexts, Spawn, Position, Initialize, Forces, Collision, Over life, Kill, Output, Values, Maths |
| [Graph: Dialogue](graph-dialogue.md) | Dialogue, Flow, Lines, Logic, Events |
| [Limits and defaults](limits.md) | By package |
| [Limits and defaults: asset-pipeline](limits-asset-pipeline.md) | `inspect-font.ts`, `limits.ts`, `simplify.ts` |
| [Limits and defaults: behavior-build](limits-behavior-build.md) | `limits.ts` |
| [Limits and defaults: game-host](limits-game-host.md) | `audio.ts`, `play-recording.ts`, `rebind.ts`, `storage.ts` |
| [Limits and defaults: project-model (part 1, from `animator.ts`)](limits-project-model-1.md) | 28 sections |
| [Limits and defaults: project-model (part 2, from `input.ts`)](limits-project-model-2.md) | 23 sections |
| [Limits and defaults: project-model (part 3, from `quality-levels.ts`)](limits-project-model-3.md) | 28 sections |
| [Limits and defaults: project-model (part 4, from `voxel-portal.ts`)](limits-project-model-4.md) | `voxel-portal.ts`, `voxel-world.ts`, `water-body.ts`, `wind.ts` |
| [Limits and defaults: protocol](limits-protocol.md) | `bridge-voxels.ts`, `bridge.ts`, `content.ts`, `delivery.ts`, `diagnostics-bound.ts`, `http.ts`, `job-export.ts`, `m3.ts`, `play-problems.ts`, `play-sections.ts`, `wire-change.ts`, `ws-events.ts` |
| [Limits and defaults: runtime](limits-runtime.md) | 32 sections |
| [MCP tools (part 1, from tl_bake_lighting)](mcp-tools-1.md) | `tl_bake_lighting`, `tl_command` |
| [MCP tools (part 2, from tl_command: Materials, instances, graph materials and material functions)](mcp-tools-2.md) | 18 sections |
| [MCP tools (part 3, from tl_command: Project UI: documents, widgets, styles, actions)](mcp-tools-3.md) | `tl_content_job`, `tl_content_query`, `tl_content_upload` |
| [MCP tools (part 4, from tl_diagnostics)](mcp-tools-4.md) | 13 sections |

The topic kinds: `component`, `components`, `content`, `ctx`, `entity`, `graph`, `graphs`, `handles`, `limit`, `limits`, `node`, `op`, `ops`, `scene-environment`, `script-type`, `script`, `tool`, `type`, `ui`.
