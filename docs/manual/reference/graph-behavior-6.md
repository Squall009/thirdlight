# Graph: Visual script (part 6, from Look at a point (`api.senses.look`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

<a id="node-behavior--api-senses-look"></a>
### Look at a point (`api.senses.look`)

Somebody looks at a point (world metres), as far as they turn their head (75° to each side), until they are told to look at another one; without a point they look where they face again. Their model does not turn its head by itself: an animator's look-at does. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `at` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-crouch"></a>
### Be as tall as (`api.senses.crouch`)

Any object, with the component or not, is so tall just now (m; without a height as tall as its body again): who crouches or lies shows less of themselves, and sees from lower down. A player's height is known by itself. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `height` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-senses-visible"></a>
### Be easy to notice (`api.senses.visible`)

How easily any object is noticed (0 to 10, 1 at first): in the dark or in a bush less, in a bright light more. At 0 nobody sees it. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `ease` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `ease` | ease | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--camera"></a>
## Camera

- Activate camera (`api.camera.activate`): Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.
- Deactivate camera (`api.camera.deactivate`): Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).
- Set camera priority (`api.camera.setPriority`): Set a camera's priority (−1000–1000; the enabled camera with the highest is live).
- Set camera target (`api.camera.setTarget`): Point a camera at another target entity ('' for none). An empty entity means this object.
- Set camera rig (`api.camera.set`): Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its
- Turn camera (`api.camera.turn`): Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).
- Shake camera (`api.camera.shake`): Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).
- Kick camera (`api.camera.kick`): Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `
- Set see-through (`api.camera.setSeeThrough`): Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as ma
- Live camera (`api.camera.live`): The live virtual camera, or null while none is (the view holds the default pose).
- Camera blending (`api.camera.blending`): A blend between two cameras is in progress.
- Camera state (`api.camera.get`): A virtual camera's live rig values, or null when there is no such camera.
- World to screen (`api.camera.worldToScreen`): Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.
- Screen to ray (`api.camera.screenToRay`): The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.

<a id="node-behavior--api-camera-activate"></a>
### Activate camera (`api.camera.activate`)

Enable a virtual camera and bring it in front of the cameras of its priority (it goes live unless a higher priority is enabled). `false` when there is no such camera.

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `time` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `blend` | blend | enum | `"cut"` | `cut`, `linear`, `eased`, `none` |

<a id="node-behavior--api-camera-deactivate"></a>
### Deactivate camera (`api.camera.deactivate`)

Disable a virtual camera (the view blends to the next one, or to the default pose when none is left).

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `time` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `blend` | blend | enum | `"cut"` | `cut`, `linear`, `eased`, `none` |

<a id="node-behavior--api-camera-set-priority"></a>
### Set camera priority (`api.camera.setPriority`)

Set a camera's priority (−1000–1000; the enabled camera with the highest is live).

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `priority` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `priority` | priority | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-camera-set-target"></a>
### Set camera target (`api.camera.setTarget`)

Point a camera at another target entity ('' for none). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `entityId` "target" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `entityId` | target | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-camera-set"></a>
### Set camera rig (`api.camera.set`)

Set a camera's rig values (each optional): distance, yaw, pitch (kept within its pitch limits), progress and railSpeed of a rail camera, field of view, letterbox, the orbit point, the target offset, how fast it turns (rotateSpeed: degrees a second at full input; pointerSpeed: degrees for 100 pixels of mouse movement), and a first person camera's lean (−1 left to 1 right; null gives it back to its

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `distance` (number)
- `yaw` (number)
- `pitch` (number)
- `progress` (number)
- `railSpeed` "rail speed" (number)
- `fovY` "fov y" (number)
- `letterbox` (number)
- `point` (vector)
- `targetOffset` "target offset" (vector)
- `rotateSpeed` "rotate speed" (number)
- `tiltSpeed` "tilt speed" (number)
- `pointerSpeed` "pointer speed" (number)
- `lean` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-camera-turn"></a>
### Turn camera (`api.camera.turn`)

Turn a camera by whole steps (an orbit-a-point camera: its turn step; positive turns left).

Inputs:

- `in` "" (exec): takes several wires
- `cameraId` "camera" (string)
- `steps` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |
| `steps` | steps | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-camera-shake"></a>
### Shake camera (`api.camera.shake`)

Shake the view: up to `amplitude` metres (and `rotation` degrees), `frequency` times a second (default 8), fading out over `seconds`. Seeded: the same run shakes the same way (`seed` picks another pattern).

Inputs:

- `in` "" (exec): takes several wires
- `amplitude` (number)
- `seconds` (number)
- `frequency` (number)
- `rotation` (number)
- `seed` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `amplitude` | amplitude | number | `0.2` | -1000000000 – 1000000000 |
| `seconds` | seconds | number | `0.5` | -1000000000 – 1000000000 |
| `frequency` | frequency | number | `8` | -1000000000 – 1000000000 |
| `rotation` | rotation | number | `0` | -1000000000 – 1000000000 |
| `seed` | seed | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-camera-kick"></a>
### Kick camera (`api.camera.kick`)

Kick the view and let it swing back within `seconds` (default 0.3): a shot's recoil, a blow. `up`, `side` (to the right) and `roll` (tilted to the right) are degrees at its height, an eighth of the way in. Kicks add up. What a script aims through the view (`screenToRay`) goes where the kicked view looks. For a recoil the player has to pull back down, turn the camera itself too (`set` its pitch). `

Inputs:

- `in` "" (exec): takes several wires
- `up` (number)
- `side` (number)
- `seconds` (number)
- `roll` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `up` | up | number | `1` | -1000000000 – 1000000000 |
| `side` | side | number | `0` | -1000000000 – 1000000000 |
| `seconds` | seconds | number | `0.3` | -1000000000 – 1000000000 |
| `roll` | roll | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-camera-set-see-through"></a>
### Set see-through (`api.camera.setSeeThrough`)

Change see-through (each field optional; the rest stay as the project or an earlier call set them): what stands between the camera and a subject thins to a dither in a soft circle round it. Whether it is on is the live camera's choice (its occlusion mode) until a call names `enabled`, which then holds over every camera; `enabled: null` gives it back to the cameras. `subjects` are entity ids (as ma

Inputs:

- `in` "" (exec): takes several wires
- `enabled` (boolean)
- `subjects` (list)
- `radius` (number)
- `softness` (number)
- `maxFade` "max fade" (number)
- `depthMargin` "depth margin" (number)
- `fadeTime` "fade time" (number)
- `padding` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `enabled` | enabled | boolean | `true` |  |

<a id="node-behavior--api-camera-live"></a>
### Live camera (`api.camera.live`)

The live virtual camera, or null while none is (the view holds the default pose).

Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-camera-blending"></a>
### Camera blending (`api.camera.blending`)

A blend between two cameras is in progress.

Outputs:

- `value` (boolean)

<a id="node-behavior--api-camera-get"></a>
### Camera state (`api.camera.get`)

A virtual camera's live rig values, or null when there is no such camera.

Inputs:

- `cameraId` "camera" (string)

Outputs:

- `rig` (string)
- `enabled` (boolean)
- `priority` (number)
- `live` (boolean)
- `target` (string)
- `distance` (number)
- `yaw` (number)
- `pitch` (number)
- `progress` (number)
- `railSpeed` "rail speed" (number)
- `fovY` "fov y" (number)
- `letterbox` (number)
- `lean` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `cameraId` | camera | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-camera-world-to-screen"></a>
### World to screen (`api.camera.worldToScreen`)

Where a world point appears on screen (x, y 0–1 from the top left), how far in front of the camera it is, and whether it is in view.

Inputs:

- `position` (vector)

Outputs:

- `x` (number)
- `y` (number)
- `depth` (number)
- `onScreen` "on screen" (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-camera-screen-to-ray"></a>
### Screen to ray (`api.camera.screenToRay`)

The ray from the camera through a screen point (x, y 0–1 from the top left): its origin and unit direction.

Inputs:

- `x` (number)
- `y` (number)

Outputs:

- `origin` (vector)
- `direction` (vector)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0.5` | -1000000000 – 1000000000 |
| `y` | y | number | `0.5` | -1000000000 – 1000000000 |

<a id="graph-behavior--sockets"></a>
## Sockets

- Attach to socket (`api.sockets.attach`): Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body. An empty entity means this object.
- Detach from socket (`api.sockets.detach`): Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached. An empty entity means this object.
- Socket of (`api.sockets.attachedTo`): The socket an object rides on (the target object and the node's name), or null. An empty entity means this object.
- Node pose (`api.sockets.nodePose`): A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.

<a id="node-behavior--api-sockets-attach"></a>
### Attach to socket (`api.sockets.attach`)

Attach an object to a node of the target's model, with an optional offset in the node's space (position [x, y, z], rotation quaternion [x, y, z, w], scale [x, y, z]). Without a target the object's own Socket component is used. False (and a warning in the play log) when refused: an unknown object, target or node, a loop, or a physics body. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `targetId` "target" (string)
- `node` (string)
- `position` (vector)
- `rotation` (vector)
- `scale` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `targetId` | target | string | `""` | ≤ 256 chars |
| `node` | node | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sockets-detach"></a>
### Detach from socket (`api.sockets.detach`)

Detach an object from its socket: it stays where the node left it (keepWorld, the default) or snaps back to its transform from before the attach. False when it was not attached. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `keepWorld` "keep world" (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `keepWorld` | keep world | boolean | `true` |  |

<a id="node-behavior--api-sockets-attached-to"></a>
### Socket of (`api.sockets.attachedTo`)

The socket an object rides on (the target object and the node's name), or null. An empty entity means this object.

Inputs:

- `entityId` "object" (string)

Outputs:

- `target` (string)
- `nodeName` "node name" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sockets-node-pose"></a>
### Node pose (`api.sockets.nodePose`)

A node's world position and rotation now (the target's model posed by its animator), or null when the target, its model or the node is missing — e.g. where a muzzle or a hand is.

Inputs:

- `targetId` "target" (string)
- `node` (string)

Outputs:

- `position` (vector)
- `rotation` (list)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `targetId` | target | string | `""` | ≤ 256 chars |
| `node` | node | string | `""` | ≤ 256 chars |

<a id="graph-behavior--materials"></a>
## Materials

- Set material parameter (`api.materials.set`): Set a parameter on one object: a number (float), 2–4 numbers (vec2–4), "#rrggbb" (colour) or a texture asset id of the game ("" for none). Other objects wearing the material keep their values. False when refused. An empty entity means this object.
- Material parameter (`api.materials.get`): A parameter's value on an object now: what a script set, else the object's authored override, else the material's default (null: no such parameter, or a data parameter). An empty entity means this object.
- Reset material parameter (`api.materials.reset`): Put a parameter (or, without one, every parameter scripts set) of an object back to its authored value; a data parameter back to its starting cells. An empty entity means this object.
- Write material data (`api.materials.setData`): Write a rectangle of cells of a data parameter: x, y, width, height in cells (cell [0, 0] sits at UV (0, 0)); bytes = RGBA 0–255 per cell, row by row from y (width × height × 4 numbers). False when refused (outside the grid, wrong length). An empty entity means this object.
- Material data cell (`api.materials.getData`): One cell of a data parameter on an object as [r, g, b, a] (0–255), or null (no such parameter or cell). An empty entity means this object.

<a id="node-behavior--api-materials-set"></a>
### Set material parameter (`api.materials.set`)

Set a parameter on one object: a number (float), 2–4 numbers (vec2–4), "#rrggbb" (colour) or a texture asset id of the game ("" for none). Other objects wearing the material keep their values. False when refused. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `param` "parameter" (string)
- `value` (number): type from field `value_type`
- `materialId` "material" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `param` | parameter | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |
| `value` | value | string | `""` | ≤ 256 chars |
| `materialId` | material | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-materials-get"></a>
### Material parameter (`api.materials.get`)

A parameter's value on an object now: what a script set, else the object's authored override, else the material's default (null: no such parameter, or a data parameter). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `param` "parameter" (string)
- `materialId` "material" (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `param` | parameter | string | `""` | ≤ 256 chars |
| `materialId` | material | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--api-materials-reset"></a>
### Reset material parameter (`api.materials.reset`)

Put a parameter (or, without one, every parameter scripts set) of an object back to its authored value; a data parameter back to its starting cells. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `param` "parameter" (string)
- `materialId` "material" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `param` | parameter | string | `""` | ≤ 256 chars |
| `materialId` | material | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-materials-set-data"></a>
### Write material data (`api.materials.setData`)

Write a rectangle of cells of a data parameter: x, y, width, height in cells (cell [0, 0] sits at UV (0, 0)); bytes = RGBA 0–255 per cell, row by row from y (width × height × 4 numbers). False when refused (outside the grid, wrong length). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `param` "parameter" (string)
- `x` (number)
- `y` (number)
- `w` (number)
- `h` (number)
- `bytes` (list)
- `materialId` "material" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `param` | parameter | string | `""` | ≤ 256 chars |
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `y` | y | number | `0` | -1000000000 – 1000000000 |
| `w` | w | number | `1` | -1000000000 – 1000000000 |
| `h` | h | number | `1` | -1000000000 – 1000000000 |
| `materialId` | material | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-materials-get-data"></a>
### Material data cell (`api.materials.getData`)

One cell of a data parameter on an object as [r, g, b, a] (0–255), or null (no such parameter or cell). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `param` "parameter" (string)
- `x` (number)
- `y` (number)
- `materialId` "material" (string)

Outputs:

- `value` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `param` | parameter | string | `""` | ≤ 256 chars |
| `x` | x | number | `0` | -1000000000 – 1000000000 |
| `y` | y | number | `0` | -1000000000 – 1000000000 |
| `materialId` | material | string | `""` | ≤ 256 chars |

<a id="graph-behavior--parts"></a>
## Parts

- Wear part (`api.parts.set`): Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object, an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an asset that is not a part of this rig. An empty entity means this object.
- Take off part (`api.parts.clear`): Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an object without a model or a bad slot name. An empty entity means this object.
- Part worn (`api.parts.get`): The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object unknown. An empty entity means this object.

<a id="node-behavior--api-parts-set"></a>
### Wear part (`api.parts.set`)

Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object, an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an asset that is not a part of this rig. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `slot` (string)
- `assetId` "asset" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |
| `assetId` | asset | string | `""` | ≤ 256 chars; a model asset |

<a id="node-behavior--api-parts-clear"></a>
### Take off part (`api.parts.clear`)

Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an object without a model or a bad slot name. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "object" (string)
- `slot` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-parts-get"></a>
### Part worn (`api.parts.get`)

The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object unknown. An empty entity means this object.

Inputs:

- `entityId` "object" (string)
- `slot` (string)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | object | string | `""` | ≤ 256 chars |
| `slot` | slot | string | `""` | ≤ 256 chars |

<a id="graph-behavior--saves"></a>
## Saves

- Save version (`api.saves.version`): The save document's schema version (0: the project declares no save schema).
- Save slot count (`api.saves.slotCount`): How many slots the game offers.
- Write save document (`api.saves.write`): Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.
- Save document (`api.saves.read`): The project's save document (a copy; null before one is written or loaded).
- Save to slot (`api.saves.save`): Save to a slot at the end of this step (the document and the engine sections of the schema); the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON). False for a slot the game does not have or a meta that does not fit.
- Load slot (`api.saves.load`): Load a slot: when storage answers, the document is migrated and restored at the end of that step (the outcome in `results()`).
- Delete slot (`api.saves.delete`): Delete a slot (the outcome in `results()`).
- Save slots (`api.saves.slots`): The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).
- Save slots ready (`api.saves.ready`): Whether the slot list has arrived from storage (it is empty before).
- Save results (`api.saves.results`): The outcomes that arrived this step (saves, loads and deletes).
- Save storage (`api.saves.storage`): The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.
- Play time (`api.saves.playSeconds`): Play time in seconds (restored with a loaded save).
- Setting (`api.saves.setting`): A value of the project settings document (its default until the player changes it).
- Settings document (`api.saves.settings`): The whole project settings document (a copy).
- Set setting (`api.saves.setSetting`): Change a value of the project settings document (kept in the player's browser; an engine setting it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.

<a id="node-behavior--api-saves-version"></a>
### Save version (`api.saves.version`)

The save document's schema version (0: the project declares no save schema).

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-slot-count"></a>
### Save slot count (`api.saves.slotCount`)

How many slots the game offers.

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-write"></a>
### Write save document (`api.saves.write`)

Replace the project's save document (any JSON value); false when it is not JSON or larger than 1 MiB.

Inputs:

- `in` "" (exec): takes several wires
- `doc` (number): type from field `doc_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `doc_type` | doc type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |
| `doc` | doc | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-saves-read"></a>
### Save document (`api.saves.read`)

The project's save document (a copy; null before one is written or loaded).

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string`, `vector`, `list`, `map` |

<a id="node-behavior--api-saves-save"></a>
### Save to slot (`api.saves.save`)

Save to a slot at the end of this step (the document and the engine sections of the schema); the outcome arrives in `results()`. `meta.meta`: the game's own fields for the slot card (names → texts; the record at most 4 KiB as JSON). False for a slot the game does not have or a meta that does not fit.

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)
- `title` (string)
- `chapter` (string)
- `location` (string)
- `thumbnail` (boolean)
- `meta` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |
| `title` | title | string | `""` | ≤ 256 chars |
| `chapter` | chapter | string | `""` | ≤ 256 chars |
| `location` | location | string | `""` | ≤ 256 chars |
| `thumbnail` | thumbnail | boolean | `false` |  |

<a id="node-behavior--api-saves-load"></a>
### Load slot (`api.saves.load`)

Load a slot: when storage answers, the document is migrated and restored at the end of that step (the outcome in `results()`).

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-saves-delete"></a>
### Delete slot (`api.saves.delete`)

Delete a slot (the outcome in `results()`).

Inputs:

- `in` "" (exec): takes several wires
- `slot` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | slot | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-saves-slots"></a>
### Save slots (`api.saves.slots`)

The used slots with what they show (title, chapter, location, play time, when, picture, the game's own `meta` fields).

Outputs:

- `value` (list)

<a id="node-behavior--api-saves-ready"></a>
### Save slots ready (`api.saves.ready`)

Whether the slot list has arrived from storage (it is empty before).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-saves-results"></a>
### Save results (`api.saves.results`)

The outcomes that arrived this step (saves, loads and deletes).

Outputs:

- `value` (list)

<a id="node-behavior--api-saves-storage"></a>
### Save storage (`api.saves.storage`)

The player's storage: whether the browser keeps the game's saves under disk pressure (`persisted`, asked for at the first save) and the site's `usage` and `quota` in bytes; null where the browser does not say.

Outputs:

- `persisted` (boolean)
- `usage` (number)
- `quota` (number)

<a id="node-behavior--api-saves-play-seconds"></a>
### Play time (`api.saves.playSeconds`)

Play time in seconds (restored with a loaded save).

Outputs:

- `value` (number)

<a id="node-behavior--api-saves-setting"></a>
### Setting (`api.saves.setting`)

A value of the project settings document (its default until the player changes it).

Inputs:

- `key` (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |

<a id="node-behavior--api-saves-settings"></a>
### Settings document (`api.saves.settings`)

The whole project settings document (a copy).

Outputs:

- `value` (map)

<a id="node-behavior--api-saves-set-setting"></a>
### Set setting (`api.saves.setSetting`)

Change a value of the project settings document (kept in the player's browser; an engine setting it drives — volume, quality — applies at once). False when the key is unknown or the value does not fit.

Inputs:

- `in` "" (exec): takes several wires
- `key` (string)
- `value` (number): type from field `value_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | key | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="graph-behavior--assets"></a>
## Assets

- Load assets (`api.assets.load`): Start loading the asset or resource with this id or address, or every one with this label. Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading' until the assets are ready, a later step.
- Release assets (`api.assets.release`): Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.
- Assets state (`api.assets.state`): A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.
- Assets ready (`api.assets.ready`): True once a handle's assets are loaded.
- Assets error (`api.assets.error`): Why a failed handle failed ('' otherwise).

<a id="node-behavior--api-assets-load"></a>
### Load assets (`api.assets.load`)

Start loading the asset or resource with this id or address, or every one with this label. Returns the handle (0 when the key is not an id, an address or a label). The state is 'loading' until the assets are ready, a later step.

Inputs:

- `in` "" (exec): takes several wires
- `key` "id, address or label" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `key` | id, address or label | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-assets-release"></a>
### Release assets (`api.assets.release`)

Let go of what a handle loaded (a handle still loading is let go once it arrives). False for an unknown or released handle.

Inputs:

- `in` "" (exec): takes several wires
- `handle` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-state"></a>
### Assets state (`api.assets.state`)

A handle's state: 'loading', 'ready', 'failed', or null for an unknown or released handle.

Inputs:

- `handle` (number)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-ready"></a>
### Assets ready (`api.assets.ready`)

True once a handle's assets are loaded.

Inputs:

- `handle` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-assets-error"></a>
### Assets error (`api.assets.error`)

Why a failed handle failed ('' otherwise).

Inputs:

- `handle` (number)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `handle` | handle | number | `0` | -1000000000 – 1000000000 |

<a id="graph-behavior--players"></a>
## Players

- Player count (`api.players.count`): How many are in the game now.
- Most players (`api.players.max`): The most players the game takes (the project's Players settings; 1 without them).
- Player (`api.players.get`): The player with this number, or null while nobody has it.
- Player of object (`api.players.of`): The player who drives an object, or whose character it hangs under, or null. An empty entity means this object.
- Nearest player (`api.players.nearest`): The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.
- Join player (`api.players.join`): Another player joins at this machine, at the start of the next step: they get the character placed for their number or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number, or 0 when nobody can join (the machine or the game is full; the play log says so).
- Remove player (`api.players.leave`): A player leaves, at the start of the next step (false: nobody has that number).
- Drive object (`api.players.drive`): A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has that number. A script on the object then reads that player's input, and a camera that follows a player follows it. An empty entity means this object.

<a id="node-behavior--api-players-count"></a>
### Player count (`api.players.count`)

How many are in the game now.

Outputs:

- `value` (number)

<a id="node-behavior--api-players-max"></a>
### Most players (`api.players.max`)

The most players the game takes (the project's Players settings; 1 without them).

Outputs:

- `value` (number)

<a id="node-behavior--api-players-get"></a>
### Player (`api.players.get`)

The player with this number, or null while nobody has it.

Inputs:

- `slot` "player" (number)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-players-of"></a>
### Player of object (`api.players.of`)

The player who drives an object, or whose character it hangs under, or null. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-players-nearest"></a>
### Nearest player (`api.players.nearest`)

The player whose character is nearest to a place (`[x, y, z]`), or null while nobody has one.

Inputs:

- `position` (vector)

Outputs:

- `slot` (number)
- `id` (string)
- `name` (string)
- `local` (boolean)
- `entityId` "entity" (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `position` | position | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-players-join"></a>
### Join player (`api.players.join`)

Another player joins at this machine, at the start of the next step: they get the character placed for their number or a copy of the project's character prefab, and the first gamepad nobody plays with that they press. Their number, or 0 when nobody can join (the machine or the game is full; the play log says so).

Inputs:

- `in` "" (exec): takes several wires
- `name` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-players-leave"></a>
### Remove player (`api.players.leave`)

A player leaves, at the start of the next step (false: nobody has that number).

Inputs:

- `in` "" (exec): takes several wires
- `slot` "player" (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-players-drive"></a>
### Drive object (`api.players.drive`)

A player drives this object from the next step on (a vehicle, another character), or none (null); false: nobody has that number. A script on the object then reads that player's input, and a camera that follows a player follows it. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `slot` "player" (number)
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `slot` | player | number | `1` | -1000000000 – 1000000000 |
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="graph-behavior--online"></a>
## Online

- Online state (`api.online.state`): How this machine plays: `alone` (no server), `server` (it runs the game and nobody plays at it), `connecting`, `loading`, `in` (it plays on a server) or `lost` (the connection is gone and tried again).
- Server (`api.online.server`): The server's name and its words to whoever joins (null while on none).
- Ping (`api.online.ping`): The way to the server and back, in milliseconds (null while not on one).
- Why online ended (`api.online.ended`): Why the last game online ended, or could not be joined (null: it did not, or the player left): a short word and a sentence for the player.
- Game option (`api.online.option`): The value of one of the game's options, as whoever runs the server set it (alone: its default; null: there is no such option).
- Join server (`api.online.join`): Join a server by its address (`192.168.1.20`, `play.example.com:27750`): this machine's game starts over as the server's. False: it cannot be tried.
- Leave server (`api.online.leave`): Leave the server: the game is this machine's own again, from its start. Whoever hosts closes the game for everybody.
- Can host (`api.online.canHost`): This game can host others (a desktop build; a page in a browser cannot).
- Host game (`api.online.host`): Host this game on the network and join it. False: this machine cannot.
- Hosted game (`api.online.hosted`): The game this machine hosts (null: none).
- Look for games (`api.online.find`): Look for games on the local network, or stop looking; `games` has what was found. False: this machine cannot.
- Show to player (`api.online.showTo`): What this script puts on the screen or plays from here on, until its next step, is for this player's machine only (0: for whoever it is for anyway): `showTo(event.player)`, then `ctx.ui.show('shop')`. Where several play at that machine, the interface's values, the documents each of them has and the camera are this player's alone. False: nobody has that number, and it is for nobody. In a game on on

<a id="node-behavior--api-online-state"></a>
### Online state (`api.online.state`)

How this machine plays: `alone` (no server), `server` (it runs the game and nobody plays at it), `connecting`, `loading`, `in` (it plays on a server) or `lost` (the connection is gone and tried again).

Outputs:

- `value` (string)

<a id="node-behavior--api-online-server"></a>
### Server (`api.online.server`)

The server's name and its words to whoever joins (null while on none).

Outputs:

- `name` (string)
- `message` (string)
- `found` (boolean)

<a id="node-behavior--api-online-ping"></a>
### Ping (`api.online.ping`)

The way to the server and back, in milliseconds (null while not on one).

Outputs:

- `value` (number)
- `found` (boolean)

<a id="node-behavior--api-online-ended"></a>
### Why online ended (`api.online.ended`)

Why the last game online ended, or could not be joined (null: it did not, or the player left): a short word and a sentence for the player.

Outputs:

- `code` (string)
- `message` (string)
- `found` (boolean)

<a id="node-behavior--api-online-option"></a>
### Game option (`api.online.option`)

The value of one of the game's options, as whoever runs the server set it (alone: its default; null: there is no such option).

Inputs:

- `id` "option" (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `id` | option | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean`, `string` |

<a id="node-behavior--api-online-join"></a>
### Join server (`api.online.join`)

Join a server by its address (`192.168.1.20`, `play.example.com:27750`): this machine's game starts over as the server's. False: it cannot be tried.

Inputs:

- `in` "" (exec): takes several wires
- `address` (string)
- `password` (string)
- `name` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `address` | address | string | `""` | ≤ 256 chars |
| `password` | password | string | `""` | ≤ 256 chars |
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-online-leave"></a>
### Leave server (`api.online.leave`)

Leave the server: the game is this machine's own again, from its start. Whoever hosts closes the game for everybody.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire

<a id="node-behavior--api-online-can-host"></a>
### Can host (`api.online.canHost`)

This game can host others (a desktop build; a page in a browser cannot).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-online-host"></a>
### Host game (`api.online.host`)

Host this game on the network and join it. False: this machine cannot.

Inputs:

- `in` "" (exec): takes several wires
- `name` (string)
- `password` (string)
- `maxPlayers` "max players" (number)
- `port` (number)
- `continue` (boolean)
- `options` (map)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |
| `password` | password | string | `""` | ≤ 256 chars |
| `continue` | continue | boolean | `false` |  |
