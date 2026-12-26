# Graph: Visual script (part 3, from Raycast (`api.physics.raycast`))

_Generated from the engine source by `node tools/gen-reference.mjs`; do not edit by hand._

The Visual script node catalogue: port types, then each category's nodes with their inputs, outputs and fields.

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

<a id="node-behavior--api-physics-overlap-box"></a>
### Overlap box (`api.physics.overlapBox`)

The objects whose colliders overlap a box on the caller's plane — 2D centre and half extents ({x, y}), the plane the calling object is locked to (else z = 0); sorted ids, at most 64. `[x, y, z]` arrays make it a 3D box (the next form). Counted with the rays.

Inputs:

- `in` "" (exec): takes several wires
- `center` (vector)
- `half` (vector)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | center | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `half` | half | vector | `[0.5,0.5,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-physics-overlap-circle"></a>
### Overlap circle (`api.physics.overlapCircle`)

The objects whose colliders overlap a circle on the caller's plane (2D centre {x, y}; the plane the calling object is locked to, else z = 0) — counted with the rays. A sphere is `overlapSphere`.

Inputs:

- `in` "" (exec): takes several wires
- `center` (vector)
- `radius` (number)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | center | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `radius` | radius | number | `0.5` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-character-state"></a>
### Character state (`api.physics.characterState`)

A player character's state after the last completed step (`entityId`, absent: the first player controller) — position, velocity, grounding, contacts, whether its controller is on and whether it is climbing a ledge — or undefined (before the first step, or not a player controller). An empty entity means this object.

Inputs:

- `entityId` "player" (string)

Outputs:

- `position_x` "position x" (number)
- `position_y` "position y" (number)
- `position_z` "position z" (number)
- `velocity_x` "velocity x" (number)
- `velocity_y` "velocity y" (number)
- `velocity_z` "velocity z" (number)
- `grounded` (boolean)
- `contacts_ground` "contacts ground" (boolean)
- `contacts_wall` "contacts wall" (boolean)
- `contacts_head` "contacts head" (boolean)
- `contacts_steepSlope` "contacts steep slope" (boolean)
- `supportNormal_x` "support normal x" (number)
- `supportNormal_y` "support normal y" (number)
- `supportNormal_z` "support normal z" (number)
- `groundEntityId` "ground entity" (string)
- `enabled` (boolean)
- `climbing` (boolean)
- `swimming` (boolean)
- `stance` (string)
- `height` (number)
- `facing` (number)
- `parkour_move` "parkour move" (string)
- `parkour_object` "parkour object" (string)
- `parkour_progress` "parkour progress" (number)
- `parkour_along` "parkour along" (number)
- `parkour_up` "parkour up" (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | player | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-physics-raycast3d"></a>
### Raycast 3D (`api.physics.raycast3d`)

The 3D `raycast` under its former name (`raycast` takes [x, y, z] the same way).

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
- `point` (vector)
- `normal` (vector)
- `distance` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `origin` | origin | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `direction` | direction | vector | `[0,-1,0]` | -1000000000 – 1000000000; 3 components |
| `maxDistance` | max distance | number | `100` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-overlap-sphere"></a>
### Overlap sphere (`api.physics.overlapSphere`)

The objects whose colliders overlap a sphere (sorted ids, at most 64).

Inputs:

- `in` "" (exec): takes several wires
- `center` (vector)
- `radius` (number)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | center | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `radius` | radius | number | `0.5` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-overlap-box3d"></a>
### Overlap box 3D (`api.physics.overlapBox3d`)

The 3D `overlapBox` under its former name (`overlapBox` takes [x, y, z] the same way).

Inputs:

- `in` "" (exec): takes several wires
- `center` (vector)
- `half` (vector)
- `rotation` (vector)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | center | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `half` | half | vector | `[0.5,0.5,0.5]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-physics-overlap-capsule"></a>
### Overlap capsule (`api.physics.overlapCapsule`)

The objects whose colliders overlap an upright capsule (total height, end caps included), optionally turned by a quaternion [x, y, z, w].

Inputs:

- `in` "" (exec): takes several wires
- `center` (vector)
- `radius` (number)
- `height` (number)
- `rotation` (vector)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `center` | center | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |
| `radius` | radius | number | `0.3` | -1000000000 – 1000000000 |
| `height` | height | number | `1.8` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-pick-at"></a>
### Pick at screen point (`api.physics.pickAt`)

What is under a screen point (x, y 0–1 from the top left): the ray from the active camera (`ctx.camera.screenToRay`) cast into the colliders, within `maxDistance` (default 1000 m).

Inputs:

- `in` "" (exec): takes several wires
- `x` (number)
- `y` (number)
- `maxDistance` "max distance" (number)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `entityId` "entity" (string)
- `point` (vector)
- `normal` (vector)
- `distance` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `x` | x | number | `0.5` | -1000000000 – 1000000000 |
| `y` | y | number | `0.5` | -1000000000 – 1000000000 |
| `maxDistance` | max distance | number | `1000` | -1000000000 – 1000000000 |

<a id="node-behavior--api-physics-pick-at-pointer"></a>
### Pick at pointer (`api.physics.pickAtPointer`)

What is under the pointer this step (null while the pointer is outside the view or never moved); with a locked cursor, what is at the view's centre.

Inputs:

- `in` "" (exec): takes several wires
- `maxDistance` "max distance" (number)
- `tags` (list)
- `layers` (list)
- `exclude` (list)

Outputs:

- `then` "" (exec): one wire
- `entityId` "entity" (string)
- `point` (vector)
- `normal` (vector)
- `distance` (number)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `maxDistance` | max distance | number | `1000` | -1000000000 – 1000000000 |

<a id="graph-behavior--tags"></a>
## Tags

- Tag mask (`api.tags.mask`): The mask of the named tags (names ignore case). Throws on an unknown name.
- Tags of (`api.tags.of`): The entity's effective tag mask (0 for an unknown entity). An empty entity means this object.
- Has tags (`api.tags.has`): Whether the entity carries any (default) or all of the mask's bits. An empty entity means this object.
- Find by tags (`api.tags.query`): The entities carrying any (default) or all of the mask's bits, in scene order.

<a id="node-behavior--api-tags-mask"></a>
### Tag mask (`api.tags.mask`)

The mask of the named tags (names ignore case). Throws on an unknown name.

Inputs:

- `names` "tags (comma separated)" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `names` | tags (comma separated) | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-tags-of"></a>
### Tags of (`api.tags.of`)

The entity's effective tag mask (0 for an unknown entity). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-tags-has"></a>
### Has tags (`api.tags.has`)

Whether the entity carries any (default) or all of the mask's bits. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `mask` (number)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `mask` | mask | number | `0` | -1000000000 – 1000000000 |
| `match` | match | enum | `"any"` | `any`, `all` |

<a id="node-behavior--api-tags-query"></a>
### Find by tags (`api.tags.query`)

The entities carrying any (default) or all of the mask's bits, in scene order.

Inputs:

- `mask` (number)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `mask` | mask | number | `0` | -1000000000 – 1000000000 |
| `match` | match | enum | `"any"` | `any`, `all` |

<a id="graph-behavior--world"></a>
## World

- Transform of (`api.world.transform`): The entity's transform this step so far, local to its parent (as the Inspector shows it; a root object's is its world transform), or `undefined` when it is not loaded. `{space: 'world'}` reads the world transform instead (as `worldTransform`). An empty entity means this object.
- World transform of (`api.world.worldTransform`): The entity's world transform this step so far: its transform composed up its parents, where it is drawn. Under a parent scaled unevenly and turned, the scale is the length of each world axis. `undefined` when it is not loaded. An empty entity means this object.
- Find object by name (`api.world.find`): The first loaded entity whose name is exactly `name` (case-sensitive), or `undefined`. Entities are searched in load order: the start scene in document order, then later scenes and spawned copies as they arrived.
- Find objects by name (`api.world.findAll`): Every loaded entity whose name is exactly `name` (case-sensitive), in load order (spawned copies included).
- Find objects with component (`api.world.withComponent`): Every loaded entity carrying a component of this kind (as stored on the entity, e.g. `'collider'`, `'light'`, `'behavior'`), in load order (spawned copies included).

<a id="node-behavior--api-world-transform"></a>
### Transform of (`api.world.transform`)

The entity's transform this step so far, local to its parent (as the Inspector shows it; a root object's is its world transform), or `undefined` when it is not loaded. `{space: 'world'}` reads the world transform instead (as `worldTransform`). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `position` (vector)
- `rotation` (list)
- `scale` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `space` | space | enum | `"local"` | `local`, `world`, `none` |

<a id="node-behavior--api-world-world-transform"></a>
### World transform of (`api.world.worldTransform`)

The entity's world transform this step so far: its transform composed up its parents, where it is drawn. Under a parent scaled unevenly and turned, the scale is the length of each world axis. `undefined` when it is not loaded. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `position` (vector)
- `rotation` (list)
- `scale` (vector)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-world-find"></a>
### Find object by name (`api.world.find`)

The first loaded entity whose name is exactly `name` (case-sensitive), or `undefined`. Entities are searched in load order: the start scene in document order, then later scenes and spawned copies as they arrived.

Inputs:

- `name` (string)

Outputs:

- `value` (string)
- `found` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-world-find-all"></a>
### Find objects by name (`api.world.findAll`)

Every loaded entity whose name is exactly `name` (case-sensitive), in load order (spawned copies included).

Inputs:

- `name` (string)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | name | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-world-with-component"></a>
### Find objects with component (`api.world.withComponent`)

Every loaded entity carrying a component of this kind (as stored on the entity, e.g. `'collider'`, `'light'`, `'behavior'`), in load order (spawned copies included).

Inputs:

- `kind` (string)

Outputs:

- `value` (list)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `kind` | kind | string | `""` | ≤ 256 chars |

<a id="graph-behavior--scenes"></a>
## Scenes

- Load scene (`api.scenes.load`): Request a load; it completes at a later step boundary, and its transition ends once the scene is ready (see `waitReady`). Loading or loaded ⇒ no-op, except that a load of a loaded scene not yet ready holds the view faded out until it is.
- Unload scene (`api.scenes.unload`): Request an unload at the next step boundary. Unloaded ⇒ no-op.
- Reload scene (`api.scenes.reload`): Request a reload at the next step boundary: the scene's objects return as authored (where it was loaded), the copies its objects spawned go, its scripts start over (as at a run restart), its sounds stop. Kept objects, `ctx.save`, the counters and the other scenes stay as they are; its players come back where it puts them. An unloaded scene loads; a loading one ⇒ no-op.
- Scene status (`api.scenes.status`): Where a scene is in its load cycle.
- Loaded scenes (`api.scenes.loaded`): The loaded scene ids, in load order.
- Scene ready (`api.scenes.ready`): Whether a scene is ready, after it is loaded: the voxel worlds its objects name are drawn round the camera's focus (every chunk within 16 m drawn at full detail and shown by the page in a frame it presented, not only sent), their light round the camera has settled (the light volume's bricks within about 8 m lit; nothing to wait for where the quality level draws no volume), they collide under every
- Loading scenes (`api.scenes.loading`): The scenes being loaded (asked for, not yet in), in request order.
- Scene transition (`api.scenes.transition`): The scene transition in progress (its scene, `out` while the view fades out, `loading` while the scene loads and until it is ready), or null: a loading screen shown while this is non-null lifts on a drawn scene.
- Active scene (`api.scenes.active`): The active scene: its sky, fog, post-processing and wind are the look (the first start scene at first; a transition that unloads it makes its scene active).
- Set active scene (`api.scenes.setActive`): Make a loaded scene the active one: its look blends in over `blend` seconds (0: at once). Applies with the step.

<a id="node-behavior--api-scenes-load"></a>
### Load scene (`api.scenes.load`)

Request a load; it completes at a later step boundary, and its transition ends once the scene is ready (see `waitReady`). Loading or loaded ⇒ no-op, except that a load of a loaded scene not yet ready holds the view faded out until it is.

Inputs:

- `in` "" (exec): takes several wires
- `sceneId` "scene" (string)
- `at` (vector)
- `unload` (list)
- `fade` (number)
- `fadeColor` "fade color" (string)
- `waitReady` "wait ready" (boolean)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |
| `fadeColor` | fade color | string | `""` | ≤ 256 chars |
| `waitReady` | wait ready | boolean | `true` |  |

<a id="node-behavior--api-scenes-unload"></a>
### Unload scene (`api.scenes.unload`)

Request an unload at the next step boundary. Unloaded ⇒ no-op.

Inputs:

- `in` "" (exec): takes several wires
- `sceneId` "scene" (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scenes-reload"></a>
### Reload scene (`api.scenes.reload`)

Request a reload at the next step boundary: the scene's objects return as authored (where it was loaded), the copies its objects spawned go, its scripts start over (as at a run restart), its sounds stop. Kept objects, `ctx.save`, the counters and the other scenes stay as they are; its players come back where it puts them. An unloaded scene loads; a loading one ⇒ no-op.

Inputs:

- `in` "" (exec): takes several wires
- `sceneId` "scene" (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scenes-status"></a>
### Scene status (`api.scenes.status`)

Where a scene is in its load cycle.

Inputs:

- `sceneId` "scene" (string)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scenes-loaded"></a>
### Loaded scenes (`api.scenes.loaded`)

The loaded scene ids, in load order.

Outputs:

- `value` (list)

<a id="node-behavior--api-scenes-ready"></a>
### Scene ready (`api.scenes.ready`)

Whether a scene is ready, after it is loaded: the voxel worlds its objects name are drawn round the camera's focus (every chunk within 16 m drawn at full detail and shown by the page in a frame it presented, not only sent), their light round the camera has settled (the light volume's bricks within about 8 m lit; nothing to wait for where the quality level draws no volume), they collide under every

Inputs:

- `sceneId` "scene" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-scenes-loading"></a>
### Loading scenes (`api.scenes.loading`)

The scenes being loaded (asked for, not yet in), in request order.

Outputs:

- `value` (list)

<a id="node-behavior--api-scenes-transition"></a>
### Scene transition (`api.scenes.transition`)

The scene transition in progress (its scene, `out` while the view fades out, `loading` while the scene loads and until it is ready), or null: a loading screen shown while this is non-null lifts on a drawn scene.

Outputs:

- `scene` (string)
- `phase` (string)
- `fade` (number)
- `seconds` (number)
- `color` (string)
- `unload` (list)
- `found` (boolean)

<a id="node-behavior--api-scenes-active"></a>
### Active scene (`api.scenes.active`)

The active scene: its sky, fog, post-processing and wind are the look (the first start scene at first; a transition that unloads it makes its scene active).

Outputs:

- `value` (string)
- `found` (boolean)

<a id="node-behavior--api-scenes-set-active"></a>
### Set active scene (`api.scenes.setActive`)

Make a loaded scene the active one: its look blends in over `blend` seconds (0: at once). Applies with the step.

Inputs:

- `in` "" (exec): takes several wires
- `sceneId` "scene" (string)
- `blend` (number)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `sceneId` | scene | string | `""` | ≤ 256 chars |
| `easing` | easing | enum | `"linear"` | `linear`, `easeIn`, `easeOut`, `easeInOut`, `none` |

<a id="graph-behavior--input"></a>
## Input

- Input value (`api.input.value`): A button 0/1, a 1D axis −1..1, a 2D axis's length; 0 for an unknown name.
- Input vector (`api.input.vector`): A 2D axis as [x, y] ([value, 0] for others).
- Input pressed (`api.input.pressed`): Pressed in this step.
- Input released (`api.input.released`): Released in this step.
- Input held (`api.input.held`): Down this step (pressed or held).
- Pointer (`api.input.pointer`): The pointer this step — where it is in the view (x, y 0–1 from the top left), how far it moved since the last step, the wheel, whether it is over the view (and entered or left it this step), whether the cursor is locked and whether it is over a UI element (`overUi`: a click there went to the UI); null before the pointer is first seen.
- Pointer pressed (`api.input.pointerPressed`): A pointer button (default left) went down this step — a click.
- Pointer released (`api.input.pointerReleased`): A pointer button (default left) went up this step.
- Pointer held (`api.input.pointerHeld`): A pointer button (default left) is down this step.
- Any button pressed (`api.input.anyPressed`): Any key, mouse or pad button that went down this step, bound to an action or not — its device (keyboard, mouse, gamepad) and code (a key's code such as `KeyK` or `Space`, `left`/`right`/`middle`, `button0`…), or null. A key or pad button before a mouse button when several went down.
- Set cursor (`api.input.setCursor`): Ask for a free or a locked cursor (locked: hidden and held in the view — its movement still counts); 'auto' goes back to the active input map's setting. Takes effect after the step (the player may have to click the view once before the browser locks it).
- Using gamepad (`api.input.usingGamepad`): The player used a gamepad last (else the keyboard or mouse).
- Page hidden (`api.input.pageHidden`): The game's page is hidden (another tab, the window minimised): the game keeps stepping at the project's hidden step rate and draws nothing. The change arrives as input, at the step it happened (a replay sees it there too).
- Action glyph label (`api.input.glyphLabel`): An action's glyph label for the device used last ('' when it has no binding there) — e.g. "Space", "A", "Cross".
- Action glyph icon (`api.input.glyphIcon`): An action's glyph icon id for the device used last ('' when it has no binding there) — e.g. key, pad-south, mouse-left.
- Rebinding (`api.input.rebinding`): The rebind listening for input now (action, binding index, part), or null.
- Cancel rebind (`api.input.cancelRebind`): Stop listening for a rebind.
- Reset bindings (`api.input.resetBindings`): Reset one action's bindings (or all, without a name) to the project's defaults.
- Use binding profile (`api.input.useBindingProfile`): Use another player profile's saved bindings (a name of 1–32 letters, digits, _ or -; 'default' first).
- Binding profile (`api.input.bindingProfile`): The player profile whose bindings are in effect.

<a id="node-behavior--api-input-value"></a>
### Input value (`api.input.value`)

A button 0/1, a 1D axis −1..1, a 2D axis's length; 0 for an unknown name.

Inputs:

- `name` "action" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-vector"></a>
### Input vector (`api.input.vector`)

A 2D axis as [x, y] ([value, 0] for others).

Inputs:

- `name` "action" (string)

Outputs:

- `value` (vector)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-pressed"></a>
### Input pressed (`api.input.pressed`)

Pressed in this step.

Inputs:

- `name` "action" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-released"></a>
### Input released (`api.input.released`)

Released in this step.

Inputs:

- `name` "action" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-held"></a>
### Input held (`api.input.held`)

Down this step (pressed or held).

Inputs:

- `name` "action" (string)

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `name` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-pointer"></a>
### Pointer (`api.input.pointer`)

The pointer this step — where it is in the view (x, y 0–1 from the top left), how far it moved since the last step, the wheel, whether it is over the view (and entered or left it this step), whether the cursor is locked and whether it is over a UI element (`overUi`: a click there went to the UI); null before the pointer is first seen.

Outputs:

- `x` (number)
- `y` (number)
- `dx` (number)
- `dy` (number)
- `wheel` (number)
- `over` (boolean)
- `entered` (boolean)
- `left` (boolean)
- `locked` (boolean)
- `overUi` "over ui" (boolean)
- `found` (boolean)

<a id="node-behavior--api-input-pointer-pressed"></a>
### Pointer pressed (`api.input.pointerPressed`)

A pointer button (default left) went down this step — a click.

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `button` | button | enum | `"left"` | `left`, `right`, `middle` |

<a id="node-behavior--api-input-pointer-released"></a>
### Pointer released (`api.input.pointerReleased`)

A pointer button (default left) went up this step.

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `button` | button | enum | `"left"` | `left`, `right`, `middle` |

<a id="node-behavior--api-input-pointer-held"></a>
### Pointer held (`api.input.pointerHeld`)

A pointer button (default left) is down this step.

Outputs:

- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `button` | button | enum | `"left"` | `left`, `right`, `middle` |

<a id="node-behavior--api-input-any-pressed"></a>
### Any button pressed (`api.input.anyPressed`)

Any key, mouse or pad button that went down this step, bound to an action or not — its device (keyboard, mouse, gamepad) and code (a key's code such as `KeyK` or `Space`, `left`/`right`/`middle`, `button0`…), or null. A key or pad button before a mouse button when several went down.

Outputs:

- `device` (string)
- `code` (string)
- `found` (boolean)

<a id="node-behavior--api-input-set-cursor"></a>
### Set cursor (`api.input.setCursor`)

Ask for a free or a locked cursor (locked: hidden and held in the view — its movement still counts); 'auto' goes back to the active input map's setting. Takes effect after the step (the player may have to click the view once before the browser locks it).

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `mode` | mode | enum | `"free"` | `free`, `locked`, `auto` |

<a id="node-behavior--api-input-using-gamepad"></a>
### Using gamepad (`api.input.usingGamepad`)

The player used a gamepad last (else the keyboard or mouse).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-input-page-hidden"></a>
### Page hidden (`api.input.pageHidden`)

The game's page is hidden (another tab, the window minimised): the game keeps stepping at the project's hidden step rate and draws nothing. The change arrives as input, at the step it happened (a replay sees it there too).

Outputs:

- `value` (boolean)

<a id="node-behavior--api-input-glyph-label"></a>
### Action glyph label (`api.input.glyphLabel`)

An action's glyph label for the device used last ('' when it has no binding there) — e.g. "Space", "A", "Cross".

Inputs:

- `action` (string)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `action` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-glyph-icon"></a>
### Action glyph icon (`api.input.glyphIcon`)

An action's glyph icon id for the device used last ('' when it has no binding there) — e.g. key, pad-south, mouse-left.

Inputs:

- `action` (string)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `action` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-rebinding"></a>
### Rebinding (`api.input.rebinding`)

The rebind listening for input now (action, binding index, part), or null.

Outputs:

- `action` (string)
- `index` (number)
- `part` (string)
- `found` (boolean)

<a id="node-behavior--api-input-cancel-rebind"></a>
### Cancel rebind (`api.input.cancelRebind`)

Stop listening for a rebind.

Inputs:

- `in` "" (exec): takes several wires

Outputs:

- `then` "" (exec): one wire

<a id="node-behavior--api-input-reset-bindings"></a>
### Reset bindings (`api.input.resetBindings`)

Reset one action's bindings (or all, without a name) to the project's defaults.

Inputs:

- `in` "" (exec): takes several wires
- `action` (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `action` | action | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-use-binding-profile"></a>
### Use binding profile (`api.input.useBindingProfile`)

Use another player profile's saved bindings (a name of 1–32 letters, digits, _ or -; 'default' first).

Inputs:

- `in` "" (exec): takes several wires
- `profile` (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `profile` | profile | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-input-binding-profile"></a>
### Binding profile (`api.input.bindingProfile`)

The player profile whose bindings are in effect.

Outputs:

- `value` (string)

<a id="graph-behavior--animator"></a>
## Animator

- Set animator parameter (`api.animator.set`): Set a float/int/bool parameter; false for an unknown name or a wrong type. An empty entity means this object.
- Set animator trigger (`api.animator.trigger`): Set a trigger (it resets when a transition uses it). An empty entity means this object.
- Animator parameter (`api.animator.get`): A parameter's value (undefined for an unknown name). An empty entity means this object.
- Animator state (`api.animator.state`): The current state's name (of the base layer, or of override layer `layer` — 1 is the first). An empty entity means this object.
- Play animator state (`api.animator.play`): Go to a state by name over `fade` seconds (0: at once; a sprite's states always change at once), on layer `layer` (0: the base layer, 1 the first override layer), the state starting at normalized time `time` (0–1 of its length; 0: its beginning). False for an unknown state or layer, or a time below 0. An empty entity means this object.
- Set look target (`api.animator.setLookTarget`): The object the look-at constraint turns the head toward (its origin), or null for nothing (the head turns back at its turn speed). False when the animator has no look-at. An empty entity means this object.
- Set look point (`api.animator.setLookPoint`): A world point [x, y, z] the look-at constraint turns the head toward (in place of a target object). False when the animator has no look-at or the point is not three finite numbers. An empty entity means this object.
- Set look weight (`api.animator.setLookWeight`): The look-at constraint's weight (0–1; 0: the clip pose alone — the head turns back at its turn speed). False when the animator has no look-at or the weight is outside 0–1. An empty entity means this object.
- Set animation speed (`api.animator.setSpeed`): Set this animator's playback speed (× every clip and crossfade; 1 as authored, 0.5 half speed, 0 holds the pose; 0–10). False for a value outside 0–10. An empty entity means this object.
- Animation speed (`api.animator.speed`): This animator's playback speed. An empty entity means this object.
- Set morph weight (`api.animator.setMorph`): Set a morph target's weight (0–1) by its name in the model (over the controller's parameter binding of that target, if any). An empty entity means this object.
- Morph weight (`api.animator.morph`): A morph target's weight now (0 when nothing sets it). An empty entity means this object.

<a id="node-behavior--api-animator-set"></a>
### Set animator parameter (`api.animator.set`)

Set a float/int/bool parameter; false for an unknown name or a wrong type. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "parameter" (string)
- `value` (number): type from field `value_type`

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | parameter | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean` |
| `value` | value | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-trigger"></a>
### Set animator trigger (`api.animator.trigger`)

Set a trigger (it resets when a transition uses it). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "trigger" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | trigger | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-get"></a>
### Animator parameter (`api.animator.get`)

A parameter's value (undefined for an unknown name). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `name` "parameter" (string)

Outputs:

- `value` (number): type from field `value_type`

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | parameter | string | `""` | ≤ 256 chars |
| `value_type` | value type | enum | `"number"` | `number`, `boolean` |

<a id="node-behavior--api-animator-state"></a>
### Animator state (`api.animator.state`)

The current state's name (of the base layer, or of override layer `layer` — 1 is the first). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `layer` (number)

Outputs:

- `value` (string)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-play"></a>
### Play animator state (`api.animator.play`)

Go to a state by name over `fade` seconds (0: at once; a sprite's states always change at once), on layer `layer` (0: the base layer, 1 the first override layer), the state starting at normalized time `time` (0–1 of its length; 0: its beginning). False for an unknown state or layer, or a time below 0. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `state` (string)
- `fade` (number)
- `layer` (number)
- `time` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `state` | state | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-set-look-target"></a>
### Set look target (`api.animator.setLookTarget`)

The object the look-at constraint turns the head toward (its origin), or null for nothing (the head turns back at its turn speed). False when the animator has no look-at. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `targetId` "target" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `targetId` | target | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-set-look-point"></a>
### Set look point (`api.animator.setLookPoint`)

A world point [x, y, z] the look-at constraint turns the head toward (in place of a target object). False when the animator has no look-at or the point is not three finite numbers. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `point` (vector)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `point` | point | vector | `[0,0,0]` | -1000000000 – 1000000000; 3 components |

<a id="node-behavior--api-animator-set-look-weight"></a>
### Set look weight (`api.animator.setLookWeight`)

The look-at constraint's weight (0–1; 0: the clip pose alone — the head turns back at its turn speed). False when the animator has no look-at or the weight is outside 0–1. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `weight` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `weight` | weight | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-animator-set-speed"></a>
### Set animation speed (`api.animator.setSpeed`)

Set this animator's playback speed (× every clip and crossfade; 1 as authored, 0.5 half speed, 0 holds the pose; 0–10). False for a value outside 0–10. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `speed` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `speed` | speed | number | `1` | -1000000000 – 1000000000 |

<a id="node-behavior--api-animator-speed"></a>
### Animation speed (`api.animator.speed`)

This animator's playback speed. An empty entity means this object.

Inputs:

- `entityId` "entity" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-animator-set-morph"></a>
### Set morph weight (`api.animator.setMorph`)

Set a morph target's weight (0–1) by its name in the model (over the controller's parameter binding of that target, if any). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "morph target" (string)
- `weight` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | morph target | string | `""` | ≤ 256 chars |
| `weight` | weight | number | `0` | -1000000000 – 1000000000 |

<a id="node-behavior--api-animator-morph"></a>
### Morph weight (`api.animator.morph`)

A morph target's weight now (0 when nothing sets it). An empty entity means this object.

Inputs:

- `entityId` "entity" (string)
- `name` "morph target" (string)

Outputs:

- `value` (number)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | morph target | string | `""` | ≤ 256 chars |

<a id="graph-behavior--sprite"></a>
## Sprite

- Play sprite animation (`api.sprite.play`): Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays. An empty entity means this object.
- Queue sprite animation (`api.sprite.queue`): Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation. An empty entity means this object.
- Hold sprite picture (`api.sprite.stop`): Hold the picture it shows. `play()` goes on from there. An empty entity means this object.
- Show sprite frame (`api.sprite.show`): Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side). An empty entity means this object.
- Set sprite speed (`api.sprite.setSpeed`): Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10. An empty entity means this object.
- Sprite speed (`api.sprite.speed`): The playback speed. An empty entity means this object.
- Set sprite direction (`api.sprite.setDirection`): Where the figure faces: `object` (as its object is turned), `movement` (the way it last moved), or one side every view sees: `front`, `front-right`, `right`, `back-right`, `back`, `back-left`, `left`, `front-left`. False for another word. An empty entity means this object.
- Turn sprite to (`api.sprite.face`): Turn the figure to a direction on the ground (world x and z, any length), until `setDirection` says otherwise. Every view shows the side it then sees. False for 0, 0. An empty entity means this object.
- Set sprite sheet (`api.sprite.setSheet`): Show another sprite sheet (another costume): it goes on in the animation of the same name, else at the start of that sheet's first. False when the game has no such sheet. An empty entity means this object.
- Sprite sheet (`api.sprite.sheet`): The id of the sprite sheet it shows. An empty entity means this object.
- Sprite animation (`api.sprite.animation`): The name of its animation ("" while it shows one frame). An empty entity means this object.
- Sprite step (`api.sprite.step`): Which step of its animation shows, from 0. An empty entity means this object.
- Sprite time (`api.sprite.time`): Seconds into its animation, as at speed 1. An empty entity means this object.
- Sprite playing (`api.sprite.playing`): Whether its animation plays: false once one that does not loop has reached its end, while it is held, and while one frame shows. An empty entity means this object.

<a id="node-behavior--api-sprite-play"></a>
### Play sprite animation (`api.sprite.play`)

Play an animation of its sheet from the start. The one that plays already goes on, unless `restart` starts it again. Without a name it goes on where it was held, or starts again when it had ended. What waited in the queue goes. False when the sheet has no such animation: the picture stays. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "animation" (string)
- `restart` (boolean)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | animation | string | `""` | ≤ 256 chars |
| `restart` | restart | boolean | `false` |  |

<a id="node-behavior--api-sprite-queue"></a>
### Queue sprite animation (`api.sprite.queue`)

Play an animation when the one that plays now reaches its end (a looping one: the end of this round), after those that wait already; at once while nothing plays. False when the sheet has no such animation. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `name` "animation" (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `name` | animation | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-stop"></a>
### Hold sprite picture (`api.sprite.stop`)

Hold the picture it shows. `play()` goes on from there. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)

Outputs:

- `then` "" (exec): one wire

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-show"></a>
### Show sprite frame (`api.sprite.show`)

Show one frame of its sheet instead of an animation, until one is played (an item's picture, a lever's other side). An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `frame` (string)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `frame` | frame | string | `""` | ≤ 256 chars |

<a id="node-behavior--api-sprite-set-speed"></a>
### Set sprite speed (`api.sprite.setSpeed`)

Set the playback speed: 1 as the sheet has it, 0 holds the picture. False for a value outside 0–10. An empty entity means this object.

Inputs:

- `in` "" (exec): takes several wires
- `entityId` "entity" (string)
- `speed` (number)

Outputs:

- `then` "" (exec): one wire
- `value` (boolean)

Fields:

| Field | Label | Type | Default | Range |
|---|---|---|---|---|
| `entityId` | entity | string | `""` | ≤ 256 chars |
| `speed` | speed | number | `1` | -1000000000 – 1000000000 |
