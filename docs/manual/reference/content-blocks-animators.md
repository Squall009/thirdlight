# Content documents (animators to tags)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content blocks and their fields. Paths with `[]` are list items and `{}` map values.

<a id="content-animators"></a>
## animators — Animator controllers

State machines for model animation.

- In every project: no
- Written by: [`setAnimator`](ops-detail-a-s.md#op-setAnimator), [`deleteAnimator`](ops-detail-a-s.md#op-deleteAnimator)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `animators` | list of objects | `[]` |  | **Animator controllers.** The project's controllers (each its own file). |
| `animators[]` | object |  |  | **Animator controller.** A state machine for model animation. (rules: Parameter names and state ids are unique; references name parameters and states of this controller.) |
| `animators[].controllerId` | string, id, 1–64 chars |  |  | **Id.** The stable controller id. (required; format id) |
| `animators[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in pickers. (required; format name) |
| `animators[].parameters` | list of objects, ≤ 32 items | `[]` |  | **Parameters.** Up to 32 parameters (speed and grounded are set for the player automatically). (required) |
| `animators[].parameters[].name` | string, identifier, 1–64 chars |  |  | **Name.** A letter or _, then letters, digits or _. (required; format identifier) |
| `animators[].parameters[].type` | enum: `float`, `int`, `bool`, `trigger` | `"float"` |  | **Type.** Float, int, bool or trigger. (required) |
| `animators[].parameters[].default` | number | `0` | -1000000 – 1000000, step 0.1 | **Default.** The starting value. (applies when `type` is `float`) |
| `animators[].parameters[].default` | int | `0` | -1000000 – 1000000, step 1 | **Default.** The starting value. (applies when `type` is `int`) |
| `animators[].parameters[].default` | bool | `false` |  | **Default.** The starting value. (applies when `type` is `bool`) |
| `animators[].states` | list of objects, 1–64 items |  |  | **States.** 1–64 states. (required) |
| `animators[].states[].id` | string, id, 1–64 chars |  |  | **Id.** The stable state id (unique across layers). (required; format id) |
| `animators[].states[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the graph. (required; format name) |
| `animators[].states[].motion` | object |  |  | **Motion.** A clip or a blend tree. (required) |
| `animators[].states[].motion.kind` | enum: `clip`, `blend1d` | `"clip"` |  | **Motion.** What plays. (required; choices: `clip` = Clip, `blend1d` = Blend tree (1D)) |
| `animators[].states[].motion.clip` | object |  |  | **Clip.** A named clip of a model asset. (required; applies when `kind` is `clip`) |
| `animators[].states[].motion.clip.assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].states[].motion.clip.clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].states[].motion.clip.duration` | number |  | 0.001 – 600, s | **Length.** The clip length (read from the file). (required; written by a tool) |
| `animators[].states[].motion.parameter` | animatorParameter id (float, int) |  |  | **Parameter.** The float or int parameter the tree blends by. (required; applies when `kind` is `blend1d`) |
| `animators[].states[].motion.children` | list of objects, 2–16 items |  |  | **Clips.** 2–16 clips by threshold (increasing). (required; applies when `kind` is `blend1d`) |
| `animators[].states[].motion.children[].threshold` | number |  | -1000000 – 1000000, step 0.1 | **Threshold.** The parameter value where this clip plays fully. (required) |
| `animators[].states[].motion.children[].clip` | object |  |  | **Clip.** A named clip of a model asset. (required) |
| `animators[].states[].motion.children[].clip.assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].states[].motion.children[].clip.clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].states[].motion.children[].clip.duration` | number |  | 0.001 – 600, s | **Length.** The clip length (read from the file). (required; written by a tool) |
| `animators[].states[].motion.children[].speed` | number |  | 0 – 1000, step 0.1, m/s | **Ground speed.** The ground speed the clip was authored for. Set on every clip, the tree reads its parameter as a ground speed and scales time so the blended speed matches it (feet stay planted between the thresholds). |
| `animators[].states[].motion.children[].position` | vec2 [x, y] |  | -1000000 – 1000000, step 1 | **Graph position.** Where the blend tree graph draws the clip (editor only). |
| `animators[].states[].speed` | number | `1` | 0 – 10, step 0.05, × | **Speed.** Playback speed (× the speed parameter when set). (required) |
| `animators[].states[].speedParameter` | animatorParameter id (float) |  |  | **Speed parameter.** A float parameter the speed is multiplied by. |
| `animators[].states[].loop` | bool | `true` |  | **Loop.** Loops (else holds the last frame). (required) |
| `animators[].states[].position` | vec2 [x, y] |  | -1000000 – 1000000, step 1 | **Graph position.** Where the editor draws the state. |
| `animators[].transitions` | list of objects, ≤ 256 items | `[]` |  | **Transitions.** Up to 256 transitions. (required) |
| `animators[].transitions[]` | object |  |  | **Transition.** From a state (or any state) to a state, on conditions or at an exit time. (rules: A transition needs a condition or an exit time.) |
| `animators[].transitions[].from` | animatorState id or `*` |  |  | **From.** A state of this layer, or * (any state). (required) |
| `animators[].transitions[].to` | animatorState id |  |  | **To.** A state of this layer. (required) |
| `animators[].transitions[].conditions` | list of objects, ≤ 8 items | `[]` |  | **Conditions.** Up to 8; all must hold. (required) |
| `animators[].transitions[].conditions[].parameter` | animatorParameter id |  |  | **Parameter.** The parameter tested. (required) |
| `animators[].transitions[].conditions[].op` | enum: `greater`, `less`, `equals`, `notEquals`, `true`, `false`, `trigger` | `"greater"` |  | **Test.** Numbers: greater/less/equals/not equals; bools: true/false; triggers: trigger. (required; choices: `greater` = Greater, `less` = Less, `equals` = Equals, `notEquals` = Not equals, `true` = True, `false` = False, `trigger` = Trigger) |
| `animators[].transitions[].conditions[].value` | number | `0` | -1000000 – 1000000, step 0.1 | **Value.** Compared with. (required; applies when `op` is `greater` or `less` or `equals` or `notEquals`) |
| `animators[].transitions[].duration` | number | `0.2` | 0 – 10, step 0.05, s | **Crossfade.** Blend time. (required) |
| `animators[].transitions[].exitTime` | number |  | 0 – 100, step 0.05 | **Exit time.** Only after this normalized time of the source state (absent: any time). |
| `animators[].transitions[].interruption` | enum: `none`, `source` | `"none"` |  | **Interruption.** None, or a newer transition from the current state may cut in. |
| `animators[].entry` | animatorState id |  |  | **Entry state.** The state the base layer starts in. (required) |
| `animators[].events` | list of objects, ≤ 64 items | `[]` |  | **Events.** Up to 64 named events at clip times (scripts hear them). (required) |
| `animators[].events[].assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].events[].clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].events[].time` | number | `0` | 0 – 600, step 0.01, s | **Time.** Seconds into the clip. (required) |
| `animators[].events[].name` | string, identifier, 1–64 chars |  |  | **Name.** A letter or _, then letters, digits or _. (required; format identifier) |
| `animators[].morphs` | list of objects, ≤ 32 items |  |  | **Morph targets.** Up to 32 morph targets (blend shapes) whose weight follows a float parameter (clamped to 0–1); scripts may set others. |
| `animators[].morphs[].target` | string, name, 1–128 chars |  |  | **Target.** The morph target's name in the model. (required; format name) |
| `animators[].morphs[].parameter` | animatorParameter id (float) |  |  | **Parameter.** The float parameter whose value (0–1) is the weight. (required) |
| `animators[].layers` | list of objects, 1–3 items |  |  | **Layers.** 1–3 override layers over the base layer (absent: the base layer only). |
| `animators[].layers[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the editor. (required; format name) |
| `animators[].layers[].mask` | list of string, boneName, 1–128 chars, ≤ 128 items, distinct | `[]` |  | **Bones.** The bones this layer drives (up to 128; empty: every bone). (required) |
| `animators[].layers[].weight` | number | `1` | 0 – 1, step 0.05 | **Weight.** How much the layer replaces the ones under it. (required) |
| `animators[].layers[].weightParameter` | animatorParameter id (float) |  |  | **Weight parameter.** A float parameter (0–1) the weight is multiplied by. |
| `animators[].layers[].states` | list of objects, 1–64 items |  |  | **States.** 1–64 states. (required) |
| `animators[].layers[].states[].id` | string, id, 1–64 chars |  |  | **Id.** The stable state id (unique across layers). (required; format id) |
| `animators[].layers[].states[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the graph. (required; format name) |
| `animators[].layers[].states[].motion` | object |  |  | **Motion.** A clip, a blend tree, or nothing (the layers under it show through). (required) |
| `animators[].layers[].states[].motion.kind` | enum: `clip`, `blend1d`, `empty` | `"clip"` |  | **Motion.** What plays. (required; choices: `clip` = Clip, `blend1d` = Blend tree (1D), `empty` = Empty) |
| `animators[].layers[].states[].motion.clip` | object |  |  | **Clip.** A named clip of a model asset. (required; applies when `kind` is `clip`) |
| `animators[].layers[].states[].motion.clip.assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].layers[].states[].motion.clip.clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].layers[].states[].motion.clip.duration` | number |  | 0.001 – 600, s | **Length.** The clip length (read from the file). (required; written by a tool) |
| `animators[].layers[].states[].motion.parameter` | animatorParameter id (float, int) |  |  | **Parameter.** The float or int parameter the tree blends by. (required; applies when `kind` is `blend1d`) |
| `animators[].layers[].states[].motion.children` | list of objects, 2–16 items |  |  | **Clips.** 2–16 clips by threshold (increasing). (required; applies when `kind` is `blend1d`) |
| `animators[].layers[].states[].motion.children[].threshold` | number |  | -1000000 – 1000000, step 0.1 | **Threshold.** The parameter value where this clip plays fully. (required) |
| `animators[].layers[].states[].motion.children[].clip` | object |  |  | **Clip.** A named clip of a model asset. (required) |
| `animators[].layers[].states[].motion.children[].clip.assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].layers[].states[].motion.children[].clip.clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].layers[].states[].motion.children[].clip.duration` | number |  | 0.001 – 600, s | **Length.** The clip length (read from the file). (required; written by a tool) |
| `animators[].layers[].states[].motion.children[].speed` | number |  | 0 – 1000, step 0.1, m/s | **Ground speed.** The ground speed the clip was authored for. Set on every clip, the tree reads its parameter as a ground speed and scales time so the blended speed matches it (feet stay planted between the thresholds). |
| `animators[].layers[].states[].motion.children[].position` | vec2 [x, y] |  | -1000000 – 1000000, step 1 | **Graph position.** Where the blend tree graph draws the clip (editor only). |
| `animators[].layers[].states[].speed` | number | `1` | 0 – 10, step 0.05, × | **Speed.** Playback speed (× the speed parameter when set). (required) |
| `animators[].layers[].states[].speedParameter` | animatorParameter id (float) |  |  | **Speed parameter.** A float parameter the speed is multiplied by. |
| `animators[].layers[].states[].loop` | bool | `true` |  | **Loop.** Loops (else holds the last frame). (required) |
| `animators[].layers[].states[].position` | vec2 [x, y] |  | -1000000 – 1000000, step 1 | **Graph position.** Where the editor draws the state. |
| `animators[].layers[].transitions` | list of objects, ≤ 256 items | `[]` |  | **Transitions.** Up to 256 transitions. (required) |
| `animators[].layers[].transitions[]` | object |  |  | **Transition.** From a state (or any state) to a state, on conditions or at an exit time. (rules: A transition needs a condition or an exit time.) |
| `animators[].layers[].transitions[].from` | animatorState id or `*` |  |  | **From.** A state of this layer, or * (any state). (required) |
| `animators[].layers[].transitions[].to` | animatorState id |  |  | **To.** A state of this layer. (required) |
| `animators[].layers[].transitions[].conditions` | list of objects, ≤ 8 items | `[]` |  | **Conditions.** Up to 8; all must hold. (required) |
| `animators[].layers[].transitions[].conditions[].parameter` | animatorParameter id |  |  | **Parameter.** The parameter tested. (required) |
| `animators[].layers[].transitions[].conditions[].op` | enum: `greater`, `less`, `equals`, `notEquals`, `true`, `false`, `trigger` | `"greater"` |  | **Test.** Numbers: greater/less/equals/not equals; bools: true/false; triggers: trigger. (required; choices: `greater` = Greater, `less` = Less, `equals` = Equals, `notEquals` = Not equals, `true` = True, `false` = False, `trigger` = Trigger) |
| `animators[].layers[].transitions[].conditions[].value` | number | `0` | -1000000 – 1000000, step 0.1 | **Value.** Compared with. (required; applies when `op` is `greater` or `less` or `equals` or `notEquals`) |
| `animators[].layers[].transitions[].duration` | number | `0.2` | 0 – 10, step 0.05, s | **Crossfade.** Blend time. (required) |
| `animators[].layers[].transitions[].exitTime` | number |  | 0 – 100, step 0.05 | **Exit time.** Only after this normalized time of the source state (absent: any time). |
| `animators[].layers[].transitions[].interruption` | enum: `none`, `source` | `"none"` |  | **Interruption.** None, or a newer transition from the current state may cut in. |
| `animators[].layers[].entry` | animatorState id |  |  | **Entry state.** The state the layer starts in. (required) |

<a id="content-effects"></a>
## effects — Effects

Visual effects: particle systems authored as node graphs.

- In every project: no
- Written by: [`setEffect`](ops-detail-s-w.md#op-setEffect), [`deleteEffect`](ops-detail-a-s.md#op-deleteEffect), [`renameEffect`](ops-detail-a-s.md#op-renameEffect), [`graphEdit`](ops-detail-a-s.md#op-graphEdit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `effects` | list of objects | `[]` |  | **Effects.** The project's effects (each its own file). |
| `effects[].effectId` | string, id, 1–64 chars |  |  | **Id.** The stable effect id. (required; written by a tool; format id) |
| `effects[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in pickers and the Effects list. (required; format name) |
| `effects[].duration` | number | `2` | 0.01 – 3600, step 0.1, s | **Duration.** One cycle of the effect (bursts and the effect time refer to it). (required) |
| `effects[].loop` | bool | `true` |  | **Loop.** Restart the cycle at its end (off: spawning stops and the effect ends when its particles are gone). (required) |
| `effects[].seed` | int | `1` | 0 – 4294967295, step 1 | **Seed.** The random seed: the same seed gives the same particles. (required) |
| `effects[].bounds` | object |  |  | **Bounds.** The culling box around the origin: the effect is skipped when this box is off screen. (required) |
| `effects[].bounds.center` | vec3 [x, y, z] | `[0,1,0]` | -10000 – 10000, step 0.1, m | **Centre.** The box centre relative to the origin. (required) |
| `effects[].bounds.size` | vec3 [x, y, z] | `[4,4,4]` | > 0, ≤ 10000, step 0.1, m | **Size.** The box size. (required) |
| `effects[].parameters` | list of objects, ≤ 32 items |  |  | **Exposed parameters.** Up to 32 parameters the systems read (Parameter nodes); objects may override the public ones. |
| `effects[].parameters[].key` | string, identifier, 1–32 chars |  |  | **Key.** The name Parameter nodes and overrides use. (required; format identifier) |
| `effects[].parameters[].type` | enum: `float`, `vec3`, `color` | `"float"` |  | **Type.** The value type. (required) |
| `effects[].parameters[].default` | JSON (typed by effectParameter) |  |  | **Default.** The effect's own value (a number, 3 numbers or "#rrggbb"). (required) |
| `effects[].parameters[].min` | number |  |  | **Min.** The lowest value, within ±1e6 (numbers and vectors). (applies when `type` is `float` or `vec3`) |
| `effects[].parameters[].max` | number |  |  | **Max.** The highest value, within ±1e6 and at least min (numbers and vectors). (applies when `type` is `float` or `vec3`) |
| `effects[].parameters[].visibility` | enum: `public`, `private` | `"public"` |  | **Visibility.** Public: objects may override it. Private: the effect's value only. (stored only when not the default) |
| `effects[].parameters[].label` | string, 1–64 chars |  |  | **Label.** Shown instead of the key. |
| `effects[].parameters[].group` | string, 1–64 chars |  |  | **Group.** A foldable group in the Inspector. |
| `effects[].parameters[].tooltip` | string, 1–256 chars |  |  | **Tooltip.** Help text. |
| `effects[].systems` | list of objects, ≤ 16 items | `[]` |  | **Systems.** Up to 16 particle systems, in evaluation order. (required) |
| `effects[].systems[].systemId` | string, id, 1–64 chars |  |  | **Id.** The stable system id (unique in the effect). (required; written by a tool; format id) |
| `effects[].systems[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the Effect tab. (required; format name) |
| `effects[].systems[].maxParticles` | int | `1000` | 1 – 1048576, step 1 | **Max particles.** The most living particles (executors may cap lower; the CPU fallback does). (required) |
| `effects[].systems[].space` | enum: `local`, `world` | `"local"` |  | **Simulation space.** Local: particles move with the object. World: they stay where they were born. (required) |
| `effects[].systems[].graph` | JSON |  |  | **Graph.** The system graph (graph kind "effect": Spawn, Initialize, Update and Output chains), edited in the Effect tab with graph edits. (required; written by a tool) |

<a id="content-scriptLibraries"></a>
## scriptLibraries — Script libraries

Shared TypeScript and JSON modules every script can import as @lib/<id>.

- In every project: no
- Written by: [`setScriptLibrary`](ops-detail-s-w.md#op-setScriptLibrary), [`deleteScriptLibrary`](ops-detail-a-s.md#op-deleteScriptLibrary)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `scriptLibraries` | list of JSON: `ScriptLibrary` ([ScriptLibrary](types-p-u.md#type-script-library)) | `[]` |  | **Script libraries.** The project's libraries (each its own file). |

<a id="content-voxelKits"></a>
## voxelKits — Voxel kits

The detail pieces a material type (wood, stone, …) draws a voxel world's edges, corners, roof edges, damage and material seams with, as slots: every case is a slot, filled with one or more weighted meshes each with a cube rotation (drawn in the near ring only), or left empty (plain voxel edges). One texture set a kit (its models' own, or a project material it names), a jitter for every piece, and the game's own data. Shipped whole with the build; the engine never reads the game data.

- In every project: no
- Written by: [`setVoxelKit`](ops-detail-s-w.md#op-setVoxelKit), [`deleteVoxelKit`](ops-detail-a-s.md#op-deleteVoxelKit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `voxelKits` | list of objects | `[]` |  | **Voxel kits.** The project's voxel kits (each its own file). |
| `voxelKits[].kitFormat` | int | `1` | 1 – 2, step 1 | **Format.** The kit record's format (1, or 2 for a kit naming a material: written at the lowest that holds its fields); a newer one is refused. (required; written by a tool) |
| `voxelKits[].voxelKitId` | string, id, 1–64 chars |  |  | **Id.** The stable voxel kit id. (required; format id) |
| `voxelKits[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the project window. (required; format name) |
| `voxelKits[].version` | int | `1` | ≥ 1, step 1 | **Version.** The kit's own revision (a positive integer its author moves). (required) |
| `voxelKits[].materialType` | string, id, 1–64 chars |  |  | **Material type.** The material type the kit dresses (wood, stone, …): every material of the type shares its pieces. (required; format id) |
| `voxelKits[].materials` | list of int, distinct |  |  | **Materials.** Test binding: the voxel material ids (1-4095) the kit applies to, until materials name their kit. |
| `voxelKits[].slots` | JSON: `Record<string, VoxelKitSlot>` ([VoxelKitSlot](types-u-w.md#type-voxel-kit-slot)) |  |  | **Slots.** {caseId: {meshes: [{mesh, rotation?, weight?, mirror?}, …], gameData?}}: a slot a case of the case catalogue (edge-out-top, edge-out-vertical, edge-out-bottom, edge-in-top, edge-in-vertical, edge-in-bottom, corner-out-top, corner-out-bottom, corner-in-top, corner-in-bottom, roof-ridge, roof-eave, roof-gable, roof-hip, roof-valley, damage-stage-2, damage-stage-3, seam-horizontal, seam-vertical), every one optional (left out: nothing drawn); a seam slot dresses the line where two materials of one role meet on a flat wall, from each of the two materials' kits that fills it (both draw where both do: Problems names the place); a mesh is {assetId, digest (the GLB's SHA-256), node?}; rotation one of the 24 cube rotations 0-23 (absent 0); weight in (0, 1000], absent 1; mirror true draws it mirrored across its case's run (a handed piece's other hand). Which mesh a piece draws follows the project's voxel detail seed. (required) |
| `voxelKits[].jitter` | number | `1` | 0 – 4, step 0.05 | **Jitter.** How far every piece moves into the solid and twists, as a share of the engine's stagger (1: 1/64-1/32 cell in, up to 2°; 0: on the lattice; at most 4). |
| `voxelKits[].trimLayout` | string, id, 1–64 chars |  |  | **Trim layout.** The trim layout the pieces' UVs follow (absent: the kit uses no trim sheet, or its own sheet layout). (format id) |
| `voxelKits[].sheetLayout` | JSON: `VoxelKitSheetLayout` ([VoxelKitSheetLayout](types-u-w.md#type-voxel-kit-sheet-layout)) |  |  | **Sheet layout.** The kit's own sheet instead of a named trim layout: {size (16-16384 px a side), pxPerMetre, regions: [{id, kind: field\|strip\|profiled\|cap, metres, y: [top, end), x?: [left, end) (caps only)}]}; its strips get world-anchored U and the kit check reads its regions. Voxel faces keep the 4 × 4 m tiling textures. |
| `voxelKits[].material` | material id |  |  | **Material.** The project material whose texture set every piece draws (its colour, normal and ORM maps, colour, roughness and metalness), so the pieces' models need no images of their own. Absent: each piece draws its model's own material. |
| `voxelKits[].gameData` | JSON |  |  | **Game data.** The game's own data for the kit (break, sound, physics defaults …): JSON nested at most 32 deep, shipped as it is, never read by the engine. |

<a id="content-dressings"></a>
## dressings — Scatters

What grows on voxel materials: a scatter (stored as a dressing) is an ordered list of species entries (a model, a class, a density, how its copies are spaced, sized, turned and leaned, a seed and the conditions where it grows). A voxel material names one (voxel.dressing); a material instance names another to vary the density or the plants. The cover class is made near the camera from the voxels and never stored; the large class is placed by the editor, stored by tile and stamped into the world.

- In every project: no
- Written by: [`setDressing`](ops-detail-s-w.md#op-setDressing), [`deleteDressing`](ops-detail-a-s.md#op-deleteDressing)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `dressings` | list of objects | `[]` |  | **Scatters.** The project's scatters (each its own file). |
| `dressings[].dressingFormat` | int | `1` | 1 – 1, step 1 | **Format.** The scatter record's format (1); a newer one is refused. (required; written by a tool) |
| `dressings[].dressingId` | string, id, 1–64 chars |  |  | **Id.** The stable scatter id. (required; format id) |
| `dressings[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the project window. (required; format name) |
| `dressings[].species` | list of objects | `[]` |  | **Species.** The species entries, in order (an entry's place in the list is part of its seed: moving it moves its plants). (required) |
| `dressings[].species[].model` | string, id, 1–64 chars |  |  | **Model.** The model asset placed. (required; format id) |
| `dressings[].species[].piece` | string, 1–128 chars |  |  | **Piece.** One piece of the model's file (the base name of its top-level <piece>_LOD<n> nodes; absent: the whole file): a kit of many cards or rocks dresses the ground a piece at a time. A piece the file does not hold is refused. |
| `dressings[].species[].class` | enum: `cover`, `large` | `"cover"` |  | **Class.** cover: grass, flowers, reeds, pebbles, made near the camera from the voxels and never stored. large: trees, bushes, boulders; placed by the editor, stored by tile and stamped into the world. (required) |
| `dressings[].species[].density` | number | `1` | 0.0001 – 100, step 0.1 | **Density.** Candidates per m² (each kept where its conditions hold fully). (required) |
| `dressings[].species[].spacing` | number |  | 0 – 100, step 0.1, m | **Spacing.** Metres kept between the entry's copies (absent: 0; a cover species at most 8, a large one 100). |
| `dressings[].species[].clearOthers` | number |  | 0 – 100, step 0.1, m | **Clear others.** Metres other species' plants keep from this species' plants (absent: 0; a cover species at most 8, a large one 100). Of two plants of different species closer than the larger of their two distances, the one whose species keeps more stays (equal: the earlier species, large before cover, then the dressings' order and the list's); each is judged against the other's own placement, so no clearing chains. Cover reads a large plant from its stamped solid cells (its model's _COL parts: the trunk), measured from them; grass keeps off a trunk by the tree's distance or its own, whichever is more. |
| `dressings[].species[].scale` | JSON: `[number, number]` () |  |  | **Scale.** [min, max]: a random uniform scale between them (0.01-100; absent [1, 1]). |
| `dressings[].species[].yaw` | number |  | 0 – 360, step 1, deg | **Yaw.** A random turn about up, 0 to this many degrees (absent: 360); with hang, the spread round the fall line (absent: 0). |
| `dressings[].species[].align` | number |  | 0 – 1, step 0.05 | **Align.** 0 upright, 1 along the ground's normal (absent: 0). |
| `dressings[].species[].hang` | enum: `+x`, `-x`, `+z`, `-z` |  |  | **Hang.** Cover only: the model axis turned down the fall line of the ground under each plant (vines, moss curtains, icicles down a cliff; with align 1 the axis lies along the face). With it, yaw is a spread round the fall line, half either way (absent: 0); on level ground, which has no fall line, a plant turns at random. Absent: turned at random by yaw. Refused on a large species. (applies when `class` is `cover`) |
| `dressings[].species[].float` | bool | `false` |  | **Float.** Cover only: each plant stands on the surface of the liquid over its ground, level (lily pads, duckweed, floating leaves and litter), where its conditions hold (waterDepth picks the depths); on dry ground it stands on the ground. Absent: on the ground, under any liquid. Refused on a large species. (applies when `class` is `cover`) |
| `dressings[].species[].sink` | number |  | -100 – 100, step 0.05, m | **Sink.** Metres each plant is lowered into its ground (absent: 0; a large plant's foot is placed lowered). |
| `dressings[].species[].seed` | int |  | step 1 | **Seed.** Picks the entry's jitter, sizes and turns, with its place in the list (absent: 0). |
| `dressings[].species[].conditions` | JSON: `DressingConditions` ([DressingConditions](types-a-g.md#type-dressing-conditions)) |  |  | **Conditions.** Where it grows, each left out meaning any: {material?: [voxel ids], role?: [terrain \| wall \| floor \| roof \| foundation \| stair \| pillar], slope?: range in degrees (0-90), height?: range in metres, sky?: true (open sky only) \| false (under cover only), wetness?: range 0-7, waterDepth?: range in metres of liquid standing on the surface (0: dry), materialEdge?: range in metres to the nearest surface of another material, construction?: range in metres to the nearest built cell (both distances 0-8: 8 also means none nearer), noise?: range 0-1 over value noise with {scale (metres, 0.01-100000), seed?}, area?: [{grow: inside \| outside, min: [x, y, z], max: [x, y, z]}] boxes in world metres (it grows only in its inside boxes, when it lists any, and never in an outside box)}. A range is {min?, max?, fade?}: 1 inside, fading to 0 over fade past an end; a species grows at the product of its conditions as a share of its density. |
| `dressings[].species[].castShadow` | bool | `false` |  | **Casts shadow.** Large only: the plants cast the key light's shadow (absent: false). Ground cover never casts; the field on a cover species is refused. (applies when `class` is `large`) |
| `dressings[].species[].shadowDistance` | number |  | 1 – 10000, step 1, m | **Shadow distance.** Large only, with castShadow: only plants within this many metres of the camera cast (absent: every drawn plant; the Scatter card writes 40 m when it turns shadows on). (applies when `class` is `large` and `castShadow` is `true`) |
| `dressings[].species[].blobShadow` | number |  | 0.05 – 100, step 0.05, m | **Blob shadow.** Large only: a soft dark disc of this radius (metres at the plant's scale) on the ground under each plant near the camera, a contact shadow without a shadow map (absent: none). (applies when `class` is `large`) |
| `dressings[].species[].impostorSize` | number |  | 0.0001 – 1, step 0.005 | **Impostor size.** Large only: a plant smaller on screen than this share of the view's height is drawn as an octahedral impostor, one quad baked from the model (absent: its meshes all the way). (applies when `class` is `large`) |
| `dressings[].species[].coverDistance` | number |  | 1 – 10000, step 1, m | **Cover distance.** Cover only: metres from the camera the cover reaches, thinning out to nothing there (absent: 40). (applies when `class` is `cover`) |
| `dressings[].species[].bendAway` | number |  | 0 – 4, step 0.1 | **Bend away.** How readily the plants give way to passing subjects, a factor on each one's push (0: never; absent: 1). Only a foliage material bends. |

<a id="content-materialProfiles"></a>
## materialProfiles — Physical profiles

Shared physics (and the game's defaults as game data) materials name instead of repeating them. The engine has Earth, Glass, Lava, Metal, Stone, Water, Wood; a project profile with one of their ids overrides the fields it sets.

- In every project: no
- Written by: [`setMaterialProfile`](ops-detail-s-w.md#op-setMaterialProfile), [`deleteMaterialProfile`](ops-detail-a-s.md#op-deleteMaterialProfile)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `materialProfiles` | list of objects | `[]` |  | **Physical profiles.** The project's profiles. |
| `materialProfiles[].profileId` | string, id, 1–64 chars |  |  | **Id.** The stable profile id (an engine profile's id overrides it). (required; format id) |
| `materialProfiles[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in pickers. (required; format name) |
| `materialProfiles[].density` | number |  | > 0, ≤ 30000, step 10, kg/m³ | **Density.** Mass density. |
| `materialProfiles[].friction` | number |  | 0 – 4, step 0.05 | **Friction.** Friction coefficient (0: ice-smooth). |
| `materialProfiles[].restitution` | number |  | 0 – 1, step 0.05 | **Restitution.** Bounciness (0: none, 1: perfectly elastic). |
| `materialProfiles[].flowRate` | number |  | 0 – 100, step 0.05 | **Flow rate.** How fast a liquid spreads, relative to water (1); solids leave it out. |
| `materialProfiles[].gameData` | JSON |  |  | **Game data.** The game's defaults for every material of the profile (footstep sound, break tags …): JSON nested at most 32 deep, never read by the engine; a material's own keys override them. |

<a id="content-uiDocuments"></a>
## uiDocuments — UI documents

HUDs, menus and screens drawn by the game over the view (widget trees bound to script values).

- In every project: no
- Written by: [`setUiDocument`](ops-detail-s-w.md#op-setUiDocument), [`deleteUiDocument`](ops-detail-a-s.md#op-deleteUiDocument)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `uiDocuments` | list of JSON: `UiDocument` ([UiDocument](types-p-u.md#type-ui-document)) | `[]` |  | **UI documents.** The project's documents (each its own file). |

<a id="content-modes"></a>
## modes — Game modes

Named states of the running game: the input maps, camera, UI documents and ticking behavior groups of each, switched in one transition without a scene load (explore and tactical, on foot and driving, build and play…). The first mode is the one a run starts in.

- In every project: no
- Written by: [`setModes`](ops-detail-s-w.md#op-setModes)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `modes` | list of objects | `[]` |  | **Game modes.** The first is the start mode. |
| `modes[].modeId` | string, id, 1–64 chars |  |  | **Id.** Scripts (ctx.modes.switch) and UI mode actions name it. (required; format id) |
| `modes[].name` | string, 1–64 chars |  |  | **Name.** Shown in the editor and the Play toolbar. (required) |
| `modes[].inputMaps` | list of inputMap id, distinct |  |  | **Input maps.** The input maps active in the mode (absent: every map). Actions of other maps read as released. |
| `modes[].camera` | object id (with `virtualCamera`), any scene |  |  | **Camera.** A virtual camera that is live while the mode is, over the priorities (absent: the priority rule). |
| `modes[].ui` | list of uiDocument id, distinct |  |  | **UI documents.** Shown while the mode is active, hidden when it ends. |
| `modes[].groups` | list of behaviorGroup id, distinct |  |  | **Ticking groups.** The behavior groups whose scripts run (absent: every group). The other groups pause. |
| `modes[].ungrouped` | enum: `tick`, `pause` | `"tick"` |  | **Ungrouped behaviors.** Behaviors of objects without a behavior group. |
| `modes[].pause` | bool | `true` |  | **Pause allowed.** The engine pause (the pause key, a pause button) may be used in this mode. |
| `modes[].pauseScreen` | uiDocument id |  |  | **Pause screen.** A UI document drawn while the game is paused in this mode (absent: the engine's pause panel). |
| `modes[].timeScale` | number | `1` | 0.1 – 4, step 0.05 | **Time scale.** Simulation speed: fewer or more fixed steps per second (each step unchanged). |
| `modes[].physics` | enum: `run`, `hold` | `"run"` |  | **Physics.** Physics, the character, movers and triggers step (run) or stand still (hold). |
| `modes[].enter` | object |  |  | **Transition in.** How entering this mode looks (a script's switch may pass its own). |
| `modes[].enter.blend` | enum: `cut`, `linear`, `eased` |  |  | **Camera blend.** How the view moves to the mode's camera (absent: the camera's own blend). |
| `modes[].enter.blendTime` | number |  | 0 – 30, step 0.05, s | **Blend time.** Seconds of the camera blend (absent: the camera's own). |
| `modes[].enter.fade` | uiDocument id |  |  | **Fade document.** A UI document shown from the switch for the fade time — its show and hide tweens are the fade. |
| `modes[].enter.fadeTime` | number | `0.5` | 0.05 – 10, step 0.05, s | **Fade time.** Seconds the fade document stays. |

<a id="content-behaviorGroups"></a>
## behaviorGroups — Behavior groups

Names an object's behavior can belong to (its Behavior group component); a game mode lists the groups that tick while it is active.

- In every project: no
- Written by: [`setBehaviorGroups`](ops-detail-a-s.md#op-setBehaviorGroups)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `behaviorGroups` | list of string, identifier, 1–32 chars, distinct | `[]` |  | **Behavior groups.** The group names. |

<a id="content-shell"></a>
## shell — Game shell

The menus around the game and its HUD, drawn with the project's UI documents: a title before play, pause, settings, controls (rebinding) and the save and load screens (project saves), the HUD shown while playing, and the game's scenes in order.

- In every project: no
- Written by: [`setShell`](ops-detail-s-w.md#op-setShell)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `screens` | object |  |  | **Screens.** The UI document drawn for each shell screen. Its buttons use the engine actions: resume, continue, back, open a screen, save or load a slot, set a setting, rebind, next scene (deprecated), load, unload or reload a scene. |
| `screens.title` | uiDocument id |  |  | **Title.** Shown before play (the game waits behind it); absent: the game starts at once. |
| `screens.pause` | uiDocument id |  |  | **Pause.** Shown while paused (absent: the engine's pause panel, with Resume only). |
| `screens.settings` | uiDocument id |  |  | **Settings.** Opened by the settings or open action (volumes, quality). |
| `screens.controls` | uiDocument id |  |  | **Controls.** The rebinding screen (rebind actions; $flow.input lists the actions and their keys). |
| `screens.save` | uiDocument id |  |  | **Save.** Save slots (project saves; $flow.saves lists them). |
| `screens.load` | uiDocument id |  |  | **Load.** Load slots (project saves). |
| `simulate` | object |  |  | **While shown.** What runs under each screen: the engine pause (no steps), or the scripts outside behavior groups (physics and grouped scripts held) — a title or menu its scripts animate. |
| `simulate.title` | enum: `pause`, `scripts` | `"pause"` |  | **Title.** What runs while the title screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.pause` | enum: `pause`, `scripts` | `"pause"` |  | **Pause.** What runs while the pause screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.settings` | enum: `pause`, `scripts` | `"pause"` |  | **Settings.** What runs while the settings screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.controls` | enum: `pause`, `scripts` | `"pause"` |  | **Controls.** What runs while the controls screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.save` | enum: `pause`, `scripts` | `"pause"` |  | **Save.** What runs while the save screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `simulate.load` | enum: `pause`, `scripts` | `"pause"` |  | **Load.** What runs while the load screen shows. (choices: `pause` = Pause, `scripts` = Scripts run) |
| `hud` | list of uiDocument id, distinct |  |  | **HUD.** UI documents shown while the game plays (hidden behind the menus); bind to $flow.counters, $flow.health, $flow.prompts or script values. As many as the game needs, drawn in list order (later ones on top). |
| `scenes` | list of objects |  |  | **Scene list.** The game's scenes in order, each with the spawn a kept player arrives at when it loads. Next scene (deprecated) moves along it. |
| `scenes[].scene` | scene id |  |  | **Scene.** A scene of the project. (required) |
| `scenes[].spawn` | object id (with `playerSpawn`), any scene |  |  | **Spawn.** The player spawn the character starts at (in that scene; absent: it stays where it is). |
| `scenes[].fade` | number |  | 0 – 5, step 0.05 | **Fade.** Seconds the view fades out before a move to this scene and back in after it (absent or 0: no fade; the previous scene stays in view until this one is drawn). |
| `scenes[].fadeColor` | color |  |  | **Fade colour.** The colour the view fades to (absent: black). |
| `pause` | bool | `true` |  | **Pause allowed.** The pause input opens the pause screen. |
| `status` | bool | `false` |  | **Status line.** A small debug line: the shell screen, the listed scene and the input prompts. |

<a id="content-eventCues"></a>
## eventCues — Event sounds

Sounds the game plays when a signal is sent or an event happens (a trigger entered, something collected, damaged, touched…), by name.

- In every project: no
- Written by: [`setEventCues`](ops-detail-s-w.md#op-setEventCues)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `eventCues` | list of objects | `[]` |  | **Event sounds.** One row per signal or event that plays a sound. |
| `eventCues[].on` | enum: `signal`, `event` | `"signal"` |  | **On.** A signal (by its name) or an event scripts see in ctx.events (by its type: enter, exit, collected, damaged, died, contact…, or an animator clip event's name). (required) |
| `eventCues[].name` | string, 1–64 chars | `"trigger"` |  | **Name.** The signal's name, or the event's type or name. (required) |
| `eventCues[].entity` | object id, any scene |  |  | **Object.** Only this object's events (absent: any object's). (applies when `on` is `event`) |
| `eventCues[].assetId` | asset id (audio) |  |  | **Sound.** The audio asset played. (required) |
| `eventCues[].volume` | number | `1` | 0 – 1, step 0.05 | **Volume.** How loud (0–1). |
| `eventCues[].bus` | enum: `sfx`, `music`, `voice`, `ui` | `"sfx"` |  | **Bus.** The mixer bus it plays on. |
| `eventCues[].maxLateMs` | int | `500` | 0 – 60000, step 1, ms | **Late by at most.** When its file is not loaded yet, it still starts this long after the event; later it is dropped. |

<a id="content-uiThemes"></a>
## uiThemes — UI themes

Named styles and icons UI documents share.

- In every project: no
- Written by: [`setUiTheme`](ops-detail-s-w.md#op-setUiTheme), [`deleteUiTheme`](ops-detail-a-s.md#op-deleteUiTheme)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `uiThemes` | list of JSON: `UiTheme` ([UiTheme](types-p-u.md#type-ui-theme)) | `[]` |  | **UI themes.** The project's themes (each its own file). |

<a id="content-dialogues"></a>
## dialogues — Dialogues

Conversations: node graphs of lines (speaker, expression, text, voice clip), choices, conditions and effects, signals and jumps.

- In every project: no
- Written by: [`setDialogue`](ops-detail-a-s.md#op-setDialogue), [`deleteDialogue`](ops-detail-a-s.md#op-deleteDialogue), [`graphEdit`](ops-detail-a-s.md#op-graphEdit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `dialogues` | list of JSON: `DialogueDocument` ([DialogueDocument](types-a-g.md#type-dialogue-document)) | `[]` |  | **Dialogues.** The project's conversations (each its own file). |

<a id="content-speakers"></a>
## speakers — Speakers

Who speaks in conversations: name, name-plate colour, portraits per expression, voice profile, text blip.

- In every project: no
- Written by: [`setSpeaker`](ops-detail-s-w.md#op-setSpeaker), [`deleteSpeaker`](ops-detail-a-s.md#op-deleteSpeaker)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `speakers` | list of JSON: `DialogueSpeaker` ([DialogueSpeaker](types-a-g.md#type-dialogue-speaker)) | `[]` |  | **Speakers.** The project's speakers. |

<a id="content-dialogueSettings"></a>
## dialogueSettings — Dialogue settings

Text speed, auto-advance and its delay, the music/SFX duck under a voice, the backlog length, the dialogue UI document and theme.

- In every project: no
- Written by: [`setDialogueSettings`](ops-detail-s-w.md#op-setDialogueSettings)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `value` | JSON: `DialogueSettings` ([DialogueSettings](types-a-g.md#type-dialogue-settings)) |  |  | **Dialogue settings.** { textSpeed? (chars/s, 0 instant), autoAdvance?, autoDelay? (s), duck? (0–1), backlog? (1–100), document? (uiDocumentId), theme? (uiThemeId), voiceMaxLateMs? (ms a voice whose file is not loaded may still start late; 1000) }. (written by a tool) |

<a id="content-timelines"></a>
## timelines — Timelines

Sequences of camera cuts, moves, animation, sound, dialogue, effects, signals and fades on a time ruler, played by scripts or signals.

- In every project: no
- Written by: [`setTimeline`](ops-detail-s-w.md#op-setTimeline), [`deleteTimeline`](ops-detail-a-s.md#op-deleteTimeline)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `timelines` | list of JSON: `TimelineAsset` ([TimelineAsset](types-p-u.md#type-timeline-asset)) | `[]` |  | **Timelines.** The project's timelines (each its own file). |

<a id="content-graphs"></a>
## graphs — Graphs

Standalone node graphs, edited in the graph editor.

- In every project: no
- Written by: [`setGraph`](ops-detail-s-w.md#op-setGraph), [`deleteGraph`](ops-detail-a-s.md#op-deleteGraph), [`graphEdit`](ops-detail-a-s.md#op-graphEdit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `graphs` | list of JSON: `GraphDocument` ([GraphDocument](types-g-p.md#type-graph-document)) | `[]` |  | **Graphs.** The project's graphs (each its own file). |

<a id="content-tags"></a>
## tags — Tags

Named tag bits objects carry.

- In every project: no
- Written by: [`setTags`](ops-detail-s-w.md#op-setTags)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `tags` | list of objects, ≤ 32 items | `[]` |  | **Tags.** Up to 32 tags. |
| `tags[].bit` | int |  | 0 – 31, step 1 | **Bit.** The bit (0–31). (required) |
| `tags[].name` | string, identifier, 1–32 chars |  |  | **Name.** A letter, then letters, digits, _ or - (unique ignoring case). (required; format identifier) |
