# Graph: Visual script (part 2, from Index of (`list.indexOf`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="node-behavior--list-index-of"></a>
### Index of (`list.indexOf`)

The index of the first item equal to the value (−1 when none).

Inputs:

- `list` (list)
- `item` (number): type from field `of`

Outputs:

- `result` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `of` | Items | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="graph-behavior--maps"></a>
## Maps

- Empty map (`map.make`): A map with no entries (text keys to values; at most 256 entries). Map nodes never change a map: they give a new one.
- Set entry (`map.set`): The map with the key set to the value (at most 256 entries: more is a script error).
- Get entry (`map.get`): The key's value (found is false when the map has no such key).
- Has key (`map.has`): true when the map has the key.
- Remove entry (`map.remove`): The map without the key.
- Map size (`map.size`): The number of entries.
- Map keys (`map.keys`): The keys (in the order they were first set) as a list of texts.

<a id="node-behavior--map-make"></a>
### Empty map (`map.make`)

A map with no entries (text keys to values; at most 256 entries). Map nodes never change a map: they give a new one.

Outputs:

- `map` (map)

<a id="node-behavior--map-set"></a>
### Set entry (`map.set`)

The map with the key set to the value (at most 256 entries: more is a script error).

Inputs:

- `map` (map)
- `key` (string)
- `value` (number): type from field `of`

Outputs:

- `map` (map)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `of` | Items | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--map-get"></a>
### Get entry (`map.get`)

The key's value (found is false when the map has no such key).

Inputs:

- `map` (map)
- `key` (string)

Outputs:

- `value` (number): type from field `of`
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `of` | Items | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--map-has"></a>
### Has key (`map.has`)

true when the map has the key.

Inputs:

- `map` (map)
- `key` (string)

Outputs:

- `result` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |

<a id="node-behavior--map-remove"></a>
### Remove entry (`map.remove`)

The map without the key.

Inputs:

- `map` (map)
- `key` (string)

Outputs:

- `map` (map)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |

<a id="node-behavior--map-size"></a>
### Map size (`map.size`)

The number of entries.

Inputs:

- `map` (map)

Outputs:

- `result` (number)

<a id="node-behavior--map-keys"></a>
### Map keys (`map.keys`)

The keys (in the order they were first set) as a list of texts.

Inputs:

- `map` (map)

Outputs:

- `list` "keys" (list)

<a id="graph-behavior--random"></a>
## Random

- Random number (`random.number`): A number from min up to (not including) max. Deterministic: each object draws from its own sequence, which starts again with every run (a replay repeats it). Every read draws the next number.
- Random integer (`random.integer`): A whole number from min to max (both included), from the object's deterministic sequence.
- Random chance (`random.chance`): true with the given probability (0–1), from the object's deterministic sequence.
- Seeded random (stream) (`api.random.stream.next`): A number in [0, 1) (a multiple of 2^-32).
- Seeded random range (stream) (`api.random.stream.range`): A number in [min, max).
- Seeded random integer (stream) (`api.random.stream.int`): A whole number from `min` to `max`, both included (the bounds are rounded inward).
- Seeded chance (stream) (`api.random.stream.chance`): True with probability `p` (0: never, 1: always).
- Seeded random (`api.random.next`): A number in [0, 1) (a multiple of 2^-32).
- Seeded random range (`api.random.range`): A number in [min, max).
- Seeded random integer (`api.random.int`): A whole number from `min` to `max`, both included (the bounds are rounded inward).
- Seeded chance (`api.random.chance`): True with probability `p` (0: never, 1: always).

<a id="node-behavior--random-number"></a>
### Random number (`random.number`)

A number from min up to (not including) max. Deterministic: each object draws from its own sequence, which starts again with every run (a replay repeats it). Every read draws the next number.

Inputs:

- `min` (number)
- `max` (number)

Outputs:

- `result` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `min` | min | number | `0` | -1000000000 – 1000000000 |
| `max` | max | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--random-integer"></a>
### Random integer (`random.integer`)

A whole number from min to max (both included), from the object's deterministic sequence.

Inputs:

- `min` (number)
- `max` (number)

Outputs:

- `result` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `min` | min | number | `1` | -1000000000 – 1000000000 |
| `max` | max | number | `6` | -1000000000 – 1000000000 |

<a id="node-behavior--random-chance"></a>
### Random chance (`random.chance`)

true with the given probability (0–1), from the object's deterministic sequence.

Inputs:

- `probability` (number)

Outputs:

- `result` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `probability` | probability | number | `0.5` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-stream-next"></a>
### Seeded random (stream) (`api.random.stream.next`)

A number in [0, 1) (a multiple of 2^-32).

Inputs:

- `in` "" (exec): takes several wires
- `name` "stream" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | stream | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-random-stream-range"></a>
### Seeded random range (stream) (`api.random.stream.range`)

A number in [min, max).

Inputs:

- `in` "" (exec): takes several wires
- `name` "stream" (string)
- `min` (number)
- `max` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | stream | string | `""` | ≤ 256 chars |
| `min` | min | number | `0` | -1000000000 – 1000000000 |
| `max` | max | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-stream-int"></a>
### Seeded random integer (stream) (`api.random.stream.int`)

A whole number from `min` to `max`, both included (the bounds are rounded inward).

Inputs:

- `in` "" (exec): takes several wires
- `name` "stream" (string)
- `min` (number)
- `max` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | stream | string | `""` | ≤ 256 chars |
| `min` | min | number | `0` | -1000000000 – 1000000000 |
| `max` | max | number | `6` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-stream-chance"></a>
### Seeded chance (stream) (`api.random.stream.chance`)

True with probability `p` (0: never, 1: always).

Inputs:

- `in` "" (exec): takes several wires
- `name` "stream" (string)
- `p` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | stream | string | `""` | ≤ 256 chars |
| `p` | p | number | `0.5` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-next"></a>
### Seeded random (`api.random.next`)

A number in [0, 1) (a multiple of 2^-32).

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire
- `value` (number)

<a id="node-behavior--api-random-range"></a>
### Seeded random range (`api.random.range`)

A number in [min, max).

Inputs:

- `in` "" (exec): takes several wires
- `min` (number)
- `max` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `min` | min | number | `0` | -1000000000 – 1000000000 |
| `max` | max | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-int"></a>
### Seeded random integer (`api.random.int`)

A whole number from `min` to `max`, both included (the bounds are rounded inward).

Inputs:

- `in` "" (exec): takes several wires
- `min` (number)
- `max` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `min` | min | number | `0` | -1000000000 – 1000000000 |
| `max` | max | number | `6` | -1000000000 – 1000000000 |

<a id="node-behavior--api-random-chance"></a>
### Seeded chance (`api.random.chance`)

True with probability `p` (0: never, 1: always).

Inputs:

- `in` "" (exec): takes several wires
- `p` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `p` | p | number | `0.5` | -1000000000 – 1000000000 |

<a id="graph-behavior--debug"></a>
## Debug

- Log (`debug.log`): Writes a line to the play log.

<a id="node-behavior--debug-log"></a>
### Log (`debug.log`)

Writes a line to the play log.

Inputs:

- `in` "" (exec): takes several wires
- `message` (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `message` | message | string | `""` | ≤ 256 chars |
| `level` | Level | enum | `"info"` | `info`, `warn`, `error` |

<a id="graph-behavior--script"></a>
## Script

- Script id (`api.behaviorId`): The behavior's id.
- This object (`api.entityId`): The entity carrying this script instance.
- Step index (`api.stepIndex`): The fixed step counter of the run.
- Phase (`api.phase`): The phase being stepped: `'intent'`, then `'transform'` (only with owned transforms).
- Properties (`api.properties`): The instance's property values (declaration defaults with the object's overrides).
- Spawn prefab (`api.spawn`): Copy a project prefab into the running game; returns the new root id (or null at an engine limit).
- Destroy spawned (`api.destroy`): Remove a spawned entity at the next step boundary. An empty entity means this object.

<a id="node-behavior--api-behavior-id"></a>
### Script id (`api.behaviorId`)

The behavior's id.

Outputs:

- `value` (string)

<a id="node-behavior--api-entity-id"></a>
### This object (`api.entityId`)

The entity carrying this script instance.

Outputs:

- `value` (string)

<a id="node-behavior--api-step-index"></a>
### Step index (`api.stepIndex`)

The fixed step counter of the run.

Outputs:

- `value` (number)

<a id="node-behavior--api-phase"></a>
### Phase (`api.phase`)

The phase being stepped: `'intent'`, then `'transform'` (only with owned transforms).

Outputs:

- `value` (string)

<a id="node-behavior--api-properties"></a>
### Properties (`api.properties`)

The instance's property values (declaration defaults with the object's overrides).

Outputs:

- `value` (map)

<a id="node-behavior--api-spawn"></a>
### Spawn prefab (`api.spawn`)

Copy a project prefab into the running game; returns the new root id (or null at an engine limit).

Inputs:

- `in` "" (exec): takes several wires
- `prefabId` "prefab" (string)
- `position` (vector)
- `rotation` (list)
- `scale` (vector)
- `properties` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `prefabId` | prefab | string | `""` | ≤ 256 chars |
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-destroy"></a>
### Destroy spawned (`api.destroy`)

Remove a spawned entity at the next step boundary. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="graph-behavior--action"></a>
## Action

- Action step index (`api.action.stepIndex`): Integer, `0 ≤ v ≤ 2^53−1` — the executed fixed-step index.
- Action actions (`api.action.actions`): Optional: every named input action this step — `v` its value (a button 0/1, an axis −1..1 after its processors), `x`/`y` for a 2D axis, `p` the button phase. Absent: no action has a value (all neutral).
- Action pointer (`api.action.pointer`): Optional: the pointer (mouse, pen, touch) this step. Absent: no new sample — the runtime keeps the last position, buttons and over/locked state (no movement, no edges).

<a id="node-behavior--api-action-step-index"></a>
### Action step index (`api.action.stepIndex`)

Integer, `0 ≤ v ≤ 2^53−1` — the executed fixed-step index.

Outputs:

- `value` (number)

<a id="node-behavior--api-action-actions"></a>
### Action actions (`api.action.actions`)

Optional: every named input action this step — `v` its value (a button 0/1, an axis −1..1 after its processors), `x`/`y` for a 2D axis, `p` the button phase. Absent: no action has a value (all neutral).

Outputs:

- `value` (map)
- `found` (boolean)

<a id="node-behavior--api-action-pointer"></a>
### Action pointer (`api.action.pointer`)

Optional: the pointer (mouse, pen, touch) this step. Absent: no new sample — the runtime keeps the last position, buttons and over/locked state (no movement, no edges).

Outputs:

- `x` (number)
- `y` (number)
- `dx` (number)
- `dy` (number)
- `wheel` (number)
- `buttons` (number)
- `pressed` (number)
- `released` (number)
- `over` (boolean)
- `locked` (boolean)
- `overUi` "over ui" (boolean)
- `found` (boolean)

<a id="graph-behavior--intents"></a>
## Intents

- Intents step index (`api.intents.stepIndex`): 
- Intents move (`api.intents.move`): The committed `control_move` (quantized) or `null`.
- Intents jump (`api.intents.jump`): The committed `control_jump` or `null`.
- Intents move writer (`api.intents.moveWriter`): The module ID that committed `move`, or `null`.
- Intents jump writer (`api.intents.jumpWriter`): 
- Intents transform writes (`api.intents.transformWrites`): Committed transform writes, in commit order.
- Intents move y (`api.intents.moveY`): The committed `control_move`'s second axis (0 when it had none), or null.
- Intents character move (`api.intents.characterMove`): The committed `character_move` (a world direction on the ground), or null.
- Intents character place (`api.intents.characterPlace`): The committed `character_place` point, or null.
- Intents character enabled (`api.intents.characterEnabled`): The committed `character_enable` value, or null.
- Intents character stance (`api.intents.characterStance`): The stance a script's `ctx.character.setStance` puts the character in (absent: none asked for).
- Intents impulse (`api.intents.impulse`): The velocity (m/s) scripts' `ctx.character.impulse` calls add at this controller phase (summed; absent: none).
- Intents let go (`api.intents.letGo`): A script's `ctx.character.letGo`: it lets go of the ledge or wall it holds at this controller phase (absent: it does not).
- Intents character yaw (`api.intents.characterYaw`): The yaw (radians about +Y, 0 facing +Z) a placement this step faces (a spawn's yaw; absent: as it was).
- Intents input held (`api.intents.inputHeld`): True when a cutscene holds the character or a walk drives it this step: the player's input, its climb input included, does not reach it (absent: not held).
- Intents controllers (`api.intents.controllers`): The further player controllers' channels this step, by their object's id (present only when an intent, an impulse or a placement named one; the fields above are the first controller's). Read them with `controllerIntents`.
- Control move (`api.emit.control_move`): `−1 ≤ value ≤ 1`, quantized at commit. Runs only in the intent phase.
- Control jump (`api.emit.control_jump`): One `JumpPhase` value. Runs only in the intent phase.
- Move object (`api.emit.transform`): A position write on ONE owned entity axis set. It may also set the rotation, as a `quaternion` or a `facing` direction (fields in the order kind, entityId, position, quaternion, facing, up). Runs only in the transform phase. An empty entity means this object.
- Pose object (`api.emit.pose`): An owned entity's rotation (degrees: yaw about +Y, pitch about +X, roll about +Z, applied yaw · pitch · roll; missing axes are 0) and/or scale (one number, or [x, y, z]) — transform phase only, visual (colliders keep their shape). Fields in the order kind, entityId, rotation, scale; at least one of rotation and scale. The rotation may instead be a `quaternion` or a `facing` direction (order kind,  Runs only in the transform phase. An empty entity means this object.
- Respawn player (`api.emit.respawn`): Kill the player (intent phase; ignored unless the run is playing). Runs only in the intent phase.
- Walk character (`api.emit.character_move`): Walk the player character this step along a world direction on the ground (x, z; a length above 1 counts as 1 — its length scales the walk speed), replacing the move input; `run` uses the run speed. Intent phase. Runs only in the intent phase.
- Place character (`api.emit.character_place`): Teleport the player character (its origin) to a point, stopping its motion; it falls from there. Intent phase; it takes effect before the controller runs in the same step, with the placement of scene arrivals and respawns (from rest: velocity and jump reset); a character on a plane is placed on it. Runs only in the intent phase.
- Enable character (`api.emit.character_enable`): Switch the character controller off (the character stays where it is: no input, no gravity — a cutscene or a dialogue) or back on. Lasts until changed or the run restarts. Intent phase. Runs only in the intent phase.

<a id="node-behavior--api-intents-step-index"></a>
### Intents step index (`api.intents.stepIndex`)



Outputs:

- `value` (number)

<a id="node-behavior--api-intents-move"></a>
### Intents move (`api.intents.move`)

The committed `control_move` (quantized) or `null`.

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-intents-jump"></a>
### Intents jump (`api.intents.jump`)

The committed `control_jump` or `null`.

Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-intents-move-writer"></a>
### Intents move writer (`api.intents.moveWriter`)

The module ID that committed `move`, or `null`.

Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-intents-jump-writer"></a>
### Intents jump writer (`api.intents.jumpWriter`)



Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-intents-transform-writes"></a>
### Intents transform writes (`api.intents.transformWrites`)

Committed transform writes, in commit order.

Outputs:

- `value` (list)

<a id="node-behavior--api-intents-move-y"></a>
### Intents move y (`api.intents.moveY`)

The committed `control_move`'s second axis (0 when it had none), or null.

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-intents-character-move"></a>
### Intents character move (`api.intents.characterMove`)

The committed `character_move` (a world direction on the ground), or null.

Outputs:

- `x` (number)
- `z` (number)
- `run` (boolean)
- `found` (boolean)

<a id="node-behavior--api-intents-character-place"></a>
### Intents character place (`api.intents.characterPlace`)

The committed `character_place` point, or null.

Outputs:

- `x` (number)
- `y` (number)
- `z` (number)
- `found` (boolean)

<a id="node-behavior--api-intents-character-enabled"></a>
### Intents character enabled (`api.intents.characterEnabled`)

The committed `character_enable` value, or null.

Outputs:

- `value` (boolean)
- `found` (boolean)

<a id="node-behavior--api-intents-character-stance"></a>
### Intents character stance (`api.intents.characterStance`)

The stance a script's `ctx.character.setStance` puts the character in (absent: none asked for).

Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-intents-impulse"></a>
### Intents impulse (`api.intents.impulse`)

The velocity (m/s) scripts' `ctx.character.impulse` calls add at this controller phase (summed; absent: none).

Outputs:

- `x` (number)
- `y` (number)
- `z` (number)
- `found` (boolean)

<a id="node-behavior--api-intents-let-go"></a>
### Intents let go (`api.intents.letGo`)

A script's `ctx.character.letGo`: it lets go of the ledge or wall it holds at this controller phase (absent: it does not).

Outputs:

- `value` (boolean)
- `found` (boolean)

<a id="node-behavior--api-intents-character-yaw"></a>
### Intents character yaw (`api.intents.characterYaw`)

The yaw (radians about +Y, 0 facing +Z) a placement this step faces (a spawn's yaw; absent: as it was).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-intents-input-held"></a>
### Intents input held (`api.intents.inputHeld`)

True when a cutscene holds the character or a walk drives it this step: the player's input, its climb input included, does not reach it (absent: not held).

Outputs:

- `value` (boolean)
- `found` (boolean)

<a id="node-behavior--api-intents-controllers"></a>
### Intents controllers (`api.intents.controllers`)

The further player controllers' channels this step, by their object's id (present only when an intent, an impulse or a placement named one; the fields above are the first controller's). Read them with `controllerIntents`.

Outputs:

- `value` (map)
- `found` (boolean)

<a id="node-behavior--api-emit-control-move"></a>
### Control move (`api.emit.control_move`)

`−1 ≤ value ≤ 1`, quantized at commit. Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires
- `value` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `value` | value | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-emit-control-jump"></a>
### Control jump (`api.emit.control_jump`)

One `JumpPhase` value. Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `value` | value | enum | `"none"` | `none`, `pressed`, `held`, `released` |

<a id="node-behavior--api-emit-transform"></a>
### Move object (`api.emit.transform`)

A position write on ONE owned entity axis set. It may also set the rotation, as a `quaternion` or a `facing` direction (fields in the order kind, entityId, position, quaternion, facing, up). Runs only in the transform phase. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `position` (vector)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `position_axes` | position axes | enum | `"x y z"` | `x y z`, `x y`, `x z`, `y z`, `x`, `y`, `z` |

<a id="node-behavior--api-emit-pose"></a>
### Pose object (`api.emit.pose`)

An owned entity's rotation (degrees: yaw about +Y, pitch about +X, roll about +Z, applied yaw · pitch · roll; missing axes are 0) and/or scale (one number, or [x, y, z]) — transform phase only, visual (colliders keep their shape). Fields in the order kind, entityId, rotation, scale; at least one of rotation and scale. The rotation may instead be a `quaternion` or a `facing` direction (order kind,  Runs only in the transform phase. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `rotation` (vector)
- `scale` (vector)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `rotation` | rotation | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `rotation_axes` | rotation axes | enum | `"yaw pitch roll"` | `yaw pitch roll`, `yaw pitch`, `yaw roll`, `pitch roll`, `yaw`, `pitch`, `roll`, `none` |

<a id="node-behavior--api-emit-respawn"></a>
### Respawn player (`api.emit.respawn`)

Kill the player (intent phase; ignored unless the run is playing). Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire

<a id="node-behavior--api-emit-character-move"></a>
### Walk character (`api.emit.character_move`)

Walk the player character this step along a world direction on the ground (x, z; a length above 1 counts as 1 — its length scales the walk speed), replacing the move input; `run` uses the run speed. Intent phase. Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires
- `x` (number)
- `z` (number)
- `run` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `z` | z | number | `0` | -1000000000 – 1000000000 |
| `run` | run | boolean | `false` |  |

<a id="node-behavior--api-emit-character-place"></a>
### Place character (`api.emit.character_place`)

Teleport the player character (its origin) to a point, stopping its motion; it falls from there. Intent phase; it takes effect before the controller runs in the same step, with the placement of scene arrivals and respawns (from rest: velocity and jump reset); a character on a plane is placed on it. Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires
- `position` (vector)
- `facing` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-emit-character-enable"></a>
### Enable character (`api.emit.character_enable`)

Switch the character controller off (the character stays where it is: no input, no gravity — a cutscene or a dialogue) or back on. Lasts until changed or the run restarts. Intent phase. Runs only in the intent phase.

Inputs:

- `in` "" (exec): takes several wires
- `enabled` (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `enabled` | enabled | boolean | `false` |  |

<a id="graph-behavior--settings"></a>
## Settings

- Settings gravity y (`api.settings.gravity_y`): 
- Settings run speed (`api.settings.run_speed`): 
- Settings jump velocity (`api.settings.jump_velocity`): 
- Settings max fall speed (`api.settings.max_fall_speed`): 
- Settings max slope climb deg (`api.settings.max_slope_climb_deg`): 
- Settings min slope slide deg (`api.settings.min_slope_slide_deg`): 
- Settings fixed step hz (`api.settings.fixed_step_hz`): Engine settings, present only when the project sets them (absent: the engine default).
- Settings audio voices (`api.settings.audio_voices`): 
- Settings music fade s (`api.settings.music_fade_s`): 
- Settings animation crossfade s (`api.settings.animation_crossfade_s`): 
- Settings render backend (`api.settings.render_backend`): The renderer backend (0 WebGL legacy, 1 auto, 2 WebGPU, 3 WebGL 2; absent: 0).
- Settings sim thread (`api.settings.sim_thread`): Where the simulation runs in Play and the export (1 a worker, 2 the page's main thread; absent: 1).
- Settings texture budget mb (`api.settings.texture_budget_mb`): An upper bound on the texture budget of Play and the export in MiB (absent: the machine's budget, at least `TEXTURE_BUDGET_DEFAULT_MB`).
- Settings frame rate cap (`api.settings.frame_rate_cap`): The most frames per second Play and the export draw (30, 60, 120; absent or 0: none, the display's rate).
- Settings hidden step hz (`api.settings.hidden_step_hz`): Frames a second the game runs while its page is hidden, drawing nothing (absent: `DEFAULT_HIDDEN_STEP_HZ`).
- Settings ambient occlusion (`api.settings.ambient_occlusion`): The kind of ambient occlusion where a look turns it on (0 off, 1 SSAO, 2 GTAO; absent: SSAO).
- Settings render scale (`api.settings.render_scale`): The share of the screen's resolution Play and the export draw at (0.5–1; absent: 1).
- Settings dynamic resolution (`api.settings.dynamic_resolution`): Whether the render scale drops while the GPU runs over budget (0 off, 1 on; absent: off).
- Settings sharp pixels (`api.settings.sharp_pixels`): Whether every quality level draws the display's own pixels, none smoothed over time or enlarged softly (0 off, 1 on; absent: off).
- Settings occlusion culling (`api.settings.occlusion_culling`): Whether what solid objects hide is left out of the view (0 off, 1 auto: none for now, 2 on; absent: auto).
- Settings streaming budget mb (`api.settings.streaming_budget_mb`): Retired with world streaming: the value a project kept, read by nothing in the engine.
- Settings architecture ship meshes (`api.settings.architecture_ship_meshes`): Retired with generated architecture: the value a project kept, read by nothing in the engine.
- Settings voxel piece seed (`api.settings.voxel_piece_seed`): The voxel world's piece seed: which of a kit slot's meshes each piece draws (`VOXEL_PIECE_SEED_KEY`; absent: 0).
- Settings voxel workers (`api.settings.voxel_workers`): The most voxel workers a page runs (`VOXEL_WORKERS_KEY`; absent: the engine's count). It only lowers that count.
- Settings see through (`api.settings.see_through`): See-through round the camera's target or the subjects a script names (0 off, 1 on; absent: off). The keys are `SEE_THROUGH_SETTING_KEYS` (see-through.ts, with their defaults and limits).
- Settings see through radius (`api.settings.see_through_radius`): The see-through circle's radius, a share of the view's height (absent: `SEE_THROUGH_DEFAULTS.radius`).
- Settings see through softness (`api.settings.see_through_softness`): The share of the see-through radius its edge softens over (absent: `SEE_THROUGH_DEFAULTS.softness`).
- Settings see through max fade (`api.settings.see_through_max_fade`): How far see-through thins what is in front at most (below 1; absent: `SEE_THROUGH_DEFAULTS.maxFade`).
- Settings see through depth margin m (`api.settings.see_through_depth_margin_m`): Metres a surface must be nearer the camera than the subject's body, along its own view ray, to fade (absent: `SEE_THROUGH_DEFAULTS.depthMargin`).
- Settings see through fade s (`api.settings.see_through_fade_s`): Seconds see-through eases in or out round a subject (absent: `SEE_THROUGH_DEFAULTS.fadeTime`).
- Settings see through padding m (`api.settings.see_through_padding_m`): Metres the volume from the camera to a subject's body is widened by when its occluders are found (absent: `SEE_THROUGH_DEFAULTS.padding`).

<a id="node-behavior--api-settings-gravity-y"></a>
### Settings gravity y (`api.settings.gravity_y`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-run-speed"></a>
### Settings run speed (`api.settings.run_speed`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-jump-velocity"></a>
### Settings jump velocity (`api.settings.jump_velocity`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-max-fall-speed"></a>
### Settings max fall speed (`api.settings.max_fall_speed`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-max-slope-climb-deg"></a>
### Settings max slope climb deg (`api.settings.max_slope_climb_deg`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-min-slope-slide-deg"></a>
### Settings min slope slide deg (`api.settings.min_slope_slide_deg`)



Outputs:

- `value` (number)

<a id="node-behavior--api-settings-fixed-step-hz"></a>
### Settings fixed step hz (`api.settings.fixed_step_hz`)

Engine settings, present only when the project sets them (absent: the engine default).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-audio-voices"></a>
### Settings audio voices (`api.settings.audio_voices`)



Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-music-fade-s"></a>
### Settings music fade s (`api.settings.music_fade_s`)



Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-animation-crossfade-s"></a>
### Settings animation crossfade s (`api.settings.animation_crossfade_s`)



Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-render-backend"></a>
### Settings render backend (`api.settings.render_backend`)

The renderer backend (0 WebGL legacy, 1 auto, 2 WebGPU, 3 WebGL 2; absent: 0).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-sim-thread"></a>
### Settings sim thread (`api.settings.sim_thread`)

Where the simulation runs in Play and the export (1 a worker, 2 the page's main thread; absent: 1).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-texture-budget-mb"></a>
### Settings texture budget mb (`api.settings.texture_budget_mb`)

An upper bound on the texture budget of Play and the export in MiB (absent: the machine's budget, at least `TEXTURE_BUDGET_DEFAULT_MB`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-frame-rate-cap"></a>
### Settings frame rate cap (`api.settings.frame_rate_cap`)

The most frames per second Play and the export draw (30, 60, 120; absent or 0: none, the display's rate).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-hidden-step-hz"></a>
### Settings hidden step hz (`api.settings.hidden_step_hz`)

Frames a second the game runs while its page is hidden, drawing nothing (absent: `DEFAULT_HIDDEN_STEP_HZ`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-ambient-occlusion"></a>
### Settings ambient occlusion (`api.settings.ambient_occlusion`)

The kind of ambient occlusion where a look turns it on (0 off, 1 SSAO, 2 GTAO; absent: SSAO).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-render-scale"></a>
### Settings render scale (`api.settings.render_scale`)

The share of the screen's resolution Play and the export draw at (0.5–1; absent: 1).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-dynamic-resolution"></a>
### Settings dynamic resolution (`api.settings.dynamic_resolution`)

Whether the render scale drops while the GPU runs over budget (0 off, 1 on; absent: off).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-sharp-pixels"></a>
### Settings sharp pixels (`api.settings.sharp_pixels`)

Whether every quality level draws the display's own pixels, none smoothed over time or enlarged softly (0 off, 1 on; absent: off).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-occlusion-culling"></a>
### Settings occlusion culling (`api.settings.occlusion_culling`)

Whether what solid objects hide is left out of the view (0 off, 1 auto: none for now, 2 on; absent: auto).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-streaming-budget-mb"></a>
### Settings streaming budget mb (`api.settings.streaming_budget_mb`)

Retired with world streaming: the value a project kept, read by nothing in the engine.

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-architecture-ship-meshes"></a>
### Settings architecture ship meshes (`api.settings.architecture_ship_meshes`)

Retired with generated architecture: the value a project kept, read by nothing in the engine.

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-voxel-piece-seed"></a>
### Settings voxel piece seed (`api.settings.voxel_piece_seed`)

The voxel world's piece seed: which of a kit slot's meshes each piece draws (`VOXEL_PIECE_SEED_KEY`; absent: 0).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-voxel-workers"></a>
### Settings voxel workers (`api.settings.voxel_workers`)

The most voxel workers a page runs (`VOXEL_WORKERS_KEY`; absent: the engine's count). It only lowers that count.

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through"></a>
### Settings see through (`api.settings.see_through`)

See-through round the camera's target or the subjects a script names (0 off, 1 on; absent: off). The keys are `SEE_THROUGH_SETTING_KEYS` (see-through.ts, with their defaults and limits).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-radius"></a>
### Settings see through radius (`api.settings.see_through_radius`)

The see-through circle's radius, a share of the view's height (absent: `SEE_THROUGH_DEFAULTS.radius`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-softness"></a>
### Settings see through softness (`api.settings.see_through_softness`)

The share of the see-through radius its edge softens over (absent: `SEE_THROUGH_DEFAULTS.softness`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-max-fade"></a>
### Settings see through max fade (`api.settings.see_through_max_fade`)

How far see-through thins what is in front at most (below 1; absent: `SEE_THROUGH_DEFAULTS.maxFade`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-depth-margin-m"></a>
### Settings see through depth margin m (`api.settings.see_through_depth_margin_m`)

Metres a surface must be nearer the camera than the subject's body, along its own view ray, to fade (absent: `SEE_THROUGH_DEFAULTS.depthMargin`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-fade-s"></a>
### Settings see through fade s (`api.settings.see_through_fade_s`)

Seconds see-through eases in or out round a subject (absent: `SEE_THROUGH_DEFAULTS.fadeTime`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-settings-see-through-padding-m"></a>
### Settings see through padding m (`api.settings.see_through_padding_m`)

Metres the volume from the camera to a subject's body is widened by when its occluders are found (absent: `SEE_THROUGH_DEFAULTS.padding`).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="graph-behavior--physics"></a>
## Physics

- Character result (`api.physics.characterResult`): A player controller's result of the last completed step (`entityId`, absent: the first player controller), or `undefined` before the first step. An empty entity means this object.
- Set plane (`api.physics.setPlane`): Lock an object's body (its collider, or its player controller's character) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }`, the plane's normal and where it lies along it (m) — or free it again (null), at the next step boundary. A locked body does not move along the normal and only turns about it: locking snaps it onto the plane and drops its speed along the normal; freeing leaves it where An empty entity means this object.
- Plane of (`api.physics.planeOf`): The plane an object's body or player character is locked to now (`{ axis, origin }`), or null when it is free (or has no body). An empty entity means this object.
- Is suspended (`api.physics.isSuspended`): Whether an object's body is suspended this step. Streaming loads collision only round the camera, its target and the players: a player character, patrol or gravity body over streamed ground whose collision is not loaded stands still (no gravity, no movement, no contacts) with its state kept, and resumes in the step that ground's collision arrives. False for anything else. An empty entity means this object.
- Raycast (`api.physics.raycast`): A ray on the caller's plane: `origin` and `direction` are 2D ({x, y}: x along the plane's right, y up), the ray runs in the plane the calling object is locked to (else z = 0) and hits the colliders that cross it — the nearest one's object, its distance and the surface normal in the plane, or null. `[x, y, z]` arrays make it a 3D ray (the next form). Counted with the other queries (at most 1,024 a
- Overlap box (`api.physics.overlapBox`): The objects whose colliders overlap a box on the caller's plane — 2D centre and half extents ({x, y}), the plane the calling object is locked to (else z = 0); sorted ids, at most 64. `[x, y, z]` arrays make it a 3D box (the next form). Counted with the rays.
- Overlap circle (`api.physics.overlapCircle`): The objects whose colliders overlap a circle on the caller's plane (2D centre {x, y}; the plane the calling object is locked to, else z = 0) — counted with the rays. A sphere is `overlapSphere`.
- Character state (`api.physics.characterState`): A player character's state after the last completed step (`entityId`, absent: the first player controller) — position, velocity, grounding, contacts, whether its controller is on and whether it is climbing a ledge — or undefined (before the first step, or not a player controller). An empty entity means this object.
- Raycast 3D (`api.physics.raycast3d`): The 3D `raycast` under its former name (`raycast` takes [x, y, z] the same way).
- Overlap sphere (`api.physics.overlapSphere`): The objects whose colliders overlap a sphere (sorted ids, at most 64).
- Overlap box 3D (`api.physics.overlapBox3d`): The 3D `overlapBox` under its former name (`overlapBox` takes [x, y, z] the same way).
- Overlap capsule (`api.physics.overlapCapsule`): The objects whose colliders overlap an upright capsule (total height, end caps included), optionally turned by a quaternion [x, y, z, w].
- Pick at screen point (`api.physics.pickAt`): What is under a screen point (x, y 0–1 from the top left): the ray from the active camera (`ctx.camera.screenToRay`) cast into the colliders, within `maxDistance` (default 1000 m).
- Pick at pointer (`api.physics.pickAtPointer`): What is under the pointer this step (null while the pointer is outside the view or never moved); with a locked cursor, what is at the view's centre.

<a id="node-behavior--api-physics-character-result"></a>
### Character result (`api.physics.characterResult`)

A player controller's result of the last completed step (`entityId`, absent: the first player controller), or `undefined` before the first step. An empty entity means this object.

Inputs:

- `entityId` "player" (string)

Outputs:

- `requested_x` "requested x" (number)
- `requested_y` "requested y" (number)
- `requested_z` "requested z" (number)
- `applied_x` "applied x" (number)
- `applied_y` "applied y" (number)
- `applied_z` "applied z" (number)
- `position_x` "position x" (number)
- `position_y` "position y" (number)
- `position_z` "position z" (number)
- `grounded` (boolean)
- `supportNormal_x` "support normal x" (number)
- `supportNormal_y` "support normal y" (number)
- `supportNormal_z` "support normal z" (number)
- `contacts_ground` "contacts ground" (boolean)
- `contacts_wall` "contacts wall" (boolean)
- `contacts_head` "contacts head" (boolean)
- `contacts_steepSlope` "contacts steep slope" (boolean)
- `snapped` (boolean)
- `groundEntityId` "ground entity" (string)
- `kinematicSlack` "kinematic slack" (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-physics-set-plane"></a>
### Set plane (`api.physics.setPlane`)

Lock an object's body (its collider, or its player controller's character) to an axis-aligned plane — `{ axis: 'x' | 'z', origin }`, the plane's normal and where it lies along it (m) — or free it again (null), at the next step boundary. A locked body does not move along the normal and only turns about it: locking snaps it onto the plane and drops its speed along the normal; freeing leaves it where An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `origin` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `axis` | axis | enum | `"z"` | `x`, `z`, `none` |
| `origin` | origin | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-plane-of"></a>
### Plane of (`api.physics.planeOf`)

The plane an object's body or player character is locked to now (`{ axis, origin }`), or null when it is free (or has no body). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `axis` (string)
- `origin` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-physics-is-suspended"></a>
### Is suspended (`api.physics.isSuspended`)

Whether an object's body is suspended this step. Streaming loads collision only round the camera, its target and the players: a player character, patrol or gravity body over streamed ground whose collision is not loaded stands still (no gravity, no movement, no contacts) with its state kept, and resumes in the step that ground's collision arrives. False for anything else. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-physics-raycast"></a>
### Raycast (`api.physics.raycast`)

A ray on the caller's plane: `origin` and `direction` are 2D ({x, y}: x along the plane's right, y up), the ray runs in the plane the calling object is locked to (else z = 0) and hits the colliders that cross it — the nearest one's object, its distance and the surface normal in the plane, or null. `[x, y, z]` arrays make it a 3D ray (the next form). Counted with the other queries (at most 1,024 a

Inputs:

- `in` "" (exec): takes several wires
- `origin` (vector)
- `direction` (vector)
- `maxDistance` "max distance" (number)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `entityId` "entity" (string)
- `distance` (number)
- `normal` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `origin` | origin | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `direction` | direction | vector | `[1,0,0]` | -1000000000 – 1000000000; 3 components |
| `maxDistance` | max distance | number | `10` | -1000000000 – 1000000000 |
