# Content documents (animators to modes)

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The project's content blocks and their fields. Paths with `[]` are list items and `{}` map values.

<a id="content-animators"></a>
## animators — Animator controllers

State machines for model animation.

- In every project: no
- Written by: [`setAnimator`](ops-detail-r-w.md#op-setAnimator), [`deleteAnimator`](ops-detail-a-r.md#op-deleteAnimator)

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
| `animators[].states[].motion` | object |  |  | **Motion.** A clip, a blend tree or motion matching. (required) |
| `animators[].states[].motion.kind` | enum: `clip`, `blend1d`, `match` | `"clip"` |  | **Motion.** What plays. (required; choices: `clip` = Clip, `blend1d` = Blend tree (1D), `match` = Motion matching) |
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
| `animators[].states[].motion.clips` | list of objects, 1–1024 items |  |  | **Clips.** 1–1024 clips of recorded movement that goes somewhere: standing, starting, walking, running, turning, stopping. The state finds the moment in them that goes on best along the way the object is going, several times a second. Clips of jumps and climbs are for what their use says. (required; applies when `kind` is `match`) |
| `animators[].states[].motion.clips[].assetId` | asset id (model) |  |  | **Model.** The model the clip is in. (required) |
| `animators[].states[].motion.clips[].clip` | clip id |  |  | **Clip.** The clip name. (required) |
| `animators[].states[].motion.clips[].duration` | number |  | 0.001 – 600, s | **Length.** The clip length (read from the file). (required; written by a tool) |
| `animators[].states[].motion.clips[].use` | enum: `crouch`, `prone`, `pushed`, `air`, `grab`, `hang`, `corner`, `climbUp`, `jumpUp`, `leap`, `wall`, `vault` |  |  | **Used for.** What the character does while the clip may play: how low it is, that somebody pushed it, that it is in the air, or what its hands do (its controller's climbing and vaulting). Of the clips for the same thing the one plays that goes on best from the pose and goes the same way. Absent: it goes about on its feet; a jump in such a clip is found and kept for the air. (choices: `crouch` = Crouched, `prone` = Lying down, `pushed` = Pushed off balance, `air` = In the air, `grab` = Grab an edge, `hang` = Hang, move along, `corner` = Round a corner, `climbUp` = Climb up, `jumpUp` = Jump up to a hold, `leap` = Leap to the next hold, `wall` = Climb a wall, `vault` = Vault) |
| `animators[].states[].motion.root` | string, boneName, 1–128 chars |  |  | **Travel bone.** The bone that carries the clips over the ground: a root bone made for it, or the hips. Absent: the topmost one that goes anywhere in them. (applies when `kind` is `match`; format boneName) |
| `animators[].states[].motion.feet` | list of string, boneName, 1–128 chars, 2 items, distinct |  |  | **Feet.** The left and the right foot. Absent: found by the bones' names. (applies when `kind` is `match`) |
| `animators[].states[].motion.blend` | number | `0.2` | 0 – 2, step 0.05, s | **Fade.** Seconds a change of clip takes. (applies when `kind` is `match`) |
| `animators[].states[].motion.plantFeet` | bool | `true` |  | **Plant feet.** Feet that stand are held on their spots, and the legs bend to reach them. (applies when `kind` is `match`) |
| `animators[].states[].speed` | number | `1` | 0 – 10, step 0.05, × | **Speed.** Playback speed (× the speed parameter when set). (required) |
| `animators[].states[].speedParameter` | animatorParameter id (float) |  |  | **Speed parameter.** A float parameter the speed is multiplied by. |
| `animators[].states[].timeParameter` | animatorParameter id (float) |  |  | **Time parameter.** A float parameter that is the time in its clips (0: their start, 1: their end), in place of time passing at the speed. |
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
| `animators[].layers[].states[].timeParameter` | animatorParameter id (float) |  |  | **Time parameter.** A float parameter that is the time in its clips (0: their start, 1: their end), in place of time passing at the speed. |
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
- Written by: [`setEffect`](ops-detail-r-w.md#op-setEffect), [`deleteEffect`](ops-detail-a-r.md#op-deleteEffect), [`renameEffect`](ops-detail-a-r.md#op-renameEffect), [`graphEdit`](ops-detail-a-r.md#op-graphEdit)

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
- Written by: [`setScriptLibrary`](ops-detail-r-w.md#op-setScriptLibrary), [`deleteScriptLibrary`](ops-detail-a-r.md#op-deleteScriptLibrary)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `scriptLibraries` | list of JSON: `ScriptLibrary` ([ScriptLibrary](types-p-s.md#type-script-library)) | `[]` |  | **Script libraries.** The project's libraries (each its own file). |

<a id="content-voxelKits"></a>
## voxelKits — Voxel kits

The detail pieces a material type (wood, stone, …) draws a voxel world's edges, corners, roof edges, damage and material seams with, as slots: every case is a slot, filled with one or more weighted meshes each with a cube rotation (drawn in the near ring only), or left empty (plain voxel edges). One texture set a kit (its models' own, or a project material it names), a jitter for every piece, and the game's own data. Shipped whole with the build; the engine never reads the game data.

- In every project: no
- Written by: [`setVoxelKit`](ops-detail-r-w.md#op-setVoxelKit), [`deleteVoxelKit`](ops-detail-a-r.md#op-deleteVoxelKit)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `voxelKits` | list of objects | `[]` |  | **Voxel kits.** The project's voxel kits (each its own file). |
| `voxelKits[].kitFormat` | int | `1` | 1 – 2, step 1 | **Format.** The kit record's format (1, or 2 for a kit naming a material: written at the lowest that holds its fields); a newer one is refused. (required; written by a tool) |
| `voxelKits[].voxelKitId` | string, id, 1–64 chars |  |  | **Id.** The stable voxel kit id. (required; format id) |
| `voxelKits[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the project window. (required; format name) |
| `voxelKits[].version` | int | `1` | ≥ 1, step 1 | **Version.** The kit's own revision (a positive integer its author moves). (required) |
| `voxelKits[].materialType` | string, id, 1–64 chars |  |  | **Material type.** The material type the kit dresses (wood, stone, …): every material of the type shares its pieces. (required; format id) |
| `voxelKits[].materials` | list of int, distinct |  |  | **Materials.** Test binding: the voxel material ids (1-4095) the kit applies to, until materials name their kit. |
| `voxelKits[].slots` | JSON: `Record<string, VoxelKitSlot>` ([VoxelKitSlot](types-s-w.md#type-voxel-kit-slot)) |  |  | **Slots.** {caseId: {meshes: [{mesh, rotation?, weight?, mirror?}, …], gameData?}}: a slot a case of the case catalogue (edge-out-top, edge-out-vertical, edge-out-bottom, edge-in-top, edge-in-vertical, edge-in-bottom, corner-out-top, corner-out-bottom, corner-in-top, corner-in-bottom, roof-ridge, roof-eave, roof-gable, roof-hip, roof-valley, damage-stage-2, damage-stage-3, seam-horizontal, seam-vertical), every one optional (left out: nothing drawn); a seam slot dresses the line where two materials of one role meet on a flat wall, from each of the two materials' kits that fills it (both draw where both do: Problems names the place); a mesh is {assetId, digest (the GLB's SHA-256), node?}; rotation one of the 24 cube rotations 0-23 (absent 0); weight in (0, 1000], absent 1; mirror true draws it mirrored across its case's run (a handed piece's other hand). Which mesh a piece draws follows the project's voxel detail seed. (required) |
| `voxelKits[].jitter` | number | `1` | 0 – 4, step 0.05 | **Jitter.** How far every piece moves into the solid and twists, as a share of the engine's stagger (1: 1/64-1/32 cell in, up to 2°; 0: on the lattice; at most 4). |
| `voxelKits[].trimLayout` | string, id, 1–64 chars |  |  | **Trim layout.** The trim layout the pieces' UVs follow (absent: the kit uses no trim sheet, or its own sheet layout). (format id) |
| `voxelKits[].sheetLayout` | JSON: `VoxelKitSheetLayout` ([VoxelKitSheetLayout](types-s-w.md#type-voxel-kit-sheet-layout)) |  |  | **Sheet layout.** The kit's own sheet instead of a named trim layout: {size (16-16384 px a side), pxPerMetre, regions: [{id, kind: field\|strip\|profiled\|cap, metres, y: [top, end), x?: [left, end) (caps only)}]}; its strips get world-anchored U and the kit check reads its regions. Voxel faces keep the 4 × 4 m tiling textures. |
| `voxelKits[].material` | material id |  |  | **Material.** The project material whose texture set every piece draws (its colour, normal and ORM maps, colour, roughness and metalness), so the pieces' models need no images of their own. Absent: each piece draws its model's own material. |
| `voxelKits[].gameData` | JSON |  |  | **Game data.** The game's own data for the kit (break, sound, physics defaults …): JSON nested at most 32 deep, shipped as it is, never read by the engine. |

<a id="content-dressings"></a>
## dressings — Scatters

What grows on voxel materials: a scatter (stored as a dressing) is an ordered list of species entries (a model, a class, a density, how its copies are spaced, sized, turned and leaned, a seed and the conditions where it grows). A voxel material names one (voxel.dressing); a material instance names another to vary the density or the plants. The cover class is made near the camera from the voxels and never stored; the large class is placed by the editor, stored by tile and stamped into the world.

- In every project: no
- Written by: [`setDressing`](ops-detail-r-w.md#op-setDressing), [`deleteDressing`](ops-detail-a-r.md#op-deleteDressing)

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
| `dressings[].species[].conditions` | JSON: `DressingConditions` ([DressingConditions](types-a-f.md#type-dressing-conditions)) |  |  | **Conditions.** Where it grows, each left out meaning any: {material?: [voxel ids], role?: [terrain \| wall \| floor \| roof \| foundation \| stair \| pillar], slope?: range in degrees (0-90), height?: range in metres, sky?: true (open sky only) \| false (under cover only), wetness?: range 0-7, waterDepth?: range in metres of liquid standing on the surface (0: dry), materialEdge?: range in metres to the nearest surface of another material, construction?: range in metres to the nearest built cell (both distances 0-8: 8 also means none nearer), noise?: range 0-1 over value noise with {scale (metres, 0.01-100000), seed?}, area?: [{grow: inside \| outside, min: [x, y, z], max: [x, y, z]}] boxes in world metres (it grows only in its inside boxes, when it lists any, and never in an outside box)}. A range is {min?, max?, fade?}: 1 inside, fading to 0 over fade past an end; a species grows at the product of its conditions as a share of its density. |
| `dressings[].species[].castShadow` | bool | `false` |  | **Casts shadow.** Large only: the plants cast the key light's shadow (absent: false). Ground cover never casts; the field on a cover species is refused. (applies when `class` is `large`) |
| `dressings[].species[].shadowDistance` | number |  | 1 – 10000, step 1, m | **Shadow distance.** Large only, with castShadow: only plants within this many metres of the camera cast (absent: every drawn plant; the Scatter card writes 40 m when it turns shadows on). (applies when `class` is `large` and `castShadow` is `true`) |
| `dressings[].species[].blobShadow` | number |  | 0.05 – 100, step 0.05, m | **Blob shadow.** Large only: a soft dark disc of this radius (metres at the plant's scale) on the ground under each plant near the camera, a contact shadow without a shadow map (absent: none). (applies when `class` is `large`) |
| `dressings[].species[].impostorSize` | number |  | 0.0001 – 1, step 0.005 | **Impostor size.** Large only: a plant smaller on screen than this share of the view's height is drawn as an octahedral impostor, one quad baked from the model (absent: its meshes all the way). (applies when `class` is `large`) |
| `dressings[].species[].coverDistance` | number |  | 1 – 10000, step 1, m | **Cover distance.** Cover only: metres from the camera the cover reaches, thinning out to nothing there (absent: 40). (applies when `class` is `cover`) |
| `dressings[].species[].bendAway` | number |  | 0 – 4, step 0.1 | **Bend away.** How readily the plants give way to passing subjects, a factor on each one's push (0: never; absent: 1). Only a foliage material bends. |

<a id="content-spriteSheets"></a>
## spriteSheets — Sprite sheets

Flat figures' pictures: images cut into frames, and animations made of the frames (steps with their own times and events, one to eight directions). A sheet names texture assets; an object shows it with its sprite component. Sheets no object uses and no address or label names are not shipped.

- In every project: no
- Written by: [`setSpriteSheet`](ops-detail-r-w.md#op-setSpriteSheet), [`editSpriteSheet`](ops-detail-a-r.md#op-editSpriteSheet), [`deleteSpriteSheet`](ops-detail-a-r.md#op-deleteSpriteSheet)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `spriteSheets` | list of objects | `[]` |  | **Sprite sheets.** The project's sprite sheets (each its own file, <name>.spritesheet.json). |
| `spriteSheets[].spriteSheetFormat` | int | `1` | 1 – 1, step 1 | **Format.** The sheet record's format (1); a newer one is refused. (required; written by a tool) |
| `spriteSheets[].sheetId` | string, id, 1–64 chars |  |  | **Id.** The stable sheet id. (required; format id) |
| `spriteSheets[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the project window. (required; format name) |
| `spriteSheets[].pixelsPerMetre` | number | `32` | 0.01 – 4096, step 1 | **Pixels per metre.** How many of the pages' pixels make a metre in the world: a figure 48 pixels tall is 1.5 m at 32. (required) |
| `spriteSheets[].pivot` | vec2 [x, y] |  | -16384 – 16384, step 0.5, px | **Pivot.** The point the figure stands on (its feet), in pixels from the middle of the untrimmed frame's bottom edge: x to the right, y up (absent: that middle). |
| `spriteSheets[].palette` | asset id (texture) |  |  | **Palette.** An indexed sheet's colours: a page pixel's red value (0-255) names the column of this texture, the sprite names the row. So variants of a figure share one sheet (absent: the pages hold their own colours). |
| `spriteSheets[].pages` | list of objects | `[]` |  | **Pages.** The images the frames are cut from; a frame names its page by its place in this list. (required) |
| `spriteSheets[].pages[].color` | asset id (texture) |  |  | **Image.** The colour texture; its alpha cuts the figure out. Import it without compression: compressed pixels lose their exact colours. (required) |
| `spriteSheets[].pages[].size` | vec2 [w, h] |  | 1 – 4096, step 1, px | **Size.** The image's width and height as the frames were cut. The commands fill it in from the image when it is left out. (required) |
| `spriteSheets[].pages[].normal` | asset id (texture) |  |  | **Normal map.** A normal map of the same size and layout. |
| `spriteSheets[].pages[].packed` | asset id (texture) |  |  | **Packed map.** Occlusion in red, roughness in green, metalness in blue; the same size and layout. |
| `spriteSheets[].pages[].emissive` | asset id (texture) |  |  | **Emissive map.** What glows by itself; the same size and layout. |
| `spriteSheets[].frames` | JSON: `SpriteFrameRow[]` ([SpriteFrameRow](types-p-s.md#type-sprite-frame-row)) |  |  | **Frames.** Rows, whole pixels from the page's top left corner: [id, page, x, y, w, h]; for a trimmed frame then trimX, trimY, fullW, fullH (where the rectangle stands in the frame as drawn, and that frame's size, at most 16384); for a frame with a pivot of its own then pivotX, pivotY. A rectangle outside its page is refused. (required) |
| `spriteSheets[].animations` | list of objects | `[]` |  | **Animations.** What a sprite plays, by name. (required) |
| `spriteSheets[].animations[].name` | string, name, 1–128 chars |  |  | **Name.** What scripts and animator states call it. (required; format name) |
| `spriteSheets[].animations[].loop` | bool | `false` |  | **Loop.** Starts again at its end (absent: it stops on its last picture). (stored only when not the default) |
| `spriteSheets[].animations[].pingPong` | bool | `false` |  | **Ping-pong.** Plays its steps back before it ends or starts again. (stored only when not the default) |
| `spriteSheets[].animations[].steps` | JSON: `SpriteStepRow[]` ([SpriteStepRow](types-p-s.md#type-sprite-step-row)) |  |  | **Steps.** Rows [milliseconds, ...events] in order: how long each picture stays (whole, 1-600000) and the events it sends as it starts. (required) |
| `spriteSheets[].animations[].directions` | JSON: `Partial<Record<SpriteDirection, SpriteDirectionFrames>>` ([SpriteDirection](types-p-s.md#type-sprite-direction), [SpriteDirectionFrames](types-p-s.md#type-sprite-direction-frames)) |  |  | **Directions.** The frame of every step for each direction, by the side of the figure the player sees: {front} or {right, left} or {front, right, back, left} or {front, front-right, right, back-right, back, back-left, left, front-left}. A direction is a list of frame ids, one a step, or {mirror: another direction}, that one flipped. All directions share the steps' times and events. (required) |

<a id="content-biomes"></a>
## biomes — Biomes

Which ground a voxel world's biome layer gives the top of its surface: a biome is an ordered list of rules, each a voxel material and the scatter's conditions where it holds, and a fallback material. At a column the first rule that holds wins (a rule's fade thins it into the next); none: the fallback. Read on the layers below the media tail, so wetness, waterDepth and construction are refused. Authoring only: a world ships its voxels.

- In every project: no
- Written by: [`setBiome`](ops-detail-r-w.md#op-setBiome), [`deleteBiome`](ops-detail-a-r.md#op-deleteBiome)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `biomes` | list of objects | `[]` |  | **Biomes.** The project's biomes (each its own file). |
| `biomes[].biomeFormat` | int | `1` | 1 – 1, step 1 | **Format.** The biome record's format (1); a newer one is refused. (required; written by a tool) |
| `biomes[].biomeId` | string, id, 1–64 chars |  |  | **Id.** The stable biome id. (required; format id) |
| `biomes[].name` | string, name, 1–128 chars |  |  | **Name.** Shown in the project window. (required; format name) |
| `biomes[].colour` | color | `"#7fa35a"` |  | **Colour.** The key colour ("#rrggbb", lower case) its region is drawn in and a colour map names it by. (required) |
| `biomes[].depthM` | number | `1` | 0.5 – 16, step 0.5, m | **Depth.** Metres of the top surface's fill cells the chosen material paints, in whole cells (0.5-16). (required) |
| `biomes[].rules` | list of objects | `[]` |  | **Rules.** The rules, in order: the first that holds at a column wins. (required) |
| `biomes[].rules[].material` | int |  | 1 – 4095, step 1 | **Material.** The voxel material id it gives (a terrain or construction material of the project). (required) |
| `biomes[].rules[].conditions` | JSON: `DressingConditions` ([DressingConditions](types-a-f.md#type-dressing-conditions)) |  |  | **Conditions.** Where it holds, the scatter's conditions (see Scatters) read on the layers below: material, role, slope, height, sky, materialEdge, noise and area; wetness, waterDepth and construction are refused (no water, wet bank or structure is there). Absent: everywhere. |
| `biomes[].fallback` | int |  | 1 – 4095, step 1 | **Fallback.** The voxel material id where no rule holds. (required) |

<a id="content-materialProfiles"></a>
## materialProfiles — Physical profiles

Shared physics (and the game's defaults as game data) materials name instead of repeating them. The engine has Earth, Glass, Lava, Metal, Stone, Water, Wood; a project profile with one of their ids overrides the fields it sets.

- In every project: no
- Written by: [`setMaterialProfile`](ops-detail-r-w.md#op-setMaterialProfile), [`deleteMaterialProfile`](ops-detail-a-r.md#op-deleteMaterialProfile)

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
- Written by: [`setUiDocument`](ops-detail-r-w.md#op-setUiDocument), [`deleteUiDocument`](ops-detail-a-r.md#op-deleteUiDocument)

| Field | Type | Default | Range | Description |
|---|---|---|---|---|
| `uiDocuments` | list of JSON: `UiDocument` ([UiDocument](types-s-w.md#type-ui-document)) | `[]` |  | **UI documents.** The project's documents (each its own file). |

<a id="content-modes"></a>
## modes — Game modes

Named states of the running game: the input maps, camera, UI documents and ticking behavior groups of each, switched in one transition without a scene load (explore and tactical, on foot and driving, build and play…). The first mode is the one a run starts in.

- In every project: no
- Written by: [`setModes`](ops-detail-r-w.md#op-setModes)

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
